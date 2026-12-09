import { createCppTraceRuntime, HalTraceEvent, stepCppTrace } from './cppTraceRuntime';
import { createMicroPythonRuntime, stepMicroPython } from './micropythonRuntime';
import { createRiscvRuntime, stepRiscvSimulation } from './riscvC3Emulator';
import { decodeSimDeltaPacket, SimLiveStore } from './simLiveStore';
import {
  createInitialSimulationState,
  createSimulatorRuntime,
  stepSimulation,
} from './simulatorEngine';
import type { WorkerInMessage, WorkerOutMessage } from './simulator.worker';
import {
  BoardPose,
  EnvironmentInputs,
  PlacedComponent,
  SimEngineMode,
  SimulationState,
  WireConnection,
} from './types';

export interface SimWorkerCallbacks {
  liveStore?: SimLiveStore;
  /** Throttled UI state sync (fires immediately on discrete changes, at most ~160ms otherwise) */
  onState: (state: SimulationState) => void;
  onError: (error: string) => void;
}

/**
 * Browser client managing Worker 1 (Simulation & Physics Worker).
 * Delivers high-frequency 16–33ms updates into SimLiveStore (TypedArray + delta)
 * without forcing 60fps React re-renders, while still emitting discrete/throttled UI snapshots.
 */
export class WorkerSimClient {
  private worker: Worker | null = null;
  private fallbackTimer: ReturnType<typeof setInterval> | null = null;
  private fallbackCppRt: ReturnType<typeof createSimulatorRuntime> | null = null;
  private latestEnv: EnvironmentInputs | null = null;
  private latestState: SimulationState = createInitialSimulationState();
  private lastUiPostMs = 0;
  private callbacks: SimWorkerCallbacks;

  constructor(callbacks: SimWorkerCallbacks) {
    this.callbacks = callbacks;
  }

