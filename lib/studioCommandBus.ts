import { autoAssignComponentPinMap, COMPONENT_CATALOG, ESP32_BOARD_DIMS } from './esp32Pinout';
import { auditCircuitWiring, buildCircuitNetlist } from './circuitNetlist';
import { solveCircuitMna } from './circuitMna';
import { verifySketchInBrowser } from './clientCompileCheck';
import { DEFAULT_ENCLOSURE_CONFIG } from './enclosureBuilder';
import {
  clampEnclosureConfigToHardware,
  connectAnyWire,
  disconnectComponentWire,
  disconnectExtraWire,
  findNonOverlappingSpawn,
  getComponentFootprint,
  getEsp32Footprint,
  resolveNonOverlappingPose,
} from './layoutPhysics';
import {
  BOARD_HARDWARE_PROFILES,
  CanonicalBoardModelId,
  evaluateBoardLinkCompatibility,
  generateTwinShimSnippet,
  getSceneMcuBoards,
  identifyHardwareFromHandshake,
  type BoardLinkRecord,
} from './hardwareLink';
import {
  createInitialSimulationState,
  createSimulatorRuntime,
  stepSimulation,
} from './simulatorEngine';
import {
  BoardPose,
  CompileBoardId,
  ComponentType,
  EnclosureConfig,
  EnclosureMetrics,
  EnvironmentInputs,
  PlacedComponent,
  SimEngineMode,
  SimulationState,
  WireConnection,
  WireEndpointRef,
} from './types';

