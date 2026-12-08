import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  WIRE_COLLISION_MIN_DIST,
  buildRoutedWireCurve,
  computeSharedPinPorts,
  sampleWireCurvePolyline,
  type WireObstacleBox,
  type WirePolylineSample,
} from './wireRouting';
import { STARTER_PRESETS } from './templates';
import {
  ESP32_PINS,
  findPinByLabel,
  getComponentPinDefs,
} from './esp32Pinout';
import { MCU_BOARD_PINOUTS } from './boardPinouts';
import {
  footprintsOverlap,
  getComponentFootprint,
  getEsp32Footprint,
} from './layoutPhysics';

test('Shared-pin Y-splitter distributes N >= 2 wires onto distinct spaced ports', () => {
  const requests = [
    {
      wireSlotId: 'w1:from',
      canonicalPinKey: 'esp32:GND',
      basePos: new THREE.Vector3(-12.7, 10.6, 14.17),
      baseNormal: new THREE.Vector3(0, 1, 0),
      farPos: new THREE.Vector3(20, 4, -25),
      wireColor: '#1E293B',
      basePinKind: 'male' as const,
    },
    {
      wireSlotId: 'w2:from',
      canonicalPinKey: 'esp32:GND',
      basePos: new THREE.Vector3(-12.7, 10.6, 14.17),
      baseNormal: new THREE.Vector3(0, 1, 0),
      farPos: new THREE.Vector3(20, 4, 25),
      wireColor: '#1E293B',
      basePinKind: 'male' as const,
    },
    {
      wireSlotId: 'w3:from',
      canonicalPinKey: 'esp32:GND',
      basePos: new THREE.Vector3(-12.7, 10.6, 14.17),
      baseNormal: new THREE.Vector3(0, 1, 0),
      farPos: new THREE.Vector3(20, 4, 0),
      wireColor: '#1E293B',
      basePinKind: 'male' as const,
    },
    {
      wireSlotId: 'w1:to',
      canonicalPinKey: 'comp:oled-1:gnd',
      basePos: new THREE.Vector3(20, 4.1, -25),
      baseNormal: new THREE.Vector3(0, 1, 0),
      farPos: new THREE.Vector3(-12.7, 10.6, 14.17),
      wireColor: '#1E293B',
      basePinKind: 'male' as const,
    },
  ];

  const { resolved, splitters } = computeSharedPinPorts(requests);
  assert.equal(splitters.length, 1);
  assert.equal(splitters[0].ports.length, 3);

  const portPositions = splitters[0].ports.map((p) => p.portPos);
  for (let i = 0; i < portPositions.length; i++) {
    for (let j = i + 1; j < portPositions.length; j++) {
      assert.ok(
        portPositions[i].distanceTo(portPositions[j]) >= 2.2,
        `Splitter ports ${i} and ${j} must be separated by >= 2.2mm`,
      );
    }
  }

  assert.equal(resolved.get('w1:from')?.hasSplitter, true);
  assert.equal(resolved.get('w1:from')?.effectivePinKind, 'splitter_ferrule');
  assert.equal(resolved.get('w1:to')?.hasSplitter, false);
  assert.equal(resolved.get('w1:to')?.effectivePinKind, 'male');
});

test('Wired spline exits and enters collinearly along pin normals even around obstacles', () => {
  const start = new THREE.Vector3(-25, 10.6, 0);
  const end = new THREE.Vector3(25, 4.1, 0);
  const nStart = new THREE.Vector3(0, 1, 0);
  const nEnd = new THREE.Vector3(0, 1, 0);
  const obstacles: WireObstacleBox[] = [
    { id: 'mid-ic', minX: -12, maxX: 12, minY: 0, maxY: 16, minZ: -10, maxZ: 10 },
  ];

  const curve = buildRoutedWireCurve(start, end, nStart, nEnd, obstacles, false);
  assert.ok(curve.getTangent(0).dot(nStart) >= 0.985, 'Start tangent must be collinear with startNormal');
  assert.ok(curve.getTangent(0.03).dot(nStart) >= 0.96, 'Near-start stem must remain straight');
  assert.ok(curve.getTangent(1).dot(nEnd.clone().negate()) >= 0.985, 'End tangent must enter opposite endNormal');
  assert.ok(curve.getTangent(0.97).dot(nEnd.clone().negate()) >= 0.96, 'Near-end stem must remain straight');

  // Verify curve clears tall mid-span obstacle completely
  for (let s = 4; s <= 36; s++) {
    const pt = curve.getPoint(s / 40);
    if (pt.x > -12 && pt.x < 12 && pt.z > -10 && pt.z < 10) {
      assert.ok(pt.y >= 16.5, `Wire sample at x=${pt.x.toFixed(1)} dipped into obstacle (y=${pt.y.toFixed(2)})`);
    }
  }
});

