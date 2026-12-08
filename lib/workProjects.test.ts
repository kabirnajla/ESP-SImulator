import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWorkCardSummary,
  detectFirmwareKind,
  formatBuildGuideMarkdown,
  generateProjectBuildPack,
  mergeWorkIntoWorkspace,
  slugifyFilename,
} from './workProjects';
import { DEFAULT_ENCLOSURE_CONFIG } from './enclosureBuilder';
import type { PlacedComponent, WireConnection } from './types';

test('detectFirmwareKind identifies Arduino C++, MicroPython, and RISC-V ASM', () => {
  assert.equal(detectFirmwareKind('void setup() { pinMode(2, OUTPUT); }'), 'Arduino C++');
  assert.equal(detectFirmwareKind('from machine import Pin\nled = Pin(2, Pin.OUT)'), 'MicroPython');
  assert.equal(detectFirmwareKind('.text\naddi x1, x0, 1\nlui x2, 0x60004'), 'RISC-V ASM');
});

test('computeWorkCardSummary computes accurate circuit and 3D case CAD metrics', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'dht-1',
      type: 'dht22',
      label: 'DHT22 Sensor',
      xMm: 20,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', gnd: 'GND', data: 'D27' },
    },
    {
      id: 'res-1',
      type: 'npn_transistor',
      label: '2N2222 NPN',
      xMm: 40,
      zMm: 10,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { base: 'D26' },
    },
    {
      id: 'prop-1',
      type: 'prop_box',
      label: 'Target Box',
      xMm: 60,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
  ];
  const extraWires: WireConnection[] = [
    {
      id: 'ew-1',
      from: { kind: 'comp', compId: 'res-1', pinKey: 'emitter' },
      to: { kind: 'esp32', pinLabel: 'GND' },
    },
  ];

  const summary = computeWorkCardSummary(
    {
      boardPresent: true,
      code: 'void setup() {}',
      components: comps,
      extraWires,
      enclosureConfig: {
        ...DEFAULT_ENCLOSURE_CONFIG,
        style: 'screw_lid',
        innerWidthMm: 100,
        innerLengthMm: 80,
        innerHeightMm: 24,
        wallThicknessMm: 2.5,
        floorThicknessMm: 2.0,
        lidThicknessMm: 2.0,
      },
    },
    'th',
  );

  assert.equal(summary.primaryBoardName, 'ESP32 DevKit V1');
  assert.equal(summary.partCount, 2); // prop excluded from active part count
  assert.equal(summary.propCount, 1);
  assert.equal(summary.wireCount, 5); // 3 + 1 pinMap + 1 extraWire
  assert.equal(summary.firmwareKind, 'Arduino C++');
  assert.equal(summary.outerWidthMm, 105);
  assert.equal(summary.outerLengthMm, 85);
  assert.equal(summary.outerHeightMm, 28);
  assert.equal(summary.hasLid, true);
  assert.ok(summary.estFilamentGrams > 10);
  assert.ok(summary.estPrintMinutes >= 12);
});

test('generateProjectBuildPack produces complete BOM (with fasteners) and pin-to-pin wiring', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'led-1',
      type: 'led',
      label: 'Status LED',
      xMm: 18,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { anode: 'D2', cathode: 'GND' },
      color: '#EF4444',
    },
  ];
  const pack = generateProjectBuildPack(
    {
      boardPresent: true,
      code: 'void setup(){}',
      components: comps,
      extraWires: [],
      enclosureConfig: {
        ...DEFAULT_ENCLOSURE_CONFIG,
        style: 'screw_lid',
        pcbMountType: 'standoff_m25',
        pcbScrewSize: 'M3',
        includePcbStandoffs: true,
      },
    },
    'en',
  );

  assert.ok(pack.bom.some((b) => b.category === 'mcu' && b.qty === 1));
  assert.ok(pack.bom.some((b) => b.category === 'component' && b.spec.includes('#EF4444')));
  assert.ok(pack.bom.some((b) => b.category === 'wiring' && b.qty === 2));
  assert.ok(pack.bom.some((b) => b.category === 'fastener' && b.nameEn.includes('M3×6mm')));
  assert.ok(pack.bom.some((b) => b.category === 'fastener' && b.nameEn.includes('M3×10mm')));
  assert.ok(pack.bom.some((b) => b.category === 'enclosure' && b.qty === 2));
  assert.equal(pack.wiring.length, 2);

  const md = formatBuildGuideMarkdown(pack, { title: 'LED Case Demo', authorName: 'Tester' }, 'en');
  assert.match(md, /# LED Case Demo/);
  assert.match(md, /ESP32\.D2/);
  assert.match(md, /Status LED/);
});

test('mergeWorkIntoWorkspace shifts cloned work parts without overlapping existing parts', () => {
  const existing: PlacedComponent[] = [
    {
      id: 'old-led',
      type: 'led',
      label: 'LED 1',
      xMm: 20,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { anode: 'D4' },
    },
  ];
  const res = mergeWorkIntoWorkspace({
    work: {
      id: 'proj_123',
      title: 'Sensor Node',
      boardPose: { xMm: 0, zMm: 0, rotationDeg: 0 },
      code: 'void setup() { pinMode(27, INPUT); }',
      components: [
        {
          id: 'w-dht',
          type: 'dht22',
          label: 'DHT22',
          xMm: 20,
          zMm: 0,
          yMm: 0,
          rotationDeg: 0,
          pinMap: { data: 'D27' },
        },
      ],
      extraWires: [],
    },
    existingBoardPose: { xMm: 0, zMm: 0, rotationDeg: 0 },
    existingBoardPresent: true,
    existingComponents: existing,
    existingExtraWires: [],
    existingCode: 'void setup() { pinMode(4, OUTPUT); }',
    idSuffix: 'test1',
  });

  assert.equal(res.components.length, 2);
  assert.equal(res.addedComponentIds.length, 1);
  assert.ok(res.components[1].xMm > existing[0].xMm + 15);
  assert.match(res.code, /Sensor Node/);
});

test('slugifyFilename sanitizes titles cleanly', () => {
  assert.equal(slugifyFilename('My Smart ESP32 Case!!'), 'my-smart-esp32-case');
  assert.equal(slugifyFilename('   '), 'esp32-work');
});
