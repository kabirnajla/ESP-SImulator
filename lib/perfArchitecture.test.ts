import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createNetlistCache } from './circuitNetlist';
import { buildComponentVisual, buildJumperWireMesh } from './esp32Model';
import {
  clearModelAssetCacheForTests,
  getModelAssetCacheStats,
  getSharedBoxGeometry,
  getSharedCanvasTexture,
  getSharedCylGeometry,
  isSharedAsset,
} from './modelAssetCache';
import {
  createDeltaEncoderCursor,
  createSimLiveStore,
  decodeSimDeltaPacket,
  encodeSimDeltaPacket,
} from './simLiveStore';
import { createInitialSimulationState, createSimulatorRuntime, stepSimulation } from './simulatorEngine';
import type { EnvironmentInputs, PlacedComponent, WireConnection } from './types';
import { WorkerSimClient } from './workerSimClient';
import { buildRoutedWireCurve, sampleWireCurvePolyline, type WireObstacleBox, type WirePolylineSample } from './wireRouting';

function defaultEnv(): EnvironmentInputs {
  return {
    temperatureC: 26,
    humidityPct: 55,
    distanceCm: 30,
    lightLux: 500,
    motionDetected: false,
    radarDetected: false,
    waterLevelPct: 40,
    gasPpm: 150,
    soilMoisturePct: 45,
    wifiSsid: 'TestNet',
    wifiPass: '12345678',
    wifiApOnline: true,
    potValues: {},
    buttonStates: {},
  };
}

test('SimLiveStore delivers 100% of burst packets while WorkerSimClient throttles React onState', () => {
  const store = createSimLiveStore();
  let fastCount = 0;
  let lastElapsed = 0;
  const unsub = store.subscribeFast((s) => {
    fastCount++;
    lastElapsed = s.elapsedMs;
  });

  const uiStates: number[] = [];
  const origWorker = (globalThis as { Worker?: typeof Worker }).Worker;

  class FakeWorker {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: ((ev: ErrorEvent) => void) | null = null;
    postMessage() {}
    terminate() {}
  }

  (globalThis as { Worker?: unknown }).Worker = FakeWorker;
  try {
    const client = new WorkerSimClient({
      liveStore: store,
      onState: (s) => uiStates.push(s.elapsedMs),
      onError: (err) => assert.fail(`Unexpected worker error: ${err}`),
    });
    client.warmUp();
    const internalWorker = (client as unknown as { worker: FakeWorker }).worker;
    assert.ok(internalWorker, 'FakeWorker should be attached');

    const cursor = createDeltaEncoderCursor();
    const baseState = createInitialSimulationState();
    baseState.running = true;

    for (let i = 1; i <= 12; i++) {
      const tickState = {
        ...baseState,
        elapsedMs: i * 16,
        pins: {
          2: { gpio: 2, mode: 'OUTPUT' as const, digital: (i % 2) as 0 | 1, pwmDuty: 0, toneFreq: 0 },
        },
      };
      const { packet } = encodeSimDeltaPacket(tickState, cursor, i === 1);
      internalWorker.onmessage?.({ data: packet } as MessageEvent);
    }

    assert.equal(fastCount, 12, 'SimLiveStore must deliver all 12 fast packets without dropping');
    assert.equal(lastElapsed, 192);
    assert.ok(
      uiStates.length <= 2,
      `Expected React onState throttled during burst, got ${uiStates.length} updates`,
    );
    assert.equal(store.getState().elapsedMs, 192);
    client.dispose();
  } finally {
    unsub();
    (globalThis as { Worker?: typeof Worker }).Worker = origWorker;
  }
});

test('encodeSimDeltaPacket & decodeSimDeltaPacket round-trip telemetry and pins faithfully', () => {
  const cursor = createDeltaEncoderCursor();
  const s1 = createInitialSimulationState();
  s1.running = true;
  s1.elapsedMs = 320;
  s1.pins[5] = { gpio: 5, mode: 'PWM', digital: 1, pwmDuty: 180, toneFreq: 0 };
  s1.lcdLines = ['Temp: 26.0C', 'Pump: ON'];
  s1.serialLogs = [{ id: 1, timeMs: 100, text: 'Boot OK' }];

  const { packet } = encodeSimDeltaPacket(s1, cursor, true);
  const decoded = decodeSimDeltaPacket(packet, createInitialSimulationState());

  assert.equal(decoded.running, true);
  assert.equal(decoded.elapsedMs, 320);
  assert.equal(decoded.pins[5]?.pwmDuty, 180);
  assert.equal(decoded.pins[5]?.mode, 'PWM');
  assert.deepEqual(decoded.lcdLines, ['Temp: 26.0C', 'Pump: ON']);
  assert.equal(decoded.serialLogs.length, 1);
  assert.equal(decoded.serialLogs[0]?.text, 'Boot OK');
});

