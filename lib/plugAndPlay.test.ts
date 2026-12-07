import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import {
  COMPILE_SERVER_BOARDS,
  normalizeCompileServerBaseUrl,
  probeCompileServerHealth,
  resolveCompileServerEndpoints,
} from './compileServerContract';
import { compileAndRunCppHal, validateSketchSafety } from './cppHalCompiler';
import { createCppTraceRuntime, stepCppTrace } from './cppTraceRuntime';
import { buildHalSimConfigFromBus, evaluateHardwareBus } from './hardwareBus';
import {
  createMicroPythonRuntime,
  DEFAULT_MICROPYTHON_CODE,
  stepMicroPython,
} from './micropythonRuntime';
import {
  createRiscvRuntime,
  DEFAULT_RISCV_C3_ASM,
  stepRiscvSimulation,
} from './riscvC3Emulator';
import {
  createDeltaEncoderCursor,
  decodeSimDeltaPacket,
  encodeSimDeltaPacket,
} from './simLiveStore';
import {
  createInitialSimulationState,
  createSimulatorRuntime,
  stepSimulation,
} from './simulatorEngine';
import type { EnvironmentInputs, PlacedComponent } from './types';

// Import production external compile server directly for end-to-end HTTP schema parity verification
import { createCompileServer } from '../hal/arduino_esp32/server.mjs';

const DEFAULT_ENV: EnvironmentInputs = {
  temperatureC: 26.5,
  humidityPct: 55,
  distanceCm: 24,
  lightLux: 600,
  motionDetected: true,
  radarDetected: false,
  waterLevelPct: 40,
  potValues: { 'pot-1': 3072 },
  buttonStates: { 'btn-1': true },
};

const SAMPLE_BLINK_SKETCH = `
#include <Arduino.h>

void setup() {
  Serial.begin(115200);
  pinMode(2, OUTPUT);
  Serial.println("BOOT_OK");
}

void loop() {
  digitalWrite(2, HIGH);
  delay(200);
  digitalWrite(2, LOW);
  delay(200);
}
`;

test('Plug & Play endpoint resolver handles Studio, Static, External, and legacy env vars cleanly', () => {
  const studio = resolveCompileServerEndpoints({
    compileServerUrl: '',
    legacyCppCompileUrl: '',
    staticExport: 'false',
  });
  assert.equal(studio.source, 'studio');
  assert.equal(studio.healthUrl, '/api/health');
  assert.equal(studio.syntaxCheckUrl, '/api/compile');
  assert.equal(studio.cppRunUrl, '/api/compile-cpp');

  const staticNoServer = resolveCompileServerEndpoints({
    compileServerUrl: '',
    legacyCppCompileUrl: '',
    staticExport: 'true',
  });
  assert.equal(staticNoServer.source, 'browser-only');
  assert.equal(staticNoServer.healthUrl, null);
  assert.equal(staticNoServer.syntaxCheckUrl, null);
  assert.equal(staticNoServer.cppRunUrl, null);

  // Static export WITH NEXT_PUBLIC_COMPILE_SERVER_URL must ALWAYS route to external server!
  const staticWithExternal = resolveCompileServerEndpoints({
    compileServerUrl: 'https://compile.example.com/',
    staticExport: 'true',
  });
  assert.equal(staticWithExternal.source, 'external');
  assert.equal(staticWithExternal.healthUrl, 'https://compile.example.com/health');
  assert.equal(staticWithExternal.syntaxCheckUrl, 'https://compile.example.com/compile');
  assert.equal(staticWithExternal.cppRunUrl, 'https://compile.example.com/compile-cpp');

  // Legacy NEXT_PUBLIC_CPP_COMPILE_URL suffix normalization
  const legacyUrl = resolveCompileServerEndpoints({
    compileServerUrl: '',
    legacyCppCompileUrl: 'https://compile.example.com/api/compile-cpp/',
    staticExport: 'true',
  });
  assert.equal(legacyUrl.source, 'external');
  assert.equal(legacyUrl.baseUrl, 'https://compile.example.com');
  assert.equal(legacyUrl.cppRunUrl, 'https://compile.example.com/compile-cpp');

  // Rejects non-http(s) URLs
  assert.equal(normalizeCompileServerBaseUrl('javascript:alert(1)'), null);
});