test('Crossing 3D wires maintain collision-free mid-span clearance', () => {
  const routedPolys: WirePolylineSample[] = [];
  const curveA = buildRoutedWireCurve(
    new THREE.Vector3(-30, 6, 0),
    new THREE.Vector3(30, 6, 0),
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 1, 0),
    [],
    false,
    7.55,
    7.55,
    routedPolys,
    0,
  );
  routedPolys.push(sampleWireCurvePolyline(curveA, 28, 'wireA'));

  const curveB = buildRoutedWireCurve(
    new THREE.Vector3(0, 6, -30),
    new THREE.Vector3(0, 6, 30),
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 1, 0),
    [],
    false,
    7.55,
    7.55,
    routedPolys,
    1,
  );

  // Sample closest approach across the mid-span intersection region
  let minMidDist = Infinity;
  for (let i = 6; i <= 22; i++) {
    const pb = curveB.getPoint(i / 28);
    for (let j = 6; j <= 22; j++) {
      const pa = curveA.getPoint(j / 28);
      const d = pa.distanceTo(pb);
      if (d < minMidDist) minMidDist = d;
    }
  }
  assert.ok(
    minMidDist >= WIRE_COLLISION_MIN_DIST - 0.15,
    `Expected >= ${WIRE_COLLISION_MIN_DIST - 0.15}mm crossing clearance, got ${minMidDist.toFixed(2)}mm`,
  );
});

test('All STARTER_PRESETS have 100% valid pinMap/extraWires keys and zero overlapping hardware footprints', () => {
  for (const preset of STARTER_PRESETS) {
    const compById = new Map(preset.components.map((c) => [c.id, c]));
    const espFp = getEsp32Footprint(preset.boardPose);

    // 1. Validate pinMap keys + footprint clearances
    for (let i = 0; i < preset.components.length; i++) {
      const comp = preset.components[i];
      const validKeys = new Set(getComponentPinDefs(comp).map((p) => p.key));
      for (const [pinKey, targetPin] of Object.entries(comp.pinMap)) {
        assert.ok(
          validKeys.has(pinKey),
          `Preset "${preset.id}" comp "${comp.id}" (${comp.type}) has unknown pinKey "${pinKey}"`,
        );
        if (targetPin) {
          assert.ok(
            findPinByLabel(targetPin),
            `Preset "${preset.id}" comp "${comp.id}" maps "${pinKey}" to unknown ESP32 pin "${targetPin}"`,
          );
        }
      }

      const fpA = getComponentFootprint(comp);
      assert.equal(
        footprintsOverlap(fpA, espFp, 1.0),
        false,
        `Preset "${preset.id}" comp "${comp.id}" overlaps ESP32 footprint`,
      );
      for (let j = i + 1; j < preset.components.length; j++) {
        const compB = preset.components[j];
        const fpB = getComponentFootprint(compB);
        assert.equal(
          footprintsOverlap(fpA, fpB, 1.0),
          false,
          `Preset "${preset.id}" comp "${comp.id}" overlaps comp "${compB.id}"`,
        );
      }
    }

    // 2. Validate extraWires endpoints
    for (const ew of preset.extraWires ?? []) {
      for (const ep of [ew.from, ew.to]) {
        if (ep.kind === 'esp32') {
          assert.ok(findPinByLabel(ep.pinLabel), `Preset "${preset.id}" unknown ESP32 wire pin ${ep.pinLabel}`);
        } else if (ep.kind === 'comp') {
          const comp = compById.get(ep.compId);
          assert.ok(comp, `Preset "${preset.id}" wire "${ew.id}" references missing comp "${ep.compId}"`);
          const validKeys = new Set(getComponentPinDefs(comp).map((p) => p.key));
          assert.ok(
            validKeys.has(ep.pinKey),
            `Preset "${preset.id}" wire "${ew.id}" references invalid pin "${ep.pinKey}" on "${ep.compId}" (${comp.type})`,
          );
        }
      }
    }
  }
  assert.ok(ESP32_PINS.length === 30);
});

