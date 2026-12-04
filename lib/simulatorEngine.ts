import {
  EnvironmentInputs,
  OledCommand,
  PinRuntimeState,
  PlacedComponent,
  SerialLogEntry,
  SimulationState,
  WireConnection,
} from './types';
import {
  getEffectiveRotXDeg,
  getEffectiveRotZDeg,
  getRotatedUpNormal,
} from './layoutPhysics';
import {
  auditCircuitWiring,
  buildCircuitNetlist,
  checkComponentPower,
  CircuitNetlist,
  ESP32_INPUT_ONLY_GPIOS,
  evaluateRelaySwitchedPower,
  getConnectedEsp32Gpio,
  isIna219ShuntClosed,
} from './circuitNetlist';
import { COMPONENT_CATALOG } from './esp32Pinout';

// ---------------------------------------------------------------------------
// Safe Pure-TypeScript Arduino / ESP32 C++ Subset Interpreter
// No eval() or new Function() is used.
// ---------------------------------------------------------------------------

type TokenType =
  | 'num'
  | 'str'
  | 'id'
  | 'op'
  | 'punc'
  | 'eof';

interface Token {
  type: TokenType;
  val: string;
  line: number;
}

const MULTI_OPS = ['==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/=', '<<', '>>'];
const SINGLE_OPS = new Set(['+', '-', '*', '/', '%', '=', '<', '>', '!', '&', '|', '^', '~', '?', ':']);
const PUNCS = new Set(['(', ')', '{', '}', '[', ']', ';', ',', '.']);

function preprocessDefines(src: string): string {
  const lines = src.split('\n');
  const defines = new Map<string, string>();
  const kept: string[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('#include')) {
      kept.push('');
      continue;
    }
    const defMatch = line.match(/^#define\s+([A-Za-z_]\w*)\s+(.+)$/);
    if (defMatch) {
      defines.set(defMatch[1], defMatch[2].replace(/\/\/.*$/, '').trim());
      kept.push('');
      continue;
    }
    let processed = rawLine;
    for (const [k, v] of defines.entries()) {
      processed = processed.replace(new RegExp(`\\b${k}\\b`, 'g'), v);
    }
    kept.push(processed);
  }
  return kept.join('\n');
}

function tokenize(code: string): Token[] {
  const src = preprocessDefines(code);
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;

  while (i < src.length) {
    const ch = src[i];
    if (ch === '\n') {
      line++;
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Line comment
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    // Block comment
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') line++;
        i++;
      }
      i += 2;
      continue;
    }
    // String or char literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      let str = '';
      while (i < src.length && src[i] !== quote) {
        if (src[i] === '\\' && i + 1 < src.length) {
          const next = src[i + 1];
          if (next === 'n') str += '\n';
          else if (next === 't') str += '\t';
          else str += next;
          i += 2;
        } else {
          if (src[i] === '\n') line++;
          str += src[i++];
        }
      }
      i++; // closing quote
      tokens.push({ type: 'str', val: str, line });
      continue;
    }
    // Hex or decimal number
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      let numStr = '';
      if (ch === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
        numStr = src.slice(i, i + 2);
        i += 2;
        while (i < src.length && /[0-9a-fA-F]/.test(src[i])) numStr += src[i++];
      } else {
        while (i < src.length && /[0-9.]/.test(src[i])) numStr += src[i++];
        if (src[i] === 'L' || src[i] === 'l' || src[i] === 'f' || src[i] === 'F') i++;
      }
      tokens.push({ type: 'num', val: numStr, line });
      continue;
    }
    // Identifier
    if (/[A-Za-z_]/.test(ch)) {
      let id = '';
      while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) id += src[i++];
      tokens.push({ type: 'id', val: id, line });
      continue;
    }
    // Multi-char operator
    const two = src.slice(i, i + 2);
    if (MULTI_OPS.includes(two)) {
      tokens.push({ type: 'op', val: two, line });
      i += 2;
      continue;
    }
    if (SINGLE_OPS.has(ch)) {
      tokens.push({ type: 'op', val: ch, line });
      i++;
      continue;
    }
    if (PUNCS.has(ch)) {
      tokens.push({ type: 'punc', val: ch, line });
      i++;
      continue;
    }
    i++;
  }
  tokens.push({ type: 'eof', val: '', line });
  return tokens;
}

// AST Nodes
type ExprNode =
  | { kind: 'lit'; value: number | string | boolean }
  | { kind: 'var'; name: string }
  | { kind: 'member'; object: string; prop: string }
  | { kind: 'index'; target: ExprNode; index: ExprNode }
  | { kind: 'unary'; op: string; arg: ExprNode }
  | { kind: 'update'; op: '++' | '--'; name: string; prefix: boolean }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'assign'; op: string; target: ExprNode; right: ExprNode }
  | { kind: 'ternary'; test: ExprNode; cons: ExprNode; alt: ExprNode }
  | { kind: 'call'; object?: string; callee: string; args: ExprNode[] };

type StmtNode =
  | { kind: 'block'; body: StmtNode[] }
  | { kind: 'varDecl'; name: string; varType?: string; init?: ExprNode; arrayInit?: ExprNode[] }
  | { kind: 'expr'; expr: ExprNode }
  | { kind: 'if'; test: ExprNode; cons: StmtNode; alt?: StmtNode }
  | { kind: 'for'; init?: StmtNode; test?: ExprNode; update?: ExprNode; body: StmtNode }
  | { kind: 'while'; test: ExprNode; body: StmtNode }
  | { kind: 'return'; arg?: ExprNode }
  | { kind: 'break' }
  | { kind: 'continue' }
  | { kind: 'empty' };

interface FunctionDef {
  name: string;
  params: string[];
  body: StmtNode;
}

interface ProgramAST {
  globals: StmtNode[];
  functions: Map<string, FunctionDef>;
}

const INT_VAR_TYPES = new Set([
  'int', 'long', 'short', 'byte', 'uint8_t', 'uint16_t', 'uint32_t', 'int32_t', 'size_t',
]);

const TYPE_KEYWORDS = new Set([
  'void', 'int', 'long', 'short', 'byte', 'float', 'double', 'bool', 'boolean',
  'char', 'String', 'unsigned', 'uint8_t', 'uint16_t', 'uint32_t', 'int32_t', 'size_t',
  'Servo', 'DHT', 'Adafruit_SSD1306', 'Adafruit_NeoPixel', 'LiquidCrystal_I2C',
  'Adafruit_INA219', 'File', 'esp_now_peer_info_t',
]);

class Parser {
  private pos = 0;
  constructor(private tokens: Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[this.pos + offset] ?? this.tokens[this.tokens.length - 1];
  }
  private next(): Token {
    return this.tokens[this.pos++] ?? this.tokens[this.tokens.length - 1];
  }
  private match(val: string): boolean {
    if (this.peek().val === val) {
      this.next();
      return true;
    }
    return false;
  }
  private expect(val: string): void {
    const t = this.peek();
    if (t.val !== val) {
      throw new Error(`Syntax error on line ${t.line}: expected '${val}', got '${t.val || 'EOF'}'`);
    }
    this.next();
  }

  private isTypeStart(): boolean {
    const t = this.peek();
    if (t.type !== 'id') return false;
    if (t.val === 'const' || t.val === 'static') return true;
    return TYPE_KEYWORDS.has(t.val);
  }

  private consumeTypePrefix(): string {
    while (this.peek().val === 'const' || this.peek().val === 'static' || this.peek().val === 'unsigned') {
      this.next();
    }
    const base = this.next().val;
    if (this.peek().val === '*' || this.peek().val === '&') this.next();
    return base;
  }

  parseProgram(): ProgramAST {
    const globals: StmtNode[] = [];
    const functions = new Map<string, FunctionDef>();

    while (this.peek().type !== 'eof') {
      if (this.isTypeStart()) {
        // Distinguish function def vs global var decl
        let look = this.pos;
        while (
          this.tokens[look] &&
          (this.tokens[look].val === 'const' ||
            this.tokens[look].val === 'static' ||
            this.tokens[look].val === 'unsigned' ||
            TYPE_KEYWORDS.has(this.tokens[look].val))
        ) {
          look++;
        }
        if (this.tokens[look]?.val === '*' || this.tokens[look]?.val === '&') look++;
        const nameTok = this.tokens[look];
        const afterName = this.tokens[look + 1];

        if (nameTok?.type === 'id' && afterName?.val === '(') {
          // Could be object constructor like `DHT dht(PIN, DHT22);` OR function `void setup() { ... }`
          // Scan past matching `)` to see if `{` follows
          let scan = look + 2;
          let depth = 1;
          while (scan < this.tokens.length && depth > 0) {
            if (this.tokens[scan].val === '(') depth++;
            else if (this.tokens[scan].val === ')') depth--;
            scan++;
          }
          if (this.tokens[scan]?.val === '{') {
            const fn = this.parseFunction();
            functions.set(fn.name, fn);
            continue;
          }
        }
      }
      globals.push(this.parseStatement());
    }
    return { globals, functions };
  }

  private parseFunction(): FunctionDef {
    this.consumeTypePrefix();
    const name = this.next().val;
    this.expect('(');
    const params: string[] = [];
    while (this.peek().val !== ')' && this.peek().type !== 'eof') {
      if (this.isTypeStart()) this.consumeTypePrefix();
      const paramName = this.next().val;
      if (this.match('[')) {
        while (this.peek().val !== ']' && this.peek().type !== 'eof') this.next();
        this.match(']');
      }
      params.push(paramName);
      if (!this.match(',')) break;
    }
    this.expect(')');
    const body = this.parseBlock();
    return { name, params, body };
  }

  private parseBlock(): StmtNode {
    this.expect('{');
    const body: StmtNode[] = [];
    while (this.peek().val !== '}' && this.peek().type !== 'eof') {
      body.push(this.parseStatement());
    }
    this.expect('}');
    return { kind: 'block', body };
  }

  private parseStatement(): StmtNode {
    const t = this.peek();
    if (t.val === ';') {
      this.next();
      return { kind: 'empty' };
    }
    if (t.val === '{') return this.parseBlock();
    if (t.val === 'if') return this.parseIf();
    if (t.val === 'for') return this.parseFor();
    if (t.val === 'while') return this.parseWhile();
    if (t.val === 'return') {
      this.next();
      const arg = this.peek().val !== ';' ? this.parseExpr() : undefined;
      this.match(';');
      return { kind: 'return', arg };
    }
    if (t.val === 'break') {
      this.next();
      this.match(';');
      return { kind: 'break' };
    }
    if (t.val === 'continue') {
      this.next();
      this.match(';');
      return { kind: 'continue' };
    }
    if (this.isTypeStart()) {
      return this.parseVarDecl(true);
    }
    const expr = this.parseExpr();
    this.match(';');
    return { kind: 'expr', expr };
  }

