import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG_SPATIAL_METADATA,
  COMPONENT_CATALOG,
  ESP32_SPATIAL_META,
} from './esp32Pinout';
import { solveCircuitMna } from './circuitMna';
import { buildCircuitNetlist, checkComponentPower, getConnectedEsp32Gpio } from './circuitNetlist';
import { computeAutoFitEnclosurePatch, DEFAULT_ENCLOSURE_CONFIG } from './enclosureBuilder';
import { getComponentWorldFrontVector, validateSpatialRealism } from './spatialRealism';
import { executeStudioCommand, type StudioWorkspaceSnapshot } from './studioCommandBus';
import { organizeCircuitWires } from './wireOrganizer';
import { DEFAULT_ENV_INPUTS, type BoardPose, type PlacedComponent, type WireConnection } from './types';
import { createInitialSimulationState } from './simulatorEngine';

const DEFAULT_BOARD_POSE: BoardPose = { xMm: 0, zMm: 0, rotationDeg: 0 };

function makeSnapshot(overrides: Partial<StudioWorkspaceSnapshot> = {}): StudioWorkspaceSnapshot {
  return {
    boardPresent: true,
    boardPose: { ...DEFAULT_BOARD_POSE },
    components: [],
    extraWires: [],
    wireRoutes: {},
    wireClips: [],
    code: 'void setup() {} void loop() {}',
    boardSketches: {},
    engineMode: 'builtin',
    simState: createInitialSimulationState(),
    envInputs: { ...DEFAULT_ENV_INPUTS },
    enclosureConfig: { ...DEFAULT_ENCLOSURE_CONFIG },
    showEnclosureInSim: false,
    ...overrides,
  };
}

test('Every single catalog item (all 55+) and main ESP32 board define complete spatial metadata', () => {
  const allItems = Object.values(COMPONENT_CATALOG);
  assert.ok(allItems.length >= 55, `Expected >= 55 catalog items, got ${allItems.length}`);

  for (const item of allItems) {
    assert.ok(item.role, `${item.type} missing role`);
    assert.ok(item.frontAxis, `${item.type} missing frontAxis`);
    assert.ok(item.pinSide, `${item.type} missing pinSide`);
    assert.ok(item.mountingZone, `${item.type} missing mountingZone`);
    assert.ok(item.keepOutMm, `${item.type} missing keepOutMm`);
    assert.equal(typeof item.keepOutMm.front, 'number', `${item.type} keepOutMm.front must be number`);
    assert.equal(typeof item.keepOutMm.back, 'number', `${item.type} keepOutMm.back must be number`);
    assert.equal(typeof item.keepOutMm.left, 'number', `${item.type} keepOutMm.left must be number`);
    assert.equal(typeof item.keepOutMm.right, 'number', `${item.type} keepOutMm.right must be number`);
    assert.equal(typeof item.keepOutMm.top, 'number', `${item.type} keepOutMm.top must be number`);
    assert.equal(
      CATALOG_SPATIAL_METADATA[item.type].role,
      item.role,
      `${item.type} catalog role must match CATALOG_SPATIAL_METADATA`,
    );
  }

  assert.equal(ESP32_SPATIAL_META.role, 'controller');
  assert.equal(ESP32_SPATIAL_META.mountingZone, 'center_core');
  assert.equal(ESP32_SPATIAL_META.pinSide, 'left_right');

  // Verify directional sensors & actuators have interaction zones
  for (const dirType of ['hcsr04', 'pir', 'radar', 'servo', 'robot_arm', 'water_pump', 'dc_fan'] as const) {
    assert.ok(
      COMPONENT_CATALOG[dirType].interactionZone,
      `${dirType} must define interactionZone`,
    );
  }
});

