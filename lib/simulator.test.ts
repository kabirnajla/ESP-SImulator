import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { createSimulatorRuntime, stepSimulation } from './simulatorEngine';
import { verifySketchInBrowser } from './clientCompileCheck';
import {
  auditCircuitWiring,
  buildCircuitNetlist,
  checkComponentPower,
  ESP32_INPUT_ONLY_GPIOS,
  evaluateRelaySwitchedPower,
  exportWokwiDiagramJson,
  getComponentSimulationSupport,
  getConnectedEsp32Gpio,
  isButtonSubpart,
  isIna219ShuntClosed,
  shouldHoverLiftComponent,
} from './circuitNetlist';
import {
  GLB_CATALOG,
  GLB_CATEGORY_COUNTS,
  getGlbAssetById,
  getGlbFootprintMm,
  getGlbPins,
  isUsableGlbAsset,
  USABLE_GLB_CATALOG,
} from './glbCatalog';
import {
  buildEnclosureGeometries,
  computeAutoFitEnclosurePatch,
  computeEnclosureBounds,
  DEFAULT_BOARD_POSE,
  DEFAULT_ENCLOSURE_CONFIG,
} from './enclosureBuilder';
import {
  autoAssignComponentPinMap,
  BREADBOARD_SOCKETS,
  COMPONENT_CATALOG,
  ESP32_PINS,
  findBreadboardSocket,
  findNearestBreadboardSocket,
} from './esp32Pinout';
import {
  buildCircuitWireObstacles,
  buildComponentVisual,
  buildEsp32BoardGroup,
  buildJumperWireMesh,
  buildWireCurve,
  DUPONT_PLUG_H,
  getPlugTailLength,
  setQuaternionFromUnitVectorsSafe,
} from './esp32Model';
import { getMcuBoardPinout } from './boardPinouts';
import { buildMcuBoardVisual, isMcuBoardType } from './boardModels';
import {
  buildSmartInsertForBoardSubpart,
  describeBoardSubpartCallout,
} from './boardSubpartCatalog';
import {
  clampEnclosureConfigToHardware,
  clampInsideEnclosure,
  compute3DSpatialSensorReadings,
  computeRequiredInnerHeightMm,
  connectAnyWire,
  connectComponentWire,
  disconnectComponentWire,
  disconnectExtraWire,
  findNonOverlappingSpawn,
  footprintsOverlap,
  get3DRotatedBoxMetrics,
  getComponentFootprint,
  getEffectiveRotXDeg,
  getEffectiveRotZDeg,
  getEsp32Footprint,
  getRequiredHardwareEnvelope,
  getRotatedUpNormal,
  isPropComponent,
  reconnectExtraWireEndpoint,
  reconnectWireEndpoint,
  resolveEffectiveGpio,
  resolveNonOverlappingPose,
} from './layoutPhysics';
import {
  computeEnclosureMetrics,
  computeGeometryVolumeMm3,
  exportPartsToBinaryStl,
} from './stlExporter';
import {
  ALL_ESP32_SUBPART_IDS,
  buildComponentQuickSnippet,
  describeComponentCallout,
  describeComponentPinCallout,
  describeEsp32PinCallout,
  describeEsp32SubpartCallout,
} from './hardwareSnippets';
import {
  buildSmartInsertForComponent,
  buildSmartInsertForEsp32Pin,
  generateCircuitStarterSketch,
  insertAtCursor,
  smartInsertIntoSketch,
} from './codeGenerator';
import { DEFAULT_FREEFORM_CODE, mergeTemplateIntoWorkspace, STARTER_PRESETS } from './templates';
import { EnclosureConfig, EnvironmentInputs, PlacedComponent, WireConnection } from './types';

const defaultEnv: EnvironmentInputs = {
  temperatureC: 26.5,
  humidityPct: 58,
  distanceCm: 40,
  lightLux: 450,
  motionDetected: false,
  potValues: {},
  buttonStates: {},
};

test('simulator executes setup, loop, digitalWrite, Serial.println, and delay yields', () => {
  const code = `
    const int LED = 2;
    void setup() {
      Serial.begin(115200);
      pinMode(LED, OUTPUT);
      Serial.println("BOOT");
    }
    void loop() {
      digitalWrite(LED, HIGH);
      delay(500);
      digitalWrite(LED, LOW);
      delay(500);
    }
  `;
  const rt = createSimulatorRuntime(code, [], defaultEnv);
  const s1 = stepSimulation(rt, 50, defaultEnv);
  assert.equal(s1.error, null);
  assert.equal(s1.pins[2].digital, 1);
  assert.equal(s1.serialLogs[0]?.text, 'BOOT');

  const s2 = stepSimulation(rt, 500, defaultEnv);
  assert.equal(s2.pins[2].digital, 0);

  const s3 = stepSimulation(rt, 500, defaultEnv);
  assert.equal(s3.pins[2].digital, 1);
});

test('simulator supports button, pot, DHT22, OLED, Servo, LCD1602, PIR, and LDR', () => {
  const components: PlacedComponent[] = [
    {
      id: 'btn1',
      type: 'button',
      label: 'Btn',
      xMm: 26,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { sig: 'D15', gnd: 'GND' },
    },
    {
      id: 'pot1',
      type: 'potentiometer',
      label: 'Pot',
      xMm: -26,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', sig: 'D34', gnd: 'GND' },
    },
    {
      id: 'pir1',
      type: 'pir',
      label: 'PIR',
      xMm: 0,
      zMm: -40,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', out: 'D33', gnd: 'GND' },
    },
    {
      id: 'ldr1',
      type: 'ldr',
      label: 'LDR',
      xMm: 40,
      zMm: 10,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', ao: 'D35', gnd: 'GND' },
    },
  ];
  const env: EnvironmentInputs = {
    temperatureC: 31.4,
    humidityPct: 72,
    distanceCm: 15,
    lightLux: 800,
    motionDetected: true,
    potValues: { pot1: 3000 },
    buttonStates: { btn1: true },
  };
  const code = `
    Servo myServo;
    DHT dht(27, DHT22);
    Adafruit_SSD1306 display(128, 64);
    LiquidCrystal_I2C lcd(0x27, 16, 2);
    void setup() {
      pinMode(15, INPUT_PULLUP);
      pinMode(33, INPUT);
      myServo.attach(13);
      lcd.init();
    }
    void loop() {
      int btn = digitalRead(15);
      int pot = analogRead(34);
      int pir = digitalRead(33);
      int lux = analogRead(35);
      float t = dht.readTemperature();
      if (btn == LOW && pot > 2000 && pir == HIGH) {
        myServo.write(135);
      }
      display.clearDisplay();
      display.setCursor(0, 0);
      display.println("T=" + String(t));
      display.display();
      lcd.clear();
      lcd.setCursor(0, 0);
      lcd.print("LUX=" + String(lux));
      delay(200);
    }
  `;
  const rt = createSimulatorRuntime(code, components, env);
  const s = stepSimulation(rt, 50, env);
  assert.equal(s.error, null);
  assert.equal(s.servoAngles[13], 135);
  assert.equal(s.oledCommands.length, 1);
  assert.equal(s.oledCommands[0]?.text, 'T=31.4');
  assert.match(s.lcdLines[0], /^LUX=\d+/);
});

test('non-overlapping physics prevents board/component overlap and safe-spawns new parts', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'bb-1',
      type: 'breadboard',
      label: 'Breadboard',
      xMm: 28,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
  ];

  // Try dragging breadboard straight onto the ESP32 at (-26, 0)
  const bbFp = getComponentFootprint(comps[0]);
  const espFp = getEsp32Footprint(DEFAULT_BOARD_POSE);
  const resolved = resolveNonOverlappingPose({
    movingId: 'bb-1',
    targetX: DEFAULT_BOARD_POSE.xMm,
    targetZ: DEFAULT_BOARD_POSE.zMm,
    prevX: comps[0].xMm,
    prevZ: comps[0].zMm,
    halfW: bbFp.halfW,
    halfL: bbFp.halfL,
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components: comps,
  });

  assert.equal(resolved.collided, true);
  assert.equal(
    footprintsOverlap(
      { xMm: resolved.xMm, zMm: resolved.zMm, halfW: bbFp.halfW, halfL: bbFp.halfL },
      espFp,
      1.0,
    ),
    false,
    'resolved breadboard position must not overlap ESP32 board',
  );

  // Spawn an OLED and verify zero overlap with both ESP32 and Breadboard
  const spawn = findNonOverlappingSpawn('oled', DEFAULT_BOARD_POSE, true, comps);
  const oledFp = { xMm: spawn.xMm, zMm: spawn.zMm, halfW: 13.5, halfL: 13.5 };
  assert.equal(footprintsOverlap(oledFp, espFp, 1.5), false);
  assert.equal(footprintsOverlap(oledFp, bbFp, 1.5), false);
});

test('enclosure containment clamps minimum size and offset so hardware never pokes through', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'lcd-1',
      type: 'lcd1602',
      label: 'LCD 16x2',
      xMm: 24,
      zMm: -20,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
    },
  ];

  const tinyAttempt: EnclosureConfig = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    innerWidthMm: 36,
    innerLengthMm: 48,
    innerHeightMm: 14,
    offsetXMm: -50,
    offsetZMm: 45,
  };

  const clamped = clampEnclosureConfigToHardware(tinyAttempt, DEFAULT_BOARD_POSE, true, comps);
  assert.ok(clamped.innerWidthMm >= 100, `width ${clamped.innerWidthMm} must enclose ESP32 + LCD`);
  assert.ok(clamped.innerLengthMm >= 66, `length ${clamped.innerLengthMm} must enclose ESP32 + LCD`);
  assert.ok(clamped.innerHeightMm >= 20, `height ${clamped.innerHeightMm} must clear components`);

  // Verify ESP32 and LCD both remain strictly inside clamped enclosure
  const halfInW = clamped.innerWidthMm / 2;
  const halfInL = clamped.innerLengthMm / 2;
  const espFp = getEsp32Footprint(DEFAULT_BOARD_POSE);
  const lcdFp = getComponentFootprint(comps[0]);
  assert.ok(espFp.xMm - espFp.halfW >= clamped.offsetXMm - halfInW);
  assert.ok(espFp.xMm + espFp.halfW <= clamped.offsetXMm + halfInW);
  assert.ok(lcdFp.xMm + lcdFp.halfW <= clamped.offsetXMm + halfInW);
  assert.ok(lcdFp.zMm - lcdFp.halfL >= clamped.offsetZMm - halfInL);
});

test('wiring graph helpers support connect, reconnect endpoint, and disconnect/delete', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'led-1',
      type: 'led',
      label: 'Red LED',
      xMm: 20,
      zMm: 10,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { anode: 'D4', cathode: 'GND' },
    },
  ];

  // Reconnect ESP32 end from D4 -> D13
  const reconnected = reconnectWireEndpoint(
    comps,
    { compId: 'led-1', pinKey: 'anode' },
    'esp32',
    { kind: 'esp32', pinLabel: 'D13' },
  );
  assert.equal(reconnected[0].pinMap.anode, 'D13');

  // Disconnect anode wire
  const disconnected = disconnectComponentWire(reconnected, 'led-1', 'anode');
  assert.equal(disconnected[0].pinMap.anode, undefined);
  assert.equal(disconnected[0].pinMap.cathode, 'GND');

  // Reconnect fresh wire
  const wired = connectComponentWire(disconnected, 'led-1', 'anode', 'D25');
  assert.equal(wired[0].pinMap.anode, 'D25');
});

test('enclosure builder generates printable PCB mounts, component brackets, DIN clip, open_frame, and valid STL', () => {
  const components: PlacedComponent[] = [
    {
      id: 'lcd-1',
      type: 'lcd1602',
      label: 'LCD 16x2',
      xMm: 10,
      zMm: -20,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
    },
    {
      id: 'servo-1',
      type: 'servo',
      label: 'SG90 Servo',
      xMm: -28,
      zMm: -30,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', sig: 'D13', gnd: 'GND' },
    },
  ];

  const autoPatch = computeAutoFitEnclosurePatch(
    DEFAULT_BOARD_POSE,
    components,
    DEFAULT_ENCLOSURE_CONFIG,
  );
  assert.ok((autoPatch.innerWidthMm ?? 0) >= 80, 'auto-fit width should encompass LCD + ESP32');

  const customCfg: EnclosureConfig = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    style: 'sloped_console',
    shapeProfile: 'chamfered_oct',
    pcbMountType: 'snap_rails',
    includeComponentBrackets: true,
    mountAccessory: 'din_rail_clip',
    innerWidthMm: 120,
    innerLengthMm: 110,
    innerHeightMm: 34,
    slopeDropMm: 10,
    offsetXMm: 4,
    offsetZMm: -4,
    customCutouts: [
      {
        id: 'c1',
        label: 'Floor Drain',
        surface: 'floor',
        shape: 'slot',
        offsetXMm: 0,
        offsetYMm: 0,
        widthMm: 18,
        heightMm: 6,
        diameterMm: 6,
      },
    ],
  };

  const bounds = computeEnclosureBounds(customCfg, DEFAULT_BOARD_POSE);
  assert.equal(bounds.innerWidthMm, 120);
  assert.equal(bounds.frontInnerHeightMm, 24);
  assert.ok(bounds.lidTiltRad > 0.05, 'sloped_console lid should tilt');

  const built = buildEnclosureGeometries(customCfg, components, DEFAULT_BOARD_POSE, true);
  const metrics = computeEnclosureMetrics(
    built.baseGeometry,
    built.lidGeometry,
    built.mountsGeometry,
    built.bounds,
    built.warnings,
  );
  assert.ok(metrics.baseTriangleCount > 100);
  assert.ok(metrics.lidTriangleCount > 50);
  assert.ok(metrics.mountsTriangleCount > 24, 'mountsGeometry must include rails, brackets & DIN clip');
  assert.ok(metrics.mountsVolumeCm3 > 0.5);

  const stlBytes = exportPartsToBinaryStl([
    { geometry: built.baseGeometry },
    { geometry: built.mountsGeometry },
  ]);
  assert.equal(
    stlBytes.byteLength,
    84 + (metrics.baseTriangleCount + metrics.mountsTriangleCount) * 50,
  );

  // Open-frame tray style builds without top lid triangles
  const openTray = buildEnclosureGeometries(
    { ...customCfg, style: 'open_frame', pcbMountType: 'slide_cradle' },
    components,
    DEFAULT_BOARD_POSE,
    true,
  );
  const openMetrics = computeEnclosureMetrics(
    openTray.baseGeometry,
    openTray.lidGeometry,
    openTray.mountsGeometry,
    openTray.bounds,
    openTray.warnings,
  );
  assert.equal(openMetrics.lidTriangleCount, 0);
  assert.ok(openMetrics.baseTriangleCount > 50);
  assert.ok(openMetrics.mountsTriangleCount > 20);
});

test('volume calculation matches known 10x10x10 mm box = 1000 mm^3', () => {
  const box = new THREE.BoxGeometry(10, 10, 10);
  const vol = computeGeometryVolumeMm3(box);
  assert.ok(Math.abs(vol - 1000) < 0.01, `expected 1000 mm^3, got ${vol}`);
});

test('universal wiring netlist resolves GPIO through breadboard tie-strips and supports reconnect/delete', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'bb-1',
      type: 'breadboard',
      label: 'Breadboard',
      xMm: 28,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
    {
      id: 'led-bb',
      type: 'led',
      label: 'BB LED',
      xMm: 74,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { cathode: 'GND_R' },
    },
  ];

  // Wire ESP32 D4 -> Breadboard a5, and Breadboard e5 -> LED anode (a5 & e5 share rowL_5 tie strip)
  const step1 = connectAnyWire(
    comps,
    [],
    { kind: 'esp32', pinLabel: 'D4' },
    { kind: 'comp', compId: 'bb-1', pinKey: 'a5' },
  );
  assert.equal(step1.extraWires.length, 1);

  const step2 = connectAnyWire(
    step1.components,
    step1.extraWires,
    { kind: 'comp', compId: 'bb-1', pinKey: 'e5' },
    { kind: 'comp', compId: 'led-bb', pinKey: 'anode' },
  );
  assert.equal(step2.extraWires.length, 2);

  assert.equal(resolveEffectiveGpio('led-bb', 'anode', step2.components, step2.extraWires), 4);

  // Run simulator and confirm LED anode pin reads GPIO 4 activity
  const rt = createSimulatorRuntime(
    `void setup() { pinMode(4, OUTPUT); digitalWrite(4, HIGH); } void loop() {}`,
    step2.components,
    defaultEnv,
    step2.extraWires,
  );
  const s = stepSimulation(rt, 20, defaultEnv);
  assert.equal(s.pins[4].digital, 1);

  // Reconnect ESP32 wire from D4 -> D12
  const wId = step2.extraWires[0].id;
  const moved: WireConnection[] = reconnectExtraWireEndpoint(
    step2.extraWires,
    wId,
    'from',
    { kind: 'esp32', pinLabel: 'D12' },
  );
  assert.equal(resolveEffectiveGpio('led-bb', 'anode', step2.components, moved), 12);

  // Delete wire breaks the circuit
  const deleted = disconnectExtraWire(moved, wId);
  assert.equal(resolveEffectiveGpio('led-bb', 'anode', step2.components, deleted), null);
});