  private parseVarDecl(consumeSemi: boolean): StmtNode {
    const typeName = this.consumeTypePrefix();
    const name = this.next().val;
    // Object constructor syntax: DHT dht(27, DHT22);
    if (this.match('(')) {
      const ctorArgs: ExprNode[] = [];
      while (this.peek().val !== ')' && this.peek().type !== 'eof') {
        ctorArgs.push(this.parseExpr());
        if (!this.match(',')) break;
      }
      this.expect(')');
      if (consumeSemi) this.match(';');
      return {
        kind: 'varDecl',
        name,
        varType: typeName,
        init: { kind: 'call', callee: `__ctor_${typeName}`, args: ctorArgs },
      };
    }
    // Array syntax: int pins[] = {2, 4};
    if (this.match('[')) {
      if (this.peek().val !== ']') this.parseExpr();
      this.expect(']');
      let arrayInit: ExprNode[] = [];
      if (this.match('=')) {
        this.expect('{');
        while (this.peek().val !== '}' && this.peek().type !== 'eof') {
          arrayInit.push(this.parseExpr());
          if (!this.match(',')) break;
        }
        this.expect('}');
      }
      if (consumeSemi) this.match(';');
      return { kind: 'varDecl', name, varType: typeName, arrayInit };
    }
    let init: ExprNode | undefined;
    if (this.match('=')) {
      init = this.parseExpr();
    }
    // Support comma-separated declarations like int a = 1, b = 2;
    if (this.match(',')) {
      const first: StmtNode = { kind: 'varDecl', name, varType: typeName, init };
      const rest: StmtNode[] = [first];
      do {
        const extraName = this.next().val;
        const extraInit = this.match('=') ? this.parseExpr() : undefined;
        rest.push({ kind: 'varDecl', name: extraName, varType: typeName, init: extraInit });
      } while (this.match(','));
      if (consumeSemi) this.match(';');
      return { kind: 'block', body: rest };
    }
    if (consumeSemi) this.match(';');
    return { kind: 'varDecl', name, varType: typeName, init };
  }

  private parseIf(): StmtNode {
    this.expect('if');
    this.expect('(');
    const test = this.parseExpr();
    this.expect(')');
    const cons = this.parseStatement();
    const alt = this.match('else') ? this.parseStatement() : undefined;
    return { kind: 'if', test, cons, alt };
  }

  private parseFor(): StmtNode {
    this.expect('for');
    this.expect('(');
    let init: StmtNode | undefined;
    if (this.peek().val !== ';') {
      init = this.isTypeStart() ? this.parseVarDecl(false) : { kind: 'expr', expr: this.parseExpr() };
    }
    this.expect(';');
    const test = this.peek().val !== ';' ? this.parseExpr() : undefined;
    this.expect(';');
    const update = this.peek().val !== ')' ? this.parseExpr() : undefined;
    this.expect(')');
    const body = this.parseStatement();
    return { kind: 'for', init, test, update, body };
  }

  private parseWhile(): StmtNode {
    this.expect('while');
    this.expect('(');
    const test = this.parseExpr();
    this.expect(')');
    const body = this.parseStatement();
    return { kind: 'while', test, body };
  }

  private parseExpr(): ExprNode {
    return this.parseAssign();
  }

  private parseAssign(): ExprNode {
    const left = this.parseTernary();
    const t = this.peek();
    if (t.type === 'op' && ['=', '+=', '-=', '*=', '/='].includes(t.val)) {
      this.next();
      const right = this.parseAssign();
      return { kind: 'assign', op: t.val, target: left, right };
    }
    return left;
  }

  private parseTernary(): ExprNode {
    const test = this.parseLogicalOr();
    if (this.match('?')) {
      const cons = this.parseExpr();
      this.expect(':');
      const alt = this.parseTernary();
      return { kind: 'ternary', test, cons, alt };
    }
    return test;
  }

  private parseLogicalOr(): ExprNode {
    let left = this.parseLogicalAnd();
    while (this.peek().val === '||') {
      this.next();
      left = { kind: 'binary', op: '||', left, right: this.parseLogicalAnd() };
    }
    return left;
  }

  private parseLogicalAnd(): ExprNode {
    let left = this.parseBitwiseOr();
    while (this.peek().val === '&&') {
      this.next();
      left = { kind: 'binary', op: '&&', left, right: this.parseBitwiseOr() };
    }
    return left;
  }

  private parseBitwiseOr(): ExprNode {
    let left = this.parseBitwiseAnd();
    while (this.peek().val === '|') {
      this.next();
      left = { kind: 'binary', op: '|', left, right: this.parseBitwiseAnd() };
    }
    return left;
  }

