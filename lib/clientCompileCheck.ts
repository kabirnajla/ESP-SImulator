import type { CompileBoardId, CompileDiagnostic, CompileResult } from './types';
import { getBoardGpioProfile } from './circuitNetlist';

interface ClientBoardTarget {
  id: CompileBoardId;
  label: string;
  fqbn: string;
  arch: 'esp32' | 'avr' | 'rp2040' | 'stm32';
  hasWifi: boolean;
  esp32InputOnlyCheck: boolean;
}

const CLIENT_BOARD_TARGETS: Record<CompileBoardId, ClientBoardTarget> = {
  esp32_devkit_v1: {
    id: 'esp32_devkit_v1',
    label: 'ESP32 DevKit V1 (DOIT)',
    fqbn: 'esp32:esp32:esp32doit-devkit-v1',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: true,
  },
  esp32_s3: {
    id: 'esp32_s3',
    label: 'ESP32-S3 DevKitC',
    fqbn: 'esp32:esp32:esp32s3',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  esp32_c3: {
    id: 'esp32_c3',
    label: 'ESP32-C3 SuperMini',
    fqbn: 'esp32:esp32:esp32c3',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  arduino_uno: {
    id: 'arduino_uno',
    label: 'Arduino Uno (ATmega328P)',
    fqbn: 'arduino:avr:uno',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  arduino_mega: {
    id: 'arduino_mega',
    label: 'Arduino Mega 2560',
    fqbn: 'arduino:avr:mega',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  arduino_nano: {
    id: 'arduino_nano',
    label: 'Arduino Nano',
    fqbn: 'arduino:avr:nano',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  rpi_pico_w: {
    id: 'rpi_pico_w',
    label: 'Raspberry Pi Pico W (RP2040)',
    fqbn: 'rp2040:rp2040:rpipicow',
    arch: 'rp2040',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  stm32_bluepill: {
    id: 'stm32_bluepill',
    label: 'STM32F103C8 Blue Pill',
    fqbn: 'STMicroelectronics:stm32:GenF1',
    arch: 'stm32',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
};

const SIMULATOR_SUPPORTED_HEADERS = new Set([
  'Arduino.h',
  'Wire.h',
  'SPI.h',
  'SD.h',
  'DHT.h',
  'Servo.h',
  'ESP32Servo.h',
  'Adafruit_GFX.h',
  'Adafruit_SSD1306.h',
  'LiquidCrystal_I2C.h',
  'Adafruit_NeoPixel.h',
  'Adafruit_INA219.h',
  'WiFi.h',
  'esp_now.h',
  'esp_wifi.h',
  'math.h',
  'cmath',
  'stdint.h',
  'stdbool.h',
  'string.h',
]);

const ESP32_INPUT_ONLY_PINS = new Set([34, 35, 36, 39]);
const ESP32_SPI_FLASH_PINS = new Set([6, 7, 8, 9, 10, 11]);

const KNOWN_ARDUINO_FUNCTIONS = new Set([
  'setup', 'loop', 'pinMode', 'digitalWrite', 'digitalRead', 'analogRead', 'analogWrite',
  'analogReadResolution', 'analogSetAttenuation', 'ledcSetup', 'ledcAttachPin', 'ledcWrite',
  'ledcWriteTone', 'ledcWriteNote', 'ledcRead', 'tone', 'noTone', 'pulseIn', 'pulseInLong',
  'shiftOut', 'shiftIn', 'delay', 'delayMicroseconds', 'millis', 'micros', 'yield',
  'map', 'constrain', 'min', 'max', 'abs', 'round', 'floor', 'ceil', 'fabs', 'fmin', 'fmax',
  'isnan', 'isfinite', 'isinf', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2',
  'sqrt', 'pow', 'log', 'log10', 'exp', 'random', 'randomSeed',
  'bitRead', 'bitSet', 'bitClear', 'bitWrite', 'bit', 'highByte', 'lowByte',
  'attachInterrupt', 'detachInterrupt', 'interrupts', 'noInterrupts', 'digitalPinToInterrupt',
  'String', 'IPAddress', 'sizeof', 'offsetof', 'typeof', 'strlen', 'strcmp', 'strncmp',
  'strcpy', 'strncpy', 'strcat', 'strncat', 'sprintf', 'snprintf', 'memcpy', 'memset', 'memcmp',
  'atoi', 'atol', 'atof', 'strtol', 'strtod', 'printf', 'puts',
  'esp_now_init', 'esp_now_deinit', 'esp_now_add_peer', 'esp_now_del_peer', 'esp_now_mod_peer',
  'esp_now_send', 'esp_now_register_recv_cb', 'esp_now_register_send_cb', 'esp_now_is_peer_exist',
  'esp_wifi_set_channel', 'esp_wifi_get_channel', 'esp_sleep_enable_timer_wakeup', 'esp_deep_sleep_start',
  'Adafruit_SSD1306', 'LiquidCrystal_I2C', 'Adafruit_NeoPixel', 'Adafruit_INA219', 'DHT', 'Servo',
]);

const CONTROL_CALL_WORDS = new Set([
  'if', 'else', 'for', 'while', 'switch', 'case', 'do', 'return', 'catch', 'try', 'sizeof', 'defined', 'typeof',
]);

interface MaskedCodeResult {
  masked: string;
  diagnostics: CompileDiagnostic[];
}

/**
 * Strips comments and string/char literals while preserving line/column positions.
 * Reports unterminated strings, char literals, and block comments with exact coordinates.
 */
function maskCommentsAndStrings(code: string): MaskedCodeResult {
  const diagnostics: CompileDiagnostic[] = [];
  const out: string[] = [];
  let line = 1;
  let col = 1;
  let i = 0;

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      out.push(' ', ' ');
      i += 2;
      col += 2;
      while (i < code.length && code[i] !== '\n') {
        out.push(' ');
        i++;
        col++;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      const startLine = line;
      const startCol = col;
      out.push(' ', ' ');
      i += 2;
      col += 2;
      let closed = false;
      while (i < code.length) {
        if (code[i] === '*' && code[i + 1] === '/') {
          out.push(' ', ' ');
          i += 2;
          col += 2;
          closed = true;
          break;
        }
        if (code[i] === '\n') {
          out.push('\n');
          line++;
          col = 1;
        } else {
          out.push(' ');
          col++;
        }
        i++;
      }
      if (!closed) {
        diagnostics.push({
          severity: 'error',
          line: startLine,
          col: startCol,
          source: 'compiler',
          message: `Unterminated block comment '/*' opened at line ${startLine}.`,
        });
      }
      continue;
    }

    // Double-quoted or single-quoted literal
    if (ch === '"' || ch === "'") {
      const quote = ch;
      const startLine = line;
      const startCol = col;
      // Preserve quotes as empty literal markers so statement shape stays clear
      out.push(quote);
      i++;
      col++;
      let closed = false;
      while (i < code.length) {
        const c = code[i];
        if (c === '\\' && i + 1 < code.length) {
          out.push(' ', ' ');
          if (code[i + 1] === '\n') {
            line++;
            col = 1;
          } else {
            col += 2;
          }
          i += 2;
          continue;
        }
        if (c === quote) {
          out.push(quote);
          i++;
          col++;
          closed = true;
          break;
        }
        if (c === '\n') {
          // Unterminated string before newline
          break;
        }
        out.push(' ');
        i++;
        col++;
      }
      if (!closed) {
        diagnostics.push({
          severity: 'error',
          line: startLine,
          col: startCol,
          source: 'compiler',
          message: `Unterminated ${quote === '"' ? 'string' : 'character'} literal at line ${startLine}.`,
        });
      }
      continue;
    }

    out.push(ch);
    if (ch === '\n') {
      line++;
      col = 1;
    } else {
      col++;
    }
    i++;
  }

  return { masked: out.join(''), diagnostics };
}

function checkDelimiters(masked: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const stack: Array<{ ch: string; line: number; col: number }> = [];
  const pairs: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const closers: Record<string, string> = { ')': '(', '}': '{', ']': '[' };

  let line = 1;
  let col = 1;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '\n') {
      line++;
      col = 1;
      continue;
    }
    if (ch in pairs) {
      stack.push({ ch, line, col });
    } else if (ch in closers) {
      const expectedOpen = closers[ch];
      const top = stack[stack.length - 1];
      if (!top) {
        diagnostics.push({
          severity: 'error',
          line,
          col,
          source: 'compiler',
          message: `Unexpected closing '${ch}' with no matching '${expectedOpen}'.`,
        });
      } else if (top.ch !== expectedOpen) {
        if (stack.length >= 2 && stack[stack.length - 2].ch === expectedOpen) {
          // Classic case: `pinMode(2, OUTPUT;` followed by `}` -> point directly to the unclosed `(` line
          diagnostics.push({
            severity: 'error',
            line: top.line,
            col: top.col,
            source: 'compiler',
            message: `Unclosed '${top.ch}' opened at line ${top.line} (expected '${pairs[top.ch]}' before '${ch}' on line ${line}).`,
          });
          stack.pop();
          stack.pop();
        } else {
          diagnostics.push({
            severity: 'error',
            line,
            col,
            source: 'compiler',
            message: `Mismatched '${ch}' — expected '${pairs[top.ch]}' to close '${top.ch}' from line ${top.line}.`,
          });
        }
      } else {
        stack.pop();
      }
    }
    col++;
  }

  for (const unclosed of stack) {
    diagnostics.push({
      severity: 'error',
      line: unclosed.line,
      col: unclosed.col,
      source: 'compiler',
      message: `Unclosed '${unclosed.ch}' opened at line ${unclosed.line} (missing '${pairs[unclosed.ch]}').`,
    });
  }

  return diagnostics;
}

function checkMissingSemicolons(masked: string): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];
  const lines = masked.split(/\r?\n/);

  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;

  const findNextNonEmptyLine = (startIdx: number): string => {
    for (let j = startIdx + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (t.length > 0) return t;
    }
    return '';
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const lineNum = i + 1;

    const startBraceDepth = braceDepth;
    const startParenDepth = parenDepth;

    for (const ch of raw) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === '(') parenDepth++;
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (ch === '[') bracketDepth++;
      else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
    }

    if (!trimmed) continue;
    if (trimmed.startsWith('#')) continue;
    // Skip lines that are clearly incomplete multi-line expressions
    if (parenDepth > 0 || bracketDepth > 0) continue;
    // Skip structural endings
    if (/[;{},:\\]$/.test(trimmed)) continue;

    // Skip control-flow headers & block declarations
    if (
      /^(?:if|else\s+if|else|for|while|switch|do|try|catch|struct|class|enum|namespace|public|private|protected)\b/.test(
        trimmed,
      )
    ) {
      continue;
    }

    // Skip function signatures (at top-level or inside class) followed by '{'
    const nextNonEmpty = findNextNonEmptyLine(i);
    if (nextNonEmpty.startsWith('{')) continue;

    // Skip multi-line expression continuations
    if (
      /^(?:[+\-*/%&|^?:.,]|&&|\|\||<<|>>|==|!=|<=|>=|\)|\]|->)/.test(nextNonEmpty) ||
      /(?:[+\-*/%&|^?=<>!]|&&|\|\||<<|>>|->|\.)\s*$/.test(trimmed)
    ) {
      continue;
    }

    // Check statements inside function bodies (braceDepth > 0) OR top-level variable/const statements
    const isInsideFunction = startBraceDepth > 0 && braceDepth > 0;
    const looksLikeStatement =
      // return / break / continue
      /^(?:return\b|break\b|continue\b)/.test(trimmed) ||
      // variable declaration or assignment
      /^(?:const\s+|static\s+|volatile\s+|unsigned\s+|signed\s+)?(?:int|long|float|double|bool|boolean|char|byte|String|uint8_t|uint16_t|uint32_t|int32_t|size_t|auto)\s+[A-Za-z_]\w*/.test(
        trimmed,
      ) ||
      // assignment or increment/decrement
      /[A-Za-z_]\w*\s*(?:\+\+|--|[+\-*/%&|^]?=\s*[^=])/.test(trimmed) ||
      // function or method call ending with ')'
      (startParenDepth === 0 && /[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\s*\([^)]*\)\s*$/.test(trimmed));

    if ((isInsideFunction || startBraceDepth === 0) && looksLikeStatement) {
      // Avoid flagging a top-level function definition header whose '{' might be missing vs normal prototype
      if (
        startBraceDepth === 0 &&
        /^(?:void|int|long|unsigned\s+long|float|double|bool|boolean|String|uint8_t|uint16_t|uint32_t|int32_t|char)\s+[A-Za-z_]\w*\s*\([^)]*\)\s*$/.test(
          trimmed,
        )
      ) {
        diagnostics.push({
          severity: 'error',
          line: lineNum,
          col: raw.trimEnd().length + 1,
          source: 'compiler',
          message: `Expected ';' or '{' after function declaration.`,
        });
      } else {
        diagnostics.push({
          severity: 'error',
          line: lineNum,
          col: raw.trimEnd().length + 1,
          source: 'compiler',
          message: `Expected ';' at end of statement.`,
        });
      }
    }
  }

  return diagnostics;
}