test('MCP studio_inspect(catalog) exposes spatial metadata for all items + mainBoard and keeps breadboard compact', async () => {
  const res = await executeStudioCommand(
    makeSnapshot(),
    'studio_inspect',
    { include: ['catalog'] },
  );
  assert.equal(res.ok, true);
  const catalogData = (res.data as { catalog: { count: number; mainBoard: Record<string, unknown>; items: Array<Record<string, unknown>> } }).catalog;
  assert.ok(catalogData.count >= 55);
  assert.equal(catalogData.mainBoard.type, 'esp32_devkit_v1');
  assert.equal(catalogData.mainBoard.role, 'controller');

  for (const item of catalogData.items) {
    assert.ok(item.role, `MCP catalog item ${String(item.type)} missing role`);
    assert.ok(item.frontAxis, `MCP catalog item ${String(item.type)} missing frontAxis`);
    assert.ok(item.pinSide, `MCP catalog item ${String(item.type)} missing pinSide`);
    assert.ok(item.mountingZone, `MCP catalog item ${String(item.type)} missing mountingZone`);
    assert.ok(item.keepOutMm, `MCP catalog item ${String(item.type)} missing keepOutMm`);
  }

  const bb = catalogData.items.find((i) => i.type === 'breadboard');
  assert.ok(bb, 'breadboard must be present in catalog');
  assert.equal(bb.pinCount, 400);
  assert.equal(bb.pins, undefined, 'breadboard must NOT dump 400 raw pins by default');
  assert.ok(Array.isArray(bb.pinRanges) && bb.pinRanges.length >= 4);
});

test('validateSpatialRealism detects backwards sensor, FOV blockage, upside-down OLED, out-of-reach actuators, blocked microSD, and prop inside enclosure', () => {
  const components: PlacedComponent[] = [
    // Target car sitting at +Z (z=110)
    { id: 'car1', type: 'prop_car', label: 'Toy Car', xMm: 0, zMm: 110, rotationDeg: 0, pinMap: {} },
    // HC-SR04 standing upright (rotX=90 -> frontAxis +Y maps to +Z when yaw=0), rotated 180° -> facing -Z away from car!
    { id: 'us1', type: 'hcsr04', label: 'HC-SR04 Backwards', xMm: 0, zMm: 45, rotationDeg: 180, standVertical: true, pinMap: {} },
    // PIR aimed at car (+Z) but blocked by a tall servo right in front of it
    { id: 'pir1', type: 'pir', label: 'PIR Blocked', xMm: -40, zMm: 20, rotationDeg: 0, standVertical: true, pinMap: {} },
    { id: 'srv_block', type: 'servo', label: 'Blocking Servo', xMm: -40, zMm: 52, rotationDeg: 0, pinMap: {} },
    // OLED rotated 180° upside down
    { id: 'oled1', type: 'oled', label: 'OLED Upside Down', xMm: 50, zMm: 0, rotationDeg: 180, pinMap: {} },
    // Robot arm too far from prop_car (> 78mm)
    { id: 'arm1', type: 'robot_arm', label: 'Robot Arm', xMm: 100, zMm: -40, rotationDeg: 0, pinMap: {} },
    // Water pump too far from tank (> 125mm)
    { id: 'pump1', type: 'water_pump', label: 'Pump', xMm: -100, zMm: -50, rotationDeg: 0, pinMap: {} },
    { id: 'tank1', type: 'prop_water_tank', label: 'Tank', xMm: 100, zMm: 60, rotationDeg: 0, pinMap: {} },
    // microSD slot (-Z front) blocked directly behind (-Z) by a relay
    { id: 'sd1', type: 'microsd', label: 'microSD', xMm: 60, zMm: -40, rotationDeg: 0, pinMap: {} },
    { id: 'rel_blk', type: 'relay', label: 'Relay Blocker', xMm: 60, zMm: -62, rotationDeg: 0, pinMap: {} },
    // Prop box placed INSIDE the enclosure (0, 0)
    { id: 'box_inside', type: 'prop_box', label: 'Crate Inside Box', xMm: 10, zMm: 10, rotationDeg: 0, pinMap: {} },
  ];

  // Quick check of front vector math for upright HC-SR04 facing +Z vs -Z
  const frontBackwards = getComponentWorldFrontVector(components[1]);
  assert.ok(frontBackwards.z < -0.9, `Expected upright 180° HC-SR04 front.z < -0.9, got ${frontBackwards.z}`);

  const report = validateSpatialRealism({
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components,
    enclosureConfig: {
      ...DEFAULT_ENCLOSURE_CONFIG,
      innerWidthMm: 120,
      innerLengthMm: 120,
      offsetXMm: 0,
      offsetZMm: 0,
    },
    showEnclosureInSim: true,
  });

  const codes = new Set(report.issues.map((i) => i.code));
  assert.ok(codes.has('DIRECTIONAL_SENSOR_FACING_AWAY'), 'Must detect backwards HC-SR04');
  assert.ok(codes.has('SENSOR_FOV_OCCLUDED'), 'Must detect blocked PIR FOV');
  assert.ok(codes.has('DISPLAY_UPSIDE_DOWN'), 'Must detect upside-down OLED');
  assert.ok(codes.has('ACTUATOR_OUT_OF_REACH'), 'Must detect out-of-reach robot arm / pump');
  assert.ok(codes.has('PORT_OR_SLOT_BLOCKED'), 'Must detect blocked microSD slot');
  assert.ok(codes.has('PROP_INSIDE_ENCLOSURE'), 'Must detect prop inside active enclosure');
  assert.equal(report.valid, false, 'PROP_INSIDE_ENCLOSURE must mark spatial report invalid');
});