test('Micro:bit v2 small edge connector pins all sit along bottom edge without ring overlap', () => {
  const pins = MCU_BOARD_PINOUTS.microbit_v2;
  const ringXs = [-19.5, -9.8, 0, 9.8, 19.5];
  const smallPins = pins.filter(
    (p) => p.key !== 'p0' && p.key !== 'p1' && p.key !== 'p2' && p.key !== '3v' && p.key !== 'gnd',
  );
  assert.equal(smallPins.length, 16);
  for (const sp of smallPins) {
    assert.ok(sp.zMm >= 19.2, `Micro:bit pin ${sp.key} must sit at bottom edge (got z=${sp.zMm})`);
    for (const rx of ringXs) {
      assert.ok(
        Math.abs(sp.xMm - rx) >= 3.25,
        `Micro:bit pin ${sp.key} (x=${sp.xMm}) overlaps ring at x=${rx}`,
      );
    }
  }
});

import {
  evaluateWireEnclosureFit,
  makePinMapWireId,
  organizeCircuitWires,
  resolveCircuitWirePaths,
} from './wireOrganizer';
import { computeAutoFitEnclosurePatch, DEFAULT_ENCLOSURE_CONFIG } from './enclosureBuilder';
import type { PlacedComponent } from './types';

test('organizeCircuitWires perimeter_bus routes cleanly with collinear plug stems and honors under-PCB < 4mm physical limit', () => {
  const components: PlacedComponent[] = [
    {
      id: 'oled-1',
      type: 'oled',
      label: 'OLED',
      xMm: -52,
      zMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', gnd: 'GND1', sda: 'D21', scl: 'D22' },
    },
    {
      id: 'dht-1',
      type: 'dht22',
      label: 'DHT22',
      xMm: 52,
      zMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', data: 'D4', gnd: 'GND2' },
    },
  ];
  const boardPose = { xMm: 0, zMm: 0, rotationDeg: 0 };
  const tightEnc = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    innerWidthMm: 165,
    innerLengthMm: 110,
    innerHeightMm: 30,
    includePcbStandoffs: true,
    standoffHeightMm: 2.5,
  };

  // 1. Under-PCB with 2.5mm standoff must honestly refuse under_pcb and fall back to perimeter
  const underTight = organizeCircuitWires({
    strategy: 'under_pcb',
    boardPose,
    boardPresent: true,
    components,
    extraWires: [],
    enclosureConfig: tightEnc,
  });
  assert.ok(underTight.physicallySkipped.length > 0);
  const firstId = makePinMapWireId('dht-1', 'data');
  assert.equal(underTight.wireRoutes[firstId]?.mode, 'perimeter');

  // 2. Under-PCB with 6.5mm standoff succeeds without skipping
  const roomyStandoffEnc = { ...tightEnc, standoffHeightMm: 6.5 };
  const underRoomy = organizeCircuitWires({
    strategy: 'under_pcb',
    boardPose,
    boardPresent: true,
    components,
    extraWires: [],
    enclosureConfig: roomyStandoffEnc,
  });
  assert.equal(underRoomy.physicallySkipped.length, 0);
  assert.equal(underRoomy.wireRoutes[firstId]?.mode, 'under_pcb');

  // 3. Perimeter bus + clips produces clip_auto_n/s and preserves collinear plug start/end tangents
  const perim = organizeCircuitWires({
    strategy: 'perimeter_bus',
    addClips: true,
    boardPose,
    boardPresent: true,
    components,
    extraWires: [],
    enclosureConfig: { ...tightEnc, innerHeightMm: 38 },
  });
  assert.ok(perim.wireClips.length >= 1);
  const resolvedPerim = resolveCircuitWirePaths({
    boardPose,
    boardPresent: true,
    components,
    extraWires: [],
    wireRoutes: perim.wireRoutes,
    wireClips: perim.wireClips,
    enclosureConfig: { ...tightEnc, innerHeightMm: 38 },
  });
  for (const w of resolvedPerim.wires) {
    assert.ok(w.curve.getTangent(0).dot(w.startNormal) >= 0.98);
    assert.ok(w.curve.getTangent(1).dot(w.endNormal.clone().negate()) >= 0.98);
  }
});

