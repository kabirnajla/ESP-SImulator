import { evaluateHardwareBus } from './hardwareBus';
import type { CircuitNetlist } from './circuitNetlist';
import {
  ElectricalTelemetry,
  EnvironmentInputs,
  PinRuntimeState,
  PlacedComponent,
  RiscvTelemetry,
  SerialLogEntry,
  SimulationState,
  WireConnection,
} from './types';

// ---------------------------------------------------------------------------
// ESP32-C3 Real Silicon RISC-V (RV32IMC) CPU & MMIO Peripheral Emulator
// Memory Map:
//   0x42000000 .. 0x4200FFFF : 64 KB Flash (Firmware RX)
//   0x3FC80000 .. 0x3FC8FFFF : 64 KB SRAM (Stack & Data RW)
//   0x60000000               : UART0 FIFO TX Register
//   0x60004004 / 4008 / 400C : GPIO_OUT / GPIO_OUT_W1TS / GPIO_OUT_W1TC
//   0x60004020 / 4024 / 4028 : GPIO_ENABLE / W1TS / W1TC
//   0x6000403C               : GPIO_IN_REG
//   0x60023000               : SYSTIMER_UNIT0_VALUE_LO (microseconds)
//   0x60019000               : LEDC_CH0_DUTY (0..255)
// ---------------------------------------------------------------------------

export const RISCV_FLASH_BASE = 0x42000000;
export const RISCV_SRAM_BASE = 0x3fc80000;
export const RISCV_UART0_FIFO = 0x60000000;
export const RISCV_GPIO_BASE = 0x60004000;
export const RISCV_GPIO_OUT_REG = 0x60004004;
export const RISCV_GPIO_OUT_W1TS = 0x60004008;
export const RISCV_GPIO_OUT_W1TC = 0x6000400c;
export const RISCV_GPIO_ENABLE_REG = 0x60004020;
export const RISCV_GPIO_ENABLE_W1TS = 0x60004024;
export const RISCV_GPIO_ENABLE_W1TC = 0x60004028;
export const RISCV_GPIO_IN_REG = 0x6000403c;
export const RISCV_SYSTIMER_LO = 0x60023000;

export const DEFAULT_RISCV_C3_ASM = `; ESP32-C3 RV32I Bare-Metal Firmware (Direct MMIO Registers)
; Writes UART0 FIFO (0x60000000) & toggles GPIO2 via GPIO_OUT_REG (0x60004004)
.text
main:
  li   s0, 0x60004000      ; GPIO Peripheral Base
  li   s1, 0x60000000      ; UART0 FIFO TX
  li   t0, 4               ; Bitmask (1 << 2) for GPIO2
  sw   t0, 32(s0)          ; GPIO_ENABLE_REG = 0x04

  ; Print "RISC-V C3 OK\\n" to UART0 FIFO
  li   a0, 82              ; 'R'
  sw   a0, 0(s1)
  li   a0, 86              ; 'V'
  sw   a0, 0(s1)
  li   a0, 51              ; '3'
  sw   a0, 0(s1)
  li   a0, 50              ; '2'
  sw   a0, 0(s1)
  li   a0, 32              ; ' '
  sw   a0, 0(s1)
  li   a0, 79              ; 'O'
  sw   a0, 0(s1)
  li   a0, 75              ; 'K'
  sw   a0, 0(s1)
  li   a0, 10              ; '\\n'
  sw   a0, 0(s1)

loop:
  sw   t0, 8(s0)           ; GPIO_OUT_W1TS = (1 << 2) -> LED HIGH
  li   t1, 12000
delay_on:
  addi t1, t1, -1
  bne  t1, zero, delay_on

  sw   t0, 12(s0)          ; GPIO_OUT_W1TC = (1 << 2) -> LED LOW
  li   t1, 12000
delay_off:
  addi t1, t1, -1
  bne  t1, zero, delay_off
  jal  zero, loop
`;