test('validateSpatialRealism passes cleanly on a properly oriented realistic layout', () => {
  const components: PlacedComponent[] = [
    { id: 'oled1', type: 'oled', label: 'OLED', xMm: -42, zMm: 0, rotationDeg: 0, pinMap: {} },
    { id: 'us1', type: 'hcsr04', label: 'HC-SR04', xMm: 0, zMm: 48, rotationDeg: 0, standVertical: true, pinMap: {} },
    { id: 'car1', type: 'prop_car', label: 'Toy Car', xMm: 0, zMm: 115, rotationDeg: 0, pinMap: {} },
    { id: 'pump1', type: 'water_pump', label: 'Pump', xMm: 55, zMm: 10, rotationDeg: 0, pinMap: {} },
    { id: 'tank1', type: 'prop_water_tank', label: 'Tank', xMm: 95, zMm: 65, rotationDeg: 0, pinMap: {} },
  ];
  const report = validateSpatialRealism({
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components,
    enclosureConfig: {
      ...DEFAULT_ENCLOSURE_CONFIG,
      innerWidthMm: 110,
      innerLengthMm: 96,
      offsetXMm: 0,
      offsetZMm: 0,
    },
    showEnclosureInSim: true,
  });
  assert.equal(report.errorCount, 0, `Expected 0 errors, got: ${JSON.stringify(report.issues)}`);
  assert.equal(report.warningCount, 0, `Expected 0 warnings, got: ${JSON.stringify(report.issues)}`);
  assert.equal(report.valid, true);
});

test('Catalog 5mm LED (+ inline 220 ohm resistor) driven by 3.3V GPIO does not burn out in MNA', () => {
  const components: PlacedComponent[] = [
    {
      id: 'led1',
      type: 'led',
      label: 'Status LED',
      xMm: 42,
      zMm: 0,
      rotationDeg: 0,
      pinMap: { anode: 'D2', cathode: 'GND' },
    },
  ];
  const sim = createInitialSimulationState();
  sim.pins[2] = { ...sim.pins[2], gpio: 2, mode: 'OUTPUT', digital: 1, pwmDuty: 255, toneFreq: 0, analogValue: 0 };

  const mna = solveCircuitMna({
    boardPresent: true,
    boardPose: DEFAULT_BOARD_POSE,
    components,
    extraWires: [],
    pins: sim.pins,
    envInputs: DEFAULT_ENV_INPUTS,
  });
  const ledState = mna.components.led1;
  assert.ok(ledState, 'LED electrical telemetry must exist in MNA');
  assert.equal(ledState.burned, false, 'Catalog 5mm LED + 220Ω resistor must NOT burn out at 3.3V');
  assert.ok(
    ledState.currentMa >= 4 && ledState.currentMa <= 10,
    `Expected ~5–6mA LED current with 220Ω resistor, got ${ledState.currentMa.toFixed(2)}mA`,
  );
  assert.equal(mna.faultMessage, null);
});