test('evaluateWireEnclosureFit detects rigid DuPont plug roof collisions, sharp bends, and drives auto-fit height', () => {
  const components: PlacedComponent[] = [
    {
      id: 'led-1',
      type: 'led',
      label: 'LED',
      xMm: 46,
      zMm: 0,
      rotationDeg: 0,
      pinMap: { anode: 'D2', cathode: 'GND1' },
    },
  ];
  const boardPose = { xMm: 0, zMm: 0, rotationDeg: 0 };

  // Very shallow enclosure (14mm) collides with rigid DuPont plug tail above ESP32 header
  const shallowEnc = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    innerWidthMm: 140,
    innerLengthMm: 90,
    innerHeightMm: 14,
    includePcbStandoffs: true,
    standoffHeightMm: 2.5,
  };
  const resolved = resolveCircuitWirePaths({
    boardPose,
    boardPresent: true,
    components,
    extraWires: [],
    enclosureConfig: shallowEnc,
  });
  const fitBad = evaluateWireEnclosureFit(resolved.wires, shallowEnc, boardPose, true, components);
  assert.equal(fitBad.fitsInsideEnclosure, false);
  assert.ok(fitBad.collidingSegments.length > 0);
  assert.ok(
    fitBad.collidingSegments.some((c) => c.physicallyFixableByReroute === false),
    'Rigid DuPont plug collisions must be flagged as non-reroutable (physicallyFixableByReroute=false)',
  );

  // Wire-aware auto-fit raises innerHeightMm to clear wires + rigid plugs
  const autoPatch = computeAutoFitEnclosurePatch(boardPose, components, shallowEnc, true, {
    extraWires: [],
    wireRoutes: {},
    wireClips: [],
  });
  const fittedEnc = { ...shallowEnc, ...autoPatch };
  const resolvedAfter = resolveCircuitWirePaths({
    boardPose,
    boardPresent: true,
    components,
    extraWires: [],
    enclosureConfig: fittedEnc,
  });
  const fitGood = evaluateWireEnclosureFit(resolvedAfter.wires, fittedEnc, boardPose, true, components);
  assert.equal(fitGood.fitsInsideEnclosure, true);
  assert.ok(fitGood.enclosureRoofClearanceMm >= 0.5);

  // Tight hairpin custom waypoints trigger bendRadiusWarnings (< 4.5mm)
  const wireId = makePinMapWireId('led-1', 'anode');
  const sharpResolved = resolveCircuitWirePaths({
    boardPose,
    boardPresent: true,
    components,
    extraWires: [],
    wireRoutes: {
      [wireId]: {
        mode: 'custom',
        waypoints: [
          { xMm: 22, yMm: 14, zMm: 0 },
          { xMm: 22.8, yMm: 20, zMm: 0.4 },
          { xMm: 23.6, yMm: 14, zMm: 0 },
        ],
      },
    },
    enclosureConfig: fittedEnc,
  });
  const sharpReport = evaluateWireEnclosureFit(
    sharpResolved.wires,
    fittedEnc,
    boardPose,
    true,
    components,
  );
  assert.ok(
    sharpReport.bendRadiusWarnings.some((b) => b.wireId === wireId && b.minBendRadiusMm < 2.8),
  );
});

import {
  describeComponentCallout,
  describeComponentPinCallout,
  describeWireCallout,
} from './hardwareSnippets';
import type { WireConnection } from './types';