test('Sandbox safety validator blocks path traversal, quoted includes, forbidden APIs, and oversized code', () => {
  assert.equal(validateSketchSafety(SAMPLE_BLINK_SKETCH), null);
  assert.ok(validateSketchSafety('#include "/etc/passwd"\nvoid setup(){}\nvoid loop(){}'));
  assert.ok(validateSketchSafety('#include <../secret.h>\nvoid setup(){}\nvoid loop(){}'));
  assert.ok(validateSketchSafety('#include_next <Arduino.h>\nvoid setup(){}\nvoid loop(){}'));
  assert.ok(validateSketchSafety('void setup(){ system("id"); }\nvoid loop(){}'));
  assert.ok(validateSketchSafety('void setup(){}\nvoid loop(){}\n' + 'a'.repeat(70000)));
});

test('External Docker Compile Server matches AI Studio schema 100%, enforces CORS & path-traversal protection', async () => {
  const server = createCompileServer({
    allowedOrigins: 'https://esp-sim.pages.dev,http://localhost:3000',
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. GET /health probe via shared contract helper
    const probe = await probeCompileServerHealth({
      envOverride: { compileServerUrl: baseUrl, staticExport: 'true' },
    });
    assert.equal(probe.status, 'online');
    assert.equal(probe.source, 'external');
    assert.equal(probe.cppHalAvailable, true);
    assert.equal(probe.syntaxServerAvailable, true);
    assert.deepEqual(probe.health?.capabilities.boards, COMPILE_SERVER_BOARDS);

    // 2. CORS preflight: allowed origin succeeds, disallowed origin returns 403
    const okPreflight = await fetch(`${baseUrl}/compile-cpp`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://esp-sim.pages.dev' },
    });
    assert.equal(okPreflight.status, 204);
    assert.equal(
      okPreflight.headers.get('access-control-allow-origin'),
      'https://esp-sim.pages.dev',
    );

    const badPreflight = await fetch(`${baseUrl}/compile-cpp`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://malicious.example' },
    });
    assert.equal(badPreflight.status, 403);

    // 3. POST /compile syntax check matches Studio CompileResult schema
    const synRes = await fetch(`${baseUrl}/compile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://esp-sim.pages.dev',
      },
      body: JSON.stringify({ code: SAMPLE_BLINK_SKETCH, board: 'esp32_devkit_v1' }),
    });
    assert.equal(synRes.status, 200);
    const synJson = (await synRes.json()) as {
      ok: boolean;
      compilerEngine: string;
      board: string;
      diagnostics: unknown[];
    };
    assert.equal(synJson.ok, true);
    assert.equal(synJson.compilerEngine, 'g++');
    assert.equal(synJson.board, 'esp32_devkit_v1');

    // Board hardware constraint check: GPIO 34 OUTPUT on ESP32 DevKit V1 must fail
    const badBoardRes = await fetch(`${baseUrl}/compile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'void setup(){ pinMode(34, OUTPUT); }\nvoid loop(){}',
        board: 'esp32_devkit_v1',
      }),
    });
    const badBoardJson = (await badBoardRes.json()) as { ok: boolean; diagnostics: Array<{ source: string }> };
    assert.equal(badBoardJson.ok, false);
    assert.ok(badBoardJson.diagnostics.some((d) => d.source === 'board_check'));

    // 4. POST /compile-cpp vs Studio compileAndRunCppHal: 100% identical HAL events & schema
    const simConfig = { temperatureC: 25, humidityPct: 60, distanceCm: 30, lightLux: 400 };
    const studioCpp = await compileAndRunCppHal(SAMPLE_BLINK_SKETCH, simConfig);
    assert.equal(studioCpp.ok, true);
    assert.equal(studioCpp.engine, 'gcc-cpp-hal');
    assert.ok(studioCpp.events.length > 0);

    const extCppRes = await fetch(`${baseUrl}/compile-cpp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: SAMPLE_BLINK_SKETCH, simConfig }),
    });
    assert.equal(extCppRes.status, 200);
    const extCpp = (await extCppRes.json()) as typeof studioCpp;
    assert.equal(extCpp.ok, true);
    assert.equal(extCpp.engine, studioCpp.engine);
    assert.deepEqual(extCpp.events, studioCpp.events);

    // 5. Path traversal attempt is rejected with 422
    const traversalRes = await fetch(`${baseUrl}/compile-cpp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: '#include "/etc/passwd"\nvoid setup(){}\nvoid loop(){}',
      }),
    });
    assert.equal(traversalRes.status, 422);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('All 4 simulation engines connect to the shared Circuit Netlist & Hardware Bus', async () => {
  const components: PlacedComponent[] = [
    {
      id: 'btn-1',
      type: 'button',
      label: 'Button 1',
      xMm: 45,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { sig: 'D4', gnd: 'GND' },
    },
    {
      id: 'pot-1',
      type: 'potentiometer',
      label: 'Pot 1',
      xMm: 65,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', sig: 'D34', gnd: 'GND' },
    },
    {
      id: 'lcd-1',
      type: 'lcd1602',
      label: 'LCD 1602',
      xMm: 85,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
    },
  ];

  const bus = evaluateHardwareBus({
    boardPresent: true,
    components,
    extraWires: [],
    pins: {},
    envInputs: DEFAULT_ENV,
  });
  assert.ok(bus.i2cAckAddrs.includes(0x27));

  const halCfg = buildHalSimConfigFromBus({
    boardPresent: true,
    components,
    extraWires: [],
    envInputs: DEFAULT_ENV,
  });
  assert.equal(halCfg.digitalValues?.[4], 0); // button pressed -> pulled LOW
  assert.equal(halCfg.analogValues?.[34], 3072);
  assert.ok(halCfg.i2cAckAddrs?.includes(0x27));

  // 1. Arduino Fast TS
  const tsRt = createSimulatorRuntime(SAMPLE_BLINK_SKETCH, components, DEFAULT_ENV, [], true);
  const tsState = stepSimulation(tsRt, 50, DEFAULT_ENV);
  assert.equal(tsState.engineMode, 'cpp_interpret');
  assert.ok(tsState.electrical);
  assert.ok(Array.isArray(tsState.hardwareWarnings));

  // 2. C++ Real g++ HAL trace runtime
  const compiled = await compileAndRunCppHal(SAMPLE_BLINK_SKETCH, halCfg);
  assert.equal(compiled.ok, true);
  const cppRt = createCppTraceRuntime(compiled.events, components, DEFAULT_ENV, [], true);
  const cppState = stepCppTrace(cppRt, 50, DEFAULT_ENV);
  assert.equal(cppState.engineMode, 'cpp_gcc_hal');
  assert.ok(cppState.electrical);
  assert.ok(cppState.serialLogs.some((l) => l.text.includes('BOOT_OK')));

  // 3. MicroPython runtime
  const mpRt = createMicroPythonRuntime(DEFAULT_MICROPYTHON_CODE, components, DEFAULT_ENV, [], true);
  const mpState = stepMicroPython(mpRt, 50, DEFAULT_ENV);
  assert.equal(mpState.engineMode, 'micropython');
  assert.ok(mpState.electrical);
  assert.ok(Array.isArray(mpState.hardwareWarnings));

  // 4. RISC-V ESP32-C3 runtime
  const rvRt = createRiscvRuntime(DEFAULT_RISCV_C3_ASM, components, DEFAULT_ENV, [], true);
  const rvState = stepRiscvSimulation(rvRt, 50, DEFAULT_ENV);
  assert.equal(rvState.engineMode, 'riscv_c3');
  assert.ok(rvState.electrical);
  assert.ok(rvState.riscv);
  assert.ok(rvState.serialLogs.some((l) => l.text.includes('RV32 OK')));

  // 5. Delta packet round-trip preserves extended fields
  const cursor = createDeltaEncoderCursor();
  const prev = createInitialSimulationState();
  const richState = {
    ...tsState,
    wifiConnected: true,
    wifiIp: '192.168.1.42',
    hardwareWarnings: ['Sample warning'],
    currentLine: 7,
  };
  const { packet } = encodeSimDeltaPacket(richState, cursor, true);
  const decoded = decodeSimDeltaPacket(packet, prev);
  assert.equal(decoded.engineMode, 'cpp_interpret');
  assert.equal(decoded.wifiConnected, true);
  assert.equal(decoded.wifiIp, '192.168.1.42');
  assert.deepEqual(decoded.hardwareWarnings, ['Sample warning']);
  assert.equal(decoded.currentLine, 7);
});