test('sloped_console Z-ceiling and screw_lid corner boss clearance clamp enclosure safely', () => {
  const tallFrontComp: PlacedComponent = {
    id: 'pot-front',
    type: 'potentiometer',
    label: 'Pot Front',
    xMm: 0,
    zMm: 22,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const cfg: EnclosureConfig = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    style: 'sloped_console',
    innerWidthMm: 70,
    innerLengthMm: 70,
    innerHeightMm: 24,
    slopeDropMm: 10,
    offsetXMm: 0,
    offsetZMm: 0,
  };
  const env = getRequiredHardwareEnvelope(DEFAULT_BOARD_POSE, true, [tallFrontComp], 2.5);
  const reqH = computeRequiredInnerHeightMm(cfg, env);
  assert.ok(reqH >= 32, `sloped back height ${reqH} must compensate for front pot + slope drop`);

  const clampedSlope = clampEnclosureConfigToHardware(cfg, DEFAULT_BOARD_POSE, true, [tallFrontComp]);
  assert.ok(clampedSlope.innerHeightMm >= reqH);

  // screw_lid applies 5.2mm corner boss margin so tight innerWidth cannot touch corner bosses
  const clampedScrew = clampEnclosureConfigToHardware(
    { ...DEFAULT_ENCLOSURE_CONFIG, style: 'screw_lid', innerWidthMm: 36, innerLengthMm: 52 },
    DEFAULT_BOARD_POSE,
    true,
    [],
  );
  assert.ok(clampedScrew.innerWidthMm >= 39, 'screw_lid must reserve corner M3 boss margin');
});

test('expanded Enclosure CAD variants build valid printable meshes (split_ribbed, desk_stand, pill_stadium, perforated_grille, screw_clamps, cable_channels, vesa_75, desk_feet)', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'oled-1',
      type: 'oled',
      label: 'OLED',
      xMm: 22,
      zMm: -10,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', gnd: 'GND_R', sda: 'D21', scl: 'D22' },
    },
  ];

  const cfgA: EnclosureConfig = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    style: 'split_ribbed',
    shapeProfile: 'pill_stadium',
    lidStyle: 'perforated_grille',
    pcbMountType: 'screw_clamps',
    componentBracketStyle: 'cable_channels',
    mountAccessory: 'vesa_75',
    cableExitSide: 'back',
    cableExitWidthMm: 14,
    innerWidthMm: 95,
    innerLengthMm: 80,
    innerHeightMm: 28,
  };
  const builtA = buildEnclosureGeometries(cfgA, comps, DEFAULT_BOARD_POSE, true);
  const metricsA = computeEnclosureMetrics(
    builtA.baseGeometry,
    builtA.lidGeometry,
    builtA.mountsGeometry,
    builtA.bounds,
    builtA.warnings,
  );
  assert.ok(metricsA.baseTriangleCount > 100);
  assert.ok(metricsA.lidTriangleCount > 50);
  assert.ok(metricsA.mountsTriangleCount > 40);

  const cfgB: EnclosureConfig = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    style: 'desk_stand',
    shapeProfile: 'rounded_rect',
    lidStyle: 'none',
    pcbMountType: 'slide_cradle',
    componentBracketStyle: 'clip_pillars',
    mountAccessory: 'desk_feet',
    innerWidthMm: 95,
    innerLengthMm: 80,
    innerHeightMm: 30,
  };
  const builtB = buildEnclosureGeometries(cfgB, comps, DEFAULT_BOARD_POSE, true);
  const metricsB = computeEnclosureMetrics(
    builtB.baseGeometry,
    builtB.lidGeometry,
    builtB.mountsGeometry,
    builtB.bounds,
    builtB.warnings,
  );
  assert.ok(metricsB.baseTriangleCount > 80);
  assert.equal(metricsB.lidTriangleCount, 0, 'lidStyle=none must produce 0 lid triangles');
  assert.ok(metricsB.mountsTriangleCount > 30);

  const stl = exportPartsToBinaryStl([
    { geometry: builtB.baseGeometry },
    { geometry: builtB.mountsGeometry },
  ]);
  assert.equal(stl.byteLength, 84 + (metricsB.baseTriangleCount + metricsB.mountsTriangleCount) * 50);
});

test('Breadboard 400pt exposes all 400 tie-strip sockets and nearest-hole spatial lookup', () => {
  assert.equal(BREADBOARD_SOCKETS.length, 400);

  // Adjacent terminal columns on the same 5-hole strip share a bus group
  const sB12 = findBreadboardSocket('b12');
  const sE12 = findBreadboardSocket('e12');
  const sF12 = findBreadboardSocket('f12');
  assert.ok(sB12 && sE12 && sF12);
  assert.equal(sB12.busGroup, sE12.busGroup);
  assert.notEqual(sB12.busGroup, sF12.busGroup);

  // Legacy presets resolve seamlessly onto canonical 400pt power rails
  const legacy = findBreadboardSocket('pos_l_t');
  assert.equal(legacy?.busGroup, 'rail_pos_l');

  // Nearest-hole lookup accurately snaps onto the closest socket (e.g. a1 / j30 / power rail)
  const hitB12 = findNearestBreadboardSocket(sB12.xMm + 0.3, sB12.zMm - 0.25, 2.2);
  assert.equal(hitB12?.key, 'b12');
  const miss = findNearestBreadboardSocket(95, 95, 2.2);
  assert.equal(miss, null);
});

test('pcb_screw_holes bracket style builds real PCB mounting-hole standoffs for M2, M2.5, and M3', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'relay-1',
      type: 'relay',
      label: 'Relay 5V',
      xMm: 24,
      zMm: -8,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
    {
      id: 'led-1',
      type: 'led',
      label: 'LED',
      xMm: 24,
      zMm: 24,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
  ];

  const builtM2 = buildEnclosureGeometries(
    {
      ...DEFAULT_ENCLOSURE_CONFIG,
      pcbMountType: 'standoff_m25',
      pcbScrewSize: 'M2',
      componentBracketStyle: 'pcb_screw_holes',
      innerWidthMm: 105,
      innerLengthMm: 95,
      innerHeightMm: 30,
    },
    comps,
    DEFAULT_BOARD_POSE,
    true,
  );
  const builtM3 = buildEnclosureGeometries(
    {
      ...DEFAULT_ENCLOSURE_CONFIG,
      pcbMountType: 'standoff_m25',
      pcbScrewSize: 'M3',
      componentBracketStyle: 'pcb_screw_holes',
      innerWidthMm: 105,
      innerLengthMm: 95,
      innerHeightMm: 30,
    },
    comps,
    DEFAULT_BOARD_POSE,
    true,
  );

  const volM2 = computeGeometryVolumeMm3(builtM2.mountsGeometry);
  const volM3 = computeGeometryVolumeMm3(builtM3.mountsGeometry);
  assert.ok(volM2 > 500, 'M2 PCB screw standoffs must produce solid printable volume');
  assert.ok(volM3 > volM2, `M3 thicker screw bosses (${volM3.toFixed(1)}) should have greater volume than M2 (${volM2.toFixed(1)})`);
});