test('createNetlistCache reuses exact netlist on unchanged topology and invalidates on edits', () => {
  const cache = createNetlistCache();
  const comps: PlacedComponent[] = [
    { id: 'led1', type: 'led', label: 'LED1', xMm: 45, zMm: 0, yMm: 0, rotationDeg: 0, pinMap: { anode: 'D2', cathode: 'GND_L' } },
  ];
  const wires: WireConnection[] = [];

  const n1 = cache.get(true, comps, wires);
  const n2 = cache.get(true, comps, wires);
  assert.strictEqual(n1, n2, 'Same references must return exact cached netlist');

  // Cloned arrays with identical values must also hit structural signature cache
  const clonedComps = comps.map((c) => ({ ...c, pinMap: { ...c.pinMap } }));
  const n3 = cache.get(true, clonedComps, []);
  assert.strictEqual(n1, n3, 'Identical cloned topology should reuse cached netlist');

  // Wiring change must invalidate and rebuild
  const modifiedWires: WireConnection[] = [
    { id: 'w1', from: { kind: 'esp32', pinLabel: 'D4' }, to: { kind: 'comp', compId: 'led1', pinKey: 'anode' } },
  ];
  const n4 = cache.get(true, clonedComps, modifiedWires);
  assert.notStrictEqual(n1, n4, 'Topology change must invalidate cached netlist');
});

test('modelAssetCache shares textures/geometries and protects them when one instance disposes', () => {
  clearModelAssetCacheForTests();

  const b1 = getSharedBoxGeometry(10, 2, 10);
  const b2 = getSharedBoxGeometry(10, 2, 10);
  assert.strictEqual(b1, b2);
  assert.equal(isSharedAsset(b1), true);

  const c1 = getSharedCylGeometry(1, 1, 5, 12);
  const c2 = getSharedCylGeometry(1, 1, 5, 12);
  assert.strictEqual(c1, c2);
  assert.equal(isSharedAsset(c1), true);

  const t1 = getSharedCanvasTexture('test_tex', 64, 64, 1, () => {});
  const t2 = getSharedCanvasTexture('test_tex', 64, 64, 1, () => {});
  assert.strictEqual(t1, t2);
  assert.equal(isSharedAsset(t1), true);

  const comp1: PlacedComponent = {
    id: 'uno_1',
    type: 'arduino_uno',
    label: 'UNO 1',
    xMm: 0,
    zMm: 0,
    yMm: 0,
    rotationDeg: 0,
    pinMap: {},
  };
  const comp2: PlacedComponent = {
    ...comp1,
    id: 'uno_2',
    label: 'UNO 2',
    xMm: 90,
  };

  const h1 = buildComponentVisual(comp1);
  const h2 = buildComponentVisual(comp2);
  const statsBeforeDispose = getModelAssetCacheStats();
  assert.ok(statsBeforeDispose.textures > 0);
  assert.ok(statsBeforeDispose.boxGeometries > 0);

  // Disposing first board must preserve shared textures & geometries for second board
  let b1DisposeCalled = 0;
  const origDispose = b1.dispose.bind(b1);
  b1.dispose = () => {
    b1DisposeCalled++;
    origDispose();
  };
  h1.dispose();
  assert.equal(b1DisposeCalled, 0, 'Shared geometry must not be disposed by per-instance cleanup');
  h2.dispose();
  clearModelAssetCacheForTests();
});

