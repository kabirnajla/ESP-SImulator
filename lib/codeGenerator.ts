import { COMPONENT_CATALOG, findBreadboardSocket, findPinByLabel } from './esp32Pinout';
import { resolveEffectiveGpio } from './layoutPhysics';
import { Esp32SubpartId } from './hardwareSnippets';
import { Language, PlacedComponent, WireConnection } from './types';

export interface SmartInsertSpec {
  includes?: string[];
  globals?: string[];
  setupLines?: string[];
  loopLines?: string[];
  cursorSnippet: string;
  summaryTh: string;
  summaryEn: string;
}

function toConstName(label: string, fallback: string): string {
  const cleaned = label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned || /^[0-9]/.test(cleaned)) return fallback;
  return cleaned;
}

/**
 * Finds the start index of the body (just after `{`) and the matching closing `}`
 * of a top-level C/C++ function like `void setup()` or `void loop()`.
 */
function findFunctionBlock(
  code: string,
  fnName: 'setup' | 'loop',
): { openBrace: number; closeBrace: number } | null {
  const regex = new RegExp(`void\\s+${fnName}\\s*\\([^)]*\\)\\s*\\{`);
  const match = regex.exec(code);
  if (!match) return null;
  const openBrace = match.index + match[0].length - 1;
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openBrace; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1] ?? '';
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inSingle) {
      if (ch === '\\') i++;
      else if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\') i++;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { openBrace, closeBrace: i };
      }
    }
  }
  return null;
}

function normalizeLineForDedupe(line: string): string {
  return line.trim().replace(/\s+/g, ' ');
}

function containsNormalizedLine(haystack: string, needle: string): boolean {
  const normNeedle = normalizeLineForDedupe(needle);
  if (!normNeedle) return true;
  const lines = haystack.split('\n');
  return lines.some((l) => normalizeLineForDedupe(l) === normNeedle);
}

/**
 * Intelligently merges `#include`, global declarations, `setup()` lines,
 * and `loop()` lines into the exact matching sections of an Arduino C++ sketch
 * with line-level deduplication.
 */