const ABI_REGS: Record<string, number> = {
  zero: 0, x0: 0, ra: 1, x1: 1, sp: 2, x2: 2, gp: 3, x3: 3, tp: 4, x4: 4,
  t0: 5, x5: 5, t1: 6, x6: 6, t2: 7, x7: 7,
  s0: 8, fp: 8, x8: 8, s1: 9, x9: 9,
  a0: 10, x10: 10, a1: 11, x11: 11, a2: 12, x12: 12, a3: 13, x13: 13,
  a4: 14, x14: 14, a5: 15, x15: 15, a6: 16, x16: 16, a7: 17, x17: 17,
  s2: 18, x18: 18, s3: 19, x19: 19, s4: 20, x20: 20, s5: 21, x21: 21,
  s6: 22, x22: 22, s7: 23, x23: 23, s8: 24, x24: 24, s9: 25, x25: 25,
  s10: 26, x26: 26, s11: 27, x27: 27, t3: 28, x28: 28, t4: 29, x29: 29,
  t5: 30, x30: 30, t6: 31, x31: 31,
};

function parseReg(tok: string): number {
  const clean = tok.trim().toLowerCase();
  if (clean in ABI_REGS) return ABI_REGS[clean];
  throw new Error(`RISC-V Assembler: Unknown register '${tok}'`);
}

function parseImm(tok: string): number {
  const s = tok.trim();
  if (s.startsWith('0x') || s.startsWith('0X')) return parseInt(s, 16) | 0;
  if (s.startsWith('-0x') || s.startsWith('-0X')) return -parseInt(s.slice(1), 16) | 0;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10) | 0;
  throw new Error(`RISC-V Assembler: Invalid immediate '${tok}'`);
}

const encR = (f7: number, rs2: number, rs1: number, f3: number, rd: number, op: number) =>
  (((f7 & 0x7f) << 25) | ((rs2 & 31) << 20) | ((rs1 & 31) << 15) | ((f3 & 7) << 12) | ((rd & 31) << 7) | (op & 0x7f)) >>> 0;
const encI = (imm: number, rs1: number, f3: number, rd: number, op: number) =>
  (((imm & 0xfff) << 20) | ((rs1 & 31) << 15) | ((f3 & 7) << 12) | ((rd & 31) << 7) | (op & 0x7f)) >>> 0;
const encS = (imm: number, rs2: number, rs1: number, f3: number, op: number) =>
  ((((imm >> 5) & 0x7f) << 25) | ((rs2 & 31) << 20) | ((rs1 & 31) << 15) | ((f3 & 7) << 12) | ((imm & 0x1f) << 7) | (op & 0x7f)) >>> 0;
const encB = (imm: number, rs2: number, rs1: number, f3: number, op: number) => {
  const b12 = (imm >> 12) & 1;
  const b10_5 = (imm >> 5) & 0x3f;
  const b4_1 = (imm >> 1) & 0xf;
  const b11 = (imm >> 11) & 1;
  return ((b12 << 31) | (b10_5 << 25) | ((rs2 & 31) << 20) | ((rs1 & 31) << 15) | ((f3 & 7) << 12) | (b4_1 << 8) | (b11 << 7) | (op & 0x7f)) >>> 0;
};
const encU = (imm20: number, rd: number, op: number) =>
  (((imm20 & 0xfffff) << 12) | ((rd & 31) << 7) | (op & 0x7f)) >>> 0;
const encJ = (imm: number, rd: number, op: number) => {
  const b20 = (imm >> 20) & 1;
  const b10_1 = (imm >> 1) & 0x3ff;
  const b11 = (imm >> 11) & 1;
  const b19_12 = (imm >> 12) & 0xff;
  return ((b20 << 31) | (b10_1 << 21) | (b11 << 20) | (b19_12 << 12) | ((rd & 31) << 7) | (op & 0x7f)) >>> 0;
};

/**
 * Parses either Intel HEX (`:LLAAAATT...`), raw 32-bit hex lines (`0x...`),
 * OR RV32IM Assembly source into flat little-endian bytes for Flash `0x42000000`.
 */