test('all 16 hardware components + ESP32 simulate end-to-end respecting real wiring', () => {
  const comps: PlacedComponent[] = [
    { id: 'bb1', type: 'breadboard', label: 'Breadboard', xMm: 60, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: {} },
    { id: 'led1', type: 'led', label: 'LED', xMm: 20, zMm: 10, yMm: 0, rotationDeg: 0, pinMap: { cathode: 'GND_R' } },
    { id: 'btn1', type: 'button', label: 'Btn', xMm: 20, zMm: 25, yMm: 0, rotationDeg: 0, pinMap: { sig: 'D15', gnd: 'GND_R' } },
    { id: 'pot1', type: 'potentiometer', label: 'Pot', xMm: -40, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: { vcc: '3V3', sig: 'D34', gnd: 'GND_L' } },
    { id: 'dht1', type: 'dht22', label: 'DHT22', xMm: -40, zMm: -25, yMm: 0, rotationDeg: 0, pinMap: { vcc: '3V3', data: 'D14', gnd: 'GND_L' } },
    { id: 'us1', type: 'hcsr04', label: 'HC-SR04', xMm: 0, zMm: -50, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', trig: 'D16', echo: 'D17', gnd: 'GND_R' } },
    { id: 'srv1', type: 'servo', label: 'Servo', xMm: -40, zMm: 30, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', sig: 'D13', gnd: 'GND_L' } },
    { id: 'oled1', type: 'oled', label: 'OLED', xMm: 0, zMm: 50, yMm: 0, rotationDeg: 0, pinMap: { vcc: '3V3', gnd: 'GND_R', sda: 'D21', scl: 'D22' } },
    { id: 'lcd1', type: 'lcd1602', label: 'LCD 16x2', xMm: 40, zMm: -45, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', gnd: 'GND_R', sda: 'D21', scl: 'D22' } },
    { id: 'buz1', type: 'buzzer', label: 'Buzzer', xMm: -70, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: { sig: 'D25', gnd: 'GND_L' } },
    { id: 'neo1', type: 'neopixel', label: 'NeoPixel', xMm: -70, zMm: 30, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', din: 'D26', gnd: 'GND_L' } },
    { id: 'rel1', type: 'relay', label: 'Relay', xMm: -70, zMm: -35, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', in: 'D27', gnd: 'GND_L' } },
    { id: 'ldr1', type: 'ldr', label: 'LDR', xMm: 30, zMm: 45, yMm: 0, rotationDeg: 0, pinMap: { vcc: '3V3', ao: 'D35', gnd: 'GND_L' } },
    { id: 'pir1', type: 'pir', label: 'PIR', xMm: 60, zMm: 50, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', out: 'D32', gnd: 'GND_L' } },
    { id: 'sd1', type: 'microsd', label: 'MicroSD', xMm: 95, zMm: -30, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', gnd: 'GND_R', miso: 'D19', mosi: 'D23', sck: 'D18', cs: 'D5' } },
    { id: 'bat1', type: 'battery18650', label: '18650', xMm: -105, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', gnd: 'GND_L' } },
  ];

  // Wire LED through Breadboard 400pt row 10 (a10 <-> e10)
  const extraWires: WireConnection[] = [
    { id: 'w-bb-1', from: { kind: 'esp32', pinLabel: 'D4' }, to: { kind: 'comp', compId: 'bb1', pinKey: 'a10' } },
    { id: 'w-bb-2', from: { kind: 'comp', compId: 'bb1', pinKey: 'e10' }, to: { kind: 'comp', compId: 'led1', pinKey: 'anode' } },
  ];

  const env: EnvironmentInputs = {
    temperatureC: 29.5,
    humidityPct: 64,
    distanceCm: 25,
    lightLux: 200,
    motionDetected: true,
    potValues: { pot1: 2500 },
    buttonStates: { btn1: true },
  };

  // Note: custom LCD object name `myLcd` tests the fixed constructor dispatch!
  const code = `
    Servo arm;
    DHT sensor(14, DHT22);
    Adafruit_SSD1306 oled(128, 64);
    LiquidCrystal_I2C myLcd(0x27, 16, 2);
    Adafruit_NeoPixel ring(8, 26, NEO_GRB + NEO_KHZ800);

    void setup() {
      Serial.begin(115200);
      pinMode(2, OUTPUT);
      pinMode(4, OUTPUT);
      pinMode(15, INPUT_PULLUP);
      pinMode(25, OUTPUT);
      pinMode(27, OUTPUT);
      pinMode(32, INPUT);
      arm.attach(13);
      myLcd.init();
      myLcd.backlight();

      if (SD.begin(5)) {
        File logFile = SD.open("/telemetry.csv", FILE_WRITE);
        logFile.println("temp=29.5");
        logFile.close();
      }
    }

    void loop() {
      digitalWrite(2, HIGH);
      digitalWrite(4, HIGH);
      digitalWrite(27, HIGH);
      digitalWrite(25, HIGH); // active buzzer HIGH -> 2400 Hz
      arm.write(120);
      ring.setPixelColor(0, ring.Color(0, 255, 128));
      ring.show();

      float t = sensor.readTemperature();
      long us = pulseIn(17, HIGH);
      int pot = analogRead(34);
      int ldr = analogRead(35);
      int btn = digitalRead(15);
      int pir = digitalRead(32);

      oled.clearDisplay();
      oled.setCursor(0, 0);
      oled.println("D=" + String(us));
      oled.display();

      myLcd.clear();
      myLcd.setCursor(0, 0);
      myLcd.print("T=" + String(t) + " P=" + String(pot));
      myLcd.setCursor(0, 1);
      myLcd.print("B=" + String(btn) + " M=" + String(pir) + " L=" + String(ldr));

      if (SD.exists("/telemetry.csv")) {
        Serial.println("SD_OK");
      }
      delay(500);
    }
  `;

  const rt = createSimulatorRuntime(code, comps, env, extraWires);
  const s = stepSimulation(rt, 40, env);
  assert.equal(s.error, null);
  assert.equal(s.pins[2].digital, 1, 'ESP32 onboard LED D2');
  assert.equal(resolveEffectiveGpio('led1', 'anode', comps, extraWires), 4, 'Breadboard bridged LED');
  assert.equal(s.pins[4].digital, 1, 'LED on GPIO 4');
  assert.equal(s.pins[27].digital, 1, 'Relay on GPIO 27');
  assert.equal(s.buzzerFreq, 2400, 'Active buzzer via digitalWrite HIGH');
  assert.equal(s.servoAngles[13], 120, 'Servo on GPIO 13');
  assert.equal(s.neopixelColors[26]?.[0], '#00ff80', 'NeoPixel on GPIO 26');
  assert.equal(s.oledCommands[0]?.text, `D=${Math.round(25 * 58.2)}`, 'HC-SR04 echo on GPIO 17 + OLED');
  assert.match(s.lcdLines[0], /^T=29\.5 P=2500/, 'DHT22 + Pot + custom-named LCD');
  assert.match(s.lcdLines[1], /^B=0 M=1 L=\d+/, 'Button INPUT_PULLUP + PIR + LDR');
  assert.equal(s.sdFiles?.['/telemetry.csv'], 'temp=29.5\n', 'MicroSD SPI write');
  assert.equal(s.sdActive, true, 'MicroSD activity LED active');
  assert.ok(s.serialLogs.some((l) => l.text === 'SD_OK'), 'SD.exists verified');

  // Verify disconnecting MicroSD CS pin causes SD.begin(5) to fail
  const unwiredComps = comps.map((c) => (c.id === 'sd1' ? { ...c, pinMap: {} } : c));
  const rtUnwired = createSimulatorRuntime(code, unwiredComps, env, extraWires);
  const sUnwired = stepSimulation(rtUnwired, 40, env);
  assert.deepEqual(sUnwired.sdFiles, {}, 'Disconnected MicroSD must not write files');
});

test('hardwareSnippets generates accurate hover callouts and Arduino code snippets for pins, LCD, and Breadboard holes', () => {
  const comps: PlacedComponent[] = [
    { id: 'bb1', type: 'breadboard', label: 'Breadboard', xMm: 60, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: {} },
    { id: 'lcd1', type: 'lcd1602', label: 'LCD 16x2', xMm: 20, zMm: -30, yMm: 0, rotationDeg: 0, pinMap: { sda: 'D21', scl: 'D22', vcc: 'VIN', gnd: 'GND_R' } },
  ];
  const extraWires: WireConnection[] = [
    { id: 'w1', from: { kind: 'esp32', pinLabel: 'D4' }, to: { kind: 'comp', compId: 'bb1', pinKey: 'a7' } },
  ];

  const lcdCallout = describeComponentCallout(comps[1], comps, extraWires, 'en');
  assert.match(lcdCallout.codeHint, /LiquidCrystal_I2C lcd/);
  assert.match(lcdCallout.subtitle, /SDA->D21/);

  const bbHoleCallout = describeComponentPinCallout(comps[0], 'd7', comps, extraWires, 'en');
  assert.match(bbHoleCallout.subtitle, /GPIO 4/, 'Same tie-strip hole d7 must inherit ESP32 GPIO 4 from a7');
  assert.match(bbHoleCallout.codeHint, /GPIO 4/);

  const pin21Callout = describeEsp32PinCallout('D21', comps, extraWires, 'en');
  assert.match(pin21Callout.title, /GPIO 21/);
  assert.match(pin21Callout.subtitle, /LCD 16x2\.SDA/);

  const snippet = buildComponentQuickSnippet(comps[1], comps, extraWires);
  assert.equal(snippet.isWired, true);
  assert.match(snippet.snippet, /lcd\.print/);
});

test('smartInsertIntoSketch places includes, globals, setup, and loop cleanly with deduplication', () => {
  const baseSketch = `void setup() {\n  Serial.begin(115200);\n}\n\nvoid loop() {\n  delay(100);\n}\n`;
  const lcdComp: PlacedComponent = {
    id: 'lcd-1',
    type: 'lcd1602',
    label: 'LCD 16x2',
    xMm: 30,
    zMm: -20,
    yMm: 0,
    rotationDeg: 0,
    pinMap: { sda: 'D21', scl: 'D22', vcc: 'VIN', gnd: 'GND_R' },
  };
  const spec = buildSmartInsertForComponent(lcdComp, [lcdComp], []);
  const once = smartInsertIntoSketch(baseSketch, spec);
  assert.match(once, /^#include <Wire\.h>/m);
  assert.match(once, /LiquidCrystal_I2C lcd\(0x27, 16, 2\);/);
  assert.match(once, /void setup\(\) \{[\s\S]*lcd\.init\(\);[\s\S]*\}/);
  assert.match(once, /void loop\(\) \{[\s\S]*lcd\.print\("ESP32 Studio OK"\);[\s\S]*\}/);

  // Inserting the exact same spec a second time must be idempotent (no duplicate declarations)
  const twice = smartInsertIntoSketch(once, spec);
  assert.equal(twice, once);

  // insertAtCursor splices cleanly at cursor index
  const curRes = insertAtCursor('pinMode(, OUTPUT);', '25', 8, 8);
  assert.equal(curRes.code, 'pinMode(25, OUTPUT);');
  assert.equal(curRes.cursor, 10);

  // Pin right-click inherits wired component driver automatically
  const pinSpec = buildSmartInsertForEsp32Pin('D21', [lcdComp], []);
  assert.ok(pinSpec.globals?.some((g) => g.includes('LiquidCrystal_I2C')));
});

test('generateCircuitStarterSketch builds a multi-component sketch (incl. Breadboard pass-through) that runs with 0 errors', () => {
  const comps: PlacedComponent[] = [
    { id: 'bb1', type: 'breadboard', label: 'Breadboard', xMm: 40, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: {} },
    { id: 'led1', type: 'led', label: 'Status LED', xMm: 75, zMm: -10, yMm: 0, rotationDeg: 0, pinMap: { cathode: 'GND_R' } },
    { id: 'dht1', type: 'dht22', label: 'DHT22', xMm: -40, zMm: -20, yMm: 0, rotationDeg: 0, pinMap: { data: 'D14', vcc: '3V3', gnd: 'GND_L' } },
    { id: 'oled1', type: 'oled', label: 'OLED 0.96', xMm: -20, zMm: -42, yMm: 0, rotationDeg: 0, pinMap: { sda: 'D21', scl: 'D22', vcc: '3V3', gnd: 'GND_R' } },
    { id: 'lcd1', type: 'lcd1602', label: 'LCD 16x2', xMm: -50, zMm: 25, yMm: 0, rotationDeg: 0, pinMap: { sda: 'D21', scl: 'D22', vcc: 'VIN', gnd: 'GND_L' } },
    { id: 'sd1', type: 'microsd', label: 'MicroSD', xMm: 45, zMm: 35, yMm: 0, rotationDeg: 0, pinMap: { cs: 'D5', sck: 'D18', mosi: 'D23', miso: 'D19', vcc: '3V3', gnd: 'GND_R' } },
  ];
  const extraWires: WireConnection[] = [
    { id: 'w1', from: { kind: 'esp32', pinLabel: 'D4' }, to: { kind: 'comp', compId: 'bb1', pinKey: 'a10' } },
    { id: 'w2', from: { kind: 'comp', compId: 'bb1', pinKey: 'e10' }, to: { kind: 'comp', compId: 'led1', pinKey: 'anode' } },
  ];

  const sketch = generateCircuitStarterSketch(comps, extraWires, 'en');
  assert.match(sketch, /const int STATUS_LED_PIN = 4;/, 'Must resolve Breadboard pass-through to GPIO 4');
  assert.match(sketch, /DHT dht\(14, DHT22\);/);
  assert.match(sketch, /Adafruit_SSD1306 display\(128, 64, &Wire, -1\);/);
  assert.match(sketch, /LiquidCrystal_I2C lcd\(0x27, 16, 2\);/);
  assert.match(sketch, /const int SD_CS_PIN = 5;/);

  // Execute the auto-generated sketch in the real simulator engine!
  const rt = createSimulatorRuntime(sketch, comps, defaultEnv, extraWires);
  const s = stepSimulation(rt, 120, defaultEnv);
  assert.equal(s.error, null, `Auto-generated sketch must run cleanly, got: ${s.error}`);
  assert.equal(s.pins[4].digital, 1, 'Breadboard-wired LED GPIO 4 should be driven HIGH on tick 0');
  assert.ok(s.oledCommands.length > 0, 'OLED should receive draw commands');
  assert.match(s.lcdLines[0], /ESP32 Ready/);
  assert.ok(s.sdFiles?.['/log.txt']?.includes('Auto-Sketch Boot OK'));
  assert.ok(s.serialLogs.some((l) => l.text.includes('DHT22 Temp=')));
});

test('describeEsp32SubpartCallout covers ALL 25 liftable ESP32 DevKit V1 sub-parts (ICs, Q1/Q2, 7 caps, 7 resistors) in both TH and EN', () => {
  assert.equal(ALL_ESP32_SUBPART_IDS.length, 25);
  for (const id of ALL_ESP32_SUBPART_IDS) {
    const th = describeEsp32SubpartCallout(id, 'th');
    const en = describeEsp32SubpartCallout(id, 'en');
    assert.ok(th.title.length > 4 && th.subtitle.length > 10 && th.codeHint.length > 4, `TH missing for ${id}`);
    assert.ok(en.title.length > 4 && en.subtitle.length > 10 && en.codeHint.length > 4, `EN missing for ${id}`);
  }
});

test('standVertical swaps footprint depth/height and 3D props are excluded from enclosure auto-sizing', () => {
  const flatRadar: PlacedComponent = {
    id: 'rad-1',
    type: 'radar',
    label: 'Radar',
    xMm: 10,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: { out: 'D32' },
  };
  const uprightRadar: PlacedComponent = { ...flatRadar, standVertical: true };
  const fpFlat = getComponentFootprint(flatRadar);
  const fpUp = getComponentFootprint(uprightRadar);
  assert.ok(fpUp.halfL < fpFlat.halfL, 'Standing radar upright should make floor depth thinner');
  assert.ok(fpUp.heightMm > fpFlat.heightMm, 'Standing radar upright should increase vertical height');

  const espFlat = getEsp32Footprint({ xMm: 0, zMm: 0, rotationDeg: 0 });
  const espUp = getEsp32Footprint({ xMm: 0, zMm: 0, rotationDeg: 0, standVertical: true });
  assert.ok(espUp.halfL < espFlat.halfL && espUp.heightMm > espFlat.heightMm);

  assert.equal(isPropComponent('prop_car'), true);
  assert.equal(isPropComponent('prop_water_tank'), true);
  assert.equal(isPropComponent('radar'), false);

  const farProp: PlacedComponent = {
    id: 'car-far',
    type: 'prop_car',
    label: 'Test Rover',
    xMm: 160,
    zMm: 140,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const envWithoutProp = getRequiredHardwareEnvelope(DEFAULT_BOARD_POSE, true, [uprightRadar], 2.5);
  const envWithProp = getRequiredHardwareEnvelope(
    DEFAULT_BOARD_POSE,
    true,
    [uprightRadar, farProp],
    2.5,
  );
  assert.equal(envWithProp.maxX, envWithoutProp.maxX, '3D props must not inflate enclosure envelope');
  assert.equal(envWithProp.maxZ, envWithoutProp.maxZ);
});

test('compute3DSpatialSensorReadings couples upright Radar and HC-SR04 live to 3D props in front of them', () => {
  const uprightRadar: PlacedComponent = {
    id: 'rad-front',
    type: 'radar',
    label: '24GHz Radar',
    xMm: 0,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0, // local +Z faces world +Z
    standVertical: true,
    pinMap: { out: 'D32' },
  };
  const uprightUs: PlacedComponent = {
    id: 'us-front',
    type: 'hcsr04',
    label: 'HC-SR04',
    xMm: -30,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0, // faces world +Z
    standVertical: true,
    pinMap: { trig: 'D16', echo: 'D17' },
  };
  const roverInFront: PlacedComponent = {
    id: 'car-1',
    type: 'prop_car',
    label: 'Rover',
    xMm: 4,
    zMm: 52,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const boxInFront: PlacedComponent = {
    id: 'box-1',
    type: 'prop_box',
    label: 'Box',
    xMm: -30,
    zMm: 45,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };

  const reading = compute3DSpatialSensorReadings([uprightRadar, uprightUs, roverInFront, boxInFront]);
  assert.equal(reading.hasProps, true);
  assert.equal(reading.radarDetected, true);
  assert.equal(reading.radarTargetLabel, 'Rover');
  assert.ok(reading.ultrasonicCm !== null && reading.ultrasonicCm >= 2 && reading.ultrasonicCm <= 12);

  // Move props strictly BEHIND the upright sensors (-Z) -> neither sensor should detect them
  const readingBehind = compute3DSpatialSensorReadings([
    uprightRadar,
    uprightUs,
    { ...roverInFront, zMm: -55 },
    { ...boxInFront, zMm: -55 },
  ]);
  assert.equal(readingBehind.radarDetected, false);
  assert.equal(readingBehind.ultrasonicCm, null);
});

test('smart-water-pump and robot-arm-radar starter presets simulate cleanly with pump filling & robotic arm actuation', () => {
  const pumpPreset = STARTER_PRESETS.find((p) => p.id === 'smart-water-pump');
  assert.ok(pumpPreset, 'smart-water-pump preset must exist');
  assert.ok(
    pumpPreset.components.some((c) => c.type === 'mosfet_driver'),
    'smart-water-pump must use a MOSFET driver stage',
  );
  assert.ok(
    pumpPreset.components.some((c) => c.type === 'water_level_sensor'),
    'smart-water-pump must use a liquid water level sensor',
  );
  assert.equal(
    resolveEffectiveGpio('pump-1', 'in', pumpPreset.components, pumpPreset.extraWires ?? []),
    26,
    'pump-1 IN pin must resolve GPIO 26 through mosfet-pump',
  );

  const pumpEnv: EnvironmentInputs = { ...defaultEnv, distanceCm: 25, waterLevelPct: 20 };
  const rtPump = createSimulatorRuntime(
    pumpPreset.code,
    pumpPreset.components,
    pumpEnv,
    pumpPreset.extraWires ?? [],
  );
  // Step enough time for loop() to drive MOSFET HIGH -> pump fills water tank
  let sPump = stepSimulation(rtPump, 100, pumpEnv);
  for (let i = 0; i < 6; i++) {
    sPump = stepSimulation(rtPump, 250, pumpEnv);
  }
  assert.equal(sPump.error, null, `smart-water-pump error: ${sPump.error}`);
  assert.equal(sPump.pumpActive, true, 'Water pump should be active via MOSFET driver');
  assert.ok((sPump.waterLevelPct ?? 0) > 25, `Water level should rise above 20%, got ${sPump.waterLevelPct}`);

  const armPreset = STARTER_PRESETS.find((p) => p.id === 'robot-arm-radar');
  assert.ok(armPreset, 'robot-arm-radar preset must exist');
  const armEnv: EnvironmentInputs = { ...defaultEnv, radarDetected: true };
  const rtArm = createSimulatorRuntime(
    armPreset.code,
    armPreset.components,
    armEnv,
    armPreset.extraWires ?? [],
  );
  const sArm = stepSimulation(rtArm, 120, armEnv);
  assert.equal(sArm.error, null, `robot-arm-radar error: ${sArm.error}`);
  assert.equal(sArm.servoAngles[13], 125, 'Robot arm base servo should rotate to 125° on radar detection');
  assert.equal(sArm.servoAngles[14], 30, 'Robot arm gripper should close to 30° on radar detection');
});

test('360° 3-axis rotation keeps any tilted/sideways/inverted board flush on y=0 and aims 3D sensors accurately', () => {
  const flat = get3DRotatedBoxMetrics(28, 10, 52, 0, 0, 0);
  assert.ok(Math.abs(flat.groundLiftY) < 1e-6);
  assert.ok(Math.abs(flat.totalHeightMm - 10) < 1e-6);

  // Sideways Roll Z = 90° -> stands on side edge, height becomes width (28mm), flush on y=0
  const sideways = get3DRotatedBoxMetrics(28, 10, 52, 0, 0, 90);
  assert.ok(Math.abs(sideways.totalHeightMm - 28) < 0.05, `expected ~28mm, got ${sideways.totalHeightMm}`);
  assert.ok(Math.abs(sideways.groundLiftY + sideways.minLocalY) < 1e-6);

  // Tilted 45° Pitch X + 30° Roll Z -> lowest rotated corner still sits at y = 0
  const tilted = get3DRotatedBoxMetrics(28, 10, 52, 45, 35, 30);
  assert.ok(tilted.groundLiftY > 10, 'tilted board must lift positively above y=0');
  assert.ok(Math.abs(tilted.groundLiftY + tilted.minLocalY) < 1e-6);

  // Rotated up-normal at Pitch X=45°, Yaw Y=90° points toward +X
  const n = getRotatedUpNormal(45, 90, 0);
  assert.ok(n.x > 0.65 && Math.abs(n.z) < 0.05 && n.y > 0.65);

  // Sideways-tilted ultrasonic sensor (Roll Z = -60° -> faces +X) detects prop at +X!
  const tiltedUs: PlacedComponent = {
    id: 'us-tilt',
    type: 'hcsr04',
    label: 'Tilted US',
    xMm: 0,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    rotXDeg: 0,
    rotZDeg: -60,
    pinMap: { trig: 'D5', echo: 'D18' },
  };
  const propRight: PlacedComponent = {
    id: 'box-right',
    type: 'prop_box',
    label: 'Right Cube',
    xMm: 45,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const r = compute3DSpatialSensorReadings([tiltedUs, propRight]);
  assert.ok(r.ultrasonicCm !== null && r.ultrasonicCm <= 20, `Expected tilted sensor to detect +X prop, got ${r.ultrasonicCm}`);
});

test('all 17 Raspberry Pi / Arduino / ESP32 / ESP8266 / STM32 / Teensy / micro:bit 3D boards build, expose pins, and dispose cleanly', () => {
  const mcuTypes = (Object.keys(COMPONENT_CATALOG) as Array<keyof typeof COMPONENT_CATALOG>).filter(
    (k) => COMPONENT_CATALOG[k].category === 'mcu',
  );
  assert.equal(mcuTypes.length, 17, `Expected 17 MCU/SBC boards, found ${mcuTypes.length}`);

  for (const type of mcuTypes) {
    assert.equal(isMcuBoardType(type), true, `${type} must be recognized by isMcuBoardType`);
    const spec = COMPONENT_CATALOG[type];
    assert.ok(spec.nameTh.length > 3 && spec.descTh.length > 10, `${type} must have Thai name & description`);
    assert.ok(spec.pins.length >= 5, `${type} must expose at least 5 clickable pins`);

    const placed: PlacedComponent = {
      id: `test-${type}`,
      type,
      label: spec.nameEn,
      xMm: 0,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    };
    const visual = buildMcuBoardVisual(placed);
    assert.ok(visual.group.children.length >= 6, `${type} must be a multi-part composite 3D board`);
    for (const p of spec.pins) {
      assert.ok(visual.pinOffsets[p.key], `${type} missing 3D pinOffset for ${p.key}`);
    }
    const calloutTh = describeComponentCallout(placed, [placed], [], 'th');
    assert.ok(calloutTh.title.length > 0 && calloutTh.codeHint.length > 0);
    const quick = buildComponentQuickSnippet(placed, [placed], []);
    assert.ok(quick.snippet.length > 10);
    visual.dispose();
  }

  // Verify entire 55-part catalog (54 interactive + cad_glb dynamic entry) has clean Thai & English copy
  const allTypes = Object.keys(COMPONENT_CATALOG) as Array<keyof typeof COMPONENT_CATALOG>;
  assert.equal(allTypes.length, 55, `Expected 55 total catalog parts, got ${allTypes.length}`);
  for (const t of allTypes) {
    assert.ok(COMPONENT_CATALOG[t].descTh.length > 8, `Missing descTh on ${t}`);
    assert.ok(COMPONENT_CATALOG[t].descEn.length > 8, `Missing descEn on ${t}`);
  }
});

test('all 11 MCU/SBC boards expose ESP32-grade liftable subparts, bare-PCB guards, and TH/EN subpart callouts', () => {
  const mcuTypes = (Object.keys(COMPONENT_CATALOG) as Array<keyof typeof COMPONENT_CATALOG>).filter(
    (k) => COMPONENT_CATALOG[k].category === 'mcu',
  );
  let totalSubparts = 0;

  for (const type of mcuTypes) {
    const placed: PlacedComponent = {
      id: `detail-${type}`,
      type,
      label: COMPONENT_CATALOG[type].nameEn,
      xMm: 0,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    };
    const visual = buildMcuBoardVisual(placed);
    const subKeys = Object.keys(visual.subparts);
    totalSubparts += subKeys.length;
    assert.ok(
      subKeys.length >= 13,
      `${type} should have >= 13 liftable ESP32-grade subparts, found ${subKeys.length}`,
    );

    // Ensure bare PCB mesh is tagged isBarePcb so hovering empty PCB never leaks false subparts
    let hasBarePcbMesh = false;
    visual.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && obj.userData?.isBarePcb === true) {
        hasBarePcbMesh = true;
      }
    });
    assert.equal(hasBarePcbMesh, true, `${type} must tag its PCB substrate with userData.isBarePcb = true`);

    for (const key of subKeys) {
      const sub = visual.subparts[key];
      assert.equal(sub.group.userData.compSubpartKey, key);
      const th = describeBoardSubpartCallout(type, key, 'th');
      const en = describeBoardSubpartCallout(type, key, 'en');
      assert.ok(th.title.length > 4 && th.subtitle.length > 10, `Missing TH copy for ${type}:${key}`);
      assert.ok(en.title.length > 4 && en.subtitle.length > 10, `Missing EN copy for ${type}:${key}`);
      assert.ok(!th.badge.startsWith('SUBPART ·'), `Unregistered generic fallback for ${type}:${key}`);
      const ins = buildSmartInsertForBoardSubpart(type, key);
      assert.ok(ins.cursorSnippet.length > 5);
    }

    visual.dispose();
  }

  assert.ok(totalSubparts >= 180, `Expected >= 180 total liftable subparts across 11 boards, got ${totalSubparts}`);
});

test('every ESP32 pin, all 11 MCU boards, and all breakout modules expose non-overlapping clickable 3D pin colliders', () => {
  // 1. ESP32 DevKit V1 main board: all 30 pins clickable with non-overlapping cylindrical colliders
  const esp = buildEsp32BoardGroup();
  const espHits: THREE.Mesh[] = [];
  esp.group.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh && obj.userData?.esp32PinLabel) {
      espHits.push(obj as THREE.Mesh);
    }
  });
  assert.equal(espHits.length, ESP32_PINS.length, 'ESP32 must have one collider mesh per pin');
  for (let i = 0; i < espHits.length; i++) {
    for (let j = i + 1; j < espHits.length; j++) {
      const a = espHits[i].position;
      const b = espHits[j].position;
      const distXZ = Math.hypot(a.x - b.x, a.z - b.z);
      assert.ok(distXZ >= 2.5, `ESP32 pin colliders ${espHits[i].userData.esp32PinLabel} & ${espHits[j].userData.esp32PinLabel} too close: ${distXZ}`);
    }
  }
  esp.dispose();

  // 2. Every catalog component with pins (all 11 MCU boards + all 17 wired breakout modules)
  const allTypes = Object.keys(COMPONENT_CATALOG) as Array<keyof typeof COMPONENT_CATALOG>;
  for (const type of allTypes) {
    if (type === 'breadboard' || type === 'cad_glb' || COMPONENT_CATALOG[type].category === 'prop') continue;
    const spec = COMPONENT_CATALOG[type];
    assert.ok(spec.pins.length > 0, `${type} expected to have pins`);

    const placed: PlacedComponent = {
      id: `collider-${type}`,
      type,
      label: spec.nameEn,
      xMm: 0,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    };
    const visual = buildComponentVisual(placed);
    const hitMeshesByKey = new Map<string, THREE.Mesh>();
    visual.group.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh && typeof obj.userData?.compPinKey === 'string') {
        hitMeshesByKey.set(obj.userData.compPinKey, obj as THREE.Mesh);
      }
    });

    // Every declared catalog pin & pinout pin must have BOTH pinOffset AND 3D collider mesh
    for (const p of spec.pins) {
      assert.ok(visual.pinOffsets[p.key], `${type} missing pinOffset for ${p.key}`);
      assert.ok(hitMeshesByKey.has(p.key), `${type} missing 3D clickable pin collider for ${p.key}`);
    }
    const boardPins = getMcuBoardPinout(type);
    if (boardPins) {
      assert.equal(hitMeshesByKey.size, boardPins.length, `${type} collider count mismatch`);
    }

    // Verify no adjacent pin colliders overlap in 3D space using bounding boxes shrunk slightly for epsilon
    const boxes: Array<{ key: string; box: THREE.Box3 }> = [];
    for (const [key, mesh] of hitMeshesByKey.entries()) {
      mesh.updateMatrixWorld(true);
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
      box.expandByScalar(-0.04);
      boxes.push({ key, box });
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        assert.equal(
          boxes[i].box.intersectsBox(boxes[j].box),
          false,
          `${type} pin colliders overlap: ${boxes[i].key} and ${boxes[j].key}`,
        );
      }
    }

    visual.dispose();
  }
});

test('open workbench expands past 110mm, exposes secondary ICSP/PoE/SWD/relay pins, preserves occupied-pin fanout, and computes InstancedMesh bounds', () => {
  // 1. Dynamic workbench bounds beyond legacy +-110mm limit
  const farPose = resolveNonOverlappingPose({
    movingId: '__esp32__',
    targetX: 260,
    targetZ: -220,
    prevX: 0,
    prevZ: 0,
    halfW: 16,
    halfL: 28,
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components: [],
    enclosureConfig: null,
  });
  assert.equal(farPose.xMm, 260);
  assert.equal(farPose.zMm, -220);

  // 2. Newly registered secondary headers + Relay NO/COM/NC terminals
  const expectedPinKeys: Array<[keyof typeof COMPONENT_CATALOG, string[]]> = [
    ['arduino_uno', ['icsp_miso', 'icsp_vcc', 'icsp_sck', 'icsp_mosi', 'icsp_rst', 'icsp_gnd', 'icsp1_miso', 'icsp1_sck']],
    ['arduino_mega', ['icsp_miso', 'icsp_mosi', 'icsp1_miso', 'icsp1_rst']],
    ['arduino_nano', ['icsp_miso', 'icsp_sck', 'icsp_mosi', 'icsp_gnd']],
    ['rpi_4b', ['poe_tr1', 'poe_tr2', 'poe_tr3', 'poe_tr4']],
    ['rpi_pico_w', ['swclk', 'swd_gnd', 'swdio']],
    ['stm32_bluepill', ['swd_3v3', 'swdio', 'swdclk', 'swd_gnd']],
    ['relay', ['no', 'com', 'nc', 'in', 'vcc', 'gnd']],
  ];
  for (const [type, keys] of expectedPinKeys) {
    const specKeys = new Set(COMPONENT_CATALOG[type].pins.map((p) => p.key));
    for (const k of keys) {
      assert.ok(specKeys.has(k), `${type} catalog missing pin ${k}`);
    }
  }

  // 3. Occupying a pin once and connecting another endpoint preserves existing pinMap wire via extraWires
  const relayComp: PlacedComponent = {
    id: 'relay-fanout',
    type: 'relay',
    label: 'Relay',
    xMm: 40,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: { in: 'D16', gnd: 'GND_R', vcc: 'VIN' },
  };
  const fanout = connectAnyWire(
    [relayComp],
    [],
    { kind: 'comp', compId: 'relay-fanout', pinKey: 'gnd' },
    { kind: 'comp', compId: 'relay-fanout', pinKey: 'com' },
  );
  assert.equal(fanout.components[0].pinMap.gnd, 'GND_R');
  assert.equal(fanout.extraWires.length, 1);

  // 4. Every InstancedMesh across ESP32 and detailed components must initialize boundingSphere
  const esp = buildEsp32BoardGroup();
  esp.group.traverse((obj) => {
    if ((obj as THREE.InstancedMesh).isInstancedMesh) {
      assert.ok((obj as THREE.InstancedMesh).boundingSphere, 'ESP32 InstancedMesh missing boundingSphere');
    }
  });
  esp.dispose();

  const instTypes: Array<keyof typeof COMPONENT_CATALOG> = [
    'breadboard',
    'dht22',
    'servo',
    'lcd1602',
    'neopixel',
    'water_pump',
    'robot_arm',
    'prop_box',
    'microbit_v2',
  ];
  for (const type of instTypes) {
    const visual = buildComponentVisual({
      id: `inst-${type}`,
      type,
      label: type,
      xMm: 0,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    });
    let instCount = 0;
    visual.group.traverse((obj) => {
      if ((obj as THREE.InstancedMesh).isInstancedMesh) {
        instCount++;
        assert.ok(
          (obj as THREE.InstancedMesh).boundingSphere,
          `${type} InstancedMesh missing boundingSphere`,
        );
      }
    });
    assert.ok(instCount >= 1, `${type} expected at least one InstancedMesh batch`);
    visual.dispose();
  }
});

test('DuPont sleeves fully cover male header shafts and rotated wires exit collinearly along pin normals', () => {
  // 1. DuPont sleeve height (6.5mm) exceeds pointed male pin protrusion (5.88mm) on boards
  assert.ok(DUPONT_PLUG_H >= 6.4, `Expected DUPONT_PLUG_H >= 6.4mm, got ${DUPONT_PLUG_H}`);

  // 2. Antipodal 180-degree rotation normal produces a valid orthonormal quaternion
  const q180 = new THREE.Quaternion();
  setQuaternionFromUnitVectorsSafe(q180, new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, -1, 0));
  const rotatedUp = new THREE.Vector3(0, 1, 0).applyQuaternion(q180);
  assert.ok(Math.abs(rotatedUp.y + 1) < 1e-5, `Expected rotated +Y to equal -Y, got ${rotatedUp.y}`);

  // 3. Wire curve tangents exit strictly along rotated pin normals (e.g. sideways 90deg & inverted 180deg)
  const pStart = new THREE.Vector3(0, 12, 0);
  const pEnd = new THREE.Vector3(45, 18, 20);
  const nSide = new THREE.Vector3(1, 0, 0);
  const nDown = new THREE.Vector3(0, -1, 0);
  const curve = buildWireCurve(pStart, pEnd, nSide, nDown);
  assert.ok(curve.v0 && curve.v1 && curve.v2 && curve.v3);
  const exitTangent = curve.v1.clone().sub(curve.v0).normalize();
  const entryTangent = curve.v3.clone().sub(curve.v2).normalize();
  assert.ok(exitTangent.dot(nSide) > 0.99, `Wire start tangent must align with rotated normal, dot=${exitTangent.dot(nSide)}`);
  assert.ok(entryTangent.dot(nDown.clone().negate()) > 0.95, `Wire end tangent must arrive along inverted normal`);

  // 4. Jumper wire mesh builds cleanly for male/female/pad combinations and disposes cleanly
  const wireHandle = buildJumperWireMesh(pStart, pEnd, '#ea580c', undefined, {
    startNormal: nSide,
    endNormal: nDown,
    startKind: 'male',
    endKind: 'female',
  });
  assert.equal(wireHandle.mesh.children.length, 4);
  wireHandle.dispose();
});

test('realistic pump hydraulics, Torricelli drain law, overflow flag, overhead meniscus raycast, and template merging work end-to-end', () => {
  const pumpCode = `
    void setup() { pinMode(26, OUTPUT); }
    void loop() { digitalWrite(26, HIGH); delay(200); }
  `;

  // 1. Tipped upside-down pump (rotXDeg = 180) must NOT fill the water tank
  const tippedPump: PlacedComponent = {
    id: 'pump-tip',
    type: 'water_pump',
    label: 'Tipped Pump',
    xMm: 18,
    zMm: -27,
    yMm: 0,
    rotationDeg: 0,
    rotXDeg: 180,
    pinMap: { vcc: 'VIN', in: 'D26', gnd: 'GND' },
  };
  const tank: PlacedComponent = {
    id: 'tank-phys',
    type: 'prop_water_tank',
    label: 'Water Tank',
    xMm: 18,
    zMm: 12,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const envStart: EnvironmentInputs = { ...defaultEnv, waterLevelPct: 30 };
  const rtTipped = createSimulatorRuntime(pumpCode, [tippedPump, tank], envStart);
  const sTipped = stepSimulation(rtTipped, 1000, envStart);
  assert.equal(sTipped.waterLevelPct, 30, 'Upside-down pump must not fill tank');

  // 2. Torricelli drain rate scales with sqrt(height): drains faster when 85% full than when 15% full
  const drainEnvHigh: EnvironmentInputs = { ...defaultEnv, waterLevelPct: 85, drainValveOpen: true };
  const rtDrainHigh = createSimulatorRuntime('void setup(){} void loop(){ delay(100); }', [tank], drainEnvHigh);
  const sDrainHigh = stepSimulation(rtDrainHigh, 1000, drainEnvHigh);
  const dropHigh = 85 - (sDrainHigh.waterLevelPct ?? 85);

  const drainEnvLow: EnvironmentInputs = { ...defaultEnv, waterLevelPct: 15, drainValveOpen: true };
  const rtDrainLow = createSimulatorRuntime('void setup(){} void loop(){ delay(100); }', [tank], drainEnvLow);
  const sDrainLow = stepSimulation(rtDrainLow, 1000, drainEnvLow);
  const dropLow = 15 - (sDrainLow.waterLevelPct ?? 15);
  assert.ok(dropHigh > dropLow * 1.8, `Expected Torricelli drain at 85% (${dropHigh.toFixed(2)}%) >> 15% (${dropLow.toFixed(2)}%)`);

  // 3. Overflow flag triggers when pumping into an already-full tank
  const uprightPump: PlacedComponent = { ...tippedPump, rotXDeg: 0 };
  const overflowEnv: EnvironmentInputs = { ...defaultEnv, waterLevelPct: 100 };
  const rtOverflow = createSimulatorRuntime(pumpCode, [uprightPump, tank], overflowEnv);
  stepSimulation(rtOverflow, 250, overflowEnv);
  const sOverflow = stepSimulation(rtOverflow, 250, overflowEnv);
  assert.equal(sOverflow.tankOverflow, true, 'Expected tankOverflow=true when pumping into 100% tank');

  // 4. Overhead angled HC-SR04 reads live water meniscus depth (cm decreases as waterLevelPct rises)
  const overheadTankRig: PlacedComponent[] = [
    tank,
    {
      id: 'ultra-overhead-test',
      type: 'hcsr04',
      label: 'HC-SR04 (Overhead)',
      xMm: 18,
      zMm: 42,
      yMm: 34,
      rotationDeg: 180,
      rotXDeg: 138,
      standVertical: false,
      pinMap: { vcc: 'VIN', trig: 'D5', echo: 'D18', gnd: 'GND' },
    },
  ];
  const readLow = compute3DSpatialSensorReadings(overheadTankRig, 10);
  const readHigh = compute3DSpatialSensorReadings(overheadTankRig, 90);
  assert.ok(readLow.ultrasonicCm !== null && readHigh.ultrasonicCm !== null);
  assert.ok(
    readLow.ultrasonicCm! > readHigh.ultrasonicCm! + 8,
    `Expected overhead ultrasonic cm to shrink as tank fills (10%=${readLow.ultrasonicCm}cm, 90%=${readHigh.ultrasonicCm}cm)`,
  );

  // 5. Merging a template into clean freeform workbench adopts preset code & adds hardware without colliding
  const firstPreset = STARTER_PRESETS[1];
  const mergedFromBlank = mergeTemplateIntoWorkspace({
    preset: firstPreset,
    existingBoardPose: { xMm: 0, zMm: 0, rotationDeg: 0 },
    existingBoardPresent: true,
    existingComponents: [],
    existingExtraWires: [],
    existingCode: DEFAULT_FREEFORM_CODE,
  });
  assert.equal(mergedFromBlank.addedComponentIds.length, firstPreset.components.length);
  assert.equal(mergedFromBlank.code, firstPreset.code);

  const secondPreset = STARTER_PRESETS[2];
  const mergedOntoExisting = mergeTemplateIntoWorkspace({
    preset: secondPreset,
    existingBoardPose: { xMm: 0, zMm: 0, rotationDeg: 0 },
    existingBoardPresent: true,
    existingComponents: mergedFromBlank.components,
    existingExtraWires: mergedFromBlank.extraWires,
    existingCode: mergedFromBlank.code,
  });
  assert.ok(mergedOntoExisting.code.includes(secondPreset.titleEn));
});

test('all 7 starter presets have zero overlapping footprints, solar-servo-tracker runs cleanly, and 9 new components build/simulate', () => {
  // 1. Every starter preset must have zero footprint overlap between any two placed objects
  for (const preset of STARTER_PRESETS) {
    const fps = [
      getEsp32Footprint(preset.boardPose),
      ...preset.components.map((c) => getComponentFootprint(c)),
    ];
    for (let i = 0; i < fps.length; i++) {
      for (let j = i + 1; j < fps.length; j++) {
        assert.equal(
          footprintsOverlap(fps[i], fps[j], 0.5),
          false,
          `Preset ${preset.id} has overlap between ${fps[i].id} and ${fps[j].id}`,
        );
      }
    }
  }

  // 2. Solar-servo-tracker executes PV + LDR + Servo + OLED cleanly
  const solarPreset = STARTER_PRESETS.find((p) => p.id === 'solar-servo-tracker');
  assert.ok(solarPreset, 'solar-servo-tracker preset must exist');
  const brightEnv: EnvironmentInputs = { ...defaultEnv, lightLux: 920 };
  const rtSolar = createSimulatorRuntime(
    solarPreset.code,
    solarPreset.components,
    brightEnv,
    solarPreset.extraWires ?? [],
  );
  const sSolar = stepSimulation(rtSolar, 220, brightEnv);
  assert.equal(sSolar.error, null, `solar-servo-tracker error: ${sSolar.error}`);
  assert.ok((sSolar.servoAngles[13] ?? 0) > 130, `Expected solar tracking angle > 130°, got ${sSolar.servoAngles[13]}`);
  assert.ok(sSolar.oledCommands.length > 0, 'Expected OLED draw commands from solar tracker');

  // 3. All 9 newly added catalog components construct and dispose 3D visuals cleanly
  const newTypes = [
    'mosfet_driver',
    'npn_transistor',
    'motor_driver',
    'water_level_sensor',
    'soil_moisture',
    'ina219',
    'solar_panel',
    'tp4056_charger',
    'buck_converter',
  ] as const;

  for (const type of newTypes) {
    assert.ok(COMPONENT_CATALOG[type], `Catalog missing ${type}`);
    const stub: PlacedComponent = {
      id: `test-${type}`,
      type,
      label: type,
      xMm: 0,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    };
    const handle = buildComponentVisual(stub);
    assert.ok(handle.group.children.length > 0, `${type} mesh should contain children`);
    handle.dispose();
  }

  // 4. Adafruit_INA219 & Capacitive soil_moisture simulate accurately
  const inaSoilCode = `
    #include <Adafruit_INA219.h>
    Adafruit_INA219 ina219;
    void setup() { Serial.begin(115200); ina219.begin(); }
    void loop() {
      float v = ina219.getBusVoltage_V();
      float ma = ina219.getCurrent_mA();
      int soil = analogRead(34);
      Serial.println("V=" + String(v, 2) + " mA=" + String(ma, 0) + " SOIL=" + String(soil));
      delay(200);
    }
  `;
  const inaSoilComps: PlacedComponent[] = [
    {
      id: 'ina-t',
      type: 'ina219',
      label: 'INA219',
      xMm: -20,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21' },
    },
    {
      id: 'soil-t',
      type: 'soil_moisture',
      label: 'Soil',
      xMm: 20,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', ao: 'D34', gnd: 'GND' },
    },
  ];
  const dryEnv: EnvironmentInputs = { ...defaultEnv, humidityPct: 20, lightLux: 700 };
  const rtIna = createSimulatorRuntime(inaSoilCode, inaSoilComps, dryEnv);
  const sIna = stepSimulation(rtIna, 150, dryEnv);
  assert.equal(sIna.error, null, `INA219/Soil error: ${sIna.error}`);
  assert.ok(sIna.serialLogs.some((l) => l.text.includes('V=') && l.text.includes('SOIL=')));
});

test('wire obstacle avoidance clears intervening PCBs and enclosure corners/bosses/sloped lids keep hardware strictly contained', () => {
  const boardPose = { xMm: 0, zMm: 0, rotationDeg: 0 };
  const blocker: PlacedComponent = {
    id: 'tall-relay',
    type: 'motor_driver',
    label: 'L298N',
    xMm: 0,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const obstacles = buildCircuitWireObstacles(boardPose, false, [blocker]);
  const curve = buildWireCurve(
    new THREE.Vector3(-42, 6, 0),
    new THREE.Vector3(42, 6, 0),
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(0, 1, 0),
    obstacles,
  );
  const mid = curve.getPoint(0.5);
  assert.ok(
    mid.y >= 29 || Math.abs(mid.z) >= 24,
    `Expected obstacle-routed wire midpoint to clear L298N height (y=${mid.y.toFixed(1)}, z=${mid.z.toFixed(1)})`,
  );

  // Corner & screw boss containment across pill_stadium, chamfered_oct, screw_lid, sloped_console
  const cornerBoard = { xMm: 28, zMm: 34, rotationDeg: 25 };
  const tallSensor: PlacedComponent = {
    id: 'tall-radar',
    type: 'radar',
    label: 'Radar',
    xMm: -28,
    zMm: 28,
    yMm: 0,
    rotationDeg: 0,
    standVertical: true,
    pinMap: {},
  };
  for (const [style, shapeProfile] of [
    ['snap_fit', 'pill_stadium'],
    ['screw_lid', 'chamfered_oct'],
    ['sloped_console', 'rounded_rect'],
  ] as const) {
    const patch = computeAutoFitEnclosurePatch(
      cornerBoard,
      [tallSensor],
      { ...DEFAULT_ENCLOSURE_CONFIG, style, shapeProfile },
      true,
    );
    const fitCfg: EnclosureConfig = clampEnclosureConfigToHardware(
      { ...DEFAULT_ENCLOSURE_CONFIG, ...patch, style, shapeProfile },
      cornerBoard,
      true,
      [tallSensor],
    );
    const built = buildEnclosureGeometries(fitCfg, [tallSensor], cornerBoard, true);
    assert.equal(
      built.warnings.filter((w) => w.includes('extends') || w.includes('taller')).length,
      0,
      `Expected zero enclosure protrusion warnings for ${style}/${shapeProfile}, got: ${built.warnings.join('; ')}`,
    );
    built.baseGeometry.dispose();
    built.lidGeometry.dispose();
    built.mountsGeometry.dispose();

    // Clamping a corner-hugging drag stays inside inner profile
    const clampedPt = clampInsideEnclosure(
      fitCfg.offsetXMm + fitCfg.innerWidthMm / 2,
      fitCfg.offsetZMm + fitCfg.innerLengthMm / 2,
      10,
      10,
      fitCfg,
    );
    assert.ok(
      Math.abs(clampedPt.xMm - fitCfg.offsetXMm) + 10 <= fitCfg.innerWidthMm / 2,
      `Clamped X must remain inside enclosure for ${style}/${shapeProfile}`,
    );
  }
});

test('6 new real-world components build/simulate, all 8 templates are electrically accurate with zero wire clipping, and all 7x3 enclosure combos contain hardware', () => {
  // 1. All 6 newly added real-world components build, expose pins, and dispose cleanly
  const addedSix = [
    'boost_converter',
    'dc_power_12v',
    'level_shifter',
    'capacitor_module',
    'dc_fan',
    'mq2_gas',
  ] as const;
  for (const type of addedSix) {
    const spec = COMPONENT_CATALOG[type];
    assert.ok(spec, `Missing catalog entry for ${type}`);
    const placed: PlacedComponent = {
      id: `six-${type}`,
      type,
      label: spec.nameEn,
      xMm: 0,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    };
    const visual = buildComponentVisual(placed);
    assert.ok(visual.group.children.length >= 3, `${type} should be a composite 3D visual`);
    for (const p of spec.pins) {
      assert.ok(visual.pinOffsets[p.key], `${type} missing 3D pinOffset for ${p.key}`);
    }
    visual.dispose();
  }

  // 2. Bi-directional BSS138 level shifter resolves HC-SR04 5V ECHO -> ESP32 3.3V D18
  const gatePreset = STARTER_PRESETS.find((p) => p.id === 'radar-servo-pack');
  assert.ok(gatePreset, 'radar-servo-pack preset must exist');
  assert.equal(
    resolveEffectiveGpio('ultra-1', 'echo', gatePreset.components, gatePreset.extraWires ?? []),
    18,
    'HC-SR04 ECHO routed through BSS138 level shifter must resolve to ESP32 GPIO 18',
  );
  assert.ok(gatePreset.components.some((c) => c.type === 'boost_converter'));
  assert.ok(gatePreset.components.some((c) => c.type === 'level_shifter'));

  // 3. Real-world electrical accuracy checks across key templates
  const pumpPreset = STARTER_PRESETS.find((p) => p.id === 'smart-water-pump');
  assert.ok(pumpPreset, 'smart-water-pump must exist');
  assert.equal(
    pumpPreset.components.some((c) => c.type === 'hcsr04'),
    false,
    'smart-water-pump must NOT use HC-SR04 ultrasonic sensor',
  );
  assert.ok(pumpPreset.components.some((c) => c.type === 'dc_power_12v'));
  assert.ok(pumpPreset.components.some((c) => c.type === 'buck_converter'));
  assert.ok(pumpPreset.components.some((c) => c.type === 'capacitor_module'));
  assert.ok(pumpPreset.components.some((c) => c.type === 'mosfet_driver'));
  assert.ok(pumpPreset.components.some((c) => c.type === 'water_level_sensor'));

  const armPreset = STARTER_PRESETS.find((p) => p.id === 'robot-arm-radar');
  assert.ok(armPreset, 'robot-arm-radar must exist');
  assert.ok(armPreset.components.some((c) => c.type === 'dc_power_12v'));
  const armComp = armPreset.components.find((c) => c.type === 'robot_arm');
  assert.notEqual(armComp?.pinMap.grip, 'D12', 'Robotic arm must avoid boot-strapping pin D12');

  const greenhousePreset = STARTER_PRESETS.find((p) => p.id === 'smart-greenhouse-irrigation');
  assert.ok(greenhousePreset, 'smart-greenhouse-irrigation must exist');
  const pianoPreset = STARTER_PRESETS.find((p) => p.id === 'mini-piano-touch');
  assert.ok(pianoPreset, 'mini-piano-touch must exist');
  assert.equal(STARTER_PRESETS.length, 9, 'Expected 9 starter templates');

  // 4. Every single one of the 8 templates executes cleanly in simulatorEngine AND has zero wire-obstacle interior clipping
  for (const preset of STARTER_PRESETS) {
    const rt = createSimulatorRuntime(
      preset.code,
      preset.components,
      defaultEnv,
      preset.extraWires ?? [],
    );
    const st = stepSimulation(rt, 240, defaultEnv);
    assert.equal(st.error, null, `Preset ${preset.id} simulation error: ${st.error}`);

    // Verify wire curves avoid intersecting intervening hardware obstacles
    const obstacles = buildCircuitWireObstacles(preset.boardPose, true, preset.components);
    const esp = buildEsp32BoardGroup();
    esp.group.position.set(preset.boardPose.xMm, 0, preset.boardPose.zMm);
    esp.group.rotation.y = (preset.boardPose.rotationDeg * Math.PI) / 180;
    esp.group.updateMatrix();
    const visuals = new Map<string, ReturnType<typeof buildComponentVisual>>();
    for (const c of preset.components) {
      const v = buildComponentVisual(c);
      v.group.position.set(c.xMm, 0, c.zMm);
      v.group.rotation.y = (c.rotationDeg * Math.PI) / 180;
      v.group.updateMatrix();
      visuals.set(c.id, v);
    }

    const up = new THREE.Vector3(0, 1, 0);
    for (const ew of preset.extraWires ?? []) {
      if (ew.from.kind !== 'comp' || ew.to.kind !== 'comp') continue;
      const vA = visuals.get(ew.from.compId);
      const vB = visuals.get(ew.to.compId);
      const offA = vA?.pinOffsets[ew.from.pinKey];
      const offB = vB?.pinOffsets[ew.to.pinKey];
      if (!vA || !vB || !offA || !offB) continue;
      const pA = offA.clone().applyMatrix4(vA.group.matrix);
      const pB = offB.clone().applyMatrix4(vB.group.matrix);
      const curve = buildWireCurve(pA, pB, up, up, obstacles);
      // Sample interior span [0.18..0.82] (clear of own-module pin sockets)
      for (let s = 5; s <= 21; s++) {
        const pt = curve.getPoint(s / 26);
        for (const ob of obstacles) {
          // Skip obstacles directly enclosing the start or end pins
          const nearStart =
            pA.x >= ob.minX - 1.5 && pA.x <= ob.maxX + 1.5 && pA.z >= ob.minZ - 1.5 && pA.z <= ob.maxZ + 1.5;
          const nearEnd =
            pB.x >= ob.minX - 1.5 && pB.x <= ob.maxX + 1.5 && pB.z >= ob.minZ - 1.5 && pB.z <= ob.maxZ + 1.5;
          if (nearStart || nearEnd) continue;
          const insideStrict =
            pt.x > ob.minX + 0.5 &&
            pt.x < ob.maxX - 0.5 &&
            pt.z > ob.minZ + 0.5 &&
            pt.z < ob.maxZ - 0.5 &&
            pt.y < ob.maxY - 0.2;
          assert.equal(
            insideStrict,
            false,
            `Preset ${preset.id} wire ${ew.id} clipped interior obstacle at (${pt.x.toFixed(1)}, ${pt.y.toFixed(1)}, ${pt.z.toFixed(1)})`,
          );
        }
      }
    }

    esp.dispose();
    for (const v of visuals.values()) v.dispose();
  }

  // 5. MQ-2 Gas Sensor & DC Fan simulation check
  const mq2Code = `
    void setup() { Serial.begin(115200); pinMode(26, OUTPUT); }
    void loop() {
      int gas = analogRead(32);
      int alert = digitalRead(33);
      digitalWrite(26, alert ? HIGH : LOW);
      Serial.println("GAS=" + String(gas) + " ALERT=" + String(alert));
      delay(200);
    }
  `;
  const mq2Comps: PlacedComponent[] = [
    {
      id: 'mq2-t',
      type: 'mq2_gas',
      label: 'MQ-2',
      xMm: -25,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND', ao: 'D32', do: 'D33' },
    },
    {
      id: 'fan-t',
      type: 'dc_fan',
      label: 'Fan',
      xMm: 25,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND', in: 'D26' },
    },
  ];
  const hotSmokeEnv: EnvironmentInputs = { ...defaultEnv, gasPpm: 450 };
  const rtMq2 = createSimulatorRuntime(mq2Code, mq2Comps, hotSmokeEnv);
  const stMq2 = stepSimulation(rtMq2, 160, hotSmokeEnv);
  assert.equal(stMq2.error, null, `MQ-2/Fan error: ${stMq2.error}`);
  assert.equal(stMq2.pins[26]?.digital, 1, 'Expected MQ-2 alert to trigger exhaust fan on GPIO 26');

  // 6. Exhaustive 7 styles x 3 shape profiles enclosure containment (zero protrusions!)
  const styles = [
    'snap_fit',
    'screw_lid',
    'flanged_mount',
    'sloped_console',
    'split_ribbed',
    'desk_stand',
    'open_frame',
  ] as const;
  const profiles = ['rounded_rect', 'chamfered_oct', 'pill_stadium'] as const;
  const rotatedBoard = { xMm: -22, zMm: 12, rotationDeg: 35 };
  const cornerComp: PlacedComponent = {
    id: 'corner-fan',
    type: 'dc_fan',
    label: 'Fan',
    xMm: 26,
    zMm: -18,
    yMm: 0,
    rotationDeg: 20,
    pinMap: {},
  };

  for (const style of styles) {
    for (const shapeProfile of profiles) {
      const baseCfg: EnclosureConfig = { ...DEFAULT_ENCLOSURE_CONFIG, style, shapeProfile };
      const patch = computeAutoFitEnclosurePatch(rotatedBoard, [cornerComp], baseCfg, true);
      const fitCfg = clampEnclosureConfigToHardware(
        { ...baseCfg, ...patch, style, shapeProfile },
        rotatedBoard,
        true,
        [cornerComp],
      );
      const built = buildEnclosureGeometries(fitCfg, [cornerComp], rotatedBoard, true);
      const protrusions = built.warnings.filter(
        (w) => w.includes('extends') || w.includes('taller'),
      );
      assert.equal(
        protrusions.length,
        0,
        `Protrusion detected for ${style}/${shapeProfile}: ${protrusions.join(' | ')}`,
      );
      built.baseGeometry.dispose();
      built.lidGeometry.dispose();
      built.mountsGeometry.dispose();
    }
  }
});

test('all 8 starter templates keep every jumper wire strictly below closed & sloped enclosure lids', () => {
  const up = new THREE.Vector3(0, 1, 0);
  const closedStyles = ['snap_fit', 'screw_lid', 'sloped_console'] as const;

  for (const preset of STARTER_PRESETS) {
    const obstacles = buildCircuitWireObstacles(preset.boardPose, true, preset.components);
    const visuals = new Map<string, ReturnType<typeof buildComponentVisual>>();
    for (const c of preset.components) {
      const v = buildComponentVisual(c);
      const spec = COMPONENT_CATALOG[c.type];
      const rx = getEffectiveRotXDeg(c);
      const rz = getEffectiveRotZDeg(c);
      const m = get3DRotatedBoxMetrics(
        spec.footprintMm.width,
        spec.footprintMm.height,
        spec.footprintMm.length,
        rx,
        c.rotationDeg,
        rz,
      );
      v.group.position.set(c.xMm, m.groundLiftY + (c.yMm ?? 0), c.zMm);
      v.group.rotation.order = 'YXZ';
      v.group.rotation.set(
        (rx * Math.PI) / 180,
        (c.rotationDeg * Math.PI) / 180,
        (rz * Math.PI) / 180,
      );
      v.group.updateMatrixWorld(true);
      visuals.set(c.id, v);
    }

    for (const style of closedStyles) {
      const cfg = clampEnclosureConfigToHardware(
        { ...DEFAULT_ENCLOSURE_CONFIG, ...preset.enclosureOverrides, style },
        preset.boardPose,
        true,
        preset.components,
      );
      const built = buildEnclosureGeometries(cfg, preset.components, preset.boardPose, true);
      const floorT = cfg.floorThicknessMm;
      const standoff = cfg.includePcbStandoffs ? cfg.standoffHeightMm : 0.5;
      const circuitY = floorT + standoff;
      const lipDrop = style === 'snap_fit' ? cfg.lipHeightMm : 0;

      const assertCurveBelowLid = (curve: THREE.Curve<THREE.Vector3>, label: string) => {
        for (let i = 0; i <= 24; i++) {
          const pt = curve.getPoint(i / 24);
          const wy = circuitY + pt.y + 0.56;
          const zLocal = pt.z - built.bounds.centerZMm;
          const tSlope = Math.max(
            0,
            Math.min(1, (zLocal + built.bounds.innerLengthMm / 2) / built.bounds.innerLengthMm),
          );
          const roofY =
            floorT +
            built.bounds.innerHeightMm -
            tSlope * (built.bounds.innerHeightMm - built.bounds.frontInnerHeightMm) -
            lipDrop;
          assert.ok(
            wy <= roofY + 0.05,
            `${preset.id}/${style} wire ${label} poked lid (wy=${wy.toFixed(1)} > roof=${roofY.toFixed(1)})`,
          );
        }
      };

      for (const c of preset.components) {
        const v = visuals.get(c.id)!;
        for (const [pk, espPin] of Object.entries(c.pinMap)) {
          const off = v.pinOffsets[pk];
          const ep = ESP32_PINS.find((x) => x.label === espPin);
          if (!off || !ep) continue;
          const pA = off.clone().applyMatrix4(v.group.matrixWorld);
          const pB = new THREE.Vector3(
            preset.boardPose.xMm + ep.xMm,
            8.6,
            preset.boardPose.zMm + ep.zMm,
          );
          const nA = up.clone().applyQuaternion(v.group.quaternion);
          assertCurveBelowLid(buildWireCurve(pA, pB, nA, up, obstacles), `${c.id}.${pk}->${espPin}`);
        }
      }

      for (const ew of preset.extraWires ?? []) {
        if (ew.from.kind !== 'comp' || ew.to.kind !== 'comp') continue;
        const vA = visuals.get(ew.from.compId);
        const vB = visuals.get(ew.to.compId);
        const oA = vA?.pinOffsets[ew.from.pinKey];
        const oB = vB?.pinOffsets[ew.to.pinKey];
        if (!vA || !vB || !oA || !oB) continue;
        const pA = oA.clone().applyMatrix4(vA.group.matrixWorld);
        const pB = oB.clone().applyMatrix4(vB.group.matrixWorld);
        const nA = up.clone().applyQuaternion(vA.group.quaternion);
        const nB = up.clone().applyQuaternion(vB.group.quaternion);
        assertCurveBelowLid(buildWireCurve(pA, pB, nA, nB, obstacles), ew.id);
      }

      built.baseGeometry.dispose();
      built.lidGeometry.dispose();
      built.mountsGeometry.dispose();
    }

    for (const v of visuals.values()) v.dispose();
  }
});

test('all 100 public KiCad GLB models & local Draco decoder files exist with valid mm bounds and pins', () => {
  assert.equal(GLB_CATALOG.length, 100, `Expected 100 KiCad GLB assets, got ${GLB_CATALOG.length}`);
  const publicDir = path.resolve(process.cwd(), 'public');

  // Verify local Draco WASM decoder files exist so offline/sandboxed clients never hit external CDN
  for (const file of ['draco_decoder.js', 'draco_decoder.wasm', 'draco_wasm_wrapper.js']) {
    const fullPath = path.join(publicDir, 'draco', file);
    assert.equal(fs.existsSync(fullPath), true, `Missing local Draco decoder file: ${fullPath}`);
  }

  let totalCategoryCount = 0;
  for (const count of Object.values(GLB_CATEGORY_COUNTS)) {
    totalCategoryCount += count;
  }
  assert.equal(totalCategoryCount, 100, 'Category counts must sum to 100');

  for (const asset of GLB_CATALOG) {
    const relPath = asset.modelUrl.replace(/^\//, '');
    const fullPath = path.join(publicDir, relPath);
    assert.equal(fs.existsSync(fullPath), true, `Missing GLB file on disk: ${fullPath}`);
    assert.ok(asset.footprintMm.width > 0 && asset.footprintMm.length > 0 && asset.footprintMm.height > 0, `Invalid mm footprint for ${asset.id}`);
    assert.ok(asset.nameTh.length > 1 && asset.nameEn.length > 1, `Missing localized names for ${asset.id}`);
    assert.ok(asset.pins.length >= 2, `Expected >= 2 pins on ${asset.id}, got ${asset.pins.length}`);
  }

  // Spot-check key boards & modules
  const picoW = getGlbAssetById('raspberrypi-pico-w');
  assert.ok(picoW, 'raspberrypi-pico-w must exist');
  assert.equal(picoW.isBoard, true);
  assert.equal(getGlbPins('raspberrypi-pico-w').length, 40);

  const esp32Glb = getGlbAssetById('esp32-devkit-30pin-visual');
  assert.ok(esp32Glb, 'esp32-devkit-30pin-visual must exist');
  assert.equal(getGlbPins('esp32-devkit-30pin-visual').length, 30);
});

test('6 newly added interactive MCU boards + cad_glb items build visuals, avoid overlaps, and fit Enclosure CAD', () => {
  const newBoards = [
    'esp32_c6',
    'esp32_cam',
    'esp8266_nodemcu',
    'wemos_d1_mini',
    'xiao_esp32c3',
    'teensy_41',
  ] as const;

  const placedAll: PlacedComponent[] = [];
  for (const bType of newBoards) {
    assert.equal(isMcuBoardType(bType), true, `${bType} must be recognized as MCU board`);
    const pins = getMcuBoardPinout(bType);
    assert.ok(pins && pins.length >= 14, `${bType} should expose >= 14 pins`);
    const spawn = findNonOverlappingSpawn(bType, DEFAULT_BOARD_POSE, true, placedAll, null);
    const comp: PlacedComponent = {
      id: `new-${bType}`,
      type: bType,
      label: COMPONENT_CATALOG[bType].nameEn,
      xMm: spawn.xMm,
      zMm: spawn.zMm,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    };
    const visual = buildComponentVisual(comp);
    assert.ok(Object.keys(visual.pinOffsets).length === pins.length, `${bType} visual pin offset count mismatch`);
    visual.dispose();
    placedAll.push(comp);
  }

  // Spawn diverse KiCad GLB models (large board, RF module, relay, ultra-tiny 0201 SMD)
  const glbIds = [
    'raspberrypi-pico-w',
    'esp32-s3-wroom-1',
    'relay-dpdt-omron-g2rl',
    'r-0201-0603metric',
  ];
  const glbComps: PlacedComponent[] = [];
  for (const assetId of glbIds) {
    const asset = getGlbAssetById(assetId)!;
    const spawn = findNonOverlappingSpawn('cad_glb', DEFAULT_BOARD_POSE, true, glbComps, null, assetId);
    const comp: PlacedComponent = {
      id: `glb-${assetId}`,
      type: 'cad_glb',
      cadAssetId: assetId,
      label: asset.nameEn,
      xMm: spawn.xMm,
      zMm: spawn.zMm,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    };
    const visual = buildComponentVisual(comp);
    assert.equal(Object.keys(visual.pinOffsets).length, asset.pins.length, `Pin offset count mismatch for ${assetId}`);
    const fp = getGlbFootprintMm(assetId);
    assert.ok(fp.width > 0 && fp.length > 0);
    visual.dispose();
    glbComps.push(comp);
  }

  // Verify zero pairwise overlap among spawned GLB components
  for (let i = 0; i < glbComps.length; i++) {
    for (let j = i + 1; j < glbComps.length; j++) {
      const a = getComponentFootprint(glbComps[i]);
      const b = getComponentFootprint(glbComps[j]);
      assert.equal(footprintsOverlap(a, b, 0.5), false, `Spawned GLB parts overlap: ${glbComps[i].cadAssetId} & ${glbComps[j].cadAssetId}`);
    }
  }

  // Verify auto-fit Enclosure CAD accommodates GLB components with zero protrusion warnings
  const cfg = clampEnclosureConfigToHardware(
    { ...DEFAULT_ENCLOSURE_CONFIG, style: 'snap_fit' },
    DEFAULT_BOARD_POSE,
    true,
    glbComps,
  );
  const built = buildEnclosureGeometries(cfg, glbComps, DEFAULT_BOARD_POSE, true);
  assert.equal(built.warnings.length, 0, `Unexpected enclosure warnings for GLB parts: ${built.warnings.join('; ')}`);
  built.baseGeometry.dispose();
  built.lidGeometry.dispose();
  built.mountsGeometry.dispose();
});

test('canonical netlist enforces DHT22 NaN when unpowered/unwired, blocks ESP32 GPIO 34/35/36/39 output, checks pump/button power, exports Wokwi JSON, and disables button hover-lift', () => {
  const dhtCode = `
    #include <DHT.h>
    DHT dht(27, DHT22);
    void setup() { Serial.begin(115200); dht.begin(); }
    void loop() {
      float t = dht.readTemperature();
      float h = dht.readHumidity();
      if (isnan(t) || isnan(h)) {
        Serial.println("DHT_ERR=" + String(t));
      } else {
        Serial.println("DHT_OK=" + String(t, 1) + "/" + String(h, 0));
      }
      delay(200);
    }
  `;

  // 1a. DHT22 missing VCC must return NaN (isnan === true), NEVER 0°C / 0%
  const dhtNoVcc: PlacedComponent = {
    id: 'dht-no-vcc',
    type: 'dht22',
    label: 'DHT22 No VCC',
    xMm: 30,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: { data: 'D27', gnd: 'GND' },
  };
  const rtNoVcc = createSimulatorRuntime(dhtCode, [dhtNoVcc], { ...defaultEnv, temperatureC: 29.4, humidityPct: 68 });
  const sNoVcc = stepSimulation(rtNoVcc, 120);
  assert.ok(
    sNoVcc.serialLogs.some((l) => l.text === 'DHT_ERR=nan'),
    `Expected DHT22 without VCC to print DHT_ERR=nan, got: ${sNoVcc.serialLogs.map((l) => l.text).join(', ')}`,
  );
  assert.ok((sNoVcc.hardwareWarnings?.length ?? 0) > 0, 'Expected hardware warning for unpowered DHT22');

  // 1b. DHT22 missing GND must return NaN
  const dhtNoGnd: PlacedComponent = {
    ...dhtNoVcc,
    id: 'dht-no-gnd',
    pinMap: { vcc: '3V3', data: 'D27' },
  };
  const rtNoGnd = createSimulatorRuntime(dhtCode, [dhtNoGnd], defaultEnv);
  const sNoGnd = stepSimulation(rtNoGnd, 120);
  assert.ok(sNoGnd.serialLogs.some((l) => l.text === 'DHT_ERR=nan'), 'DHT22 without GND must return NaN');

  // 1c. DHT22 missing DATA wire must return NaN
  const dhtNoData: PlacedComponent = {
    ...dhtNoVcc,
    id: 'dht-no-data',
    pinMap: { vcc: '3V3', gnd: 'GND' },
  };
  const rtNoData = createSimulatorRuntime(dhtCode, [dhtNoData], defaultEnv);
  const sNoData = stepSimulation(rtNoData, 120);
  assert.ok(sNoData.serialLogs.some((l) => l.text === 'DHT_ERR=nan'), 'DHT22 without DATA must return NaN');

  // 1d. DHT22 wired to ESP32 input-only GPIO34 must return NaN
  const dhtInputOnlyCode = dhtCode.replace('DHT dht(27, DHT22);', 'DHT dht(34, DHT22);');
  const dhtOn34: PlacedComponent = {
    ...dhtNoVcc,
    id: 'dht-on-34',
    pinMap: { vcc: '3V3', data: 'D34', gnd: 'GND' },
  };
  const rtOn34 = createSimulatorRuntime(dhtInputOnlyCode, [dhtOn34], defaultEnv);
  const sOn34 = stepSimulation(rtOn34, 120);
  assert.ok(sOn34.serialLogs.some((l) => l.text === 'DHT_ERR=nan'), 'DHT22 on input-only GPIO34 must return NaN');

  // 1e. Properly wired DHT22 (VCC + GND + bidirectional D27) returns real temperature & humidity
  const dhtOk: PlacedComponent = {
    ...dhtNoVcc,
    id: 'dht-ok',
    pinMap: { vcc: '3V3', data: 'D27', gnd: 'GND' },
  };
  const rtOk = createSimulatorRuntime(dhtCode, [dhtOk], { ...defaultEnv, temperatureC: 29.4, humidityPct: 68 });
  const sOk = stepSimulation(rtOk, 120);
  assert.ok(
    sOk.serialLogs.some((l) => l.text === 'DHT_OK=29.4/68'),
    `Expected properly wired DHT22 to print DHT_OK=29.4/68, got: ${sOk.serialLogs.map((l) => l.text).join(', ')}`,
  );

  // 2. ESP32 input-only GPIOs (34, 35, 36, 39) MUST refuse OUTPUT/HIGH/PWM/INPUT_PULLUP
  const badOutputCode = `
    void setup() {
      pinMode(34, OUTPUT);
      pinMode(35, INPUT_PULLUP);
      pinMode(36, OUTPUT);
      pinMode(39, OUTPUT);
      digitalWrite(34, HIGH);
      analogWrite(36, 200);
      ledcAttachPin(39, 0);
      ledcWrite(0, 180);
    }
    void loop() { delay(100); }
  `;
  const rtBadIo = createSimulatorRuntime(badOutputCode, [], defaultEnv);
  const sBadIo = stepSimulation(rtBadIo, 120);
  for (const gpio of [34, 35, 36, 39]) {
    assert.ok(ESP32_INPUT_ONLY_GPIOS.has(gpio));
    assert.equal(sBadIo.pins[gpio].digital, 0, `ESP32 GPIO${gpio} must NEVER drive HIGH`);
    assert.equal(sBadIo.pins[gpio].pwmDuty, 0, `ESP32 GPIO${gpio} must NEVER output PWM`);
    assert.equal(sBadIo.pins[gpio].mode, 'INPUT', `ESP32 GPIO${gpio} must remain INPUT`);
  }
  assert.ok(
    (sBadIo.hardwareWarnings?.length ?? 0) >= 4,
    `Expected clear hardwareWarnings for GPIO 34/35/36/39 misuse, got ${sBadIo.hardwareWarnings?.length}`,
  );

  // 3. Unpowered water pump (missing VCC & GND) must NOT pump water
  const unpoweredPump: PlacedComponent = {
    id: 'pump-nopwr',
    type: 'water_pump',
    label: 'Unpowered Pump',
    xMm: 18,
    zMm: -27,
    yMm: 0,
    rotationDeg: 0,
    pinMap: { in: 'D26' },
  };
  const tank: PlacedComponent = {
    id: 'tank-nopwr',
    type: 'prop_water_tank',
    label: 'Tank',
    xMm: 18,
    zMm: 12,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const rtNoPwrPump = createSimulatorRuntime(
    'void setup(){ pinMode(26, OUTPUT); digitalWrite(26, HIGH); } void loop(){ delay(100); }',
    [unpoweredPump, tank],
    { ...defaultEnv, waterLevelPct: 25 },
  );
  const sNoPwrPump = stepSimulation(rtNoPwrPump, 800);
  assert.equal(sNoPwrPump.waterLevelPct, 25, 'Unpowered water pump must not fill tank');

  // 4. All starter presets pass canonical netlist audit with 0 wiring errors
  for (const preset of STARTER_PRESETS) {
    const net = buildCircuitNetlist(true, preset.components, preset.extraWires ?? []);
    const audit = auditCircuitWiring(net);
    assert.equal(
      audit.length,
      0,
      `Preset ${preset.id} has unexpected wiring audit errors: ${audit.map((a) => a.messageEn).join('; ')}`,
    );
  }

  // 5. Honest Simulation Support Matrix classification
  assert.equal(getComponentSimulationSupport({ type: 'dht22' }).tier, 'live_sim');
  assert.equal(getComponentSimulationSupport({ type: 'buck_converter' }).tier, 'power_passive');
  assert.equal(getComponentSimulationSupport({ type: 'cad_glb', cadAssetId: 'r-0201-0603metric' }).tier, 'visual_cad_only');
  assert.equal(getComponentSimulationSupport({ type: 'rpi_5' }).tier, 'visual_cad_only');

  // 6. Wokwi diagram.json export produces valid JSON with parts & connections
  const wokwiRaw = exportWokwiDiagramJson(true, [dhtOk], []);
  const wokwiObj = JSON.parse(wokwiRaw);
  assert.equal(wokwiObj.editor, 'wokwi');
  assert.ok(wokwiObj.parts.some((p: any) => p.type === 'board-esp32-devkit-c-v4'));
  assert.ok(wokwiObj.parts.some((p: any) => p.type === 'wokwi-dht22' && p.id === 'dht-ok'));
  assert.ok(wokwiObj.connections.length >= 3);

  // 7. Button hover-lift guard disables lifting for ALL buttons while preserving non-button parts
  for (const btnSub of ['en_btn', 'boot_btn', 'btn_reset', 'btn_boot', 'btn_bootsel', 'btn_rst', 'btn_a', 'btn_b', 'pwr_btn']) {
    assert.equal(isButtonSubpart(btnSub), true, `Button subpart "${btnSub}" must NOT hover-lift`);
  }
  for (const nonBtnSub of ['wroom', 'usb_port', 'cp2102', 'ams1117', 'pwr_led', 'gpio2_led']) {
    assert.equal(isButtonSubpart(nonBtnSub), false, `Non-button subpart "${nonBtnSub}" should still lift`);
  }
  assert.equal(shouldHoverLiftComponent({ type: 'button' }), false, 'Standalone button must NOT hover-lift');
  assert.equal(shouldHoverLiftComponent({ type: 'breadboard' }), false, 'Breadboard must NOT hover-lift');
  assert.equal(shouldHoverLiftComponent({ type: 'rpi_5' }), false, 'MCU/SBC board must NOT hover-lift');
  assert.equal(shouldHoverLiftComponent({ type: 'dht22' }), true, 'DHT22 sensor should hover-lift normally');

  // 8. Canonical netlist checkComponentPower & getConnectedEsp32Gpio work identically
  const netOk = buildCircuitNetlist(true, [dhtOk], []);
  assert.equal(checkComponentPower(netOk, 'dht-ok').powered, true);
  assert.equal(getConnectedEsp32Gpio(netOk, 'dht-ok', 'data'), 27);
});

test('verifySketchInBrowser validates braces, semicolons, setup/loop, ESP32 pins, and all starter presets cleanly', () => {
  // 1. All 8 starter presets pass with 0 errors
  for (const preset of STARTER_PRESETS) {
    const res = verifySketchInBrowser(preset.code, 'esp32_devkit_v1');
    const errs = res.diagnostics.filter((d) => d.severity === 'error');
    assert.equal(res.compilerEngine, 'browser-checker');
    assert.equal(
      res.ok,
      true,
      `Preset ${preset.id} failed browser check: ${errs.map((e) => `L${e.line}:${e.message}`).join('; ')}`,
    );
  }

  // 2. Unbalanced brace / parenthesis detected with accurate line numbers
  const badBrace = verifySketchInBrowser('void setup() {\n  pinMode(2, OUTPUT);\nvoid loop() {\n}\n');
  assert.equal(badBrace.ok, false);
  assert.ok(badBrace.diagnostics.some((d) => d.severity === 'error' && /Unclosed '\{'/.test(d.message)));

  const badParen = verifySketchInBrowser('void setup() {\n  pinMode(2, OUTPUT;\n}\nvoid loop() {}\n');
  assert.equal(badParen.ok, false);
  assert.ok(badParen.diagnostics.some((d) => d.severity === 'error' && d.line === 2));

  // 3. Missing semicolon detected at exact line
  const badSemi = verifySketchInBrowser('void setup() {\n  pinMode(2, OUTPUT)\n}\nvoid loop() {}\n');
  assert.equal(badSemi.ok, false);
  assert.ok(badSemi.diagnostics.some((d) => d.severity === 'error' && d.line === 2 && /Expected ';'/.test(d.message)));

  // 4. Missing setup() / loop() flagged
  const noEntry = verifySketchInBrowser('int x = 1;\n');
  assert.equal(noEntry.ok, false);
  assert.ok(noEntry.diagnostics.some((d) => /void setup\(\)/.test(d.message)));
  assert.ok(noEntry.diagnostics.some((d) => /void loop\(\)/.test(d.message)));

  // 5. Braces/semicolons inside comments and strings do not false-trigger
  const withStrings = verifySketchInBrowser(
    'void setup() {\n  // unmatched { ( [ no semicolon\n  Serial.println("unclosed { ( no semi");\n}\nvoid loop() {}\n',
  );
  assert.equal(withStrings.ok, true);

  // 6. ESP32 GPIO34 input-only warning + unsupported header simulator warning
  const warnSketch = verifySketchInBrowser(
    '#include <CustomRadioLib.h>\nvoid setup() {\n  pinMode(34, OUTPUT);\n}\nvoid loop() {\n  digitalWrite(34, HIGH);\n}\n',
    'esp32_devkit_v1',
  );
  assert.equal(warnSketch.ok, true);
  assert.ok(warnSketch.diagnostics.some((d) => d.severity === 'warning' && /CustomRadioLib\.h/.test(d.message)));
  assert.ok(warnSketch.diagnostics.some((d) => d.severity === 'warning' && /GPIO34 is INPUT-ONLY/.test(d.message)));
});

test('realism audit fixes: multi-board Wi-Fi/ESP-NOW, SD seek/persist, C++ int truncation, OLED cursor, SPDT relay, INA219 shunt, and decoupled sensors', () => {
  // #01 Multi-board runtime + shared ESP-NOW radio + real Wi-Fi STA credentials
  const esp32S3: PlacedComponent = {
    id: 'board-s3',
    type: 'esp32_s3',
    label: 'ESP32-S3 Receiver',
    xMm: 75,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const senderCode = `
    #include <WiFi.h>
    #include <esp_now.h>
    void setup() {
      Serial.begin(115200);
      WiFi.mode(WIFI_STA);
      WiFi.begin("StudioAP", "wrong-pass");
      int badStatus = WiFi.status();
      WiFi.begin("StudioAP", "12345678");
      int goodStatus = WiFi.status();
      Serial.println("WIFI=" + String(badStatus) + "," + String(goodStatus) + " IP=" + WiFi.localIP());
      esp_now_init();
      uint8_t peer1[6] = {0x24, 0x0A, 0xC4, 0x00, 0x00, 0x02};
      uint8_t unregistered[6] = {0x24, 0x0A, 0xC4, 0x99, 0x99, 0x99};
      esp_now_add_peer(peer1, 1);
      int r1 = esp_now_send(peer1, "HELLO_NOW");
      int r2 = esp_now_send(unregistered, "NO_PEER");
      Serial.println("SEND=" + String(r1) + "," + String(r2));
    }
    void loop() { delay(500); }
  `;
  const receiverCode = `
    #include <WiFi.h>
    #include <esp_now.h>
    void onRecv(String mac, String data) {
      Serial.println("RX:" + data);
    }
    void setup() {
      Serial.begin(115200);
      WiFi.mode(WIFI_STA);
      esp_now_init();
      esp_now_register_recv_cb(onRecv);
    }
    void loop() { delay(500); }
  `;
  const wifiEnv: EnvironmentInputs = {
    ...defaultEnv,
    wifiSsid: 'StudioAP',
    wifiPass: '12345678',
    wifiApOnline: true,
  };
  const rtMulti = createSimulatorRuntime(senderCode, [esp32S3], wifiEnv, [], true, {
    boardCodes: { 'board-s3': receiverCode },
  });
  const stMulti = stepSimulation(rtMulti, 200, wifiEnv);
  assert.equal(stMulti.error, null);
  const wifiLog = stMulti.serialLogs.find((l) => l.text.startsWith('WIFI='));
  assert.ok(wifiLog && /WIFI=6,3 IP=192\.168\.\d+\.\d+/.test(wifiLog.text), `Unexpected Wi-Fi log: ${wifiLog?.text}`);
  const sendLog = stMulti.serialLogs.find((l) => l.text.startsWith('SEND='));
  assert.ok(sendLog && sendLog.text === 'SEND=0,12393', `Expected peer send 0 and unregistered 12393 (ESP_ERR_ESPNOW_NOT_FOUND), got: ${sendLog?.text}`);
  const rxState = stMulti.boardStates?.['board-s3'];
  assert.ok(rxState, 'Expected secondary ESP32-S3 runtime state');
  assert.ok(rxState.serialLogs.some((l) => l.text === 'RX:HELLO_NOW'), 'Expected receiver callback to receive HELLO_NOW');

  // Offline/removed receiver must NOT produce fake RX or packet delivery
  const rtNoPeer = createSimulatorRuntime(senderCode, [], wifiEnv);
  const stNoPeer = stepSimulation(rtNoPeer, 200, wifiEnv);
  assert.equal(stNoPeer.espNowPackets?.length ?? 0, 0, 'Offline receiver must not yield delivered ESP-NOW packets');

  // #02 & #03 MicroSD complete File API (read/peek/seek/size/readStringUntil) + missing file guard + persistence
  const sdComp: PlacedComponent = {
    id: 'sd-1',
    type: 'microsd',
    label: 'MicroSD',
    xMm: -35,
    zMm: 30,
    yMm: 0,
    rotationDeg: 0,
    pinMap: { vcc: '3V3', gnd: 'GND', cs: 'D5', sck: 'D18', mosi: 'D23', miso: 'D19' },
  };
  const sdWriteCode = `
    #include <SD.h>
    void setup() {
      Serial.begin(115200);
      if (!SD.begin(5)) { Serial.println("SD_FAIL"); return; }
      File f = SD.open("/a.txt", FILE_WRITE);
      f.println("DATA_A7");
      f.close();
      File g = SD.open("/b.txt", FILE_WRITE);
      g.println("JQ7");
      g.close();
    }
    void loop() { delay(500); }
  `;
  const rtSdWrite = createSimulatorRuntime(sdWriteCode, [sdComp], defaultEnv);
  const stSdWrite = stepSimulation(rtSdWrite, 100, defaultEnv);
  assert.equal(stSdWrite.error, null);
  assert.equal(stSdWrite.sdFiles?.['/a.txt'], 'DATA_A7\n');
  assert.equal(stSdWrite.sdFiles?.['/b.txt'], 'JQ7\n');

  const sdReadCode = `
    #include <SD.h>
    void setup() {
      Serial.begin(115200);
      SD.begin(5);
      File missing = SD.open("/missing.txt", FILE_READ);
      File f = SD.open("/a.txt", FILE_READ);
      int sz = f.size();
      int b0 = f.read();
      int pk = f.peek();
      int pos = f.position();
      f.seek(0);
      String lineA = f.readStringUntil('\\n');
      int eofVal = f.read();
      f.close();
      File g = SD.open("/b.txt", FILE_READ);
      int g0 = g.read();
      g.seek(0);
      String lineB = g.readStringUntil('\\n');
      g.close();
      Serial.println("M=" + String(missing) + " SZ=" + String(sz) + " B0=" + String(b0) + " PK=" + String(pk) + " POS=" + String(pos) + " LA=" + lineA + " EOF=" + String(eofVal) + " G0=" + String(g0) + " LB=" + lineB);
    }
    void loop() { delay(500); }
  `;
  const rtSdRead = createSimulatorRuntime(sdReadCode, [sdComp], defaultEnv, [], true, {
    initialSdFiles: stSdWrite.sdFiles,
  });
  const stSdRead = stepSimulation(rtSdRead, 100, defaultEnv);
  assert.equal(stSdRead.error, null);
  const sdRes = stSdRead.serialLogs[0]?.text ?? '';
  assert.equal(sdRes, 'M=0 SZ=8 B0=68 PK=65 POS=1 LA=DATA_A7 EOF=-1 G0=74 LB=JQ7');

  // Unwired CS pin must cause SD.begin(5) to fail cleanly
  const sdUnwired: PlacedComponent = { ...sdComp, id: 'sd-unwired', pinMap: { vcc: '3V3', gnd: 'GND' } };
  const rtSdNoWire = createSimulatorRuntime(sdWriteCode, [sdUnwired], defaultEnv);
  const stSdNoWire = stepSimulation(rtSdNoWire, 100, defaultEnv);
  assert.equal(stSdNoWire.serialLogs[0]?.text, 'SD_FAIL');

  // #04 Collision-free autoAssignComponentPinMap
  const s1PinMap = autoAssignComponentPinMap('soil_moisture', []);
  const s1Comp: PlacedComponent = {
    id: 'soil-a', type: 'soil_moisture', label: 'Soil A', xMm: 0, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: s1PinMap,
  };
  const s2PinMap = autoAssignComponentPinMap('soil_moisture', [s1Comp]);
  const s2Comp: PlacedComponent = {
    id: 'soil-b', type: 'soil_moisture', label: 'Soil B', xMm: 10, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: s2PinMap,
  };
  const wlPinMap = autoAssignComponentPinMap('water_level_sensor', [s1Comp, s2Comp]);
  assert.notEqual(s1PinMap.ao, s2PinMap.ao, 'Two soil sensors must receive distinct analog GPIOs');
  assert.notEqual(wlPinMap.ao, s1PinMap.ao);
  assert.notEqual(wlPinMap.ao, s2PinMap.ao);

  // #05 Browser compiler rejects WiFi/ESP-NOW/ledc on AVR Arduino Uno
  const unoBad = verifySketchInBrowser(
    '#include <WiFi.h>\n#include <esp_now.h>\nvoid setup() { WiFi.begin("a", "b"); esp_now_init(); ledcSetup(0, 5000, 8); }\nvoid loop() {}\n',
    'arduino_uno',
  );
  assert.equal(unoBad.ok, false);
  assert.ok(unoBad.diagnostics.some((d) => d.severity === 'error' && d.source === 'board_check'));

  // #06 Integer truncation for C++ int vs float
  const intTruncCode = `
    void setup() {
      Serial.begin(115200);
      int cm = 11640 / 58;
      float cmf = 11640.0 / 58;
      Serial.println("I=" + String(cm) + " F=" + String(cmf, 1));
    }
    void loop() { delay(500); }
  `;
  const rtInt = createSimulatorRuntime(intTruncCode, [], defaultEnv);
  const stInt = stepSimulation(rtInt, 80, defaultEnv);
  assert.equal(stInt.serialLogs[0]?.text, 'I=200 F=200.7');

  // #07 OLED cursor X advance & println wrap
  const oledComp: PlacedComponent = {
    id: 'oled-cur', type: 'oled', label: 'OLED', xMm: 30, zMm: -20, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21' },
  };
  const oledCode = `
    #include <Adafruit_SSD1306.h>
    Adafruit_SSD1306 display(128, 64, &Wire, -1);
    void setup() {
      display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
      display.clearDisplay();
      display.setCursor(0, 0);
      display.print("COUNT ");
      display.println(42);
      display.print("NEXT");
      display.display();
    }
    void loop() { delay(500); }
  `;
  const rtOled = createSimulatorRuntime(oledCode, [oledComp], defaultEnv);
  const stOled = stepSimulation(rtOled, 80, defaultEnv);
  const textCmds = stOled.oledCommands
    .filter((c) => c.type === 'text')
    .map((c) => ({ x: c.x, y: c.y, text: c.text }));
  assert.deepEqual(textCmds, [
    { x: 0, y: 0, text: 'COUNT ' },
    { x: 36, y: 0, text: '42' },
    { x: 0, y: 10, text: 'NEXT' },
  ]);

  // #09 & #13 SPDT relay contact COM/NO/NC switching
  const relayComp: PlacedComponent = {
    id: 'rel-spdt', type: 'relay', label: 'Relay', xMm: -20, zMm: 10, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: 'VIN', gnd: 'GND', in: 'D26', com: 'VIN' },
  };
  const noLed: PlacedComponent = {
    id: 'led-no', type: 'led', label: 'NO LED', xMm: 20, zMm: 10, yMm: 0, rotationDeg: 0,
    pinMap: { cathode: 'GND' },
  };
  const ncLed: PlacedComponent = {
    id: 'led-nc', type: 'led', label: 'NC LED', xMm: 40, zMm: 10, yMm: 0, rotationDeg: 0,
    pinMap: { cathode: 'GND' },
  };
  const relayWires: WireConnection[] = [
    {
      id: 'w-no',
      from: { kind: 'comp', compId: 'rel-spdt', pinKey: 'no' },
      to: { kind: 'comp', compId: 'led-no', pinKey: 'anode' },
      color: '#22c55e',
    },
    {
      id: 'w-nc',
      from: { kind: 'comp', compId: 'rel-spdt', pinKey: 'nc' },
      to: { kind: 'comp', compId: 'led-nc', pinKey: 'anode' },
      color: '#f97316',
    },
  ];
  const pinsOff = { 26: { gpio: 26, mode: 'OUTPUT' as const, digital: 0 as const, pwmDuty: 0, toneFreq: 0 } };
  const pinsOn = { 26: { gpio: 26, mode: 'OUTPUT' as const, digital: 1 as const, pwmDuty: 0, toneFreq: 0 } };
  const netRelay = buildCircuitNetlist(true, [relayComp, noLed, ncLed], relayWires);
  assert.equal(evaluateRelaySwitchedPower(netRelay, pinsOff, 'led-no', 'anode').energized, false);
  assert.equal(evaluateRelaySwitchedPower(netRelay, pinsOff, 'led-nc', 'anode').energized, true);
  assert.equal(evaluateRelaySwitchedPower(netRelay, pinsOn, 'led-no', 'anode').energized, true);
  assert.equal(evaluateRelaySwitchedPower(netRelay, pinsOn, 'led-nc', 'anode').energized, false);

  // Disconnecting COM shuts down both NO and NC loads even when coil energizes
  const netNoCom = buildCircuitNetlist(
    true,
    [{ ...relayComp, pinMap: { vcc: 'VIN', gnd: 'GND', in: 'D26' } }, noLed, ncLed],
    relayWires,
  );
  assert.equal(evaluateRelaySwitchedPower(netNoCom, pinsOn, 'led-no', 'anode').energized, false);
  assert.equal(evaluateRelaySwitchedPower(netNoCom, pinsOff, 'led-nc', 'anode').energized, false);

  // #10 INA219 closed vs open shunt check
  const inaOpen: PlacedComponent = {
    id: 'ina-open', type: 'ina219', label: 'INA', xMm: 0, zMm: 0, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21', vin_p: 'VIN' },
  };
  assert.equal(isIna219ShuntClosed(buildCircuitNetlist(true, [inaOpen], []), 'ina-open'), false);
  const inaClosed: PlacedComponent = {
    ...inaOpen, id: 'ina-closed', pinMap: { ...inaOpen.pinMap, vin_m: '3V3' },
  };
  assert.equal(isIna219ShuntClosed(buildCircuitNetlist(true, [inaClosed], []), 'ina-closed'), true);

  // #11 Decoupled soil_moisture & mq2_gas from DHT22 temperature/humidity
  const soilRaw = `
    void setup() { Serial.begin(115200); }
    void loop() { Serial.println("S=" + String(analogRead(35)) + " G=" + String(analogRead(32))); delay(200); }
  `;
  const soilGasComps: PlacedComponent[] = [
    { id: 's-ind', type: 'soil_moisture', label: 'Soil', xMm: -20, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: { vcc: '3V3', gnd: 'GND', ao: 'D35' } },
    { id: 'g-ind', type: 'mq2_gas', label: 'Gas', xMm: 20, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: { vcc: 'VIN', gnd: 'GND', ao: 'D32' } },
  ];
  const envA: EnvironmentInputs = { ...defaultEnv, temperatureC: 10, humidityPct: 95, soilMoisturePct: 20, gasPpm: 80 };
  const envB: EnvironmentInputs = { ...defaultEnv, temperatureC: 45, humidityPct: 10, soilMoisturePct: 20, gasPpm: 80 };
  const stEnvA = stepSimulation(createSimulatorRuntime(soilRaw, soilGasComps, envA), 100, envA);
  const stEnvB = stepSimulation(createSimulatorRuntime(soilRaw, soilGasComps, envB), 100, envB);
  assert.equal(stEnvA.serialLogs[0]?.text, stEnvB.serialLogs[0]?.text, 'Soil and MQ-2 must NOT depend on DHT temperature/humidity');

  // #12 Breadboard center trench isolation across rows e <-> f
  const bbComp: PlacedComponent = {
    id: 'bb-iso', type: 'breadboard', label: 'Breadboard', xMm: 0, zMm: 40, yMm: 0, rotationDeg: 0, pinMap: {},
  };
  const ledIso: PlacedComponent = {
    id: 'led-iso', type: 'led', label: 'LED', xMm: -30, zMm: 40, yMm: 0, rotationDeg: 0, pinMap: { cathode: 'GND' },
  };
  const isoWires: WireConnection[] = [
    {
      id: 'w-bb1',
      from: { kind: 'esp32', pinLabel: 'D2' },
      to: { kind: 'comp', compId: 'bb-iso', pinKey: 'e1' },
      color: '#ef4444',
    },
    {
      id: 'w-bb2',
      from: { kind: 'comp', compId: 'bb-iso', pinKey: 'f1' },
      to: { kind: 'comp', compId: 'led-iso', pinKey: 'anode' },
      color: '#22c55e',
    },
  ];
  const netIso = buildCircuitNetlist(true, [bbComp, ledIso], isoWires);
  assert.equal(getConnectedEsp32Gpio(netIso, 'led-iso', 'anode'), null, 'Breadboard trench must isolate e1 from f1');
  const bridgedWires: WireConnection[] = [
    ...isoWires,
    {
      id: 'w-bridge',
      from: { kind: 'comp', compId: 'bb-iso', pinKey: 'e1' },
      to: { kind: 'comp', compId: 'bb-iso', pinKey: 'f1' },
      color: '#facc15',
    },
  ];
  const netBridged = buildCircuitNetlist(true, [bbComp, ledIso], bridgedWires);
  assert.equal(getConnectedEsp32Gpio(netBridged, 'led-iso', 'anode'), 2, 'Bridge across e1<->f1 must conduct GPIO 2');

  // Starter preset audits pass cleanly (automation-console & solar-servo-tracker fixed wiring)
  for (const presetId of ['automation-console', 'solar-servo-tracker', 'smart-greenhouse-irrigation']) {
    const preset = STARTER_PRESETS.find((p) => p.id === presetId);
    assert.ok(preset, `Preset ${presetId} must exist`);
    const auditErrors = auditCircuitWiring(
      buildCircuitNetlist(true, preset.components, preset.extraWires ?? []),
    ).filter((w) => w.severity === 'error');
    assert.equal(
      auditErrors.length,
      0,
      `Preset ${presetId} audit errors: ${auditErrors.map((e) => e.messageEn).join(' | ')}`,
    );
  }

  // Catalog cleanup (#10): bare passive parts/headers excluded from USABLE_GLB_CATALOG; LCD 1602 & micro:bit connectors ready
  assert.ok(USABLE_GLB_CATALOG.length < GLB_CATALOG.length, 'Usable catalog must filter out bare passives/headers');
  assert.ok(USABLE_GLB_CATALOG.every((a) => isUsableGlbAsset(a)), 'Every item in USABLE_GLB_CATALOG must be usable');
  for (const cat of ['resistor', 'header', 'ic', 'capacitor'] as const) {
    const bareItem = GLB_CATALOG.find((a) => a.category === cat);
    assert.ok(bareItem, `Expected sample ${cat} asset in GLB_CATALOG`);
    assert.equal(isUsableGlbAsset(bareItem), false, `Bare ${cat} (${bareItem.id}) must be filtered out`);
  }
  assert.equal(isUsableGlbAsset(getGlbAssetById('lcd1602-visual')!), true);
  assert.ok((getGlbPins('lcd1602-visual') ?? []).length >= 4, 'LCD 1602 GLB must expose vcc/gnd/scl/sda pins');
  assert.ok(getPlugTailLength('alligator') > getPlugTailLength('female'), 'Alligator sleeve must exceed female DuPont housing');
  assert.equal(getComponentSimulationSupport({ type: 'esp32_s3' }).tier, 'live_sim');
  assert.equal(getComponentSimulationSupport({ type: 'esp32_s3' }).badgeTh, 'รันโค้ดได้');
  assert.equal(getComponentSimulationSupport({ type: 'rpi_5' }).tier, 'visual_cad_only');
});

test('FIX-01..FIX-16: Wire I2C, uint8 wrap, pulseIn timeout, WiFi AP/scan/config, lcd.noDisplay, SD.rename, Servo us, ESP-NOW struct, cross-board GPIO, Relay fan & currentLine', () => {
  const baseEnv: EnvironmentInputs = {
    temperatureC: 24,
    humidityPct: 55,
    distanceCm: 20,
    lightLux: 500,
    motionDetected: false,
    radarDetected: false,
    waterLevelPct: 25,
    soilMoisturePct: 45,
    gasPpm: 150,
    potValues: {},
    buttonStates: {},
    wifiSsid: 'LabAP',
    wifiPass: 'pass1234',
    wifiApOnline: true,
  };

  // FIX-01 Wire scan + custom SDA/SCL
  const oled1819: PlacedComponent = {
    id: 'oled-18', type: 'oled', label: 'OLED18', xMm: 20, zMm: 0, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: '3V3', gnd: 'GND', sda: 'D18', scl: 'D19' },
  };
  const wireCode = `
    #include <Wire.h>
    void setup() {
      Serial.begin(115200);
      Wire.begin(18, 19);
      Wire.beginTransmission(0x3C);
      int ack3C = Wire.endTransmission();
      Wire.beginTransmission(0x68);
      int ack68 = Wire.endTransmission();
      Serial.println("I2C=" + String(ack3C) + "," + String(ack68));
    }
    void loop() { delay(200); }
  `;
  const stWire = stepSimulation(createSimulatorRuntime(wireCode, [oled1819], baseEnv), 50, baseEnv);
  assert.equal(stWire.serialLogs[0]?.text, 'I2C=0,2');

  // FIX-02 Fixed-width integer overflow & cast + FIX-06 precision/radix + FIX-03 pulseIn timeout + currentLine
  const hcsrComp: PlacedComponent = {
    id: 'us-t', type: 'hcsr04', label: 'US', xMm: 0, zMm: 30, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: 'VIN', gnd: 'GND', trig: 'D18', echo: 'D19' },
  };
  const typesCode = `
    void setup() {
      Serial.begin(115200);
      uint8_t u8 = 250;
      u8 += 10;
      int8_t s8 = 127;
      s8 += 1;
      int c = (uint8_t) 260;
      Serial.print("U=");
      Serial.print(u8);
      Serial.print(" S=");
      Serial.print(s8);
      Serial.print(" C=");
      Serial.print(c);
      Serial.print(" F=");
      Serial.print(12.346, 2);
      Serial.print(" H=");
      Serial.println(60, HEX);
      Serial.println("P=" + String(pulseIn(19, HIGH, 5000)));
    }
    void loop() { delay(300); }
  `;
  const stTypesClose = stepSimulation(
    createSimulatorRuntime(typesCode, [hcsrComp], { ...baseEnv, distanceCm: 20 }),
    50,
    { ...baseEnv, distanceCm: 20 },
  );
  assert.equal(stTypesClose.serialLogs[0]?.text, 'U=4 S=-128 C=4 F=12.35 H=3C');
  assert.equal(stTypesClose.serialLogs[1]?.text, 'P=1164');
  assert.ok(typeof stTypesClose.currentLine === 'number' && stTypesClose.currentLine >= 1);

  const stTypesFar = stepSimulation(
    createSimulatorRuntime(typesCode, [hcsrComp], { ...baseEnv, distanceCm: 200 }),
    50,
    { ...baseEnv, distanceCm: 200 },
  );
  assert.equal(stTypesFar.serialLogs[1]?.text, 'P=0');

  // FIX-04, FIX-05, FIX-12 WiFi STA/AP/config/scan/reconnect/WIFI_OFF + distinct multi-board IPs
  const childEsp: PlacedComponent = {
    id: 'mcu-2', type: 'esp32_s3', label: 'Node2', xMm: 80, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: {},
  };
  const wifiMainCode = `
    #include <WiFi.h>
    void setup() {
      Serial.begin(115200);
      WiFi.mode(WIFI_OFF);
      int offRes = WiFi.begin("LabAP", "pass1234");
      WiFi.mode(WIFI_STA);
      int found = WiFi.scanNetworks();
      String scanned = WiFi.SSID(0);
      int rssi = WiFi.RSSI(0);
      WiFi.config(IPAddress(192, 168, 1, 75), IPAddress(192, 168, 1, 1), IPAddress(255, 255, 255, 0));
      WiFi.begin("LabAP", "pass1234");
      String ip1 = WiFi.localIP();
      WiFi.disconnect();
      int rec = WiFi.reconnect();
      WiFi.softAP("MyESP_AP");
      Serial.println(String(offRes) + "|" + String(found) + "|" + scanned + "|" + String(rssi) + "|" + ip1 + "|" + String(rec) + "|" + WiFi.softAPIP());
    }
    void loop() { delay(300); }
  `;
  const childWifiCode = `
    #include <WiFi.h>
    void setup() {
      Serial.begin(115200);
      WiFi.mode(WIFI_STA);
      WiFi.begin("LabAP", "pass1234");
      Serial.println("C_IP=" + WiFi.localIP());
    }
    void loop() { delay(300); }
  `;
  const stWifi = stepSimulation(
    createSimulatorRuntime(wifiMainCode, [childEsp], baseEnv, [], true, {
      boardCodes: { 'mcu-2': childWifiCode },
    }),
    60,
    baseEnv,
  );
  assert.equal(stWifi.serialLogs[0]?.text, '6|1|LabAP|-52|192.168.1.75|1|192.168.4.1');
  assert.equal(stWifi.wifiApActive, true);
  assert.equal(stWifi.wifiSoftApIp, '192.168.4.1');
  assert.equal(stWifi.boardStates?.['mcu-2']?.serialLogs[0]?.text, 'C_IP=192.168.1.102');

  // FIX-07 LCD noDisplay() preserves buffer & display() restores it
  const lcdComp: PlacedComponent = {
    id: 'lcd-1', type: 'lcd1602', label: 'LCD', xMm: 20, zMm: 20, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
  };
  const lcdOffRt = createSimulatorRuntime(
    `
      #include <LiquidCrystal_I2C.h>
      LiquidCrystal_I2C lcd(0x27, 16, 2);
      void setup() {
        lcd.init();
        lcd.print(12.346, 2);
        lcd.noDisplay();
      }
      void loop() { delay(1000); }
    `,
    [lcdComp],
    baseEnv,
  );
  const stLcdOff = stepSimulation(lcdOffRt, 50, baseEnv);
  assert.equal(stLcdOff.lcdDisplayOn, false);
  assert.deepEqual(stLcdOff.lcdLines, ['', '']);

  const stLcdOn = stepSimulation(
    createSimulatorRuntime(
      `
        #include <LiquidCrystal_I2C.h>
        LiquidCrystal_I2C lcd(0x27, 16, 2);
        void setup() {
          lcd.init();
          lcd.print(12.346, 2);
          lcd.noDisplay();
          lcd.display();
        }
        void loop() { delay(1000); }
      `,
      [lcdComp],
      baseEnv,
    ),
    50,
    baseEnv,
  );
  assert.equal(stLcdOn.lcdDisplayOn, true);
  assert.equal(stLcdOn.lcdLines[0].trim(), '12.35');

  // FIX-08 SD.rename + FIX-09 Servo attach return value & microseconds
  const sdComp2: PlacedComponent = {
    id: 'sd-2', type: 'microsd', label: 'SD', xMm: -40, zMm: 20, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: '3V3', gnd: 'GND', cs: 'D5' },
  };
  const srvComp2: PlacedComponent = {
    id: 'srv-2', type: 'servo', label: 'SRV', xMm: -40, zMm: -20, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: 'VIN', gnd: 'GND', sig: 'D13' },
  };
  const sdSrvCode = `
    #include <SD.h>
    #include <Servo.h>
    Servo s;
    void setup() {
      Serial.begin(115200);
      SD.begin(5);
      File f = SD.open("/a.txt", FILE_WRITE);
      f.print("HI");
      f.close();
      int r1 = SD.rename("/a.txt", "/b.txt");
      int rFail = SD.rename("/missing.txt", "/c.txt");
      int att1 = s.attach(13, 500, 2500);
      s.writeMicroseconds(2000);
      int us = s.readMicroseconds();
      int isAtt = s.attached();
      s.detach();
      int isDet = s.attached();
      Serial.println(String(r1) + "," + String(rFail) + "|" + String(att1) + "," + String(us) + "," + String(isAtt) + "," + String(isDet));
    }
    void loop() { delay(300); }
  `;
  const stSdSrv = stepSimulation(createSimulatorRuntime(sdSrvCode, [sdComp2, srvComp2], baseEnv), 60, baseEnv);
  assert.equal(stSdSrv.sdFiles?.['/b.txt'], 'HI');
  assert.equal(stSdSrv.sdFiles?.['/a.txt'], undefined);
  assert.equal(stSdSrv.serialLogs[0]?.text, '1,0|1,2000,1,0');

  // FIX-11 Cross-board wired GPIO digitalRead requires common GND + GPIO wire
  const crossSignalOnlyWire: WireConnection = {
    id: 'w-cross-gpio',
    from: { kind: 'esp32', pinLabel: 'D25' },
    to: { kind: 'comp', compId: 'mcu-2', pinKey: 'io14' },
    color: '#22c55e',
  };
  const crossGndWire: WireConnection = {
    id: 'w-cross-gnd',
    from: { kind: 'esp32', pinLabel: 'GND' },
    to: { kind: 'comp', compId: 'mcu-2', pinKey: 'gnd_l' },
    color: '#1e293b',
  };
  const stCrossNoGnd = stepSimulation(
    createSimulatorRuntime(
      'void setup() { pinMode(25, OUTPUT); digitalWrite(25, HIGH); }\nvoid loop() { delay(200); }\n',
      [childEsp],
      baseEnv,
      [crossSignalOnlyWire],
      true,
      {
        boardCodes: {
          'mcu-2': 'void setup() { Serial.begin(115200); pinMode(14, INPUT); }\nvoid loop() { Serial.println("DIN=" + String(digitalRead(14))); delay(200); }\n',
        },
      },
    ),
    80,
    baseEnv,
  );
  assert.equal(stCrossNoGnd.boardStates?.['mcu-2']?.serialLogs[0]?.text, 'DIN=0');

  const stCross = stepSimulation(
    createSimulatorRuntime(
      'void setup() { pinMode(25, OUTPUT); digitalWrite(25, HIGH); }\nvoid loop() { delay(200); }\n',
      [childEsp],
      baseEnv,
      [crossSignalOnlyWire, crossGndWire],
      true,
      {
        boardCodes: {
          'mcu-2': 'void setup() { Serial.begin(115200); pinMode(14, INPUT); }\nvoid loop() { Serial.println("DIN=" + String(digitalRead(14))); delay(200); }\n',
        },
      },
    ),
    80,
    baseEnv,
  );
  assert.equal(stCross.boardStates?.['mcu-2']?.serialLogs[0]?.text, 'DIN=1');

  // FIX-13 C3 invalid GPIO + undeclared free function in browser checker & runtime warning
  const c3Bad = verifySketchInBrowser(
    'void setup() { pinMode(23, OUTPUT); fooBar(); }\nvoid loop() {}\n',
    'esp32_c3',
  );
  assert.equal(c3Bad.ok, false);
  assert.ok(c3Bad.diagnostics.some((d) => d.message.includes('GPIO23')));
  assert.ok(c3Bad.diagnostics.some((d) => d.message.includes('fooBar')));

  // FIX-14 Relay-switched fan without `in` pin traces through Relay D25
  const relFan: PlacedComponent = {
    id: 'rel-f', type: 'relay', label: 'Relay', xMm: 20, zMm: 20, yMm: 0, rotationDeg: 0,
    pinMap: { vcc: 'VIN', gnd: 'GND', in: 'D25', com: 'VIN' },
  };
  const dcFanSwitched: PlacedComponent = {
    id: 'fan-sw', type: 'dc_fan', label: 'Switched Fan', xMm: 50, zMm: 20, yMm: 0, rotationDeg: 0,
    pinMap: { gnd: 'GND' },
  };
  const fanWire: WireConnection = {
    id: 'w-rel-fan',
    from: { kind: 'comp', compId: 'rel-f', pinKey: 'no' },
    to: { kind: 'comp', compId: 'fan-sw', pinKey: 'vcc' },
    color: '#ef4444',
  };
  const starterFan = generateCircuitStarterSketch([relFan, dcFanSwitched], [fanWire], 'en');
  assert.ok(starterFan.includes('25'), 'Generated starter sketch must bind fan via Relay D25');
  assert.ok(starterFan.includes('switched by Relay on GPIO 25'));
  const fanInsert = buildSmartInsertForComponent(dcFanSwitched, [relFan, dcFanSwitched], [fanWire]);
  assert.ok(fanInsert.globals?.some((g) => g.includes('SWITCHED_FAN_RELAY_PIN = 25')));

  // FIX-15 ESP-NOW struct typedef + memcpy + esp_now_add_peer(&peerInfo) + send/recv callbacks
  const txStructCode = `
    #include <esp_now.h>
    #include <WiFi.h>
    typedef struct struct_message {
      char a[32];
      int b;
    } struct_message;
    struct_message myData;
    uint8_t broadcastAddress[] = {0x24, 0x0A, 0xC4, 0x00, 0x00, 0x02};
    esp_now_peer_info_t peerInfo = {};
    void OnDataSent(const uint8_t *mac_addr, esp_now_send_status_t status) {
      Serial.println("SENT=" + String(status == ESP_NOW_SEND_SUCCESS ? "OK" : "FAIL"));
    }
    void setup() {
      Serial.begin(115200);
      WiFi.mode(WIFI_STA);
      esp_now_init();
      esp_now_register_send_cb(OnDataSent);
      memcpy(peerInfo.peer_addr, broadcastAddress, 6);
      peerInfo.channel = 0;
      esp_now_add_peer(&peerInfo);
      strcpy(myData.a, "HELLO");
      myData.b = 77;
      esp_now_send(broadcastAddress, (uint8_t *) &myData, sizeof(myData));
    }
    void loop() { delay(300); }
  `;
  const rxStructCode = `
    #include <esp_now.h>
    #include <WiFi.h>
    typedef struct struct_message {
      char a[32];
      int b;
    } struct_message;
    struct_message rxData;
    void OnDataRecv(const uint8_t *mac, const uint8_t *incomingData, int len) {
      memcpy(&rxData, incomingData, sizeof(rxData));
      Serial.println("RX=" + String(rxData.a) + ":" + String(rxData.b));
    }
    void setup() {
      Serial.begin(115200);
      WiFi.mode(WIFI_STA);
      esp_now_init();
      esp_now_register_recv_cb(OnDataRecv);
    }
    void loop() { delay(300); }
  `;
  const stStructNow = stepSimulation(
    createSimulatorRuntime(txStructCode, [childEsp], baseEnv, [], true, {
      boardCodes: { 'mcu-2': rxStructCode },
    }),
    60,
    baseEnv,
  );
  assert.equal(stStructNow.serialLogs[0]?.text, 'SENT=OK');
  assert.equal(stStructNow.boardStates?.['mcu-2']?.serialLogs[0]?.text, 'RX=HELLO:77');

  // FIX-16 Honest simulation badges for non-sim boards & Arduino compile-only boards
  assert.equal(getComponentSimulationSupport({ type: 'rpi_5' }).badgeTh, '3D ต่อสายเท่านั้น');
  assert.equal(getComponentSimulationSupport({ type: 'arduino_uno' }).badgeTh, '3D · ตรวจ Syntax ได้');
});