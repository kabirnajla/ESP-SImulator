import test from 'node:test';
import assert from 'node:assert/strict';
import {
  executeStudioCommand,
  MCP_ACTION_CATALOG,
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

test('MCP_TOOL_DEFINITIONS exposes strictly 2 universal gateway tools and 17 action catalog entries', () => {
  assert.equal(MCP_TOOL_DEFINITIONS.length, 2);
  const gatewayNames = new Set(MCP_TOOL_DEFINITIONS.map((t) => t.name));
  assert.deepEqual([...gatewayNames].sort(), ['studio_execute', 'studio_inspect']);

  assert.equal(MCP_ACTION_CATALOG.length, 17);
  const actionNames = new Set(MCP_ACTION_CATALOG.map((t) => t.name));
  assert.ok(actionNames.has('upsert_components'));
  assert.ok(actionNames.has('run_test_scenario'));
  assert.ok(actionNames.has('design_enclosure'));
  assert.ok(actionNames.has('link_hardware_board'));
  assert.ok(actionNames.has('capture_3d_viewport'));
  assert.ok(actionNames.has('organize_wires'));
  assert.ok(actionNames.has('inspect_wire_clearance'));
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

test('studio_execute chains multi-step actions sequentially and studio_inspect returns unified sections', async () => {
  const base = createBaseSnapshot();
  const batchRes = await executeStudioCommand(base, 'studio_execute', {
    actions: [
      {
        action: 'upsert_components',
        replaceAll: true,
        items: [
          { id: 'led-batch', type: 'led', label: 'Batch LED', xMm: 45, zMm: 0, autoWire: false },
        ],
      },
      {
        action: 'set_wiring',
        connect: [
          {
            from: { kind: 'esp32', pinLabel: 'D2' },
            to: { kind: 'comp', compId: 'led-batch', pinKey: 'anode' },
          },
          {
            from: { kind: 'esp32', pinLabel: 'GND1' },
            to: { kind: 'comp', compId: 'led-batch', pinKey: 'cathode' },
          },
        ],
      },
      {
        action: 'update_firmware',
        boardId: 'main',
        code: 'void setup() { Serial.begin(115200); pinMode(2, OUTPUT); digitalWrite(2, HIGH); }\nvoid loop() { delay(200); }\n',
      },
      {
        action: 'run_test_scenario',
        durationMs: 800,
        assertions: [{ kind: 'pin_high', gpio: 2 }],
      },
      {
        action: 'design_enclosure',
        autoFit: true,
        showInSimulator: true,
      },
    ],
  });

  assert.equal(batchRes.ok, true);
  assert.equal(batchRes.mutated, true);
  assert.ok(batchRes.nextSnapshot);
  assert.equal(batchRes.nextSnapshot!.components.length, 1);
  assert.equal(batchRes.nextSnapshot!.components[0].pinMap.anode, 'D2');
  assert.equal(batchRes.nextSnapshot!.showEnclosureInSim, true);
  const steps = batchRes.data.steps as Array<{ action: string; ok: boolean }>;
  assert.equal(steps.length, 5);
  assert.ok(steps.every((s) => s.ok));

  const inspectRes = await executeStudioCommand(batchRes.nextSnapshot!, 'studio_inspect', {
    include: ['workspace', 'validate', 'catalog'],
  });
  assert.equal(inspectRes.ok, true);
  assert.ok(inspectRes.data.workspace);
  assert.ok(inspectRes.data.validate);
  assert.ok(inspectRes.data.catalog);
});

test('MCP JSON-RPC 2.0 handler exposes 2 gateway tools and bridges live tool calls end-to-end', async () => {
  // initialize works without token
  const initRes = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {},
  });
  assert.equal(initRes?.id, 1);
  assert.ok((initRes?.result as Record<string, unknown>).protocolVersion);

  // tools/list returns strictly 2 gateway tools: studio_inspect and studio_execute
  const listRes = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  const tools = (listRes?.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(tools.length, 2);
  assert.deepEqual(tools.map((t) => t.name).sort(), ['studio_execute', 'studio_inspect']);

  // Calling studio_inspect for workspace without token fails cleanly with guidance
  const unauthRes = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
  });
  assert.equal((unauthRes?.result as { isError?: boolean })?.isError, true);

  // Calling studio_inspect for catalog works statelessly even without a connected tab
  const statelessCatalog = await handleMcpJsonRpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'studio_inspect', arguments: { include: ['catalog'] } },
  });
  assert.equal((statelessCatalog?.result as { isError?: boolean })?.isError, false);

  // Start ephemeral bridge session and test full round-trip dispatch -> browser poll -> complete
  const { sessionToken } = createBridgeSession('Test Session');
  try {
    const snap = createBaseSnapshot();
    const rpcPromise = handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
      },
      sessionToken,
    );

    const polled = await pollBridgeCommand(sessionToken, 2000);
    assert.ok(polled);
    assert.equal(polled.toolName, 'studio_inspect');

    const cmdResult = await executeStudioCommand(snap, polled.toolName, polled.args);
    assert.equal(completeBridgeCommand(sessionToken, polled.commandId, cmdResult), true);

    const rpcReply = await rpcPromise;
    assert.equal(rpcReply?.id, 5);
    assert.equal((rpcReply?.result as { isError?: boolean }).isError, false);
  } finally {
    closeBridgeSession(sessionToken);
  }
});

