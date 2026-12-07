import { isResistorPart } from './circuitMna';
import type { CircuitNetlist } from './circuitNetlist';
import { evaluateHardwareBus } from './hardwareBus';
import { getRotatedUpNormal, getEffectiveRotXDeg, getEffectiveRotZDeg, resolveEffectiveGpio } from './layoutPhysics';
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

// ---------------------------------------------------------------------------
// Cooperative MicroPython Runtime (100% Browser / Worker, Zero External CDN)
// Supports: machine (Pin, PWM, ADC, I2C), time (sleep, sleep_ms, ticks_ms),
// neopixel, ssd1306, loops, functions, f-strings, lists, dicts, conditionals.
// Connected directly to MNA Electrical Solver & Protocol-level I2C Bus.
// ---------------------------------------------------------------------------

export const DEFAULT_MICROPYTHON_CODE = `# ESP32 MicroPython Demo (machine.Pin + PWM + ADC + I2C)
from machine import Pin, I2C, ADC
import time

led = Pin(2, Pin.OUT)
i2c = I2C(0, scl=Pin(22), sda=Pin(21))
print("MicroPython I2C Scan:", [hex(a) for a in i2c.scan()])

while True:
    led.on()
    print("GPIO2 HIGH · ticks_ms =", time.ticks_ms())
    time.sleep_ms(500)
    led.off()
    print("GPIO2 LOW  · ticks_ms =", time.ticks_ms())
    time.sleep_ms(500)
`;

interface PyLine {
  indent: number;
  text: string;
  lineNo: number;
}

type PyStmt =
  | { kind: 'pass' }
  | { kind: 'break' }
  | { kind: 'continue' }
  | { kind: 'return'; expr?: string }
  | { kind: 'import'; text: string }
  | { kind: 'assign'; target: string; op: string; expr: string; lineNo: number }
  | { kind: 'expr'; expr: string; lineNo: number }
  | { kind: 'if'; branches: Array<{ test: string | null; body: PyStmt[] }>; lineNo: number }
  | { kind: 'while'; test: string; body: PyStmt[]; lineNo: number }
  | { kind: 'for'; varName: string; iterExpr: string; body: PyStmt[]; lineNo: number }
  | { kind: 'def'; name: string; params: string[]; body: PyStmt[]; lineNo: number };

function stripPyComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === "'" && !inDouble) inSingle = !inSingle;
    else if (c === '"' && !inSingle) inDouble = !inDouble;
    else if (c === '#' && !inSingle && !inDouble) {
      return line.slice(0, i);
    }
  }
  return line;
}

function preprocessPyLines(code: string): PyLine[] {
  const raw = code.replace(/\r\n/g, '\n').split('\n');
  const out: PyLine[] = [];
  for (let i = 0; i < raw.length; i++) {
    const cleaned = stripPyComment(raw[i]).replace(/\t/g, '    ');
    if (!cleaned.trim()) continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    out.push({ indent, text: cleaned.trim(), lineNo: i + 1 });
  }
  return out;
}