export function assembleOrParseRiscvFirmware(source: string): Uint8Array {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const trimmedNonEmpty = lines.map((l) => l.trim()).filter((l) => l.length > 0 && !l.startsWith(';') && !l.startsWith('//') && !l.startsWith('#'));

  // 1. Intel HEX support
  if (trimmedNonEmpty.length > 0 && trimmedNonEmpty.every((l) => l.startsWith(':'))) {
    const bytes: number[] = [];
    for (const line of trimmedNonEmpty) {
      const byteCount = parseInt(line.slice(1, 3), 16);
      const recType = parseInt(line.slice(7, 9), 16);
      if (recType === 0x00) {
        for (let i = 0; i < byteCount; i++) {
          bytes.push(parseInt(line.slice(9 + i * 2, 11 + i * 2), 16));
        }
      }
    }
    return new Uint8Array(bytes);
  }

  // 2. Raw 32-bit hex words (`0x00400293` / `0x600042b7`)
  if (trimmedNonEmpty.length > 0 && trimmedNonEmpty.every((l) => /^(0x)?[0-9a-fA-F]{4,8}$/.test(l))) {
    const buf: number[] = [];
    for (const w of trimmedNonEmpty) {
      const clean = w.replace(/^0x/i, '');
      const val = parseInt(clean, 16) >>> 0;
      if (clean.length <= 4) {
        buf.push(val & 0xff, (val >> 8) & 0xff);
      } else {
        buf.push(val & 0xff, (val >> 8) & 0xff, (val >> 16) & 0xff, (val >> 24) & 0xff);
      }
    }
    return new Uint8Array(buf);
  }

  // 3. Two-pass RV32IM Assembler
  interface AsmItem {
    pc: number;
    op: string;
    args: string[];
  }
  const labels = new Map<string, number>();
  const items: AsmItem[] = [];
  let pc = RISCV_FLASH_BASE;

  for (const raw of lines) {
    const clean = raw.replace(/;.*$/, '').replace(/\/\/.*$/, '').replace(/#.*$/, '').trim();
    if (!clean || clean.startsWith('.text') || clean.startsWith('.globl') || clean.startsWith('.global')) continue;
    let rest = clean;
    while (true) {
      const lm = /^([A-Za-z_.$][\w.$]*):\s*(.*)$/.exec(rest);
      if (!lm) break;
      labels.set(lm[1], pc);
      rest = lm[2].trim();
    }
    if (!rest) continue;

    const spIdx = rest.search(/\s/);
    const op = (spIdx < 0 ? rest : rest.slice(0, spIdx)).toLowerCase();
    const argStr = spIdx < 0 ? '' : rest.slice(spIdx + 1).trim();
    const args = argStr ? argStr.split(',').map((a) => a.trim()) : [];

    // Pseudo-op `li rd, imm` may expand to LUI + ADDI (8 bytes) when outside signed 12-bit
    let size = 4;
    if (op === 'li' && args.length === 2) {
      const val = parseImm(args[1]);
      if (val < -2048 || val > 2047) {
        size = (val & 0xfff) === 0 ? 4 : 8;
      }
    }
    items.push({ pc, op, args });
    pc += size;
  }

  const words: number[] = [];
  const resolveTarget = (tok: string, curPc: number): number => {
    if (labels.has(tok)) return (labels.get(tok)! - curPc) | 0;
    return parseImm(tok);
  };

  for (const it of items) {
    const { op, args } = it;
    if (op === 'nop') {
      words.push(encI(0, 0, 0, 0, 0x13));
    } else if (op === 'ebreak') {
      words.push(0x00100073);
    } else if (op === 'li') {
      const rd = parseReg(args[0]);
      const val = parseImm(args[1]);
      if (val >= -2048 && val <= 2047) {
        words.push(encI(val, 0, 0, rd, 0x13));
      } else {
        const lo = (val << 20) >> 20;
        const hi = ((val - lo) >> 12) & 0xfffff;
        words.push(encU(hi, rd, 0x37));
        if (lo !== 0) words.push(encI(lo, rd, 0, rd, 0x13));
      }
    } else if (op === 'mv') {
      words.push(encI(0, parseReg(args[1]), 0, parseReg(args[0]), 0x13));
    } else if (op === 'lui') {
      words.push(encU(parseImm(args[1]), parseReg(args[0]), 0x37));
    } else if (op === 'auipc') {
      words.push(encU(parseImm(args[1]), parseReg(args[0]), 0x17));
    } else if (op === 'j') {
      words.push(encJ(resolveTarget(args[0], it.pc), 0, 0x6f));
    } else if (op === 'jal') {
      const rd = args.length === 1 ? 1 : parseReg(args[0]);
      const target = args.length === 1 ? args[0] : args[1];
      words.push(encJ(resolveTarget(target, it.pc), rd, 0x6f));
    } else if (op === 'ret') {
      words.push(encI(0, 1, 0, 0, 0x67));
    } else if (op === 'jalr') {
      words.push(encI(parseImm(args[2] ?? '0'), parseReg(args[1]), 0, parseReg(args[0]), 0x67));
    } else if (['addi', 'slti', 'sltiu', 'xori', 'ori', 'andi', 'slli', 'srli', 'srai'].includes(op)) {
      const f3Map: Record<string, number> = {
        addi: 0, slli: 1, slti: 2, sltiu: 3, xori: 4, srli: 5, srai: 5, ori: 6, andi: 7,
      };
      let imm = parseImm(args[2]);
      if (op === 'srai') imm = (imm & 0x1f) | 0x400;
      words.push(encI(imm, parseReg(args[1]), f3Map[op], parseReg(args[0]), 0x13));
    } else if (['add', 'sub', 'sll', 'slt', 'sltu', 'xor', 'srl', 'sra', 'or', 'and', 'mul', 'div', 'rem'].includes(op)) {
      const f3Map: Record<string, number> = {
        add: 0, sub: 0, mul: 0, sll: 1, slt: 2, sltu: 3, xor: 4, div: 4, srl: 5, sra: 5, or: 6, rem: 6, and: 7,
      };
      const f7 = op === 'sub' || op === 'sra' ? 0x20 : ['mul', 'div', 'rem'].includes(op) ? 0x01 : 0x00;
      words.push(encR(f7, parseReg(args[2]), parseReg(args[1]), f3Map[op], parseReg(args[0]), 0x33));
    } else if (['lb', 'lh', 'lw', 'lbu', 'lhu'].includes(op)) {
      const m = /^(-?(?:0x)?[\da-fA-F]+)\(([^)]+)\)$/.exec(args[1]);
      if (!m) throw new Error(`Invalid memory operand '${args[1]}'`);
      const f3Map: Record<string, number> = { lb: 0, lh: 1, lw: 2, lbu: 4, lhu: 5 };
      words.push(encI(parseImm(m[1]), parseReg(m[2]), f3Map[op], parseReg(args[0]), 0x03));
    } else if (['sb', 'sh', 'sw'].includes(op)) {
      const m = /^(-?(?:0x)?[\da-fA-F]+)\(([^)]+)\)$/.exec(args[1]);
      if (!m) throw new Error(`Invalid memory operand '${args[1]}'`);
      const f3Map: Record<string, number> = { sb: 0, sh: 1, sw: 2 };
      words.push(encS(parseImm(m[1]), parseReg(args[0]), parseReg(m[2]), f3Map[op], 0x23));
    } else if (['beq', 'bne', 'blt', 'bge', 'bltu', 'bgeu'].includes(op)) {
      const f3Map: Record<string, number> = { beq: 0, bne: 1, blt: 4, bge: 5, bltu: 6, bgeu: 7 };
      words.push(encB(resolveTarget(args[2], it.pc), parseReg(args[1]), parseReg(args[0]), f3Map[op], 0x63));
    } else {
      throw new Error(`RISC-V Assembler: Unsupported instruction '${op}'`);
    }
  }

  const bytes = new Uint8Array(words.length * 4);
  const dv = new DataView(bytes.buffer);
  words.forEach((w, idx) => dv.setUint32(idx * 4, w, true));
  return bytes;
}