test('organize_wires, inspect_wire_clearance, and set_wiring custom routes work end-to-end via MCP', async () => {
  let snap = createBaseSnapshot();

  // Place OLED & DHT22 across the board
  const upRes = await executeStudioCommand(snap, 'upsert_components', {
    items: [
      { id: 'oled-main', type: 'oled', label: 'OLED Screen', xMm: -52, zMm: 0 },
      { id: 'dht-main', type: 'dht22', label: 'DHT22 Sensor', xMm: 52, zMm: 0 },
    ],
  });
  assert.equal(upRes.ok, true);
  snap = upRes.nextSnapshot!;

  // Run perimeter_bus + addClips
  const orgRes = await executeStudioCommand(snap, 'organize_wires', {
    strategy: 'perimeter_bus',
    addClips: true,
    bundleBy: 'power_signal',
  });
  assert.equal(orgRes.ok, true);
  assert.equal(orgRes.mutated, true);
  assert.ok((orgRes.data.organizedCount as number) >= 4);
  snap = orgRes.nextSnapshot!;
  assert.ok((snap.wireClips?.length ?? 0) >= 1);

  // Lower standoff to 2.5mm (<4mm physical minimum), then verify under_pcb honestly reports physicallySkipped
  const lowStandoffRes = await executeStudioCommand(snap, 'design_enclosure', {
    patch: { includePcbStandoffs: true, standoffHeightMm: 2.5 },
  });
  assert.equal(lowStandoffRes.ok, true);
  snap = lowStandoffRes.nextSnapshot!;

  const underRes = await executeStudioCommand(snap, 'organize_wires', {
    strategy: 'under_pcb',
  });
  assert.equal(underRes.ok, true);
  const skipped = underRes.data.physicallySkipped as Array<{ wireId: string; reasonEn: string }>;
  assert.ok(skipped.length > 0, 'Under-PCB with <4mm standoff should honestly report physicallySkipped');

  // Inspect wire_clearance via studio_inspect
  const clearRes = await executeStudioCommand(snap, 'studio_inspect', {
    include: ['wire_clearance'],
  });
  assert.equal(clearRes.ok, true);
  assert.ok(clearRes.data.wire_clearance);

  // Set custom waypoints & wireClips via set_wiring
  const firstWireKey = Object.keys(snap.wireRoutes ?? {})[0];
  assert.ok(firstWireKey);
  const setWireRes = await executeStudioCommand(snap, 'set_wiring', {
    wireRoutes: {
      [firstWireKey]: {
        mode: 'custom',
        waypoints: [{ xMm: 0, yMm: 14, zMm: 35 }],
      },
    },
    wireClips: [
      { id: 'clip_custom_1', xMm: 0, yMm: 0, zMm: 35, rotationDeg: 90, widthMm: 9 },
    ],
  });
  assert.equal(setWireRes.ok, true);
  snap = setWireRes.nextSnapshot!;
  assert.equal(snap.wireRoutes?.[firstWireKey]?.mode, 'custom');
  assert.ok(snap.wireClips?.some((c) => c.id === 'clip_custom_1'));

  // Low-profile dress with preserveCustom keeps custom route untouched, then auto-fit enclosure checks wire height
  const lowRes = await executeStudioCommand(snap, 'organize_wires', {
    strategy: 'low_profile',
    preserveCustom: true,
  });
  assert.equal(lowRes.ok, true);
  snap = lowRes.nextSnapshot!;
  assert.equal(snap.wireRoutes?.[firstWireKey]?.mode, 'custom');

  const encRes = await executeStudioCommand(snap, 'design_enclosure', {
    autoFit: true,
    showInSimulator: true,
  });
  assert.equal(encRes.ok, true);
  snap = encRes.nextSnapshot!;
  assert.ok(snap.enclosureConfig.innerHeightMm >= 22);
});