export interface McpToolSchema {
  name: string;
  category: 'inspect' | 'layout_wire' | 'firmware_debug' | 'enclosure' | 'hardware_link';
  description: string;
  mutatesWorkspace: boolean;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_TOOL_DEFINITIONS: McpToolSchema[] = [
  {
    name: 'get_workspace_state',
    category: 'inspect',
    description:
      'Return the complete structured state of the ESP32 Studio 3D workspace including boards, components, wires, firmware codes, enclosure CAD config, simulation state, and linked physical boards.',
    mutatesWorkspace: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_catalog_and_pinouts',
    category: 'inspect',
    description:
      'List available 3D hardware components, MCU boards, dimensions (mm), and pin definitions so AI can place and wire parts accurately.',
    mutatesWorkspace: false,
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Optional filter: mcu, board, output, input, sensor, display, actuator, power, prop',
        },
      },
    },
  },
  {
    name: 'capture_3d_viewport',
    category: 'inspect',
    description:
      'Capture a visual PNG snapshot of the live 3D Three.js workbench viewport (optionally switching camera preset first) for visual layout inspection.',
    mutatesWorkspace: false,
    inputSchema: {
      type: 'object',
      properties: {
        cameraPreset: {
          type: 'string',
          enum: ['iso', 'top', 'front', 'side', 'enclosure'],
        },
      },
    },
  },
  {
    name: 'upsert_components',
    category: 'layout_wire',
    description:
      'Add new 3D components or update existing component coordinates/rotations/colors with automatic collision avoidance so parts never overlap.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          description: 'Array of { id?, type, label?, xMm?, zMm?, yMm?, rotationDeg?, color?, autoWire? }',
        },
        replaceAll: {
          type: 'boolean',
          description: 'If true, replaces all existing components before adding items',
        },
      },
      required: ['items'],
    },
  },
  {
    name: 'remove_components',
    category: 'layout_wire',
    description: 'Remove one or more components by ID and clean up attached wires and board firmware.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
      },
      required: ['ids'],
    },
  },
  {
    name: 'set_wiring',
    category: 'layout_wire',
    description:
      'Connect or disconnect wires between ESP32 pins, component pins, and breadboard sockets using structured WireEndpointRef objects.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        connect: {
          type: 'array',
          description: 'Array of { from: { kind: "esp32", pinLabel } | { kind: "comp", compId, pinKey }, to: ... }',
        },
        disconnectExtraWireIds: { type: 'array', items: { type: 'string' } },
        disconnectComponentPins: {
          type: 'array',
          description: 'Array of { compId, pinKey }',
        },
      },
    },
  },
  {
    name: 'validate_circuit_and_layout',
    category: 'layout_wire',
    description:
      'Run the real electrical MNA solver, netlist wiring audit (power/GND/input-only GPIO/I2C pull-up checks), and 3D bounding-box overlap collision audit.',
    mutatesWorkspace: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'update_firmware',
    category: 'firmware_debug',
    description:
      'Write or update firmware code (Arduino C++, MicroPython, or RISC-V ASM) on the main ESP32 or a secondary MCU board.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        boardId: { type: 'string', description: '"main" or placed MCU component id' },
        code: { type: 'string' },
        engineMode: {
          type: 'string',
          enum: ['cpp_interpret', 'cpp_gcc_hal', 'micropython', 'riscv_c3'],
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'compile_firmware',
    category: 'firmware_debug',
    description:
      'Verify firmware syntax and board-specific hardware constraints (e.g., ESP32 GPIO34-39 input-only guard, WiFi capability).',
    mutatesWorkspace: false,
    inputSchema: {
      type: 'object',
      properties: {
        board: {
          type: 'string',
          enum: [
            'esp32_devkit_v1',
            'esp32_s3',
            'esp32_c3',
            'arduino_uno',
            'arduino_mega',
            'arduino_nano',
            'rpi_pico_w',
            'stm32_bluepill',
          ],
        },
        boardId: { type: 'string' },
      },
    },
  },
  {
    name: 'control_simulation',
    category: 'firmware_debug',
    description: 'Start, stop, or reset the live 3D circuit simulation.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'stop', 'reset'] },
      },
      required: ['action'],
    },
  },
  {
    name: 'set_environment_inputs',
    category: 'firmware_debug',
    description:
      'Adjust virtual environment sensors (temperatureC, humidityPct, distanceCm, lightLux, motionDetected, gasPpm, soilMoisturePct, potValues, buttonStates) for testing and debugging.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        temperatureC: { type: 'number' },
        humidityPct: { type: 'number' },
        distanceCm: { type: 'number' },
        lightLux: { type: 'number' },
        motionDetected: { type: 'boolean' },
        gasPpm: { type: 'number' },
        soilMoisturePct: { type: 'number' },
        potValues: { type: 'object' },
        buttonStates: { type: 'object' },
      },
    },
  },
  {
    name: 'read_debug_telemetry',
    category: 'firmware_debug',
    description:
      'Read live GPIO states, PWM duty cycles, Serial Monitor logs, OLED draw commands, LCD lines, servo angles, and MNA electrical telemetry.',
    mutatesWorkspace: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'run_test_scenario',
    category: 'firmware_debug',
    description:
      'Execute a deterministic automated hardware-in-the-loop test scenario in the simulator: apply sensor inputs, step simulation time, and assert GPIO/PWM/Serial/OLED/Servo/MNA outcomes.',
    mutatesWorkspace: false,
    inputSchema: {
      type: 'object',
      properties: {
        durationMs: { type: 'number', description: 'Total simulation duration to step (default 1500ms, max 10000ms)' },
        envOverrides: { type: 'object', description: 'Optional sensor overrides applied during test' },
        assertions: {
          type: 'array',
          description:
            'Assertions: { kind: "pin_high"|"pin_low"|"pin_pwm_gt"|"serial_contains"|"oled_contains"|"servo_angle_near"|"no_electrical_fault", gpio?, value?, tolerance? }',
        },
      },
    },
  },
  {
    name: 'design_enclosure',
    category: 'enclosure',
    description:
      'Design and customize the 3D-printable CAD enclosure (style, shape profile, lid style, PCB mount, screw size, wall thickness, standoffs, auto-fit, custom cutouts, colors) with automatic collision clamping.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        patch: { type: 'object', description: 'Partial EnclosureConfig fields to update' },
        autoFit: { type: 'boolean', description: 'Auto-size inner dimensions around all current hardware' },
        showInSimulator: { type: 'boolean', description: 'Toggle enclosure overlay visibility in 3D view' },
        addCutout: {
          type: 'object',
          description: 'Optional custom cutout { label, surface, shape, offsetXMm, offsetYMm, widthMm, heightMm, diameterMm }',
        },
      },
    },
  },
  {
    name: 'link_hardware_board',
    category: 'hardware_link',
    description:
      'Inspect linkable MCU boards in the 3D scene, validate strict same-model compatibility against a physical USB probe banner, and generate the Hardware Twin Telemetry Shim sketch.',
    mutatesWorkspace: false,
    inputSchema: {
      type: 'object',
      properties: {
        sceneBoardId: { type: 'string', description: 'Target scene board id (default "main")' },
        probeHandshakeBanner: {
          type: 'string',
          description: 'Optional detected chip banner or @@ESPSTUDIO_ID string to check strict model compatibility',
        },
        includeTwinShim: { type: 'boolean' },
      },
    },
  },
];

export interface StudioWorkspaceSnapshot {
  projectName: string;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig: EnclosureConfig;
  showEnclosureInSim: boolean;
  enclosureMetrics: EnclosureMetrics | null;
  engineMode: SimEngineMode;
  envInputs: EnvironmentInputs;
  simState: SimulationState;
  hardwareLinks: BoardLinkRecord[];
}

export interface StudioCommandHooks {
  captureViewport?: (cameraPreset?: string) => Promise<string | null> | string | null;
  controlSimulation?: (action: 'start' | 'stop' | 'reset') => void;
}

export interface StudioCommandResult {
  ok: boolean;
  toolName: string;
  mutated: boolean;
  summary: string;
  data: Record<string, unknown>;
  nextSnapshot?: StudioWorkspaceSnapshot;
  error?: string;
}

export interface TestScenarioAssertion {
  kind:
    | 'pin_high'
    | 'pin_low'
    | 'pin_pwm_gt'
    | 'serial_contains'
    | 'oled_contains'
    | 'servo_angle_near'
    | 'no_electrical_fault';
  gpio?: number;
  value?: string | number;
  tolerance?: number;
}