export function smartInsertIntoSketch(code: string, spec: SmartInsertSpec): string {
  let out = code.replace(/\r\n/g, '\n');

  // 1. Ensure #include lines at the very top (after any existing includes)
  const newIncludes = (spec.includes ?? []).filter(
    (inc) => inc.trim() && !containsNormalizedLine(out, inc),
  );
  if (newIncludes.length > 0) {
    const includeBlock = newIncludes.join('\n') + '\n';
    const existingInc = [...out.matchAll(/^#include\s+[^\n]+$/gm)];
    if (existingInc.length > 0) {
      const last = existingInc[existingInc.length - 1];
      const insertPos = (last.index ?? 0) + last[0].length;
      out = out.slice(0, insertPos) + '\n' + newIncludes.join('\n') + out.slice(insertPos);
    } else {
      out = includeBlock + out;
    }
  }

  // 2. Insert global declarations right before `void setup()` (or top if missing)
  const newGlobals = (spec.globals ?? []).filter(
    (g) => g.trim() && !containsNormalizedLine(out, g),
  );
  if (newGlobals.length > 0) {
    const setupMatch = /void\s+setup\s*\(/.exec(out);
    const globalBlock = newGlobals.join('\n') + '\n';
    if (setupMatch && setupMatch.index !== undefined) {
      const prefix = out.slice(0, setupMatch.index);
      const needsBlank = prefix.length > 0 && !prefix.endsWith('\n\n');
      const sep = prefix.length === 0 ? '' : prefix.endsWith('\n') ? '' : '\n';
      out =
        prefix +
        sep +
        globalBlock +
        (needsBlank ? '\n' : '') +
        out.slice(setupMatch.index);
    } else {
      out = out + (out.endsWith('\n') || out.length === 0 ? '' : '\n') + globalBlock;
    }
  }

  // 3. Insert setup() statements right before its closing `}`
  const setupLines = spec.setupLines ?? [];
  if (setupLines.length > 0) {
    let setupBlock = findFunctionBlock(out, 'setup');
    if (!setupBlock) {
      out =
        out +
        (out.endsWith('\n\n') ? '' : out.endsWith('\n') ? '\n' : '\n\n') +
        'void setup() {\n}\n';
      setupBlock = findFunctionBlock(out, 'setup');
    }
    if (setupBlock) {
      const body = out.slice(setupBlock.openBrace + 1, setupBlock.closeBrace);
      const missing = setupLines.filter(
        (line) => line.trim() && !containsNormalizedLine(body, line),
      );
      if (missing.length > 0) {
        const indented = missing.map((l) => `  ${l.trim()}`).join('\n');
        const beforeClose = out.slice(0, setupBlock.closeBrace);
        const prefixNl = beforeClose.endsWith('\n') ? '' : '\n';
        out = beforeClose + prefixNl + indented + '\n' + out.slice(setupBlock.closeBrace);
      }
    }
  }

  // 4. Insert loop() statements right before its closing `}`
  const loopLines = spec.loopLines ?? [];
  if (loopLines.length > 0) {
    let loopBlock = findFunctionBlock(out, 'loop');
    if (!loopBlock) {
      out =
        out +
        (out.endsWith('\n\n') ? '' : out.endsWith('\n') ? '\n' : '\n\n') +
        'void loop() {\n}\n';
      loopBlock = findFunctionBlock(out, 'loop');
    }
    if (loopBlock) {
      const body = out.slice(loopBlock.openBrace + 1, loopBlock.closeBrace);
      const missing = loopLines.filter(
        (line) => line.trim() && !containsNormalizedLine(body, line),
      );
      if (missing.length > 0) {
        const indented = missing.map((l) => `  ${l.trim()}`).join('\n');
        const beforeClose = out.slice(0, loopBlock.closeBrace);
        const prefixNl = beforeClose.endsWith('\n') ? '' : '\n';
        out = beforeClose + prefixNl + indented + '\n' + out.slice(loopBlock.closeBrace);
      }
    }
  }

  return out;
}

/**
 * Inserts a snippet cleanly at the user's current editor selection / cursor position.
 */
export function insertAtCursor(
  code: string,
  snippet: string,
  start: number,
  end: number,
): { code: string; cursor: number } {
  const safeStart = Math.max(0, Math.min(code.length, start));
  const safeEnd = Math.max(safeStart, Math.min(code.length, end));
  const nextCode = code.slice(0, safeStart) + snippet + code.slice(safeEnd);
  return {
    code: nextCode,
    cursor: safeStart + snippet.length,
  };
}

export function buildSmartInsertForEsp32Pin(
  pinLabel: string,
  components: PlacedComponent[],
  extraWires: WireConnection[],
): SmartInsertSpec {
  const pin = findPinByLabel(pinLabel);
  const gpio = pin?.gpio ?? null;

  if (gpio === null) {
    return {
      cursorSnippet: `// ESP32 ${pinLabel}`,
      summaryTh: `ขาไฟ ${pinLabel} (ไม่ใช่ GPIO)`,
      summaryEn: `Power/Control pin ${pinLabel}`,
    };
  }

  // Check if any placed component is wired to this pin — if so, generate smart code for that role!
  for (const comp of components) {
    if (
      comp.type === 'breadboard' ||
      comp.type === 'battery18650' ||
      comp.type === 'tp4056_charger' ||
      comp.type === 'buck_converter' ||
      comp.type === 'boost_converter' ||
      comp.type === 'dc_power_12v' ||
      comp.type === 'level_shifter' ||
      comp.type === 'capacitor_module' ||
      COMPONENT_CATALOG[comp.type]?.category === 'prop'
    ) {
      continue;
    }
    const spec = COMPONENT_CATALOG[comp.type];
    for (const p of spec.pins) {
      if (p.kind === 'gnd' || p.kind === 'power3v3' || p.kind === 'power5v') continue;
      if (resolveEffectiveGpio(comp.id, p.key, components, extraWires) === gpio) {
        return buildSmartInsertForComponent(comp, components, extraWires);
      }
    }
  }

  const varName = `PIN_${pinLabel.replace(/[^A-Z0-9]/gi, '_').toUpperCase()}`;
  const isInputOnly = pin?.role === 'input_only';
  if (isInputOnly) {
    return {
      globals: [`const int ${varName} = ${gpio};`],
      setupLines: ['Serial.begin(115200);'],
      loopLines: [
        `int val_${gpio} = analogRead(${varName});`,
        `Serial.println(val_${gpio});`,
      ],
      cursorSnippet: `${gpio}`,
      summaryTh: `อ่านค่า Analog ขา ${pinLabel} (GPIO ${gpio})`,
      summaryEn: `Read analog on ${pinLabel} (GPIO ${gpio})`,
    };
  }

  return {
    globals: [`const int ${varName} = ${gpio};`],
    setupLines: [`pinMode(${varName}, OUTPUT);`],
    loopLines: [`digitalWrite(${varName}, HIGH);`],
    cursorSnippet: `${gpio}`,
    summaryTh: `ตั้งค่าและสั่งงานขา ${pinLabel} (GPIO ${gpio})`,
    summaryEn: `Configure & drive ${pinLabel} (GPIO ${gpio})`,
  };
}

export function buildSmartInsertForComponent(
  comp: PlacedComponent,
  components: PlacedComponent[],
  extraWires: WireConnection[],
): SmartInsertSpec {
  const g = (k: string) => resolveEffectiveGpio(comp.id, k, components, extraWires);
  const idVar = toConstName(comp.label, comp.type.toUpperCase());

  switch (comp.type) {
    case 'led': {
      const pin = g('anode') ?? 4;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: [`pinMode(${v}, OUTPUT);`],
        loopLines: [
          `digitalWrite(${v}, HIGH);`,
          `delay(400);`,
          `digitalWrite(${v}, LOW);`,
          `delay(400);`,
        ],
        cursorSnippet: `digitalWrite(${pin}, HIGH);`,
        summaryTh: `สั่งไฟกระพริบ ${comp.label} (GPIO ${pin})`,
        summaryEn: `Blink ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'button': {
      const pin = g('sig') ?? 15;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);', `pinMode(${v}, INPUT_PULLUP);`],
        loopLines: [
          `if (digitalRead(${v}) == LOW) {`,
          `  Serial.println("${comp.label} pressed");`,
          `}`,
        ],
        cursorSnippet: `digitalRead(${pin}) == LOW`,
        summaryTh: `อ่านสถานะปุ่ม ${comp.label} (GPIO ${pin})`,
        summaryEn: `Read button ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'potentiometer': {
      const pin = g('sig') ?? 34;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);'],
        loopLines: [
          `int potVal = analogRead(${v});`,
          `Serial.print("Pot: "); Serial.println(potVal);`,
        ],
        cursorSnippet: `analogRead(${pin})`,
        summaryTh: `อ่านค่า Analog ${comp.label} (GPIO ${pin})`,
        summaryEn: `Read potentiometer ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'dht22': {
      const pin = g('data') ?? 14;
      return {
        includes: ['#include <DHT.h>'],
        globals: [`DHT dht(${pin}, DHT22);`],
        setupLines: ['Serial.begin(115200);', 'dht.begin();'],
        loopLines: [
          'float tempC = dht.readTemperature();',
          'float hum = dht.readHumidity();',
          'Serial.print("Temp: "); Serial.print(tempC); Serial.print(" C, Hum: "); Serial.println(hum);',
        ],
        cursorSnippet: `dht.readTemperature()`,
        summaryTh: `อ่านอุณหภูมิ/ความชื้น ${comp.label} (GPIO ${pin})`,
        summaryEn: `Read temp & humidity from ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'hcsr04': {
      const trig = g('trig') ?? 5;
      const echo = g('echo') ?? 18;
      return {
        globals: [`const int TRIG_PIN = ${trig};`, `const int ECHO_PIN = ${echo};`],
        setupLines: [
          'Serial.begin(115200);',
          'pinMode(TRIG_PIN, OUTPUT);',
          'pinMode(ECHO_PIN, INPUT);',
        ],
        loopLines: [
          'digitalWrite(TRIG_PIN, LOW); delayMicroseconds(2);',
          'digitalWrite(TRIG_PIN, HIGH); delayMicroseconds(10);',
          'digitalWrite(TRIG_PIN, LOW);',
          'long dur = pulseIn(ECHO_PIN, HIGH);',
          'float cm = dur / 58.2;',
          'Serial.print("Dist: "); Serial.print(cm); Serial.println(" cm");',
        ],
        cursorSnippet: `pulseIn(${echo}, HIGH) / 58.2`,
        summaryTh: `วัดระยะทาง ${comp.label} (TRIG ${trig}, ECHO ${echo})`,
        summaryEn: `Measure distance ${comp.label} (TRIG ${trig}, ECHO ${echo})`,
      };
    }
    case 'servo': {
      const pin = g('sig') ?? 13;
      return {
        includes: ['#include <ESP32Servo.h>'],
        globals: ['Servo myServo;'],
        setupLines: [`myServo.attach(${pin});`],
        loopLines: ['myServo.write(90);', 'delay(500);', 'myServo.write(150);', 'delay(500);'],
        cursorSnippet: `myServo.write(90);`,
        summaryTh: `สั่งหมุนเซอร์โว ${comp.label} (GPIO ${pin})`,
        summaryEn: `Drive servo ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'oled': {
      return {
        includes: ['#include <Wire.h>', '#include <Adafruit_SSD1306.h>'],
        globals: ['Adafruit_SSD1306 display(128, 64, &Wire, -1);'],
        setupLines: ['display.begin(SSD1306_SWITCHCAPVCC, 0x3C);'],
        loopLines: [
          'display.clearDisplay();',
          'display.setCursor(0, 0);',
          'display.println("ESP32 Studio");',
          'display.println("OLED Active");',
          'display.display();',
        ],
        cursorSnippet: `display.println("Hello!");`,
        summaryTh: `แสดงข้อความบนจอ ${comp.label} (I2C 0x3C)`,
        summaryEn: `Render text on ${comp.label} (I2C 0x3C)`,
      };
    }
    case 'lcd1602': {
      return {
        includes: ['#include <Wire.h>', '#include <LiquidCrystal_I2C.h>'],
        globals: ['LiquidCrystal_I2C lcd(0x27, 16, 2);'],
        setupLines: ['lcd.init();', 'lcd.backlight();'],
        loopLines: [
          'lcd.setCursor(0, 0);',
          'lcd.print("ESP32 Studio OK");',
          'lcd.setCursor(0, 1);',
          'lcd.print("I2C 16x2 Ready");',
        ],
        cursorSnippet: `lcd.print("Hello ESP32");`,
        summaryTh: `แสดงข้อความบนจอ ${comp.label} (I2C 0x27)`,
        summaryEn: `Display text on ${comp.label} (I2C 0x27)`,
      };
    }
    case 'buzzer': {
      const pin = g('sig') ?? 25;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: [`pinMode(${v}, OUTPUT);`],
        loopLines: [`tone(${v}, 1000, 180);`, 'delay(600);'],
        cursorSnippet: `tone(${pin}, 1000, 200);`,
        summaryTh: `ส่งเสียงบี๊บ ${comp.label} (GPIO ${pin})`,
        summaryEn: `Beep ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'neopixel': {
      const pin = g('din') ?? 26;
      return {
        includes: ['#include <Adafruit_NeoPixel.h>'],
        globals: [`Adafruit_NeoPixel strip(8, ${pin}, NEO_GRB + NEO_KHZ800);`],
        setupLines: ['strip.begin();', 'strip.show();'],
        loopLines: [
          'for (int i = 0; i < 8; i++) {',
          '  strip.setPixelColor(i, strip.Color(234, 88, 12));',
          '}',
          'strip.show();',
        ],
        cursorSnippet: `strip.setPixelColor(0, strip.Color(255, 80, 0));`,
        summaryTh: `สั่งสีไฟ RGB ${comp.label} (GPIO ${pin})`,
        summaryEn: `Light up ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'relay': {
      const pin = g('in') ?? 27;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: [`pinMode(${v}, OUTPUT);`],
        loopLines: [`digitalWrite(${v}, HIGH);`, 'delay(800);', `digitalWrite(${v}, LOW);`, 'delay(800);'],
        cursorSnippet: `digitalWrite(${pin}, HIGH);`,
        summaryTh: `สลับสวิตช์รีเลย์ ${comp.label} (GPIO ${pin})`,
        summaryEn: `Toggle relay ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'ldr': {
      const pin = g('ao') ?? 35;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);'],
        loopLines: [
          `int lightVal = analogRead(${v});`,
          'Serial.print("Light: "); Serial.println(lightVal);',
        ],
        cursorSnippet: `analogRead(${pin})`,
        summaryTh: `อ่านความสว่าง ${comp.label} (GPIO ${pin})`,
        summaryEn: `Read light sensor ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'pir': {
      const pin = g('out') ?? 19;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);', `pinMode(${v}, INPUT);`],
        loopLines: [
          `if (digitalRead(${v}) == HIGH) {`,
          '  Serial.println("Motion detected!");',
          '}',
        ],
        cursorSnippet: `digitalRead(${pin}) == HIGH`,
        summaryTh: `ตรวจจับความเคลื่อนไหว ${comp.label} (GPIO ${pin})`,
        summaryEn: `Detect motion on ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'microsd': {
      const cs = g('cs') ?? 5;
      return {
        includes: ['#include <SPI.h>', '#include <SD.h>'],
        globals: [`const int SD_CS_PIN = ${cs};`],
        setupLines: [
          'Serial.begin(115200);',
          'if (SD.begin(SD_CS_PIN)) {',
          '  File f = SD.open("/log.txt", FILE_WRITE);',
          '  f.println("ESP32 Boot OK");',
          '  f.close();',
          '}',
        ],
        cursorSnippet: `SD.open("/log.txt", FILE_WRITE)`,
        summaryTh: `บันทึกไฟล์ลง ${comp.label} (CS GPIO ${cs})`,
        summaryEn: `Log file to ${comp.label} (CS GPIO ${cs})`,
      };
    }
    case 'radar': {
      const pin = g('out') ?? 32;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);', `pinMode(${v}, INPUT);`],
        loopLines: [
          `if (digitalRead(${v}) == HIGH) {`,
          `  Serial.println("${comp.label}: TARGET DETECTED");`,
          `}`,
        ],
        cursorSnippet: `digitalRead(${pin}) == HIGH`,
        summaryTh: `ตรวจจับเป้าหมายด้วยเรดาร์ ${comp.label} (GPIO ${pin})`,
        summaryEn: `Read radar presence ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'water_pump': {
      const directPin = g('in');
      const relayPin = directPin === null ? g('vcc') : null;
      const pin = directPin ?? relayPin ?? 26;
      const v = relayPin !== null ? `${idVar}_RELAY_PIN` : `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};${relayPin !== null ? ' // switched via Relay/Driver' : ''}`],
        setupLines: ['Serial.begin(115200);', `pinMode(${v}, OUTPUT);`],
        loopLines: [
          `digitalWrite(${v}, HIGH);`,
          'Serial.println("Water Pump: ON");',
          'delay(1500);',
          `digitalWrite(${v}, LOW);`,
          'delay(1000);',
        ],
        cursorSnippet: `digitalWrite(${pin}, HIGH);`,
        summaryTh:
          relayPin !== null
            ? `สั่งเปิด-ปิดปั๊มน้ำ ${comp.label} ผ่านรีเลย์ (GPIO ${pin})`
            : `สั่งเปิด-ปิดปั๊มน้ำ ${comp.label} (GPIO ${pin})`,
        summaryEn:
          relayPin !== null
            ? `Drive water pump ${comp.label} via Relay (GPIO ${pin})`
            : `Drive water pump ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'robot_arm': {
      const basePin = g('base') ?? 13;
      const gripPin = g('grip') ?? 12;
      return {
        includes: ['#include <ESP32Servo.h>'],
        globals: ['Servo armBase;', 'Servo armGrip;'],
        setupLines: [`armBase.attach(${basePin});`, `armGrip.attach(${gripPin});`],
        loopLines: [
          'armBase.write(45); armGrip.write(140); delay(600);',
          'armBase.write(135); armGrip.write(35); delay(600);',
        ],
        cursorSnippet: `armBase.write(90); armGrip.write(45);`,
        summaryTh: `ควบคุมแขนกล ${comp.label} (BASE D${basePin}, GRIP D${gripPin})`,
        summaryEn: `Control robotic arm ${comp.label} (BASE D${basePin}, GRIP D${gripPin})`,
      };
    }
    case 'rpi_5':
    case 'rpi_4b':
    case 'rpi_zero2w':
    case 'rpi_pico_w':
    case 'arduino_uno':
    case 'arduino_mega':
    case 'arduino_nano':
    case 'esp32_s3':
    case 'esp32_c3':
    case 'esp32_c6':
    case 'esp32_cam':
    case 'esp8266_nodemcu':
    case 'wemos_d1_mini':
    case 'xiao_esp32c3':
    case 'teensy_41':
    case 'stm32_bluepill':
    case 'microbit_v2':
    case 'cad_glb': {
      return {
        includes: ['#include <Wire.h>'],
        setupLines: ['Serial.begin(115200);', 'Wire.begin(21, 22);'],
        loopLines: [`Serial.println("Link active -> ${comp.label}");`, 'delay(1000);'],
        cursorSnippet: `// Connected hardware: ${comp.label}`,
        summaryTh: `สร้างโค้ดเชื่อมต่อสื่อสารกับ ${comp.label}`,
        summaryEn: `Add I2C/Serial link code for ${comp.label}`,
      };
    }
    case 'mosfet_driver': {
      const pin = g('sig') ?? 26;
      const v = `${idVar}_GATE`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: [`pinMode(${v}, OUTPUT);`],
        loopLines: [`digitalWrite(${v}, HIGH); // Drive MOSFET load`],
        cursorSnippet: `digitalWrite(${pin}, HIGH);`,
        summaryTh: `ขับโหลดกำลังสูงผ่าน ${comp.label} (GPIO ${pin})`,
        summaryEn: `Drive power load via ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'npn_transistor': {
      const pin = g('base') ?? 25;
      const v = `${idVar}_BASE`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: [`pinMode(${v}, OUTPUT);`],
        loopLines: [`digitalWrite(${v}, HIGH);`],
        cursorSnippet: `digitalWrite(${pin}, HIGH);`,
        summaryTh: `ควบคุมสวิตช์ทรานซิสเตอร์ ${comp.label} (GPIO ${pin})`,
        summaryEn: `Switch NPN transistor ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'motor_driver': {
      const ena = g('ena') ?? 25;
      const in1 = g('in1') ?? 26;
      const in2 = g('in2') ?? 27;
      return {
        globals: [
          `const int L298N_ENA = ${ena};`,
          `const int L298N_IN1 = ${in1};`,
          `const int L298N_IN2 = ${in2};`,
        ],
        setupLines: ['pinMode(L298N_ENA, OUTPUT);', 'pinMode(L298N_IN1, OUTPUT);', 'pinMode(L298N_IN2, OUTPUT);'],
        loopLines: ['digitalWrite(L298N_IN1, HIGH);', 'digitalWrite(L298N_IN2, LOW);', 'analogWrite(L298N_ENA, 220);'],
        cursorSnippet: `analogWrite(${ena}, 220);`,
        summaryTh: `ขับมอเตอร์ด้วย ${comp.label} (ENA D${ena}, IN1 D${in1})`,
        summaryEn: `Drive motor with ${comp.label} (ENA D${ena}, IN1 D${in1})`,
      };
    }
    case 'water_level_sensor': {
      const pin = g('ao') ?? 34;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);'],
        loopLines: [
          `int waterLvlPct = map(analogRead(${v}), 0, 4095, 0, 100);`,
          'Serial.print("Water Level: "); Serial.print(waterLvlPct); Serial.println("%");',
        ],
        cursorSnippet: `map(analogRead(${pin}), 0, 4095, 0, 100)`,
        summaryTh: `อ่านระดับน้ำจาก ${comp.label} (ADC GPIO ${pin})`,
        summaryEn: `Read water tank level from ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'soil_moisture': {
      const pin = g('ao') ?? 34;
      const v = `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);'],
        loopLines: [
          `int soilRaw = analogRead(${v});`,
          'int moisturePct = constrain(map(soilRaw, 3800, 1150, 0, 100), 0, 100);',
          'Serial.print("Soil Moisture: "); Serial.print(moisturePct); Serial.println("%");',
        ],
        cursorSnippet: `analogRead(${pin})`,
        summaryTh: `อ่านความชื้นดินจาก ${comp.label} (ADC GPIO ${pin})`,
        summaryEn: `Read soil moisture from ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'ina219': {
      return {
        includes: ['#include <Wire.h>', '#include <Adafruit_INA219.h>'],
        globals: ['Adafruit_INA219 ina219;'],
        setupLines: ['Serial.begin(115200);', 'ina219.begin();'],
        loopLines: [
          'float busV = ina219.getBusVoltage_V();',
          'float currentMa = ina219.getCurrent_mA();',
          'Serial.print("Bus V="); Serial.print(busV); Serial.print(" I="); Serial.print(currentMa); Serial.println("mA");',
        ],
        cursorSnippet: 'ina219.getCurrent_mA()',
        summaryTh: `วัดแรงดันและกระแส I2C ด้วย ${comp.label}`,
        summaryEn: `Measure bus voltage & current with ${comp.label}`,
      };
    }
    case 'solar_panel': {
      const pin = g('sense') ?? 35;
      const v = `${idVar}_VSENSE`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);'],
        loopLines: [
          `int solarAdc = analogRead(${v});`,
          'float solarV = (solarAdc / 4095.0) * 6.0;',
          'Serial.print("Solar PV: "); Serial.print(solarV); Serial.println("V");',
        ],
        cursorSnippet: `analogRead(${pin})`,
        summaryTh: `อ่านแรงดันแสงแดดจาก ${comp.label} (ADC GPIO ${pin})`,
        summaryEn: `Read solar PV voltage from ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'dc_fan': {
      const directPin = g('in');
      const relayPin = directPin === null ? g('vcc') : null;
      const pin = directPin ?? relayPin ?? 26;
      const v = relayPin !== null ? `${idVar}_RELAY_PIN` : `${idVar}_PIN`;
      return {
        globals: [`const int ${v} = ${pin};${relayPin !== null ? ' // switched via Relay/Driver' : ''}`],
        setupLines: [`pinMode(${v}, OUTPUT);`],
        loopLines: [
          `digitalWrite(${v}, HIGH); // Cooling fan ON`,
          'delay(1200);',
          `digitalWrite(${v}, LOW);`,
          'delay(600);',
        ],
        cursorSnippet: `digitalWrite(${pin}, HIGH);`,
        summaryTh:
          relayPin !== null
            ? `ควบคุมพัดลม ${comp.label} ผ่านรีเลย์ (GPIO ${pin})`
            : `ควบคุมพัดลมระบายอากาศ ${comp.label} (GPIO ${pin})`,
        summaryEn:
          relayPin !== null
            ? `Drive cooling fan ${comp.label} via Relay (GPIO ${pin})`
            : `Drive cooling fan ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'mq2_gas': {
      const pin = g('ao') ?? 32;
      const v = `${idVar}_AO`;
      return {
        globals: [`const int ${v} = ${pin};`],
        setupLines: ['Serial.begin(115200);'],
        loopLines: [
          `int gasRaw = analogRead(${v});`,
          'Serial.print("MQ-2 Gas/Smoke ADC: "); Serial.println(gasRaw);',
        ],
        cursorSnippet: `analogRead(${pin})`,
        summaryTh: `อ่านค่าแก๊สและควันจาก ${comp.label} (ADC GPIO ${pin})`,
        summaryEn: `Read MQ-2 gas/smoke ADC from ${comp.label} (GPIO ${pin})`,
      };
    }
    case 'breadboard':
    case 'battery18650':
    case 'tp4056_charger':
    case 'buck_converter':
    case 'boost_converter':
    case 'dc_power_12v':
    case 'level_shifter':
    case 'capacitor_module':
    case 'prop_box':
    case 'prop_car':
    case 'prop_water_tank':
    default:
      return {
        cursorSnippet: `// ${comp.label}`,
        summaryTh: `แทรกคอมเมนต์ ${comp.label}`,
        summaryEn: `Insert ${comp.label} comment`,
      };
  }
}

export function buildSmartInsertForComponentPin(
  comp: PlacedComponent,
  pinKey: string,
  components: PlacedComponent[],
  extraWires: WireConnection[],
): SmartInsertSpec {
  const resolvedGpio = resolveEffectiveGpio(comp.id, pinKey, components, extraWires);

  if (comp.type === 'breadboard') {
    const socket = findBreadboardSocket(pinKey);
    const label = socket?.label ?? pinKey;
    if (resolvedGpio !== null) {
      const v = `BB_GPIO_${resolvedGpio}`;
      return {
        globals: [`const int ${v} = ${resolvedGpio}; // Breadboard ${label}`],
        setupLines: [`pinMode(${v}, OUTPUT);`],
        loopLines: [`digitalWrite(${v}, HIGH);`],
        cursorSnippet: `${resolvedGpio}`,
        summaryTh: `ใช้สัญญาณรู ${label} (เชื่อมต่อ GPIO ${resolvedGpio})`,
        summaryEn: `Use breadboard hole ${label} (GPIO ${resolvedGpio})`,
      };
    }
    return {
      cursorSnippet: `// Breadboard ${label}`,
      summaryTh: `รู ${label} (ยังไม่เชื่อมกับขา GPIO)`,
      summaryEn: `Hole ${label} (not wired to GPIO)`,
    };
  }

  // For normal hardware modules, smart insert generates the full working driver snippet for that module!
  const base = buildSmartInsertForComponent(comp, components, extraWires);
  if (resolvedGpio !== null) {
    return {
      ...base,
      cursorSnippet: `${resolvedGpio}`,
    };
  }
  return base;
}

export function buildSmartInsertForSubpart(subpartId: Esp32SubpartId): SmartInsertSpec {
  switch (subpartId) {
    case 'led_gpio2':
      return {
        globals: ['const int ONBOARD_LED = 2;'],
        setupLines: ['pinMode(ONBOARD_LED, OUTPUT);'],
        loopLines: [
          'digitalWrite(ONBOARD_LED, HIGH);',
          'delay(400);',
          'digitalWrite(ONBOARD_LED, LOW);',
          'delay(400);',
        ],
        cursorSnippet: 'LED_BUILTIN',
        summaryTh: 'สั่งกระพริบ LED สีน้ำเงินบนบอร์ด (GPIO 2)',
        summaryEn: 'Blink onboard blue LED (GPIO 2)',
      };
    case 'btn_boot':
      return {
        globals: ['const int BOOT_BTN = 0;'],
        setupLines: ['Serial.begin(115200);', 'pinMode(BOOT_BTN, INPUT_PULLUP);'],
        loopLines: ['if (digitalRead(BOOT_BTN) == LOW) { Serial.println("BOOT pressed"); }'],
        cursorSnippet: 'digitalRead(0) == LOW',
        summaryTh: 'อ่านค่าปุ่ม BOOT บนบอร์ด (GPIO 0)',
        summaryEn: 'Read onboard BOOT button (GPIO 0)',
      };
    case 'usb_c':
    case 'cp2102':
      return {
        setupLines: ['Serial.begin(115200);'],
        loopLines: ['Serial.println("ESP32 USB Serial Ready");'],
        cursorSnippet: 'Serial.println("Hello ESP32");',
        summaryTh: 'เปิดใช้งาน Serial Monitor 115200 baud',
        summaryEn: 'Initialize Serial Monitor at 115200 baud',
      };
    case 'wroom_module':
      return {
        setupLines: ['Serial.begin(115200);', 'Serial.println("ESP-WROOM-32 Dual-Core Ready");'],
        cursorSnippet: 'millis()',
        summaryTh: 'ตั้งค่า Serial สำหรับชิป ESP-WROOM-32',
        summaryEn: 'Setup Serial for ESP-WROOM-32 MCU',
      };
    default:
      return {
        setupLines: ['Serial.begin(115200);'],
        cursorSnippet: `// ESP32 ${subpartId}`,
        summaryTh: `แทรกโค้ดอ้างอิง ${subpartId}`,
        summaryEn: `Insert ${subpartId} reference`,
      };
  }
}

/**
 * Auto-generates a complete, clean, immediately runnable ESP32 Arduino sketch
 * wired to the exact GPIOs of every placed component on the workbench
 * (including Breadboard 400pt pass-through routes).
 */
export function generateCircuitStarterSketch(
  components: PlacedComponent[],
  extraWires: WireConnection[],
  lang: Language = 'en',
): string {
  const includes: string[] = [];
  const globals: string[] = [];
  const setupLines: string[] = ['Serial.begin(115200);'];
  const loopLines: string[] = [];

  const pushUnique = (arr: string[], item: string) => {
    if (!arr.includes(item)) arr.push(item);
  };

  const activeComps = components.filter(
    (c) =>
      c.type !== 'breadboard' &&
      c.type !== 'battery18650' &&
      c.type !== 'tp4056_charger' &&
      c.type !== 'buck_converter' &&
      COMPONENT_CATALOG[c.type]?.category !== 'prop',
  );

  // Deduplicate singleton hardware instances (OLED, LCD, DHT, Servo, NeoPixel, SD)
  const seenSingletons = new Set<string>();
  const usedVars = new Set<string>();
  const uniqueVar = (base: string): string => {
    let candidate = base;
    let idx = 2;
    while (usedVars.has(candidate)) {
      candidate = `${base}_${idx++}`;
    }
    usedVars.add(candidate);
    return candidate;
  };

  let ledCount = 0;
  let hasDelay = false;

  for (const comp of activeComps) {
    const g = (k: string) => resolveEffectiveGpio(comp.id, k, components, extraWires);
    const idVar = toConstName(comp.label, comp.type.toUpperCase());

    switch (comp.type) {
      case 'led': {
        const pin = g('anode');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, OUTPUT);`);
        loopLines.push(`digitalWrite(${v}, (tick % 2 == ${ledCount % 2}) ? HIGH : LOW);`);
        ledCount++;
        break;
      }
      case 'button': {
        const pin = g('sig');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, INPUT_PULLUP);`);
        loopLines.push(
          `if (digitalRead(${v}) == LOW) { Serial.println("${comp.label}: PRESSED"); }`,
        );
        break;
      }
      case 'potentiometer': {
        const pin = g('sig');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        const valVar = uniqueVar('potVal');
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        loopLines.push(`int ${valVar} = analogRead(${v});`);
        loopLines.push(`Serial.print("${comp.label}: "); Serial.println(${valVar});`);
        break;
      }
      case 'dht22': {
        const pin = g('data');
        if (pin === null || seenSingletons.has('dht22')) break;
        seenSingletons.add('dht22');
        pushUnique(includes, '#include <DHT.h>');
        globals.push(`DHT dht(${pin}, DHT22); // ${comp.label}`);
        setupLines.push('dht.begin();');
        loopLines.push('float tempC = dht.readTemperature();');
        loopLines.push('float hum = dht.readHumidity();');
        loopLines.push(
          'Serial.print("DHT22 Temp="); Serial.print(tempC); Serial.print("C Hum="); Serial.println(hum);',
        );
        break;
      }
      case 'hcsr04': {
        const trig = g('trig');
        const echo = g('echo');
        if (trig === null || echo === null || seenSingletons.has('hcsr04')) break;
        seenSingletons.add('hcsr04');
        globals.push(`const int TRIG_PIN = ${trig};`);
        globals.push(`const int ECHO_PIN = ${echo};`);
        setupLines.push('pinMode(TRIG_PIN, OUTPUT);');
        setupLines.push('pinMode(ECHO_PIN, INPUT);');
        loopLines.push('digitalWrite(TRIG_PIN, HIGH); delayMicroseconds(10); digitalWrite(TRIG_PIN, LOW);');
        loopLines.push('float distCm = pulseIn(ECHO_PIN, HIGH) / 58.2;');
        loopLines.push('Serial.print("Distance: "); Serial.print(distCm); Serial.println(" cm");');
        break;
      }
      case 'servo': {
        const pin = g('sig');
        if (pin === null || seenSingletons.has('servo')) break;
        seenSingletons.add('servo');
        pushUnique(includes, '#include <ESP32Servo.h>');
        globals.push('Servo myServo;');
        setupLines.push(`myServo.attach(${pin});`);
        loopLines.push('myServo.write((tick % 2 == 0) ? 45 : 135);');
        break;
      }
      case 'oled': {
        if (g('sda') !== 21 || g('scl') !== 22 || seenSingletons.has('oled')) break;
        seenSingletons.add('oled');
        pushUnique(includes, '#include <Wire.h>');
        pushUnique(includes, '#include <Adafruit_SSD1306.h>');
        globals.push('Adafruit_SSD1306 display(128, 64, &Wire, -1);');
        setupLines.push('display.begin(SSD1306_SWITCHCAPVCC, 0x3C);');
        loopLines.push('display.clearDisplay();');
        loopLines.push('display.setCursor(0, 0);');
        loopLines.push('display.println("ESP32 Auto-Sketch");');
        loopLines.push('display.print("Tick: "); display.println(tick);');
        loopLines.push('display.display();');
        break;
      }
      case 'lcd1602': {
        if (g('sda') !== 21 || g('scl') !== 22 || seenSingletons.has('lcd1602')) break;
        seenSingletons.add('lcd1602');
        pushUnique(includes, '#include <Wire.h>');
        pushUnique(includes, '#include <LiquidCrystal_I2C.h>');
        globals.push('LiquidCrystal_I2C lcd(0x27, 16, 2);');
        setupLines.push('lcd.init();');
        setupLines.push('lcd.backlight();');
        loopLines.push('lcd.setCursor(0, 0);');
        loopLines.push('lcd.print("ESP32 Ready");');
        loopLines.push('lcd.setCursor(0, 1);');
        loopLines.push('lcd.print("Tick: "); lcd.print(tick);');
        break;
      }
      case 'buzzer': {
        const pin = g('sig');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, OUTPUT);`);
        loopLines.push(`if (tick % 4 == 0) { tone(${v}, 1047, 160); }`);
        break;
      }
      case 'neopixel': {
        const pin = g('din');
        if (pin === null || seenSingletons.has('neopixel')) break;
        seenSingletons.add('neopixel');
        pushUnique(includes, '#include <Adafruit_NeoPixel.h>');
        globals.push(`Adafruit_NeoPixel strip(8, ${pin}, NEO_GRB + NEO_KHZ800);`);
        setupLines.push('strip.begin();');
        loopLines.push('for (int i = 0; i < 8; i++) {');
        loopLines.push('  strip.setPixelColor(i, (i == (tick % 8)) ? strip.Color(234, 88, 12) : strip.Color(15, 25, 40));');
        loopLines.push('}');
        loopLines.push('strip.show();');
        break;
      }
      case 'relay': {
        const pin = g('in');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, OUTPUT);`);
        loopLines.push(`digitalWrite(${v}, (tick % 4 < 2) ? HIGH : LOW);`);
        break;
      }
      case 'ldr': {
        const pin = g('ao');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        const valVar = uniqueVar('ldrVal');
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        loopLines.push(`int ${valVar} = analogRead(${v});`);
        loopLines.push(`Serial.print("${comp.label}: "); Serial.println(${valVar});`);
        break;
      }
      case 'pir': {
        const pin = g('out');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, INPUT);`);
        loopLines.push(
          `if (digitalRead(${v}) == HIGH) { Serial.println("${comp.label}: MOTION"); }`,
        );
        break;
      }
      case 'microsd': {
        const cs = g('cs');
        if (cs === null || seenSingletons.has('microsd')) break;
        seenSingletons.add('microsd');
        pushUnique(includes, '#include <SPI.h>');
        pushUnique(includes, '#include <SD.h>');
        globals.push(`const int SD_CS_PIN = ${cs};`);
        setupLines.push('if (SD.begin(SD_CS_PIN)) {');
        setupLines.push('  File f = SD.open("/log.txt", FILE_WRITE);');
        setupLines.push('  f.println("Auto-Sketch Boot OK");');
        setupLines.push('  f.close();');
        setupLines.push('  Serial.println("MicroSD mounted & logged");');
        setupLines.push('}');
        break;
      }
      case 'radar': {
        const pin = g('out');
        if (pin === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, INPUT);`);
        loopLines.push(
          `if (digitalRead(${v}) == HIGH) { Serial.println("${comp.label}: TARGET DETECTED"); }`,
        );
        break;
      }
      case 'water_pump': {
        const directPin = g('in');
        const relayPin = directPin === null ? g('vcc') : null;
        const pin = directPin ?? relayPin;
        if (pin === null) break;
        if (relayPin !== null && activeComps.some((other) => other.type === 'relay' && resolveEffectiveGpio(other.id, 'in', components, extraWires) === relayPin)) {
          loopLines.push(`// ${comp.label} switched by Relay on GPIO ${relayPin}`);
          break;
        }
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, OUTPUT);`);
        loopLines.push(`digitalWrite(${v}, (tick % 4 < 3) ? HIGH : LOW);`);
        loopLines.push(`Serial.println((tick % 4 < 3) ? "${comp.label}: PUMPING" : "${comp.label}: STANDBY");`);
        break;
      }
      case 'robot_arm': {
        const base = g('base');
        const grip = g('grip');
        if ((base === null && grip === null) || seenSingletons.has('robot_arm')) break;
        seenSingletons.add('robot_arm');
        pushUnique(includes, '#include <ESP32Servo.h>');
        if (base !== null) {
          globals.push('Servo armBase;');
          setupLines.push(`armBase.attach(${base});`);
          loopLines.push('armBase.write((tick % 2 == 0) ? 50 : 130);');
        }
        if (grip !== null) {
          globals.push('Servo armGrip;');
          setupLines.push(`armGrip.attach(${grip});`);
          loopLines.push('armGrip.write((tick % 2 == 0) ? 140 : 35);');
        }
        break;
      }
      case 'mosfet_driver': {
        const sig = g('sig');
        if (sig === null) break;
        const v = uniqueVar(`${idVar}_GATE`);
        globals.push(`const int ${v} = ${sig}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, OUTPUT);`);
        loopLines.push(`digitalWrite(${v}, (tick % 4 < 3) ? HIGH : LOW);`);
        break;
      }
      case 'npn_transistor': {
        const base = g('base');
        if (base === null) break;
        const v = uniqueVar(`${idVar}_BASE`);
        globals.push(`const int ${v} = ${base}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, OUTPUT);`);
        loopLines.push(`digitalWrite(${v}, (tick % 2 == 0) ? HIGH : LOW);`);
        break;
      }
      case 'motor_driver': {
        const ena = g('ena');
        const in1 = g('in1');
        if (in1 === null && ena === null) break;
        if (in1 !== null) {
          const v = uniqueVar('L298N_IN1');
          globals.push(`const int ${v} = ${in1};`);
          setupLines.push(`pinMode(${v}, OUTPUT);`);
          loopLines.push(`digitalWrite(${v}, (tick % 4 < 3) ? HIGH : LOW);`);
        }
        if (ena !== null) {
          const ve = uniqueVar('L298N_ENA');
          globals.push(`const int ${ve} = ${ena};`);
          setupLines.push(`pinMode(${ve}, OUTPUT);`);
          loopLines.push(`analogWrite(${ve}, (tick % 4 < 3) ? 220 : 0);`);
        }
        break;
      }
      case 'water_level_sensor': {
        const ao = g('ao');
        if (ao === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        const valVar = uniqueVar('waterPct');
        globals.push(`const int ${v} = ${ao}; // ${comp.label}`);
        loopLines.push(`int ${valVar} = map(analogRead(${v}), 0, 4095, 0, 100);`);
        loopLines.push(`Serial.print("Water Level: "); Serial.print(${valVar}); Serial.println("%");`);
        break;
      }
      case 'soil_moisture': {
        const ao = g('ao');
        if (ao === null) break;
        const v = uniqueVar(`${idVar}_PIN`);
        const valVar = uniqueVar('soilPct');
        globals.push(`const int ${v} = ${ao}; // ${comp.label}`);
        loopLines.push(`int ${valVar} = constrain(map(analogRead(${v}), 3800, 1150, 0, 100), 0, 100);`);
        loopLines.push(`Serial.print("Soil Moisture: "); Serial.print(${valVar}); Serial.println("%");`);
        break;
      }
      case 'ina219': {
        if (g('sda') !== 21 || g('scl') !== 22 || seenSingletons.has('ina219')) break;
        seenSingletons.add('ina219');
        pushUnique(includes, '#include <Wire.h>');
        pushUnique(includes, '#include <Adafruit_INA219.h>');
        globals.push('Adafruit_INA219 ina219;');
        setupLines.push('ina219.begin();');
        loopLines.push('Serial.print("Power mW="); Serial.println(ina219.getPower_mW());');
        break;
      }
      case 'solar_panel': {
        const sense = g('sense');
        if (sense === null) break;
        const v = uniqueVar(`${idVar}_VSENSE`);
        const vVar = uniqueVar('solarV');
        globals.push(`const int ${v} = ${sense}; // ${comp.label}`);
        loopLines.push(`float ${vVar} = (analogRead(${v}) / 4095.0) * 6.0;`);
        loopLines.push(`Serial.print("Solar PV: "); Serial.print(${vVar}); Serial.println("V");`);
        break;
      }
      case 'dc_fan': {
        const directPin = g('in');
        const relayPin = directPin === null ? g('vcc') : null;
        const pin = directPin ?? relayPin;
        if (pin === null) break;
        if (relayPin !== null && activeComps.some((other) => other.type === 'relay' && resolveEffectiveGpio(other.id, 'in', components, extraWires) === relayPin)) {
          loopLines.push(`// ${comp.label} switched by Relay on GPIO ${relayPin}`);
          break;
        }
        const v = uniqueVar(`${idVar}_PIN`);
        globals.push(`const int ${v} = ${pin}; // ${comp.label}`);
        setupLines.push(`pinMode(${v}, OUTPUT);`);
        loopLines.push(`digitalWrite(${v}, (tick % 4 < 2) ? HIGH : LOW);`);
        break;
      }
      case 'mq2_gas': {
        const ao = g('ao');
        if (ao === null) break;
        const v = uniqueVar(`${idVar}_AO`);
        const valVar = uniqueVar('gasAdc');
        globals.push(`const int ${v} = ${ao}; // ${comp.label}`);
        loopLines.push(`int ${valVar} = analogRead(${v});`);
        loopLines.push(`Serial.print("MQ-2 Gas: "); Serial.println(${valVar});`);
        break;
      }
    }
  }

  // Fallback to onboard LED (GPIO 2) if no external GPIO-wired devices were found
  if (loopLines.length === 0) {
    globals.push('const int ONBOARD_LED = 2;');
    setupLines.push('pinMode(ONBOARD_LED, OUTPUT);');
    loopLines.push('digitalWrite(ONBOARD_LED, (tick % 2 == 0) ? HIGH : LOW);');
    loopLines.push('Serial.print("ESP32 Heartbeat #"); Serial.println(tick);');
  }

  globals.push('int tick = 0;');
  loopLines.push('tick++;');
  if (!hasDelay) {
    loopLines.push('delay(500);');
    hasDelay = true;
  }

  const headerComment =
    lang === 'th'
      ? '// สร้างโค้ดอัตโนมัติจากวงจรปัจจุบัน (ESP32 Studio)'
      : '// Auto-generated starter sketch from current circuit (ESP32 Studio)';

  const sections: string[] = [headerComment];
  if (includes.length > 0) sections.push(includes.join('\n'));
  if (globals.length > 0) sections.push(globals.join('\n'));
  sections.push(`void setup() {\n${setupLines.map((l) => `  ${l}`).join('\n')}\n}`);
  sections.push(`void loop() {\n${loopLines.map((l) => `  ${l}`).join('\n')}\n}`);

  return sections.join('\n\n') + '\n';
}