  private parseBitwiseAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.peek().val === '&') {
      this.next();
      left = { kind: 'binary', op: '&', left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    while (this.peek().val === '==' || this.peek().val === '!=') {
      const op = this.next().val;
      left = { kind: 'binary', op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseShift();
    while (['<', '>', '<=', '>='].includes(this.peek().val)) {
      const op = this.next().val;
      left = { kind: 'binary', op, left, right: this.parseShift() };
    }
    return left;
  }

  private parseShift(): ExprNode {
    let left = this.parseAdditive();
    while (this.peek().val === '<<' || this.peek().val === '>>') {
      const op = this.next().val;
      left = { kind: 'binary', op, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.peek().val === '+' || this.peek().val === '-') {
      const op = this.next().val;
      left = { kind: 'binary', op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (['*', '/', '%'].includes(this.peek().val)) {
      const op = this.next().val;
      left = { kind: 'binary', op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const t = this.peek();
    if (t.val === '++' || t.val === '--') {
      const op = this.next().val as '++' | '--';
      const target = this.next().val;
      return { kind: 'update', op, name: target, prefix: true };
    }
    if (t.val === '!' || t.val === '-' || t.val === '+' || t.val === '~') {
      const op = this.next().val;
      return { kind: 'unary', op, arg: this.parseUnary() };
    }
    // C++ address-of operator (e.g. &Wire in Adafruit_SSD1306 display(128, 64, &Wire, -1))
    if (t.val === '&') {
      this.next();
      return this.parseUnary();
    }
    // C-style cast e.g. (int)val
    if (t.val === '(' && TYPE_KEYWORDS.has(this.peek(1).val) && this.peek(2).val === ')') {
      this.next();
      const castType = this.next().val;
      this.next();
      const inner = this.parseUnary();
      if (INT_VAR_TYPES.has(castType)) {
        return { kind: 'call', callee: '__cast_int', args: [inner] };
      }
      return inner;
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ExprNode {
    let node = this.parsePrimary();
    while (true) {
      if (this.match('.')) {
        const prop = this.next().val;
        if (this.match('(')) {
          const args = this.parseArgList();
          const objName = node.kind === 'var' ? node.name : undefined;
          node = { kind: 'call', object: objName, callee: prop, args };
        } else {
          const objName = node.kind === 'var' ? node.name : '';
          node = { kind: 'member', object: objName, prop };
        }
      } else if (this.match('[')) {
        const index = this.parseExpr();
        this.expect(']');
        node = { kind: 'index', target: node, index };
      } else if (this.peek().val === '++' || this.peek().val === '--') {
        const op = this.next().val as '++' | '--';
        if (node.kind === 'var') {
          node = { kind: 'update', op, name: node.name, prefix: false };
        }
      } else {
        break;
      }
    }
    return node;
  }

  private parseArgList(): ExprNode[] {
    const args: ExprNode[] = [];
    while (this.peek().val !== ')' && this.peek().type !== 'eof') {
      args.push(this.parseExpr());
      if (!this.match(',')) break;
    }
    this.expect(')');
    return args;
  }

  private parsePrimary(): ExprNode {
    const t = this.peek();
    if (t.type === 'num') {
      this.next();
      const val = t.val.startsWith('0x') || t.val.startsWith('0X')
        ? parseInt(t.val, 16)
        : parseFloat(t.val);
      return { kind: 'lit', value: val };
    }
    if (t.type === 'str') {
      this.next();
      return { kind: 'lit', value: t.val };
    }
    if (t.val === '(') {
      this.next();
      const expr = this.parseExpr();
      this.expect(')');
      return expr;
    }
    if (t.type === 'id') {
      this.next();
      if (t.val === 'true') return { kind: 'lit', value: true };
      if (t.val === 'false') return { kind: 'lit', value: false };
      if (this.match('(')) {
        const args = this.parseArgList();
        return { kind: 'call', callee: t.val, args };
      }
      return { kind: 'var', name: t.val };
    }
    throw new Error(`Unexpected token '${t.val}' on line ${t.line}`);
  }
}

// ---------------------------------------------------------------------------
// Cooperative / Yielding Runtime Frame Stack for non-blocking delay()
// ---------------------------------------------------------------------------

interface ExecFrame {
  kind: 'block' | 'for' | 'while';
  stmts?: StmtNode[];
  index?: number;
  stmt?: StmtNode;
  scope: Map<string, any>;
  forPhase?: 'init' | 'test' | 'body' | 'update';
}

export interface EspNowQueuedPacket {
  fromBoardId: string;
  fromMac: string;
  toMac: string;
  channel: number;
  payload: string;
  timeMs: number;
  delivered: boolean;
}

export interface SimulatorRuntime {
  ast: ProgramAST;
  globals: Map<string, any>;
  intVarNames: Set<string>;
  pins: Record<number, PinRuntimeState>;
  ledcChannels: Record<number, number>; // channel -> gpio
  servoPinByVar: Record<string, number>;
  servoAngles: Record<number, number>;
  neopixelPinByVar: Record<string, number>;
  neopixelCountByVar: Record<string, number>;
  neopixelBuffers: Record<number, string[]>;
  neopixelOutput: Record<number, string[]>;
  oledPending: OledCommand[];
  oledDisplay: OledCommand[];
  oledCursorX: number;
  oledCursorY: number;
  oledTextSize: number;
  lcdLines: [string, string];
  lcdCursorCol: number;
  lcdCursorRow: number;
  lcdVarNames: Set<string>;
  dhtPinByVar: Record<string, number>;
  sdMounted: boolean;
  sdCsPin: number | null;
  sdFiles: Record<string, string>;
  sdActiveUntilMs: number;
  serialLogs: SerialLogEntry[];
  serialCounter: number;
  serialBuffer: string;
  buzzerFreq: number;
  buzzerUntilMs: number;
  waterLevelPct: number;
  pumpActive: boolean;
  pumpVelocity: number;
  pumpFlowLph: number;
  tankOverflow: boolean;
  lastEnvWaterLevelPct?: number;
  elapsedMs: number;
  waitUntilMs: number;
  phase: 'setup' | 'loop' | 'error';
  stack: ExecFrame[];
  error: string | null;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  boardPresent: boolean;
  netlist: CircuitNetlist;
  hardwareWarnings: string[];
  envInputs: EnvironmentInputs;
  // Networking & Multi-board simulation
  boardId: string;
  boardLabel: string;
  wifiMode: number;
  wifiConnected: boolean;
  wifiSsid: string;
  wifiIp: string;
  wifiMac: string;
  wifiChannel: number;
  espNowReady: boolean;
  espNowPeers: Array<{ mac: string; channel: number }>;
  espNowRecvCallbackName: string | null;
  espNowSendCallbackName: string | null;
  sharedEspNowQueue: EspNowQueuedPacket[];
  espNowPacketsLog: Array<{ fromBoardId: string; toMac: string; payload: string; timeMs: number }>;
  boardRuntimes?: Record<string, SimulatorRuntime>;
}

function addRuntimeWarning(runtime: SimulatorRuntime, msg: string): void {
  if (!runtime.hardwareWarnings.includes(msg)) {
    runtime.hardwareWarnings.push(msg);
    if (runtime.hardwareWarnings.length > 30) {
      runtime.hardwareWarnings.shift();
    }
  }
}

const CONSTANTS: Record<string, number> = {
  HIGH: 1,
  LOW: 0,
  INPUT: 0,
  OUTPUT: 1,
  INPUT_PULLUP: 2,
  LED_BUILTIN: 2,
  SSD1306_SWITCHCAPVCC: 2,
  WHITE: 1,
  BLACK: 0,
  NEO_GRB: 1,
  NEO_KHZ800: 1,
  DHT11: 11,
  DHT22: 22,
  FILE_READ: 0,
  FILE_WRITE: 1,
  FILE_APPEND: 2,
  WL_IDLE_STATUS: 0,
  WL_NO_SSID_AVAIL: 1,
  WL_CONNECTED: 3,
  WL_CONNECT_FAILED: 4,
  WL_DISCONNECTED: 6,
  WIFI_STA: 1,
  WIFI_AP: 2,
  ESP_OK: 0,
  ESP_FAIL: -1,
  ESP_NOW_SEND_SUCCESS: 0,
  ESP_NOW_SEND_FAIL: 1,
  PI: Math.PI,
};

function createDefaultPins(): Record<number, PinRuntimeState> {
  const pins: Record<number, PinRuntimeState> = {};
  const validGpios = [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 39];
  for (const g of validGpios) {
    pins[g] = { gpio: g, mode: 'UNSET', digital: 0, pwmDuty: 0, toneFreq: 0 };
  }
  return pins;
}

export function createInitialSimulationState(): SimulationState {
  return {
    running: false,
    elapsedMs: 0,
    pins: createDefaultPins(),
    serialLogs: [],
    oledCommands: [],
    lcdLines: ['', ''],
    servoAngles: {},
    neopixelColors: {},
    buzzerFreq: 0,
    sdFiles: {},
    sdActive: false,
    waterLevelPct: 25,
    pumpActive: false,
    pumpFlowLph: 0,
    tankOverflow: false,
    wifiConnected: false,
    wifiSsid: '',
    wifiIp: '',
    boardStates: {},
    espNowPackets: [],
    error: null,
    hardwareWarnings: [],
  };
}

export interface SimulatorRuntimeOptions {
  initialSdFiles?: Record<string, string>;
  boardCodes?: Record<string, string>;
  boardId?: string;
  boardLabel?: string;
  wifiMac?: string;
  sharedEspNowQueue?: EspNowQueuedPacket[];
  espNowPacketsLog?: Array<{ fromBoardId: string; toMac: string; payload: string; timeMs: number }>;
  isChildBoard?: boolean;
}

export function createSimulatorRuntime(
  code: string,
  components: PlacedComponent[],
  envInputs: EnvironmentInputs,
  extraWires: WireConnection[] = [],
  boardPresent = true,
  options?: SimulatorRuntimeOptions,
): SimulatorRuntime {
  const tokens = tokenize(code);
  const ast = new Parser(tokens).parseProgram();
  const netlist = buildCircuitNetlist(boardPresent, components, extraWires);
  const initialWarnings = options?.isChildBoard
    ? []
    : auditCircuitWiring(netlist).map((w) => w.messageEn);
  const sharedQueue = options?.sharedEspNowQueue ?? [];
  const packetsLog = options?.espNowPacketsLog ?? [];

  const runtime: SimulatorRuntime = {
    ast,
    globals: new Map<string, any>(),
    intVarNames: new Set<string>(),
    pins: createDefaultPins(),
    ledcChannels: {},
    servoPinByVar: {},
    servoAngles: {},
    neopixelPinByVar: {},
    neopixelCountByVar: {},
    neopixelBuffers: {},
    neopixelOutput: {},
    oledPending: [],
    oledDisplay: [],
    oledCursorX: 0,
    oledCursorY: 0,
    oledTextSize: 1,
    lcdLines: ['', ''],
    lcdCursorCol: 0,
    lcdCursorRow: 0,
    lcdVarNames: new Set(['lcd']),
    dhtPinByVar: {},
    sdMounted: false,
    sdCsPin: null,
    sdFiles: options?.initialSdFiles ? { ...options.initialSdFiles } : {},
    sdActiveUntilMs: 0,
    serialLogs: [],
    serialCounter: 1,
    serialBuffer: '',
    buzzerFreq: 0,
    buzzerUntilMs: 0,
    waterLevelPct: envInputs.waterLevelPct ?? 25,
    pumpActive: false,
    pumpVelocity: 0,
    pumpFlowLph: 0,
    tankOverflow: false,
    lastEnvWaterLevelPct: envInputs.waterLevelPct,
    elapsedMs: 0,
    waitUntilMs: 0,
    phase: 'setup',
    stack: [],
    error: null,
    components,
    extraWires,
    boardPresent,
    netlist,
    hardwareWarnings: initialWarnings,
    envInputs,
    boardId: options?.boardId ?? 'esp32',
    boardLabel: options?.boardLabel ?? 'ESP32 DevKit V1 (Main)',
    wifiMode: 1,
    wifiConnected: false,
    wifiSsid: '',
    wifiIp: '0.0.0.0',
    wifiMac: options?.wifiMac ?? '24:0A:C4:00:00:01',
    wifiChannel: 1,
    espNowReady: false,
    espNowPeers: [],
    espNowRecvCallbackName: null,
    espNowSendCallbackName: null,
    sharedEspNowQueue: sharedQueue,
    espNowPacketsLog: packetsLog,
  };

  // Pre-seed Servo / NeoPixel bindings from placed components in case code skips constructor args
  for (const c of components) {
    if (c.type === 'neopixel') {
      const gpio = getConnectedEsp32Gpio(netlist, c.id, 'din');
      if (gpio !== null) {
        runtime.neopixelOutput[gpio] = Array(8).fill('#18181B');
      }
    }
  }

  // Evaluate global declarations
  for (const g of ast.globals) {
    execSyncStmt(runtime, g, runtime.globals);
  }

  const setupFn = ast.functions.get('setup');
  if (setupFn) {
    runtime.stack = [{ kind: 'block', stmts: getBlockStmts(setupFn.body), index: 0, scope: new Map() }];
  } else {
    runtime.phase = 'loop';
    const loopFn = ast.functions.get('loop');
    if (loopFn) {
      runtime.stack = [{ kind: 'block', stmts: getBlockStmts(loopFn.body), index: 0, scope: new Map() }];
    }
  }

  // Instantiate independent runtimes for placed secondary MCU boards when firmware code is provided
  if (!options?.isChildBoard && options?.boardCodes) {
    const mcuComps = components.filter((c) => COMPONENT_CATALOG[c.type]?.category === 'mcu');
    if (mcuComps.length > 0) {
      runtime.boardRuntimes = {};
      mcuComps.forEach((mc, idx) => {
        const boardCode = options.boardCodes?.[mc.id];
        if (!boardCode || !boardCode.trim()) return;
        const macHex = (idx + 2).toString(16).toUpperCase().padStart(2, '0');
        try {
          runtime.boardRuntimes![mc.id] = createSimulatorRuntime(
            boardCode,
            components,
            envInputs,
            extraWires,
            boardPresent,
            {
              boardId: mc.id,
              boardLabel: mc.label,
              wifiMac: `24:0A:C4:00:00:${macHex}`,
              sharedEspNowQueue: sharedQueue,
              espNowPacketsLog: packetsLog,
              isChildBoard: true,
            },
          );
        } catch (err: any) {
          const failedChild = createSimulatorRuntime(
            'void setup() {} void loop() {}',
            components,
            envInputs,
            extraWires,
            boardPresent,
            {
              boardId: mc.id,
              boardLabel: mc.label,
              wifiMac: `24:0A:C4:00:00:${macHex}`,
              sharedEspNowQueue: sharedQueue,
              espNowPacketsLog: packetsLog,
              isChildBoard: true,
            },
          );
          failedChild.phase = 'error';
          failedChild.error = err?.message || `Compile error on ${mc.label}`;
          runtime.boardRuntimes![mc.id] = failedChild;
        }
      });
    }
  }

  return runtime;
}

function getBlockStmts(s: StmtNode): StmtNode[] {
  return s.kind === 'block' ? s.body : [s];
}

function lookupVar(runtime: SimulatorRuntime, name: string, scopes: Map<string, any>[]): any {
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i].has(name)) return scopes[i].get(name);
  }
  if (runtime.globals.has(name)) return runtime.globals.get(name);
  if (name in CONSTANTS) return CONSTANTS[name];
  return 0;
}

function setVar(runtime: SimulatorRuntime, name: string, val: any, scopes: Map<string, any>[]): void {
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i].has(name)) {
      scopes[i].set(name, val);
      return;
    }
  }
  runtime.globals.set(name, val);
}

function coerceVarValue(runtime: SimulatorRuntime, name: string, val: any): any {
  if (runtime.intVarNames.has(name) && typeof val === 'number' && Number.isFinite(val)) {
    return Math.trunc(val);
  }
  return val;
}

function registerVarType(runtime: SimulatorRuntime, name: string, varType?: string): void {
  if (!varType) return;
  if (INT_VAR_TYPES.has(varType)) runtime.intVarNames.add(name);
  else runtime.intVarNames.delete(name);
}

function execSyncStmt(runtime: SimulatorRuntime, stmt: StmtNode, scope: Map<string, any>): void {
  if (stmt.kind === 'block') {
    for (const s of stmt.body) execSyncStmt(runtime, s, scope);
  } else if (stmt.kind === 'varDecl') {
    registerVarType(runtime, stmt.name, stmt.varType);
    if (stmt.arrayInit) {
      scope.set(stmt.name, stmt.arrayInit.map((e) => evalExpr(runtime, e, [scope])));
    } else if (stmt.init) {
      const val = coerceVarValue(runtime, stmt.name, evalExpr(runtime, stmt.init, [scope], stmt.name));
      scope.set(stmt.name, val);
    } else {
      scope.set(stmt.name, 0);
    }
  } else if (stmt.kind === 'expr') {
    evalExpr(runtime, stmt.expr, [scope]);
  }
}

function evalExpr(
  runtime: SimulatorRuntime,
  expr: ExprNode,
  scopes: Map<string, any>[],
  assignedName?: string,
): any {
  switch (expr.kind) {
    case 'lit':
      return expr.value;
    case 'var':
      return lookupVar(runtime, expr.name, scopes);
    case 'member':
      return lookupVar(runtime, `${expr.object}.${expr.prop}`, scopes);
    case 'index': {
      const arr = evalExpr(runtime, expr.target, scopes);
      const idx = Number(evalExpr(runtime, expr.index, scopes));
      return Array.isArray(arr) ? arr[idx] ?? 0 : 0;
    }
    case 'unary': {
      const v = evalExpr(runtime, expr.arg, scopes);
      if (expr.op === '!') return !v;
      if (expr.op === '-') return -Number(v);
      if (expr.op === '+') return +Number(v);
      if (expr.op === '~') return ~Number(v);
      return v;
    }
    case 'update': {
      const cur = Number(lookupVar(runtime, expr.name, scopes));
      const next = coerceVarValue(runtime, expr.name, expr.op === '++' ? cur + 1 : cur - 1);
      setVar(runtime, expr.name, next, scopes);
      return expr.prefix ? next : cur;
    }
    case 'assign': {
      const rightVal = evalExpr(runtime, expr.right, scopes);
      if (expr.target.kind === 'var') {
        const cur = Number(lookupVar(runtime, expr.target.name, scopes));
        let finalVal = rightVal;
        if (expr.op === '+=') finalVal = typeof cur === 'string' || typeof rightVal === 'string' ? String(lookupVar(runtime, expr.target.name, scopes)) + String(rightVal) : cur + Number(rightVal);
        else if (expr.op === '-=') finalVal = cur - Number(rightVal);
        else if (expr.op === '*=') finalVal = cur * Number(rightVal);
        else if (expr.op === '/=') finalVal = Number(rightVal) === 0 ? 0 : cur / Number(rightVal);
        finalVal = coerceVarValue(runtime, expr.target.name, finalVal);
        setVar(runtime, expr.target.name, finalVal, scopes);
        return finalVal;
      }
      if (expr.target.kind === 'index' && expr.target.target.kind === 'var') {
        const arr = lookupVar(runtime, expr.target.target.name, scopes);
        const idx = Number(evalExpr(runtime, expr.target.index, scopes));
        if (Array.isArray(arr)) arr[idx] = rightVal;
        return rightVal;
      }
      return rightVal;
    }
    case 'ternary':
      return evalExpr(runtime, expr.test, scopes)
        ? evalExpr(runtime, expr.cons, scopes)
        : evalExpr(runtime, expr.alt, scopes);
    case 'binary': {
      if (expr.op === '&&') {
        return Boolean(evalExpr(runtime, expr.left, scopes)) && Boolean(evalExpr(runtime, expr.right, scopes));
      }
      if (expr.op === '||') {
        return Boolean(evalExpr(runtime, expr.left, scopes)) || Boolean(evalExpr(runtime, expr.right, scopes));
      }
      const l = evalExpr(runtime, expr.left, scopes);
      const r = evalExpr(runtime, expr.right, scopes);
      switch (expr.op) {
        case '+':
          return typeof l === 'string' || typeof r === 'string' ? `${l}${r}` : Number(l) + Number(r);
        case '-':
          return Number(l) - Number(r);
        case '*':
          return Number(l) * Number(r);
        case '/':
          return Number(r) === 0 ? 0 : Number(l) / Number(r);
        case '%':
          return Number(r) === 0 ? 0 : Number(l) % Number(r);
        case '==':
          return l == r;
        case '!=':
          return l != r;
        case '<':
          return Number(l) < Number(r);
        case '>':
          return Number(l) > Number(r);
        case '<=':
          return Number(l) <= Number(r);
        case '>=':
          return Number(l) >= Number(r);
        case '&':
          return Number(l) & Number(r);
        case '|':
          return Number(l) | Number(r);
        case '<<':
          return Number(l) << Number(r);
        case '>>':
          return Number(l) >> Number(r);
        default:
          return 0;
      }
    }
    case 'call':
      return evalCall(runtime, expr.object, expr.callee, expr.args, scopes, assignedName);
  }
}

function formatPrintArg(v: any): string {
  if (typeof v === 'number') {
    if (Number.isNaN(v)) return 'nan';
    if (!Number.isFinite(v)) return v > 0 ? 'inf' : '-inf';
    if (!Number.isInteger(v)) return v.toFixed(1);
    return String(v);
  }
  return String(v);
}

function evalCall(
  runtime: SimulatorRuntime,
  obj: string | undefined,
  callee: string,
  argExprs: ExprNode[],
  scopes: Map<string, any>[],
  assignedName?: string,
): any {
  const args = argExprs.map((a) => evalExpr(runtime, a, scopes));

  // Object constructors
  if (callee.startsWith('__ctor_')) {
    if (callee === '__ctor_Adafruit_NeoPixel' && assignedName) {
      const count = Number(args[0] ?? 8);
      const pin = Number(args[1] ?? 26);
      runtime.neopixelCountByVar[assignedName] = count;
      runtime.neopixelPinByVar[assignedName] = pin;
      runtime.neopixelBuffers[pin] = Array(count).fill('#18181B');
      runtime.neopixelOutput[pin] = Array(count).fill('#18181B');
    } else if (callee === '__ctor_LiquidCrystal_I2C' && assignedName) {
      runtime.lcdVarNames.add(assignedName);
    } else if (callee === '__ctor_DHT' && assignedName) {
      const pin = Number(args[0] ?? 14);
      runtime.dhtPinByVar[assignedName] = pin;
    }
    return { __type: callee.replace('__ctor_', ''), args };
  }

  // Serial
  if (obj === 'Serial') {
    if (callee === 'begin') return 0;
    if (callee === 'print') {
      runtime.serialBuffer += args.map(formatPrintArg).join('');
      return 0;
    }
    if (callee === 'println') {
      const line = runtime.serialBuffer + args.map(formatPrintArg).join('');
      runtime.serialBuffer = '';
      runtime.serialLogs.push({
        id: runtime.serialCounter++,
        timeMs: Math.round(runtime.elapsedMs),
        text: line,
      });
      if (runtime.serialLogs.length > 80) runtime.serialLogs.shift();
      return 0;
    }
  }

  // WiFi STA / ESP-NOW radio helper methods
  if (obj === 'WiFi') {
    if (callee === 'mode') {
      runtime.wifiMode = Number(args[0] ?? 1);
      return 1;
    }
    if (callee === 'begin') {
      const ssid = String(args[0] ?? '');
      const pass = String(args[1] ?? '');
      const apOnline = runtime.envInputs.wifiApOnline !== false;
      const expectedSsid = runtime.envInputs.wifiSsid ?? 'ESP32_Lab_WiFi';
      const expectedPass = runtime.envInputs.wifiPass ?? '12345678';
      const ok = apOnline && ssid === expectedSsid && (!expectedPass || pass === expectedPass);
      runtime.wifiConnected = ok;
      runtime.wifiSsid = ok ? ssid : '';
      runtime.wifiIp = ok ? `192.168.1.${runtime.boardId === 'esp32' ? 101 : 102}` : '0.0.0.0';
      if (!ok) {
        addRuntimeWarning(
          runtime,
          `WiFi.begin("${ssid}") did not connect (check AP SSID "${expectedSsid}" and password)`,
        );
      }
      return ok ? CONSTANTS.WL_CONNECTED : CONSTANTS.WL_DISCONNECTED;
    }
    if (callee === 'status') {
      return runtime.wifiConnected ? CONSTANTS.WL_CONNECTED : CONSTANTS.WL_DISCONNECTED;
    }
    if (callee === 'localIP') {
      return runtime.wifiConnected ? runtime.wifiIp : '0.0.0.0';
    }
    if (callee === 'macAddress') {
      return runtime.wifiMac;
    }
    if (callee === 'channel') {
      if (args[0] !== undefined) runtime.wifiChannel = Math.max(1, Math.min(13, Number(args[0])));
      return runtime.wifiChannel;
    }
    if (callee === 'disconnect') {
      runtime.wifiConnected = false;
      runtime.wifiIp = '0.0.0.0';
      return 1;
    }
  }

  // MicroSD SPI (SD.begin / SD.open / SD.exists / SD.remove)
  if (obj === 'SD') {
    if (callee === 'begin') {
      const csPin = args[0] !== undefined ? Number(args[0]) : 5;
      const sdComps = runtime.components.filter((c) => c.type === 'microsd');
      if (sdComps.length > 0) {
        const wired = sdComps.some(
          (c) =>
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'cs') === csPin &&
            checkComponentPower(runtime.netlist, c.id).powered,
        );
        runtime.sdMounted = wired;
        runtime.sdCsPin = wired ? csPin : null;
        if (wired) runtime.sdActiveUntilMs = runtime.elapsedMs + 500;
        else addRuntimeWarning(runtime, `SD.begin(${csPin}) failed: check MicroSD VCC, GND, and CS wiring`);
        return wired;
      }
      runtime.sdMounted = true;
      runtime.sdCsPin = csPin;
      runtime.sdActiveUntilMs = runtime.elapsedMs + 500;
      return true;
    }
    if (callee === 'open') {
      if (!runtime.sdMounted) return 0;
      const rawPath = String(args[0] ?? '/data.txt');
      const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const mode = Number(args[1] ?? 0);
      if (mode === 0) {
        if (runtime.sdFiles[path] === undefined) return 0;
      } else if (runtime.sdFiles[path] === undefined) {
        runtime.sdFiles[path] = '';
      }
      runtime.sdActiveUntilMs = runtime.elapsedMs + 450;
      return { __type: 'SDFile', path, open: true, cursor: 0 };
    }
    if (callee === 'exists') {
      if (!runtime.sdMounted) return false;
      const rawPath = String(args[0] ?? '');
      const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      return runtime.sdFiles[path] !== undefined;
    }
    if (callee === 'remove') {
      if (!runtime.sdMounted) return false;
      const rawPath = String(args[0] ?? '');
      const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const had = runtime.sdFiles[path] !== undefined;
      delete runtime.sdFiles[path];
      runtime.sdActiveUntilMs = runtime.elapsedMs + 350;
      return had;
    }
  }

  // Object methods (SDFile, Servo, DHT, OLED display, LCD 16x2, NeoPixel strip)
  if (obj) {
    const objVal = lookupVar(runtime, obj, scopes);
    if (objVal && typeof objVal === 'object' && objVal.__type === 'SDFile') {
      const path = String(objVal.path);
      if (callee === 'print' || callee === 'println') {
        if (!objVal.open) return 0;
        const txt = args.map(formatPrintArg).join('') + (callee === 'println' ? '\n' : '');
        runtime.sdFiles[path] = (runtime.sdFiles[path] ?? '') + txt;
        if (runtime.sdFiles[path].length > 4096) {
          runtime.sdFiles[path] = runtime.sdFiles[path].slice(-4096);
        }
        runtime.sdActiveUntilMs = runtime.elapsedMs + 450;
        return txt.length;
      }
      if (callee === 'close') {
        objVal.open = false;
        return 0;
      }
      if (callee === 'available') {
        const content = runtime.sdFiles[path] ?? '';
        return Math.max(0, content.length - Number(objVal.cursor ?? 0));
      }
      if (callee === 'size') {
        return (runtime.sdFiles[path] ?? '').length;
      }
      if (callee === 'position') {
        return Number(objVal.cursor ?? 0);
      }
      if (callee === 'seek') {
        const content = runtime.sdFiles[path] ?? '';
        const target = Math.max(0, Math.min(content.length, Math.trunc(Number(args[0] ?? 0))));
        objVal.cursor = target;
        return true;
      }
      if (callee === 'peek') {
        const content = runtime.sdFiles[path] ?? '';
        const cur = Number(objVal.cursor ?? 0);
        if (cur >= content.length) return -1;
        return content.charCodeAt(cur);
      }
      if (callee === 'read') {
        const content = runtime.sdFiles[path] ?? '';
        const cur = Number(objVal.cursor ?? 0);
        if (cur >= content.length) return -1;
        const code = content.charCodeAt(cur);
        objVal.cursor = cur + 1;
        runtime.sdActiveUntilMs = runtime.elapsedMs + 250;
        return code;
      }
      if (callee === 'readString') {
        const content = runtime.sdFiles[path] ?? '';
        const out = content.slice(Number(objVal.cursor ?? 0));
        objVal.cursor = content.length;
        runtime.sdActiveUntilMs = runtime.elapsedMs + 350;
        return out;
      }
      if (callee === 'readStringUntil') {
        const content = runtime.sdFiles[path] ?? '';
        const cur = Number(objVal.cursor ?? 0);
        const delim =
          typeof args[0] === 'number'
            ? String.fromCharCode(args[0])
            : String(args[0] ?? '\n').charAt(0) || '\n';
        const hitIdx = content.indexOf(delim, cur);
        runtime.sdActiveUntilMs = runtime.elapsedMs + 300;
        if (hitIdx >= 0) {
          const out = content.slice(cur, hitIdx);
          objVal.cursor = hitIdx + 1;
          return out;
        }
        const out = content.slice(cur);
        objVal.cursor = content.length;
        return out;
      }
      if (callee === 'name') {
        return path.split('/').pop() || path;
      }
    }

    if (runtime.lcdVarNames.has(obj)) {
      const lcdComps = runtime.components.filter((c) => c.type === 'lcd1602');
      const lcdPoweredAndWired =
        lcdComps.length === 0 ||
        lcdComps.some(
          (c) =>
            checkComponentPower(runtime.netlist, c.id).powered &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === 21 &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === 22,
        );
      if (callee === 'init' || callee === 'begin' || callee === 'backlight') return 0;
      if (callee === 'clear') {
        runtime.lcdLines = ['', ''];
        runtime.lcdCursorCol = 0;
        runtime.lcdCursorRow = 0;
        return 0;
      }
      if (callee === 'setCursor') {
        runtime.lcdCursorCol = Math.max(0, Math.min(15, Number(args[0] ?? 0)));
        runtime.lcdCursorRow = Math.max(0, Math.min(1, Number(args[1] ?? 0)));
        return 0;
      }
      if (callee === 'print' || callee === 'println') {
        if (!lcdPoweredAndWired) {
          runtime.lcdLines = ['', ''];
          addRuntimeWarning(runtime, 'LCD1602 not powered or I2C (SDA=21, SCL=22) disconnected');
          return 0;
        }
        const txt = args.map(formatPrintArg).join('');
        const row = runtime.lcdCursorRow;
        const col = runtime.lcdCursorCol;
        const existing = runtime.lcdLines[row].padEnd(16, ' ');
        const updated = (existing.slice(0, col) + txt + existing.slice(col + txt.length)).slice(0, 16);
        runtime.lcdLines[row] = updated;
        runtime.lcdCursorCol = Math.min(16, col + txt.length);
        return 0;
      }
    }
    // Servo
    if (callee === 'attach') {
      const pin = Number(args[0] ?? 13);
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked Servo.attach(${pin}): GPIO${pin} is INPUT-ONLY on ESP32 (cannot output PWM)`,
        );
        return 0;
      }
      runtime.servoPinByVar[obj] = pin;
      runtime.servoAngles[pin] = runtime.servoAngles[pin] ?? 90;
      return 0;
    }
    if (callee === 'write') {
      const pin = runtime.servoPinByVar[obj] ?? 13;
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked Servo.write() on GPIO${pin}: input-only pin cannot drive servo PWM`,
        );
        return 0;
      }
      const servoComps = runtime.components.filter(
        (c) => c.type === 'servo' || c.type === 'robot_arm',
      );
      if (servoComps.length > 0) {
        const poweredOnPin = servoComps.some((c) => {
          if (!checkComponentPower(runtime.netlist, c.id).powered) return false;
          if (c.type === 'servo') return getConnectedEsp32Gpio(runtime.netlist, c.id, 'sig') === pin;
          return (
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'base') === pin ||
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'grip') === pin
          );
        });
        if (!poweredOnPin) {
          addRuntimeWarning(runtime, `Servo on GPIO${pin} has missing VCC, GND, or signal wire`);
          return 0;
        }
      }
      const angle = Math.max(0, Math.min(180, Number(args[0] ?? 90)));
      runtime.servoAngles[pin] = angle;
      return 0;
    }
    if (callee === 'read') {
      const pin = runtime.servoPinByVar[obj] ?? 13;
      return runtime.servoAngles[pin] ?? 90;
    }

    // DHT22 / DHT11 (enforces real VCC + GND + bidirectional DATA wire; returns NaN when faulted)
    if (callee === 'readTemperature' || callee === 'readHumidity') {
      const dhtComps = runtime.components.filter((c) => c.type === 'dht22');
      const expectedPin = runtime.dhtPinByVar[obj];
      if (dhtComps.length > 0) {
        let validDht = false;
        let faultDetail = 'DHT22 disconnected (returns NaN)';
        for (const c of dhtComps) {
          const dataGpio = getConnectedEsp32Gpio(runtime.netlist, c.id, 'data');
          const pinMatches = expectedPin === undefined ? dataGpio !== null : dataGpio === expectedPin;
          if (!pinMatches || dataGpio === null) {
            faultDetail = `${c.label}: DATA wire missing or not on GPIO${expectedPin ?? '?'} (returns NaN)`;
            continue;
          }
          if (ESP32_INPUT_ONLY_GPIOS.has(dataGpio)) {
            faultDetail = `${c.label}: DATA on input-only GPIO${dataGpio} cannot send start pulse (returns NaN)`;
            continue;
          }
          const pwr = checkComponentPower(runtime.netlist, c.id);
          if (!pwr.powered) {
            faultDetail = `${c.label}: missing ${pwr.missingPins.join('/')} power wire (returns NaN)`;
            continue;
          }
          validDht = true;
          break;
        }
        if (!validDht) {
          addRuntimeWarning(runtime, faultDetail);
          return Number.NaN;
        }
      }
      return callee === 'readTemperature'
        ? runtime.envInputs.temperatureC
        : runtime.envInputs.humidityPct;
    }

    // Adafruit_INA219 I2C Current / Voltage / Power Sensor
    if (objVal && typeof objVal === 'object' && objVal.__type === 'Adafruit_INA219') {
      const inaComps = runtime.components.filter((c) => c.type === 'ina219');
      const inaReady =
        inaComps.length === 0 ||
        inaComps.some(
          (c) =>
            checkComponentPower(runtime.netlist, c.id).powered &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === 21 &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === 22,
        );
      if (callee === 'begin') {
        if (!inaReady) addRuntimeWarning(runtime, 'INA219 begin() failed: check VCC, GND, SDA(21), SCL(22)');
        return inaReady;
      }
      if (!inaReady) return 0;

      const shuntClosed =
        inaComps.length === 0 || inaComps.some((c) => isIna219ShuntClosed(runtime.netlist, c.id));
      const hasSolar = runtime.components.some((c) => c.type === 'solar_panel');
      const busVoltage = hasSolar
        ? Number((3.6 + (runtime.envInputs.lightLux / 1000) * 2.4).toFixed(2))
        : runtime.pumpActive
          ? 4.85
          : 5.02;

      if (callee === 'getBusVoltage_V') {
        return shuntClosed ? busVoltage : 0;
      }
      if (callee === 'getCurrent_mA' || callee === 'getPower_mW') {
        if (!shuntClosed) {
          addRuntimeWarning(runtime, 'INA219 VIN+/VIN- high-side shunt circuit is open (0 mA)');
          return 0;
        }
        const baseMa = 65;
        const pumpMa = runtime.pumpActive ? Math.round(runtime.pumpVelocity * 320) : 0;
        const fanMa = runtime.components.some((c) => {
          if (c.type !== 'dc_fan') return false;
          const relayPwr = evaluateRelaySwitchedPower(runtime.netlist, runtime.pins, c.id, 'vcc');
          if (relayPwr.switchedByRelay) {
            if (!relayPwr.energized) return false;
            const g = getConnectedEsp32Gpio(runtime.netlist, c.id, 'in');
            if (g === null) return true;
            return (runtime.pins[g]?.digital ?? 0) > 0 || (runtime.pins[g]?.pwmDuty ?? 0) > 0;
          }
          if (!checkComponentPower(runtime.netlist, c.id).powered) return false;
          const g = getConnectedEsp32Gpio(runtime.netlist, c.id, 'in');
          return g !== null && ((runtime.pins[g]?.digital ?? 0) > 0 || (runtime.pins[g]?.pwmDuty ?? 0) > 0);
        })
          ? 180
          : 0;
        const servoMa = Object.keys(runtime.servoAngles).length * 45;
        const totalMa = baseMa + pumpMa + fanMa + servoMa;
        if (callee === 'getCurrent_mA') return totalMa;
        return Math.round(busVoltage * totalMa);
      }
    }

    // OLED SSD1306
    if (callee === 'begin') return true;
    if (callee === 'clearDisplay') {
      runtime.oledPending = [];
      runtime.oledCursorX = 0;
      runtime.oledCursorY = 0;
      return 0;
    }
    if (callee === 'setTextSize') {
      runtime.oledTextSize = Math.max(1, Number(args[0] ?? 1));
      return 0;
    }
    if (callee === 'setTextColor') return 0;
    if (callee === 'setCursor') {
      runtime.oledCursorX = Number(args[0] ?? 0);
      runtime.oledCursorY = Number(args[1] ?? 0);
      return 0;
    }
    if (callee === 'print' || callee === 'println') {
      const txt = args.map(formatPrintArg).join('');
      runtime.oledPending.push({
        type: 'text',
        x: runtime.oledCursorX,
        y: runtime.oledCursorY,
        size: runtime.oledTextSize,
        text: txt,
      });
      if (callee === 'println') {
        runtime.oledCursorX = 0;
        runtime.oledCursorY += runtime.oledTextSize * 10;
      } else {
        runtime.oledCursorX += txt.length * runtime.oledTextSize * 6;
      }
      return 0;
    }
    if (callee === 'drawRect' || callee === 'fillRect') {
      runtime.oledPending.push({
        type: callee === 'drawRect' ? 'rect' : 'fillRect',
        x: Number(args[0] ?? 0),
        y: Number(args[1] ?? 0),
        w: Number(args[2] ?? 10),
        h: Number(args[3] ?? 10),
      });
      return 0;
    }
    if (callee === 'drawCircle' || callee === 'fillCircle') {
      runtime.oledPending.push({
        type: callee === 'drawCircle' ? 'circle' : 'fillCircle',
        x: Number(args[0] ?? 0),
        y: Number(args[1] ?? 0),
        r: Number(args[2] ?? 5),
      });
      return 0;
    }
    if (callee === 'drawLine') {
      runtime.oledPending.push({
        type: 'line',
        x: Number(args[0] ?? 0),
        y: Number(args[1] ?? 0),
        x2: Number(args[2] ?? 10),
        y2: Number(args[3] ?? 10),
      });
      return 0;
    }
    if (callee === 'display') {
      const oledComps = runtime.components.filter((c) => c.type === 'oled');
      const oledReady =
        oledComps.length === 0 ||
        oledComps.some(
          (c) =>
            checkComponentPower(runtime.netlist, c.id).powered &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === 21 &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === 22,
        );
      if (!oledReady) {
        runtime.oledDisplay = [];
        addRuntimeWarning(runtime, 'OLED SSD1306 not powered or I2C (SDA=21, SCL=22) disconnected');
        return 0;
      }
      runtime.oledDisplay = [...runtime.oledPending];
      return 0;
    }

    // NeoPixel
    if (callee === 'Color') {
      const r = Math.max(0, Math.min(255, Math.round(Number(args[0] ?? 0))));
      const g = Math.max(0, Math.min(255, Math.round(Number(args[1] ?? 0))));
      const b = Math.max(0, Math.min(255, Math.round(Number(args[2] ?? 0))));
      return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
    }
    if (callee === 'setPixelColor') {
      const pin = runtime.neopixelPinByVar[obj] ?? 26;
      const idx = Number(args[0] ?? 0);
      if (!runtime.neopixelBuffers[pin]) runtime.neopixelBuffers[pin] = Array(8).fill('#18181B');
      let hex = '#18181B';
      if (typeof args[1] === 'string') {
        hex = args[1];
      } else {
        const r = Math.max(0, Math.min(255, Math.round(Number(args[1] ?? 0))));
        const g = Math.max(0, Math.min(255, Math.round(Number(args[2] ?? 0))));
        const b = Math.max(0, Math.min(255, Math.round(Number(args[3] ?? 0))));
        hex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
      }
      if (idx >= 0 && idx < runtime.neopixelBuffers[pin].length) {
        runtime.neopixelBuffers[pin][idx] = hex;
      }
      return 0;
    }
    if (callee === 'clear') {
      const pin = runtime.neopixelPinByVar[obj] ?? 26;
      const len = runtime.neopixelCountByVar[obj] ?? 8;
      runtime.neopixelBuffers[pin] = Array(len).fill('#18181B');
      return 0;
    }
    if (callee === 'show') {
      const pin = runtime.neopixelPinByVar[obj] ?? 26;
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked NeoPixel.show() on GPIO${pin}: input-only pin cannot drive DIN`,
        );
        return 0;
      }
      const neoComps = runtime.components.filter((c) => c.type === 'neopixel');
      const neoReady =
        neoComps.length === 0 ||
        neoComps.some(
          (c) =>
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'din') === pin &&
            checkComponentPower(runtime.netlist, c.id).powered,
        );
      if (!neoReady) {
        const len = runtime.neopixelCountByVar[obj] ?? 8;
        runtime.neopixelOutput[pin] = Array(len).fill('#18181B');
        addRuntimeWarning(runtime, `NeoPixel on GPIO${pin} missing VCC/GND or DIN wire`);
        return 0;
      }
      if (runtime.neopixelBuffers[pin]) {
        runtime.neopixelOutput[pin] = [...runtime.neopixelBuffers[pin]];
      }
      return 0;
    }
    if (callee === 'setBrightness') return 0;
    if (callee === 'numPixels') return runtime.neopixelCountByVar[obj] ?? 8;
  }

  // Global Arduino/ESP32 functions
  switch (callee) {
    case 'pinMode': {
      const pin = Number(args[0]);
      const modeVal = Number(args[1]);
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        if (runtime.pins[pin]) {
          runtime.pins[pin].mode = 'INPUT';
          runtime.pins[pin].digital = 0;
          runtime.pins[pin].pwmDuty = 0;
        }
        if (modeVal === 1) {
          addRuntimeWarning(
            runtime,
            `GPIO${pin} is INPUT-ONLY on ESP32 (34/35/36/39 cannot be configured as OUTPUT)`,
          );
        } else if (modeVal === 2) {
          addRuntimeWarning(
            runtime,
            `GPIO${pin} has no internal pull-up resistor on ESP32 (input-only pin)`,
          );
        }
        return 0;
      }
      if (runtime.pins[pin]) {
        runtime.pins[pin].mode =
          modeVal === 1 ? 'OUTPUT' : modeVal === 2 ? 'INPUT_PULLUP' : 'INPUT';
        if (modeVal === 2) runtime.pins[pin].digital = 1;
      }
      return 0;
    }
    case 'digitalWrite': {
      const pin = Number(args[0]);
      const val = Number(args[1]) ? 1 : 0;
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        if (runtime.pins[pin]) {
          runtime.pins[pin].digital = 0;
          runtime.pins[pin].pwmDuty = 0;
        }
        addRuntimeWarning(
          runtime,
          `Blocked digitalWrite(${pin}, ${val ? 'HIGH' : 'LOW'}): GPIO${pin} is INPUT-ONLY on ESP32 (34/35/36/39 cannot drive HIGH/LOW)`,
        );
        return 0;
      }
      if (runtime.pins[pin]) {
        runtime.pins[pin].digital = val;
        runtime.pins[pin].pwmDuty = val ? 255 : 0;
      }
      // Active piezo buzzer driven via digitalWrite(pin, HIGH/LOW)
      const wiredBuzzer = runtime.components.some(
        (c) =>
          c.type === 'buzzer' &&
          getConnectedEsp32Gpio(runtime.netlist, c.id, 'sig') === pin &&
          checkComponentPower(runtime.netlist, c.id).powered,
      );
      if (wiredBuzzer) {
        if (val) {
          if (runtime.pins[pin]) runtime.pins[pin].toneFreq = 2400;
          runtime.buzzerFreq = 2400;
          runtime.buzzerUntilMs = runtime.elapsedMs + 5000;
        } else {
          if (runtime.pins[pin]) runtime.pins[pin].toneFreq = 0;
          runtime.buzzerFreq = 0;
          runtime.buzzerUntilMs = 0;
        }
      }
      return 0;
    }
    case 'digitalRead': {
      const pin = Number(args[0]);
      const pState = runtime.pins[pin];
      for (const comp of runtime.components) {
        if (comp.type === 'button') {
          const sigGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'sig');
          if (sigGpio === pin) {
            const hasGnd = checkComponentPower(runtime.netlist, comp.id).powered;
            const pressed = Boolean(runtime.envInputs.buttonStates[comp.id]) && hasGnd;
            if (pState?.mode === 'INPUT_PULLUP') return pressed ? 0 : 1;
            return pressed ? 1 : 0;
          }
        }
        if (comp.type === 'pir') {
          const outGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'out');
          if (outGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            return runtime.envInputs.motionDetected ? 1 : 0;
          }
        }
        if (comp.type === 'radar') {
          const outGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'out');
          if (outGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            return runtime.envInputs.radarDetected ? 1 : 0;
          }
        }
        if (comp.type === 'ldr') {
          const aoGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'ao');
          if (aoGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            return runtime.envInputs.lightLux < 300 ? 1 : 0;
          }
        }
        if (comp.type === 'water_level_sensor') {
          const doGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'do');
          if (doGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            return runtime.waterLevelPct >= 70 ? 1 : 0;
          }
        }
        if (comp.type === 'soil_moisture') {
          const aoGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'ao');
          if (aoGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            const soilPct = runtime.envInputs.soilMoisturePct ?? 42;
            return soilPct < 45 ? 1 : 0;
          }
        }
        if (comp.type === 'mq2_gas') {
          const doGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'do');
          if (doGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            const gasPpm = runtime.envInputs.gasPpm ?? 180;
            return gasPpm >= 400 ? 1 : 0;
          }
        }
      }
      return pState ? pState.digital : 0;
    }
    case 'analogRead': {
      const pin = Number(args[0]);
      for (const comp of runtime.components) {
        if (comp.type === 'potentiometer') {
          const sigGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'sig');
          if (sigGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            return Math.round(runtime.envInputs.potValues[comp.id] ?? 2048);
          }
        }
        if (comp.type === 'ldr') {
          const aoGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'ao');
          if (aoGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            return Math.round(Math.max(0, Math.min(4095, (runtime.envInputs.lightLux / 1000) * 4095)));
          }
        }
        if (comp.type === 'water_level_sensor') {
          const aoGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'ao');
          if (aoGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            return Math.round(Math.max(0, Math.min(4095, (runtime.waterLevelPct / 100) * 4095)));
          }
        }
        if (comp.type === 'soil_moisture') {
          const aoGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'ao');
          if (aoGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            // Capacitive sensor reads dedicated soilMoisturePct independently from DHT22 humidity
            const soilPct = Math.max(0, Math.min(100, runtime.envInputs.soilMoisturePct ?? 42));
            const dryFactor = (100 - soilPct) / 100;
            return Math.round(1150 + dryFactor * 2650);
          }
        }
        if (comp.type === 'solar_panel') {
          const senseGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'sense');
          if (senseGpio === pin) {
            const up = getRotatedUpNormal(
              getEffectiveRotXDeg(comp),
              comp.rotationDeg,
              getEffectiveRotZDeg(comp),
            );
            const tiltFactor = Math.max(0.25, Math.min(1, up.y));
            const luxNorm = Math.max(0, Math.min(1, runtime.envInputs.lightLux / 1000));
            return Math.round(luxNorm * tiltFactor * 4095);
          }
        }
        if (comp.type === 'mq2_gas') {
          const aoGpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'ao');
          if (aoGpio === pin) {
            if (!checkComponentPower(runtime.netlist, comp.id).powered) return 0;
            // Independent MQ-2 gas/smoke ppm input (0..1000 ppm)
            const gasNorm = Math.max(0, Math.min(1, (runtime.envInputs.gasPpm ?? 180) / 1000));
            return Math.round(400 + gasNorm * 3400);
          }
        }
      }
      return 0;
    }
    case 'analogWrite': {
      const pin = Number(args[0]);
      const duty = Math.max(0, Math.min(255, Math.round(Number(args[1] ?? 0))));
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked analogWrite(${pin}, ${duty}): GPIO${pin} is INPUT-ONLY on ESP32 (cannot output PWM)`,
        );
        return 0;
      }
      if (runtime.pins[pin]) {
        runtime.pins[pin].mode = 'PWM';
        runtime.pins[pin].pwmDuty = duty;
        runtime.pins[pin].digital = duty > 127 ? 1 : 0;
      }
      return 0;
    }
    case 'ledcSetup':
      return 0;
    case 'ledcAttachPin': {
      const pin = Number(args[0]);
      const ch = Number(args[1]);
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked ledcAttachPin(${pin}, ${ch}): GPIO${pin} is INPUT-ONLY on ESP32`,
        );
        return 0;
      }
      runtime.ledcChannels[ch] = pin;
      return 0;
    }
    case 'ledcWrite': {
      const ch = Number(args[0]);
      const duty = Math.max(0, Math.min(255, Math.round(Number(args[1] ?? 0))));
      const pin = runtime.ledcChannels[ch];
      if (pin !== undefined && ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked ledcWrite() on GPIO${pin}: input-only pin cannot output PWM`,
        );
        return 0;
      }
      if (pin !== undefined && runtime.pins[pin]) {
        runtime.pins[pin].mode = 'PWM';
        runtime.pins[pin].pwmDuty = duty;
        runtime.pins[pin].digital = duty > 0 ? 1 : 0;
      }
      return 0;
    }
    case 'ledcWriteTone': {
      const ch = Number(args[0]);
      const freq = Math.max(0, Number(args[1] ?? 0));
      const pin = runtime.ledcChannels[ch];
      if (pin !== undefined && ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(runtime, `Blocked ledcWriteTone() on input-only GPIO${pin}`);
        return 0;
      }
      if (pin !== undefined && runtime.pins[pin]) {
        runtime.pins[pin].toneFreq = freq;
      }
      const buzzers = runtime.components.filter((c) => c.type === 'buzzer');
      const buzzerWired =
        buzzers.length === 0 ||
        (pin !== undefined &&
          buzzers.some(
            (c) =>
              getConnectedEsp32Gpio(runtime.netlist, c.id, 'sig') === pin &&
              checkComponentPower(runtime.netlist, c.id).powered,
          ));
      if (buzzerWired) {
        runtime.buzzerFreq = freq;
        runtime.buzzerUntilMs = freq > 0 ? runtime.elapsedMs + 5000 : 0;
      }
      return 0;
    }
    case 'tone': {
      const pin = Number(args[0]);
      const freq = Math.max(0, Number(args[1] ?? 440));
      const dur = args[2] !== undefined ? Number(args[2]) : 5000;
      if (ESP32_INPUT_ONLY_GPIOS.has(pin)) {
        addRuntimeWarning(runtime, `Blocked tone(${pin}, ${freq}): GPIO${pin} is INPUT-ONLY on ESP32`);
        return 0;
      }
      if (runtime.pins[pin]) runtime.pins[pin].toneFreq = freq;
      const buzzers = runtime.components.filter((c) => c.type === 'buzzer');
      const buzzerWired =
        buzzers.length === 0 ||
        buzzers.some(
          (c) =>
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sig') === pin &&
            checkComponentPower(runtime.netlist, c.id).powered,
        );
      if (buzzerWired) {
        runtime.buzzerFreq = freq;
        runtime.buzzerUntilMs = runtime.elapsedMs + dur;
      }
      return 0;
    }
    case 'noTone': {
      const pin = Number(args[0]);
      if (runtime.pins[pin]) runtime.pins[pin].toneFreq = 0;
      runtime.buzzerFreq = 0;
      runtime.buzzerUntilMs = 0;
      return 0;
    }
    case 'pulseIn': {
      // Simulate HC-SR04 echo pulse duration in microseconds (~58.2 us per cm)
      const echoPin = Number(args[0]);
      const hcsrComps = runtime.components.filter((c) => c.type === 'hcsr04');
      if (hcsrComps.length > 0 && Number.isFinite(echoPin)) {
        const isWired = hcsrComps.some((c) => {
          const echoG = getConnectedEsp32Gpio(runtime.netlist, c.id, 'echo');
          const trigG = getConnectedEsp32Gpio(runtime.netlist, c.id, 'trig');
          return (
            echoG === echoPin &&
            trigG !== null &&
            !ESP32_INPUT_ONLY_GPIOS.has(trigG) &&
            checkComponentPower(runtime.netlist, c.id).powered
          );
        });
        if (!isWired) return 0;
      }
      return Math.round(runtime.envInputs.distanceCm * 58.2);
    }
    case 'delay': {
      const ms = Math.max(0, Number(args[0] ?? 0));
      runtime.waitUntilMs = runtime.elapsedMs + ms;
      return '__YIELD_DELAY__';
    }
    case 'delayMicroseconds':
      return 0;
    case 'millis':
      return Math.round(runtime.elapsedMs);
    case 'micros':
      return Math.round(runtime.elapsedMs * 1000);
    case 'map': {
      const [x, inMin, inMax, outMin, outMax] = args.map(Number);
      if (inMax === inMin) return outMin;
      return Math.round(((x - inMin) * (outMax - outMin)) / (inMax - inMin) + outMin);
    }
    case 'constrain': {
      const [x, a, b] = args.map(Number);
      return Math.max(a, Math.min(b, x));
    }
    case 'min':
      return Math.min(Number(args[0]), Number(args[1]));
    case 'max':
      return Math.max(Number(args[0]), Number(args[1]));
    case 'abs':
      return Math.abs(Number(args[0]));
    case 'isnan':
      return Number.isNaN(Number(args[0])) ? 1 : 0;
    case 'isfinite':
      return Number.isFinite(Number(args[0])) ? 1 : 0;
    case 'sin':
      return Math.sin(Number(args[0]));
    case 'cos':
      return Math.cos(Number(args[0]));
    case 'sqrt':
      return Math.sqrt(Math.max(0, Number(args[0])));
    case 'pow':
      return Math.pow(Number(args[0]), Number(args[1]));
    case 'random': {
      if (args.length === 1) return Math.floor(Math.random() * Number(args[0]));
      const minV = Number(args[0]);
      const maxV = Number(args[1]);
      return Math.floor(minV + Math.random() * (maxV - minV));
    }
    case 'String': {
      if (args.length >= 2 && typeof args[0] === 'number') {
        if (Number.isNaN(args[0])) return 'nan';
        if (!Number.isFinite(args[0])) return args[0] > 0 ? 'inf' : '-inf';
        return args[0].toFixed(Math.max(0, Math.min(6, Math.round(Number(args[1])))));
      }
      return formatPrintArg(args[0] ?? '');
    }
    case '__cast_int':
      return Math.trunc(Number(args[0] ?? 0));
    case 'sizeof':
      return typeof args[0] === 'string'
        ? args[0].length + 1
        : Array.isArray(args[0])
          ? args[0].length
          : 4;
    case 'strlen':
      return String(args[0] ?? '').length;
    case 'esp_wifi_set_channel': {
      runtime.wifiChannel = Math.max(1, Math.min(13, Number(args[0] ?? 1)));
      return CONSTANTS.ESP_OK;
    }
    case 'esp_now_init': {
      runtime.espNowReady = true;
      return CONSTANTS.ESP_OK;
    }
    case 'esp_now_deinit': {
      runtime.espNowReady = false;
      return CONSTANTS.ESP_OK;
    }
    case 'esp_now_add_peer': {
      if (!runtime.espNowReady) return CONSTANTS.ESP_FAIL;
      const mac = formatMacArg(args[0]);
      const ch = Number(args[1] ?? runtime.wifiChannel);
      const existing = runtime.espNowPeers.find((p) => p.mac === mac);
      if (existing) existing.channel = ch;
      else runtime.espNowPeers.push({ mac, channel: ch });
      return CONSTANTS.ESP_OK;
    }
    case 'esp_now_register_recv_cb': {
      const firstExpr = argExprs[0];
      if (firstExpr && firstExpr.kind === 'var') {
        runtime.espNowRecvCallbackName = firstExpr.name;
      }
      return CONSTANTS.ESP_OK;
    }
    case 'esp_now_register_send_cb': {
      const firstExpr = argExprs[0];
      if (firstExpr && firstExpr.kind === 'var') {
        runtime.espNowSendCallbackName = firstExpr.name;
      }
      return CONSTANTS.ESP_OK;
    }
    case 'esp_now_send': {
      if (!runtime.espNowReady) {
        addRuntimeWarning(runtime, 'esp_now_send() called before esp_now_init()');
        return CONSTANTS.ESP_FAIL;
      }
      const targetMac = formatMacArg(args[0]);
      const payload = String(args[1] ?? '');
      const isBroadcast = targetMac === 'FF:FF:FF:FF:FF:FF';
      const peer = runtime.espNowPeers.find((p) => p.mac === targetMac);
      if (!isBroadcast && !peer) {
        addRuntimeWarning(runtime, `esp_now_send(${targetMac}) failed: peer not registered`);
        return 12393; // ESP_ERR_ESPNOW_NOT_FOUND
      }
      const txChannel = peer?.channel ?? runtime.wifiChannel;
      runtime.sharedEspNowQueue.push({
        fromBoardId: runtime.boardId,
        fromMac: runtime.wifiMac,
        toMac: targetMac,
        channel: txChannel,
        payload,
        timeMs: Math.round(runtime.elapsedMs),
        delivered: false,
      });
      return CONSTANTS.ESP_OK;
    }
    default: {
      // User-defined helper function
      const fn = runtime.ast.functions.get(callee);
      if (fn) {
        const local = new Map<string, any>();
        fn.params.forEach((p, idx) => local.set(p, args[idx] ?? 0));
        return execFnSync(runtime, fn.body, local);
      }
      return 0;
    }
  }
}