test('Standalone MCU boards (ESP32-S3, Arduino UNO, Pico W) power and route GPIOs cleanly without main ESP32', () => {
  const cases: Array<{
    boardType: PlacedComponent['type'];
    sigPin: string;
    expectedGpio: number;
  }> = [
    { boardType: 'esp32_s3', sigPin: 'io4', expectedGpio: 4 },
    { boardType: 'arduino_uno', sigPin: 'd7', expectedGpio: 7 },
    { boardType: 'rpi_pico_w', sigPin: 'gp15', expectedGpio: 15 },
  ];

  for (const tc of cases) {
    const gndPin = COMPONENT_CATALOG[tc.boardType].pins.find((p) => p.kind === 'gnd')?.key;
    assert.ok(gndPin, `${tc.boardType} must have a gnd pin`);
    const components: PlacedComponent[] = [
      { id: 'mcu1', type: tc.boardType, label: tc.boardType, xMm: 0, zMm: 0, rotationDeg: 0, pinMap: {} },
      { id: 'led1', type: 'led', label: 'LED', xMm: 52, zMm: 0, rotationDeg: 0, pinMap: {} },
    ];
    const extraWires: WireConnection[] = [
      {
        id: 'w_sig',
        from: { kind: 'comp', compId: 'mcu1', pinKey: tc.sigPin },
        to: { kind: 'comp', compId: 'led1', pinKey: 'anode' },
        color: '#22c55e',
      },
      {
        id: 'w_gnd',
        from: { kind: 'comp', compId: 'mcu1', pinKey: gndPin },
        to: { kind: 'comp', compId: 'led1', pinKey: 'cathode' },
        color: '#1e293b',
      },
    ];
    const netlist = buildCircuitNetlist(false, components, extraWires, DEFAULT_BOARD_POSE);
    assert.equal(
      checkComponentPower(netlist, 'led1').powered,
      true,
      `${tc.boardType} must power connected LED`,
    );
    assert.equal(
      getConnectedEsp32Gpio(netlist, 'led1', 'anode'),
      tc.expectedGpio,
      `${tc.boardType} must resolve GPIO ${tc.expectedGpio} on ${tc.sigPin}`,
    );
  }
});

test('Auto-Fit enclosure strictly excludes external_stage props (prop_car, prop_box, prop_water_tank)', () => {
  const baseComps: PlacedComponent[] = [
    { id: 'oled1', type: 'oled', label: 'OLED', xMm: 45, zMm: 0, rotationDeg: 0, pinMap: {} },
  ];
  const withFarProps: PlacedComponent[] = [
    ...baseComps,
    { id: 'car1', type: 'prop_car', label: 'Car', xMm: 0, zMm: 220, rotationDeg: 0, pinMap: {} },
    { id: 'box1', type: 'prop_box', label: 'Box', xMm: -200, zMm: 180, rotationDeg: 0, pinMap: {} },
    { id: 'tank1', type: 'prop_water_tank', label: 'Tank', xMm: 210, zMm: 160, rotationDeg: 0, pinMap: {} },
  ];

  const patchBase = computeAutoFitEnclosurePatch(
    DEFAULT_BOARD_POSE,
    baseComps,
    DEFAULT_ENCLOSURE_CONFIG,
    true,
  );
  const patchWithProps = computeAutoFitEnclosurePatch(
    DEFAULT_BOARD_POSE,
    withFarProps,
    DEFAULT_ENCLOSURE_CONFIG,
    true,
  );

  assert.equal(patchWithProps.innerWidthMm, patchBase.innerWidthMm);
  assert.equal(patchWithProps.innerLengthMm, patchBase.innerLengthMm);
  assert.equal(patchWithProps.offsetXMm, patchBase.offsetXMm);
  assert.equal(patchWithProps.offsetZMm, patchBase.offsetZMm);
});