function checkLayoutOverlaps(
  boardPresent: boolean,
  boardPose: BoardPose,
  components: PlacedComponent[],
): Array<{ a: string; b: string; overlapMm: number }> {
  const boxes: Array<{ id: string; minX: number; maxX: number; minZ: number; maxZ: number }> = [];
  if (boardPresent) {
    const fp = getEsp32Footprint(boardPose);
    boxes.push({
      id: 'esp32_main',
      minX: boardPose.xMm - fp.halfW,
      maxX: boardPose.xMm + fp.halfW,
      minZ: boardPose.zMm - fp.halfL,
      maxZ: boardPose.zMm + fp.halfL,
    });
  }
  for (const comp of components) {
    const fp = getComponentFootprint(comp);
    boxes.push({
      id: comp.id,
      minX: comp.xMm - fp.halfW,
      maxX: comp.xMm + fp.halfW,
      minZ: comp.zMm - fp.halfL,
      maxZ: comp.zMm + fp.halfL,
    });
  }

  const overlaps: Array<{ a: string; b: string; overlapMm: number }> = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const ox = Math.min(boxes[i].maxX, boxes[j].maxX) - Math.max(boxes[i].minX, boxes[j].minX);
      const oz = Math.min(boxes[i].maxZ, boxes[j].maxZ) - Math.max(boxes[i].minZ, boxes[j].minZ);
      if (ox > 0.5 && oz > 0.5) {
        overlaps.push({
          a: boxes[i].id,
          b: boxes[j].id,
          overlapMm: Number(Math.min(ox, oz).toFixed(1)),
        });
      }
    }
  }
  return overlaps;
}

function computeAutoFitEnclosure(
  baseConfig: EnclosureConfig,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): EnclosureConfig {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxH = 18;

  if (boardPresent) {
    const fp = getEsp32Footprint(boardPose);
    minX = Math.min(minX, boardPose.xMm - fp.halfW);
    maxX = Math.max(maxX, boardPose.xMm + fp.halfW);
    minZ = Math.min(minZ, boardPose.zMm - fp.halfL);
    maxZ = Math.max(maxZ, boardPose.zMm + fp.halfL);
    maxH = Math.max(maxH, ESP32_BOARD_DIMS.totalHeightMm + 10);
  }
  for (const c of components) {
    const spec = COMPONENT_CATALOG[c.type];
    if (!spec || spec.category === 'prop') continue;
    const fp = getComponentFootprint(c);
    minX = Math.min(minX, c.xMm - fp.halfW);
    maxX = Math.max(maxX, c.xMm + fp.halfW);
    minZ = Math.min(minZ, c.zMm - fp.halfL);
    maxZ = Math.max(maxZ, c.zMm + fp.halfL);
    maxH = Math.max(maxH, spec.footprintMm.height + 10);
  }

  if (!Number.isFinite(minX)) {
    return clampEnclosureConfigToHardware(baseConfig, boardPose, boardPresent, components);
  }

  const margin = 8;
  const candidate: EnclosureConfig = {
    ...baseConfig,
    innerWidthMm: Math.max(46, Math.ceil(maxX - minX + margin * 2)),
    innerLengthMm: Math.max(66, Math.ceil(maxZ - minZ + margin * 2)),
    innerHeightMm: Math.max(24, Math.ceil(maxH + baseConfig.standoffHeightMm + 4)),
    offsetXMm: Math.round((minX + maxX) / 2),
    offsetZMm: Math.round((minZ + maxZ) / 2),
  };
  return clampEnclosureConfigToHardware(candidate, boardPose, boardPresent, components);
}

/**
 * Deterministic closed-loop hardware test runner used by MCP `run_test_scenario`.
 */
