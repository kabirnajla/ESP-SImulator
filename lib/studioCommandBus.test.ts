import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeStudioCommand,
  MCP_TOOL_DEFINITIONS,
  type StudioWorkspaceSnapshot,
} from './studioCommandBus';
import {
  createBridgeSession,
  closeBridgeSession,
  pollBridgeCommand,
  completeBridgeCommand,
  handleMcpJsonRpc,
} from './mcpBridgeStore';
import { DEFAULT_ENCLOSURE_CONFIG } from './enclosureBuilder';
import { createInitialSimulationState } from './simulatorEngine';

function createBaseSnapshot(): StudioWorkspaceSnapshot {
  return {
    projectName: 'Unit Test Rig',
    boardPresent: true,
    boardPose: { xMm: 0, zMm: 0, rotationDeg: 0 },
    code: 'void setup() { Serial.begin(115200); }\nvoid loop() { delay(500); }\n',
    boardCodes: {},
    components: [],
    extraWires: [],
    enclosureConfig: { ...DEFAULT_ENCLOSURE_CONFIG },
    showEnclosureInSim: false,
    enclosureMetrics: null,
    engineMode: 'cpp_interpret',
    envInputs: {
      temperatureC: 26,
      humidityPct: 55,
      distanceCm: 40,
      lightLux: 400,
      motionDetected: false,
      radarDetected: false,
      waterLevelPct: 30,
      gasPpm: 150,
      soilMoisturePct: 50,
      potValues: {},
      buttonStates: {},
    },
    simState: createInitialSimulationState(),
    hardwareLinks: [],
  };
}

test('MCP_TOOL_DEFINITIONS exposes all 15 studio tools', () => {
  assert.equal(MCP_TOOL_DEFINITIONS.length, 15);
  const names = new Set(MCP_TOOL_DEFINITIONS.map((t) => t.name));
  assert.ok(names.has('upsert_components'));
  assert.ok(names.has('run_test_scenario'));
  assert.ok(names.has('design_enclosure'));
  assert.ok(names.has('link_hardware_board'));
  assert.ok(names.has('capture_3d_viewport'));
});

