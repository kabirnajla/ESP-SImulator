/// <reference lib="webworker" />

import { buildCircuitNetlist } from './circuitNetlist';
import { createCppTraceRuntime, CppTraceRuntime, HalTraceEvent, stepCppTrace } from './cppTraceRuntime';
import { createMicroPythonRuntime, MicroPythonRuntime, stepMicroPython } from './micropythonRuntime';
import { createRiscvRuntime, RiscvRuntime, stepRiscvSimulation } from './riscvC3Emulator';
import {
  createDeltaEncoderCursor,
  encodeSimDeltaPacket,
  SimDeltaPacket,
} from './simLiveStore';
import {
  createInitialSimulationState,
  createSimulatorRuntime,
  SimulatorRuntime,
  stepSimulation,
} from './simulatorEngine';
import {
  BoardPose,
  EnvironmentInputs,
  PlacedComponent,
  SimEngineMode,
  SimulationState,
  WireConnection,
} from './types';

export type WorkerInMessage =
  | { type: 'PING' }
  | {
      type: 'INIT_AND_START';
      mode: SimEngineMode;
      code: string;
      traceEvents?: HalTraceEvent[];
      components: PlacedComponent[];
      extraWires: WireConnection[];
      envInputs: EnvironmentInputs;
      boardPresent?: boolean;
      boardPose?: BoardPose;
      initialSdFiles?: Record<string, string>;
      boardCodes?: Record<string, string>;
    }
  | { type: 'UPDATE_ENV'; envInputs: EnvironmentInputs }
  | {
      type: 'UPDATE_TOPOLOGY';
      components: PlacedComponent[];
      extraWires: WireConnection[];
      boardPresent?: boolean;
      boardPose?: BoardPose;
    }
  | { type: 'SEND_SERIAL'; text: string }
  | { type: 'STOP' }
  | { type: 'RESET' };

export type WorkerOutMessage =
  | { type: 'PONG' }
  | SimDeltaPacket
  | { type: 'ERROR'; error: string };

type ActiveRuntime =
  | { kind: 'cpp_interpret'; rt: SimulatorRuntime }
  | { kind: 'cpp_gcc_hal'; rt: CppTraceRuntime }
  | { kind: 'micropython'; rt: MicroPythonRuntime }
  | { kind: 'riscv_c3'; rt: RiscvRuntime };

let active: ActiveRuntime | null = null;
let cursor = createDeltaEncoderCursor();
let currentEnv: EnvironmentInputs = {
  temperatureC: 27.5,
  humidityPct: 62,
  distanceCm: 35,
  lightLux: 450,
  motionDetected: false,
  radarDetected: false,
  waterLevelPct: 25,
  potValues: {},
  buttonStates: {},
};
let loopHandle: ReturnType<typeof setInterval> | null = null;
let lastTickMs = 0;
let lastPostMs = 0;

function stopLoop(): void {
  if (loopHandle !== null) {
    clearInterval(loopHandle);
    loopHandle = null;
  }
}

function stepActive(dtMs: number): SimulationState | null {
  if (!active) return null;
  if (active.kind === 'cpp_interpret') return stepSimulation(active.rt, dtMs, currentEnv);
  if (active.kind === 'cpp_gcc_hal') return stepCppTrace(active.rt, dtMs, currentEnv);
  if (active.kind === 'micropython') return stepMicroPython(active.rt, dtMs, currentEnv);
  return stepRiscvSimulation(active.rt, dtMs, currentEnv);
}

function postSnapshot(state: SimulationState, force = false): void {
  const now = performance.now();
  if (!force && now - lastPostMs < 16) return;
  lastPostMs = now;
  const { packet, transferables } = encodeSimDeltaPacket(state, cursor, force);
  self.postMessage(packet, transferables);
}