function formatMacArg(raw: any): string {
  if (Array.isArray(raw)) {
    return raw
      .slice(0, 6)
      .map((n) => Math.max(0, Math.min(255, Number(n) & 0xff)).toString(16).toUpperCase().padStart(2, '0'))
      .join(':');
  }
  const s = String(raw ?? '').trim().toUpperCase();
  if (/^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(s)) return s;
  return s || 'FF:FF:FF:FF:FF:FF';
}

function execFnSync(runtime: SimulatorRuntime, stmt: StmtNode, scope: Map<string, any>): any {
  const scopes = [scope];
  const runStmt = (s: StmtNode): { ret?: boolean; val?: any } => {
    switch (s.kind) {
      case 'empty':
        return {};
      case 'block': {
        for (const inner of s.body) {
          const r = runStmt(inner);
          if (r.ret) return r;
        }
        return {};
      }
      case 'varDecl': {
        registerVarType(runtime, s.name, s.varType);
        const val = s.init ? coerceVarValue(runtime, s.name, evalExpr(runtime, s.init, scopes, s.name)) : 0;
        scope.set(s.name, val);
        return {};
      }
      case 'expr': {
        evalExpr(runtime, s.expr, scopes);
        return {};
      }
      case 'return':
        return { ret: true, val: s.arg ? evalExpr(runtime, s.arg, scopes) : 0 };
      case 'if': {
        if (evalExpr(runtime, s.test, scopes)) return runStmt(s.cons);
        if (s.alt) return runStmt(s.alt);
        return {};
      }
      case 'for': {
        if (s.init) runStmt(s.init);
        let guard = 0;
        while ((!s.test || evalExpr(runtime, s.test, scopes)) && guard++ < 500) {
          const r = runStmt(s.body);
          if (r.ret) return r;
          if (s.update) evalExpr(runtime, s.update, scopes);
        }
        return {};
      }
      case 'while': {
        let guard = 0;
        while (evalExpr(runtime, s.test, scopes) && guard++ < 500) {
          const r = runStmt(s.body);
          if (r.ret) return r;
        }
        return {};
      }
      default:
        return {};
    }
  };
  return runStmt(stmt).val ?? 0;
}