function splitTopLevel(str: string, sep: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inS = false;
  let inD = false;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (depth === 0 && str.startsWith(sep, i)) {
        parts.push(str.slice(start, i).trim());
        i += sep.length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(str.slice(start).trim());
  return parts.filter((p) => p.length > 0);
}

function parsePyBlock(lines: PyLine[], idxRef: { i: number }, minIndent: number): PyStmt[] {
  const stmts: PyStmt[] = [];
  while (idxRef.i < lines.length) {
    const cur = lines[idxRef.i];
    if (cur.indent < minIndent) break;
    if (cur.indent > minIndent && stmts.length === 0) {
      minIndent = cur.indent;
    }
    if (cur.indent > minIndent) {
      throw new Error(`IndentationError on line ${cur.lineNo}`);
    }

    const t = cur.text;
    idxRef.i++;

    if (t === 'pass') {
      stmts.push({ kind: 'pass' });
      continue;
    }
    if (t === 'break') {
      stmts.push({ kind: 'break' });
      continue;
    }
    if (t === 'continue') {
      stmts.push({ kind: 'continue' });
      continue;
    }
    if (t === 'return' || t.startsWith('return ')) {
      stmts.push({ kind: 'return', expr: t.slice(6).trim() || undefined });
      continue;
    }
    if (t.startsWith('import ') || t.startsWith('from ')) {
      stmts.push({ kind: 'import', text: t });
      continue;
    }
    if (t.startsWith('def ') && t.endsWith(':')) {
      const m = /^def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*:$/.exec(t);
      if (!m) throw new Error(`SyntaxError on line ${cur.lineNo}: invalid def`);
      const params = splitTopLevel(m[2], ',').map((p) => p.split('=')[0].trim());
      const nextLine = lines[idxRef.i];
      if (!nextLine || nextLine.indent <= cur.indent) {
        throw new Error(`IndentationError after def on line ${cur.lineNo}`);
      }
      const body = parsePyBlock(lines, idxRef, nextLine.indent);
      stmts.push({ kind: 'def', name: m[1], params, body, lineNo: cur.lineNo });
      continue;
    }
    if (t.startsWith('while ') && t.endsWith(':')) {
      const test = t.slice(6, -1).trim();
      const nextLine = lines[idxRef.i];
      if (!nextLine || nextLine.indent <= cur.indent) {
        throw new Error(`IndentationError after while on line ${cur.lineNo}`);
      }
      const body = parsePyBlock(lines, idxRef, nextLine.indent);
      stmts.push({ kind: 'while', test, body, lineNo: cur.lineNo });
      continue;
    }
    if (t.startsWith('for ') && t.endsWith(':')) {
      const m = /^for\s+([A-Za-z_]\w*)\s+in\s+(.+):$/.exec(t);
      if (!m) throw new Error(`SyntaxError on line ${cur.lineNo}: invalid for loop`);
      const nextLine = lines[idxRef.i];
      if (!nextLine || nextLine.indent <= cur.indent) {
        throw new Error(`IndentationError after for on line ${cur.lineNo}`);
      }
      const body = parsePyBlock(lines, idxRef, nextLine.indent);
      stmts.push({ kind: 'for', varName: m[1], iterExpr: m[2].trim(), body, lineNo: cur.lineNo });
      continue;
    }
    if (t.startsWith('if ') && t.endsWith(':')) {
      const branches: Array<{ test: string | null; body: PyStmt[] }> = [];
      const firstNext = lines[idxRef.i];
      if (!firstNext || firstNext.indent <= cur.indent) {
        throw new Error(`IndentationError after if on line ${cur.lineNo}`);
      }
      branches.push({
        test: t.slice(3, -1).trim(),
        body: parsePyBlock(lines, idxRef, firstNext.indent),
      });
      while (idxRef.i < lines.length && lines[idxRef.i].indent === cur.indent) {
        const nt = lines[idxRef.i].text;
        if (nt.startsWith('elif ') && nt.endsWith(':')) {
          const ln = lines[idxRef.i].lineNo;
          idxRef.i++;
          const bn = lines[idxRef.i];
          if (!bn || bn.indent <= cur.indent) throw new Error(`IndentationError on line ${ln}`);
          branches.push({ test: nt.slice(5, -1).trim(), body: parsePyBlock(lines, idxRef, bn.indent) });
        } else if (nt === 'else:') {
          const ln = lines[idxRef.i].lineNo;
          idxRef.i++;
          const bn = lines[idxRef.i];
          if (!bn || bn.indent <= cur.indent) throw new Error(`IndentationError on line ${ln}`);
          branches.push({ test: null, body: parsePyBlock(lines, idxRef, bn.indent) });
          break;
        } else {
          break;
        }
      }
      stmts.push({ kind: 'if', branches, lineNo: cur.lineNo });
      continue;
    }

    // Augmented or plain assignment at top level
    const augMatch = findTopLevelAssignment(t);
    if (augMatch) {
      stmts.push({
        kind: 'assign',
        target: augMatch.target,
        op: augMatch.op,
        expr: augMatch.expr,
        lineNo: cur.lineNo,
      });
      continue;
    }

    stmts.push({ kind: 'expr', expr: t, lineNo: cur.lineNo });
  }
  return stmts;
}

function findTopLevelAssignment(
  t: string,
): { target: string; op: string; expr: string } | null {
  let depth = 0;
  let inS = false;
  let inD = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (depth === 0) {
        for (const op of ['+=', '-=', '*=', '/=']) {
          if (t.startsWith(op, i)) {
            return {
              target: t.slice(0, i).trim(),
              op,
              expr: t.slice(i + op.length).trim(),
            };
          }
        }
        if (
          c === '=' &&
          t[i - 1] !== '!' &&
          t[i - 1] !== '<' &&
          t[i - 1] !== '>' &&
          t[i - 1] !== '=' &&
          t[i + 1] !== '='
        ) {
          return {
            target: t.slice(0, i).trim(),
            op: '=',
            expr: t.slice(i + 1).trim(),
          };
        }
      }
    }
  }
  return null;
}

function createDefaultPins(): Record<number, PinRuntimeState> {
  const pins: Record<number, PinRuntimeState> = {};
  const validGpios = [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 39];
  for (const g of validGpios) {
    pins[g] = { gpio: g, mode: 'UNSET', digital: 0, pwmDuty: 0, toneFreq: 0 };
  }
  return pins;
}

interface PyFrame {
  stmts: PyStmt[];
  idx: number;
  kind: 'block' | 'while' | 'for';
  test?: string;
  forVar?: string;
  forItems?: any[];
  forIdx?: number;
  scope: Map<string, any>;
}

export interface MicroPythonRuntime {
  stmts: PyStmt[];
  globals: Map<string, any>;
  defs: Map<string, Extract<PyStmt, { kind: 'def' }>>;
  stack: PyFrame[];
  pins: Record<number, PinRuntimeState>;
  servoAngles: Record<number, number>;
  neopixelOutput: Record<number, string[]>;
  oledPending: OledCommand[];
  oledDisplay: OledCommand[];
  lcdLines: [string, string];
  serialLogs: SerialLogEntry[];
  serialCounter: number;
  buzzerFreq: number;
  waterLevelPct: number;
  wireSdaPin: number;
  wireSclPin: number;
  burnedIds: Set<string>;
  electrical: ElectricalTelemetry;
  netlist: CircuitNetlist;
  hardwareWarnings: string[];
  boardPresent: boolean;
  elapsedMs: number;
  waitUntilMs: number;
  halted: boolean;
  error: string | null;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  envInputs: EnvironmentInputs;
}

