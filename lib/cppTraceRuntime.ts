import { evaluateHardwareBus } from './hardwareBus';
import type { CircuitNetlist } from './circuitNetlist';
import {
  ElectricalTelemetry,
  EnvironmentInputs,
  OledCommand,
  PinRuntimeState,
  PlacedComponent,
  SerialLogEntry,
  SimulationState,
  WireConnection,
} from './types';

export type HalTraceEvent =
  | { type: 'pinMode'; t: number; gpio: number; mode: 'INPUT' | 'OUTPUT' | 'INPUT_PULLUP' | 'PWM' }
  | { type: 'digitalWrite'; t: number; gpio: number; val: 0 | 1 }
  | { type: 'analogWrite'; t: number; gpio: number; val: number }
  | { type: 'tone'; t: number; gpio: number; freq: number }
  | { type: 'noTone'; t: number; gpio: number }
  | { type: 'serialPrint'; t: number; text: string; nl: boolean }
  | { type: 'wireBegin'; t: number; sda: number; scl: number }
  | { type: 'lcdInit'; t: number }
  | { type: 'lcdClear'; t: number }
  | { type: 'lcdCursor'; t: number; col: number; row: number }
  | { type: 'lcdPrint'; t: number; text: string }
  | { type: 'oledBegin'; t: number }
  | { type: 'oledClear'; t: number }
  | { type: 'oledCursor'; t: number; x: number; y: number }
  | { type: 'oledTextSize'; t: number; size: number }
  | { type: 'oledPrint'; t: number; text: string }
  | { type: 'oledRect'; t: number; x: number; y: number; w: number; h: number; fill: boolean }
  | { type: 'oledCircle'; t: number; x: number; y: number; r: number; fill: boolean }
  | { type: 'oledLine'; t: number; x1: number; y1: number; x2: number; y2: number }
  | { type: 'oledDisplay'; t: number }
  | { type: 'servoAttach'; t: number; gpio: number }
  | { type: 'servoWrite'; t: number; gpio: number; angle: number }
  | { type: 'loopBoundary'; t: number };

export interface CppTraceRuntime {
  events: HalTraceEvent[];
  setupEvents: HalTraceEvent[];
  loopEvents: HalTraceEvent[];
  setupEndT: number;
  loopPeriodMs: number;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  boardPresent: boolean;
  netlist?: CircuitNetlist;
  hardwareWarnings: string[];
  envInputs: EnvironmentInputs;
  elapsedMs: number;
  setupCursor: number;
  loopIteration: number;
  loopCursor: number;
  pins: Record<number, PinRuntimeState>;
  serialLogs: SerialLogEntry[];
  serialSeq: number;
  serialLineBuf: string;
  wireSdaPin: number;
  wireSclPin: number;
  lcdLines: [string, string];
  lcdCursor: { col: number; row: number };
  oledPending: OledCommand[];
  oledDisplay: OledCommand[];
  oledCursor: { x: number; y: number };
  oledTextSize: number;
  servoAngles: Record<number, number>;
  buzzerFreq: number;
  burnedIds: Set<string>;
  electrical?: ElectricalTelemetry;
  error: string | null;
}

function defaultPin(gpio: number): PinRuntimeState {
  return { gpio, mode: 'UNSET', digital: 0, pwmDuty: 0, toneFreq: 0 };
}

function getPin(rt: CppTraceRuntime, gpio: number): PinRuntimeState {
  if (!rt.pins[gpio]) rt.pins[gpio] = defaultPin(gpio);
  return rt.pins[gpio];
}

function isI2cReady(rt: CppTraceRuntime, type: 'lcd1602' | 'oled', addr: number): boolean {
  const placed = rt.components.filter((c) => c.type === type);
  if (placed.length === 0) return true;
  const statuses = rt.electrical?.i2cDevices ?? [];
  return statuses.some((d) => d.type === type && d.addr === addr && d.ack);
}

function refreshTraceElectrical(rt: CppTraceRuntime): void {
  const bus = evaluateHardwareBus({
    boardPresent: rt.boardPresent,
    components: rt.components,
    extraWires: rt.extraWires,
    pins: rt.pins,
    envInputs: rt.envInputs,
    wireSdaPin: rt.wireSdaPin,
    wireSclPin: rt.wireSclPin,
    prevBurnedIds: rt.burnedIds,
  });
  for (const [id, st] of Object.entries(bus.electrical.components)) {
    if (st.burned) rt.burnedIds.add(id);
  }
  rt.netlist = bus.netlist;
  rt.hardwareWarnings = bus.hardwareWarnings;
  rt.electrical = bus.electrical;
  if (bus.electrical.shortCircuit) {
    rt.error = bus.electrical.faultMessage ?? 'Electrical short circuit detected';
  }
}