function deliverEspNowBus(parentRuntime: SimulatorRuntime): void {
  const allRuntimes: SimulatorRuntime[] = [
    parentRuntime,
    ...Object.values(parentRuntime.boardRuntimes ?? {}),
  ];
  for (let pass = 0; pass < 2; pass++) {
    let anyDelivered = false;
    for (const pkt of parentRuntime.sharedEspNowQueue) {
      if (pkt.delivered) continue;
      for (const target of allRuntimes) {
        if (target.boardId === pkt.fromBoardId) continue;
        if (target.phase === 'error' || !target.espNowReady) continue;
        const macMatch = pkt.toMac === 'FF:FF:FF:FF:FF:FF' || target.wifiMac === pkt.toMac;
        if (!macMatch || target.wifiChannel !== pkt.channel) continue;

        pkt.delivered = true;
        anyDelivered = true;
        parentRuntime.espNowPacketsLog.push({
          fromBoardId: pkt.fromBoardId,
          toMac: pkt.toMac,
          payload: pkt.payload,
          timeMs: pkt.timeMs,
        });
        if (parentRuntime.espNowPacketsLog.length > 50) {
          parentRuntime.espNowPacketsLog.shift();
        }
        if (target.espNowRecvCallbackName) {
          const fn = target.ast.functions.get(target.espNowRecvCallbackName);
          if (fn) {
            const local = new Map<string, any>();
            if (fn.params[0]) local.set(fn.params[0], pkt.fromMac);
            if (fn.params[1]) local.set(fn.params[1], pkt.payload);
            if (fn.params[2]) local.set(fn.params[2], pkt.payload.length);
            try {
              execFnSync(target, fn.body, local);
            } catch (err: any) {
              target.phase = 'error';
              target.error = err?.message || 'ESP-NOW callback error';
            }
          }
        }
      }
    }
    if (!anyDelivered) break;
  }
  if (parentRuntime.sharedEspNowQueue.length > 60) {
    parentRuntime.sharedEspNowQueue.splice(0, parentRuntime.sharedEspNowQueue.length - 40);
  }
}