self.onmessage = (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;

  if (msg.type === 'PING') {
    self.postMessage({ type: 'PONG' } satisfies WorkerOutMessage);
    return;
  }

  if (msg.type === 'UPDATE_ENV') {
    currentEnv = msg.envInputs;
    return;
  }

  if (msg.type === 'UPDATE_TOPOLOGY') {
    if (active) {
      active.rt.components = msg.components;
      active.rt.extraWires = msg.extraWires;
      if (msg.boardPresent !== undefined) {
        active.rt.boardPresent = msg.boardPresent;
      }
      if ('boardPose' in active.rt && msg.boardPose !== undefined) {
        active.rt.boardPose = msg.boardPose;
      }
      if ('netlist' in active.rt) {
        const bp = active.rt.boardPresent ?? true;
        const bPose = 'boardPose' in active.rt ? active.rt.boardPose : undefined;
        const rebuiltNetlist = buildCircuitNetlist(bp, msg.components, msg.extraWires, bPose);
        active.rt.netlist = rebuiltNetlist;
        if ('boardRuntimes' in active.rt && active.rt.boardRuntimes) {
          for (const childRt of Object.values(active.rt.boardRuntimes)) {
            childRt.components = msg.components;
            childRt.extraWires = msg.extraWires;
            childRt.boardPresent = bp;
            childRt.boardPose = bPose;
            childRt.netlist = rebuiltNetlist;
          }
        }
      }
    }
    return;
  }

  if (msg.type === 'SEND_SERIAL') {
    if (active && active.kind === 'cpp_interpret') {
      const payload = String(msg.text ?? '');
      active.rt.serialInputQueue += payload;
      const echo = payload.replace(/\r?\n$/, '');
      if (echo.length > 0) {
        active.rt.serialLogs.push({
          id: active.rt.serialCounter++,
          timeMs: Math.round(active.rt.elapsedMs),
          text: `> ${echo}`,
        });
        if (active.rt.serialLogs.length > 80) active.rt.serialLogs.shift();
      }
      const next = stepActive(4);
      if (next) postSnapshot(next, true);
    }
    return;
  }

  if (msg.type === 'STOP') {
    stopLoop();
    return;
  }

  if (msg.type === 'RESET') {
    stopLoop();
    active = null;
    cursor = createDeltaEncoderCursor();
    postSnapshot(createInitialSimulationState(), true);
    return;
  }

  if (msg.type === 'INIT_AND_START') {
    stopLoop();
    cursor = createDeltaEncoderCursor();
    currentEnv = msg.envInputs;
    const boardPresent = msg.boardPresent ?? true;
    try {
      if (msg.mode === 'cpp_gcc_hal') {
        active = {
          kind: 'cpp_gcc_hal',
          rt: createCppTraceRuntime(
            msg.traceEvents ?? [],
            msg.components,
            msg.envInputs,
            msg.extraWires,
            boardPresent,
          ),
        };
      } else if (msg.mode === 'micropython') {
        active = {
          kind: 'micropython',
          rt: createMicroPythonRuntime(
            msg.code,
            msg.components,
            msg.envInputs,
            msg.extraWires,
            boardPresent,
          ),
        };
      } else if (msg.mode === 'riscv_c3') {
        active = {
          kind: 'riscv_c3',
          rt: createRiscvRuntime(
            msg.code,
            msg.components,
            msg.envInputs,
            msg.extraWires,
            boardPresent,
          ),
        };
      } else {
        active = {
          kind: 'cpp_interpret',
          rt: createSimulatorRuntime(
            msg.code,
            msg.components,
            msg.envInputs,
            msg.extraWires,
            boardPresent,
            {
              initialSdFiles: msg.initialSdFiles,
              boardCodes: msg.boardCodes,
              boardPose: msg.boardPose,
            },
          ),
        };
      }

      const first = stepActive(16);
      if (first) {
        first.engineMode = msg.mode;
        postSnapshot(first, true);
        if (first.error) {
          stopLoop();
          return;
        }
      }

      const boardCodeCount = msg.boardCodes ? Object.keys(msg.boardCodes).length : 0;
      const tickIntervalMs = boardCodeCount >= 10 || msg.components.length >= 22 ? 32 : 16;
      lastTickMs = performance.now();
      loopHandle = setInterval(() => {
        const now = performance.now();
        const dt = Math.min(80, Math.max(8, now - lastTickMs));
        lastTickMs = now;
        const next = stepActive(dt);
        if (!next) return;
        next.engineMode = msg.mode;
        const shouldForce = Boolean(next.error);
        postSnapshot(next, shouldForce);
        if (next.error) {
          stopLoop();
        }
      }, tickIntervalMs);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'Simulation worker failed';
      self.postMessage({ type: 'ERROR', error: errorMsg } satisfies WorkerOutMessage);
    }
  }
};
