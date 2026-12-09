import {
  autoAssignComponentPinMap,
  COMPONENT_CATALOG,
  ESP32_BOARD_DIMS,
  ESP32_SPATIAL_META,
  findBreadboardSocket,
  findPinByLabel,
  getComponentPinDefs,
} from './esp32Pinout';
import { computeYawToFaceTarget, validateSpatialRealism } from './spatialRealism';
import {
  auditCircuitWiring,
  buildCircuitNetlist,
  getBoardGpioProfile,
  getPrimaryStandaloneMcu,
} from './circuitNetlist';
import { solveCircuitMna } from './circuitMna';
import { verifySketchInBrowser } from './clientCompileCheck';
import {
  computeAutoFitEnclosurePatch,
  DEFAULT_ENCLOSURE_CONFIG,
} from './enclosureBuilder';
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
import { resolveAllDirectMatedConnections } from './pinMatingPhysics';
import {
  evaluateWireEnclosureFit,
  makeExtraWireId,
  makePinMapWireId,
  normalizeTargetWireId,
  organizeCircuitWires,
  resolveCircuitWirePaths,
  type WireBundleGrouping,
  type WireOrganizeStrategy,
} from './wireOrganizer';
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
  WireClipAnchor,
  WireConnection,
  WireEndpointRef,
  WireRouteSpec,
} from './types';