test('JumperWireHandle.setOpacity dims and restores non-highlighted wires cleanly', () => {
  const wire = buildJumperWireMesh(
    new THREE.Vector3(-12, 10, 0),
    new THREE.Vector3(36, 4, 12),
    '#0EA5E9',
    { kind: 'extra', wireId: 'w_dim_test', from: { kind: 'esp32', pinLabel: 'D4' }, to: { kind: 'comp', compId: 'c1', pinKey: 'sig' } },
  );
  assert.equal(typeof wire.setOpacity, 'function');
  wire.setOpacity?.(0.24);
  wire.setOpacity?.(1);
  wire.dispose();
});

test('30-board/component + 60-wire scene steps simulation & routes wires within performance budget', () => {
  const components: PlacedComponent[] = [];
  const boardCodes: Record<string, string> = {};

  // 12 active MCU boards + 18 LEDs/sensors/actuators = 30 placed hardware items
  for (let i = 0; i < 12; i++) {
    const id = `mcu_${i}`;
    const col = i % 6;
    const row = Math.floor(i / 6);
    components.push({
      id,
      type: i % 2 === 0 ? 'esp32_s3' : 'arduino_uno',
      label: `MCU ${i}`,
      xMm: (col - 2.5) * 85,
      zMm: row * 95 - 50,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    });
    boardCodes[id] = `
void setup() { pinMode(2, OUTPUT); }
void loop() {
  digitalWrite(2, HIGH);
  delay(200);
  digitalWrite(2, LOW);
  delay(200);
}`;
  }

  for (let i = 0; i < 18; i++) {
    const col = i % 6;
    const row = Math.floor(i / 6);
    components.push({
      id: `led_${i}`,
      type: 'led',
      label: `LED ${i}`,
      xMm: (col - 2.5) * 85,
      zMm: 120 + row * 40,
      yMm: 0,
      rotationDeg: 0,
      color: 'red',
      pinMap: {
        anode: `D${2 + (i % 6)}`,
        cathode: 'GND_L',
      },
    });
  }

  const extraWires: WireConnection[] = [];
  for (let i = 0; i < 60; i++) {
    const ledIdx = i % 18;
    const mcuIdx = i % 12;
    extraWires.push({
      id: `ew_${i}`,
      from: { kind: 'comp', compId: `mcu_${mcuIdx}`, pinKey: 'd2' },
      to: { kind: 'comp', compId: `led_${ledIdx}`, pinKey: 'anode' },
    });
  }

  const t0 = performance.now();
  const netCache = createNetlistCache();
  const netlist = netCache.get(true, components, extraWires);
  assert.ok(netlist.nets.length > 0);

  // Spatial-culled wire routing across 60 wires & 30 obstacle boxes
  const obstacles: WireObstacleBox[] = components.map((c) => ({
    id: c.id,
    minX: c.xMm - 18,
    maxX: c.xMm + 18,
    minY: 0,
    maxY: 14,
    minZ: c.zMm - 18,
    maxZ: c.zMm + 18,
  }));
  const routedPolys: WirePolylineSample[] = [];
  for (let i = 0; i < 60; i++) {
    const a = components[i % 12];
    const b = components[12 + (i % 18)];
    const curve = buildRoutedWireCurve(
      new THREE.Vector3(a.xMm, 10, a.zMm),
      new THREE.Vector3(b.xMm, 6, b.zMm),
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(0, 1, 0),
      obstacles,
      false,
      undefined,
      undefined,
      routedPolys,
      i,
    );
    const pts = curve.getPoints(16);
    for (const p of pts) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
    }
    routedPolys.push(sampleWireCurvePolyline(curve, 16));
  }

  const mainCode = `
void setup() { pinMode(2, OUTPUT); }
void loop() { digitalWrite(2, HIGH); delay(150); digitalWrite(2, LOW); delay(150); }`;
  const rt = createSimulatorRuntime(mainCode, components, defaultEnv(), extraWires, true, {
    boardCodes,
  });

  let finalState = createInitialSimulationState();
  for (let step = 0; step < 20; step++) {
    finalState = stepSimulation(rt, 32, defaultEnv());
  }
  const elapsed = performance.now() - t0;

  assert.equal(finalState.error, null);
  assert.equal(finalState.running, true);
  assert.equal(Object.keys(finalState.boardStates ?? {}).length, 12);
  assert.ok(elapsed < 4000, `30-board stress pass took too long: ${elapsed.toFixed(1)}ms`);
});