export function runDeterministicTestScenario(params: {
  snapshot: StudioWorkspaceSnapshot;
  durationMs?: number;
  envOverrides?: Partial<EnvironmentInputs>;
  assertions?: TestScenarioAssertion[];
}): {
  passed: boolean;
  elapsedMs: number;
  results: Array<{ assertion: TestScenarioAssertion; passed: boolean; detail: string }>;
  telemetry: {
    serialLogs: string[];
    pins: Record<number, { digital: 0 | 1; pwmDuty: number; mode: string }>;
    oledTexts: string[];
    servoAngles: Record<number, number>;
    electricalFault: string | null;
    totalCurrentMa: number;
  };
} {
  const durationMs = Math.max(100, Math.min(10000, Number(params.durationMs ?? 1500)));
  const testEnv: EnvironmentInputs = {
    ...params.snapshot.envInputs,
    ...(params.envOverrides ?? {}),
  };

  const runtime = createSimulatorRuntime(
    params.snapshot.code,
    params.snapshot.components,
    testEnv,
    params.snapshot.extraWires,
    params.snapshot.boardPresent,
    { boardCodes: params.snapshot.boardCodes },
  );
  let simState = createInitialSimulationState();
  const stepMs = 50;
  const ticks = Math.ceil(durationMs / stepMs);
  for (let i = 0; i < ticks; i++) {
    simState = stepSimulation(runtime, stepMs, testEnv);
  }

  const mna = solveCircuitMna({
    components: params.snapshot.components,
    extraWires: params.snapshot.extraWires,
    pins: simState.pins,
    envInputs: testEnv,
  });
  const serialTexts = simState.serialLogs.map((l) => l.text);
  const oledTexts = simState.oledCommands
    .filter((c) => c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text || '');

  const assertions = params.assertions ?? [{ kind: 'no_electrical_fault' }];
  const results = assertions.map((assertion) => {
    switch (assertion.kind) {
      case 'no_electrical_fault': {
        const ok = !mna.shortCircuit && mna.overvoltageGpio.length === 0 && !simState.error;
        return {
          assertion,
          passed: ok,
          detail: ok
            ? `No electrical or runtime faults (${mna.totalCurrentMa.toFixed(1)} mA)`
            : mna.faultMessage || simState.error || 'Electrical/runtime fault detected',
        };
      }
      case 'pin_high': {
        const gpio = Number(assertion.gpio);
        const pin = simState.pins[gpio];
        const ok = pin?.digital === 1;
        return {
          assertion,
          passed: ok,
          detail: `GPIO${gpio} digital=${pin?.digital ?? 0} (expected HIGH)`,
        };
      }
      case 'pin_low': {
        const gpio = Number(assertion.gpio);
        const pin = simState.pins[gpio];
        const ok = (pin?.digital ?? 0) === 0;
        return {
          assertion,
          passed: ok,
          detail: `GPIO${gpio} digital=${pin?.digital ?? 0} (expected LOW)`,
        };
      }
      case 'pin_pwm_gt': {
        const gpio = Number(assertion.gpio);
        const minVal = Number(assertion.value ?? 0);
        const duty = simState.pins[gpio]?.pwmDuty ?? 0;
        const ok = duty > minVal;
        return {
          assertion,
          passed: ok,
          detail: `GPIO${gpio} pwmDuty=${duty} (expected > ${minVal})`,
        };
      }
      case 'serial_contains': {
        const needle = String(assertion.value ?? '');
        const ok = serialTexts.some((s) => s.includes(needle));
        return {
          assertion,
          passed: ok,
          detail: ok
            ? `Found "${needle}" in Serial output`
            : `Did not find "${needle}" in ${serialTexts.length} Serial lines`,
        };
      }
      case 'oled_contains': {
        const needle = String(assertion.value ?? '');
        const ok = oledTexts.some((s) => s.includes(needle));
        return {
          assertion,
          passed: ok,
          detail: ok
            ? `Found "${needle}" on OLED`
            : `Did not find "${needle}" in OLED text [${oledTexts.join(' | ')}]`,
        };
      }
      case 'servo_angle_near': {
        const gpio = Number(assertion.gpio);
        const target = Number(assertion.value ?? 90);
        const tol = Number(assertion.tolerance ?? 10);
        const actual = simState.servoAngles[gpio];
        const ok = typeof actual === 'number' && Math.abs(actual - target) <= tol;
        return {
          assertion,
          passed: ok,
          detail: `Servo GPIO${gpio} angle=${actual ?? 'unset'} (expected ${target} ± ${tol}°)`,
        };
      }
      default:
        return { assertion, passed: false, detail: 'Unknown assertion kind' };
    }
  });

  const pinSummary: Record<number, { digital: 0 | 1; pwmDuty: number; mode: string }> = {};
  for (const [k, p] of Object.entries(simState.pins)) {
    pinSummary[Number(k)] = { digital: p.digital, pwmDuty: p.pwmDuty, mode: p.mode };
  }

  return {
    passed: results.every((r) => r.passed),
    elapsedMs: simState.elapsedMs,
    results,
    telemetry: {
      serialLogs: serialTexts.slice(-25),
      pins: pinSummary,
      oledTexts,
      servoAngles: simState.servoAngles,
      electricalFault: mna.faultMessage,
      totalCurrentMa: Number(mna.totalCurrentMa.toFixed(1)),
    },
  };
}

/**
 * Unified Studio Command Executor — shared by:
 *   1. Live Browser MCP Bridge (executing commands from external AI via `/api/mcp`)
 *   2. Built-in MCP Inspector & Quick AI Design Recipes inside `McpStudioDrawer`
 *   3. Automated `node:test` unit tests
 */