export interface McpToolSchema {
  name: string;
  category: 'inspect' | 'layout_wire' | 'firmware_debug' | 'enclosure' | 'hardware_link' | 'gateway';
  description: string;
  mutatesWorkspace: boolean;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const MCP_ACTION_CATALOG: McpToolSchema[] = [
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
          description:
            'Array of { id?, type, label?, xMm?, zMm?, yMm?, rotationDeg?, rotXDeg?, rotZDeg?, standVertical?, faceTarget?: string | { xMm, zMm }, color?, autoWire? }',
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
      'Connect, disconnect, or set custom 3D wire routes and workbench cable clip anchors using structured WireEndpointRef objects, wireRoutes patches, and wireClips.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        connect: {
          type: 'array',
          description:
            'Array of { from: WireEndpointRef, to: WireEndpointRef, color?, route?: WireRouteSpec }',
        },
        disconnectExtraWireIds: { type: 'array', items: { type: 'string' } },
        disconnectComponentPins: {
          type: 'array',
          description: 'Array of { compId, pinKey }',
        },
        wireRoutes: {
          type: 'object',
          description:
            'Map of wireId ("pinMap:<compId>:<pinKey>" or "extra:<wireId>") -> WireRouteSpec | null (null resets to auto)',
        },
        wireClips: {
          type: 'array',
          description: 'Array of WireClipAnchor { id, xMm, yMm?, zMm, rotationDeg?, widthMm? } to upsert',
        },
        removeClipIds: {
          type: 'array',
          items: { type: 'string' },
        },
      },
    },
  },
  {
    name: 'organize_wires',
    category: 'layout_wire',
    description:
      'Automatically organize and dress 3D jumper wires (perimeter_bus, low_profile, under_pcb, clear_displays, reset_auto) around keepout zones while respecting rigid DuPont plug housings, minimum 4.5mm bend radius, and actual PCB standoff height.',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        strategy: {
          type: 'string',
          enum: ['perimeter_bus', 'low_profile', 'under_pcb', 'clear_displays', 'reset_auto'],
        },
        wireIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subset of wireIds to dress; defaults to all wires',
        },
        preserveCustom: {
          type: 'boolean',
          description: 'Skip wires manually sculpted by user (default true)',
        },
        bundleBy: {
          type: 'string',
          enum: ['power_signal', 'side', 'none'],
        },
        addClips: {
          type: 'boolean',
          description: 'Place physical U-channel cable clips along perimeter lanes when routing perimeter_bus/clear_displays',
        },
      },
      required: ['strategy'],
    },
  },
  {
    name: 'inspect_wire_clearance',
    category: 'inspect',
    description:
      'Audit all 3D jumper wires against enclosure walls, lid, downward lip, M3 screw bosses, sloped roof, display/MCU occlusion, and minimum conductor bend radius (R >= 4.5mm).',
    mutatesWorkspace: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'validate_circuit_and_layout',
    category: 'layout_wire',
    description:
      'Run the real electrical MNA solver, netlist wiring audit (power/GND/input-only GPIO/I2C pull-up checks), 3D bounding-box overlap collision audit, and physical wire/enclosure clearance audit.',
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

/**
 * Exactly 2 Universal MCP Gateway Tools exposed to all MCP clients (Gemini Web, Cursor, Claude, Stdio):
 *  1. `studio_inspect` — read-only inspection across workspace, catalog/pinouts, telemetry, audit, 3D viewport PNG, and hardware links
 *  2. `studio_execute` — batched execution of 3D layout, wiring, firmware, simulation, test assertions, and CAD enclosure actions
 */
export const MCP_TOOL_DEFINITIONS: McpToolSchema[] = [
  {
    name: 'studio_inspect',
    category: 'gateway',
    description:
      'Read-only ESP32 Studio inspector. Pass include: ["workspace","catalog","telemetry","validate","wire_clearance","viewport","hardware_link"] (defaults to ["workspace"]) to fetch live 3D board/component/wire/firmware state, hardware catalog with pinouts & spatial metadata (role, frontAxis, pinSide, mountingZone, interactionZone, keepOutMm, plus mainBoard), debug telemetry, electrical MNA + spatial/collision audit, physical wire/enclosure clearance report, a 3D PNG screenshot (cameraPreset: iso|top|front|side|enclosure), or USB hardware link info in a single call.',
    mutatesWorkspace: false,
    inputSchema: {
      type: 'object',
      properties: {
        include: {
          type: 'array',
          description:
            'Sections to return: workspace, catalog, telemetry, validate, wire_clearance, viewport, hardware_link (default: ["workspace"])',
          items: {
            type: 'string',
            enum: ['workspace', 'catalog', 'telemetry', 'validate', 'wire_clearance', 'viewport', 'hardware_link'],
          },
        },
        category: {
          type: 'string',
          description: 'Optional catalog filter: mcu, board, output, input, sensor, display, actuator, power, prop',
        },
        cameraPreset: {
          type: 'string',
          enum: ['iso', 'top', 'front', 'side', 'enclosure'],
          description: 'Camera preset when "viewport" is included',
        },
        sceneBoardId: { type: 'string', description: 'Board id for hardware_link (default "main")' },
        probeHandshakeBanner: { type: 'string', description: 'Optional USB probe handshake banner' },
        includeTwinShim: { type: 'boolean', description: 'Include Hardware Twin shim sketch in hardware_link' },
      },
    },
  },
  {
    name: 'studio_execute',
    category: 'gateway',
    description:
      'Batch-execute one or more ESP32 Studio actions sequentially in one turn with a single Undo checkpoint. Spatial design rules: inspect catalog metadata (role, frontAxis, pinSide, mountingZone, interactionZone, keepOutMm) first; keep ui_display (OLED/LCD) upright (rotationDeg near 0 so text reads right-side-up from iso camera), orient sensing_directional (hcsr04/pir/radar) with standVertical: true or pass faceTarget: "<targetCompId>" | {xMm, zMm} in upsert_components to auto-compute rotationDeg and standVertical so frontAxis faces the target unobstructed, keep microsd/USB ports facing outer edges, keep external_stage props (prop_car/prop_box/prop_water_tank) outside enclosures within actuator reach, and finish wiring with organize_wires (strategy:"perimeter_bus") to route neatly around keepOutMm without occluding displays or sensors. Each item in actions requires "action" plus its parameters: set_main_board ({present: boolean, pose?: {xMm?, zMm?, rotationDeg?}}), upsert_components ({items: [{id?, type, label?, xMm?, zMm?, yMm?, rotationDeg?, rotXDeg?, rotZDeg?, standVertical?, faceTarget?: string | {xMm, zMm}, color?, autoWire?}], replaceAll?}), remove_components ({ids}), set_wiring ({connect?: [{from: {kind:"esp32", pinLabel:"D2"} | {kind:"comp", compId, pinKey}, to: {kind:"esp32", pinLabel} | {kind:"comp", compId, pinKey}, color?, route?}], disconnectExtraWireIds?, disconnectComponentPins?, wireRoutes?, wireClips?, removeClipIds?}), organize_wires ({strategy, wireIds?, preserveCustom?, bundleBy?, addClips?, verbose?}), inspect_wire_clearance ({verbose?}), update_firmware ({boardId?, code, engineMode?}), compile_firmware ({board?, boardId?}), control_simulation ({command: "start"|"stop"|"reset"}), set_environment_inputs ({temperatureC?, humidityPct?, distanceCm?, lightLux?, motionDetected?, gasPpm?, soilMoisturePct?, potValues?, buttonStates?}), run_test_scenario ({durationMs?, envOverrides?, assertions?}), design_enclosure ({patch?, autoFit?, showInSimulator?, addCutout?}), capture_3d_viewport ({cameraPreset?}), validate_circuit_and_layout ({}), read_debug_telemetry ({}), link_hardware_board ({sceneBoardId?, probeHandshakeBanner?, includeTwinShim?}).',
    mutatesWorkspace: true,
    inputSchema: {
      type: 'object',
      properties: {
        actions: {
          type: 'array',
          description:
            'Ordered list of actions to apply sequentially against the live workspace snapshot (max 30 per batch).',
          items: {
            type: 'object',
            properties: {
              action: {
                type: 'string',
                enum: [
                  'set_main_board',
                  'upsert_components',
                  'remove_components',
                  'set_wiring',
                  'organize_wires',
                  'inspect_wire_clearance',
                  'update_firmware',
                  'compile_firmware',
                  'control_simulation',
                  'set_environment_inputs',
                  'run_test_scenario',
                  'design_enclosure',
                  'capture_3d_viewport',
                  'validate_circuit_and_layout',
                  'read_debug_telemetry',
                  'link_hardware_board',
                  'get_workspace_state',
                  'list_catalog_and_pinouts',
                ],
              },
            },
            required: ['action'],
          },
        },
      },
      required: ['actions'],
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
  wireRoutes?: Record<string, WireRouteSpec>;
  wireClips?: WireClipAnchor[];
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
  controlSimulation?: (
    action: 'start' | 'stop' | 'reset',
    snapshot?: StudioWorkspaceSnapshot,
  ) => void | Promise<SimulationState | void>;
  syncWorkspaceSnapshot?: (snapshot: StudioWorkspaceSnapshot) => void | Promise<void>;
  readLiveSimState?: () => SimulationState | null;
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
  const directMating = resolveAllDirectMatedConnections(boardPose, boardPresent, components);
  const seatedPairs = new Set<string>();
  for (const r of Object.values(directMating.reports)) {
    if (r.status === 'seated' && r.targetId) {
      const aId = r.movingId === '__esp32__' ? 'esp32_main' : r.movingId;
      const bId = r.targetId === '__esp32__' ? 'esp32_main' : r.targetId;
      seatedPairs.add(`${aId}<->${bId}`);
      seatedPairs.add(`${bId}<->${aId}`);
    }
  }

  const boxes: Array<{
    id: string;
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    minY: number;
    maxY: number;
  }> = [];
  if (boardPresent) {
    const fp = getEsp32Footprint(boardPose);
    boxes.push({
      id: 'esp32_main',
      minX: boardPose.xMm - fp.halfW,
      maxX: boardPose.xMm + fp.halfW,
      minZ: boardPose.zMm - fp.halfL,
      maxZ: boardPose.zMm + fp.halfL,
      minY: fp.minY ?? 0,
      maxY: fp.maxY ?? fp.heightMm,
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
      minY: fp.minY ?? 0,
      maxY: fp.maxY ?? fp.heightMm,
    });
  }

  const overlaps: Array<{ a: string; b: string; overlapMm: number }> = [];
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (seatedPairs.has(`${boxes[i].id}<->${boxes[j].id}`)) continue;
      if (boxes[i].maxY <= boxes[j].minY + 0.25 || boxes[j].maxY <= boxes[i].minY + 0.25) {
        continue;
      }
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
    { boardCodes: params.snapshot.boardCodes, boardPose: params.snapshot.boardPose },
  );
  let simState = createInitialSimulationState();
  const stepMs = 50;
  const ticks = Math.ceil(durationMs / stepMs);
  for (let i = 0; i < ticks; i++) {
    simState = stepSimulation(runtime, stepMs, testEnv);
  }

  const mna = solveCircuitMna({
    boardPresent: params.snapshot.boardPresent,
    boardPose: params.snapshot.boardPose,
    components: params.snapshot.components,
    extraWires: params.snapshot.extraWires,
    pins: simState.pins,
    envInputs: testEnv,
    wireSdaPin: runtime.wireSdaPin,
    wireSclPin: runtime.wireSclPin,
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

const INSPECT_SECTION_TO_ACTION: Record<string, string> = {
  workspace: 'get_workspace_state',
  get_workspace_state: 'get_workspace_state',
  catalog: 'list_catalog_and_pinouts',
  list_catalog_and_pinouts: 'list_catalog_and_pinouts',
  telemetry: 'read_debug_telemetry',
  read_debug_telemetry: 'read_debug_telemetry',
  validate: 'validate_circuit_and_layout',
  validate_circuit_and_layout: 'validate_circuit_and_layout',
  wire_clearance: 'inspect_wire_clearance',
  inspect_wire_clearance: 'inspect_wire_clearance',
  viewport: 'capture_3d_viewport',
  capture_3d_viewport: 'capture_3d_viewport',
  hardware_link: 'link_hardware_board',
  link_hardware_board: 'link_hardware_board',
};

/**
 * Unified Studio Command Executor — shared by:
 *   1. Live Browser MCP Bridge (executing gateway `studio_inspect` / `studio_execute` or direct actions)
 *   2. Built-in MCP Inspector & Quick AI Design Recipes inside `McpStudioDrawer`
 *   3. Automated `node:test` unit tests
 */
export async function executeStudioCommand(
  snapshot: StudioWorkspaceSnapshot,
  toolName: string,
  args: Record<string, unknown> = {},
  hooks: StudioCommandHooks = {},
): Promise<StudioCommandResult> {
  if (toolName === 'studio_inspect') {
    const rawInclude = Array.isArray(args.include) ? args.include : ['workspace'];
    const requestedSections = (rawInclude.length > 0 ? rawInclude : ['workspace'])
      .map((s) => String(s).trim().toLowerCase())
      .filter((s) => s.length > 0);

    const sections: Record<string, unknown> = {};
    const errors: string[] = [];
    const summaries: string[] = [];
    let capturedDataUrl: string | null = null;
    let capturedPreset: string | undefined;

    for (const sec of requestedSections) {
      const mappedAction = INSPECT_SECTION_TO_ACTION[sec];
      if (!mappedAction) {
        errors.push(`Unknown inspect section: "${sec}"`);
        continue;
      }
      const actionArgs: Record<string, unknown> = {};
      if (mappedAction === 'list_catalog_and_pinouts' && typeof args.category === 'string') {
        actionArgs.category = args.category;
      } else if (mappedAction === 'capture_3d_viewport' && typeof args.cameraPreset === 'string') {
        actionArgs.cameraPreset = args.cameraPreset;
      } else if (mappedAction === 'link_hardware_board') {
        if (typeof args.sceneBoardId === 'string') actionArgs.sceneBoardId = args.sceneBoardId;
        if (typeof args.probeHandshakeBanner === 'string') {
          actionArgs.probeHandshakeBanner = args.probeHandshakeBanner;
        }
        if (typeof args.includeTwinShim === 'boolean') {
          actionArgs.includeTwinShim = args.includeTwinShim;
        }
      }

      const sub = await executeSingleStudioCommand(snapshot, mappedAction, actionArgs, hooks);
      summaries.push(sub.summary);
      if (!sub.ok && sub.error) errors.push(`${sec}: ${sub.error}`);

      if (mappedAction === 'capture_3d_viewport') {
        const { imageDataUrl, ...rest } = sub.data as { imageDataUrl?: unknown } & Record<string, unknown>;
        if (typeof imageDataUrl === 'string' && imageDataUrl.startsWith('data:image/png;base64,')) {
          capturedDataUrl = imageDataUrl;
          capturedPreset = typeof rest.cameraPreset === 'string' ? rest.cameraPreset : undefined;
        }
        sections[sec] = {
          ...rest,
          captured: Boolean(capturedDataUrl),
        };
      } else {
        sections[sec] = sub.data;
      }
    }

    const ok = errors.length === 0;
    return {
      ok,
      toolName: 'studio_inspect',
      mutated: false,
      summary: summaries.length > 0 ? summaries.join(' · ') : 'Inspected studio workspace',
      data: {
        ...sections,
        ...(capturedDataUrl ? { imageDataUrl: capturedDataUrl, cameraPreset: capturedPreset ?? 'current' } : {}),
      },
      error: ok ? undefined : errors.join('; '),
    };
  }

  if (toolName === 'studio_execute') {
    const rawList = Array.isArray(args.actions)
      ? args.actions
      : Array.isArray(args.batch)
        ? args.batch
        : [];
    if (rawList.length === 0) {
      return {
        ok: false,
        toolName: 'studio_execute',
        mutated: false,
        summary: 'No actions provided to studio_execute',
        data: {},
        error: 'Expected non-empty array in args.actions',
      };
    }

    let workingSnap = snapshot;
    let didMutate = false;
    const stepResults: Array<{
      step: number;
      action: string;
      ok: boolean;
      mutated: boolean;
      summary: string;
      data: Record<string, unknown>;
      error?: string;
    }> = [];
    let capturedDataUrl: string | null = null;
    let capturedPreset: string | undefined;

    for (let i = 0; i < Math.min(rawList.length, 30); i++) {
      const rawItem = rawList[i];
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        stepResults.push({
          step: i + 1,
          action: 'unknown',
          ok: false,
          mutated: false,
          summary: `Step ${i + 1}: Invalid action entry`,
          data: {},
          error: 'Each item in actions must be an object with { action, ... }',
        });
        continue;
      }

      const itemObj = rawItem as Record<string, unknown>;
      const actionName =
        typeof itemObj.action === 'string' && itemObj.action.trim()
          ? itemObj.action.trim()
          : typeof itemObj.tool === 'string' && itemObj.tool.trim()
            ? itemObj.tool.trim()
            : '';

      if (!actionName || actionName === 'studio_execute' || actionName === 'studio_inspect') {
        stepResults.push({
          step: i + 1,
          action: actionName || 'missing',
          ok: false,
          mutated: false,
          summary: `Step ${i + 1}: Invalid or missing action name`,
          data: {},
          error: 'Each step requires a valid hardware/simulation action name',
        });
        continue;
      }

      const rawActionArgs =
        itemObj.args && typeof itemObj.args === 'object' && !Array.isArray(itemObj.args)
          ? { ...(itemObj.args as Record<string, unknown>) }
          : (() => {
              const copy: Record<string, unknown> = { ...itemObj };
              // Preserve inner `action` if it is a control_simulation sub-action string AND `subAction`/`mode` was used;
              // for control_simulation inside studio_execute callers pass `{ action: "control_simulation", mode: "start" }`
              // or `{ action: "control_simulation", args: { action: "start" } }` or `{ action: "control_simulation", state: "start" }`.
              delete copy.action;
              delete copy.tool;
              if (actionName === 'control_simulation' && typeof copy.action !== 'string') {
                if (typeof copy.command === 'string') copy.action = copy.command;
                else if (typeof copy.simAction === 'string') copy.action = copy.simAction;
                else if (typeof copy.mode === 'string') copy.action = copy.mode;
                else if (typeof copy.state === 'string') copy.action = copy.state;
              }
              return copy;
            })();

      if (actionName === 'capture_3d_viewport' && didMutate && hooks.syncWorkspaceSnapshot) {
        await hooks.syncWorkspaceSnapshot(workingSnap);
        await new Promise((r) => setTimeout(r, 45));
      }

      const res = await executeSingleStudioCommand(workingSnap, actionName, rawActionArgs, hooks);
      if (res.mutated && res.nextSnapshot) {
        workingSnap = res.nextSnapshot;
        didMutate = true;
      } else if (res.mutated) {
        didMutate = true;
      }

      if (actionName === 'control_simulation' && res.ok) {
        const simCmd =
          rawActionArgs.command ??
          rawActionArgs.simAction ??
          rawActionArgs.mode ??
          rawActionArgs.state ??
          rawActionArgs.action;
        const hasMoreSteps = i < Math.min(rawList.length, 30) - 1;
        const hasLiveHooks = Boolean(
          hooks.controlSimulation || hooks.readLiveSimState || hooks.captureViewport,
        );
        if (hasMoreSteps && hasLiveHooks) {
          if (simCmd === 'start' || simCmd === 'reset') {
            await new Promise((r) => setTimeout(r, 180));
          } else {
            await new Promise((r) => setTimeout(r, 30));
          }
          const liveSim = hooks.readLiveSimState?.();
          if (liveSim) {
            workingSnap = {
              ...workingSnap,
              simState:
                simCmd === 'start'
                  ? { ...liveSim, running: true }
                  : simCmd === 'stop' || simCmd === 'reset'
                    ? { ...liveSim, running: false }
                    : liveSim,
            };
          }
        }
      }

      let sanitizedStepData = res.data;
      if (
        actionName === 'capture_3d_viewport' &&
        typeof res.data.imageDataUrl === 'string' &&
        res.data.imageDataUrl.startsWith('data:image/png;base64,')
      ) {
        capturedDataUrl = res.data.imageDataUrl;
        capturedPreset =
          typeof res.data.cameraPreset === 'string' ? res.data.cameraPreset : undefined;
        const { imageDataUrl: _omit, ...rest } = res.data;
        sanitizedStepData = { ...rest, captured: true };
      }

      stepResults.push({
        step: i + 1,
        action: actionName,
        ok: res.ok,
        mutated: res.mutated,
        summary: res.summary,
        data: sanitizedStepData,
        ...(res.error ? { error: res.error } : {}),
      });
    }

    const okCount = stepResults.filter((s) => s.ok).length;
    const allOk = okCount === stepResults.length;
    const failedErrors = stepResults
      .filter((s) => !s.ok && s.error)
      .map((s) => `${s.action}: ${s.error}`);

    return {
      ok: allOk,
      toolName: 'studio_execute',
      mutated: didMutate,
      summary: `Executed ${stepResults.length} action(s) (${okCount}/${stepResults.length} succeeded)`,
      data: {
        totalSteps: stepResults.length,
        succeededSteps: okCount,
        steps: stepResults,
        workspaceSummary: {
          projectName: workingSnap.projectName,
          componentCount: workingSnap.components.length,
          extraWireCount: workingSnap.extraWires.length,
          showEnclosureInSim: workingSnap.showEnclosureInSim,
        },
        ...(capturedDataUrl
          ? { imageDataUrl: capturedDataUrl, cameraPreset: capturedPreset ?? 'current' }
          : {}),
      },
      ...(didMutate ? { nextSnapshot: workingSnap } : {}),
      ...(failedErrors.length > 0 ? { error: failedErrors.join('; ') } : {}),
    };
  }

  return executeSingleStudioCommand(snapshot, toolName, args, hooks);
}

function pruneStaleWireRoutes(
  wireRoutes: Record<string, WireRouteSpec> | undefined,
  components: PlacedComponent[],
  extraWires: WireConnection[],
  boardPresent: boolean,
): Record<string, WireRouteSpec> {
  if (!wireRoutes) return {};
  const validIds = new Set<string>();
  if (boardPresent) {
    for (const c of components) {
      for (const [pinKey, target] of Object.entries(c.pinMap)) {
        if (target) validIds.add(makePinMapWireId(c.id, pinKey));
      }
    }
  }
  for (const ew of extraWires) {
    validIds.add(makeExtraWireId(ew.id));
  }
  const pruned: Record<string, WireRouteSpec> = {};
  for (const [k, v] of Object.entries(wireRoutes)) {
    if (validIds.has(k)) pruned[k] = v;
  }
  return pruned;
}

function validateAndNormalizeWireEndpoint(
  raw: unknown,
  role: 'from' | 'to',
  index: number,
  components: PlacedComponent[],
  boardPresent: boolean,
): { ok: true; endpoint: WireEndpointRef } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      error: `connect[${index}].${role} must be an object: { kind: "esp32", pinLabel } or { kind: "comp", compId, pinKey }`,
    };
  }
  const obj = raw as Record<string, unknown>;
  const rawKind = typeof obj.kind === 'string' ? obj.kind.trim().toLowerCase() : '';

  if (rawKind === 'esp32') {
    if (!boardPresent) {
      return {
        ok: false,
        error: `connect[${index}].${role} targets kind="esp32" while boardPresent is false. Either call set_main_board({ present: true }) or wire to a placed standalone MCU component using { kind: "comp", compId, pinKey }.`,
      };
    }
    const pinLabel = typeof obj.pinLabel === 'string' ? obj.pinLabel.trim() : '';
    if (!pinLabel) {
      return {
        ok: false,
        error: `connect[${index}].${role} (kind="esp32") requires a non-empty string "pinLabel" (e.g. "D2", "3V3", "GND").`,
      };
    }
    const found = findPinByLabel(pinLabel);
    if (!found) {
      return {
        ok: false,
        error: `connect[${index}].${role} has unknown ESP32 pinLabel "${pinLabel}". Use labels like D2, D4, D21, D22, 3V3, VIN, GND.`,
      };
    }
    return { ok: true, endpoint: { kind: 'esp32', pinLabel: found.label } };
  }

  if (rawKind === 'comp' || rawKind === 'component') {
    const compId = typeof obj.compId === 'string' ? obj.compId.trim() : '';
    const pinKeyRaw = typeof obj.pinKey === 'string' ? obj.pinKey.trim() : '';
    if (!compId || !pinKeyRaw) {
      return {
        ok: false,
        error: `connect[${index}].${role} (kind="comp") requires non-empty "compId" and "pinKey".`,
      };
    }
    const comp = components.find((c) => c.id === compId);
    if (!comp) {
      return {
        ok: false,
        error: `connect[${index}].${role} references unknown compId "${compId}". Placed IDs: ${components.map((c) => c.id).join(', ') || '(none)'}.`,
      };
    }
    if (comp.type === 'breadboard') {
      const sock = findBreadboardSocket(pinKeyRaw);
      if (!sock) {
        return {
          ok: false,
          error: `connect[${index}].${role} has invalid breadboard socket "${pinKeyRaw}" on "${compId}". Use sockets like a1..j30 or rail holes pl1..pl25, nl1..nl25, pr1..pr25, nr1..nr25.`,
        };
      }
      return { ok: true, endpoint: { kind: 'comp', compId: comp.id, pinKey: sock.key } };
    }
    const pinDefs = getComponentPinDefs(comp);
    const lowerRaw = pinKeyRaw.toLowerCase();
    const resolvePinDef = () => {
      const exact = pinDefs.find((p) => p.key === pinKeyRaw);
      if (exact) return exact;
      const ci = pinDefs.find((p) => p.key.toLowerCase() === lowerRaw);
      if (ci) return ci;
      // Safe MCU GPIO aliases: gpio4 <-> io4 / gp4 / d4
      const gpioMatch = lowerRaw.match(/^(?:gpio|io|gp|d)(\d+)$/);
      if (gpioMatch) {
        const num = gpioMatch[1];
        const candidates = [`io${num}`, `gpio${num}`, `gp${num}`, `d${num}`];
        const found = pinDefs.find((p) => candidates.includes(p.key.toLowerCase()));
        if (found) return found;
      }
      // Safe power/ground aliases
      if (lowerRaw === 'gnd1' || lowerRaw === 'gnd_left') {
        return pinDefs.find((p) => ['gnd_l', 'gnd', 'gnd1', 'gnd_r1'].includes(p.key.toLowerCase()));
      }
      if (lowerRaw === 'gnd2' || lowerRaw === 'gnd_right') {
        return pinDefs.find((p) => ['gnd_r1', 'gnd_r3', 'gnd', 'gnd2', 'gnd_l'].includes(p.key.toLowerCase()));
      }
      if (lowerRaw === 'gnd') {
        return pinDefs.find((p) => p.key.toLowerCase().startsWith('gnd'));
      }
      if (lowerRaw === 'vin' || lowerRaw === '5v' || lowerRaw === 'vbus') {
        return pinDefs.find((p) => ['5v', 'vin', 'vbus', 'vcc'].includes(p.key.toLowerCase()));
      }
      if (lowerRaw === '3v3' || lowerRaw === '3.3v') {
        return pinDefs.find((p) => ['3v3', '3v3_2', '3v', 'vcc'].includes(p.key.toLowerCase()));
      }
      return undefined;
    };
    const ci = resolvePinDef();
    if (!ci) {
      return {
        ok: false,
        error: `connect[${index}].${role} has invalid pinKey "${pinKeyRaw}" for component "${comp.id}" (${comp.type}). Valid pinKeys: ${pinDefs.map((p) => p.key).join(', ')}.`,
      };
    }
    return { ok: true, endpoint: { kind: 'comp', compId: comp.id, pinKey: ci.key } };
  }

  return {
    ok: false,
    error: `connect[${index}].${role}.kind must be "esp32" or "comp" (got ${JSON.stringify(obj.kind)}). Expected { from: { kind: "esp32", pinLabel } | { kind: "comp", compId, pinKey }, to: ... }.`,
  };
}

function summarizeWireFitReport(
  report: ReturnType<typeof evaluateWireEnclosureFit>,
  verbose: boolean,
  wireRoutes: Record<string, WireRouteSpec>,
  wireClips: WireClipAnchor[],
): Record<string, unknown> {
  if (verbose) {
    return {
      ...report,
      wireRoutes,
      wireClips,
    };
  }
  const problemWireIds = new Set<string>();
  for (const c of report.collidingSegments) problemWireIds.add(c.wireId);
  for (const o of report.occludedItems) problemWireIds.add(o.wireId);
  for (const b of report.bendRadiusWarnings) problemWireIds.add(b.wireId);

  return {
    wireCount: report.wireCount,
    peakWireYmm: report.peakWireYmm,
    enclosureRoofClearanceMm: report.enclosureRoofClearanceMm,
    requiredInnerHeightForWiresMm: report.requiredInnerHeightForWiresMm,
    recommendedInnerHeightMm: report.recommendedInnerHeightMm,
    fitsInsideEnclosure: report.fitsInsideEnclosure,
    remainingCollisionCount: report.collidingSegments.length,
    occlusionCount: report.occludedItems.length,
    bendWarningCount: report.bendRadiusWarnings.length,
    routeModeCounts: report.routeModeCounts,
    collidingSegments: report.collidingSegments.slice(0, 12),
    occludedItems: report.occludedItems.slice(0, 12),
    bendRadiusWarnings: report.bendRadiusWarnings.slice(0, 12),
    problemWires: report.perWireStats.filter((w) => problemWireIds.has(w.wireId)),
    customRouteCount: Object.keys(wireRoutes).length,
    clipCount: wireClips.length,
  };
}

async function executeSingleStudioCommand(
  snapshot: StudioWorkspaceSnapshot,
  toolName: string,
  args: Record<string, unknown> = {},
  hooks: StudioCommandHooks = {},
): Promise<StudioCommandResult> {
  switch (toolName) {
    case 'set_main_board': {
      const nextPresent =
        typeof args.present === 'boolean' ? args.present : snapshot.boardPresent;
      const posePatch =
        args.pose && typeof args.pose === 'object' ? (args.pose as Partial<BoardPose>) : {};
      const nextBoardPose: BoardPose = {
        xMm: typeof posePatch.xMm === 'number' ? posePatch.xMm : snapshot.boardPose.xMm,
        zMm: typeof posePatch.zMm === 'number' ? posePatch.zMm : snapshot.boardPose.zMm,
        rotationDeg:
          typeof posePatch.rotationDeg === 'number'
            ? posePatch.rotationDeg
            : snapshot.boardPose.rotationDeg,
      };
      const nextWireRoutes = pruneStaleWireRoutes(
        snapshot.wireRoutes,
        snapshot.components,
        snapshot.extraWires,
        nextPresent,
      );
      const nextEnclosure = clampEnclosureConfigToHardware(
        snapshot.enclosureConfig,
        nextBoardPose,
        nextPresent,
        snapshot.components,
      );
      return {
        ok: true,
        toolName,
        mutated: true,
        summary: nextPresent
          ? `Main ESP32 DevKit V1 enabled at (${nextBoardPose.xMm}, ${nextBoardPose.zMm}) mm`
          : 'Main ESP32 DevKit V1 hidden (standalone MCU mode)',
        data: {
          boardPresent: nextPresent,
          boardPose: nextBoardPose,
        },
        nextSnapshot: {
          ...snapshot,
          boardPresent: nextPresent,
          boardPose: nextBoardPose,
          wireRoutes: nextWireRoutes,
          enclosureConfig: nextEnclosure,
        },
      };
    }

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
          wireRoutes: snapshot.wireRoutes ?? {},
          wireClips: snapshot.wireClips ?? [],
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
      const includeAllPins = args.verbose === true;
      const entries = Object.values(COMPONENT_CATALOG)
        .filter((item) => !filterCat || item.category === filterCat)
        .map((item) => {
          const spatial = {
            role: item.role,
            frontAxis: item.frontAxis,
            pinSide: item.pinSide,
            mountingZone: item.mountingZone,
            ...(item.interactionZone ? { interactionZone: item.interactionZone } : {}),
            keepOutMm: item.keepOutMm,
          };
          if (!includeAllPins && item.pins.length > 48) {
            return {
              type: item.type,
              nameEn: item.nameEn,
              nameTh: item.nameTh,
              category: item.category,
              footprintMm: item.footprintMm,
              ...spatial,
              pinCount: item.pins.length,
              pinSummary:
                item.type === 'breadboard'
                  ? 'rows a1-j30 (300 tie-points in 5-hole strips a-e & f-j) + power rails pl1-pl25, nl1-nl25, pr1-pr25, nr1-nr25 (100 tie-points)'
                  : `${item.pins.length} pins (pass verbose: true to expand all)`,
              ...(item.type === 'breadboard'
                ? {
                    pinRanges: [
                      'pl1..pl25 (+L rail)',
                      'nl1..nl25 (-L rail)',
                      'pr1..pr25 (+R rail)',
                      'nr1..nr25 (-R rail)',
                      'a1..e30 (left 5-hole strips)',
                      'f1..j30 (right 5-hole strips)',
                    ],
                  }
                : {}),
              samplePins: item.pins.slice(0, 8).map((p) => ({
                key: p.key,
                label: p.label,
                kind: p.kind,
              })),
            };
          }
          return {
            type: item.type,
            nameEn: item.nameEn,
            nameTh: item.nameTh,
            category: item.category,
            footprintMm: item.footprintMm,
            ...spatial,
            pins: item.pins.map((p) => ({
              key: p.key,
              label: p.label,
              kind: p.kind,
              defaultGpio: p.defaultGpio,
            })),
          };
        });
      const mainBoard = {
        type: 'esp32_devkit_v1',
        nameEn: 'ESP32 DevKit V1 (30-pin)',
        nameTh: 'บอร์ดหลัก ESP32 DevKit V1 (30 ขา)',
        category: 'mcu',
        footprintMm: {
          width: ESP32_BOARD_DIMS.widthMm,
          length: ESP32_BOARD_DIMS.lengthMm,
          height: ESP32_BOARD_DIMS.totalHeightMm,
        },
        ...ESP32_SPATIAL_META,
      };
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: `Returned ${entries.length} catalog hardware definitions with spatial metadata`,
        data: { count: entries.length, mainBoard, items: entries },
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
      let nextBoardPresent = snapshot.boardPresent;
      let nextBoardPose = { ...snapshot.boardPose };
      const upsertedIds: string[] = [];
      const pendingFaceTargets: Array<{ compId: string; faceTarget: unknown }> = [];

      const resolve3DPose = (
        obj: Record<string, unknown>,
        spec: (typeof COMPONENT_CATALOG)[ComponentType] | undefined,
        cur?: PlacedComponent,
      ): {
        rotXDeg: number;
        rotZDeg: number;
        standVertical: boolean;
        yMm: number;
      } => {
        const hasRotX = typeof obj.rotXDeg === 'number' && Number.isFinite(obj.rotXDeg);
        const hasRotZ = typeof obj.rotZDeg === 'number' && Number.isFinite(obj.rotZDeg);
        const hasStand = typeof obj.standVertical === 'boolean';
        const hasY = typeof obj.yMm === 'number' && Number.isFinite(obj.yMm);
        const hasFaceTarget = obj.faceTarget !== undefined && obj.faceTarget !== null;

        // Components whose physical front faces local +Y (e.g. HC-SR04, PIR, Radar, OLED, LCD, Camera, Fan)
        // pitch 90° around X to stand upright facing world +Z; floor-mounted components already face +Z/+X.
        const frontAxis = spec?.frontAxis;
        const uprightPitchDeg = frontAxis === '+Y' ? 90 : 0;
        const autoStandForFaceTarget =
          hasFaceTarget &&
          !hasRotX &&
          !hasStand &&
          (spec?.role === 'sensing_directional' || spec?.type === 'esp32_cam');

        let rotXDeg: number;
        if (hasRotX) {
          rotXDeg = obj.rotXDeg as number;
        } else if (hasStand) {
          rotXDeg = obj.standVertical ? uprightPitchDeg : 0;
        } else if (autoStandForFaceTarget) {
          rotXDeg = uprightPitchDeg;
        } else if (cur) {
          rotXDeg = cur.rotXDeg ?? (cur.standVertical ? uprightPitchDeg : 0);
        } else {
          rotXDeg = 0;
        }

        const normPitch = ((rotXDeg % 360) + 360) % 360;
        const inferredVertical =
          Math.abs(normPitch - 90) <= 15 || Math.abs(normPitch - 270) <= 15;
        const standVertical = hasStand
          ? (obj.standVertical as boolean)
          : autoStandForFaceTarget
            ? true
            : hasRotX
              ? inferredVertical
              : (cur?.standVertical ?? false);

        const rotZDeg = hasRotZ ? (obj.rotZDeg as number) : (cur?.rotZDeg ?? 0);
        const yMm = hasY ? Math.max(0, obj.yMm as number) : (cur?.yMm ?? 0);

        return { rotXDeg, rotZDeg, standVertical, yMm };
      };

      for (let i = 0; i < Math.min(rawItems.length, 40); i++) {
        const raw = rawItems[i];
        if (!raw || typeof raw !== 'object') continue;
        const obj = raw as Record<string, unknown>;
        if (String(obj.type ?? '') === 'esp32_devkit_v1' || obj.id === 'main' || obj.id === 'esp32') {
          nextBoardPresent = true;
          const boardRotX =
            typeof obj.rotXDeg === 'number' && Number.isFinite(obj.rotXDeg)
              ? obj.rotXDeg
              : obj.standVertical === true
                ? 90
                : obj.standVertical === false
                  ? 0
                  : nextBoardPose.rotXDeg;
          const boardRotZ =
            typeof obj.rotZDeg === 'number' && Number.isFinite(obj.rotZDeg)
              ? obj.rotZDeg
              : nextBoardPose.rotZDeg;
          const boardYMm =
            typeof obj.yMm === 'number' && Number.isFinite(obj.yMm)
              ? Math.max(0, obj.yMm)
              : nextBoardPose.yMm;
          nextBoardPose = {
            xMm: typeof obj.xMm === 'number' ? obj.xMm : nextBoardPose.xMm,
            zMm: typeof obj.zMm === 'number' ? obj.zMm : nextBoardPose.zMm,
            rotationDeg: typeof obj.rotationDeg === 'number' ? obj.rotationDeg : nextBoardPose.rotationDeg,
            ...(boardYMm !== undefined ? { yMm: boardYMm } : {}),
            ...(boardRotX !== undefined ? { rotXDeg: boardRotX } : {}),
            ...(boardRotZ !== undefined ? { rotZDeg: boardRotZ } : {}),
          };
          upsertedIds.push('main');
          continue;
        }
        const existingIdx =
          typeof obj.id === 'string' ? nextComps.findIndex((c) => c.id === obj.id) : -1;

        if (existingIdx >= 0) {
          const cur = nextComps[existingIdx];
          const curSpec = COMPONENT_CATALOG[cur.type];
          const targetX = typeof obj.xMm === 'number' ? obj.xMm : cur.xMm;
          const targetZ = typeof obj.zMm === 'number' ? obj.zMm : cur.zMm;
          const nextRot = typeof obj.rotationDeg === 'number' ? obj.rotationDeg : cur.rotationDeg;
          const pose3d = resolve3DPose(obj, curSpec, cur);
          const candidate: PlacedComponent = {
            ...cur,
            rotationDeg: nextRot,
            rotXDeg: pose3d.rotXDeg,
            rotZDeg: pose3d.rotZDeg,
            standVertical: pose3d.standVertical,
            yMm: pose3d.yMm,
          };
          const fp = getComponentFootprint(candidate);
          const resolved = resolveNonOverlappingPose({
            movingId: cur.id,
            targetX,
            targetZ,
            prevX: cur.xMm,
            prevZ: cur.zMm,
            halfW: fp.halfW,
            halfL: fp.halfL,
            boardPose: nextBoardPose,
            boardPresent: nextBoardPresent,
            components: nextComps,
            enclosureConfig: snapshot.showEnclosureInSim ? snapshot.enclosureConfig : null,
          });
          nextComps[existingIdx] = {
            ...candidate,
            label: typeof obj.label === 'string' ? obj.label.slice(0, 64) : cur.label,
            xMm: resolved.xMm,
            zMm: resolved.zMm,
            color: typeof obj.color === 'string' ? obj.color : cur.color,
          };
          if (obj.faceTarget !== undefined && obj.faceTarget !== null) {
            pendingFaceTargets.push({ compId: cur.id, faceTarget: obj.faceTarget });
          }
          upsertedIds.push(cur.id);
        } else {
          const type = String(obj.type ?? '') as ComponentType;
          const spec = COMPONENT_CATALOG[type];
          if (!spec) continue;
          const spawn = findNonOverlappingSpawn(
            type,
            nextBoardPose,
            nextBoardPresent,
            nextComps,
            snapshot.showEnclosureInSim ? snapshot.enclosureConfig : null,
          );
          const id =
            typeof obj.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(obj.id)
              ? obj.id
              : `${type}-mcp-${Date.now()}-${i}`;
          const autoWire =
            nextBoardPresent && obj.autoWire !== false && spec.category !== 'mcu' && type !== 'breadboard';
          const pinMap = autoWire
            ? autoAssignComponentPinMap(type, nextComps, nextExtraWires)
            : {};
          const pose3d = resolve3DPose(obj, spec);
          const newComp: PlacedComponent = {
            id,
            type,
            label:
              typeof obj.label === 'string' && obj.label.trim().length > 0
                ? obj.label.trim().slice(0, 64)
                : `${spec.nameEn.split(' ')[0]} ${nextComps.filter((c) => c.type === type).length + 1}`,
            xMm: typeof obj.xMm === 'number' ? obj.xMm : spawn.xMm,
            zMm: typeof obj.zMm === 'number' ? obj.zMm : spawn.zMm,
            yMm: pose3d.yMm,
            rotationDeg: typeof obj.rotationDeg === 'number' ? obj.rotationDeg : 0,
            rotXDeg: pose3d.rotXDeg,
            rotZDeg: pose3d.rotZDeg,
            standVertical: pose3d.standVertical,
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
              boardPose: nextBoardPose,
              boardPresent: nextBoardPresent,
              components: nextComps,
              enclosureConfig: snapshot.showEnclosureInSim ? snapshot.enclosureConfig : null,
            });
            newComp.xMm = resolved.xMm;
            newComp.zMm = resolved.zMm;
          }

          nextComps = [...nextComps, newComp];
          if (obj.faceTarget !== undefined && obj.faceTarget !== null) {
            pendingFaceTargets.push({ compId: newComp.id, faceTarget: obj.faceTarget });
          }
          upsertedIds.push(newComp.id);
        }
      }

      // Pass 2: Resolve semantic `faceTarget` orientation after all items in this upsert batch exist
      for (const req of pendingFaceTargets) {
        const idx = nextComps.findIndex((c) => c.id === req.compId);
        if (idx < 0) continue;
        const comp = nextComps[idx];
        let targetPos: { xMm: number; zMm: number } | null = null;
        if (typeof req.faceTarget === 'string' && req.faceTarget.trim()) {
          const targetId = req.faceTarget.trim();
          if (targetId === 'main' || targetId === 'esp32' || targetId === 'esp32_devkit_v1') {
            targetPos = { xMm: nextBoardPose.xMm, zMm: nextBoardPose.zMm };
          } else {
            const found = nextComps.find((c) => c.id === targetId);
            if (found) targetPos = { xMm: found.xMm, zMm: found.zMm };
          }
        } else if (req.faceTarget && typeof req.faceTarget === 'object') {
          const tObj = req.faceTarget as Record<string, unknown>;
          const tx = typeof tObj.xMm === 'number' && Number.isFinite(tObj.xMm) ? tObj.xMm : null;
          const tz = typeof tObj.zMm === 'number' && Number.isFinite(tObj.zMm) ? tObj.zMm : null;
          if (tx !== null && tz !== null) {
            targetPos = { xMm: tx, zMm: tz };
          }
        }
        if (!targetPos) continue;
        const nextYaw = computeYawToFaceTarget(comp, targetPos);
        const oriented: PlacedComponent = { ...comp, rotationDeg: nextYaw };
        const fp = getComponentFootprint(oriented);
        const resolved = resolveNonOverlappingPose({
          movingId: oriented.id,
          targetX: oriented.xMm,
          targetZ: oriented.zMm,
          prevX: oriented.xMm,
          prevZ: oriented.zMm,
          halfW: fp.halfW,
          halfL: fp.halfL,
          boardPose: nextBoardPose,
          boardPresent: nextBoardPresent,
          components: nextComps,
          enclosureConfig: snapshot.showEnclosureInSim ? snapshot.enclosureConfig : null,
        });
        nextComps[idx] = { ...oriented, xMm: resolved.xMm, zMm: resolved.zMm };
      }

      const nextWireRoutes =
        args.replaceAll === true
          ? {}
          : pruneStaleWireRoutes(snapshot.wireRoutes, nextComps, nextExtraWires, nextBoardPresent);
      const nextWireClips = args.replaceAll === true ? [] : [...(snapshot.wireClips ?? [])];
      const nextBoardCodes =
        args.replaceAll === true
          ? Object.fromEntries(
              Object.entries(snapshot.boardCodes).filter(([id]) =>
                nextComps.some((c) => c.id === id),
              ),
            )
          : snapshot.boardCodes;

      const nextEnclosure = clampEnclosureConfigToHardware(
        snapshot.enclosureConfig,
        nextBoardPose,
        nextBoardPresent,
        nextComps,
      );

      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Upserted ${upsertedIds.length} component(s): ${upsertedIds.join(', ')}`,
        data: { upsertedIds, totalComponents: nextComps.length, boardPresent: nextBoardPresent },
        nextSnapshot: {
          ...snapshot,
          boardPresent: nextBoardPresent,
          boardPose: nextBoardPose,
          components: nextComps,
          extraWires: nextExtraWires,
          wireRoutes: nextWireRoutes,
          wireClips: nextWireClips,
          boardCodes: nextBoardCodes,
          enclosureConfig: nextEnclosure,
        },
      };
    }

    case 'remove_components': {
      const ids = Array.isArray(args.ids) ? args.ids.map(String) : [];
      const idSet = new Set(ids);
      const nextComps = snapshot.components.filter((c) => !idSet.has(c.id));
      const removedWireIds = new Set<string>();
      for (const ew of snapshot.extraWires) {
        if (
          (ew.from.kind === 'comp' && idSet.has(ew.from.compId)) ||
          (ew.to.kind === 'comp' && idSet.has(ew.to.compId))
        ) {
          removedWireIds.add(makeExtraWireId(ew.id));
        }
      }
      const nextWires = snapshot.extraWires.filter(
        (w) =>
          !(w.from.kind === 'comp' && idSet.has(w.from.compId)) &&
          !(w.to.kind === 'comp' && idSet.has(w.to.compId)),
      );
      const nextWireRoutes: Record<string, WireRouteSpec> = {};
      for (const [k, v] of Object.entries(snapshot.wireRoutes ?? {})) {
        if (removedWireIds.has(k)) continue;
        const ownedByRemoved = ids.some((id) => k.startsWith(`pinMap:${id}:`));
        if (!ownedByRemoved) nextWireRoutes[k] = v;
      }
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
          wireRoutes: nextWireRoutes,
          boardCodes: nextBoardCodes,
        },
      };
    }

    case 'set_wiring': {
      let nextComps = [...snapshot.components];
      let nextWires = [...snapshot.extraWires];
      const nextWireRoutes: Record<string, WireRouteSpec> = { ...(snapshot.wireRoutes ?? {}) };
      let nextClips: WireClipAnchor[] = [...(snapshot.wireClips ?? [])];
      let connectedCount = 0;
      let disconnectedCount = 0;

      if (Array.isArray(args.disconnectExtraWireIds)) {
        for (const wid of args.disconnectExtraWireIds) {
          const sId = String(wid);
          nextWires = disconnectExtraWire(nextWires, sId);
          delete nextWireRoutes[makeExtraWireId(sId)];
          delete nextWireRoutes[sId];
          disconnectedCount++;
        }
      }

      if (Array.isArray(args.disconnectComponentPins)) {
        for (const item of args.disconnectComponentPins) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as { compId?: unknown; pinKey?: unknown };
          if (typeof obj.compId === 'string' && typeof obj.pinKey === 'string') {
            nextComps = disconnectComponentWire(nextComps, obj.compId, obj.pinKey);
            delete nextWireRoutes[makePinMapWireId(obj.compId, obj.pinKey)];
            disconnectedCount++;
          }
        }
      }

      if (Array.isArray(args.connect)) {
        const validationErrors: string[] = [];
        const validatedPairs: Array<{
          from: WireEndpointRef;
          to: WireEndpointRef;
          color?: string;
          route?: WireRouteSpec;
        }> = [];

        for (let idx = 0; idx < args.connect.length; idx++) {
          const item = args.connect[idx];
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            validationErrors.push(
              `connect[${idx}] must be an object { from, to, color?, route? }`,
            );
            continue;
          }
          const pair = item as {
            from?: unknown;
            to?: unknown;
            color?: unknown;
            route?: unknown;
          };
          const vFrom = validateAndNormalizeWireEndpoint(
            pair.from,
            'from',
            idx,
            nextComps,
            snapshot.boardPresent,
          );
          const vTo = validateAndNormalizeWireEndpoint(
            pair.to,
            'to',
            idx,
            nextComps,
            snapshot.boardPresent,
          );
          if (!vFrom.ok) validationErrors.push(vFrom.error);
          if (!vTo.ok) validationErrors.push(vTo.error);
          if (vFrom.ok && vTo.ok) {
            validatedPairs.push({
              from: vFrom.endpoint,
              to: vTo.endpoint,
              color: typeof pair.color === 'string' ? pair.color : undefined,
              route:
                pair.route && typeof pair.route === 'object'
                  ? (pair.route as WireRouteSpec)
                  : undefined,
            });
          }
        }

        if (validationErrors.length > 0) {
          return {
            ok: false,
            toolName,
            mutated: false,
            summary: `Rejected ${validationErrors.length} invalid wire endpoint(s) in set_wiring`,
            data: { validationErrors },
            error: validationErrors.slice(0, 5).join(' | '),
          };
        }

        for (const pair of validatedPairs) {
          const res = connectAnyWire(nextComps, nextWires, pair.from, pair.to, pair.color);
          nextComps = res.components;
          nextWires = res.extraWires;
          connectedCount++;
          if (pair.route) {
            if (res.createdExtraWireId) {
              nextWireRoutes[makeExtraWireId(res.createdExtraWireId)] = pair.route;
            } else if (pair.from.kind === 'comp' && pair.to.kind === 'esp32') {
              nextWireRoutes[makePinMapWireId(pair.from.compId, pair.from.pinKey)] = pair.route;
            } else if (pair.to.kind === 'comp' && pair.from.kind === 'esp32') {
              nextWireRoutes[makePinMapWireId(pair.to.compId, pair.to.pinKey)] = pair.route;
            }
          }
        }
      }

      if (args.wireRoutes && typeof args.wireRoutes === 'object' && !Array.isArray(args.wireRoutes)) {
        for (const [rawId, spec] of Object.entries(args.wireRoutes as Record<string, unknown>)) {
          const normId = normalizeTargetWireId(rawId, nextComps, nextWires);
          if (spec === null) {
            delete nextWireRoutes[normId];
            delete nextWireRoutes[rawId];
          } else if (spec && typeof spec === 'object') {
            nextWireRoutes[normId] = spec as WireRouteSpec;
          }
        }
      }

      if (Array.isArray(args.removeClipIds)) {
        const rmSet = new Set(args.removeClipIds.map(String));
        nextClips = nextClips.filter((c) => !rmSet.has(c.id));
      }

      if (Array.isArray(args.wireClips)) {
        for (let i = 0; i < args.wireClips.length; i++) {
          const rawClip = args.wireClips[i];
          if (!rawClip || typeof rawClip !== 'object') continue;
          const c = rawClip as Partial<WireClipAnchor>;
          if (typeof c.xMm !== 'number' || typeof c.zMm !== 'number') continue;
          const clipId =
            typeof c.id === 'string' && c.id.trim()
              ? c.id.trim()
              : `clip-mcp-${Date.now()}-${i}`;
          const clipObj: WireClipAnchor = {
            id: clipId,
            xMm: c.xMm,
            yMm: typeof c.yMm === 'number' ? c.yMm : 0,
            zMm: c.zMm,
            rotationDeg: typeof c.rotationDeg === 'number' ? c.rotationDeg : 0,
            widthMm: typeof c.widthMm === 'number' ? c.widthMm : 9,
          };
          const idx = nextClips.findIndex((item) => item.id === clipId);
          if (idx >= 0) nextClips[idx] = clipObj;
          else nextClips.push(clipObj);
        }
      }

      const prunedRoutes = pruneStaleWireRoutes(
        nextWireRoutes,
        nextComps,
        nextWires,
        snapshot.boardPresent,
      );

      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Updated wiring (+${connectedCount} connected, -${disconnectedCount} disconnected, ${Object.keys(prunedRoutes).length} custom routes, ${nextClips.length} clips)`,
        data: {
          connectedCount,
          disconnectedCount,
          extraWireCount: nextWires.length,
          customRouteCount: Object.keys(prunedRoutes).length,
          clipCount: nextClips.length,
        },
        nextSnapshot: {
          ...snapshot,
          components: nextComps,
          extraWires: nextWires,
          wireRoutes: prunedRoutes,
          wireClips: nextClips,
        },
      };
    }

    case 'organize_wires': {
      const strategyRaw = String(args.strategy ?? 'perimeter_bus');
      const allowedStrategies: WireOrganizeStrategy[] = [
        'perimeter_bus',
        'low_profile',
        'under_pcb',
        'clear_displays',
        'reset_auto',
      ];
      if (!allowedStrategies.includes(strategyRaw as WireOrganizeStrategy)) {
        return {
          ok: false,
          toolName,
          mutated: false,
          summary: `Invalid wire organize strategy: "${strategyRaw}"`,
          data: {},
          error: `strategy must be one of: ${allowedStrategies.join(', ')}`,
        };
      }
      const strategy = strategyRaw as WireOrganizeStrategy;
      const bundleBy: WireBundleGrouping =
        args.bundleBy === 'side' || args.bundleBy === 'none' ? args.bundleBy : 'power_signal';
      const cleanInputRoutes = pruneStaleWireRoutes(
        snapshot.wireRoutes,
        snapshot.components,
        snapshot.extraWires,
        snapshot.boardPresent,
      );
      const result = organizeCircuitWires({
        strategy,
        wireIds: Array.isArray(args.wireIds) ? args.wireIds.map(String) : undefined,
        preserveCustom: args.preserveCustom !== false,
        bundleBy,
        addClips: args.addClips === true,
        boardPose: snapshot.boardPose,
        boardPresent: snapshot.boardPresent,
        components: snapshot.components,
        extraWires: snapshot.extraWires,
        wireRoutes: cleanInputRoutes,
        wireClips: snapshot.wireClips,
        enclosureConfig: snapshot.enclosureConfig,
      });

      const finalWireRoutes = pruneStaleWireRoutes(
        result.wireRoutes,
        snapshot.components,
        snapshot.extraWires,
        snapshot.boardPresent,
      );
      const verbose = args.verbose === true;

      return {
        ok: true,
        toolName,
        mutated: true,
        summary:
          `Organized ${result.organizedCount} wire(s) [${strategy}]` +
          (result.physicallySkipped.length > 0
            ? ` · ${result.physicallySkipped.length} fallback(s) for physical clearance`
            : '') +
          ` · peak ${result.report.peakWireYmm}mm`,
        data: {
          strategy,
          organizedCount: result.organizedCount,
          physicallySkipped: result.physicallySkipped,
          report: summarizeWireFitReport(result.report, verbose, finalWireRoutes, result.wireClips),
          ...(verbose
            ? { wireRoutes: finalWireRoutes, wireClips: result.wireClips }
            : { customRouteCount: Object.keys(finalWireRoutes).length, clipCount: result.wireClips.length }),
        },
        nextSnapshot: {
          ...snapshot,
          wireRoutes: finalWireRoutes,
          wireClips: result.wireClips,
        },
      };
    }

    case 'inspect_wire_clearance': {
      const cleanRoutes = pruneStaleWireRoutes(
        snapshot.wireRoutes,
        snapshot.components,
        snapshot.extraWires,
        snapshot.boardPresent,
      );
      const resolved = resolveCircuitWirePaths({
        boardPose: snapshot.boardPose,
        boardPresent: snapshot.boardPresent,
        components: snapshot.components,
        extraWires: snapshot.extraWires,
        wireRoutes: cleanRoutes,
        wireClips: snapshot.wireClips,
        enclosureConfig: snapshot.enclosureConfig,
      });
      const report = evaluateWireEnclosureFit(
        resolved.wires,
        snapshot.enclosureConfig,
        snapshot.boardPose,
        snapshot.boardPresent,
        snapshot.components,
      );
      const verbose = args.verbose === true;
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: report.fitsInsideEnclosure
          ? `Wires clear enclosure (+${report.enclosureRoofClearanceMm}mm roof margin, ${report.occludedItems.length} occlusions, ${report.bendRadiusWarnings.length} bend warnings)`
          : `${report.collidingSegments.length} wire-enclosure collision(s) detected — need innerHeight >= ${report.requiredInnerHeightForWiresMm}mm`,
        data: summarizeWireFitReport(report, verbose, cleanRoutes, snapshot.wireClips ?? []),
      };
    }

    case 'validate_circuit_and_layout': {
      const netlist = buildCircuitNetlist(
        snapshot.boardPresent,
        snapshot.components,
        snapshot.extraWires,
        snapshot.boardPose,
      );
      const wiringAudit = auditCircuitWiring(netlist);
      const primaryStandaloneMcu = getPrimaryStandaloneMcu(
        snapshot.boardPresent,
        snapshot.components,
      );
      const boardProfile = getBoardGpioProfile(primaryStandaloneMcu?.type ?? 'esp32_devkit_v1');
      const mna = solveCircuitMna({
        boardPresent: snapshot.boardPresent,
        boardPose: snapshot.boardPose,
        components: snapshot.components,
        extraWires: snapshot.extraWires,
        pins: snapshot.simState.pins,
        envInputs: snapshot.envInputs,
        wireSdaPin: boardProfile.defaultSda,
        wireSclPin: boardProfile.defaultScl,
      });
      const overlaps = checkLayoutOverlaps(
        snapshot.boardPresent,
        snapshot.boardPose,
        snapshot.components,
      );
      const cleanRoutes = pruneStaleWireRoutes(
        snapshot.wireRoutes,
        snapshot.components,
        snapshot.extraWires,
        snapshot.boardPresent,
      );
      const resolvedWires = resolveCircuitWirePaths({
        boardPose: snapshot.boardPose,
        boardPresent: snapshot.boardPresent,
        components: snapshot.components,
        extraWires: snapshot.extraWires,
        wireRoutes: cleanRoutes,
        wireClips: snapshot.wireClips,
        enclosureConfig: snapshot.enclosureConfig,
      });
      const wireFit = evaluateWireEnclosureFit(
        resolvedWires.wires,
        snapshot.enclosureConfig,
        snapshot.boardPose,
        snapshot.boardPresent,
        snapshot.components,
      );
      const spatialReport = validateSpatialRealism({
        boardPose: snapshot.boardPose,
        boardPresent: snapshot.boardPresent,
        components: snapshot.components,
        enclosureConfig: snapshot.enclosureConfig,
        showEnclosureInSim: snapshot.showEnclosureInSim,
      });
      const enclosureWireBlocking =
        snapshot.showEnclosureInSim && !wireFit.fitsInsideEnclosure;
      const ok =
        !mna.shortCircuit &&
        mna.overvoltageGpio.length === 0 &&
        overlaps.length === 0 &&
        wiringAudit.filter((w) => w.severity === 'error').length === 0 &&
        spatialReport.errorCount === 0 &&
        !enclosureWireBlocking;
      return {
        ok: true,
        toolName,
        mutated: false,
        summary: ok
          ? `Circuit & layout valid (${mna.totalCurrentMa.toFixed(1)} mA, 0 overlaps${spatialReport.warningCount > 0 ? `, ${spatialReport.warningCount} spatial warning(s)` : ''})`
          : `Found ${wiringAudit.length} wiring issue(s), ${overlaps.length} 3D overlap(s), ${wireFit.collidingSegments.length} enclosure wire collision(s), ${spatialReport.errorCount} spatial error(s)`,
        data: {
          valid: ok,
          shortCircuit: mna.shortCircuit,
          overvoltageGpio: mna.overvoltageGpio,
          totalCurrentMa: Number(mna.totalCurrentMa.toFixed(1)),
          faultMessage: mna.faultMessage,
          i2cDevices: mna.i2cDevices,
          wiringAudit: wiringAudit.map((w) => ({
            severity: w.severity,
            messageEn: w.messageEn,
            messageTh: w.messageTh,
          })),
          overlaps,
          spatialAudit: spatialReport.issues,
          spatialErrorCount: spatialReport.errorCount,
          spatialWarningCount: spatialReport.warningCount,
          spatialSummaryEn: spatialReport.summaryEn,
          spatialSummaryTh: spatialReport.summaryTh,
          pinMating: Object.values(netlist.pinMatingReports).map((r) => ({
            movingId: r.movingId,
            targetId: r.targetId,
            status: r.status,
            electricallyConnected: r.electricallyConnected,
            matchedPinCount: r.matchedPinCount,
            totalMalePins: r.totalMovingMalePins,
            insertionDepthMm: r.insertionDepthMm,
            minRequiredDepthMm: r.minRequiredDepthMm,
            blockingPartLabelTh: r.blockingPartLabelTh,
            blockingPartLabelEn: r.blockingPartLabelEn,
            summaryTh: r.summaryTh,
            summaryEn: r.summaryEn,
          })),
          wireFit: summarizeWireFitReport(
            wireFit,
            args.verbose === true,
            cleanRoutes,
            snapshot.wireClips ?? [],
          ),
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
      const action =
        args.command ?? args.simAction ?? args.mode ?? args.state ?? args.action;
      if (action !== 'start' && action !== 'stop' && action !== 'reset') {
        return {
          ok: false,
          toolName,
          mutated: false,
          summary: 'Invalid simulation command',
          data: {},
          error: 'command (or simAction/mode/state) must be "start" | "stop" | "reset"',
        };
      }
      const hookSim = await hooks.controlSimulation?.(action, snapshot);
      let nextSimState: SimulationState;
      if (hookSim) {
        nextSimState = {
          ...hookSim,
          running: action === 'start' ? true : action === 'stop' || action === 'reset' ? false : hookSim.running,
        };
      } else if (action === 'reset') {
        nextSimState = {
          ...createInitialSimulationState(),
          engineMode: snapshot.engineMode,
          running: false,
        };
      } else if (action === 'start') {
        nextSimState = {
          ...snapshot.simState,
          running: true,
        };
      } else {
        nextSimState = {
          ...snapshot.simState,
          running: false,
        };
      }
      return {
        ok: true,
        toolName,
        mutated: true,
        summary: `Simulation command executed: ${action} (running=${nextSimState.running})`,
        data: {
          command: action,
          action,
          running: nextSimState.running,
          elapsedMs: nextSimState.elapsedMs,
        },
        nextSnapshot: {
          ...snapshot,
          simState: nextSimState,
        },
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

      const prunedWireRoutes = pruneStaleWireRoutes(
        snapshot.wireRoutes,
        snapshot.components,
        snapshot.extraWires,
        snapshot.boardPresent,
      );
      if (args.autoFit === true) {
        const autoPatch = computeAutoFitEnclosurePatch(
          snapshot.boardPose,
          snapshot.components,
          nextCfg,
          snapshot.boardPresent,
          {
            extraWires: snapshot.extraWires,
            wireRoutes: prunedWireRoutes,
            wireClips: snapshot.wireClips,
          },
        );
        nextCfg = clampEnclosureConfigToHardware(
          { ...nextCfg, ...autoPatch },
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