test('Standalone esp32_s3 (boardPresent=false) powers sensors/OLED via MNA, reads analog soil moisture, and supports set_main_board', async () => {
  let snap = createBaseSnapshot();
  snap.boardPresent = false;

  const setupRes = await executeStudioCommand(snap, 'studio_execute', {
    actions: [
      {
        action: 'upsert_components',
        replaceAll: true,
        items: [
          { id: 's3-main', type: 'esp32_s3', label: 'ESP32-S3', xMm: 0, zMm: 0, autoWire: false },
          { id: 'soil-1', type: 'soil_moisture', label: 'Soil Sensor', xMm: 58, zMm: -20, autoWire: false },
          { id: 'oled-1', type: 'oled', label: 'OLED', xMm: -58, zMm: -15, autoWire: false },
          { id: 'led-1', type: 'led', label: 'Pump LED', xMm: 58, zMm: 22, autoWire: false },
        ],
      },
      {
        action: 'set_wiring',
        connect: [
          { from: { kind: 'component', compId: 's3-main', pinKey: '3v3' }, to: { kind: 'comp', compId: 'soil-1', pinKey: 'vcc' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: 'gnd1' }, to: { kind: 'comp', compId: 'soil-1', pinKey: 'gnd' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: 'gpio4' }, to: { kind: 'comp', compId: 'soil-1', pinKey: 'ao' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: '3v3' }, to: { kind: 'comp', compId: 'oled-1', pinKey: 'vcc' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: 'gnd1' }, to: { kind: 'comp', compId: 'oled-1', pinKey: 'gnd' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: 'gpio8' }, to: { kind: 'comp', compId: 'oled-1', pinKey: 'sda' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: 'gpio9' }, to: { kind: 'comp', compId: 'oled-1', pinKey: 'scl' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: 'gpio5' }, to: { kind: 'comp', compId: 'led-1', pinKey: 'anode' } },
          { from: { kind: 'comp', compId: 's3-main', pinKey: 'gnd1' }, to: { kind: 'comp', compId: 'led-1', pinKey: 'cathode' } },
        ],
      },
      {
        action: 'update_firmware',
        boardId: 's3-main',
        code: `
#include <Wire.h>
#include <Adafruit_SSD1306.h>
Adafruit_SSD1306 display(128, 64, &Wire, -1);
void setup() {
  Serial.begin(115200);
  pinMode(5, OUTPUT);
  Wire.begin(8, 9);
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
}
void loop() {
  int raw = analogRead(4);
  display.clearDisplay();
  display.setCursor(0, 0);
  if (raw > 2000) {
    digitalWrite(5, HIGH);
    display.println("DRY_WATERING");
    Serial.println("SOIL_DRY");
  } else {
    digitalWrite(5, LOW);
    display.println("WET_OK");
    Serial.println("SOIL_WET");
  }
  display.display();
  delay(200);
}
`,
      },
    ],
  });
  assert.equal(setupRes.ok, true, `Setup failed: ${setupRes.error ?? setupRes.summary}`);
  snap = setupRes.nextSnapshot!;

  // 1. Validate circuit: zero false VCC/GND power errors on standalone ESP32-S3!
  const valRes = await executeStudioCommand(snap, 'validate_circuit_and_layout', {});
  assert.equal(valRes.ok, true);
  const warnings = (valRes.data.hardwareWarnings as Array<{ severity: string; messageEn: string }>) ?? [];
  const powerErrors = warnings.filter((w) => w.severity === 'error');
  assert.equal(powerErrors.length, 0, `Unexpected power errors on standalone S3: ${JSON.stringify(powerErrors)}`);

  // 2. Dry soil (15%) -> high ADC raw -> GPIO 5 HIGH + SOIL_DRY + OLED populated
  const dryTest = await executeStudioCommand(snap, 'run_test_scenario', {
    envOverrides: { soilMoisturePct: 15 },
    durationMs: 1000,
    assertions: [
      { kind: 'pin_high', gpio: 5 },
      { kind: 'serial_contains', value: 'SOIL_DRY' },
      { kind: 'oled_contains', value: 'DRY_WATERING' },
    ],
  });
  assert.equal(dryTest.ok, true);
  assert.equal(dryTest.data.passed, true, `Dry soil test failed: ${JSON.stringify(dryTest.data)}`);

  // 3. Wet soil (85%) -> low ADC raw -> GPIO 5 LOW + SOIL_WET
  const wetTest = await executeStudioCommand(snap, 'run_test_scenario', {
    envOverrides: { soilMoisturePct: 85 },
    durationMs: 1000,
    assertions: [
      { kind: 'pin_low', gpio: 5 },
      { kind: 'serial_contains', value: 'SOIL_WET' },
    ],
  });
  assert.equal(wetTest.ok, true);
  assert.equal(wetTest.data.passed, true, `Wet soil test failed: ${JSON.stringify(wetTest.data)}`);

  // 4. set_main_board restores ESP32 DevKit V1 cleanly
  const restoreRes = await executeStudioCommand(snap, 'set_main_board', {
    present: true,
    pose: { xMm: -20, zMm: 10 },
  });
  assert.equal(restoreRes.ok, true);
  assert.equal(restoreRes.nextSnapshot?.boardPresent, true);
  assert.equal(restoreRes.nextSnapshot?.boardPose.xMm, -20);
});