export interface RiscvRuntime {
  regs: Int32Array;
  pc: number;
  flash: Uint8Array;
  sram: Uint8Array;
  gpioOut: number;
  gpioEnable: number;
  cycleCount: number;
  lastInstrHex: string;
  halted: boolean;
  error: string | null;
  uartLineBuffer: string;
  serialLogs: SerialLogEntry[];
  serialCounter: number;
  pins: Record<number, PinRuntimeState>;
  electrical: ElectricalTelemetry;
  netlist: CircuitNetlist;
  hardwareWarnings: string[];
  boardPresent: boolean;
  burnedIds: Set<string>;
  elapsedMs: number;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  envInputs: EnvironmentInputs;
}

function createDefaultPins(): Record<number, PinRuntimeState> {
  const pins: Record<number, PinRuntimeState> = {};
  const validGpios = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 18, 19, 20, 21, 22, 25, 26, 27, 32, 33, 34, 35];
  for (const g of validGpios) {
    pins[g] = { gpio: g, mode: 'UNSET', digital: 0, pwmDuty: 0, toneFreq: 0 };
  }
  return pins;
}

export function createRiscvRuntime(
  source: string,
  components: PlacedComponent[],
  envInputs: EnvironmentInputs,
  extraWires: WireConnection[] = [],
  boardPresent = true,
): RiscvRuntime {
  const image = assembleOrParseRiscvFirmware(source);
  const flash = new Uint8Array(65536);
  flash.set(image.subarray(0, flash.length));
  const sram = new Uint8Array(65536);
  const regs = new Int32Array(32);
  regs[2] = (RISCV_SRAM_BASE + 0xf000) | 0; // sp

  const pins = createDefaultPins();
  const burnedIds = new Set<string>();
  const bus = evaluateHardwareBus({
    boardPresent,
    components,
    extraWires,
    pins,
    envInputs,
    prevBurnedIds: burnedIds,
  });

  return {
    regs,
    pc: RISCV_FLASH_BASE,
    flash,
    sram,
    gpioOut: 0,
    gpioEnable: 0,
    cycleCount: 0,
    lastInstrHex: '00000000',
    halted: bus.electrical.shortCircuit,
    error: bus.electrical.shortCircuit ? bus.electrical.faultMessage : null,
    uartLineBuffer: '',
    serialLogs: [],
    serialCounter: 1,
    pins,
    electrical: bus.electrical,
    netlist: bus.netlist,
    hardwareWarnings: bus.hardwareWarnings,
    boardPresent,
    burnedIds,
    elapsedMs: 0,
    components,
    extraWires,
    envInputs,
  };
}