function applyHalEvent(rt: CppTraceRuntime, ev: HalTraceEvent, timeMs: number): void {
  switch (ev.type) {
    case 'pinMode': {
      const p = getPin(rt, ev.gpio);
      p.mode = ev.mode;
      if (ev.mode === 'INPUT_PULLUP') p.digital = 1;
      break;
    }
    case 'digitalWrite': {
      const p = getPin(rt, ev.gpio);
      if (p.mode === 'UNSET') p.mode = 'OUTPUT';
      p.digital = ev.val;
      p.pwmDuty = ev.val ? 255 : 0;
      break;
    }
    case 'analogWrite': {
      const p = getPin(rt, ev.gpio);
      p.mode = 'PWM';
      const duty = Math.max(0, Math.min(255, Math.round(ev.val)));
      p.pwmDuty = duty;
      p.digital = duty >= 128 ? 1 : 0;
      break;
    }
    case 'tone': {
      const p = getPin(rt, ev.gpio);
      p.toneFreq = Math.max(0, Math.round(ev.freq));
      rt.buzzerFreq = p.toneFreq;
      break;
    }
    case 'noTone': {
      const p = getPin(rt, ev.gpio);
      p.toneFreq = 0;
      rt.buzzerFreq = 0;
      break;
    }
    case 'serialPrint': {
      if (ev.nl) {
        const line = `${rt.serialLineBuf}${ev.text}`;
        rt.serialLineBuf = '';
        rt.serialLogs.push({ id: ++rt.serialSeq, timeMs: Math.round(timeMs), text: line });
        if (rt.serialLogs.length > 120) rt.serialLogs.shift();
      } else {
        rt.serialLineBuf += ev.text;
        const idx = rt.serialLineBuf.indexOf('\n');
        if (idx >= 0) {
          const lines = rt.serialLineBuf.split('\n');
          rt.serialLineBuf = lines.pop() ?? '';
          for (const l of lines) {
            rt.serialLogs.push({ id: ++rt.serialSeq, timeMs: Math.round(timeMs), text: l });
            if (rt.serialLogs.length > 120) rt.serialLogs.shift();
          }
        }
      }
      break;
    }
    case 'wireBegin': {
      rt.wireSdaPin = ev.sda;
      rt.wireSclPin = ev.scl;
      refreshTraceElectrical(rt);
      break;
    }
    case 'lcdInit':
    case 'lcdClear': {
      if (isI2cReady(rt, 'lcd1602', 0x27)) {
        rt.lcdLines = ['', ''];
        rt.lcdCursor = { col: 0, row: 0 };
      }
      break;
    }
    case 'lcdCursor': {
      rt.lcdCursor = {
        col: Math.max(0, Math.min(15, ev.col)),
        row: ev.row > 0 ? 1 : 0,
      };
      break;
    }
    case 'lcdPrint': {
      if (!isI2cReady(rt, 'lcd1602', 0x27)) break;
      const rowIdx = rt.lcdCursor.row;
      const cur = rt.lcdLines[rowIdx].padEnd(16, ' ').split('');
      for (let i = 0; i < ev.text.length && rt.lcdCursor.col + i < 16; i++) {
        cur[rt.lcdCursor.col + i] = ev.text[i];
      }
      rt.lcdLines[rowIdx] = cur.join('').trimEnd();
      rt.lcdCursor.col = Math.min(16, rt.lcdCursor.col + ev.text.length);
      break;
    }
    case 'oledClear': {
      rt.oledPending = [];
      rt.oledCursor = { x: 0, y: 0 };
      break;
    }
    case 'oledCursor': {
      rt.oledCursor = { x: ev.x, y: ev.y };
      break;
    }
    case 'oledTextSize': {
      rt.oledTextSize = Math.max(1, Math.min(4, ev.size));
      break;
    }
    case 'oledPrint': {
      rt.oledPending.push({
        type: 'text',
        x: rt.oledCursor.x,
        y: rt.oledCursor.y,
        size: rt.oledTextSize,
        text: ev.text,
      });
      rt.oledCursor.y = (rt.oledCursor.y + 8 * rt.oledTextSize) % 64;
      break;
    }
    case 'oledRect': {
      rt.oledPending.push({
        type: ev.fill ? 'fillRect' : 'rect',
        x: ev.x,
        y: ev.y,
        w: ev.w,
        h: ev.h,
      });
      break;
    }
    case 'oledCircle': {
      rt.oledPending.push({
        type: ev.fill ? 'fillCircle' : 'circle',
        x: ev.x,
        y: ev.y,
        r: ev.r,
      });
      break;
    }
    case 'oledLine': {
      rt.oledPending.push({
        type: 'line',
        x: ev.x1,
        y: ev.y1,
        x2: ev.x2,
        y2: ev.y2,
      });
      break;
    }
    case 'oledDisplay': {
      if (isI2cReady(rt, 'oled', 0x3c)) {
        rt.oledDisplay = [...rt.oledPending];
      } else {
        rt.oledDisplay = [];
      }
      break;
    }
    case 'servoAttach': {
      if (rt.servoAngles[ev.gpio] === undefined) rt.servoAngles[ev.gpio] = 90;
      break;
    }
    case 'servoWrite': {
      rt.servoAngles[ev.gpio] = Math.max(0, Math.min(180, Math.round(ev.angle)));
      break;
    }
    default:
      break;
  }
}