export function createMicroPythonRuntime(
  code: string,
  components: PlacedComponent[],
  envInputs: EnvironmentInputs,
  extraWires: WireConnection[] = [],
  boardPresent = true,
): MicroPythonRuntime {
  const lines = preprocessPyLines(code);
  const idxRef = { i: 0 };
  const stmts = parsePyBlock(lines, idxRef, lines[0]?.indent ?? 0);
  const pins = createDefaultPins();
  const burnedIds = new Set<string>();
  const bus = evaluateHardwareBus({
    boardPresent,
    components,
    extraWires,
    pins,
    envInputs,
    wireSdaPin: 21,
    wireSclPin: 22,
    prevBurnedIds: burnedIds,
  });

  const defs = new Map<string, Extract<PyStmt, { kind: 'def' }>>();
  for (const s of stmts) {
    if (s.kind === 'def') defs.set(s.name, s);
  }

  const globals = new Map<string, any>();
  seedPythonBuiltins(globals);

  return {
    stmts,
    globals,
    defs,
    stack: [{ stmts, idx: 0, kind: 'block', scope: globals }],
    pins,
    servoAngles: {},
    neopixelOutput: {},
    oledPending: [],
    oledDisplay: [],
    lcdLines: ['', ''],
    serialLogs: [],
    serialCounter: 1,
    buzzerFreq: 0,
    waterLevelPct: envInputs.waterLevelPct ?? 25,
    wireSdaPin: 21,
    wireSclPin: 22,
    burnedIds,
    electrical: bus.electrical,
    netlist: bus.netlist,
    hardwareWarnings: bus.hardwareWarnings,
    boardPresent,
    elapsedMs: 0,
    waitUntilMs: 0,
    halted: bus.electrical.shortCircuit,
    error: bus.electrical.shortCircuit ? bus.electrical.faultMessage : null,
    components,
    extraWires,
    envInputs,
  };
}

function seedPythonBuiltins(globals: Map<string, any>) {
  const PinClass = {
    __pyClass: 'Pin',
    IN: 0,
    OUT: 1,
    PULL_UP: 2,
  };
  globals.set('Pin', PinClass);
  globals.set('PWM', { __pyClass: 'PWM' });
  globals.set('ADC', { __pyClass: 'ADC', ATTN_11DB: 3 });
  globals.set('I2C', { __pyClass: 'I2C' });
  globals.set('NeoPixel', { __pyClass: 'NeoPixel' });
  globals.set('SSD1306_I2C', { __pyClass: 'SSD1306_I2C' });
  globals.set('machine', {
    Pin: PinClass,
    PWM: globals.get('PWM'),
    ADC: globals.get('ADC'),
    I2C: globals.get('I2C'),
  });
  globals.set('time', { __pyModule: 'time' });
  globals.set('utime', { __pyModule: 'time' });
  globals.set('neopixel', { NeoPixel: globals.get('NeoPixel') });
  globals.set('ssd1306', { SSD1306_I2C: globals.get('SSD1306_I2C') });
}

function refreshMpElectrical(rt: MicroPythonRuntime) {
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
    rt.halted = true;
    rt.error = bus.electrical.faultMessage ?? 'Electrical short-circuit / overvoltage fault';
  }
}

function pyLookup(rt: MicroPythonRuntime, name: string, scopes: Map<string, any>[]): any {
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i].has(name)) return scopes[i].get(name);
  }
  if (rt.globals.has(name)) return rt.globals.get(name);
  if (name === 'True') return true;
  if (name === 'False') return false;
  if (name === 'None') return null;
  return undefined;
}

function pySetVar(rt: MicroPythonRuntime, name: string, val: any, scopes: Map<string, any>[]) {
  const top = scopes[scopes.length - 1] ?? rt.globals;
  top.set(name, val);
}

function formatPyVal(v: any): string {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (Array.isArray(v)) return `[${v.map((x) => (typeof x === 'string' ? `'${x}'` : formatPyVal(x))).join(', ')}]`;
  return String(v);
}