function checkBoardAndSimulatorCompatibility(
  code: string,
  masked: string,
  target: ClientBoardTarget,
): CompileDiagnostic[] {
  const diagnostics: CompileDiagnostic[] = [];

  // 1. Entry points setup() & loop()
  if (!/\bvoid\s+setup\s*\(\s*(?:void)?\s*\)/.test(masked)) {
    diagnostics.push({
      severity: 'error',
      line: 1,
      col: 1,
      source: 'board_check',
      message: `Missing 'void setup()' entry point required for ${target.label}.`,
    });
  }
  if (!/\bvoid\s+loop\s*\(\s*(?:void)?\s*\)/.test(masked)) {
    diagnostics.push({
      severity: 'error',
      line: 1,
      col: 1,
      source: 'board_check',
      message: `Missing 'void loop()' entry point required for ${target.label}.`,
    });
  }

  const rawLines = code.split(/\r?\n/);
  const maskedLines = masked.split(/\r?\n/);

  // 2. Check #include compatibility with target architecture AND browser simulator
  const ESP32_ONLY_HEADERS = new Set(['esp_now.h', 'esp_wifi.h', 'ESP32Servo.h']);
  rawLines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    const incMatch = trimmed.match(/^#\s*include\s*([<"])([^>"]+)[>"]/);
    if (incMatch) {
      const header = incMatch[2].trim();
      if (target.arch !== 'esp32' && ESP32_ONLY_HEADERS.has(header)) {
        diagnostics.push({
          severity: 'error',
          line: idx + 1,
          col: 1,
          source: 'board_check',
          message: `Fatal error: ${header}: No such file or directory for target ${target.label} (${target.fqbn}) — ESP32-only SDK header.`,
        });
      } else if (!target.hasWifi && header === 'WiFi.h') {
        diagnostics.push({
          severity: 'error',
          line: idx + 1,
          col: 1,
          source: 'board_check',
          message: `Fatal error: WiFi.h requires a Wi-Fi MCU target — ${target.label} (${target.fqbn}) has no integrated Wi-Fi radio.`,
        });
      } else if (!SIMULATOR_SUPPORTED_HEADERS.has(header)) {
        diagnostics.push({
          severity: 'warning',
          line: idx + 1,
          col: 1,
          source: 'board_check',
          message: `Header '${header}' is not built into the browser simulator — simulation may ignore calls to this library.`,
        });
      }
    }
  });

  // 2b. Reject ESP32-only peripheral APIs (LEDC PWM, ESP-NOW) or WiFi API on non-compatible board targets
  if (target.arch !== 'esp32') {
    const espApiRe = /\b(esp_now_init|esp_now_send|esp_now_add_peer|esp_now_register_recv_cb|esp_wifi_set_channel|ledcSetup|ledcAttachPin|ledcWrite|ledcWriteTone)\s*\(/g;
    maskedLines.forEach((stripped, idx) => {
      let m: RegExpExecArray | null;
      while ((m = espApiRe.exec(stripped)) !== null) {
        diagnostics.push({
          severity: 'error',
          line: idx + 1,
          col: m.index + 1,
          source: 'board_check',
          message: `'${m[1]}' was not declared in this scope for ${target.label} (${target.fqbn}) — ESP32-specific API.`,
        });
      }
    });
  }
  if (!target.hasWifi) {
    maskedLines.forEach((stripped, idx) => {
      const wifiIdx = stripped.search(/\bWiFi\s*\./);
      if (wifiIdx >= 0) {
        diagnostics.push({
          severity: 'error',
          line: idx + 1,
          col: wifiIdx + 1,
          source: 'board_check',
          message: `'WiFi' does not exist on ${target.label} (${target.fqbn}) — target lacks Wi-Fi hardware.`,
        });
      }
    });
  }

  // 3. Collect simple pin constants (#define / const int) & validate board GPIO capabilities
  const constPins = new Map<string, number>();
  for (const raw of rawLines) {
    const defM = raw.match(/^\s*#\s*define\s+([A-Za-z_]\w*)\s+(\d+)\b/);
    if (defM) constPins.set(defM[1], Number(defM[2]));
    const varM = raw.match(
      /^\s*(?:const\s+)?(?:int|uint8_t|byte)\s+([A-Za-z_]\w*)\s*=\s*(\d+)\s*;/,
    );
    if (varM) constPins.set(varM[1], Number(varM[2]));
  }
  const resolvePinToken = (tok: string): number | null => {
    const clean = tok.trim();
    if (/^\d+$/.test(clean)) return Number(clean);
    return constPins.get(clean) ?? null;
  };
  const boardProfile = getBoardGpioProfile(target.id);

  maskedLines.forEach((stripped, idx) => {
    const lineNum = idx + 1;

    const pinModeRe = /\bpinMode\s*\(\s*([^,]+),\s*(OUTPUT|INPUT_PULLUP|INPUT)\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = pinModeRe.exec(stripped)) !== null) {
      const pin = resolvePinToken(m[1]);
      if (pin !== null && !boardProfile.validGpios.has(pin)) {
        diagnostics.push({
          severity: 'error',
          line: lineNum,
          col: m.index + 1,
          source: 'board_check',
          message: `Invalid GPIO${pin} on ${boardProfile.label}: pin does not exist on this board.`,
        });
      } else if (target.esp32InputOnlyCheck && pin !== null && ESP32_INPUT_ONLY_PINS.has(pin) && m[2] !== 'INPUT') {
        diagnostics.push({
          severity: 'warning',
          line: lineNum,
          col: m.index + 1,
          source: 'board_check',
          message: `ESP32 GPIO${pin} is INPUT-ONLY (no output driver or internal pull-up): pinMode(${m[1].trim()}, ${m[2]}) will not work on real ESP32 silicon.`,
        });
      } else if (pin !== null && boardProfile.flashGpios.has(pin)) {
        diagnostics.push({
          severity: 'warning',
          line: lineNum,
          col: m.index + 1,
          source: 'board_check',
          message: `ESP32 GPIO${pin} is wired internally to SPI Flash (GPIO 6–11) and must not be used as general I/O.`,
        });
      }
    }

    const ioCallRe = /\b(digitalWrite|digitalRead|analogRead|analogWrite|ledcAttachPin|tone)\s*\(\s*([^,)]+)/g;
    while ((m = ioCallRe.exec(stripped)) !== null) {
      const pin = resolvePinToken(m[2]);
      if (pin !== null && !boardProfile.validGpios.has(pin)) {
        diagnostics.push({
          severity: 'error',
          line: lineNum,
          col: m.index + 1,
          source: 'board_check',
          message: `Invalid GPIO${pin} on ${boardProfile.label}: ${m[1]}(${m[2].trim()}, ...) targets a nonexistent pin.`,
        });
      } else if (target.esp32InputOnlyCheck && pin !== null && ESP32_INPUT_ONLY_PINS.has(pin) && m[1] !== 'digitalRead' && m[1] !== 'analogRead') {
        diagnostics.push({
          severity: 'warning',
          line: lineNum,
          col: m.index + 1,
          source: 'board_check',
          message: `ESP32 GPIO${pin} is INPUT-ONLY (34/35/36/39): ${m[1]}(${m[2].trim()}, ...) cannot drive HIGH/PWM on ESP32.`,
        });
      }
    }
  });

  // 4. Collect declared functions & macros, then reject undeclared free function calls inside function bodies
  const declaredNames = new Set<string>(KNOWN_ARDUINO_FUNCTIONS);
  for (const raw of rawLines) {
    const defM = raw.match(/^\s*#\s*define\s+([A-Za-z_]\w*)/);
    if (defM) declaredNames.add(defM[1]);
  }
  const fnSigRe = /(?:^|[;{}])\s*(?:static\s+|inline\s+|virtual\s+|const\s+|unsigned\s+|signed\s+)*(?:void|int|long|short|byte|bool|boolean|char|float|double|String|uint8_t|uint16_t|uint32_t|int8_t|int16_t|int32_t|size_t|esp_err_t|File|auto|[A-Z]\w*)\s*[*&]?\s+([A-Za-z_]\w*)\s*\(/gm;
  let sigM: RegExpExecArray | null;
  while ((sigM = fnSigRe.exec(masked)) !== null) {
    if (!CONTROL_CALL_WORDS.has(sigM[1])) {
      declaredNames.add(sigM[1]);
    }
  }
  const typeDefRe = /\b(?:typedef\s+struct|struct|class|enum)\s+([A-Za-z_]\w*)/g;
  while ((sigM = typeDefRe.exec(masked)) !== null) {
    declaredNames.add(sigM[1]);
  }
  const typedefAliasRe = /}\s*([A-Za-z_]\w*)\s*;/g;
  while ((sigM = typedefAliasRe.exec(masked)) !== null) {
    declaredNames.add(sigM[1]);
  }

  let fnBraceDepth = 0;
  maskedLines.forEach((stripped, idx) => {
    const lineNum = idx + 1;
    const t = stripped.trim();
    if (!t.startsWith('#')) {
      const freeCallRe = /(?<![.\w>-])\b([A-Za-z_]\w*)\s*\(/g;
      let cm: RegExpExecArray | null;
      let cursor = 0;
      let depthAtCursor = fnBraceDepth;
      while ((cm = freeCallRe.exec(stripped)) !== null) {
        for (let k = cursor; k < cm.index; k++) {
          const ch = stripped[k];
          if (ch === '{') depthAtCursor++;
          else if (ch === '}') depthAtCursor = Math.max(0, depthAtCursor - 1);
        }
        cursor = cm.index;
        if (depthAtCursor <= 0) continue;

        const fnName = cm[1];
        if (CONTROL_CALL_WORDS.has(fnName)) continue;
        if (declaredNames.has(fnName)) continue;
        const prefix = stripped.slice(0, cm.index);
        // Skip C-style pointer/type casts or local object constructors (`Adafruit_SSD1306 foo(...)` or `(float)`)
        if (/\(\s*$/.test(prefix)) continue;
        if (/\b(?:void|int|long|short|byte|bool|boolean|char|float|double|String|uint\d+_t|int\d+_t|size_t|File)\s*[*&]?\s*$/.test(prefix)) continue;
        diagnostics.push({
          severity: 'error',
          line: lineNum,
          col: cm.index + 1,
          source: 'compiler',
          message: `'${fnName}' was not declared in this scope.`,
        });
      }
    }
    for (const ch of stripped) {
      if (ch === '{') fnBraceDepth++;
      else if (ch === '}') fnBraceDepth = Math.max(0, fnBraceDepth - 1);
    }
  });

  return diagnostics;
}

/**
 * Pure client-side syntax & simulator compatibility checker used when running
 * as a static export (Cloudflare Pages) or when POST /api/compile is unavailable.
 */
export function verifySketchInBrowser(
  code: string,
  board: CompileBoardId = 'esp32_devkit_v1',
): CompileResult {
  const startedAt = Date.now();
  const target = CLIENT_BOARD_TARGETS[board] ?? CLIENT_BOARD_TARGETS.esp32_devkit_v1;

  if (!code || code.trim().length === 0) {
    const diag: CompileDiagnostic = {
      severity: 'error',
      line: 1,
      col: 1,
      source: 'compiler',
      message: 'Sketch is empty — add void setup() and void loop().',
    };
    return {
      ok: false,
      compilerEngine: 'browser-checker',
      board: target.id,
      boardLabel: target.label,
      fqbn: target.fqbn,
      durationMs: Math.max(1, Date.now() - startedAt),
      diagnostics: [diag],
      rawLog: `sketch.ino:1:1: error: ${diag.message}`,
    };
  }

  const { masked, diagnostics: literalDiags } = maskCommentsAndStrings(code);
  const delimiterDiags = checkDelimiters(masked);
  const semicolonDiags = checkMissingSemicolons(masked);
  const compatDiags = checkBoardAndSimulatorCompatibility(code, masked, target);

  const diagnostics = [...literalDiags, ...delimiterDiags, ...semicolonDiags, ...compatDiags].sort(
    (a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.col ?? 0) - (b.col ?? 0),
  );

  const hasErrors = diagnostics.some((d) => d.severity === 'error');
  const rawLog =
    diagnostics.length > 0
      ? diagnostics
          .map((d) => `sketch.ino:${d.line ?? 1}:${d.col ?? 1}: ${d.severity}: ${d.message}`)
          .join('\n')
      : `[browser-checker] Syntax check OK (${target.fqbn}) — braces, semicolons, setup()/loop(), and target API rules verified (not compiled/linked to firmware binary).`;

  return {
    ok: !hasErrors,
    compilerEngine: 'browser-checker',
    board: target.id,
    boardLabel: target.label,
    fqbn: target.fqbn,
    durationMs: Math.max(1, Date.now() - startedAt),
    diagnostics,
    rawLog,
  };
}