function syncGpioPinsFromRegs(rt: RiscvRuntime) {
  for (let g = 0; g < 32; g++) {
    if (!rt.pins[g]) continue;
    const enabled = ((rt.gpioEnable >>> g) & 1) === 1;
    const out = ((rt.gpioOut >>> g) & 1) as 0 | 1;
    rt.pins[g].mode = enabled ? 'OUTPUT' : 'INPUT';
    rt.pins[g].digital = out;
    rt.pins[g].pwmDuty = out ? 255 : 0;
  }
}

function readU8(rt: RiscvRuntime, addr: number): number {
  const u = addr >>> 0;
  if (u >= RISCV_FLASH_BASE && u < RISCV_FLASH_BASE + rt.flash.length) {
    return rt.flash[u - RISCV_FLASH_BASE];
  }
  if (u >= RISCV_SRAM_BASE && u < RISCV_SRAM_BASE + rt.sram.length) {
    return rt.sram[u - RISCV_SRAM_BASE];
  }
  return 0;
}

function readU16(rt: RiscvRuntime, addr: number): number {
  return readU8(rt, addr) | (readU8(rt, addr + 1) << 8);
}

function readU32(rt: RiscvRuntime, addr: number): number {
  const u = addr >>> 0;
  if (u === RISCV_GPIO_OUT_REG) return rt.gpioOut >>> 0;
  if (u === RISCV_GPIO_ENABLE_REG) return rt.gpioEnable >>> 0;
  if (u === RISCV_GPIO_IN_REG) return rt.gpioOut >>> 0;
  if (u === RISCV_SYSTIMER_LO) return Math.round(rt.elapsedMs * 1000) >>> 0;
  return (
    readU8(rt, u) |
    (readU8(rt, u + 1) << 8) |
    (readU8(rt, u + 2) << 16) |
    (readU8(rt, u + 3) << 24)
  ) >>> 0;
}

function writeU8(rt: RiscvRuntime, addr: number, val: number) {
  const u = addr >>> 0;
  if (u >= RISCV_SRAM_BASE && u < RISCV_SRAM_BASE + rt.sram.length) {
    rt.sram[u - RISCV_SRAM_BASE] = val & 0xff;
  } else if (u === RISCV_UART0_FIFO) {
    const ch = String.fromCharCode(val & 0xff);
    if (ch === '\n') {
      rt.serialLogs.push({ id: rt.serialCounter++, timeMs: Math.round(rt.elapsedMs), text: rt.uartLineBuffer });
      if (rt.serialLogs.length > 80) rt.serialLogs.shift();
      rt.uartLineBuffer = '';
    } else if (ch !== '\r') {
      rt.uartLineBuffer += ch;
    }
  }
}