test('Hover callouts accurately report connected targets on standalone MCU extraWires (never false "ยังไม่ต่อสาย")', () => {
  const components: PlacedComponent[] = [
    {
      id: 's3-main',
      type: 'esp32_s3',
      label: 'ESP32-S3',
      xMm: 0,
      zMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
    {
      id: 'soil-1',
      type: 'soil_moisture',
      label: 'Soil Sensor',
      xMm: 58,
      zMm: -20,
      rotationDeg: 0,
      pinMap: {},
    },
  ];
  const extraWires: WireConnection[] = [
    {
      id: 'w-vcc',
      from: { kind: 'comp', compId: 's3-main', pinKey: '3v3' },
      to: { kind: 'comp', compId: 'soil-1', pinKey: 'vcc' },
      color: '#DC2626',
    },
    {
      id: 'w-gnd',
      from: { kind: 'comp', compId: 's3-main', pinKey: 'gnd_l' },
      to: { kind: 'comp', compId: 'soil-1', pinKey: 'gnd' },
      color: '#1E293B',
    },
    {
      id: 'w-ao',
      from: { kind: 'comp', compId: 's3-main', pinKey: 'io4' },
      to: { kind: 'comp', compId: 'soil-1', pinKey: 'ao' },
      color: '#16A34A',
    },
  ];

  // 1. Pin hover on connected sensor AO pin must show ESP32-S3 IO4 / GPIO4, NOT "ยังไม่ต่อสาย"
  const pinInfo = describeComponentPinCallout(
    components[1],
    'ao',
    components,
    extraWires,
    'th',
    false,
  );
  const pinText = `${pinInfo.title} ${pinInfo.subtitle} ${pinInfo.codeHint}`;
  assert.ok(
    !pinText.includes('ยังไม่ต่อสาย') && !pinText.includes('ยังไม่ต่อขา GPIO'),
    `Connected sensor pin falsely reported disconnected: ${pinText}`,
  );
  assert.ok(
    pinText.includes('ESP32-S3') || pinText.includes('GPIO4') || pinText.includes('io4'),
    `Expected connected MCU reference in pin callout, got: ${pinText}`,
  );

  // 2. Wire hover on extraWire between standalone MCU & sensor must report connected signal/GPIO
  const wireInfo = describeWireCallout(
    extraWires[2].from,
    extraWires[2].to,
    components,
    extraWires,
    'th',
    false,
  );
  const wireText = `${wireInfo.title} ${wireInfo.subtitle} ${wireInfo.codeHint}`;
  assert.ok(
    !wireText.includes('ยังไม่ต่อสาย') && !wireText.includes('ยังไม่ต่อขา GPIO'),
    `Connected wire falsely reported disconnected: ${wireText}`,
  );

  // 3. Component hover on sensor wired purely via extraWires must not claim "ยังไม่ต่อสาย"
  const compInfo = describeComponentCallout(components[1], components, extraWires, 'th', false);
  const compText = `${compInfo.title} ${compInfo.subtitle} ${compInfo.codeHint}`;
  assert.ok(
    !compText.includes('ยังไม่ต่อสาย'),
    `Connected component falsely reported disconnected: ${compText}`,
  );
});

test('Adjacent 2.54mm shared-pin splitters tier cleanly with zero manifold overlap and >= 2.6mm port spacing', () => {
  const requests = [
    // Pin A at x=0, z=0 (3 wires)
    ...[-15, 0, 15].map((fz, i) => ({
      wireSlotId: `a${i}:from`,
      canonicalPinKey: 'comp:s3:3v3',
      basePos: new THREE.Vector3(0, 10.6, 0),
      baseNormal: new THREE.Vector3(0, 1, 0),
      farPos: new THREE.Vector3(40, 4, fz),
      wireColor: '#DC2626',
      basePinKind: 'male' as const,
    })),
    // Neighbor Pin B 2.54mm away at x=0, z=2.54 (3 wires)
    ...[-15, 0, 15].map((fz, i) => ({
      wireSlotId: `b${i}:from`,
      canonicalPinKey: 'comp:s3:gnd_l',
      basePos: new THREE.Vector3(0, 10.6, 2.54),
      baseNormal: new THREE.Vector3(0, 1, 0),
      farPos: new THREE.Vector3(40, 4, fz),
      wireColor: '#1E293B',
      basePinKind: 'male' as const,
    })),
  ];

  const { splitters } = computeSharedPinPorts(requests);
  assert.equal(splitters.length, 2);
  for (const sp of splitters) {
    for (let i = 0; i < sp.ports.length; i++) {
      for (let j = i + 1; j < sp.ports.length; j++) {
        assert.ok(
          sp.ports[i].portPos.distanceTo(sp.ports[j].portPos) >= 2.6,
          'Splitter port spacing must be >= 2.6mm so DuPont ferrules never touch',
        );
      }
    }
  }
  // Neighboring splitters must be staggered vertically or separated in XZ so their bars never clip
  const [s0, s1] = splitters;
  const heightDiff = Math.abs(s0.stemHeightMm - s1.stemHeightMm);
  assert.ok(
    heightDiff >= 3.0,
    `Adjacent 2.54mm splitters must vertically stagger tiers (>= 3.0mm), got diff=${heightDiff.toFixed(2)}mm`,
  );
});

test('Dense 12-wire standalone ESP32-S3 circuit achieves 0 enclosure collisions, 0 display occlusions, and 0 mid-span wire overlaps', () => {
  const boardPose = { xMm: 0, zMm: 0, rotationDeg: 0 };
  const components: PlacedComponent[] = [
    { id: 's3', type: 'esp32_s3', label: 'ESP32-S3', xMm: 0, zMm: 0, rotationDeg: 0, pinMap: {} },
    { id: 'oled', type: 'oled', label: 'OLED', xMm: -58, zMm: -16, rotationDeg: 0, pinMap: {} },
    { id: 'soil', type: 'soil_moisture', label: 'Soil', xMm: 58, zMm: -18, rotationDeg: 0, pinMap: {} },
    { id: 'dht', type: 'dht22', label: 'DHT22', xMm: 58, zMm: 20, rotationDeg: 0, pinMap: {} },
    { id: 'led', type: 'led', label: 'LED', xMm: -58, zMm: 22, rotationDeg: 0, pinMap: {} },
  ];
  const extraWires: WireConnection[] = [
    // OLED (4 wires)
    { id: 'w1', from: { kind: 'comp', compId: 's3', pinKey: '3v3' }, to: { kind: 'comp', compId: 'oled', pinKey: 'vcc' }, color: '#DC2626' },
    { id: 'w2', from: { kind: 'comp', compId: 's3', pinKey: 'gnd_l' }, to: { kind: 'comp', compId: 'oled', pinKey: 'gnd' }, color: '#1E293B' },
    { id: 'w3', from: { kind: 'comp', compId: 's3', pinKey: 'io8' }, to: { kind: 'comp', compId: 'oled', pinKey: 'sda' }, color: '#2563EB' },
    { id: 'w4', from: { kind: 'comp', compId: 's3', pinKey: 'io9' }, to: { kind: 'comp', compId: 'oled', pinKey: 'scl' }, color: '#7C3AED' },
    // Soil (3 wires)
    { id: 'w5', from: { kind: 'comp', compId: 's3', pinKey: '3v3' }, to: { kind: 'comp', compId: 'soil', pinKey: 'vcc' }, color: '#DC2626' },
    { id: 'w6', from: { kind: 'comp', compId: 's3', pinKey: 'gnd_l' }, to: { kind: 'comp', compId: 'soil', pinKey: 'gnd' }, color: '#1E293B' },
    { id: 'w7', from: { kind: 'comp', compId: 's3', pinKey: 'io4' }, to: { kind: 'comp', compId: 'soil', pinKey: 'ao' }, color: '#16A34A' },
    // DHT22 (3 wires)
    { id: 'w8', from: { kind: 'comp', compId: 's3', pinKey: '3v3' }, to: { kind: 'comp', compId: 'dht', pinKey: 'vcc' }, color: '#DC2626' },
    { id: 'w9', from: { kind: 'comp', compId: 's3', pinKey: 'gnd_r1' }, to: { kind: 'comp', compId: 'dht', pinKey: 'gnd' }, color: '#1E293B' },
    { id: 'w10', from: { kind: 'comp', compId: 's3', pinKey: 'io6' }, to: { kind: 'comp', compId: 'dht', pinKey: 'data' }, color: '#EA580C' },
    // LED (2 wires)
    { id: 'w11', from: { kind: 'comp', compId: 's3', pinKey: 'io5' }, to: { kind: 'comp', compId: 'led', pinKey: 'anode' }, color: '#F59E0B' },
    { id: 'w12', from: { kind: 'comp', compId: 's3', pinKey: 'gnd_r1' }, to: { kind: 'comp', compId: 'led', pinKey: 'cathode' }, color: '#1E293B' },
  ];

  // 1. Organize wires neatly around perimeter
  const organized = organizeCircuitWires({
    strategy: 'perimeter_bus',
    bundleBy: 'power_signal',
    boardPose,
    boardPresent: false,
    components,
    extraWires,
  });

  // 2. Auto-fit enclosure around both hardware AND organized wires
  const encPatch = computeAutoFitEnclosurePatch(
    boardPose,
    components,
    { ...DEFAULT_ENCLOSURE_CONFIG, style: 'screw_lid' },
    false,
    {
      extraWires,
      wireRoutes: organized.wireRoutes,
      wireClips: organized.wireClips,
    },
  );
  const encCfg = { ...DEFAULT_ENCLOSURE_CONFIG, style: 'screw_lid' as const, ...encPatch };

  // 3. Re-organize inside enclosure and verify fit
  const orgInEnc = organizeCircuitWires({
    strategy: 'perimeter_bus',
    bundleBy: 'power_signal',
    boardPose,
    boardPresent: false,
    components,
    extraWires,
    wireRoutes: organized.wireRoutes,
    enclosureConfig: encCfg,
  });
  const resolved = resolveCircuitWirePaths({
    boardPose,
    boardPresent: false,
    components,
    extraWires,
    wireRoutes: orgInEnc.wireRoutes,
    wireClips: orgInEnc.wireClips,
    enclosureConfig: encCfg,
  });
  assert.equal(resolved.wires.length, 12, 'All 12 standalone S3 wires must resolve');
  const fit = evaluateWireEnclosureFit(resolved.wires, encCfg, boardPose, false, components);

  assert.equal(
    fit.fitsInsideEnclosure,
    true,
    `Expected 0 enclosure collisions after autoFit + organize, got: ${JSON.stringify(fit.collidingSegments)}`,
  );
  const displayOcclusions = fit.occludedItems.filter((o) => o.occlusionType === 'display');
  assert.equal(
    displayOcclusions.length,
    0,
    `Expected 0 OLED display occlusions, got: ${JSON.stringify(displayOcclusions)}`,
  );

  // 4. Verify zero mid-span wire-on-wire overlap (< 1.55mm) across all 12 wires
  for (let i = 0; i < resolved.wires.length; i++) {
    for (let j = i + 1; j < resolved.wires.length; j++) {
      const wa = resolved.wires[i];
      const wb = resolved.wires[j];
      let minDist = Infinity;
      for (let sa = 5; sa < wa.polyline.points.length - 5; sa++) {
        const pa = wa.polyline.points[sa];
        if (
          pa.distanceTo(wa.portStartPos) < 10 ||
          pa.distanceTo(wa.portEndPos) < 10
        ) {
          continue;
        }
        for (let sb = 5; sb < wb.polyline.points.length - 5; sb++) {
          const pb = wb.polyline.points[sb];
          if (
            pb.distanceTo(wb.portStartPos) < 10 ||
            pb.distanceTo(wb.portEndPos) < 10
          ) {
            continue;
          }
          const d = pa.distanceTo(pb);
          if (d < minDist) minDist = d;
        }
      }
      assert.ok(
        minDist >= 1.5,
        `Mid-span overlap between ${wa.label} and ${wb.label}: minDist=${minDist.toFixed(2)}mm`,
      );
    }
  }
});