function evalPyExpr(rt: MicroPythonRuntime, raw: string, scopes: Map<string, any>[]): any {
  const expr = raw.trim();
  if (!expr) return null;

  // List comprehension `[body for var in iter]`
  if (expr.startsWith('[') && expr.endsWith(']')) {
    const inner = expr.slice(1, -1).trim();
    const lcMatch = /^(.+?)\s+for\s+([A-Za-z_]\w*)\s+in\s+(.+)$/.exec(inner);
    if (lcMatch) {
      const iterable = evalPyExpr(rt, lcMatch[3], scopes);
      const items = Array.isArray(iterable) ? iterable : [];
      const out: any[] = [];
      const lcScope = new Map<string, any>();
      for (const item of items) {
        lcScope.set(lcMatch[2], item);
        out.push(evalPyExpr(rt, lcMatch[1], [...scopes, lcScope]));
      }
      return out;
    }
    if (!inner) return [];
    return splitTopLevel(inner, ',').map((el) => evalPyExpr(rt, el, scopes));
  }

  // f-string `f"..."` or `f'...'`
  if ((expr.startsWith('f"') && expr.endsWith('"')) || (expr.startsWith("f'") && expr.endsWith("'"))) {
    const body = expr.slice(2, -1);
    return body.replace(/\{([^}]+)\}/g, (_, innerExpr) =>
      formatPyVal(evalPyExpr(rt, innerExpr, scopes)),
    );
  }

  // String literal
  if (
    (expr.startsWith('"') && expr.endsWith('"') && !expr.slice(1, -1).includes('"')) ||
    (expr.startsWith("'") && expr.endsWith("'") && !expr.slice(1, -1).includes("'"))
  ) {
    return expr.slice(1, -1);
  }

  // Parenthesized expression
  if (expr.startsWith('(') && expr.endsWith(')')) {
    let d = 0;
    let wrapped = true;
    for (let i = 0; i < expr.length - 1; i++) {
      if (expr[i] === '(') d++;
      else if (expr[i] === ')') {
        d--;
        if (d === 0) {
          wrapped = false;
          break;
        }
      }
    }
    if (wrapped) return evalPyExpr(rt, expr.slice(1, -1), scopes);
  }

  // Logical operators (lowest precedence): or, and, not
  const orParts = splitByKeywordOp(expr, 'or');
  if (orParts.length > 1) {
    return orParts.some((p) => Boolean(evalPyExpr(rt, p, scopes)));
  }
  const andParts = splitByKeywordOp(expr, 'and');
  if (andParts.length > 1) {
    return andParts.every((p) => Boolean(evalPyExpr(rt, p, scopes)));
  }
  if (expr.startsWith('not ')) {
    return !evalPyExpr(rt, expr.slice(4), scopes);
  }

  // Comparison operators
  for (const op of ['==', '!=', '<=', '>=', '<', '>']) {
    const idx = findTopLevelOp(expr, op);
    if (idx > 0) {
      const l = evalPyExpr(rt, expr.slice(0, idx), scopes);
      const r = evalPyExpr(rt, expr.slice(idx + op.length), scopes);
      if (op === '==') return l == r;
      if (op === '!=') return l != r;
      if (op === '<=') return Number(l) <= Number(r);
      if (op === '>=') return Number(l) >= Number(r);
      if (op === '<') return Number(l) < Number(r);
      if (op === '>') return Number(l) > Number(r);
    }
  }

  // Additive
  const addIdx = findTopLevelLastOp(expr, ['+', '-']);
  if (addIdx && addIdx.idx > 0) {
    const l = evalPyExpr(rt, expr.slice(0, addIdx.idx), scopes);
    const r = evalPyExpr(rt, expr.slice(addIdx.idx + 1), scopes);
    if (addIdx.op === '+') {
      return typeof l === 'string' || typeof r === 'string' ? `${l}${r}` : Number(l) + Number(r);
    }
    return Number(l) - Number(r);
  }

  // Multiplicative
  const mulIdx = findTopLevelLastOp(expr, ['//', '*', '/', '%']);
  if (mulIdx && mulIdx.idx > 0) {
    const l = evalPyExpr(rt, expr.slice(0, mulIdx.idx), scopes);
    const r = evalPyExpr(rt, expr.slice(mulIdx.idx + mulIdx.op.length), scopes);
    if (mulIdx.op === '*') return Number(l) * Number(r);
    if (mulIdx.op === '//') return Number(r) === 0 ? 0 : Math.floor(Number(l) / Number(r));
    if (mulIdx.op === '/') return Number(r) === 0 ? 0 : Number(l) / Number(r);
    return Number(r) === 0 ? 0 : Number(l) % Number(r);
  }

  // Unary minus
  if (expr.startsWith('-')) {
    return -Number(evalPyExpr(rt, expr.slice(1), scopes));
  }

  // Numeric literal
  if (/^0x[0-9a-fA-F]+$/i.test(expr)) return parseInt(expr, 16);
  if (/^\d+(\.\d+)?$/.test(expr)) return Number(expr);

  // Member/call chain (e.g., `machine.Pin(2, Pin.OUT)` or `adc.read()` or `arr[0]`)
  const callIdx = findCallOpenParen(expr);
  if (callIdx > 0 && expr.endsWith(')')) {
    const targetExpr = expr.slice(0, callIdx).trim();
    const rawArgs = splitTopLevel(expr.slice(callIdx + 1, -1), ',');
    const posArgs: any[] = [];
    const kwArgs: Record<string, any> = {};
    for (const arg of rawArgs) {
      const eq = findTopLevelAssignment(arg);
      if (eq && eq.op === '=') {
        kwArgs[eq.target] = evalPyExpr(rt, eq.expr, scopes);
      } else {
        posArgs.push(evalPyExpr(rt, arg, scopes));
      }
    }
    return invokePyCallable(rt, targetExpr, posArgs, kwArgs, scopes);
  }

  // Indexing `foo[idx]`
  if (expr.endsWith(']')) {
    const openIdx = findMatchingOpenBracket(expr);
    if (openIdx > 0) {
      const arr = evalPyExpr(rt, expr.slice(0, openIdx), scopes);
      const idx = Number(evalPyExpr(rt, expr.slice(openIdx + 1, -1), scopes));
      return arr?.[idx];
    }
  }

  // Dot property lookup
  const dotParts = splitTopLevel(expr, '.');
  if (dotParts.length > 1) {
    let cur = evalPyExpr(rt, dotParts[0], scopes);
    for (let i = 1; i < dotParts.length; i++) {
      cur = cur?.[dotParts[i]];
    }
    return cur;
  }

  return pyLookup(rt, expr, scopes);
}

function splitByKeywordOp(expr: string, kw: 'and' | 'or'): string[] {
  const res: string[] = [];
  let depth = 0;
  let inS = false;
  let inD = false;
  let start = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (depth === 0) {
        const sub = expr.slice(i);
        const re = new RegExp(`^\\s+${kw}\\s+`);
        const m = re.exec(sub);
        if (m) {
          res.push(expr.slice(start, i).trim());
          i += m[0].length - 1;
          start = i + 1;
        }
      }
    }
  }
  res.push(expr.slice(start).trim());
  return res.filter(Boolean);
}

function findTopLevelOp(expr: string, op: string): number {
  let depth = 0;
  let inS = false;
  let inD = false;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (depth === 0 && expr.startsWith(op, i)) {
        if ((op === '<' || op === '>') && expr[i + 1] === '=') continue;
        return i;
      }
    }
  }
  return -1;
}

function findTopLevelLastOp(expr: string, ops: string[]): { idx: number; op: string } | null {
  let depth = 0;
  let inS = false;
  let inD = false;
  for (let i = expr.length - 1; i >= 0; i--) {
    const c = expr[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === ')' || c === ']') depth++;
      else if (c === '(' || c === '[') depth--;
      else if (depth === 0) {
        for (const op of ops) {
          if (expr.startsWith(op, i)) {
            if (op === '-' && (i === 0 || '+-*/%(=,<['.includes(expr[i - 1]?.trim() ?? ''))) continue;
            return { idx: i, op };
          }
        }
      }
    }
  }
  return null;
}

