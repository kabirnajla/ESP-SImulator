import { createInitialSimulationState } from './simulatorEngine';
import type {
  ElectricalTelemetry,
  OledCommand,
  PinRuntimeState,
  RiscvTelemetry,
  SerialLogEntry,
  SimEngineMode,
  SimulationState,
} from './types';

export const SIM_GPIO_COUNT = 48;
export const SIM_PIN_STRIDE = 4; // [modeCode, digital, pwmDuty, toneFreq]
export const SIM_SUMMARY_LEN = 12;

const MODE_TO_CODE: Record<PinRuntimeState['mode'], number> = {
  UNSET: 0,
  INPUT: 1,
  OUTPUT: 2,
  INPUT_PULLUP: 3,
  PWM: 4,
};

const CODE_TO_MODE: PinRuntimeState['mode'][] = [
  'UNSET',
  'INPUT',
  'OUTPUT',
  'INPUT_PULLUP',
  'PWM',
];

export interface SimDeltaPacket {
  type: 'TICK_DELTA';
  summaryBuffer: ArrayBuffer;
  pinsBuffer: ArrayBuffer;
  voltagesBuffer: ArrayBuffer;
  engineMode?: SimEngineMode;
  serialReset?: boolean;
  serialLogsDelta?: SerialLogEntry[];
  lcdLines?: [string, string];
  oledCommands?: OledCommand[];
  servoAngles?: Record<number, number>;
  neopixelColors?: Record<number, string[]>;
  sdFiles?: Record<string, string>;
  lcdDisplayOn?: boolean;
  currentLine?: number | null;
  hardwareWarnings?: string[];
  networkMeta?: {
    wifiConnected?: boolean;
    wifiSsid?: string;
    wifiIp?: string;
    wifiApActive?: boolean;
    wifiSoftApIp?: string;
    wifiApSsid?: string;
    espNowActive?: boolean;
  };
  boardStates?: SimulationState['boardStates'];
  espNowPackets?: SimulationState['espNowPackets'];
  electricalStatic?: Omit<ElectricalTelemetry, 'nodeVoltages'> | null;
  nodeExtraVoltages?: Record<string, number>;
  riscv?: RiscvTelemetry | null;
  errorChanged?: boolean;
  error?: string | null;
  discreteChanged: boolean;
}

export interface SimDeltaEncoderCursor {
  lastSerialLen: number;
  lastSerialFirstId: number;
  lastLcdKey: string;
  lastOledKey: string;
  lastServoKey: string;
  lastNeoKey: string;
  lastSdKey: string;
  lastWarningsKey: string;
  lastNetworkKey: string;
  lastBoardStatesKey: string;
  lastEspNowLen: number;
  lastCurrentLine: number | null | undefined;
  lastElecStaticKey: string;
  lastExtraVoltKey: string;
  lastRiscvKey: string;
  lastError: string | null | undefined;
  lastRunning: boolean | undefined;
}

export function createDeltaEncoderCursor(): SimDeltaEncoderCursor {
  return {
    lastSerialLen: 0,
    lastSerialFirstId: -1,
    lastLcdKey: '',
    lastOledKey: '',
    lastServoKey: '',
    lastNeoKey: '',
    lastSdKey: '',
    lastWarningsKey: '',
    lastNetworkKey: '',
    lastBoardStatesKey: '',
    lastEspNowLen: 0,
    lastCurrentLine: undefined,
    lastElecStaticKey: '',
    lastExtraVoltKey: '',
    lastRiscvKey: '',
    lastError: undefined,
    lastRunning: undefined,
  };
}