export function stepSimulation(
  runtime: SimulatorRuntime,
  dtMs: number,
  envInputs?: EnvironmentInputs,
): SimulationState {
  if (envInputs) {
    if (
      envInputs.waterLevelPct !== undefined &&
      envInputs.waterLevelPct !== runtime.lastEnvWaterLevelPct
    ) {
      runtime.waterLevelPct = Math.max(0, Math.min(100, envInputs.waterLevelPct));
      runtime.lastEnvWaterLevelPct = envInputs.waterLevelPct;
    }
    runtime.envInputs = envInputs;
  }
  runtime.elapsedMs += dtMs;

  if (runtime.buzzerUntilMs > 0 && runtime.elapsedMs >= runtime.buzzerUntilMs) {
    runtime.buzzerFreq = 0;
    runtime.buzzerUntilMs = 0;
  }

  // Update physical 5V Water Pump impeller inertia, hydraulic head curve, upright/reach checks, Torricelli drain & overflow
  const tanks = runtime.components.filter((c) => c.type === 'prop_water_tank');
  let maxPumpFlow = 0;
  let maxTankFillRatePct = 0;
  let activeHeadFactor = 1.0;

  for (const comp of runtime.components) {
    if (comp.type !== 'water_pump') continue;
    const relayPwr = evaluateRelaySwitchedPower(runtime.netlist, runtime.pins, comp.id, 'vcc');
    const hasPower = relayPwr.switchedByRelay
      ? relayPwr.energized
      : checkComponentPower(runtime.netlist, comp.id).powered;
    if (!hasPower) continue;

    const gpio = getConnectedEsp32Gpio(runtime.netlist, comp.id, 'in');
    let flow = 0;
    if (relayPwr.switchedByRelay && gpio === null) {
      flow = relayPwr.energized ? 1 : 0;
    } else if (gpio !== null && !ESP32_INPUT_ONLY_GPIOS.has(gpio) && runtime.pins[gpio]) {
      const p = runtime.pins[gpio];
      flow = p.mode === 'PWM' ? p.pwmDuty / 255 : p.digital;
    }
    if (flow > maxPumpFlow) maxPumpFlow = flow;
    if (flow > 0.05) {
      const pumpUp = getRotatedUpNormal(
        getEffectiveRotXDeg(comp),
        comp.rotationDeg,
        getEffectiveRotZDeg(comp),
      );
      // Pump only delivers water smoothly when reasonably upright (not tipped over)
      if (pumpUp.y >= 0.65) {
        let nearestTank: PlacedComponent | null = null;
        let nearestDist = Infinity;
        for (const t of tanks) {
          const tankUp = getRotatedUpNormal(
            getEffectiveRotXDeg(t),
            t.rotationDeg,
            getEffectiveRotZDeg(t),
          );
          if (tankUp.y < 0.7) continue;
          const d = Math.hypot(comp.xMm - t.xMm, comp.zMm - t.zMm);
          if (d <= 95 && d < nearestDist) {
            nearestDist = d;
            nearestTank = t;
          }
        }

        if (nearestTank) {
          // Centrifugal head-flow curve: static head from impeller height up to tank rim/water level
          const impellerY = (comp.yMm ?? 0) + 12;
          const waterSurfaceY = (nearestTank.yMm ?? 0) + 2.9 + (runtime.waterLevelPct / 100) * 28.5;
          const deltaHeadMm = Math.max(0, waterSurfaceY + 6 - impellerY);
          const headFactor = Math.max(0.22, Math.min(1.15, 1.05 - deltaHeadMm / 130));
          const effectiveRate = flow * headFactor;
          if (effectiveRate > maxTankFillRatePct) {
            maxTankFillRatePct = effectiveRate;
            activeHeadFactor = headFactor;
          }
        }
      }
    }
  }
  const dtSec = Math.max(0, dtMs) / 1000;
  const rampRate = maxPumpFlow > runtime.pumpVelocity ? 3.8 : 2.6;
  runtime.pumpVelocity = Math.max(
    0,
    Math.min(1, runtime.pumpVelocity + (maxPumpFlow - runtime.pumpVelocity) * Math.min(1, dtSec * rampRate)),
  );
  runtime.pumpActive = maxPumpFlow > 0.05 || runtime.pumpVelocity > 0.08;
  runtime.pumpFlowLph = Math.round(runtime.pumpVelocity * activeHeadFactor * 120);

  const inflowPctPerSec = maxTankFillRatePct > 0.05 ? 14 * maxTankFillRatePct : 0;
  // Torricelli's Law: gravity drain outflow scales with sqrt(water column height)
  const drainPctPerSec = runtime.envInputs.drainValveOpen
    ? 8 * Math.sqrt(Math.max(0.05, runtime.waterLevelPct / 100))
    : 0;

  runtime.waterLevelPct = Math.max(
    0,
    Math.min(100, runtime.waterLevelPct + dtSec * (inflowPctPerSec - drainPctPerSec)),
  );
  runtime.tankOverflow =
    tanks.length > 0 && runtime.waterLevelPct >= 99.5 && inflowPctPerSec > drainPctPerSec + 0.2;

  if (runtime.phase === 'error') {
    return snapshotState(runtime);
  }

  let opsBudget = 2500;
  let loopSpins = 0;

  while (opsBudget > 0 && runtime.elapsedMs >= runtime.waitUntilMs) {
    if (runtime.stack.length === 0) {
      if (runtime.phase === 'setup') {
        runtime.phase = 'loop';
      }
      const loopFn = runtime.ast.functions.get('loop');
      if (!loopFn) break;
      loopSpins++;
      // Prevent tight infinite spin if loop() is empty or has zero delay()
      if (loopSpins > 1 && opsBudget < 2400) break;
      if (loopSpins > 8) break;
      runtime.stack.push({
        kind: 'block',
        stmts: getBlockStmts(loopFn.body),
        index: 0,
        scope: new Map(),
      });
    }

    const top = runtime.stack[runtime.stack.length - 1];
    const scopes = runtime.stack.map((f) => f.scope);

    if (top.kind === 'block') {
      const idx = top.index ?? 0;
      const stmts = top.stmts ?? [];
      if (idx >= stmts.length) {
        runtime.stack.pop();
        opsBudget--;
        continue;
      }
      const stmt = stmts[idx];
      top.index = idx + 1;
      opsBudget--;

      try {
        const yielded = dispatchStatement(runtime, stmt, scopes, top.scope);
        if (yielded) break;
      } catch (err: any) {
        runtime.phase = 'error';
        runtime.error = err?.message || 'Runtime execution error';
        break;
      }
    } else if (top.kind === 'for') {
      const forStmt = top.stmt as Extract<StmtNode, { kind: 'for' }>;
      opsBudget--;
      if (top.forPhase === 'init') {
        if (forStmt.init) dispatchStatement(runtime, forStmt.init, scopes, top.scope);
        top.forPhase = 'test';
      } else if (top.forPhase === 'test') {
        const cond = forStmt.test ? Boolean(evalExpr(runtime, forStmt.test, scopes)) : true;
        if (!cond) {
          runtime.stack.pop();
        } else {
          top.forPhase = 'update';
          runtime.stack.push({
            kind: 'block',
            stmts: getBlockStmts(forStmt.body),
            index: 0,
            scope: new Map(),
          });
        }
      } else if (top.forPhase === 'update') {
        if (forStmt.update) evalExpr(runtime, forStmt.update, scopes);
        top.forPhase = 'test';
      }
    } else if (top.kind === 'while') {
      const whileStmt = top.stmt as Extract<StmtNode, { kind: 'while' }>;
      opsBudget--;
      const cond = Boolean(evalExpr(runtime, whileStmt.test, scopes));
      if (!cond) {
        runtime.stack.pop();
      } else {
        runtime.stack.push({
          kind: 'block',
          stmts: getBlockStmts(whileStmt.body),
          index: 0,
          scope: new Map(),
        });
      }
    }
  }

  // Also step any independent secondary MCU board runtimes and route shared ESP-NOW packets
  if (runtime.boardRuntimes) {
    for (const childRt of Object.values(runtime.boardRuntimes)) {
      if (childRt.phase !== 'error') {
        stepSimulation(childRt, dtMs, runtime.envInputs);
      }
    }
  }
  if (!runtime.boardRuntimes && runtime.sharedEspNowQueue.length > 0 && runtime.boardId === 'esp32') {
    deliverEspNowBus(runtime);
  } else if (runtime.boardRuntimes && runtime.sharedEspNowQueue.length > 0) {
    deliverEspNowBus(runtime);
  }

  return snapshotState(runtime);
}

