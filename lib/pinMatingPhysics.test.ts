import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildHardwareItemPoseFromBoard,
  buildHardwareItemPoseFromComponent,
  evaluatePinMatingForItem,
  findBestPlugInPose,
  MIN_ELECTRICAL_INSERTION_MM,
  resolveAllDirectMatedConnections,
  snapHorizontalDragToTargetSockets,
} from './pinMatingPhysics';
import {
  getComponentFootprint,
  getEsp32Footprint,
  resolveNonOverlappingPose,
} from './layoutPhysics';
import { buildCircuitNetlist } from './circuitNetlist';
import { createSimulatorRuntime, stepSimulation } from './simulatorEngine';
import { BoardPose, EnvironmentInputs, PlacedComponent, WireConnection } from './types';

const DEFAULT_ENV: EnvironmentInputs = {
  temperatureC: 25,
  humidityPct: 50,
  distanceCm: 30,
  lightLux: 400,
  motionDetected: false,
  radarDetected: false,
  waterLevelPct: 25,
  potValues: {},
  buttonStates: {},
};

function makeBreadboard(xMm = 0, zMm = 0, id = 'bb_1'): PlacedComponent {
  return {
    id,
    type: 'breadboard',
    label: 'Breadboard 400pt',
    xMm,
    zMm,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
}

test('1. Elevated flipped ESP32 and Arduino Nano glide freely over a breadboard without invisible 2D wall', () => {
  const bb = makeBreadboard(0, 0);
  const espPose: BoardPose = {
    xMm: -60,
    zMm: 0,
    yMm: 18,
    rotationDeg: 0,
    rotXDeg: 0,
    rotZDeg: 180,
  };
  const fp = getEsp32Footprint(espPose);
  const resolved = resolveNonOverlappingPose({
    movingId: '__esp32__',
    targetX: 0,
    targetZ: 0,
    prevX: -60,
    prevZ: 0,
    halfW: fp.halfW,
    halfL: fp.halfL,
    movingYMm: 18,
    boardPose: espPose,
    boardPresent: true,
    components: [bb],
    enclosureConfig: null,
  });
  assert.equal(resolved.collided, false);
  assert.equal(resolved.xMm, 0);
  assert.equal(resolved.zMm, 0);

  // Also test Arduino Nano component flipped 180° and lifted high
  const nano: PlacedComponent = {
    id: 'nano_1',
    type: 'arduino_nano',
    label: 'Arduino Nano',
    xMm: -55,
    zMm: 0,
    yMm: 16,
    rotationDeg: 0,
    rotXDeg: 0,
    rotZDeg: 180,
    pinMap: {},
  };
  const nanoFp = getComponentFootprint(nano);
  const nanoResolved = resolveNonOverlappingPose({
    movingId: nano.id,
    targetX: 0,
    targetZ: 0,
    prevX: -55,
    prevZ: 0,
    halfW: nanoFp.halfW,
    halfL: nanoFp.halfL,
    movingYMm: 16,
    movingComp: nano,
    boardPose: { xMm: 90, zMm: 0, rotationDeg: 0 },
    boardPresent: false,
    components: [bb, nano],
    enclosureConfig: null,
  });
  assert.equal(nanoResolved.collided, false);
  assert.equal(nanoResolved.xMm, 0);
  assert.equal(nanoResolved.zMm, 0);

  // Ground-level upright ESP32 dragged into breadboard must still collide (solid housing)
  const groundEsp: BoardPose = { xMm: -60, zMm: 0, yMm: 0, rotationDeg: 0, rotXDeg: 0, rotZDeg: 0 };
  const groundRes = resolveNonOverlappingPose({
    movingId: '__esp32__',
    targetX: 0,
    targetZ: 0,
    prevX: -60,
    prevZ: 0,
    halfW: fp.halfW,
    halfL: fp.halfL,
    movingYMm: 0,
    boardPose: groundEsp,
    boardPresent: true,
    components: [bb],
    enclosureConfig: null,
  });
  assert.equal(groundRes.collided, true);
  assert.notEqual(groundRes.xMm, 0);
});

test('2. Seated ESP32 in breadboard conducts electricity to LED via breadboard strips with ZERO jumper wires to ESP32', () => {
  const bb = makeBreadboard(0, 0);
  const initialBoardPose: BoardPose = { xMm: -65, zMm: 0, yMm: 0, rotationDeg: 0 };

  const fit = findBestPlugInPose({
    movingId: '__esp32__',
    targetId: bb.id,
    boardPose: initialBoardPose,
    boardPresent: true,
    components: [bb],
  });
  assert.equal(fit.found, true, `Expected ESP32 to seat on breadboard: ${fit.reasonEn}`);
  assert.ok(fit.pose, 'Expected valid seated pose');
  assert.ok(fit.report, 'Expected pin mating report');
  assert.equal(fit.report.status, 'seated');
  assert.equal(fit.report.electricallyConnected, true);
  assert.ok(
    fit.report.insertionDepthMm >= MIN_ELECTRICAL_INSERTION_MM,
    `Expected depth >= ${MIN_ELECTRICAL_INSERTION_MM}mm, got ${fit.report.insertionDepthMm}`,
  );
  assert.ok(
    fit.report.matchedPinCount >= 28,
    `Expected >= 28 mated pins on ESP32 DevKit V1, got ${fit.report.matchedPinCount}`,
  );

  const seatedPose: BoardPose = {
    xMm: fit.pose.xMm,
    yMm: fit.pose.yMm,
    zMm: fit.pose.zMm,
    rotXDeg: fit.pose.rotXDeg,
    rotationDeg: fit.pose.rotationDeg,
    rotZDeg: fit.pose.rotZDeg,
    standVertical: fit.pose.standVertical,
  };

  // Find which breadboard socket D2 and GND landed in!
  const d2Pair = fit.report.matchedPairs.find((p) => p.movingPinLabel === 'D2');
  const gndPair = fit.report.matchedPairs.find((p) => p.movingPinLabel === 'GND');
  assert.ok(d2Pair, 'Expected D2 pin to be mated into a breadboard socket');
  assert.ok(gndPair, 'Expected GND pin to be mated into a breadboard socket');

  // Pick a DIFFERENT hole on the SAME 5-hole tie-strip as D2 and GND (e.g. col c/h instead of a/j)
  const d2Row = d2Pair.targetPinKey.slice(1);
  const d2Col = d2Pair.targetPinKey[0];
  const d2StripHole = (['a', 'b', 'c', 'd', 'e'].includes(d2Col) ? 'c' : 'h') + d2Row;

  const gndRow = gndPair.targetPinKey.slice(1);
  const gndCol = gndPair.targetPinKey[0];
  const gndStripHole = (['a', 'b', 'c', 'd', 'e'].includes(gndCol) ? 'c' : 'h') + gndRow;

  const led: PlacedComponent = {
    id: 'led_1',
    type: 'led',
    label: 'LED D2',
    xMm: 60,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    color: '#EF4444',
    pinMap: {}, // ZERO direct pinMap wires to ESP32!
  };
  const extraWires: WireConnection[] = [
    {
      id: 'w_d2_led',
      from: { kind: 'comp', compId: bb.id, pinKey: d2StripHole },
      to: { kind: 'comp', compId: led.id, pinKey: 'anode' },
      color: '#ef4444',
    },
    {
      id: 'w_gnd_led',
      from: { kind: 'comp', compId: bb.id, pinKey: gndStripHole },
      to: { kind: 'comp', compId: led.id, pinKey: 'cathode' },
      color: '#111827',
    },
  ];

  // Verify netlist connects LED to ESP32 D2 & GND solely via physical pin mating
  const netlist = buildCircuitNetlist(true, [bb, led], extraWires, seatedPose);
  assert.ok(
    Object.values(netlist.pinMatingReports).some(
      (r) => r.status === 'seated' && r.movingId === '__esp32__',
    ),
  );

  // Run real Arduino sketch driving GPIO 2 HIGH
  const sketch = `
    void setup() { pinMode(2, OUTPUT); digitalWrite(2, HIGH); }
    void loop() { delay(50); }
  `;
  const rt = createSimulatorRuntime(sketch, [bb, led], DEFAULT_ENV, extraWires, true, {
    boardPose: seatedPose,
  });
  const simState = stepSimulation(rt, 60, DEFAULT_ENV);
  const seatedLedElec = simState.electrical?.components[led.id];
  assert.ok(
    seatedLedElec && seatedLedElec.currentMa > 1.0,
    `Expected real current flowing through LED via direct breadboard pin-mating, got ${JSON.stringify(seatedLedElec)}`,
  );

  // Now lift ESP32 up to yMm = 14 (unplugged / overhead_clear) -> LED current MUST drop to 0!
  const liftedPose: BoardPose = { ...seatedPose, yMm: 14 };
  const rtLifted = createSimulatorRuntime(sketch, [bb, led], DEFAULT_ENV, extraWires, true, {
    boardPose: liftedPose,
  });
  const simLifted = stepSimulation(rtLifted, 60, DEFAULT_ENV);
  const liftedLedElec = simLifted.electrical?.components[led.id];
  assert.equal(
    liftedLedElec?.currentMa ?? 0,
    0,
    'Lifted/unseated board must NOT conduct electricity to the LED',
  );
});

test('3. Physical body obstructions block full pin insertion and prevent electrical continuity', () => {
  const bb = makeBreadboard(0, 0);

  // Case A: Raspberry Pi 5 flipped onto breadboard -> blocked by tall Ethernet/USB-A cages & 2x20 short risk
  const rpi5: PlacedComponent = {
    id: 'rpi_1',
    type: 'rpi_5',
    label: 'Raspberry Pi 5',
    xMm: 0,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    rotXDeg: 0,
    rotZDeg: 180,
    pinMap: {},
  };
  const rpiMating = evaluatePinMatingForItem(
    buildHardwareItemPoseFromComponent(rpi5),
    [buildHardwareItemPoseFromComponent(bb)],
  );
  assert.equal(rpiMating.electricallyConnected, false);
  assert.ok(
    rpiMating.status === 'partial_obstructed' ||
      rpiMating.status === 'short_circuit_risk' ||
      rpiMating.status === 'misaligned',
    `Expected RPi 5 to fail seating cleanly, got status=${rpiMating.status}`,
  );
  const rpiFit = findBestPlugInPose({
    movingId: rpi5.id,
    targetId: bb.id,
    boardPose: { xMm: 100, zMm: 0, rotationDeg: 0 },
    boardPresent: false,
    components: [bb, rpi5],
  });
  assert.equal(
    rpiFit.found,
    false,
    'RPi 5 must NOT falsely claim a valid flat breadboard seat (ports & 2x20 header block it)',
  );

  // Case B: Tall neighboring obstacle (relay cube) placed underneath ESP32 on the breadboard
  const fit = findBestPlugInPose({
    movingId: '__esp32__',
    targetId: bb.id,
    boardPose: { xMm: -60, zMm: 0, rotationDeg: 0 },
    boardPresent: true,
    components: [bb],
  });
  assert.ok(fit.found && fit.pose);

  const relayObstacle: PlacedComponent = {
    id: 'relay_blocker',
    type: 'relay',
    label: 'Relay 5V',
    xMm: fit.pose.xMm,
    zMm: fit.pose.zMm,
    yMm: 8.21, // sitting on top of the breadboard
    rotationDeg: 0,
    pinMap: {},
  };
  const blockedReport = evaluatePinMatingForItem(
    buildHardwareItemPoseFromBoard({
      xMm: fit.pose.xMm,
      yMm: fit.pose.yMm,
      zMm: fit.pose.zMm,
      rotXDeg: fit.pose.rotXDeg,
      rotationDeg: fit.pose.rotationDeg,
      rotZDeg: fit.pose.rotZDeg,
    }),
    [buildHardwareItemPoseFromComponent(bb), buildHardwareItemPoseFromComponent(relayObstacle)],
  );
  assert.equal(blockedReport.status, 'partial_obstructed');
  assert.equal(blockedReport.electricallyConnected, false);
  assert.ok(
    blockedReport.minAllowedYMm > fit.pose.yMm + 4,
    `Expected physical stop height > ${fit.pose.yMm + 4}mm, got ${blockedReport.minAllowedYMm}`,
  );
  assert.ok(blockedReport.blockingPartLabelTh?.includes('Relay 5V'));

  // Verify resolveAllDirectMatedConnections produces 0 connections and a clear warning
  const allDirect = resolveAllDirectMatedConnections(
    {
      xMm: fit.pose.xMm,
      yMm: blockedReport.minAllowedYMm,
      zMm: fit.pose.zMm,
      rotXDeg: fit.pose.rotXDeg,
      rotationDeg: fit.pose.rotationDeg,
      rotZDeg: fit.pose.rotZDeg,
    },
    true,
    [bb, relayObstacle],
  );
  assert.equal(allDirect.connections.length, 0);
  assert.ok(allDirect.warnings.length >= 1);
});

test('4. Misaligned pins and incompatible gender never establish electrical continuity', () => {
  const bb = makeBreadboard(0, 0);
  const fit = findBestPlugInPose({
    movingId: '__esp32__',
    targetId: bb.id,
    boardPose: { xMm: -60, zMm: 0, rotationDeg: 0 },
    boardPresent: true,
    components: [bb],
  });
  assert.ok(fit.found && fit.pose);

  // Shift Z by half a 2.54mm pitch (1.27mm) -> pins hit plastic wall between holes
  const misalignedReport = evaluatePinMatingForItem(
    buildHardwareItemPoseFromBoard({
      xMm: fit.pose.xMm,
      yMm: fit.pose.yMm,
      zMm: fit.pose.zMm + 1.27,
      rotXDeg: fit.pose.rotXDeg,
      rotationDeg: fit.pose.rotationDeg,
      rotZDeg: fit.pose.rotZDeg,
    }),
    [buildHardwareItemPoseFromComponent(bb)],
  );
  assert.equal(misalignedReport.electricallyConnected, false);
  assert.equal(misalignedReport.status, 'misaligned');

  // Male-on-male (flipped ESP32 directly above upright Arduino Nano) -> incompatible_gender
  const nano: PlacedComponent = {
    id: 'nano_upright',
    type: 'arduino_nano',
    label: 'Arduino Nano',
    xMm: 0,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const maleOnMale = evaluatePinMatingForItem(
    buildHardwareItemPoseFromBoard({
      xMm: 0,
      yMm: 5,
      zMm: 0,
      rotXDeg: 0,
      rotationDeg: 0,
      rotZDeg: 180,
    }),
    [buildHardwareItemPoseFromComponent(nano)],
  );
  assert.equal(maleOnMale.electricallyConnected, false);
  assert.notEqual(maleOnMale.status, 'seated');
});

test('5. Smart Auto-Seat finds unobstructed fit for Arduino Nano & OLED, and magnetic snap locks nearby pins', () => {
  const bb = makeBreadboard(0, 0);

  // Place an obstacle near the top half of the breadboard, ask Auto-Seat to fit OLED on the free section
  const blocker: PlacedComponent = {
    id: 'oled_blocker',
    type: 'relay',
    label: 'Relay Block',
    xMm: 0,
    zMm: -22,
    yMm: 8.21,
    rotationDeg: 0,
    pinMap: {},
  };
  const oled: PlacedComponent = {
    id: 'oled_1',
    type: 'oled',
    label: 'OLED 0.96',
    xMm: -65,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const oledFit = findBestPlugInPose({
    movingId: oled.id,
    targetId: bb.id,
    boardPose: { xMm: 95, zMm: 0, rotationDeg: 0 },
    boardPresent: false,
    components: [bb, blocker, oled],
  });
  assert.equal(oledFit.found, true, `Expected OLED to find free breadboard space: ${oledFit.reasonEn}`);
  assert.ok(oledFit.pose && oledFit.report);
  assert.equal(oledFit.report.status, 'seated');
  assert.equal(oledFit.report.electricallyConnected, true);
  assert.ok(oledFit.pose.zMm > -10, `Expected OLED to avoid blocker at z=-22, landed at z=${oledFit.pose.zMm}`);

  // Magnetic drag snap: ESP32 hovering slightly off (+0.55mm in Z, +0.4mm in X) snaps onto exact sockets
  const espFit = findBestPlugInPose({
    movingId: '__esp32__',
    targetId: bb.id,
    boardPose: { xMm: -60, zMm: 0, rotationDeg: 0 },
    boardPresent: true,
    components: [bb],
  });
  assert.ok(espFit.found && espFit.pose);

  const snapRes = snapHorizontalDragToTargetSockets(
    buildHardwareItemPoseFromBoard({
      xMm: espFit.pose.xMm + 0.4,
      yMm: espFit.pose.yMm + 2.0,
      zMm: espFit.pose.zMm + 0.55,
      rotXDeg: espFit.pose.rotXDeg,
      rotationDeg: espFit.pose.rotationDeg,
      rotZDeg: espFit.pose.rotZDeg,
    }),
    [buildHardwareItemPoseFromComponent(bb)],
  );
  assert.equal(snapRes.snapped, true);
  assert.ok(Math.abs(snapRes.zMm - espFit.pose.zMm) < 0.2);
});