export function encodeSimDeltaPacket(
  state: SimulationState,
  cursor: SimDeltaEncoderCursor,
  forceFull = false,
): { packet: SimDeltaPacket; transferables: ArrayBuffer[] } {
  const summaryBuffer = new ArrayBuffer(SIM_SUMMARY_LEN * 4);
  const summary = new Float32Array(summaryBuffer);
  summary[0] = state.elapsedMs;
  summary[1] = state.running ? 1 : 0;
  summary[2] = state.buzzerFreq;
  summary[3] = state.sdActive ? 1 : 0;
  summary[4] = state.waterLevelPct ?? 25;
  summary[5] = state.pumpActive ? 1 : 0;
  summary[6] = state.pumpFlowLph ?? 0;
  summary[7] = state.tankOverflow ? 1 : 0;
  summary[8] = state.electrical?.boardPowered ?? true ? 1 : 0;
  summary[9] = state.electrical?.totalCurrentMa ?? 0;
  summary[10] = state.electrical?.shortCircuit ? 1 : 0;
  summary[11] = state.electrical?.rail3v3V ?? 3.3;

  const pinsBuffer = new ArrayBuffer(SIM_GPIO_COUNT * SIM_PIN_STRIDE * 4);
  const pins = new Float32Array(pinsBuffer);
  for (let g = 0; g < SIM_GPIO_COUNT; g++) {
    const p = state.pins[g];
    if (!p) continue;
    const base = g * SIM_PIN_STRIDE;
    pins[base] = MODE_TO_CODE[p.mode] ?? 0;
    pins[base + 1] = p.digital;
    pins[base + 2] = p.pwmDuty;
    pins[base + 3] = p.toneFreq;
  }

  const voltagesBuffer = new ArrayBuffer(SIM_GPIO_COUNT * 4);
  const voltages = new Float32Array(voltagesBuffer);
  voltages.fill(Number.NaN);
  const extraVoltages: Record<string, number> = {};
  if (state.electrical?.nodeVoltages) {
    for (const [key, val] of Object.entries(state.electrical.nodeVoltages)) {
      if (key.startsWith('GPIO')) {
        const g = Number(key.slice(4));
        if (Number.isInteger(g) && g >= 0 && g < SIM_GPIO_COUNT) {
          voltages[g] = val;
          continue;
        }
      }
      extraVoltages[key] = Number(val.toFixed(3));
    }
  }

  let discreteChanged = forceFull || cursor.lastRunning !== state.running;
  cursor.lastRunning = state.running;

  const packet: SimDeltaPacket = {
    type: 'TICK_DELTA',
    summaryBuffer: summary.buffer,
    pinsBuffer: pins.buffer,
    voltagesBuffer: voltages.buffer,
    engineMode: state.engineMode,
    discreteChanged,
  };

  // Serial log incremental delta
  const logs = state.serialLogs;
  const firstId = logs[0]?.id ?? -1;
  if (forceFull || logs.length < cursor.lastSerialLen || firstId !== cursor.lastSerialFirstId) {
    packet.serialReset = true;
    packet.serialLogsDelta = logs;
    cursor.lastSerialLen = logs.length;
    cursor.lastSerialFirstId = firstId;
    if (logs.length > 0 || forceFull) discreteChanged = true;
  } else if (logs.length > cursor.lastSerialLen) {
    packet.serialLogsDelta = logs.slice(cursor.lastSerialLen);
    cursor.lastSerialLen = logs.length;
    discreteChanged = true;
  }

  const lcdKey = `${state.lcdLines[0]}\u0000${state.lcdLines[1]}`;
  if (forceFull || lcdKey !== cursor.lastLcdKey) {
    cursor.lastLcdKey = lcdKey;
    packet.lcdLines = state.lcdLines;
    discreteChanged = true;
  }

  const oledKey = JSON.stringify(state.oledCommands);
  if (forceFull || oledKey !== cursor.lastOledKey) {
    cursor.lastOledKey = oledKey;
    packet.oledCommands = state.oledCommands;
    discreteChanged = true;
  }

  const servoKey = JSON.stringify(state.servoAngles);
  if (forceFull || servoKey !== cursor.lastServoKey) {
    cursor.lastServoKey = servoKey;
    packet.servoAngles = state.servoAngles;
  }

  const neoKey = JSON.stringify(state.neopixelColors);
  if (forceFull || neoKey !== cursor.lastNeoKey) {
    cursor.lastNeoKey = neoKey;
    packet.neopixelColors = state.neopixelColors;
  }

  const sdKey = JSON.stringify(state.sdFiles ?? {});
  if (forceFull || sdKey !== cursor.lastSdKey) {
    cursor.lastSdKey = sdKey;
    packet.sdFiles = state.sdFiles;
    if (Object.keys(state.sdFiles ?? {}).length > 0) discreteChanged = true;
  }

  if (state.electrical) {
    const elecStatic: Omit<ElectricalTelemetry, 'nodeVoltages'> = {
      boardPowered: state.electrical.boardPowered,
      shortCircuit: state.electrical.shortCircuit,
      overvoltageGpio: state.electrical.overvoltageGpio,
      faultMessage: state.electrical.faultMessage,
      totalCurrentMa: state.electrical.totalCurrentMa,
      rail3v3V: state.electrical.rail3v3V,
      rail5vV: state.electrical.rail5vV,
      components: state.electrical.components,
      i2cDevices: state.electrical.i2cDevices,
      wireSdaPin: state.electrical.wireSdaPin,
      wireSclPin: state.electrical.wireSclPin,
    };
    const elecSig = JSON.stringify({
      bp: elecStatic.boardPowered,
      sc: elecStatic.shortCircuit,
      ov: elecStatic.overvoltageGpio,
      fm: elecStatic.faultMessage,
      c: elecStatic.components,
      i2c: elecStatic.i2cDevices,
      sda: elecStatic.wireSdaPin,
      scl: elecStatic.wireSclPin,
    });
    if (forceFull || elecSig !== cursor.lastElecStaticKey) {
      cursor.lastElecStaticKey = elecSig;
      packet.electricalStatic = elecStatic;
      discreteChanged = true;
    }

    const extraVoltSig = JSON.stringify(extraVoltages);
    if (forceFull || extraVoltSig !== cursor.lastExtraVoltKey) {
      cursor.lastExtraVoltKey = extraVoltSig;
      packet.nodeExtraVoltages = extraVoltages;
    }
  } else if (cursor.lastElecStaticKey !== '') {
    cursor.lastElecStaticKey = '';
    packet.electricalStatic = null;
    discreteChanged = true;
  }

  const warningsKey = JSON.stringify(state.hardwareWarnings ?? []);
  if (forceFull || warningsKey !== cursor.lastWarningsKey) {
    cursor.lastWarningsKey = warningsKey;
    packet.hardwareWarnings = state.hardwareWarnings ? [...state.hardwareWarnings] : [];
    if ((state.hardwareWarnings?.length ?? 0) > 0 || forceFull) discreteChanged = true;
  }

  const networkMeta = {
    wifiConnected: state.wifiConnected,
    wifiSsid: state.wifiSsid,
    wifiIp: state.wifiIp,
    wifiApActive: state.wifiApActive,
    wifiSoftApIp: state.wifiSoftApIp,
    wifiApSsid: state.wifiApSsid,
    espNowActive: state.espNowActive,
  };
  const networkKey = JSON.stringify(networkMeta);
  if (forceFull || networkKey !== cursor.lastNetworkKey) {
    cursor.lastNetworkKey = networkKey;
    packet.networkMeta = networkMeta;
    discreteChanged = true;
  }

  const boardStatesKey = JSON.stringify(state.boardStates ?? {});
  if (forceFull || boardStatesKey !== cursor.lastBoardStatesKey) {
    cursor.lastBoardStatesKey = boardStatesKey;
    packet.boardStates = state.boardStates;
    discreteChanged = true;
  }

  const espNowPackets = state.espNowPackets ?? [];
  if (forceFull || espNowPackets.length !== cursor.lastEspNowLen) {
    cursor.lastEspNowLen = espNowPackets.length;
    packet.espNowPackets = espNowPackets;
    if (espNowPackets.length > 0) discreteChanged = true;
  }

  if (forceFull || state.currentLine !== cursor.lastCurrentLine) {
    cursor.lastCurrentLine = state.currentLine;
    packet.currentLine = state.currentLine ?? null;
  }
  packet.lcdDisplayOn = state.lcdDisplayOn;

  const riscvKey = state.riscv ? JSON.stringify(state.riscv) : '';
  if (forceFull || riscvKey !== cursor.lastRiscvKey) {
    cursor.lastRiscvKey = riscvKey;
    packet.riscv = state.riscv ?? null;
    discreteChanged = true;
  }

  if (forceFull || state.error !== cursor.lastError) {
    cursor.lastError = state.error;
    packet.errorChanged = true;
    packet.error = state.error;
    discreteChanged = true;
  }

  packet.discreteChanged = discreteChanged;
  return {
    packet,
    transferables: [summary.buffer, pins.buffer, voltages.buffer],
  };
}