function dispatchStatement(
  runtime: SimulatorRuntime,
  stmt: StmtNode,
  scopes: Map<string, any>[],
  currentScope: Map<string, any>,
): boolean {
  switch (stmt.kind) {
    case 'empty':
      return false;
    case 'block':
      runtime.stack.push({
        kind: 'block',
        stmts: stmt.body,
        index: 0,
        scope: new Map(),
      });
      return false;
    case 'varDecl':
      registerVarType(runtime, stmt.name, stmt.varType);
      if (stmt.arrayInit) {
        currentScope.set(stmt.name, stmt.arrayInit.map((e) => evalExpr(runtime, e, scopes)));
      } else {
        const val = stmt.init
          ? coerceVarValue(runtime, stmt.name, evalExpr(runtime, stmt.init, scopes, stmt.name))
          : 0;
        currentScope.set(stmt.name, val);
      }
      return false;
    case 'expr': {
      const res = evalExpr(runtime, stmt.expr, scopes);
      return res === '__YIELD_DELAY__';
    }
    case 'if': {
      const cond = Boolean(evalExpr(runtime, stmt.test, scopes));
      if (cond) {
        runtime.stack.push({
          kind: 'block',
          stmts: getBlockStmts(stmt.cons),
          index: 0,
          scope: new Map(),
        });
      } else if (stmt.alt) {
        runtime.stack.push({
          kind: 'block',
          stmts: getBlockStmts(stmt.alt),
          index: 0,
          scope: new Map(),
        });
      }
      return false;
    }
    case 'for':
      runtime.stack.push({
        kind: 'for',
        stmt,
        forPhase: 'init',
        scope: new Map(),
      });
      return false;
    case 'while':
      runtime.stack.push({
        kind: 'while',
        stmt,
        scope: new Map(),
      });
      return false;
    case 'break': {
      while (runtime.stack.length > 0) {
        const popped = runtime.stack.pop();
        if (popped?.kind === 'for' || popped?.kind === 'while') break;
      }
      return false;
    }
    case 'continue': {
      while (runtime.stack.length > 0) {
        const peeked = runtime.stack[runtime.stack.length - 1];
        if (peeked.kind === 'for' || peeked.kind === 'while') break;
        runtime.stack.pop();
      }
      return false;
    }
    case 'return':
      runtime.stack.length = 0;
      return false;
  }
}