export function createCppTraceRuntime(
  events: HalTraceEvent[],
  components: PlacedComponent[],
  envInputs: EnvironmentInputs,
  extraWires: WireConnection[] = [],
  boardPresent = true,
): CppTraceRuntime {
  const firstBoundary = events.findIndex((e) => e.type === 'loopBoundary');
  const setupEvents = firstBoundary >= 0 ? events.slice(0, firstBoundary) : events;
  const secondBoundary =
    firstBoundary >= 0
      ? events.findIndex((e, idx) => idx > firstBoundary && e.type === 'loopBoundary')
      : -1;

  let loopEvents: HalTraceEvent[] = [];
  let loopStartT = firstBoundary >= 0 ? events[firstBoundary].t : 0;
  let loopEndT = loopStartT;

  if (firstBoundary >= 0) {
    const endIdx = secondBoundary >= 0 ? secondBoundary : events.length;
    loopEvents = events.slice(firstBoundary + 1, endIdx).filter((e) => e.type !== 'loopBoundary');
    loopEndT =
      secondBoundary >= 0
        ? events[secondBoundary].t
        : (loopEvents[loopEvents.length - 1]?.t ?? loopStartT);
  }
  const rawPeriod = Math.max(0, loopEndT - loopStartT);
  const loopPeriodMs = Math.max(50, rawPeriod);

  // Normalize loop event timestamps relative to loopStartT
  const normalizedLoop = loopEvents.map((e) => ({
    ...e,
    t: Math.max(0, e.t - loopStartT),
  }));

  const rt: CppTraceRuntime = {
    events,
    setupEvents,
    loopEvents: normalizedLoop,
    setupEndT: loopStartT,
    loopPeriodMs,
    components,
    extraWires,
    boardPresent,
    hardwareWarnings: [],
    envInputs,
    elapsedMs: 0,
    setupCursor: 0,
    loopIteration: 0,
    loopCursor: 0,
    pins: {},
    serialLogs: [],
    serialSeq: 0,
    serialLineBuf: '',
    wireSdaPin: 21,
    wireSclPin: 22,
    lcdLines: ['', ''],
    lcdCursor: { col: 0, row: 0 },
    oledPending: [],
    oledDisplay: [],
    oledCursor: { x: 0, y: 0 },
    oledTextSize: 1,
    servoAngles: {},
    buzzerFreq: 0,
    burnedIds: new Set<string>(),
    error: null,
  };
  refreshTraceElectrical(rt);
  return rt;
}

export function stepCppTrace(
  rt: CppTraceRuntime,
  dtMs: number,
  envInputs?: EnvironmentInputs,
): SimulationState {
  if (envInputs) rt.envInputs = envInputs;
  rt.elapsedMs += dtMs;

  if (!rt.error) {
    while (rt.setupCursor < rt.setupEvents.length) {
      const ev = rt.setupEvents[rt.setupCursor];
      if (ev.t > rt.elapsedMs) break;
      rt.setupCursor++;
      applyHalEvent(rt, ev, ev.t);
    }

    if (rt.setupCursor >= rt.setupEvents.length && rt.loopEvents.length > 0) {
      const loopElapsed = Math.max(0, rt.elapsedMs - rt.setupEndT);
      let guard = 0;
      while (guard++ < 4000) {
        if (rt.loopCursor >= rt.loopEvents.length) {
          rt.loopIteration++;
          rt.loopCursor = 0;
        }
        const ev = rt.loopEvents[rt.loopCursor];
        const targetT = rt.loopIteration * rt.loopPeriodMs + ev.t;
        if (targetT > loopElapsed) break;
        rt.loopCursor++;
        applyHalEvent(rt, ev, rt.setupEndT + targetT);
      }
    }
  }

  refreshTraceElectrical(rt);

  const pinsCopy: Record<number, PinRuntimeState> = {};
  for (const [k, v] of Object.entries(rt.pins)) pinsCopy[Number(k)] = { ...v };

  return {
    running: !rt.error,
    elapsedMs: Math.round(rt.elapsedMs),
    pins: pinsCopy,
    serialLogs: [...rt.serialLogs],
    oledCommands: [...rt.oledDisplay],
    lcdLines: [rt.lcdLines[0], rt.lcdLines[1]],
    servoAngles: { ...rt.servoAngles },
    neopixelColors: {},
    buzzerFreq: rt.buzzerFreq,
    hardwareWarnings: [...rt.hardwareWarnings],
    engineMode: 'cpp_gcc_hal',
    electrical: rt.electrical,
    error: rt.error,
  };
}