function writeU32(rt: RiscvRuntime, addr: number, val: number) {
  const u = addr >>> 0;
  const v = val >>> 0;
  if (u >= RISCV_SRAM_BASE && u + 3 < RISCV_SRAM_BASE + rt.sram.length) {
    const o = u - RISCV_SRAM_BASE;
    rt.sram[o] = v & 0xff;
    rt.sram[o + 1] = (v >> 8) & 0xff;
    rt.sram[o + 2] = (v >> 16) & 0xff;
    rt.sram[o + 3] = (v >> 24) & 0xff;
    return;
  }
  if (u === RISCV_UART0_FIFO) {
    writeU8(rt, u, v & 0xff);
    return;
  }
  if (u === RISCV_GPIO_OUT_REG) {
    rt.gpioOut = v;
    syncGpioPinsFromRegs(rt);
  } else if (u === RISCV_GPIO_OUT_W1TS) {
    rt.gpioOut = (rt.gpioOut | v) >>> 0;
    syncGpioPinsFromRegs(rt);
  } else if (u === RISCV_GPIO_OUT_W1TC) {
    rt.gpioOut = (rt.gpioOut & ~v) >>> 0;
    syncGpioPinsFromRegs(rt);
  } else if (u === RISCV_GPIO_ENABLE_REG) {
    rt.gpioEnable = v;
    syncGpioPinsFromRegs(rt);
  } else if (u === RISCV_GPIO_ENABLE_W1TS) {
    rt.gpioEnable = (rt.gpioEnable | v) >>> 0;
    syncGpioPinsFromRegs(rt);
  } else if (u === RISCV_GPIO_ENABLE_W1TC) {
    rt.gpioEnable = (rt.gpioEnable & ~v) >>> 0;
    syncGpioPinsFromRegs(rt);
  }
}

function sext(val: number, bits: number): number {
  const shift = 32 - bits;
  return (val << shift) >> shift;
}