export function decodeSimDeltaPacket(
  packet: SimDeltaPacket,
  prevState: SimulationState,
): SimulationState {
  const summary = new Float32Array(packet.summaryBuffer);
  const pinsArr = new Float32Array(packet.pinsBuffer);
  const voltagesArr = new Float32Array(packet.voltagesBuffer);

  const pins: Record<number, PinRuntimeState> = {};
  for (let g = 0; g < SIM_GPIO_COUNT; g++) {
    const base = g * SIM_PIN_STRIDE;
    const modeCode = pinsArr[base] | 0;
    const digital = pinsArr[base + 1] >= 0.5 ? 1 : 0;
    const pwmDuty = Math.round(pinsArr[base + 2]);
    const toneFreq = Math.round(pinsArr[base + 3]);
    if (modeCode !== 0 || digital !== 0 || pwmDuty !== 0 || toneFreq !== 0) {
      pins[g] = {
        gpio: g,
        mode: CODE_TO_MODE[modeCode] ?? 'UNSET',
        digital,
        pwmDuty,
        toneFreq,
      };
    }
  }

  let serialLogs = prevState.serialLogs;
  if (packet.serialReset) {
    serialLogs = packet.serialLogsDelta ? [...packet.serialLogsDelta] : [];
  } else if (packet.serialLogsDelta && packet.serialLogsDelta.length > 0) {
    serialLogs = [...prevState.serialLogs, ...packet.serialLogsDelta];
  }

  let electrical = prevState.electrical;
  if (packet.electricalStatic === null) {
    electrical = undefined;
  } else if (packet.electricalStatic || electrical) {
    const baseElec = packet.electricalStatic ?? electrical!;
    const nodeVoltages: Record<string, number> = {
      ...(packet.nodeExtraVoltages ??
        Object.fromEntries(
          Object.entries(electrical?.nodeVoltages ?? {}).filter(([k]) => !k.startsWith('GPIO')),
        )),
    };
    for (let g = 0; g < SIM_GPIO_COUNT; g++) {
      const v = voltagesArr[g];
      if (!Number.isNaN(v)) {
        nodeVoltages[`GPIO${g}`] = Number(v.toFixed(3));
      }
    }
    electrical = {
      ...baseElec,
      boardPowered: summary[8] >= 0.5,
      totalCurrentMa: Number(summary[9].toFixed(2)),
      shortCircuit: summary[10] >= 0.5,
      rail3v3V: Number(summary[11].toFixed(2)),
      nodeVoltages,
    };
  }

  return {
    running: summary[1] >= 0.5,
    elapsedMs: Math.round(summary[0]),
    pins,
    serialLogs,
    oledCommands: packet.oledCommands ?? prevState.oledCommands,
    lcdLines: packet.lcdLines ?? prevState.lcdLines,
    lcdDisplayOn: packet.lcdDisplayOn !== undefined ? packet.lcdDisplayOn : prevState.lcdDisplayOn,
    servoAngles: packet.servoAngles ?? prevState.servoAngles,
    neopixelColors: packet.neopixelColors ?? prevState.neopixelColors,
    buzzerFreq: Math.round(summary[2]),
    sdFiles: packet.sdFiles !== undefined ? packet.sdFiles : prevState.sdFiles,
    sdActive: summary[3] >= 0.5,
    waterLevelPct: Number(summary[4].toFixed(2)),
    pumpActive: summary[5] >= 0.5,
    pumpFlowLph: Number(summary[6].toFixed(2)),
    tankOverflow: summary[7] >= 0.5,
    wifiConnected: packet.networkMeta?.wifiConnected ?? prevState.wifiConnected,
    wifiSsid: packet.networkMeta?.wifiSsid ?? prevState.wifiSsid,
    wifiIp: packet.networkMeta?.wifiIp ?? prevState.wifiIp,
    wifiApActive: packet.networkMeta?.wifiApActive ?? prevState.wifiApActive,
    wifiSoftApIp: packet.networkMeta?.wifiSoftApIp ?? prevState.wifiSoftApIp,
    wifiApSsid: packet.networkMeta?.wifiApSsid ?? prevState.wifiApSsid,
    espNowActive: packet.networkMeta?.espNowActive ?? prevState.espNowActive,
    boardStates: packet.boardStates !== undefined ? packet.boardStates : prevState.boardStates,
    espNowPackets: packet.espNowPackets !== undefined ? packet.espNowPackets : prevState.espNowPackets,
    currentLine: packet.currentLine !== undefined ? packet.currentLine : prevState.currentLine,
    hardwareWarnings:
      packet.hardwareWarnings !== undefined ? packet.hardwareWarnings : prevState.hardwareWarnings,
    engineMode: packet.engineMode ?? prevState.engineMode,
    electrical,
    riscv: packet.riscv === null ? undefined : packet.riscv ?? prevState.riscv,
    error: packet.errorChanged ? (packet.error ?? null) : prevState.error,
  };
}

export type FastSimListener = (state: SimulationState, discreteChanged: boolean) => void;

export interface SimLiveStore {
  getState: () => SimulationState;
  pushState: (next: SimulationState, discreteChanged?: boolean) => void;
  subscribeFast: (listener: FastSimListener) => () => void;
}

export function createSimLiveStore(): SimLiveStore {
  let state: SimulationState = createInitialSimulationState();
  const listeners = new Set<FastSimListener>();

  return {
    getState: () => state,
    pushState: (next, discreteChanged = true) => {
      state = next;
      for (const fn of listeners) {
        fn(state, discreteChanged);
      }
    },
    subscribeFast: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