test('organizeCircuitWires groups power, ground, I2C/SPI comm_bus, and signal_bus into 4 clean functional bundles', () => {
  const components: PlacedComponent[] = [
    {
      id: 'oled1',
      type: 'oled',
      label: 'OLED',
      xMm: 52,
      zMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', gnd: 'GND', sda: 'D21', scl: 'D22' },
    },
    {
      id: 'led1',
      type: 'led',
      label: 'LED',
      xMm: -44,
      zMm: 12,
      rotationDeg: 0,
      pinMap: { anode: 'D2', cathode: 'GND' },
    },
  ];
  const result = organizeCircuitWires({
    strategy: 'perimeter_bus',
    bundleBy: 'power_signal',
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components,
    extraWires: [],
  });

  const groups = new Set(Object.values(result.wireRoutes).map((r) => r.bundleGroup));
  assert.ok(groups.has('power_pos'), 'Expected power_pos bundle');
  assert.ok(groups.has('ground_bus'), 'Expected ground_bus bundle');
  assert.ok(groups.has('comm_bus'), 'Expected comm_bus bundle for I2C SDA/SCL');
  assert.ok(groups.has('signal_bus'), 'Expected signal_bus bundle for GPIO signal');
});

test('upsert_components persists standVertical, rotXDeg, rotZDeg, and yMm on create and update', async () => {
  const snap0 = makeSnapshot();

  // Create HC-SR04 with standVertical: true (should infer rotXDeg = 90 for +Y frontAxis) and explicit yMm
  const resCreate = await executeStudioCommand(snap0, 'upsert_components', {
    items: [
      {
        id: 'us_stand',
        type: 'hcsr04',
        xMm: 0,
        zMm: 52,
        standVertical: true,
        yMm: 4,
        rotZDeg: 5,
      },
      {
        id: 'pir_pitch',
        type: 'pir',
        xMm: 48,
        zMm: 42,
        rotXDeg: 90,
      },
    ],
  });
  assert.equal(resCreate.ok, true);
  assert.ok(resCreate.nextSnapshot);
  const us = resCreate.nextSnapshot.components.find((c) => c.id === 'us_stand');
  const pir = resCreate.nextSnapshot.components.find((c) => c.id === 'pir_pitch');
  assert.ok(us && pir);
  assert.equal(us.standVertical, true);
  assert.equal(us.rotXDeg, 90);
  assert.equal(us.rotZDeg, 5);
  assert.equal(us.yMm, 4);
  assert.equal(pir.rotXDeg, 90);
  assert.equal(pir.standVertical, true);

  // Update existing component without re-specifying rotXDeg: must NOT reset back to 0!
  const resMove = await executeStudioCommand(resCreate.nextSnapshot, 'upsert_components', {
    items: [{ id: 'us_stand', xMm: 6, zMm: 56 }],
  });
  assert.equal(resMove.ok, true);
  assert.ok(resMove.nextSnapshot);
  const usMoved = resMove.nextSnapshot.components.find((c) => c.id === 'us_stand');
  assert.ok(usMoved);
  assert.equal(usMoved.standVertical, true);
  assert.equal(usMoved.rotXDeg, 90);
  assert.equal(usMoved.rotZDeg, 5);
  assert.equal(usMoved.yMm, 4);

  // Explicitly lay flat with standVertical: false -> rotXDeg resets cleanly to 0
  const resFlat = await executeStudioCommand(resMove.nextSnapshot, 'upsert_components', {
    items: [{ id: 'us_stand', standVertical: false, yMm: 0 }],
  });
  assert.equal(resFlat.ok, true);
  const usFlat = resFlat.nextSnapshot?.components.find((c) => c.id === 'us_stand');
  assert.ok(usFlat);
  assert.equal(usFlat.standVertical, false);
  assert.equal(usFlat.rotXDeg, 0);
  assert.equal(usFlat.yMm, 0);
});

test('studio_execute flushes control_simulation(start) before read_debug_telemetry in the same batch', async () => {
  const snap0 = makeSnapshot();
  let liveRunning = false;

  const res = await executeStudioCommand(
    snap0,
    'studio_execute',
    {
      actions: [
        { action: 'control_simulation', command: 'start' },
        { action: 'read_debug_telemetry' },
      ],
    },
    {
      controlSimulation: async (cmd) => {
        liveRunning = cmd === 'start';
        return {
          ...createInitialSimulationState(),
          running: liveRunning,
          elapsedMs: liveRunning ? 120 : 0,
        };
      },
      readLiveSimState: () => ({
        ...createInitialSimulationState(),
        running: liveRunning,
        elapsedMs: liveRunning ? 180 : 0,
      }),
    },
  );

  assert.equal(res.ok, true);
  const steps = res.data.steps as Array<{ action: string; data: Record<string, unknown> }>;
  assert.equal(steps.length, 2);
  assert.equal(steps[0].action, 'control_simulation');
  assert.equal(steps[0].data.running, true);
  assert.equal(steps[1].action, 'read_debug_telemetry');
  assert.equal(steps[1].data.running, true);
  assert.ok(Number(steps[1].data.elapsedMs) >= 120);
});