export function stepRiscvInstruction(rt: RiscvRuntime): void {
  if (rt.halted) return;
  const lo16 = readU16(rt, rt.pc);
  // RV32C 16-bit compressed instruction check
  if ((lo16 & 0b11) !== 0b11) {
    rt.lastInstrHex = lo16.toString(16).padStart(4, '0');
    execCompressed16(rt, lo16);
    rt.regs[0] = 0;
    rt.cycleCount++;
    return;
  }

  const instr = readU32(rt, rt.pc);
  rt.lastInstrHex = instr.toString(16).padStart(8, '0');
  if (instr === 0 || instr === 0x00100073) {
    rt.halted = true;
    return;
  }

  const op = instr & 0x7f;
  const rd = (instr >>> 7) & 0x1f;
  const f3 = (instr >>> 12) & 0x7;
  const rs1 = (instr >>> 15) & 0x1f;
  const rs2 = (instr >>> 20) & 0x1f;
  const f7 = (instr >>> 25) & 0x7f;
  let nextPc = (rt.pc + 4) >>> 0;

  switch (op) {
    case 0x37: // LUI
      rt.regs[rd] = (instr & 0xfffff000) | 0;
      break;
    case 0x17: // AUIPC
      rt.regs[rd] = (rt.pc + ((instr & 0xfffff000) | 0)) | 0;
      break;
    case 0x6f: { // JAL
      const imm20 = ((instr >>> 31) & 1) << 20;
      const imm10_1 = ((instr >>> 21) & 0x3ff) << 1;
      const imm11 = ((instr >>> 20) & 1) << 11;
      const imm19_12 = ((instr >>> 12) & 0xff) << 12;
      const off = sext(imm20 | imm19_12 | imm11 | imm10_1, 21);
      rt.regs[rd] = nextPc | 0;
      nextPc = (rt.pc + off) >>> 0;
      break;
    }
    case 0x67: { // JALR
      const off = sext(instr >>> 20, 12);
      const t = ((rt.regs[rs1] + off) & ~1) >>> 0;
      rt.regs[rd] = nextPc | 0;
      nextPc = t;
      break;
    }
    case 0x63: { // Branches
      const off = sext(
        (((instr >>> 31) & 1) << 12) |
          (((instr >>> 7) & 1) << 11) |
          (((instr >>> 25) & 0x3f) << 5) |
          (((instr >>> 8) & 0xf) << 1),
        13,
      );
      const a = rt.regs[rs1];
      const b = rt.regs[rs2];
      let take = false;
      if (f3 === 0) take = a === b;
      else if (f3 === 1) take = a !== b;
      else if (f3 === 4) take = a < b;
      else if (f3 === 5) take = a >= b;
      else if (f3 === 6) take = (a >>> 0) < (b >>> 0);
      else if (f3 === 7) take = (a >>> 0) >= (b >>> 0);
      if (take) nextPc = (rt.pc + off) >>> 0;
      break;
    }
    case 0x03: { // Loads
      const addr = (rt.regs[rs1] + sext(instr >>> 20, 12)) >>> 0;
      if (f3 === 0) rt.regs[rd] = sext(readU8(rt, addr), 8);
      else if (f3 === 1) rt.regs[rd] = sext(readU16(rt, addr), 16);
      else if (f3 === 2) rt.regs[rd] = readU32(rt, addr) | 0;
      else if (f3 === 4) rt.regs[rd] = readU8(rt, addr);
      else if (f3 === 5) rt.regs[rd] = readU16(rt, addr);
      break;
    }
    case 0x23: { // Stores
      const off = sext((((instr >>> 25) & 0x7f) << 5) | ((instr >>> 7) & 0x1f), 12);
      const addr = (rt.regs[rs1] + off) >>> 0;
      const v = rt.regs[rs2];
      if (f3 === 0) writeU8(rt, addr, v & 0xff);
      else if (f3 === 1) {
        writeU8(rt, addr, v & 0xff);
        writeU8(rt, addr + 1, (v >> 8) & 0xff);
      } else if (f3 === 2) writeU32(rt, addr, v);
      break;
    }
    case 0x13: { // OP-IMM
      const imm = sext(instr >>> 20, 12);
      const shamt = rs2;
      const a = rt.regs[rs1];
      if (f3 === 0) rt.regs[rd] = (a + imm) | 0;
      else if (f3 === 1) rt.regs[rd] = a << shamt;
      else if (f3 === 2) rt.regs[rd] = a < imm ? 1 : 0;
      else if (f3 === 3) rt.regs[rd] = (a >>> 0) < (imm >>> 0) ? 1 : 0;
      else if (f3 === 4) rt.regs[rd] = a ^ imm;
      else if (f3 === 5) rt.regs[rd] = f7 & 0x20 ? a >> shamt : (a >>> shamt) | 0;
      else if (f3 === 6) rt.regs[rd] = a | imm;
      else if (f3 === 7) rt.regs[rd] = a & imm;
      break;
    }
    case 0x33: { // OP & RV32M
      const a = rt.regs[rs1];
      const b = rt.regs[rs2];
      if (f7 === 0x01) {
        if (f3 === 0) rt.regs[rd] = Math.imul(a, b);
        else if (f3 === 4) rt.regs[rd] = b === 0 ? -1 : (a / b) | 0;
        else if (f3 === 5) rt.regs[rd] = b === 0 ? -1 : ((a >>> 0) / (b >>> 0)) | 0;
        else if (f3 === 6) rt.regs[rd] = b === 0 ? a : (a % b) | 0;
        else if (f3 === 7) rt.regs[rd] = b === 0 ? a : ((a >>> 0) % (b >>> 0)) | 0;
      } else {
        if (f3 === 0) rt.regs[rd] = f7 === 0x20 ? (a - b) | 0 : (a + b) | 0;
        else if (f3 === 1) rt.regs[rd] = a << (b & 0x1f);
        else if (f3 === 2) rt.regs[rd] = a < b ? 1 : 0;
        else if (f3 === 3) rt.regs[rd] = (a >>> 0) < (b >>> 0) ? 1 : 0;
        else if (f3 === 4) rt.regs[rd] = a ^ b;
        else if (f3 === 5) rt.regs[rd] = f7 === 0x20 ? a >> (b & 0x1f) : (a >>> (b & 0x1f)) | 0;
        else if (f3 === 6) rt.regs[rd] = a | b;
        else if (f3 === 7) rt.regs[rd] = a & b;
      }
      break;
    }
  }
  rt.regs[0] = 0;
  rt.pc = nextPc;
  rt.cycleCount++;
}