export async function executeStudioCommand(
  snapshot: StudioWorkspaceSnapshot,
  toolName: string,
  args: Record<string, unknown> = {},
  hooks: StudioCommandHooks = {},
): Promise<StudioCommandResult> {
  switch (toolName) {
    case 'get_workspace_state': {
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: `Workspace "${snapshot.projectName}" (${snapshot.components.length} components, ${snapshot.extraWires.length} extra wires)`,
        data: {
          projectName: snapshot.projectName,
          boardPresent: snapshot.boardPresent,
          boardPose: snapshot.boardPose,
          engineMode: snapshot.engineMode,
          components: snapshot.components,
          extraWires: snapshot.extraWires,
          code: snapshot.code,
          boardCodes: snapshot.boardCodes,
          enclosureConfig: snapshot.enclosureConfig,
          enclosureMetrics: snapshot.enclosureMetrics,
          showEnclosureInSim: snapshot.showEnclosureInSim,
          simRunning: snapshot.simState.running,
          hardwareLinks: snapshot.hardwareLinks,
          sceneMcuBoards: getSceneMcuBoards(snapshot.boardPresent, snapshot.components).map((b) => ({
            boardId: b.boardId,
            label: b.label,
            modelId: b.modelId,
          })),
        },
      };
    }

    case 'list_catalog_and_pinouts': {
      const filterCat = typeof args.category === 'string' ? args.category.trim().toLowerCase() : '';
      const entries = Object.values(COMPONENT_CATALOG)
        .filter((item) => !filterCat || item.category === filterCat)
        .map((item) => ({
          type: item.type,
          nameEn: item.nameEn,
          nameTh: item.nameTh,
          category: item.category,
          footprintMm: item.footprintMm,
          pins: item.pins.map((p) => ({
            key: p.key,
            label: p.label,
            kind: p.kind,
            defaultGpio: p.defaultGpio,
          })),
        }));
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: `Returned ${entries.length} catalog hardware definitions`,
        data: { count: entries.length, items: entries },
      };
    }

    case 'capture_3d_viewport': {
      const preset = typeof args.cameraPreset === 'string' ? args.cameraPreset : undefined;
      const dataUrl = hooks.captureViewport ? await hooks.captureViewport(preset) : null;
      return {
        ok: Boolean(dataUrl),
        toolName,
        mutated: false,
        summary: dataUrl
          ? `Captured 3D viewport PNG (${Math.round(dataUrl.length / 1024)} KB)`
          : '3D viewport capture unavailable in headless mode',
        data: {
          cameraPreset: preset ?? 'current',
          imageDataUrl: dataUrl,
        },
        error: dataUrl ? undefined : 'Live 3D WebGL canvas not attached',
      };
    }

    case 'upsert_components': {
      const rawItems = Array.isArray(args.items)
        ? args.items
        : Array.isArray(args.components)
          ? args.components
          : [];
      if (rawItems.length === 0) {
        return {
          ok: false,
          toolName,
          mutated: false,
          summary: 'No items provided to upsert_components',
          data: {},
          error: 'Expected non-empty array in args.items',
        };
      }

      let nextComps = args.replaceAll === true ? [] : [...snapshot.components];
      const nextExtraWires = args.replaceAll === true ? [] : [...snapshot.extraWires];
      const upsertedIds: string[] = [];

      for (let i = 0; i < Math.min(rawItems.length, 40); i++) {
        const raw = rawItems[i];
        if (!raw || typeof raw !== 'object') continue;
        const obj = raw as Record<string, unknown>;
        const existingIdx =
          typeof obj.id === 'string' ? nextComps.findIndex((c) => c.id === obj.id) : -1;

        if (existingIdx >= 0) {
          const cur = nextComps[existingIdx];
          const targetX = typeof obj.xMm === 'number' ? obj.xMm : cur.xMm;
          const targetZ = typeof obj.zMm === 'number' ? obj.zMm : cur.zMm;
          const nextRot = typeof obj.rotationDeg === 'number' ? obj.rotationDeg : cur.rotationDeg;
          const fp = getComponentFootprint({ ...cur, rotationDeg: nextRot });
          const resolved = resolveNonOverlappingPose({
            movingId: cur.id,
            targetX,
            targetZ,
            prevX: cur.xMm,
            prevZ: cur.zMm,
            halfW: fp.halfW,
            halfL: fp.halfL,
            boardPose: snapshot.boardPose,
            boardPresent: snapshot.boardPresent,
            components: nextComps,
            enclosureConfig: snapshot.showEnclosureInSim ? snapshot.enclosureConfig : null,
          });
          nextComps[existingIdx] = {
            ...cur,
            label: typeof obj.label === 'string' ? obj.label.slice(0, 64) : cur.label,
            xMm: resolved.xMm,
            zMm: resolved.zMm,
            yMm: typeof obj.yMm === 'number' ? obj.yMm : cur.yMm,
            rotationDeg: nextRot,
            color: typeof obj.color === 'string' ? obj.color : cur.color,
          };
          upsertedIds.push(cur.id);
        } else {
          const type = String(obj.type ?? '') as ComponentType;
          const spec = COMPONENT_CATALOG[type];
          if (!spec) continue;
          const spawn = findNonOverlappingSpawn(
            type,
            snapshot.boardPose,
            snapshot.boardPresent,
            nextComps,
            snapshot.showEnclosureInSim ? snapshot.enclosureConfig : null,
          );
          const id =
            typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.id)
              ? obj.id
              : `${type}-mcp-${Date.now()}-${i}`;
          const autoWire = obj.autoWire !== false && spec.category !== 'mcu' && type !== 'breadboard';
          const pinMap = autoWire
            ? autoAssignComponentPinMap(type, nextComps, nextExtraWires)
            : {};
          const newComp: PlacedComponent = {
            id,
            type,
            label:
              typeof obj.label === 'string' && obj.label.trim().length > 0
                ? obj.label.trim().slice(0, 64)
                : `${spec.nameEn.split(' ')[0]} ${nextComps.filter((c) => c.type === type).length + 1}`,
            xMm: typeof obj.xMm === 'number' ? obj.xMm : spawn.xMm,
            zMm: typeof obj.zMm === 'number' ? obj.zMm : spawn.zMm,
            yMm: typeof obj.yMm === 'number' ? obj.yMm : 0,
            rotationDeg: typeof obj.rotationDeg === 'number' ? obj.rotationDeg : 0,
            rotXDeg: 0,
            rotZDeg: 0,
            pinMap,
            color: typeof obj.color === 'string' ? obj.color : type === 'led' ? '#EF4444' : undefined,
          };

          // Enforce non-overlapping pose if explicit xMm/zMm were supplied
          if (typeof obj.xMm === 'number' || typeof obj.zMm === 'number') {
            const fp = getComponentFootprint(newComp);
            const resolved = resolveNonOverlappingPose({
              movingId: newComp.id,
              targetX: newComp.xMm,
              targetZ: newComp.zMm,
              prevX: spawn.xMm,
              prevZ: spawn.zMm,
              halfW: fp.halfW,
              halfL: fp.halfL,
              boardPose: snapshot.boardPose,
              boardPresent: snapshot.boardPresent,
              components: nextComps,
              enclosureConfig: snapshot.showEnclosureInSim ? snapshot.enclosureConfig : null,
            });
            newComp.xMm = resolved.xMm;
            newComp.zMm = resolved.zMm;
          }

          nextComps = [...nextComps, newComp];
          upsertedIds.push(newComp.id);
        }
      }

      const nextEnclosure = clampEnclosureConfigToHardware(
        snapshot.enclosureConfig,
        snapshot.boardPose,
        snapshot.boardPresent,
        nextComps,
      );

      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Upserted ${upsertedIds.length} component(s): ${upsertedIds.join(', ')}`,
        data: { upsertedIds, totalComponents: nextComps.length },
        nextSnapshot: {
          ...snapshot,
          components: nextComps,
          extraWires: nextExtraWires,
          enclosureConfig: nextEnclosure,
        },
      };
    }

    case 'remove_components': {
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
      const idSet = new Set(ids);
      const nextComps = snapshot.components.filter((c) => !idSet.has(c.id));
      const nextWires = snapshot.extraWires.filter(
        (w) =>
          !(w.from.kind === 'comp' && idSet.has(w.from.compId)) &&
          !(w.to.kind === 'comp' && idSet.has(w.to.compId)),
      );
      const nextBoardCodes = { ...snapshot.boardCodes };
      for (const id of ids) delete nextBoardCodes[id];
      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Removed ${snapshot.components.length - nextComps.length} component(s)`,
        data: { remainingComponents: nextComps.length },
        nextSnapshot: {
          ...snapshot,
          components: nextComps,
          extraWires: nextWires,
          boardCodes: nextBoardCodes,
        },
      };
    }

    case 'set_wiring': {
      let nextComps = [...snapshot.components];
      let nextWires = [...snapshot.extraWires];
      let connectedCount = 0;
      let disconnectedCount = 0;

      if (Array.isArray(args.disconnectExtraWireIds)) {
        for (const wid of args.disconnectExtraWireIds) {
          nextWires = disconnectExtraWire(nextWires, String(wid));
          disconnectedCount++;
        }
      }

      if (Array.isArray(args.disconnectComponentPins)) {
        for (const item of args.disconnectComponentPins) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as { compId?: unknown; pinKey?: unknown };
          if (typeof obj.compId === 'string' && typeof obj.pinKey === 'string') {
            nextComps = disconnectComponentWire(nextComps, obj.compId, obj.pinKey);
            disconnectedCount++;
          }
        }
      }

      if (Array.isArray(args.connect)) {
        for (const item of args.connect) {
          if (!item || typeof item !== 'object') continue;
          const pair = item as { from?: WireEndpointRef; to?: WireEndpointRef };
          if (!pair.from || !pair.to) continue;
          const res = connectAnyWire(nextComps, nextWires, pair.from, pair.to);
          nextComps = res.components;
          nextWires = res.extraWires;
          connectedCount++;
        }
      }

      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Updated wiring (+${connectedCount} connected, -${disconnectedCount} disconnected)`,
        data: { connectedCount, disconnectedCount, extraWireCount: nextWires.length },
        nextSnapshot: {
          ...snapshot,
          components: nextComps,
          extraWires: nextWires,
        },
      };
    }

    case 'validate_circuit_and_layout': {
      const netlist = buildCircuitNetlist(
        snapshot.boardPresent,
        snapshot.components,
        snapshot.extraWires,
      );
      const wiringAudit = auditCircuitWiring(netlist);
      const mna = solveCircuitMna({
        components: snapshot.components,
        extraWires: snapshot.extraWires,
        pins: snapshot.simState.pins,
        envInputs: snapshot.envInputs,
      });
      const overlaps = checkLayoutOverlaps(
        snapshot.boardPresent,
        snapshot.boardPose,
        snapshot.components,
      );
      const ok =
        !mna.shortCircuit &&
        mna.overvoltageGpio.length === 0 &&
        overlaps.length === 0 &&
        wiringAudit.filter((w) => w.severity === 'error').length === 0;
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: ok
          ? `Circuit & layout valid (${mna.totalCurrentMa.toFixed(1)} mA, 0 overlaps)`
          : `Found ${wiringAudit.length} wiring issue(s), ${overlaps.length} 3D overlap(s)`,
        data: {
          valid: ok,
          shortCircuit: mna.shortCircuit,
          overvoltageGpio: mna.overvoltageGpio,
          totalCurrentMa: Number(mna.totalCurrentMa.toFixed(1)),
          faultMessage: mna.faultMessage,
          wiringAudit: wiringAudit.map((w) => ({
            severity: w.severity,
            messageEn: w.messageEn,
            messageTh: w.messageTh,
          })),
          overlaps,
        },
      };
    }

    case 'update_firmware': {
      const code = typeof args.code === 'string' ? args.code : '';
      if (!code.trim()) {
        return {
          ok: false,
          toolName,
          mutated: false,
          summary: 'Code cannot be empty',
          data: {},
          error: 'args.code must be a non-empty string',
        };
      }
      const boardId = typeof args.boardId === 'string' && args.boardId ? args.boardId : 'main';
      const nextEngineMode: SimEngineMode =
        args.engineMode === 'cpp_interpret' ||
        args.engineMode === 'cpp_gcc_hal' ||
        args.engineMode === 'micropython' ||
        args.engineMode === 'riscv_c3'
          ? args.engineMode
          : snapshot.engineMode;

      const nextSnapshot: StudioWorkspaceSnapshot =
        boardId === 'main'
          ? { ...snapshot, code, engineMode: nextEngineMode }
          : {
              ...snapshot,
              boardCodes: { ...snapshot.boardCodes, [boardId]: code },
              engineMode: nextEngineMode,
            };

      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Updated firmware on "${boardId}" (${code.split('\n').length} lines)`,
        data: { boardId, lines: code.split('\n').length, engineMode: nextEngineMode },
        nextSnapshot,
      };
    }

    case 'compile_firmware': {
      const boardId = typeof args.boardId === 'string' && args.boardId ? args.boardId : 'main';
      const board = (typeof args.board === 'string' ? args.board : 'esp32_devkit_v1') as CompileBoardId;
      const targetCode = boardId === 'main' ? snapshot.code : (snapshot.boardCodes[boardId] ?? '');
      const result = verifySketchInBrowser(targetCode, board);
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: result.ok
          ? `Compile check passed for ${result.boardLabel}`
          : `Compile check found ${result.diagnostics.length} diagnostic(s)`,
        data: { ...result },
      };
    }

    case 'control_simulation': {
      const action = args.action;
      if (action !== 'start' && action !== 'stop' && action !== 'reset') {
        return {
          ok: false,
          toolName,
          mutated: false,
          summary: 'Invalid simulation action',
          data: {},
          error: 'action must be start | stop | reset',
        };
      }
      hooks.controlSimulation?.(action);
      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Simulation action executed: ${action}`,
        data: { action },
      };
    }

    case 'set_environment_inputs': {
      const nextEnv: EnvironmentInputs = {
        ...snapshot.envInputs,
        ...(typeof args.temperatureC === 'number' ? { temperatureC: args.temperatureC } : {}),
        ...(typeof args.humidityPct === 'number' ? { humidityPct: args.humidityPct } : {}),
        ...(typeof args.distanceCm === 'number' ? { distanceCm: args.distanceCm } : {}),
        ...(typeof args.lightLux === 'number' ? { lightLux: args.lightLux } : {}),
        ...(typeof args.motionDetected === 'boolean' ? { motionDetected: args.motionDetected } : {}),
        ...(typeof args.gasPpm === 'number' ? { gasPpm: args.gasPpm } : {}),
        ...(typeof args.soilMoisturePct === 'number' ? { soilMoisturePct: args.soilMoisturePct } : {}),
        ...(args.potValues && typeof args.potValues === 'object'
          ? { potValues: { ...snapshot.envInputs.potValues, ...(args.potValues as Record<string, number>) } }
          : {}),
        ...(args.buttonStates && typeof args.buttonStates === 'object'
          ? { buttonStates: { ...snapshot.envInputs.buttonStates, ...(args.buttonStates as Record<string, boolean>) } }
          : {}),
      };
      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Updated environment inputs (temp=${nextEnv.temperatureC}°C, dist=${nextEnv.distanceCm}cm)`,
        data: { envInputs: nextEnv },
        nextSnapshot: { ...snapshot, envInputs: nextEnv },
      };
    }

    case 'read_debug_telemetry': {
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: `Sim running=${snapshot.simState.running}, elapsed=${snapshot.simState.elapsedMs}ms, serial=${snapshot.simState.serialLogs.length} lines`,
        data: {
          running: snapshot.simState.running,
          elapsedMs: snapshot.simState.elapsedMs,
          pins: snapshot.simState.pins,
          serialLogs: snapshot.simState.serialLogs.slice(-30),
          oledCommands: snapshot.simState.oledCommands,
          lcdLines: snapshot.simState.lcdLines,
          servoAngles: snapshot.simState.servoAngles,
          buzzerFreq: snapshot.simState.buzzerFreq,
          electrical: snapshot.simState.electrical,
          hardwareWarnings: snapshot.simState.hardwareWarnings ?? [],
          error: snapshot.simState.error,
        },
      };
    }

    case 'run_test_scenario': {
      const report = runDeterministicTestScenario({
        snapshot,
        durationMs: typeof args.durationMs === 'number' ? args.durationMs : 1500,
        envOverrides:
          args.envOverrides && typeof args.envOverrides === 'object'
            ? (args.envOverrides as Partial<EnvironmentInputs>)
            : undefined,
        assertions: Array.isArray(args.assertions)
          ? (args.assertions as TestScenarioAssertion[])
          : undefined,
      });
      const passCount = report.results.filter((r) => r.passed).length;
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: report.passed
          ? `Test PASSED (${passCount}/${report.results.length} assertions, ${report.elapsedMs}ms)`
          : `Test FAILED (${passCount}/${report.results.length} assertions passed)`,
        data: report,
      };
    }

    case 'design_enclosure': {
      const patch =
        args.patch && typeof args.patch === 'object'
          ? (args.patch as Partial<EnclosureConfig>)
          : {};
      let nextCfg: EnclosureConfig = {
        ...DEFAULT_ENCLOSURE_CONFIG,
        ...snapshot.enclosureConfig,
        ...patch,
      };

      if (args.addCutout && typeof args.addCutout === 'object') {
        const c = args.addCutout as Record<string, unknown>;
        const surface =
          c.surface === 'lid' ||
          c.surface === 'front' ||
          c.surface === 'back' ||
          c.surface === 'left' ||
          c.surface === 'right' ||
          c.surface === 'floor'
            ? c.surface
            : 'lid';
        const shape = c.shape === 'rect' || c.shape === 'circle' || c.shape === 'slot' ? c.shape : 'rect';
        nextCfg = {
          ...nextCfg,
          customCutouts: [
            ...nextCfg.customCutouts,
            {
              id: `cutout-mcp-${Date.now()}`,
              label: typeof c.label === 'string' ? c.label.slice(0, 40) : 'MCP Cutout',
              surface,
              shape,
              offsetXMm: Number(c.offsetXMm ?? 0),
              offsetYMm: Number(c.offsetYMm ?? 0),
              widthMm: Math.max(2, Number(c.widthMm ?? 12)),
              heightMm: Math.max(2, Number(c.heightMm ?? 8)),
              diameterMm: Math.max(2, Number(c.diameterMm ?? 6)),
            },
          ],
        };
      }

      if (args.autoFit === true) {
        nextCfg = computeAutoFitEnclosure(
          nextCfg,
          snapshot.boardPose,
          snapshot.boardPresent,
          snapshot.components,
        );
      } else {
        nextCfg = clampEnclosureConfigToHardware(
          nextCfg,
          snapshot.boardPose,
          snapshot.boardPresent,
          snapshot.components,
        );
      }

      const nextShow =
        typeof args.showInSimulator === 'boolean'
          ? args.showInSimulator
          : snapshot.showEnclosureInSim;

      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Updated 3D enclosure (${nextCfg.style}, inner ${nextCfg.innerWidthMm}×${nextCfg.innerLengthMm}×${nextCfg.innerHeightMm} mm)`,
        data: {
          enclosureConfig: nextCfg,
          showEnclosureInSim: nextShow,
          previousMetrics: snapshot.enclosureMetrics,
        },
        nextSnapshot: {
          ...snapshot,
          enclosureConfig: nextCfg,
          showEnclosureInSim: nextShow,
        },
      };
    }

    case 'link_hardware_board': {
      const boards = getSceneMcuBoards(snapshot.boardPresent, snapshot.components);
      const targetId = typeof args.sceneBoardId === 'string' && args.sceneBoardId ? args.sceneBoardId : 'main';
      const targetBoard = boards.find((b) => b.boardId === targetId) ?? boards[0];

      if (!targetBoard) {
        return {
          ok: false,
          toolName,
          mutated: false,
          summary: 'No linkable MCU board in the current 3D scene',
          data: { boards: [] },
          error: 'Add an MCU board to the scene first',
        };
      }

      const probeBanner = typeof args.probeHandshakeBanner === 'string' ? args.probeHandshakeBanner : '';
      let compatibility = null;
      let detected = null;
      if (probeBanner) {
        detected = identifyHardwareFromHandshake({
          portKey: 'mcp_probe',
          rawHandshakeText: probeBanner,
        });
        compatibility = evaluateBoardLinkCompatibility(
          targetBoard,
          detected,
          snapshot.hardwareLinks,
        );
      }

      return {
        ok: true,
        toolName,
        mutated: false,
        summary: compatibility
          ? compatibility.messageEn
          : `Scene board "${targetBoard.label}" requires exact model "${targetBoard.modelId}"`,
        data: {
          targetBoard: {
            boardId: targetBoard.boardId,
            label: targetBoard.label,
            modelId: targetBoard.modelId,
            chipFamily: targetBoard.profile.chipFamily,
            flashProtocol: targetBoard.profile.flashProtocol,
          },
          allSceneBoards: boards.map((b) => ({
            boardId: b.boardId,
            label: b.label,
            modelId: b.modelId,
          })),
          detected,
          compatibility,
          twinShimCode:
            args.includeTwinShim === true
              ? generateTwinShimSnippet(targetBoard.modelId as CanonicalBoardModelId)
              : undefined,
          supportedModels: Object.keys(BOARD_HARDWARE_PROFILES),
        },
      };
    }

    default:
      return {
        ok: false,
        toolName,
        mutated: false,
        summary: `Unknown MCP tool: ${toolName}`,
        data: {},
        error: `Tool "${toolName}" is not registered`,
      };
  }
}