test('organizeCircuitWires keeps wire routes compact with distant modules and avoids upright sensor front keep-out', () => {
  const components: PlacedComponent[] = [
    {
      id: 'us1',
      type: 'hcsr04',
      label: 'HC-SR04',
      xMm: 0,
      zMm: 50,
      yMm: 0,
      rotationDeg: 0,
      rotXDeg: 90,
      standVertical: true,
      pinMap: { vcc: '5V', trig: 'D5', echo: 'D18', gnd: 'GND' },
    },
    {
      id: 'led1',
      type: 'led',
      label: 'LED',
      xMm: 36,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { anode: 'D2', cathode: 'GND' },
    },
    // Distant unrelated modules far away on the table must NOT inflate nearby wire lengths to 300+ mm
    {
      id: 'far_panel',
      type: 'solar_panel',
      label: 'Far Solar',
      xMm: -170,
      zMm: -120,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
    {
      id: 'far_bat',
      type: 'battery18650',
      label: 'Far Battery',
      xMm: 175,
      zMm: -115,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
  ];

  const organized = organizeCircuitWires({
    strategy: 'perimeter_bus',
    bundleBy: 'power_signal',
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components,
    extraWires: [],
  });

  assert.equal(organized.report.occludedItems.length, 0, 'Organized wires must have 0 occlusions');
  for (const w of organized.report.perWireStats) {
    assert.ok(
      w.lengthMm < 190,
      `Wire ${w.wireId} detoured excessively (${w.lengthMm.toFixed(1)}mm) around distant unrelated modules`,
    );
  }
});

test('upsert_components supports semantic faceTarget by compId (even later in batch) and by { xMm, zMm }', async () => {
  const snap0 = makeSnapshot();

  // Place hcsr04 BEFORE test_car in the same items[] array; hcsr04 should auto-stand upright and aim directly at test_car
  const res = await executeStudioCommand(snap0, 'upsert_components', {
    items: [
      {
        id: 'us_front',
        type: 'hcsr04',
        xMm: -10,
        zMm: 48,
        faceTarget: 'test_car',
      },
      {
        id: 'pir_left',
        type: 'pir',
        xMm: -52,
        zMm: 10,
        faceTarget: { xMm: -120, zMm: 45 },
      },
      {
        id: 'cam_side',
        type: 'esp32_cam',
        xMm: 52,
        zMm: -12,
        faceTarget: 'main',
      },
      {
        id: 'test_car',
        type: 'prop_car',
        xMm: 58,
        zMm: 112,
      },
    ],
  });

  assert.equal(res.ok, true);
  assert.ok(res.nextSnapshot);

  const us = res.nextSnapshot.components.find((c) => c.id === 'us_front');
  const car = res.nextSnapshot.components.find((c) => c.id === 'test_car');
  const pir = res.nextSnapshot.components.find((c) => c.id === 'pir_left');
  const cam = res.nextSnapshot.components.find((c) => c.id === 'cam_side');
  assert.ok(us && car && pir && cam);

  // Directional sensors & camera automatically stand upright when faceTarget is used without explicit standVertical/rotXDeg
  assert.equal(us.standVertical, true);
  assert.equal(us.rotXDeg, 90);
  assert.equal(pir.standVertical, true);
  assert.equal(pir.rotXDeg, 90);
  assert.equal(cam.standVertical, true);
  assert.equal(cam.rotXDeg, 90);

  // Verify HC-SR04 front vector aligns closely (dot > 0.99) with vector from us -> car
  const usFront = getComponentWorldFrontVector(us);
  const dxCar = car.xMm - us.xMm;
  const dzCar = car.zMm - us.zMm;
  const lenCar = Math.hypot(dxCar, dzCar);
  const dotCar = (usFront.x * dxCar + usFront.z * dzCar) / lenCar;
  assert.ok(dotCar > 0.99, `Expected HC-SR04 front aligned to test_car (dot > 0.99), got ${dotCar.toFixed(4)}`);

  // Verify PIR front vector aligns closely (dot > 0.99) with target { xMm: -120, zMm: 45 }
  const pirFront = getComponentWorldFrontVector(pir);
  const dxPir = -120 - pir.xMm;
  const dzPir = 45 - pir.zMm;
  const lenPir = Math.hypot(dxPir, dzPir);
  const dotPir = (pirFront.x * dxPir + pirFront.z * dzPir) / lenPir;
  assert.ok(dotPir > 0.99, `Expected PIR front aligned to target coords (dot > 0.99), got ${dotPir.toFixed(4)}`);

  // Verify ESP32-CAM faces main ESP32 board at (0, 0)
  const camFront = getComponentWorldFrontVector(cam);
  const dxMain = 0 - cam.xMm;
  const dzMain = 0 - cam.zMm;
  const lenMain = Math.hypot(dxMain, dzMain);
  const dotMain = (camFront.x * dxMain + camFront.z * dzMain) / lenMain;
  assert.ok(dotMain > 0.99, `Expected ESP32-CAM front aligned to main board (dot > 0.99), got ${dotMain.toFixed(4)}`);

  // Spatial realism audit should report 0 errors & 0 warnings for the sensor aimed at test_car
  const audit = validateSpatialRealism({
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components: [us, car],
    enclosureConfig: DEFAULT_ENCLOSURE_CONFIG,
    showEnclosureInSim: false,
  });
  assert.equal(audit.errorCount, 0, `Unexpected spatial errors: ${JSON.stringify(audit.issues)}`);
  assert.equal(audit.warningCount, 0, `Unexpected spatial warnings: ${JSON.stringify(audit.issues)}`);
});

test('studio_execute waits and syncs live simState across control_simulation(reset) + telemetry and control_simulation(start) + capture', async () => {
  const pngDataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  let liveRunning = true;
  let captureSawRunning = false;

  const snapRunning = makeSnapshot({
    simState: { ...createInitialSimulationState(), running: true, elapsedMs: 500 },
  });

  // 1) Reset followed by telemetry must settle and report running=false
  const t0 = Date.now();
  const resReset = await executeStudioCommand(
    snapRunning,
    'studio_execute',
    {
      actions: [
        { action: 'control_simulation', command: 'reset' },
        { action: 'read_debug_telemetry' },
      ],
    },
    {
      controlSimulation: async (cmd) => {
        liveRunning = cmd === 'start';
        return {
          ...createInitialSimulationState(),
          running: liveRunning,
          elapsedMs: 0,
        };
      },
      readLiveSimState: () => ({
        ...createInitialSimulationState(),
        running: liveRunning,
        elapsedMs: 0,
      }),
    },
  );
  const elapsedResetMs = Date.now() - t0;
  assert.equal(resReset.ok, true);
  assert.ok(elapsedResetMs >= 150, `Expected >=150ms settle wait after reset, got ${elapsedResetMs}ms`);
  const resetSteps = resReset.data.steps as Array<{ action: string; data: Record<string, unknown> }>;
  assert.equal(resetSteps[1].data.running, false);

  // 2) Start followed by capture_3d_viewport must wait, sync live sim, and capture PNG
  const resStartCap = await executeStudioCommand(
    makeSnapshot(),
    'studio_execute',
    {
      actions: [
        { action: 'control_simulation', command: 'start' },
        { action: 'capture_3d_viewport', cameraPreset: 'iso' },
      ],
    },
    {
      controlSimulation: async (cmd) => {
        liveRunning = cmd === 'start';
        return {
          ...createInitialSimulationState(),
          running: liveRunning,
          elapsedMs: 60,
        };
      },
      readLiveSimState: () => ({
        ...createInitialSimulationState(),
        running: liveRunning,
        elapsedMs: 180,
      }),
      captureViewport: async () => {
        captureSawRunning = liveRunning;
        return pngDataUrl;
      },
    },
  );
  assert.equal(resStartCap.ok, true);
  assert.equal(captureSawRunning, true);
  assert.equal(resStartCap.data.imageDataUrl, pngDataUrl);
});