function execCompressed16(rt: RiscvRuntime, c: number) {
  const q = c & 0b11;
  const f3 = (c >>> 13) & 0x7;
  const rd = (c >>> 7) & 0x1f;
  const rdp = 8 + ((c >>> 2) & 0x7);
  const rs1p = 8 + ((c >>> 7) & 0x7);
  let nextPc = (rt.pc + 2) >>> 0;

  if (q === 0 && f3 === 2) { // C.LW
    const off = (((c >>> 6) & 1) << 2) | (((c >>> 10) & 7) << 3) | (((c >>> 5) & 1) << 6);
    rt.regs[rdp] = readU32(rt, (rt.regs[rs1p] + off) >>> 0) | 0;
  } else if (q === 0 && f3 === 6) { // C.SW
    const off = (((c >>> 6) & 1) << 2) | (((c >>> 10) & 7) << 3) | (((c >>> 5) & 1) << 6);
    writeU32(rt, (rt.regs[rs1p] + off) >>> 0, rt.regs[rdp]);
  } else if (q === 1 && f3 === 0 && rd !== 0) { // C.ADDI
    const imm = sext((((c >>> 12) & 1) << 5) | ((c >>> 2) & 0x1f), 6);
    rt.regs[rd] = (rt.regs[rd] + imm) | 0;
  } else if (q === 1 && f3 === 2 && rd !== 0) { // C.LI
    const imm = sext((((c >>> 12) & 1) << 5) | ((c >>> 2) & 0x1f), 6);
    rt.regs[rd] = imm;
  } else if (q === 1 && f3 === 5) { // C.J
    const jImm = sext(
      (((c >>> 12) & 1) << 11) |
        (((c >>> 8) & 1) << 10) |
        (((c >>> 9) & 3) << 8) |
        (((c >>> 6) & 1) << 7) |
        (((c >>> 7) & 1) << 6) |
        (((c >>> 2) & 1) << 5) |
        (((c >>> 11) & 1) << 4) |
        (((c >>> 3) & 7) << 1),
      12,
    );
    nextPc = (rt.pc + jImm) >>> 0;
  } else if (q === 2 && f3 === 4) { // C.MV / C.ADD / C.JR
    const rs2 = (c >>> 2) & 0x1f;
    const bit12 = (c >>> 12) & 1;
    if (bit12 === 0 && rs2 === 0 && rd !== 0) nextPc = rt.regs[rd] >>> 0;
    else if (bit12 === 0 && rs2 !== 0) rt.regs[rd] = rt.regs[rs2];
    else if (bit12 === 1 && rs2 !== 0) rt.regs[rd] = (rt.regs[rd] + rt.regs[rs2]) | 0;
  }
  rt.pc = nextPc;
}

export function stepRiscvSimulation(
  rt: RiscvRuntime,
  dtMs: number,
  envInputs?: EnvironmentInputs,
): SimulationState {
  if (envInputs) rt.envInputs = envInputs;
  rt.elapsedMs += dtMs;

  if (!rt.halted && !rt.error) {
    // Execute cycles proportional to elapsed dt (~240k instr/sec virtual clock)
    const steps = Math.max(100, Math.min(25000, Math.round(dtMs * 240)));
    for (let i = 0; i < steps && !rt.halted; i++) {
      stepRiscvInstruction(rt);
    }
  }

  const bus = evaluateHardwareBus({
    boardPresent: rt.boardPresent,
    components: rt.components,
    extraWires: rt.extraWires,
    pins: rt.pins,
    envInputs: rt.envInputs,
    prevBurnedIds: rt.burnedIds,
  });
  for (const [id, st] of Object.entries(bus.electrical.components)) {
    if (st.burned) rt.burnedIds.add(id);
  }
  rt.netlist = bus.netlist;
  rt.hardwareWarnings = bus.hardwareWarnings;
  rt.electrical = bus.electrical;
  if (bus.electrical.shortCircuit) {
    rt.halted = true;
    rt.error = bus.electrical.faultMessage ?? 'Electrical short circuit';
  }

  const pinsCopy: Record<number, PinRuntimeState> = {};
  for (const [k, v] of Object.entries(rt.pins)) pinsCopy[Number(k)] = { ...v };

  const riscv: RiscvTelemetry = {
    pc: rt.pc >>> 0,
    cycleCount: rt.cycleCount,
    regs: Array.from(rt.regs, (r) => r >>> 0),
    gpioOut: rt.gpioOut >>> 0,
    gpioEnable: rt.gpioEnable >>> 0,
    halted: rt.halted,
    lastInstrHex: rt.lastInstrHex,
  };

  return {
    running: !rt.halted && !rt.error,
    elapsedMs: Math.round(rt.elapsedMs),
    pins: pinsCopy,
    serialLogs: [...rt.serialLogs],
    oledCommands: [],
    lcdLines: ['', ''],
    servoAngles: {},
    neopixelColors: {},
    buzzerFreq: 0,
    hardwareWarnings: [...rt.hardwareWarnings],
    engineMode: 'riscv_c3',
    electrical: rt.electrical,
    riscv,
    error: rt.error,
  };
}