  private deliverState(next: SimulationState, discreteChanged: boolean): void {
    this.latestState = next;
    this.callbacks.liveStore?.pushState(next, discreteChanged);

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const minIntervalMs = discreteChanged ? 100 : 180;
    const isTerminalOrInitial =
      this.lastUiPostMs === 0 || Boolean(next.error) || !next.running;
    if (isTerminalOrInitial || now - this.lastUiPostMs >= minIntervalMs) {
      this.lastUiPostMs = now;
      this.callbacks.onState(next);
    }
  }

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') return null;
    try {
      const w = new Worker(new URL('./simulator.worker.ts', import.meta.url), {
        type: 'module',
      });
      w.onmessage = (ev: MessageEvent<WorkerOutMessage>) => {
        const msg = ev.data;
        if (msg.type === 'PONG') return;
        if (msg.type === 'TICK_DELTA') {
          const next = decodeSimDeltaPacket(msg, this.latestState);
          this.deliverState(next, msg.discreteChanged);
        } else if (msg.type === 'ERROR') {
          this.callbacks.onError(msg.error);
        }
      };
      w.onerror = (ev) => {
        this.callbacks.onError(ev.message || 'Simulation worker crashed');
      };
      this.worker = w;
      return w;
    } catch {
      return null;
    }
  }

  warmUp(): void {
    const w = this.ensureWorker();
    if (w) {
      w.postMessage({ type: 'PING' } satisfies WorkerInMessage);
    }
  }

  start(params: {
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
  }): void {
    this.clearFallback();
    this.fallbackCppRt = null;
    this.latestEnv = params.envInputs;
    this.latestState = createInitialSimulationState();
    this.lastUiPostMs = 0;

    const w = this.ensureWorker();
    if (w) {
      const msg: WorkerInMessage = {
        type: 'INIT_AND_START',
        mode: params.mode,
        code: params.code,
        traceEvents: params.traceEvents,
        components: params.components,
        extraWires: params.extraWires,
        envInputs: params.envInputs,
        boardPresent: params.boardPresent,
        boardPose: params.boardPose,
        initialSdFiles: params.initialSdFiles,
        boardCodes: params.boardCodes,
      };
      w.postMessage(msg);
      return;
    }

    // Fallback for environments without Worker support (e.g. unit tests)
    try {
      const initialEnv = this.latestEnv ?? params.envInputs;
      const boardPresent = params.boardPresent ?? true;
      const stepFn = (() => {
        if (params.mode === 'cpp_gcc_hal') {
          const rt = createCppTraceRuntime(
            params.traceEvents ?? [],
            params.components,
            initialEnv,
            params.extraWires,
            boardPresent,
          );
          return (dt: number) => stepCppTrace(rt, dt, this.latestEnv ?? initialEnv);
        }
        if (params.mode === 'micropython') {
          const rt = createMicroPythonRuntime(
            params.code,
            params.components,
            initialEnv,
            params.extraWires,
            boardPresent,
          );
          return (dt: number) => stepMicroPython(rt, dt, this.latestEnv ?? initialEnv);
        }
        if (params.mode === 'riscv_c3') {
          const rt = createRiscvRuntime(
            params.code,
            params.components,
            initialEnv,
            params.extraWires,
            boardPresent,
          );
          return (dt: number) => stepRiscvSimulation(rt, dt, this.latestEnv ?? initialEnv);
        }
        const rt = createSimulatorRuntime(
          params.code,
          params.components,
          initialEnv,
          params.extraWires,
          boardPresent,
          {
            initialSdFiles: params.initialSdFiles,
            boardCodes: params.boardCodes,
            boardPose: params.boardPose,
          },
        );
        this.fallbackCppRt = rt;
        return (dt: number) => stepSimulation(rt, dt, this.latestEnv ?? initialEnv);
      })();

      const first = stepFn(16);
      first.engineMode = params.mode;
      this.deliverState(first, true);
      if (first.error) return;

      let last = performance.now();
      this.fallbackTimer = setInterval(() => {
        const now = performance.now();
        const dt = Math.min(80, now - last);
        last = now;
        const next = stepFn(dt);
        next.engineMode = params.mode;
        this.deliverState(next, next.serialLogs.length !== this.latestState.serialLogs.length);
        if (next.error) this.clearFallback();
      }, 24);
    } catch (err: unknown) {
      this.callbacks.onError(err instanceof Error ? err.message : 'Simulation failed');
    }
  }

  updateEnv(envInputs: EnvironmentInputs): void {
    this.latestEnv = envInputs;
    if (this.worker) {
      this.worker.postMessage({ type: 'UPDATE_ENV', envInputs } satisfies WorkerInMessage);
    }
  }

  updateTopology(
    components: PlacedComponent[],
    extraWires: WireConnection[],
    boardPresent?: boolean,
    boardPose?: BoardPose,
  ): void {
    if (this.worker) {
      this.worker.postMessage({
        type: 'UPDATE_TOPOLOGY',
        components,
        extraWires,
        boardPresent,
        boardPose,
      } satisfies WorkerInMessage);
    }
  }

  sendSerial(text: string): void {
    if (this.worker) {
      this.worker.postMessage({ type: 'SEND_SERIAL', text } satisfies WorkerInMessage);
      return;
    }
    if (this.fallbackCppRt && this.latestEnv) {
      this.fallbackCppRt.serialInputQueue += text;
      const echo = text.replace(/\r?\n$/, '');
      if (echo.length > 0) {
        this.fallbackCppRt.serialLogs.push({
          id: this.fallbackCppRt.serialCounter++,
          timeMs: Math.round(this.fallbackCppRt.elapsedMs),
          text: `> ${echo}`,
        });
      }
      const next = stepSimulation(this.fallbackCppRt, 4, this.latestEnv);
      this.deliverState(next, true);
    }
  }

  stop(): void {
    this.clearFallback();
    if (this.worker) {
      this.worker.postMessage({ type: 'STOP' } satisfies WorkerInMessage);
    }
  }

  reset(): void {
    this.clearFallback();
    this.fallbackCppRt = null;
    if (this.worker) {
      this.worker.postMessage({ type: 'RESET' } satisfies WorkerInMessage);
    } else {
      const init = createInitialSimulationState();
      this.deliverState(init, true);
    }
  }

  dispose(): void {
    this.clearFallback();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  private clearFallback(): void {
    if (this.fallbackTimer !== null) {
      clearInterval(this.fallbackTimer);
      this.fallbackTimer = null;
    }
  }
}