function findCallOpenParen(expr: string): number {
  let depth = 0;
  let inS = false;
  let inD = false;
  for (let i = expr.length - 1; i >= 0; i--) {
    const c = expr[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (!inS && !inD) {
      if (c === ')') depth++;
      else if (c === '(') {
        depth--;
        if (depth === 0) return i;
      }
    }
  }
  return -1;
}

function findMatchingOpenBracket(expr: string): number {
  let depth = 0;
  for (let i = expr.length - 1; i >= 0; i--) {
    if (expr[i] === ']') depth++;
    else if (expr[i] === '[') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractPinNum(val: any): number {
  if (typeof val === 'number') return val;
  if (val && typeof val === 'object' && typeof val.pin === 'number') return val.pin;
  return Number(val ?? 0);
}

function readAdcForPin(rt: MicroPythonRuntime, pin: number): number {
  const hasResistors = rt.components.some(isResistorPart);
  if (hasResistors) {
    const mnaV = rt.electrical.nodeVoltages[`GPIO${pin}`];
    if (typeof mnaV === 'number' && mnaV > 0.005) {
      return Math.round(Math.max(0, Math.min(4095, (mnaV / 3.3) * 4095)));
    }
  }
  for (const c of rt.components) {
    const st = rt.electrical.components[c.id];
    if (st && (st.missingGnd || st.unpowered)) continue;
    if (c.type === 'potentiometer' && resolveEffectiveGpio(c.id, 'sig', rt.components, rt.extraWires) === pin) {
      return Math.round(((st?.adcVolts ?? 1.65) / 3.3) * 4095);
    }
    if (c.type === 'ldr' && resolveEffectiveGpio(c.id, 'ao', rt.components, rt.extraWires) === pin) {
      return Math.round(((st?.adcVolts ?? 1.65) / 3.3) * 4095);
    }
    if (c.type === 'water_level_sensor' && resolveEffectiveGpio(c.id, 'ao', rt.components, rt.extraWires) === pin) {
      return Math.round((rt.waterLevelPct / 100) * 4095);
    }
    if (c.type === 'solar_panel' && resolveEffectiveGpio(c.id, 'sense', rt.components, rt.extraWires) === pin) {
      const up = getRotatedUpNormal(getEffectiveRotXDeg(c), c.rotationDeg, getEffectiveRotZDeg(c));
      return Math.round(Math.max(0.25, Math.min(1, up.y)) * (rt.envInputs.lightLux / 1000) * 4095);
    }
  }
  return 0;
}

function readDigitalForPin(rt: MicroPythonRuntime, pin: number): number {
  const p = rt.pins[pin];
  for (const c of rt.components) {
    const st = rt.electrical.components[c.id];
    if (st && (st.missingGnd || st.unpowered)) continue;
    if (c.type === 'button' && resolveEffectiveGpio(c.id, 'sig', rt.components, rt.extraWires) === pin) {
      const pressed = Boolean(rt.envInputs.buttonStates[c.id]);
      return p?.mode === 'INPUT_PULLUP' ? (pressed ? 0 : 1) : pressed ? 1 : 0;
    }
    if (c.type === 'pir' && resolveEffectiveGpio(c.id, 'out', rt.components, rt.extraWires) === pin) {
      return rt.envInputs.motionDetected ? 1 : 0;
    }
    if (c.type === 'radar' && resolveEffectiveGpio(c.id, 'out', rt.components, rt.extraWires) === pin) {
      return rt.envInputs.radarDetected ? 1 : 0;
    }
  }
  return p?.digital ?? 0;
}

function invokePyCallable(
  rt: MicroPythonRuntime,
  targetExpr: string,
  posArgs: any[],
  kwArgs: Record<string, any>,
  scopes: Map<string, any>[],
): any {
  const dotIdx = targetExpr.lastIndexOf('.');
  if (dotIdx > 0) {
    const objExpr = targetExpr.slice(0, dotIdx);
    const method = targetExpr.slice(dotIdx + 1);
    const obj = evalPyExpr(rt, objExpr, scopes);

    // time module
    if (obj?.__pyModule === 'time') {
      if (method === 'sleep') {
        rt.waitUntilMs = rt.elapsedMs + Math.max(0, Number(posArgs[0] ?? 0)) * 1000;
        return '__YIELD_SLEEP__';
      }
      if (method === 'sleep_ms') {
        rt.waitUntilMs = rt.elapsedMs + Math.max(0, Number(posArgs[0] ?? 0));
        return '__YIELD_SLEEP__';
      }
      if (method === 'sleep_us') {
        rt.waitUntilMs = rt.elapsedMs + Math.max(0, Number(posArgs[0] ?? 0)) / 1000;
        return '__YIELD_SLEEP__';
      }
      if (method === 'ticks_ms') return Math.round(rt.elapsedMs);
      if (method === 'ticks_us') return Math.round(rt.elapsedMs * 1000);
      if (method === 'ticks_diff') return Number(posArgs[0] ?? 0) - Number(posArgs[1] ?? 0);
    }

    // Class constructors via module prefix (machine.Pin / machine.PWM / machine.I2C / machine.ADC)
    if (obj?.[method]?.__pyClass) {
      return instantiatePyClass(rt, obj[method].__pyClass, posArgs, kwArgs);
    }

    // Pin instance methods
    if (obj?.__pyType === 'Pin') {
      const pin = obj.pin as number;
      if (method === 'value') {
        if (posArgs.length === 0) return readDigitalForPin(rt, pin);
        const v = Number(posArgs[0]) ? 1 : 0;
        if (rt.pins[pin]) {
          rt.pins[pin].digital = v;
          rt.pins[pin].pwmDuty = v ? 255 : 0;
        }
        refreshMpElectrical(rt);
        return null;
      }
      if (method === 'on' || method === 'high') {
        if (rt.pins[pin]) {
          rt.pins[pin].digital = 1;
          rt.pins[pin].pwmDuty = 255;
        }
        refreshMpElectrical(rt);
        return null;
      }
      if (method === 'off' || method === 'low') {
        if (rt.pins[pin]) {
          rt.pins[pin].digital = 0;
          rt.pins[pin].pwmDuty = 0;
        }
        refreshMpElectrical(rt);
        return null;
      }
      if (method === 'toggle') {
        if (rt.pins[pin]) {
          rt.pins[pin].digital = rt.pins[pin].digital ? 0 : 1;
          rt.pins[pin].pwmDuty = rt.pins[pin].digital ? 255 : 0;
        }
        refreshMpElectrical(rt);
        return null;
      }
    }

    // PWM instance methods
    if (obj?.__pyType === 'PWM') {
      const pin = obj.pin as number;
      if (method === 'freq') {
        if (posArgs.length === 0) return obj.freq;
        obj.freq = Number(posArgs[0] ?? 1000);
        return null;
      }
      if (method === 'duty' || method === 'duty_u16') {
        const raw = Number(posArgs[0] ?? 0);
        const ratio = method === 'duty_u16' ? raw / 65535 : raw / 1023;
        if (obj.freq >= 40 && obj.freq <= 65) {
          // Standard 50Hz hobby servo PWM mapping (~25..128 out of 1023 -> 0..180 deg)
          const deg = Math.max(0, Math.min(180, Math.round(((ratio - 0.025) / 0.1) * 180)));
          rt.servoAngles[pin] = deg;
        }
        if (rt.pins[pin]) {
          rt.pins[pin].mode = 'PWM';
          rt.pins[pin].pwmDuty = Math.max(0, Math.min(255, Math.round(ratio * 255)));
          rt.pins[pin].digital = ratio > 0.5 ? 1 : 0;
        }
        refreshMpElectrical(rt);
        return null;
      }
      if (method === 'deinit') return null;
    }

    // ADC instance methods
    if (obj?.__pyType === 'ADC') {
      if (method === 'read') return readAdcForPin(rt, obj.pin);
      if (method === 'read_u16') return Math.round((readAdcForPin(rt, obj.pin) / 4095) * 65535);
      if (method === 'atten') return null;
    }

    // I2C instance methods (protocol-level bus)
    if (obj?.__pyType === 'I2C') {
      if (method === 'scan') {
        refreshMpElectrical(rt);
        return rt.electrical.i2cDevices
          .filter((d) => d.ack)
          .map((d) => d.addr)
          .sort((a, b) => a - b);
      }
      if (method === 'writeto') {
        const addr = Number(posArgs[0] ?? 0) & 0x7f;
        const ok = rt.electrical.i2cDevices.some((d) => d.addr === addr && d.ack);
        return ok ? 1 : 0;
      }
    }

    // SSD1306_I2C OLED methods
    if (obj?.__pyType === 'SSD1306_I2C') {
      const ok = rt.electrical.i2cDevices.some(
        (d) => (d.type === 'oled' || d.type === 'adafruit-ssd1306') && d.ack,
      );
      if (method === 'fill') {
        if (Number(posArgs[0] ?? 0) === 0) rt.oledPending = [];
        return null;
      }
      if (method === 'text') {
        rt.oledPending.push({
          type: 'text',
          x: Number(posArgs[1] ?? 0),
          y: Number(posArgs[2] ?? 0),
          size: 1,
          text: String(posArgs[0] ?? ''),
        });
        return null;
      }
      if (method === 'rect' || method === 'fill_rect') {
        rt.oledPending.push({
          type: method === 'rect' ? 'rect' : 'fillRect',
          x: Number(posArgs[0] ?? 0),
          y: Number(posArgs[1] ?? 0),
          w: Number(posArgs[2] ?? 10),
          h: Number(posArgs[3] ?? 10),
        });
        return null;
      }
      if (method === 'show') {
        rt.oledDisplay = ok ? [...rt.oledPending] : [];
        return null;
      }
    }

    // NeoPixel methods
    if (obj?.__pyType === 'NeoPixel') {
      if (method === 'write') {
        rt.neopixelOutput[obj.pin] = [...obj.buf];
        return null;
      }
      if (method === 'fill') {
        const col = posArgs[0] ?? [0, 0, 0];
        const hex = `#${[0, 1, 2].map((i) => Math.max(0, Math.min(255, Number(col[i] ?? 0))).toString(16).padStart(2, '0')).join('')}`;
        obj.buf.fill(hex);
        return null;
      }
    }

    return null;
  }

  // Top-level Python builtins & class constructors
  const val = pyLookup(rt, targetExpr, scopes);
  if (val?.__pyClass) {
    return instantiatePyClass(rt, val.__pyClass, posArgs, kwArgs);
  }

  switch (targetExpr) {
    case 'print': {
      const line = posArgs.map(formatPyVal).join(' ');
      rt.serialLogs.push({ id: rt.serialCounter++, timeMs: Math.round(rt.elapsedMs), text: line });
      if (rt.serialLogs.length > 80) rt.serialLogs.shift();
      return null;
    }
    case 'range': {
      const start = posArgs.length >= 2 ? Number(posArgs[0]) : 0;
      const end = posArgs.length >= 2 ? Number(posArgs[1]) : Number(posArgs[0] ?? 0);
      const step = posArgs.length >= 3 ? Number(posArgs[2]) : 1;
      const arr: number[] = [];
      if (step > 0) for (let i = start; i < end && arr.length < 1000; i += step) arr.push(i);
      else if (step < 0) for (let i = start; i > end && arr.length < 1000; i += step) arr.push(i);
      return arr;
    }
    case 'len':
      return posArgs[0]?.length ?? 0;
    case 'int':
      return Math.trunc(Number(posArgs[0] ?? 0));
    case 'float':
      return Number(posArgs[0] ?? 0);
    case 'str':
      return formatPyVal(posArgs[0]);
    case 'hex':
      return `0x${Math.trunc(Number(posArgs[0] ?? 0)).toString(16)}`;
    case 'round':
      return Number(Number(posArgs[0] ?? 0).toFixed(Number(posArgs[1] ?? 0)));
    case 'min':
      return Math.min(...posArgs.map(Number));
    case 'max':
      return Math.max(...posArgs.map(Number));
    case 'abs':
      return Math.abs(Number(posArgs[0] ?? 0));
    default: {
      const fn = rt.defs.get(targetExpr);
      if (fn) {
        const fnScope = new Map<string, any>();
        fn.params.forEach((p, idx) => fnScope.set(p, posArgs[idx]));
        for (const s of fn.body) {
          const res = execPyStmtSync(rt, s, [...scopes, fnScope]);
          if (res.returned) return res.val;
        }
      }
      return null;
    }
  }
}

function instantiatePyClass(
  rt: MicroPythonRuntime,
  cls: string,
  posArgs: any[],
  kwArgs: Record<string, any>,
): any {
  if (cls === 'Pin') {
    const pin = extractPinNum(posArgs[0]);
    const mode = posArgs[1] ?? kwArgs.mode;
    const val = kwArgs.value ?? posArgs[3];
    if (rt.pins[pin]) {
      if (mode === 1) rt.pins[pin].mode = 'OUTPUT';
      else if (mode === 0) rt.pins[pin].mode = kwArgs.pull === 2 || posArgs[2] === 2 ? 'INPUT_PULLUP' : 'INPUT';
      if (val !== undefined) {
        rt.pins[pin].digital = Number(val) ? 1 : 0;
        rt.pins[pin].pwmDuty = Number(val) ? 255 : 0;
      }
    }
    refreshMpElectrical(rt);
    return { __pyType: 'Pin', pin };
  }
  if (cls === 'PWM') {
    const pin = extractPinNum(posArgs[0]);
    const freq = Number(kwArgs.freq ?? posArgs[1] ?? 1000);
    const duty = Number(kwArgs.duty ?? posArgs[2] ?? 0);
    if (rt.pins[pin]) {
      rt.pins[pin].mode = 'PWM';
      rt.pins[pin].pwmDuty = Math.max(0, Math.min(255, Math.round((duty / 1023) * 255)));
    }
    return { __pyType: 'PWM', pin, freq };
  }
  if (cls === 'ADC') {
    const pin = extractPinNum(posArgs[0]);
    return { __pyType: 'ADC', pin };
  }
  if (cls === 'I2C') {
    const scl = kwArgs.scl !== undefined ? extractPinNum(kwArgs.scl) : posArgs[1] !== undefined ? extractPinNum(posArgs[1]) : 22;
    const sda = kwArgs.sda !== undefined ? extractPinNum(kwArgs.sda) : posArgs[2] !== undefined ? extractPinNum(posArgs[2]) : 21;
    rt.wireSclPin = scl;
    rt.wireSdaPin = sda;
    refreshMpElectrical(rt);
    return { __pyType: 'I2C', scl, sda };
  }
  if (cls === 'SSD1306_I2C') {
    return { __pyType: 'SSD1306_I2C', width: Number(posArgs[0] ?? 128), height: Number(posArgs[1] ?? 64) };
  }
  if (cls === 'NeoPixel') {
    const pin = extractPinNum(posArgs[0]);
    const n = Number(posArgs[1] ?? 8);
    const buf = Array(n).fill('#18181B');
    rt.neopixelOutput[pin] = [...buf];
    return { __pyType: 'NeoPixel', pin, buf };
  }
  return null;
}

function execPyStmtSync(
  rt: MicroPythonRuntime,
  stmt: PyStmt,
  scopes: Map<string, any>[],
): { returned?: boolean; val?: any } {
  if (stmt.kind === 'pass' || stmt.kind === 'import' || stmt.kind === 'def') return {};
  if (stmt.kind === 'return') {
    return { returned: true, val: stmt.expr ? evalPyExpr(rt, stmt.expr, scopes) : null };
  }
  if (stmt.kind === 'assign') {
    applyPyAssign(rt, stmt.target, stmt.op, evalPyExpr(rt, stmt.expr, scopes), scopes);
    return {};
  }
  if (stmt.kind === 'expr') {
    evalPyExpr(rt, stmt.expr, scopes);
    return {};
  }
  if (stmt.kind === 'if') {
    for (const br of stmt.branches) {
      if (br.test === null || Boolean(evalPyExpr(rt, br.test, scopes))) {
        for (const inner of br.body) {
          const r = execPyStmtSync(rt, inner, scopes);
          if (r.returned) return r;
        }
        break;
      }
    }
  }
  return {};
}

function applyPyAssign(
  rt: MicroPythonRuntime,
  target: string,
  op: string,
  val: any,
  scopes: Map<string, any>[],
) {
  if (target.endsWith(']')) {
    const openIdx = findMatchingOpenBracket(target);
    if (openIdx > 0) {
      const container = evalPyExpr(rt, target.slice(0, openIdx), scopes);
      const idx = Number(evalPyExpr(rt, target.slice(openIdx + 1, -1), scopes));
      if (Array.isArray(container)) {
        if (container && Array.isArray(val) && val.length >= 3) {
          // NeoPixel tuple assignment `np[0] = (r, g, b)`
          const hex = `#${[0, 1, 2].map((i) => Math.max(0, Math.min(255, Number(val[i] ?? 0))).toString(16).padStart(2, '0')).join('')}`;
          container[idx] = hex;
        } else {
          container[idx] = val;
        }
      }
      return;
    }
  }
  const cur = pyLookup(rt, target, scopes);
  let next = val;
  if (op === '+=') next = typeof cur === 'string' || typeof val === 'string' ? `${cur ?? ''}${val}` : Number(cur ?? 0) + Number(val);
  else if (op === '-=') next = Number(cur ?? 0) - Number(val);
  else if (op === '*=') next = Number(cur ?? 0) * Number(val);
  else if (op === '/=') next = Number(val) === 0 ? 0 : Number(cur ?? 0) / Number(val);
  pySetVar(rt, target, next, scopes);
}

export function stepMicroPython(
  rt: MicroPythonRuntime,
  dtMs: number,
  envInputs?: EnvironmentInputs,
): SimulationState {
  if (envInputs) {
    if (envInputs.waterLevelPct !== undefined) {
      rt.waterLevelPct = Math.max(0, Math.min(100, envInputs.waterLevelPct));
    }
    rt.envInputs = envInputs;
  }
  rt.elapsedMs += dtMs;

  if (!rt.halted && !rt.error) {
    let ops = 2500;
    while (ops > 0 && rt.stack.length > 0 && rt.elapsedMs >= rt.waitUntilMs && !rt.halted) {
      const top = rt.stack[rt.stack.length - 1];
      const scopes = rt.stack.map((f) => f.scope);

      if (top.kind === 'while') {
        ops--;
        if (!Boolean(evalPyExpr(rt, top.test ?? 'False', scopes))) {
          rt.stack.pop();
        } else {
          rt.stack.push({ stmts: top.stmts, idx: 0, kind: 'block', scope: top.scope });
        }
        continue;
      }

      if (top.kind === 'for') {
        ops--;
        const items = top.forItems ?? [];
        const fIdx = top.forIdx ?? 0;
        if (fIdx >= items.length) {
          rt.stack.pop();
        } else {
          top.scope.set(top.forVar!, items[fIdx]);
          top.forIdx = fIdx + 1;
          rt.stack.push({ stmts: top.stmts, idx: 0, kind: 'block', scope: top.scope });
        }
        continue;
      }

      if (top.idx >= top.stmts.length) {
        rt.stack.pop();
        ops--;
        continue;
      }

      const stmt = top.stmts[top.idx++];
      ops--;

      try {
        if (stmt.kind === 'pass' || stmt.kind === 'import') continue;
        if (stmt.kind === 'def') {
          rt.defs.set(stmt.name, stmt);
          continue;
        }
        if (stmt.kind === 'break') {
          while (rt.stack.length > 0) {
            const p = rt.stack.pop();
            if (p?.kind === 'while' || p?.kind === 'for') break;
          }
          continue;
        }
        if (stmt.kind === 'continue') {
          while (rt.stack.length > 0) {
            const p = rt.stack[rt.stack.length - 1];
            if (p.kind === 'while' || p.kind === 'for') break;
            rt.stack.pop();
          }
          continue;
        }
        if (stmt.kind === 'assign') {
          applyPyAssign(rt, stmt.target, stmt.op, evalPyExpr(rt, stmt.expr, scopes), scopes);
          continue;
        }
        if (stmt.kind === 'expr') {
          const res = evalPyExpr(rt, stmt.expr, scopes);
          if (res === '__YIELD_SLEEP__') break;
          continue;
        }
        if (stmt.kind === 'if') {
          for (const br of stmt.branches) {
            if (br.test === null || Boolean(evalPyExpr(rt, br.test, scopes))) {
              rt.stack.push({ stmts: br.body, idx: 0, kind: 'block', scope: top.scope });
              break;
            }
          }
          continue;
        }
        if (stmt.kind === 'while') {
          rt.stack.push({ stmts: stmt.body, idx: 0, kind: 'while', test: stmt.test, scope: top.scope });
          continue;
        }
        if (stmt.kind === 'for') {
          const it = evalPyExpr(rt, stmt.iterExpr, scopes);
          const arr = Array.isArray(it) ? it : [];
          rt.stack.push({
            stmts: stmt.body,
            idx: 0,
            kind: 'for',
            forVar: stmt.varName,
            forItems: arr,
            forIdx: 0,
            scope: top.scope,
          });
        }
      } catch (e: unknown) {
        rt.halted = true;
        rt.error = e instanceof Error ? e.message : 'MicroPython execution error';
        break;
      }
    }
  }

  refreshMpElectrical(rt);

  const pinsCopy: Record<number, PinRuntimeState> = {};
  for (const [k, v] of Object.entries(rt.pins)) pinsCopy[Number(k)] = { ...v };

  return {
    running: !rt.halted && !rt.error,
    elapsedMs: Math.round(rt.elapsedMs),
    pins: pinsCopy,
    serialLogs: [...rt.serialLogs],
    oledCommands: [...rt.oledDisplay],
    lcdLines: [rt.lcdLines[0], rt.lcdLines[1]],
    servoAngles: { ...rt.servoAngles },
    neopixelColors: { ...rt.neopixelOutput },
    buzzerFreq: rt.buzzerFreq,
    waterLevelPct: rt.waterLevelPct,
    hardwareWarnings: [...rt.hardwareWarnings],
    engineMode: 'micropython',
    electrical: rt.electrical,
    error: rt.error,
  };
}