test('control_simulation command/simAction avoids action key collision, set_wiring rejects invalid endpoints, stale wireRoutes prune, and payloads stay compact', async () => {
  let snap = createBaseSnapshot();

  // 1. control_simulation via studio_execute with command & simAction
  let simActionSeen: string[] = [];
  const ctrlRes = await executeStudioCommand(
    snap,
    'studio_execute',
    {
      actions: [
        { action: 'control_simulation', command: 'start' },
        { action: 'control_simulation', simAction: 'stop' },
      ],
    },
    {
      controlSimulation: (cmd) => {
        simActionSeen.push(cmd);
      },
    },
  );
  assert.equal(ctrlRes.ok, true);
  assert.deepEqual(simActionSeen, ['start', 'stop']);

  // 2. set_wiring rejects invalid connect entries with ok=false and does not mutate extraWires
  const badWireRes = await executeStudioCommand(snap, 'set_wiring', {
    connect: [
      { from: { kind: 'comp', compId: 'missing-comp', pinKey: 'vcc' }, to: { kind: 'esp32', pinLabel: '3V3' } },
    ],
  });
  assert.equal(badWireRes.ok, false);
  assert.equal(badWireRes.mutated, false);
  assert.ok(badWireRes.error?.includes('missing-comp'));

  // 3. upsert_components(replaceAll: true) purges stale wireRoutes and wireClips
  snap.wireRoutes = { 'stale-wire-id': { mode: 'perimeter', waypoints: [{ xMm: 10, yMm: 5, zMm: 10 }] } };
  snap.wireClips = [{ id: 'clip_old', xMm: 0, yMm: 0, zMm: 20, rotationDeg: 0, widthMm: 8 }];
  const replaceRes = await executeStudioCommand(snap, 'upsert_components', {
    replaceAll: true,
    items: [{ id: 'led-fresh', type: 'led', label: 'Fresh LED', xMm: 45, zMm: 0 }],
  });
  assert.equal(replaceRes.ok, true);
  snap = replaceRes.nextSnapshot!;
  assert.equal(Object.keys(snap.wireRoutes ?? {}).length, 0);
  assert.equal((snap.wireClips ?? []).length, 0);

  // 4. Compact breadboard catalog (does not dump 400 pins unless verbose=true)
  const catCompact = await executeStudioCommand(snap, 'list_catalog_and_pinouts', {});
  assert.equal(catCompact.ok, true);
  const items = catCompact.data.items as Array<Record<string, unknown>>;
  const bb = items.find((i) => i.type === 'breadboard');
  assert.ok(bb, 'Expected breadboard in prototyping catalog');
  assert.ok(typeof bb!.pinCount === 'number' && (bb!.pinCount as number) > 100);
  assert.equal(bb!.pins, undefined, 'Compact catalog should omit raw 400-pin array');

  // 5. Compact organize_wires payload omits wireRoutes dump unless verbose=true
  const orgCompact = await executeStudioCommand(snap, 'organize_wires', {
    strategy: 'perimeter_bus',
  });
  assert.equal(orgCompact.ok, true);
  const rep = orgCompact.data.report as Record<string, unknown>;
  assert.equal(rep.wireRoutes, undefined, 'Compact organize_wires should omit raw wireRoutes');
  assert.ok(Array.isArray(rep.problemWires));
});