test('upsert_components places parts without overlap, updates firmware, runs closed-loop test, and auto-fits enclosure', async () => {
  let snap = createBaseSnapshot();

  // 1. Place LED + OLED + DHT22 (intentional overlap on xMm=45 to verify auto-resolution)
  const upsertRes = await executeStudioCommand(snap, 'upsert_components', {
    items: [
      { id: 'led-status', type: 'led', label: 'Status LED', xMm: 45, zMm: 0, color: '#ef4444' },
      { id: 'dht-1', type: 'dht22', label: 'DHT22 Sensor', xMm: 45, zMm: 0 },
      { id: 'oled-1', type: 'oled', label: 'OLED Display', xMm: -50, zMm: 0 },
    ],
  });
  assert.equal(upsertRes.ok, true);
  assert.equal(upsertRes.mutated, true);
  assert.ok(upsertRes.nextSnapshot);
  snap = upsertRes.nextSnapshot!;
  assert.equal(snap.components.length, 3);

  // Verify layout audit reports zero overlaps
  const validateRes = await executeStudioCommand(snap, 'validate_circuit_and_layout', {});
  assert.equal(validateRes.ok, true);
  assert.equal((validateRes.data.overlaps as unknown[]).length, 0);

  // 2. Write firmware that drives Status LED HIGH when temp > 30C and prints to Serial
  const ledGpio = snap.components.find((c) => c.id === 'led-status')!.pinMap.anode ?? 'D2';
  const dhtPin = snap.components.find((c) => c.id === 'dht-1')!.pinMap.data ?? 'D4';
  const gpioNum = Number(ledGpio.replace(/^D/i, '')) || 2;
  const dhtGpioNum = Number(dhtPin.replace(/^D/i, '')) || 4;
  const fwRes = await executeStudioCommand(snap, 'update_firmware', {
    boardId: 'main',
    code: `
#include <DHT.h>
DHT dht(${dhtGpioNum}, DHT22);
void setup() {
  Serial.begin(115200);
  pinMode(${gpioNum}, OUTPUT);
  dht.begin();
}
void loop() {
  float t = dht.readTemperature();
  if (t > 30.0) {
    digitalWrite(${gpioNum}, HIGH);
    Serial.println("HOT_ALARM");
  } else {
    digitalWrite(${gpioNum}, LOW);
    Serial.println("NORMAL_OK");
  }
  delay(200);
}
`,
  });
  assert.equal(fwRes.ok, true);
  snap = fwRes.nextSnapshot!;

  // 3. Run deterministic closed-loop test scenario (temp=36C -> pin HIGH + HOT_ALARM)
  const testPass = await executeStudioCommand(snap, 'run_test_scenario', {
    envOverrides: { temperatureC: 36 },
    durationMs: 1200,
    assertions: [
      { kind: 'pin_high', gpio: gpioNum },
      { kind: 'serial_contains', value: 'HOT_ALARM' },
    ],
  });
  assert.equal(testPass.ok, true);
  assert.equal(testPass.data.passed, true);

  // 4. Negative assertion check (temp=22C expecting HOT_ALARM must fail)
  const testFail = await executeStudioCommand(snap, 'run_test_scenario', {
    envOverrides: { temperatureC: 22 },
    durationMs: 1200,
    assertions: [{ kind: 'serial_contains', value: 'HOT_ALARM' }],
  });
  assert.equal(testFail.ok, true);
  assert.equal(testFail.data.passed, false);

  // 5. Auto-fit 3D CAD enclosure with custom cutout
  const encRes = await executeStudioCommand(snap, 'design_enclosure', {
    autoFit: true,
    showInSimulator: true,
    patch: {
      wallThicknessMm: 2.8,
      lidStyle: 'screw_lid',
    },
    addCutout: {
      label: 'OLED Window',
      surface: 'lid',
      shape: 'rect',
      offsetXMm: -10,
      offsetYMm: 0,
      widthMm: 28,
      heightMm: 16,
    },
  });
  assert.equal(encRes.ok, true);
  snap = encRes.nextSnapshot!;
  assert.equal(snap.showEnclosureInSim, true);
  assert.equal(snap.enclosureConfig.wallThicknessMm, 2.8);
  assert.equal(snap.enclosureConfig.customCutouts.length, 1);

  // 6. Strict same-model hardware link check via MCP tool
  const hwBad = await executeStudioCommand(snap, 'link_hardware_board', {
    sceneBoardId: 'main',
    probeHandshakeBanner: '@@ESPSTUDIO_ID:{"model":"arduino_uno"}',
  });
  assert.equal((hwBad.data.compatibility as { allowed: boolean }).allowed, false);

  const hwGood = await executeStudioCommand(snap, 'link_hardware_board', {
    sceneBoardId: 'main',
    probeHandshakeBanner: '@@ESPSTUDIO_ID:{"model":"esp32_devkit_v1"}',
    includeTwinShim: true,
  });
  assert.equal((hwGood.data.compatibility as { allowed: boolean }).allowed, true);
  assert.ok(typeof hwGood.data.twinShimCode === 'string');
});

test('MCP JSON-RPC 2.0 handler enforces Bearer auth and bridges live tool calls end-to-end', async () => {
  // initialize works without token
  const initRes = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {},
  });
  assert.equal(initRes?.id, 1);
  assert.ok((initRes?.result as Record<string, unknown>).protocolVersion);

  // tools/list returns all 16 tools (15 studio tools + attach_studio_session)
  const listRes = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  assert.equal(((listRes?.result as { tools: unknown[] }).tools).length, 16);

  // Calling workspace-bound tool without Bearer token or attached session fails cleanly with guidance
  const unauthRes = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'get_workspace_state', arguments: {} },
  });
  assert.equal((unauthRes?.result as { isError?: boolean })?.isError, true);

  // Start ephemeral bridge session and test full round-trip dispatch -> browser poll -> complete
  const { sessionToken } = createBridgeSession('Test Session');
  try {
    const snap = createBaseSnapshot();
    const rpcPromise = handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'get_workspace_state', arguments: {} },
      },
      sessionToken,
    );

    const polled = await pollBridgeCommand(sessionToken, 2000);
    assert.ok(polled);
    assert.equal(polled.toolName, 'get_workspace_state');

    const cmdResult = await executeStudioCommand(snap, polled.toolName, polled.args);
    assert.equal(completeBridgeCommand(sessionToken, polled.commandId, cmdResult), true);

    const rpcReply = await rpcPromise;
    assert.equal(rpcReply?.id, 4);
    assert.equal((rpcReply?.result as { isError?: boolean }).isError, false);
  } finally {
    closeBridgeSession(sessionToken);
  }
});
