import {
  BoardPose,
  ElectricalTelemetry,
  EnvironmentInputs,
  OledCommand,
  PinRuntimeState,
  PlacedComponent,
  SerialLogEntry,
  SimulationState,
  WireConnection,
} from './types';
import { evaluateHardwareBus } from './hardwareBus';
import {
  getEffectiveRotXDeg,
  getEffectiveRotZDeg,
  getRotatedUpNormal,
} from './layoutPhysics';
import {
  auditCircuitWiring,
  BoardGpioProfile,
  buildCircuitNetlist,
  checkComponentPower,
  CircuitNetlist,
  evaluateRelaySwitchedPower,
  getBoardGpioProfile,
  getConnectedEsp32Gpio,
  getConnectedGpioPeers,
  getPrimaryStandaloneMcu,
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
  hasDot?: boolean;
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
      tokens.push({ type: 'num', val: numStr, line, hasDot: numStr.includes('.') });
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
  | { kind: 'lit'; value: number | string | boolean; isFloat?: boolean }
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
  | { kind: 'block'; body: StmtNode[]; line?: number }
  | { kind: 'varDecl'; name: string; varType?: string; init?: ExprNode; arrayInit?: ExprNode[]; emptyInit?: boolean; line?: number }
  | { kind: 'expr'; expr: ExprNode; line?: number }
  | { kind: 'if'; test: ExprNode; cons: StmtNode; alt?: StmtNode; line?: number }
  | { kind: 'for'; init?: StmtNode; test?: ExprNode; update?: ExprNode; body: StmtNode; line?: number }
  | { kind: 'while'; test: ExprNode; body: StmtNode; line?: number }
  | { kind: 'return'; arg?: ExprNode; line?: number }
  | { kind: 'break'; line?: number }
  | { kind: 'continue'; line?: number }
  | { kind: 'empty'; line?: number };

interface StructFieldDef {
  name: string;
  varType: string;
  isArray?: boolean;
}

interface FunctionDef {
  name: string;
  params: string[];
  body: StmtNode;
}

interface ProgramAST {
  globals: StmtNode[];
  functions: Map<string, FunctionDef>;
  structTypes: Map<string, StructFieldDef[]>;
}

const INT_VAR_TYPES = new Set([
  'int', 'long', 'short', 'byte', 'char',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'size_t',
  'unsigned_char', 'unsigned_short', 'unsigned_int', 'unsigned_long', 'unsigned',
]);

function coerceValueForType(varType: string | undefined, val: any): any {
  if (!varType || typeof val !== 'number' || !Number.isFinite(val)) return val;
  const n = Math.trunc(val);
  switch (varType) {
    case 'uint8_t':
    case 'byte':
    case 'unsigned_char':
      return (n >>> 0) & 0xff;
    case 'int8_t':
    case 'char':
      return (n << 24) >> 24;
    case 'uint16_t':
    case 'unsigned_short':
      return (n >>> 0) & 0xffff;
    case 'int16_t':
    case 'short':
      return (n << 16) >> 16;
    case 'uint32_t':
    case 'size_t':
    case 'unsigned_long':
    case 'unsigned_int':
    case 'unsigned':
      return n >>> 0;
    case 'int':
    case 'int32_t':
    case 'long':
      return n | 0;
    default:
      return val;
  }
}

const TYPE_KEYWORDS = new Set([
  'void', 'int', 'long', 'short', 'byte', 'float', 'double', 'bool', 'boolean',
  'char', 'String', 'unsigned', 'signed',
  'uint8_t', 'int8_t', 'uint16_t', 'int16_t', 'uint32_t', 'int32_t', 'size_t',
  'Servo', 'DHT', 'Adafruit_SSD1306', 'Adafruit_NeoPixel', 'LiquidCrystal_I2C',
  'Adafruit_INA219', 'File', 'IPAddress', 'esp_now_peer_info_t',
  'esp_now_send_status_t', 'esp_now_recv_info_t', 'esp_err_t',
]);

class Parser {
  private pos = 0;
  private structTypes = new Map<string, StructFieldDef[]>();
  constructor(private tokens: Token[]) {
    this.structTypes.set('esp_now_peer_info_t', [
      { name: 'peer_addr', varType: 'uint8_t', isArray: true },
      { name: 'channel', varType: 'uint8_t' },
      { name: 'encrypt', varType: 'bool' },
    ]);
  }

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

  private isTypeKeyword(val: string): boolean {
    return TYPE_KEYWORDS.has(val) || this.structTypes.has(val);
  }

  private isTypeStart(): boolean {
    const t = this.peek();
    if (t.type !== 'id') return false;
    if (t.val === 'const' || t.val === 'static') return true;
    return this.isTypeKeyword(t.val);
  }

  private consumeTypePrefix(): string {
    let isUnsigned = false;
    while (
      this.peek().val === 'const' ||
      this.peek().val === 'static' ||
      this.peek().val === 'unsigned' ||
      this.peek().val === 'signed'
    ) {
      const mod = this.next().val;
      if (mod === 'unsigned') {
        isUnsigned = true;
        // Handle bare `unsigned x` cleanly
        if (!this.isTypeKeyword(this.peek().val)) {
          if (this.peek().val === '*' || this.peek().val === '&') this.next();
          return 'unsigned_int';
        }
      }
    }
    const base = this.next().val;
    if (this.peek().val === '*' || this.peek().val === '&') this.next();
    if (isUnsigned && (base === 'int' || base === 'long' || base === 'short' || base === 'char')) {
      return `unsigned_${base}`;
    }
    return base;
  }

  private parseStructDefinition(): StmtNode {
    const isTypedef = this.match('typedef');
    this.expect('struct');
    let tagName = '';
    if (this.peek().type === 'id' && this.peek(1).val !== '{') {
      // `struct Foo myVar;` variable declaration
      if (this.peek(1).type === 'id') {
        const typeName = this.next().val;
        const varName = this.next().val;
        this.match(';');
        return { kind: 'varDecl', name: varName, varType: typeName, line: this.peek().line };
      }
    }
    if (this.peek().type === 'id') {
      tagName = this.next().val;
    }
    this.expect('{');
    const fields: StructFieldDef[] = [];
    while (this.peek().val !== '}' && this.peek().type !== 'eof') {
      if (this.peek().val === ';') {
        this.next();
        continue;
      }
      const fType = this.consumeTypePrefix();
      const fName = this.next().val;
      let isArray = false;
      if (this.match('[')) {
        isArray = true;
        while (this.peek().val !== ']' && this.peek().type !== 'eof') this.next();
        this.match(']');
      }
      fields.push({ name: fName, varType: fType, isArray });
      while (this.match(',')) {
        const extraName = this.next().val;
        let extraArr = false;
        if (this.match('[')) {
          extraArr = true;
          while (this.peek().val !== ']' && this.peek().type !== 'eof') this.next();
          this.match(']');
        }
        fields.push({ name: extraName, varType: fType, isArray: extraArr });
      }
      this.match(';');
    }
    this.expect('}');
    let aliasName = '';
    if (this.peek().type === 'id') {
      aliasName = this.next().val;
    }
    this.match(';');
    if (tagName) this.structTypes.set(tagName, fields);
    if (isTypedef && aliasName) this.structTypes.set(aliasName, fields);
    else if (!tagName && aliasName) this.structTypes.set(aliasName, fields);
    return { kind: 'empty' };
  }

  parseProgram(): ProgramAST {
    const globals: StmtNode[] = [];
    const functions = new Map<string, FunctionDef>();

    while (this.peek().type !== 'eof') {
      if (
        (this.peek().val === 'typedef' && this.peek(1).val === 'struct') ||
        this.peek().val === 'struct'
      ) {
        const res = this.parseStructDefinition();
        if (res.kind !== 'empty') globals.push(res);
        continue;
      }
      if (this.isTypeStart()) {
        // Distinguish function def vs global var decl
        let look = this.pos;
        while (
          this.tokens[look] &&
          (this.tokens[look].val === 'const' ||
            this.tokens[look].val === 'static' ||
            this.tokens[look].val === 'unsigned' ||
            this.tokens[look].val === 'signed' ||
            this.isTypeKeyword(this.tokens[look].val))
        ) {
          look++;
        }
        if (this.tokens[look]?.val === '*' || this.tokens[look]?.val === '&') look++;
        const nameTok = this.tokens[look];
        const afterName = this.tokens[look + 1];

        if (nameTok?.type === 'id' && afterName?.val === '(') {
          // Could be object constructor like `DHT dht(PIN, DHT22);` OR function `void setup() { ... }`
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
    return { globals, functions, structTypes: this.structTypes };
  }

  private parseFunction(): FunctionDef {
    this.consumeTypePrefix();
    const name = this.next().val;
    this.expect('(');
    const params: string[] = [];
    while (this.peek().val !== ')' && this.peek().type !== 'eof') {
      if (this.isTypeStart()) {
        this.consumeTypePrefix();
      } else if (
        this.peek().type === 'id' &&
        (this.peek(1).type === 'id' || this.peek(1).val === '*' || this.peek(1).val === '&')
      ) {
        this.consumeTypePrefix();
      }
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
    const line = this.peek().line;
    this.expect('{');
    const body: StmtNode[] = [];
    while (this.peek().val !== '}' && this.peek().type !== 'eof') {
      body.push(this.parseStatement());
    }
    this.expect('}');
    return { kind: 'block', body, line };
  }

  private parseStatement(): StmtNode {
    const t = this.peek();
    const line = t.line;
    if (t.val === ';') {
      this.next();
      return { kind: 'empty', line };
    }
    if (t.val === '{') return this.parseBlock();
    if (t.val === 'if') return this.parseIf();
    if (t.val === 'for') return this.parseFor();
    if (t.val === 'while') return this.parseWhile();
    if ((t.val === 'typedef' && this.peek(1).val === 'struct') || t.val === 'struct') {
      return this.parseStructDefinition();
    }
    if (t.val === 'return') {
      this.next();
      const arg = this.peek().val !== ';' ? this.parseExpr() : undefined;
      this.match(';');
      return { kind: 'return', arg, line };
    }
    if (t.val === 'break') {
      this.next();
      this.match(';');
      return { kind: 'break', line };
    }
    if (t.val === 'continue') {
      this.next();
      this.match(';');
      return { kind: 'continue', line };
    }
    if (this.isTypeStart()) {
      return this.parseVarDecl(true);
    }
    const expr = this.parseExpr();
    this.match(';');
    return { kind: 'expr', expr, line };
  }

  private parseVarDecl(consumeSemi: boolean): StmtNode {
    const declLine = this.peek().line;
    const typeName = this.consumeTypePrefix();
    const name = this.next().val;
    // Object constructor syntax: DHT dht(27, DHT22); or IPAddress ip(192,168,1,75);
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
        line: declLine,
      };
    }
    // Array syntax: int pins[] = {2, 4}; or char buf[32];
    if (this.match('[')) {
      if (this.peek().val !== ']') this.parseExpr();
      this.expect(']');
      let arrayInit: ExprNode[] = [];
      if (this.match('=')) {
        if (this.peek().val === '{') {
          this.expect('{');
          while (this.peek().val !== '}' && this.peek().type !== 'eof') {
            arrayInit.push(this.parseExpr());
            if (!this.match(',')) break;
          }
          this.expect('}');
        } else {
          // e.g. char s[16] = "abc";
          const e = this.parseExpr();
          arrayInit = [e];
        }
      }
      if (consumeSemi) this.match(';');
      return { kind: 'varDecl', name, varType: typeName, arrayInit, line: declLine };
    }
    let init: ExprNode | undefined;
    let emptyInit = false;
    if (this.match('=')) {
      if (this.match('{')) {
        // Aggregate initializer e.g. `esp_now_peer_info_t peerInfo = {};`
        const aggArgs: ExprNode[] = [];
        while (this.peek().val !== '}' && this.peek().type !== 'eof') {
          aggArgs.push(this.parseExpr());
          if (!this.match(',')) break;
        }
        this.expect('}');
        emptyInit = aggArgs.length === 0;
        if (aggArgs.length > 0) {
          init = aggArgs[0];
        }
      } else {
        init = this.parseExpr();
      }
    }
    // Support comma-separated declarations like int a = 1, b = 2;
    if (this.match(',')) {
      const first: StmtNode = { kind: 'varDecl', name, varType: typeName, init, emptyInit, line: declLine };
      const rest: StmtNode[] = [first];
      do {
        const extraName = this.next().val;
        const extraInit = this.match('=') ? this.parseExpr() : undefined;
        rest.push({ kind: 'varDecl', name: extraName, varType: typeName, init: extraInit, line: declLine });
      } while (this.match(','));
      if (consumeSemi) this.match(';');
      return { kind: 'block', body: rest, line: declLine };
    }
    if (consumeSemi) this.match(';');
    return { kind: 'varDecl', name, varType: typeName, init, emptyInit, line: declLine };
  }

  private parseIf(): StmtNode {
    const line = this.peek().line;
    this.expect('if');
    this.expect('(');
    const test = this.parseExpr();
    this.expect(')');
    const cons = this.parseStatement();
    const alt = this.match('else') ? this.parseStatement() : undefined;
    return { kind: 'if', test, cons, alt, line };
  }

  private parseFor(): StmtNode {
    const line = this.peek().line;
    this.expect('for');
    this.expect('(');
    let init: StmtNode | undefined;
    if (this.peek().val !== ';') {
      init = this.isTypeStart() ? this.parseVarDecl(false) : { kind: 'expr', expr: this.parseExpr(), line };
    }
    this.expect(';');
    const test = this.peek().val !== ';' ? this.parseExpr() : undefined;
    this.expect(';');
    const update = this.peek().val !== ')' ? this.parseExpr() : undefined;
    this.expect(')');
    const body = this.parseStatement();
    return { kind: 'for', init, test, update, body, line };
  }

  private parseWhile(): StmtNode {
    const line = this.peek().line;
    this.expect('while');
    this.expect('(');
    const test = this.parseExpr();
    this.expect(')');
    const body = this.parseStatement();
    return { kind: 'while', test, body, line };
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
    // C-style cast e.g. (int)val, (uint8_t *) &myData, (float)x
    if (t.val === '(') {
      let look = 1;
      let isUnsigned = false;
      while (
        this.peek(look).val === 'const' ||
        this.peek(look).val === 'unsigned' ||
        this.peek(look).val === 'signed'
      ) {
        if (this.peek(look).val === 'unsigned') isUnsigned = true;
        look++;
      }
      if (this.isTypeKeyword(this.peek(look).val)) {
        const baseType = this.peek(look).val;
        look++;
        let isPtr = false;
        while (this.peek(look).val === '*' || this.peek(look).val === '&') {
          isPtr = true;
          look++;
        }
        if (this.peek(look).val === ')') {
          this.pos += look + 1;
          const inner = this.parseUnary();
          if (isPtr) return inner;
          const resolvedType =
            isUnsigned && (baseType === 'int' || baseType === 'long' || baseType === 'short' || baseType === 'char')
              ? `unsigned_${baseType}`
              : baseType;
          if (INT_VAR_TYPES.has(resolvedType)) {
            return {
              kind: 'call',
              callee: '__cast_type',
              args: [{ kind: 'lit', value: resolvedType }, inner],
            };
          }
          return inner;
        }
      }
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
      return { kind: 'lit', value: val, isFloat: Boolean(t.hasDot) };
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
  rawPayload?: any;
  timeMs: number;
  delivered: boolean;
}

export interface SimulatorRuntime {
  ast: ProgramAST;
  globals: Map<string, any>;
  intVarNames: Set<string>;
  pins: Record<number, PinRuntimeState>;
  boardType: string;
  boardProfile: BoardGpioProfile;
  boardIndex: number;
  ledcChannels: Record<number, number>; // channel -> gpio
  servoPinByVar: Record<string, number>;
  servoAttachedByVar: Record<string, boolean>;
  servoMinUsByVar: Record<string, number>;
  servoMaxUsByVar: Record<string, number>;
  servoPulseUsByVar: Record<string, number>;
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
  lcdDisplayOn: boolean;
  lcdVarNames: Set<string>;
  dhtPinByVar: Record<string, number>;
  wireSdaPin: number;
  wireSclPin: number;
  wireTargetAddr: number | null;
  sdMounted: boolean;
  sdCsPin: number | null;
  sdFiles: Record<string, string>;
  sdActiveUntilMs: number;
  serialLogs: SerialLogEntry[];
  serialCounter: number;
  serialBuffer: string;
  serialInputQueue: string;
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
  currentLine: number | null;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  boardPresent: boolean;
  boardPose?: BoardPose;
  netlist: CircuitNetlist;
  hardwareWarnings: string[];
  burnedIds: Set<string>;
  electrical?: ElectricalTelemetry;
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
  lastWifiSsid: string;
  lastWifiPass: string;
  wifiStaticIp: string | null;
  wifiApActive: boolean;
  wifiSoftApIp: string;
  wifiApSsid: string;
  wifiScannedNetworks: Array<{ ssid: string; rssi: number }>;
  espNowReady: boolean;
  espNowPeers: Array<{ mac: string; channel: number }>;
  espNowRecvCallbackName: string | null;
  espNowSendCallbackName: string | null;
  sharedEspNowQueue: EspNowQueuedPacket[];
  espNowPacketsLog: Array<{ fromBoardId: string; toMac: string; payload: string; timeMs: number }>;
  boardRuntimes?: Record<string, SimulatorRuntime>;
  allBoardRuntimes?: Map<string, SimulatorRuntime>;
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
  DEC: 10,
  HEX: 16,
  BIN: 2,
  OCT: 8,
  WL_IDLE_STATUS: 0,
  WL_NO_SSID_AVAIL: 1,
  WL_CONNECTED: 3,
  WL_CONNECT_FAILED: 4,
  WL_DISCONNECTED: 6,
  WIFI_OFF: 0,
  WIFI_STA: 1,
  WIFI_AP: 2,
  WIFI_AP_STA: 3,
  ESP_OK: 0,
  ESP_FAIL: -1,
  ESP_NOW_SEND_SUCCESS: 0,
  ESP_NOW_SEND_FAIL: 1,
  PI: Math.PI,
};

function createDefaultPins(validSet?: ReadonlySet<number>): Record<number, PinRuntimeState> {
  const pins: Record<number, PinRuntimeState> = {};
  const validGpios = validSet
    ? Array.from(validSet)
    : [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 39];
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
    lcdDisplayOn: true,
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
    wifiApActive: false,
    wifiSoftApIp: '0.0.0.0',
    wifiApSsid: '',
    boardStates: {},
    espNowPackets: [],
    error: null,
    currentLine: null,
    hardwareWarnings: [],
  };
}

export interface SimulatorRuntimeOptions {
  initialSdFiles?: Record<string, string>;
  boardCodes?: Record<string, string>;
  boardId?: string;
  boardLabel?: string;
  boardType?: string;
  boardIndex?: number;
  wifiMac?: string;
  sharedEspNowQueue?: EspNowQueuedPacket[];
  espNowPacketsLog?: Array<{ fromBoardId: string; toMac: string; payload: string; timeMs: number }>;
  isChildBoard?: boolean;
  allBoardRuntimes?: Map<string, SimulatorRuntime>;
  boardPose?: BoardPose;
}

export function createSimulatorRuntime(
  code: string,
  components: PlacedComponent[],
  envInputs: EnvironmentInputs,
  extraWires: WireConnection[] = [],
  boardPresent = true,
  options?: SimulatorRuntimeOptions,
): SimulatorRuntime {
  const primaryStandaloneMcu = !options?.isChildBoard
    ? getPrimaryStandaloneMcu(boardPresent, components)
    : null;
  const primaryMcuCode = primaryStandaloneMcu
    ? options?.boardCodes?.[primaryStandaloneMcu.id]
    : undefined;
  const effectiveCode =
    primaryMcuCode && primaryMcuCode.trim().length > 0 ? primaryMcuCode : code;

  const tokens = tokenize(effectiveCode);
  const ast = new Parser(tokens).parseProgram();
  const netlist = buildCircuitNetlist(boardPresent, components, extraWires, options?.boardPose);
  const initialWarnings = options?.isChildBoard
    ? []
    : auditCircuitWiring(netlist).map((w) => w.messageEn);
  const sharedQueue = options?.sharedEspNowQueue ?? [];
  const packetsLog = options?.espNowPacketsLog ?? [];
  const boardType = options?.boardType ?? primaryStandaloneMcu?.type ?? 'esp32_devkit_v1';
  const boardProfile = getBoardGpioProfile(boardType);
  const allBoardRuntimes = options?.allBoardRuntimes ?? new Map<string, SimulatorRuntime>();

  const runtime: SimulatorRuntime = {
    ast,
    globals: new Map<string, any>(),
    intVarNames: new Set<string>(),
    pins: createDefaultPins(boardProfile.validGpios),
    boardType,
    boardProfile,
    boardIndex: options?.boardIndex ?? 0,
    ledcChannels: {},
    servoPinByVar: {},
    servoAttachedByVar: {},
    servoMinUsByVar: {},
    servoMaxUsByVar: {},
    servoPulseUsByVar: {},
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
    lcdDisplayOn: true,
    lcdVarNames: new Set(['lcd']),
    dhtPinByVar: {},
    wireSdaPin: boardProfile.defaultSda,
    wireSclPin: boardProfile.defaultScl,
    wireTargetAddr: null,
    sdMounted: false,
    sdCsPin: null,
    sdFiles: options?.initialSdFiles ? { ...options.initialSdFiles } : {},
    sdActiveUntilMs: 0,
    serialLogs: [],
    serialCounter: 1,
    serialBuffer: '',
    serialInputQueue: '',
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
    currentLine: null,
    components,
    extraWires,
    boardPresent,
    boardPose: options?.boardPose,
    netlist,
    hardwareWarnings: initialWarnings,
    burnedIds: new Set<string>(),
    envInputs,
    boardId: options?.boardId ?? primaryStandaloneMcu?.id ?? 'esp32',
    boardLabel: options?.boardLabel ?? primaryStandaloneMcu?.label ?? 'ESP32 DevKit V1 (Main)',
    wifiMode: 1,
    wifiConnected: false,
    wifiSsid: '',
    wifiIp: '0.0.0.0',
    wifiMac: options?.wifiMac ?? '24:0A:C4:00:00:01',
    wifiChannel: 1,
    lastWifiSsid: '',
    lastWifiPass: '',
    wifiStaticIp: null,
    wifiApActive: false,
    wifiSoftApIp: '0.0.0.0',
    wifiApSsid: '',
    wifiScannedNetworks: [],
    espNowReady: false,
    espNowPeers: [],
    espNowRecvCallbackName: null,
    espNowSendCallbackName: null,
    sharedEspNowQueue: sharedQueue,
    espNowPacketsLog: packetsLog,
    allBoardRuntimes,
  };

  allBoardRuntimes.set(runtime.boardId, runtime);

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
    const mcuComps = components.filter(
      (c) => COMPONENT_CATALOG[c.type]?.category === 'mcu' && c.id !== primaryStandaloneMcu?.id,
    );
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
              boardType: mc.type,
              boardIndex: idx + 1,
              wifiMac: `24:0A:C4:00:00:${macHex}`,
              sharedEspNowQueue: sharedQueue,
              espNowPacketsLog: packetsLog,
              isChildBoard: true,
              allBoardRuntimes,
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
              boardType: mc.type,
              boardIndex: idx + 1,
              wifiMac: `24:0A:C4:00:00:${macHex}`,
              sharedEspNowQueue: sharedQueue,
              espNowPacketsLog: packetsLog,
              isChildBoard: true,
              allBoardRuntimes,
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

const scopeTypeMap = new WeakMap<Map<string, any>, Map<string, string>>();

function setScopeVarType(scope: Map<string, any>, name: string, varType?: string): void {
  if (!varType) return;
  let m = scopeTypeMap.get(scope);
  if (!m) {
    m = new Map<string, string>();
    scopeTypeMap.set(scope, m);
  }
  m.set(name, varType);
}

function lookupVarType(runtime: SimulatorRuntime, name: string, scopes: Map<string, any>[]): string | undefined {
  for (let i = scopes.length - 1; i >= 0; i--) {
    const t = scopeTypeMap.get(scopes[i])?.get(name);
    if (t) return t;
  }
  return scopeTypeMap.get(runtime.globals)?.get(name);
}

function createDefaultStructObject(runtime: SimulatorRuntime, varType: string): any | null {
  const fields = runtime.ast.structTypes.get(varType);
  if (!fields) return null;
  const obj: Record<string, any> = { __structType: varType };
  for (const f of fields) {
    if (f.isArray) {
      if (f.varType === 'char') obj[f.name] = '';
      else obj[f.name] = [0, 0, 0, 0, 0, 0];
    } else if (f.varType === 'String') {
      obj[f.name] = '';
    } else if (f.varType === 'bool' || f.varType === 'boolean') {
      obj[f.name] = false;
    } else {
      obj[f.name] = 0;
    }
  }
  return obj;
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
  const varType = lookupVarType(runtime, name, scopes);
  const coerced = coerceValueForType(varType, val);
  for (let i = scopes.length - 1; i >= 0; i--) {
    if (scopes[i].has(name)) {
      scopes[i].set(name, coerced);
      return;
    }
  }
  runtime.globals.set(name, coerced);
}

function coerceVarValue(runtime: SimulatorRuntime, name: string, val: any, scopes: Map<string, any>[] = []): any {
  const varType = lookupVarType(runtime, name, scopes);
  if (varType) return coerceValueForType(varType, val);
  if (runtime.intVarNames.has(name) && typeof val === 'number' && Number.isFinite(val)) {
    return Math.trunc(val);
  }
  return val;
}

function registerVarType(runtime: SimulatorRuntime, name: string, varType?: string, scope?: Map<string, any>): void {
  if (!varType) return;
  if (scope) setScopeVarType(scope, name, varType);
  else setScopeVarType(runtime.globals, name, varType);
  if (INT_VAR_TYPES.has(varType)) runtime.intVarNames.add(name);
  else runtime.intVarNames.delete(name);
}

function execSyncStmt(runtime: SimulatorRuntime, stmt: StmtNode, scope: Map<string, any>): void {
  if (stmt.kind === 'block') {
    for (const s of stmt.body) execSyncStmt(runtime, s, scope);
  } else if (stmt.kind === 'varDecl') {
    registerVarType(runtime, stmt.name, stmt.varType, scope);
    if (stmt.arrayInit) {
      scope.set(stmt.name, stmt.arrayInit.map((e) => evalExpr(runtime, e, [scope])));
    } else if (stmt.init) {
      const val = coerceVarValue(runtime, stmt.name, evalExpr(runtime, stmt.init, [scope], stmt.name), [scope]);
      scope.set(stmt.name, val);
    } else {
      const structDefault = stmt.varType ? createDefaultStructObject(runtime, stmt.varType) : null;
      scope.set(stmt.name, structDefault ?? 0);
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
    case 'member': {
      const objVal = lookupVar(runtime, expr.object, scopes);
      if (objVal && typeof objVal === 'object' && !Array.isArray(objVal) && expr.prop in objVal) {
        return objVal[expr.prop];
      }
      return lookupVar(runtime, `${expr.object}.${expr.prop}`, scopes);
    }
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
      const next = coerceVarValue(runtime, expr.name, expr.op === '++' ? cur + 1 : cur - 1, scopes);
      setVar(runtime, expr.name, next, scopes);
      return expr.prefix ? next : cur;
    }
    case 'assign': {
      const rightVal = evalExpr(runtime, expr.right, scopes);
      if (expr.target.kind === 'var') {
        const curRaw = lookupVar(runtime, expr.target.name, scopes);
        const cur = Number(curRaw);
        let finalVal = rightVal;
        if (expr.op === '+=') finalVal = typeof curRaw === 'string' || typeof rightVal === 'string' ? String(curRaw) + String(rightVal) : cur + Number(rightVal);
        else if (expr.op === '-=') finalVal = cur - Number(rightVal);
        else if (expr.op === '*=') finalVal = cur * Number(rightVal);
        else if (expr.op === '/=') finalVal = Number(rightVal) === 0 ? 0 : cur / Number(rightVal);
        finalVal = coerceVarValue(runtime, expr.target.name, finalVal, scopes);
        setVar(runtime, expr.target.name, finalVal, scopes);
        return finalVal;
      }
      if (expr.target.kind === 'member' && expr.target.object) {
        const objVal = lookupVar(runtime, expr.target.object, scopes);
        if (objVal && typeof objVal === 'object' && !Array.isArray(objVal)) {
          const propName = expr.target.prop;
          const curRaw = objVal[propName] ?? 0;
          let finalVal = rightVal;
          if (expr.op === '+=') finalVal = typeof curRaw === 'string' || typeof rightVal === 'string' ? String(curRaw) + String(rightVal) : Number(curRaw) + Number(rightVal);
          else if (expr.op === '-=') finalVal = Number(curRaw) - Number(rightVal);
          else if (expr.op === '*=') finalVal = Number(curRaw) * Number(rightVal);
          else if (expr.op === '/=') finalVal = Number(rightVal) === 0 ? 0 : Number(curRaw) / Number(rightVal);
          const structType = objVal.__structType ? String(objVal.__structType) : '';
          const fieldDef = structType
            ? runtime.ast.structTypes.get(structType)?.find((f) => f.name === propName)
            : undefined;
          objVal[propName] = fieldDef ? coerceValueForType(fieldDef.varType, finalVal) : finalVal;
          return objVal[propName];
        }
        return rightVal;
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

function formatPrintCallArgs(args: any[], argExprs: ExprNode[]): string {
  if (args.length === 2 && typeof args[0] === 'number' && typeof args[1] === 'number') {
    const val = args[0];
    if (Number.isNaN(val)) return 'nan';
    if (!Number.isFinite(val)) return val > 0 ? 'inf' : '-inf';
    const fmt = Math.trunc(args[1]);
    const isFloatLit = argExprs[0]?.kind === 'lit' && Boolean(argExprs[0].isFloat);
    const isRadix = !isFloatLit && Number.isInteger(val) && (fmt === 2 || fmt === 8 || fmt === 10 || fmt === 16);
    if (isRadix) {
      return (Math.trunc(val) >>> 0).toString(fmt).toUpperCase();
    }
    const digits = Math.max(0, Math.min(6, fmt));
    return val.toFixed(digits);
  }
  return args.map(formatPrintArg).join('');
}

function deepCloneValue(val: any): any {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map((item) => deepCloneValue(item));
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(val)) {
    out[k] = deepCloneValue(v);
  }
  return out;
}

const I2C_DEVICE_ADDRS: Record<string, number[]> = {
  oled: [0x3c, 0x3d],
  lcd1602: [0x27, 0x3f],
  ina219: [0x40, 0x41, 0x44, 0x45],
};

function isI2cAddressWiredOnBus(
  runtime: SimulatorRuntime,
  addr: number,
  sdaPin: number,
  sclPin: number,
): boolean {
  if (!Number.isFinite(addr)) return false;
  for (const c of runtime.components) {
    const validAddrs = I2C_DEVICE_ADDRS[c.type];
    if (!validAddrs || !validAddrs.includes(addr)) continue;
    if (!checkComponentPower(runtime.netlist, c.id).powered) continue;
    if (
      getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === sdaPin &&
      getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === sclPin
    ) {
      return true;
    }
  }
  return false;
}

function formatIpArg(raw: any): string {
  if (typeof raw === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(raw.trim())) {
    return raw.trim();
  }
  if (Array.isArray(raw) && raw.length >= 4) {
    return raw
      .slice(0, 4)
      .map((n) => Math.trunc(Number(n)) & 0xff)
      .join('.');
  }
  return String(raw ?? '0.0.0.0');
}

function connectWifiSta(runtime: SimulatorRuntime, ssid: string, pass: string): number {
  if ((runtime.wifiMode & 1) === 0) {
    runtime.wifiConnected = false;
    runtime.wifiSsid = '';
    runtime.wifiIp = '0.0.0.0';
    addRuntimeWarning(runtime, 'WiFi.begin() ignored: STA mode is disabled (WIFI_OFF / WIFI_AP)');
    return CONSTANTS.WL_DISCONNECTED;
  }
  const apOnline = runtime.envInputs.wifiApOnline !== false;
  const expectedSsid = runtime.envInputs.wifiSsid ?? 'ESP32_Lab_WiFi';
  const expectedPass = runtime.envInputs.wifiPass ?? '12345678';
  const ok =
    Boolean(ssid) &&
    apOnline &&
    ssid === expectedSsid &&
    (!expectedPass || pass === expectedPass);
  runtime.wifiConnected = ok;
  runtime.wifiSsid = ok ? ssid : '';
  runtime.wifiIp = ok
    ? runtime.wifiStaticIp || `192.168.1.${101 + runtime.boardIndex}`
    : '0.0.0.0';
  if (!ok) {
    addRuntimeWarning(
      runtime,
      `WiFi.begin("${ssid}") did not connect (check AP SSID "${expectedSsid}" and password)`,
    );
  }
  return ok ? CONSTANTS.WL_CONNECTED : CONSTANTS.WL_DISCONNECTED;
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
    if (callee === '__ctor_IPAddress') {
      if (args.length >= 4) {
        return `${Math.trunc(Number(args[0])) & 0xff}.${Math.trunc(Number(args[1])) & 0xff}.${Math.trunc(Number(args[2])) & 0xff}.${Math.trunc(Number(args[3])) & 0xff}`;
      }
      return String(args[0] ?? '0.0.0.0');
    }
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

  // Serial (TX + Two-Way RX)
  if (obj === 'Serial') {
    if (callee === 'begin' || callee === 'setTimeout' || callee === 'flush') return 0;
    if (callee === 'print') {
      runtime.serialBuffer += formatPrintCallArgs(args, argExprs);
      return 0;
    }
    if (callee === 'println') {
      const line = runtime.serialBuffer + formatPrintCallArgs(args, argExprs);
      runtime.serialBuffer = '';
      runtime.serialLogs.push({
        id: runtime.serialCounter++,
        timeMs: Math.round(runtime.elapsedMs),
        text: line,
      });
      if (runtime.serialLogs.length > 80) runtime.serialLogs.shift();
      return 0;
    }
    if (callee === 'available') {
      return runtime.serialInputQueue.length;
    }
    if (callee === 'peek') {
      return runtime.serialInputQueue.length > 0 ? runtime.serialInputQueue.charCodeAt(0) : -1;
    }
    if (callee === 'read') {
      if (runtime.serialInputQueue.length === 0) return -1;
      const code = runtime.serialInputQueue.charCodeAt(0);
      runtime.serialInputQueue = runtime.serialInputQueue.slice(1);
      return code;
    }
    if (callee === 'readString') {
      const out = runtime.serialInputQueue;
      runtime.serialInputQueue = '';
      return out;
    }
    if (callee === 'readStringUntil') {
      const delimArg = args[0];
      const delim =
        typeof delimArg === 'number'
          ? String.fromCharCode(delimArg)
          : String(delimArg ?? '\n').charAt(0) || '\n';
      const idx = runtime.serialInputQueue.indexOf(delim);
      if (idx === -1) {
        const out = runtime.serialInputQueue;
        runtime.serialInputQueue = '';
        return out;
      }
      const out = runtime.serialInputQueue.slice(0, idx);
      runtime.serialInputQueue = runtime.serialInputQueue.slice(idx + 1);
      return out;
    }
    if (callee === 'parseInt') {
      const m = runtime.serialInputQueue.match(/^\s*([+-]?\d+)/);
      if (!m) {
        runtime.serialInputQueue = '';
        return 0;
      }
      runtime.serialInputQueue = runtime.serialInputQueue.slice(m[0].length);
      return parseInt(m[1], 10);
    }
    if (callee === 'parseFloat') {
      const m = runtime.serialInputQueue.match(/^\s*([+-]?(?:\d+\.?\d*|\.\d+))/);
      if (!m) {
        runtime.serialInputQueue = '';
        return 0;
      }
      runtime.serialInputQueue = runtime.serialInputQueue.slice(m[0].length);
      return parseFloat(m[1]);
    }
    if (callee === 'write') {
      const b = args[0];
      const ch = typeof b === 'number' ? String.fromCharCode(b & 0xff) : String(b ?? '');
      runtime.serialBuffer += ch;
      return ch.length;
    }
  }

  // Wire (I2C Bus)
  if (obj === 'Wire') {
    if (callee === 'begin') {
      if (args.length >= 2) {
        runtime.wireSdaPin = Number(args[0]);
        runtime.wireSclPin = Number(args[1]);
      }
      return 1;
    }
    if (callee === 'beginTransmission') {
      runtime.wireTargetAddr = Number(args[0] ?? 0);
      return 0;
    }
    if (callee === 'endTransmission') {
      const addr = runtime.wireTargetAddr ?? -1;
      return isI2cAddressWiredOnBus(runtime, addr, runtime.wireSdaPin, runtime.wireSclPin) ? 0 : 2;
    }
    if (callee === 'requestFrom' || callee === 'available' || callee === 'read' || callee === 'write') {
      return 0;
    }
  }

  // WiFi STA / SoftAP / ESP-NOW radio helper methods
  if (obj === 'WiFi') {
    if (callee === 'mode') {
      runtime.wifiMode = Number(args[0] ?? 1);
      if ((runtime.wifiMode & 1) === 0) {
        runtime.wifiConnected = false;
        runtime.wifiSsid = '';
        runtime.wifiIp = '0.0.0.0';
      }
      if ((runtime.wifiMode & 2) === 0) {
        runtime.wifiApActive = false;
        runtime.wifiSoftApIp = '0.0.0.0';
        runtime.wifiApSsid = '';
      }
      return 1;
    }
    if (callee === 'config') {
      runtime.wifiStaticIp = formatIpArg(args[0]);
      return 1;
    }
    if (callee === 'begin') {
      const ssid = String(args[0] ?? '');
      const pass = String(args[1] ?? '');
      runtime.lastWifiSsid = ssid;
      runtime.lastWifiPass = pass;
      return connectWifiSta(runtime, ssid, pass);
    }
    if (callee === 'status') {
      return runtime.wifiConnected ? CONSTANTS.WL_CONNECTED : CONSTANTS.WL_DISCONNECTED;
    }
    if (callee === 'localIP') {
      return runtime.wifiConnected ? runtime.wifiIp : '0.0.0.0';
    }
    if (callee === 'softAP') {
      if (runtime.wifiMode === 0) return 0;
      runtime.wifiMode |= 2;
      runtime.wifiApActive = true;
      runtime.wifiApSsid = String(args[0] ?? 'ESP32_AP');
      runtime.wifiSoftApIp = '192.168.4.1';
      return 1;
    }
    if (callee === 'softAPIP') {
      return runtime.wifiApActive ? runtime.wifiSoftApIp : '0.0.0.0';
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
    if (callee === 'reconnect') {
      return connectWifiSta(runtime, runtime.lastWifiSsid, runtime.lastWifiPass) === CONSTANTS.WL_CONNECTED ? 1 : 0;
    }
    if (callee === 'scanNetworks') {
      if (runtime.wifiMode === 0 || runtime.envInputs.wifiApOnline === false) {
        runtime.wifiScannedNetworks = [];
        return 0;
      }
      const expectedSsid = runtime.envInputs.wifiSsid ?? 'ESP32_Lab_WiFi';
      runtime.wifiScannedNetworks = [{ ssid: expectedSsid, rssi: -52 }];
      return 1;
    }
    if (callee === 'SSID') {
      if (args.length > 0) {
        const idx = Number(args[0]);
        return runtime.wifiScannedNetworks[idx]?.ssid ?? '';
      }
      return runtime.wifiConnected ? runtime.wifiSsid : '';
    }
    if (callee === 'RSSI') {
      if (args.length > 0) {
        const idx = Number(args[0]);
        return runtime.wifiScannedNetworks[idx]?.rssi ?? 0;
      }
      return runtime.wifiConnected ? -52 : 0;
    }
  }

  // MicroSD SPI (SD.begin / SD.open / SD.exists / SD.remove / SD.rename)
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
    if (callee === 'rename') {
      if (!runtime.sdMounted) return 0;
      const rawOld = String(args[0] ?? '');
      const rawNew = String(args[1] ?? '');
      const oldPath = rawOld.startsWith('/') ? rawOld : `/${rawOld}`;
      const newPath = rawNew.startsWith('/') ? rawNew : `/${rawNew}`;
      if (!rawOld || !rawNew || runtime.sdFiles[oldPath] === undefined || runtime.sdFiles[newPath] !== undefined) {
        return 0;
      }
      runtime.sdFiles[newPath] = runtime.sdFiles[oldPath];
      delete runtime.sdFiles[oldPath];
      runtime.sdActiveUntilMs = runtime.elapsedMs + 350;
      return 1;
    }
  }

  // Object methods (SDFile, Servo, DHT, OLED display, LCD 16x2, NeoPixel strip)
  if (obj) {
    const objVal = lookupVar(runtime, obj, scopes);
    if (objVal && typeof objVal === 'object' && objVal.__type === 'SDFile') {
      const path = String(objVal.path);
      if (callee === 'print' || callee === 'println') {
        if (!objVal.open) return 0;
        const txt = formatPrintCallArgs(args, argExprs) + (callee === 'println' ? '\n' : '');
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
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === runtime.wireSdaPin &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === runtime.wireSclPin,
        );
      if (callee === 'init' || callee === 'begin' || callee === 'backlight') return 0;
      if (callee === 'noDisplay') {
        runtime.lcdDisplayOn = false;
        return 0;
      }
      if (callee === 'display') {
        runtime.lcdDisplayOn = true;
        return 0;
      }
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
          addRuntimeWarning(
            runtime,
            `LCD1602 not powered or I2C (SDA=${runtime.wireSdaPin}, SCL=${runtime.wireSclPin}) disconnected`,
          );
          return 0;
        }
        const txt = formatPrintCallArgs(args, argExprs);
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
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Blocked Servo.attach(${pin}): Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked Servo.attach(${pin}): GPIO${pin} is INPUT-ONLY on ${runtime.boardProfile.label} (cannot output PWM)`,
        );
        return 0;
      }
      const minUs = args[1] !== undefined ? Number(args[1]) : 544;
      const maxUs = args[2] !== undefined ? Number(args[2]) : 2400;
      runtime.servoPinByVar[obj] = pin;
      runtime.servoAttachedByVar[obj] = true;
      runtime.servoMinUsByVar[obj] = minUs;
      runtime.servoMaxUsByVar[obj] = maxUs;
      const angle = runtime.servoAngles[pin] ?? 90;
      runtime.servoAngles[pin] = angle;
      runtime.servoPulseUsByVar[obj] = Math.round(minUs + (angle / 180) * (maxUs - minUs));
      return 1;
    }
    if (callee === 'detach') {
      runtime.servoAttachedByVar[obj] = false;
      return 0;
    }
    if (callee === 'attached') {
      return runtime.servoAttachedByVar[obj] ? 1 : 0;
    }
    if (callee === 'write' || callee === 'writeMicroseconds') {
      if (!runtime.servoAttachedByVar[obj]) {
        return 0;
      }
      const pin = runtime.servoPinByVar[obj] ?? 13;
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Blocked Servo.${callee}() on invalid GPIO${pin}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked Servo.${callee}() on GPIO${pin}: input-only pin cannot drive servo PWM`,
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
      const minUs = runtime.servoMinUsByVar[obj] ?? 544;
      const maxUs = runtime.servoMaxUsByVar[obj] ?? 2400;
      if (callee === 'writeMicroseconds') {
        const rawUs = Math.round(Number(args[0] ?? 1500));
        const clampedUs = Math.max(400, Math.min(2600, rawUs));
        runtime.servoPulseUsByVar[obj] = clampedUs;
        const mappedAngle =
          maxUs > minUs
            ? Math.round(Math.max(0, Math.min(180, ((clampedUs - minUs) / (maxUs - minUs)) * 180)))
            : 90;
        runtime.servoAngles[pin] = mappedAngle;
        return 0;
      }
      const angle = Math.max(0, Math.min(180, Number(args[0] ?? 90)));
      runtime.servoAngles[pin] = angle;
      runtime.servoPulseUsByVar[obj] = Math.round(minUs + (angle / 180) * (maxUs - minUs));
      return 0;
    }
    if (callee === 'read') {
      const pin = runtime.servoPinByVar[obj] ?? 13;
      return runtime.servoAngles[pin] ?? 90;
    }
    if (callee === 'readMicroseconds') {
      return runtime.servoAttachedByVar[obj] ? (runtime.servoPulseUsByVar[obj] ?? 1500) : 0;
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
          if (runtime.boardProfile.inputOnlyGpios.has(dataGpio)) {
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
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === runtime.wireSdaPin &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === runtime.wireSclPin,
        );
      if (callee === 'begin') {
        if (!inaReady) {
          addRuntimeWarning(
            runtime,
            `INA219 begin() failed: check VCC, GND, SDA(${runtime.wireSdaPin}), SCL(${runtime.wireSclPin})`,
          );
        }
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
    if (callee === 'begin') {
      const oledComps = runtime.components.filter((c) => c.type === 'oled');
      if (oledComps.length > 0) {
        const oledReady = oledComps.some(
          (c) =>
            checkComponentPower(runtime.netlist, c.id).powered &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === runtime.wireSdaPin &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === runtime.wireSclPin,
        );
        if (!oledReady) {
          addRuntimeWarning(
            runtime,
            `OLED SSD1306 begin() failed: check VCC, GND, SDA(${runtime.wireSdaPin}), SCL(${runtime.wireSclPin})`,
          );
        }
        return oledReady;
      }
      return true;
    }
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
      const txt = formatPrintCallArgs(args, argExprs);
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
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'sda') === runtime.wireSdaPin &&
            getConnectedEsp32Gpio(runtime.netlist, c.id, 'scl') === runtime.wireSclPin,
        );
      if (!oledReady) {
        runtime.oledDisplay = [];
        addRuntimeWarning(
          runtime,
          `OLED SSD1306 not powered or I2C (SDA=${runtime.wireSdaPin}, SCL=${runtime.wireSclPin}) disconnected`,
        );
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
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Blocked NeoPixel.show() on invalid GPIO${pin}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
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
    case '__cast_type':
      return coerceValueForType(String(args[0] ?? 'int'), Number(args[1] ?? 0));
    case 'pinMode': {
      const pin = Number(args[0]);
      const modeVal = Number(args[1]);
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
        if (runtime.pins[pin]) {
          runtime.pins[pin].mode = 'INPUT';
          runtime.pins[pin].digital = 0;
          runtime.pins[pin].pwmDuty = 0;
        }
        if (modeVal === 1) {
          addRuntimeWarning(
            runtime,
            `GPIO${pin} is INPUT-ONLY on ${runtime.boardProfile.label} (cannot be configured as OUTPUT)`,
          );
        } else if (modeVal === 2) {
          addRuntimeWarning(
            runtime,
            `GPIO${pin} has no internal pull-up resistor on ${runtime.boardProfile.label} (input-only pin)`,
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
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
        if (runtime.pins[pin]) {
          runtime.pins[pin].digital = 0;
          runtime.pins[pin].pwmDuty = 0;
        }
        addRuntimeWarning(
          runtime,
          `Blocked digitalWrite(${pin}, ${val ? 'HIGH' : 'LOW'}): GPIO${pin} is INPUT-ONLY on ${runtime.boardProfile.label}`,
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
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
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
      // Cross-board or loopback wired GPIO reading
      const peers = getConnectedGpioPeers(runtime.netlist, runtime.boardId, pin);
      if (peers.length > 0 && runtime.allBoardRuntimes) {
        let drivenFound = false;
        let drivenHigh = false;
        for (const peer of peers) {
          const peerRt = runtime.allBoardRuntimes.get(peer.boardId);
          const peerPin = peerRt?.pins[peer.gpio];
          if (peerPin && (peerPin.mode === 'OUTPUT' || peerPin.mode === 'PWM' || peerPin.mode === 'INPUT_PULLUP')) {
            drivenFound = true;
            if (peerPin.digital > 0) drivenHigh = true;
          }
        }
        if (drivenFound) return drivenHigh ? 1 : 0;
      }
      return pState ? pState.digital : 0;
    }
    case 'analogRead': {
      const pin = Number(args[0]);
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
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
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked analogWrite(${pin}, ${duty}): GPIO${pin} is INPUT-ONLY on ${runtime.boardProfile.label} (cannot output PWM)`,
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
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked ledcAttachPin(${pin}, ${ch}): GPIO${pin} is INPUT-ONLY on ${runtime.boardProfile.label}`,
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
      if (pin !== undefined && runtime.boardProfile.inputOnlyGpios.has(pin)) {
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
      if (pin !== undefined && runtime.boardProfile.inputOnlyGpios.has(pin)) {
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
      if (!runtime.boardProfile.validGpios.has(pin)) {
        addRuntimeWarning(runtime, `Invalid GPIO${pin} on ${runtime.boardProfile.label}`);
        return 0;
      }
      if (runtime.boardProfile.inputOnlyGpios.has(pin)) {
        addRuntimeWarning(
          runtime,
          `Blocked tone(${pin}, ${freq}): GPIO${pin} is INPUT-ONLY on ${runtime.boardProfile.label}`,
        );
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
      // Simulate HC-SR04 echo pulse duration in microseconds (~58.2 us per cm), honoring timeout
      const echoPin = Number(args[0]);
      const timeoutUs = args[2] !== undefined ? Number(args[2]) : 1000000;
      const hcsrComps = runtime.components.filter((c) => c.type === 'hcsr04');
      if (hcsrComps.length > 0 && Number.isFinite(echoPin)) {
        const isWired = hcsrComps.some((c) => {
          const echoG = getConnectedEsp32Gpio(runtime.netlist, c.id, 'echo');
          const trigG = getConnectedEsp32Gpio(runtime.netlist, c.id, 'trig');
          return (
            echoG === echoPin &&
            trigG !== null &&
            !runtime.boardProfile.inputOnlyGpios.has(trigG) &&
            checkComponentPower(runtime.netlist, c.id).powered
          );
        });
        if (!isWired) return 0;
      }
      const pulseUs = Math.round(runtime.envInputs.distanceCm * 58.2);
      if (!Number.isFinite(timeoutUs) || timeoutUs <= 0 || pulseUs > timeoutUs) return 0;
      return pulseUs;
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
    case 'IPAddress': {
      if (args.length >= 4) {
        return `${Math.trunc(Number(args[0])) & 0xff}.${Math.trunc(Number(args[1])) & 0xff}.${Math.trunc(Number(args[2])) & 0xff}.${Math.trunc(Number(args[3])) & 0xff}`;
      }
      return String(args[0] ?? '0.0.0.0');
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
    case 'sizeof': {
      if (typeof args[0] === 'string') return args[0].length + 1;
      if (Array.isArray(args[0])) return args[0].length;
      if (args[0] && typeof args[0] === 'object') {
        const keys = Object.keys(args[0]).filter((k) => k !== '__structType');
        return Math.max(4, keys.length * 4);
      }
      return 4;
    }
    case 'strlen':
      return String(args[0] ?? '').length;
    case 'memcpy': {
      const dstExpr = argExprs[0];
      const srcVal = args[1];
      if (dstExpr?.kind === 'member' && dstExpr.object) {
        const owner = lookupVar(runtime, dstExpr.object, scopes);
        if (owner && typeof owner === 'object' && !Array.isArray(owner)) {
          if (Array.isArray(srcVal)) owner[dstExpr.prop] = [...srcVal];
          else owner[dstExpr.prop] = deepCloneValue(srcVal);
        }
      } else if (dstExpr?.kind === 'var') {
        const dstVal = lookupVar(runtime, dstExpr.name, scopes);
        if (
          dstVal &&
          typeof dstVal === 'object' &&
          !Array.isArray(dstVal) &&
          srcVal &&
          typeof srcVal === 'object' &&
          !Array.isArray(srcVal)
        ) {
          for (const [k, v] of Object.entries(srcVal)) {
            if (k === '__structType') continue;
            dstVal[k] = deepCloneValue(v);
          }
        }
      }
      return 0;
    }
    case 'strcpy':
    case 'strncpy': {
      const dstExpr = argExprs[0];
      const textVal = String(args[1] ?? '');
      if (dstExpr?.kind === 'member' && dstExpr.object) {
        const owner = lookupVar(runtime, dstExpr.object, scopes);
        if (owner && typeof owner === 'object' && !Array.isArray(owner)) {
          owner[dstExpr.prop] = textVal;
        }
      } else if (dstExpr?.kind === 'var') {
        setVar(runtime, dstExpr.name, textVal, scopes);
      }
      return 0;
    }
    case 'memset': {
      const dstExpr = argExprs[0];
      if (dstExpr?.kind === 'var') {
        const dstVal = lookupVar(runtime, dstExpr.name, scopes);
        if (dstVal && typeof dstVal === 'object' && !Array.isArray(dstVal)) {
          for (const [k, v] of Object.entries(dstVal)) {
            if (k === '__structType') continue;
            if (typeof v === 'string') dstVal[k] = '';
            else if (typeof v === 'boolean') dstVal[k] = false;
            else if (Array.isArray(v)) dstVal[k] = v.map(() => 0);
            else dstVal[k] = 0;
          }
        }
      }
      return 0;
    }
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
      const first = args[0];
      let mac: string;
      let ch: number;
      if (first && typeof first === 'object' && !Array.isArray(first) && 'peer_addr' in first) {
        mac = formatMacArg(first.peer_addr);
        const rawCh = Number(first.channel ?? 0);
        ch = rawCh > 0 ? rawCh : runtime.wifiChannel;
      } else {
        mac = formatMacArg(first);
        ch = Number(args[1] ?? runtime.wifiChannel);
      }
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
      const rawArg = args[1];
      let rawPayload: any;
      let payload = '';
      if (rawArg && typeof rawArg === 'object' && !Array.isArray(rawArg)) {
        const cleaned: Record<string, any> = {};
        for (const [k, v] of Object.entries(rawArg)) {
          if (k === '__structType') continue;
          cleaned[k] = deepCloneValue(v);
        }
        rawPayload = cleaned;
        payload = JSON.stringify(cleaned);
      } else {
        payload = String(rawArg ?? '');
      }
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
        rawPayload,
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
        registerVarType(runtime, s.name, s.varType, scope);
        if (s.arrayInit) {
          scope.set(s.name, s.arrayInit.map((e) => evalExpr(runtime, e, scopes)));
        } else if (s.init) {
          const val = coerceVarValue(runtime, s.name, evalExpr(runtime, s.init, scopes, s.name), scopes);
          scope.set(s.name, val);
        } else {
          const structDefault = s.varType ? createDefaultStructObject(runtime, s.varType) : null;
          scope.set(s.name, structDefault ?? 0);
        }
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
      const senderRt = allRuntimes.find((r) => r.boardId === pkt.fromBoardId);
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
        if (senderRt && senderRt.espNowSendCallbackName) {
          const sendCb = senderRt.ast.functions.get(senderRt.espNowSendCallbackName);
          if (sendCb) {
            const localSend = new Map<string, any>();
            if (sendCb.params[0]) localSend.set(sendCb.params[0], pkt.toMac);
            if (sendCb.params[1]) localSend.set(sendCb.params[1], CONSTANTS.ESP_NOW_SEND_SUCCESS);
            try {
              execFnSync(senderRt, sendCb.body, localSend);
            } catch {
              // ignore callback errors
            }
          }
        }
        if (target.espNowRecvCallbackName) {
          const fn = target.ast.functions.get(target.espNowRecvCallbackName);
          if (fn) {
            const local = new Map<string, any>();
            const deliveredArg =
              pkt.rawPayload !== undefined ? deepCloneValue(pkt.rawPayload) : pkt.payload;
            if (fn.params[0]) local.set(fn.params[0], pkt.fromMac);
            if (fn.params[1]) local.set(fn.params[1], deliveredArg);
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
    } else if (gpio !== null && !runtime.boardProfile.inputOnlyGpios.has(gpio) && runtime.pins[gpio]) {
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

  const childCount = runtime.boardRuntimes ? Object.keys(runtime.boardRuntimes).length : 0;
  const totalBoards = 1 + childCount;
  let opsBudget = totalBoards > 4 ? Math.max(450, Math.floor(4200 / totalBoards)) : 2500;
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
  if (stmt.line !== undefined && stmt.kind !== 'block') {
    runtime.currentLine = stmt.line;
  }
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
      registerVarType(runtime, stmt.name, stmt.varType, currentScope);
      if (stmt.arrayInit) {
        currentScope.set(stmt.name, stmt.arrayInit.map((e) => evalExpr(runtime, e, scopes)));
      } else if (stmt.init) {
        const val = coerceVarValue(
          runtime,
          stmt.name,
          evalExpr(runtime, stmt.init, scopes, stmt.name),
          scopes,
        );
        currentScope.set(stmt.name, val);
      } else {
        const structDefault = stmt.varType ? createDefaultStructObject(runtime, stmt.varType) : null;
        currentScope.set(stmt.name, structDefault ?? 0);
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
  if (runtime.boardId !== 'esp32' && runtime.boardIndex === 0) {
    boardStates[runtime.boardId] = {
      boardLabel: runtime.boardLabel,
      running: runtime.phase !== 'error',
      serialLogs: [...runtime.serialLogs],
      wifiConnected: runtime.wifiConnected,
      wifiIp: runtime.wifiIp,
      wifiApActive: runtime.wifiApActive,
      wifiSoftApIp: runtime.wifiSoftApIp,
      espNowActive: runtime.espNowReady,
      currentLine: runtime.currentLine,
      error: runtime.error,
    };
  }
  if (runtime.boardRuntimes) {
    for (const [id, child] of Object.entries(runtime.boardRuntimes)) {
      boardStates[id] = {
        boardLabel: child.boardLabel,
        running: child.phase !== 'error',
        serialLogs: [...child.serialLogs],
        wifiConnected: child.wifiConnected,
        wifiIp: child.wifiIp,
        wifiApActive: child.wifiApActive,
        wifiSoftApIp: child.wifiSoftApIp,
        espNowActive: child.espNowReady,
        currentLine: child.currentLine,
        error: child.error,
      };
    }
  }
  if (runtime.boardIndex === 0) {
    const bus = evaluateHardwareBus({
      boardPresent: runtime.boardPresent,
      boardPose: runtime.boardPose,
      components: runtime.components,
      extraWires: runtime.extraWires,
      pins: runtime.pins,
      envInputs: runtime.envInputs,
      wireSdaPin: runtime.wireSdaPin,
      wireSclPin: runtime.wireSclPin,
      prevBurnedIds: runtime.burnedIds,
      netlist: runtime.netlist,
    });
    for (const [id, st] of Object.entries(bus.electrical.components)) {
      if (st.burned) runtime.burnedIds.add(id);
    }
    runtime.electrical = bus.electrical;
  }

  return {
    running: runtime.phase !== 'error',
    elapsedMs: Math.round(runtime.elapsedMs),
    pins: pinsCopy,
    serialLogs: [...runtime.serialLogs],
    oledCommands: [...runtime.oledDisplay],
    lcdLines: runtime.lcdDisplayOn ? [runtime.lcdLines[0], runtime.lcdLines[1]] : ['', ''],
    lcdDisplayOn: runtime.lcdDisplayOn,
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
    wifiApActive: runtime.wifiApActive,
    wifiSoftApIp: runtime.wifiSoftApIp,
    wifiApSsid: runtime.wifiApSsid,
    espNowActive: runtime.espNowReady,
    boardStates,
    espNowPackets: [...runtime.espNowPacketsLog],
    currentLine: runtime.currentLine,
    engineMode: 'cpp_interpret',
    electrical: runtime.electrical,
    error: runtime.error,
    hardwareWarnings: [...runtime.hardwareWarnings],
  };
}