function snapshotState(runtime: SimulatorRuntime): SimulationState {
  const pinsCopy: Record<number, PinRuntimeState> = {};
  for (const [k, v] of Object.entries(runtime.pins)) {
    pinsCopy[Number(k)] = { ...v };
  }
  const boardStates: SimulationState['boardStates'] = {};
  if (runtime.boardRuntimes) {
    for (const [id, child] of Object.entries(runtime.boardRuntimes)) {
      boardStates[id] = {
        boardLabel: child.boardLabel,
        running: child.phase !== 'error',
        serialLogs: [...child.serialLogs],
        error: child.error,
      };
    }
  }
  return {
    running: runtime.phase !== 'error',
    elapsedMs: Math.round(runtime.elapsedMs),
    pins: pinsCopy,
    serialLogs: [...runtime.serialLogs],
    oledCommands: [...runtime.oledDisplay],
    lcdLines: [runtime.lcdLines[0], runtime.lcdLines[1]],
    servoAngles: { ...runtime.servoAngles },
    neopixelColors: { ...runtime.neopixelOutput },
    buzzerFreq: runtime.buzzerFreq,
    sdFiles: { ...runtime.sdFiles },
    sdActive: runtime.sdActiveUntilMs > runtime.elapsedMs,
    waterLevelPct: Math.round(runtime.waterLevelPct * 10) / 10,
    pumpActive: runtime.pumpActive,
    pumpFlowLph: runtime.pumpFlowLph,
    tankOverflow: runtime.tankOverflow,
    wifiConnected: runtime.wifiConnected,
    wifiSsid: runtime.wifiSsid,
    wifiIp: runtime.wifiIp,
    boardStates,
    espNowPackets: [...runtime.espNowPacketsLog],
    error: runtime.error,
    hardwareWarnings: [...runtime.hardwareWarnings],
  };
}
