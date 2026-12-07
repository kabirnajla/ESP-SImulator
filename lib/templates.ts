import { BoardPose, PlacedComponent, StarterPreset, WireConnection } from './types';
import {
  footprintsOverlap,
  getComponentFootprint,
  getEsp32Footprint,
} from './layoutPhysics';

export const DEFAULT_FREEFORM_CODE = `// Freeform ESP32 Sandbox Sketch
const int LED = 2; // Onboard Blue LED

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
  Serial.println("ESP32 Freeform Studio Ready");
}

void loop() {
  digitalWrite(LED, HIGH);
  Serial.println("GPIO 2 -> HIGH");
  delay(600);
  digitalWrite(LED, LOW);
  Serial.println("GPIO 2 -> LOW");
  delay(600);
}`;

export const STARTER_PRESETS: StarterPreset[] = [
  {
    id: 'freeform-workbench',
    titleTh: 'โปรเจกต์อิสระ (Freeform Sandbox)',
    titleEn: 'Freeform Sandbox Workbench',
    descTh: 'เริ่มต้นจากบอร์ด ESP32 และ Breadboard เปล่า — ลากจัดวางอุปกรณ์ เชื่อมสาย และออกแบบกล่องได้ตามต้องการ',
    descEn: 'Open ESP32 + 400-pt breadboard workspace ready for freeform wiring and custom 3D enclosure design.',
    boardPose: { xMm: -26, zMm: 0, rotationDeg: 0 },
    code: DEFAULT_FREEFORM_CODE,
    components: [
      {
        id: 'bb-main',
        type: 'breadboard',
        label: 'Breadboard 400pt',
        xMm: 28,
        zMm: 0,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
    ],
    enclosureOverrides: {
      style: 'snap_fit',
      innerWidthMm: 112,
      innerLengthMm: 94,
      innerHeightMm: 26,
      offsetXMm: 2,
      offsetZMm: 0,
    },
  },
  {
    id: 'smart-climate-node',
    titleTh: 'สถานีวัดอากาศ OLED + DHT22 + พัดลมขับด้วยทรานซิสเตอร์ 2N2222',
    titleEn: 'OLED Climate Monitor + 2N2222 Cooling Fan',
    descTh: 'ESP32 + จอ OLED I2C + DHT22 + ปุ่มสลับ °C/°F พร้อมวงจรทรานซิสเตอร์ 2N2222 NPN ขับพัดลมระบายอากาศ 5V อัตโนมัติเมื่ออุณหภูมิสูง',
    descEn: 'ESP32 + 128x64 I2C OLED + DHT22 + unit toggle button + 2N2222 NPN transistor stage driving a 40mm 5V cooling fan.',
    boardPose: { xMm: -32, zMm: 8, rotationDeg: 0 },
    code: `#include <DHT.h>
#include <Adafruit_SSD1306.h>

DHT dht(27, DHT22);
Adafruit_SSD1306 display(128, 64);
const int BTN_PIN = 15;
const int FAN_NPN = 26; // 2N2222 NPN Base (1k resistor) -> 5V Cooling Fan
const int LED = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
  pinMode(FAN_NPN, OUTPUT);
  pinMode(BTN_PIN, INPUT_PULLUP);
  dht.begin();
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  Serial.println("Climate & Cooling Node Booted");
}

void loop() {
  float tC = dht.readTemperature();
  float h = dht.readHumidity();
  int showF = (digitalRead(BTN_PIN) == LOW);
  int coolOn = (tC >= 28.0 || showF);
  float tVal = showF ? (tC * 1.8 + 32.0) : tC;
  String unit = showF ? " F" : " C";

  digitalWrite(FAN_NPN, coolOn ? HIGH : LOW);
  digitalWrite(LED, coolOn ? HIGH : LOW);

  display.clearDisplay();
  display.drawRect(0, 0, 128, 64, WHITE);
  display.setTextSize(1);
  display.setCursor(8, 8);
  display.println(coolOn ? "CLIMATE · FAN ON" : "CLIMATE MONITOR");
  display.setTextSize(2);
  display.setCursor(8, 24);
  display.println(String(tVal) + unit);
  display.setTextSize(1);
  display.setCursor(8, 48);
  display.println("RH: " + String(h) + "%");
  display.display();

  Serial.println("Temp=" + String(tVal) + unit + " RH=" + String(h) + "% FAN=" + String(coolOn));
  delay(450);
}`,
    components: [
      {
        id: 'oled-1',
        type: 'oled',
        label: '0.96" OLED',
        xMm: -32,
        zMm: -40,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21' },
      },
      {
        id: 'dht-1',
        type: 'dht22',
        label: 'DHT22',
        xMm: 4,
        zMm: -36,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', data: 'D27', gnd: 'GND' },
      },
      {
        id: 'npn-fan',
        type: 'npn_transistor',
        label: '2N2222 NPN',
        xMm: 4,
        zMm: 0,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { base: 'D26', vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'fan-1',
        type: 'dc_fan',
        label: '5V Cooling Fan',
        xMm: 42,
        zMm: 0,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'btn-1',
        type: 'button',
        label: '°C/°F Button',
        xMm: 4,
        zMm: 30,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D15', gnd: 'GND' },
      },
    ],
    extraWires: [
      {
        id: 'ew-climate-npn-fan',
        from: { kind: 'comp', compId: 'npn-fan', pinKey: 'collector' },
        to: { kind: 'comp', compId: 'fan-1', pinKey: 'in' },
        color: '#F97316',
      },
    ],
    enclosureOverrides: {
      style: 'snap_fit',
      innerWidthMm: 126,
      innerLengthMm: 112,
      innerHeightMm: 28,
      offsetXMm: 8,
      offsetZMm: -6,
    },
  },
  {
    id: 'automation-console',
    titleTh: 'คอนโซลควบคุมรีเลย์ + LCD 16×2 + พัดลมโหลดจริง',
    titleEn: 'Relay & 16×2 LCD Control Console + Fan Load',
    descTh: 'LCD 16×2 I2C + รีเลย์ 5V Optocoupler ตัดต่อพัดลมระบายอากาศ 5V + วอลุ่มตั้งเกณฑ์ + ปุ่ม Override ในกล่องคอนโซลหน้าเอียง',
    descEn: '16x2 I2C LCD + opto-isolated 5V Relay switching a real 40mm DC fan load + potentiometer + override button.',
    boardPose: { xMm: -36, zMm: 16, rotationDeg: 0 },
    code: `#include <LiquidCrystal_I2C.h>

LiquidCrystal_I2C lcd(0x27, 16, 2);
const int RELAY_PIN = 25;
const int POT_PIN = 34;
const int BTN_PIN = 15;

void setup() {
  Serial.begin(115200);
  pinMode(RELAY_PIN, OUTPUT);
  pinMode(BTN_PIN, INPUT_PULLUP);
  lcd.init();
  lcd.backlight();
  Serial.println("Automation Console Ready");
}

void loop() {
  int val = analogRead(POT_PIN);
  int pct = map(val, 0, 4095, 0, 100);
  int btn = (digitalRead(BTN_PIN) == LOW);
  int relayOn = (pct > 50 || btn);

  digitalWrite(RELAY_PIN, relayOn ? HIGH : LOW);

  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("LOAD: " + String(pct) + "%");
  lcd.setCursor(0, 1);
  lcd.print(relayOn ? "FAN CMD: ON" : "FAN CMD: STANDBY");

  Serial.println("POT=" + String(pct) + "% RELAY=" + String(relayOn));
  delay(350);
}`,
    components: [
      {
        id: 'lcd-1',
        type: 'lcd1602',
        label: 'LCD 16x2',
        xMm: -4,
        zMm: -38,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
      },
      {
        id: 'relay-1',
        type: 'relay',
        label: '5V Relay',
        xMm: 4,
        zMm: 10,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', in: 'D25', gnd: 'GND', com: 'VIN' },
      },
      {
        id: 'fan-1',
        type: 'dc_fan',
        label: 'Switched Fan',
        xMm: 48,
        zMm: 8,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { gnd: 'GND' },
      },
      {
        id: 'pot-1',
        type: 'potentiometer',
        label: 'Control Knob',
        xMm: -8,
        zMm: 46,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', sig: 'D34', gnd: 'GND' },
      },
      {
        id: 'btn-1',
        type: 'button',
        label: 'Override Btn',
        xMm: 20,
        zMm: 46,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D15', gnd: 'GND' },
      },
    ],
    extraWires: [
      {
        id: 'ew-console-relay-fan',
        from: { kind: 'comp', compId: 'relay-1', pinKey: 'no' },
        to: { kind: 'comp', compId: 'fan-1', pinKey: 'vcc' },
        color: '#F97316',
      },
    ],
    enclosureOverrides: {
      style: 'sloped_console',
      innerWidthMm: 138,
      innerLengthMm: 132,
      innerHeightMm: 36,
      slopeDropMm: 10,
      offsetXMm: 8,
      offsetZMm: 0,
    },
  },
  {
    id: 'radar-servo-pack',
    titleTh: 'ไม้กั้นอัลตราโซนิก + ชิปแปลงลอจิก 3.3V↔5V + Boost 5V',
    titleEn: 'Portable Ultrasonic Gate + BSS138 Shifter + MT3608 5V',
    descTh: 'แบต 18650 → TP4056 → MT3608 เพิ่มไฟ 3.7V เป็น 5V เลี้ยง Servo/HC-SR04 พร้อมชิป BSS138 แปลงสัญญาณ ECHO 5V→3.3V ป้องกันขา ESP32',
    descEn: '18650 -> TP4056 -> MT3608 5V Boost rail + BSS138 level shifter protecting ESP32 GPIO18 from 5V HC-SR04 ECHO + SG90 gate servo.',
    boardPose: { xMm: -14, zMm: 16, rotationDeg: 0 },
    code: `#include <Servo.h>

const int TRIG = 5;
const int ECHO = 18; // Routed through BSS138 5V -> 3.3V Logic Level Shifter
const int BUZ = 14;
Servo gateServo;

void setup() {
  Serial.begin(115200);
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
  gateServo.attach(13);
  Serial.println("Portable Gate (MT3608 5V + BSS138) Ready");
}

void loop() {
  digitalWrite(TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG, LOW);
  int dist = pulseIn(ECHO, HIGH) / 58;

  if (dist < 25) {
    gateServo.write(95);
    tone(BUZ, 880, 180);
    Serial.println("DETECTED " + String(dist) + "cm -> OPEN");
  } else {
    gateServo.write(10);
    noTone(BUZ);
    Serial.println("CLEAR " + String(dist) + "cm -> CLOSED");
  }
  delay(450);
}`,
    components: [
      {
        id: 'ultra-1',
        type: 'hcsr04',
        label: 'HC-SR04 (5V)',
        xMm: -14,
        zMm: -44,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', trig: 'D5', gnd: 'GND' },
      },
      {
        id: 'shifter-1',
        type: 'level_shifter',
        label: 'BSS138 3.3↔5V',
        xMm: -14,
        zMm: -22,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { hv: 'VIN', lv: '3V3', gnd: 'GND', lv1: 'D18' },
      },
      {
        id: 'servo-1',
        type: 'servo',
        label: 'SG90 Servo',
        xMm: -52,
        zMm: 6,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', sig: 'D13', gnd: 'GND' },
      },
      {
        id: 'buz-1',
        type: 'buzzer',
        label: 'Piezo Alarm',
        xMm: -52,
        zMm: 34,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D14', gnd: 'GND' },
      },
      {
        id: 'boost-1',
        type: 'boost_converter',
        label: 'MT3608 5V Boost',
        xMm: 34,
        zMm: -42,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { out_pos: 'VIN', in_neg: 'GND' },
      },
      {
        id: 'tp4056-1',
        type: 'tp4056_charger',
        label: 'TP4056 BMS',
        xMm: 28,
        zMm: -14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { gnd: 'GND' },
      },
      {
        id: 'bat-1',
        type: 'battery18650',
        label: '18650 3.7V Cell',
        xMm: 44,
        zMm: 28,
        yMm: 0,
        rotationDeg: 90,
        pinMap: {},
      },
    ],
    extraWires: [
      {
        id: 'ew-radar-echo-hv',
        from: { kind: 'comp', compId: 'ultra-1', pinKey: 'echo' },
        to: { kind: 'comp', compId: 'shifter-1', pinKey: 'hv1' },
        color: '#0EA5E9',
      },
      {
        id: 'ew-radar-tp-boost',
        from: { kind: 'comp', compId: 'tp4056-1', pinKey: 'out_pos' },
        to: { kind: 'comp', compId: 'boost-1', pinKey: 'in_pos' },
        color: '#EF4444',
      },
      {
        id: 'ew-radar-bat-pos',
        from: { kind: 'comp', compId: 'bat-1', pinKey: 'vcc' },
        to: { kind: 'comp', compId: 'tp4056-1', pinKey: 'bat_pos' },
        color: '#F97316',
      },
      {
        id: 'ew-radar-bat-gnd',
        from: { kind: 'comp', compId: 'bat-1', pinKey: 'gnd' },
        to: { kind: 'comp', compId: 'tp4056-1', pinKey: 'gnd' },
        color: '#334155',
      },
    ],
    enclosureOverrides: {
      style: 'screw_lid',
      innerWidthMm: 168,
      innerLengthMm: 122,
      innerHeightMm: 34,
      offsetXMm: 8,
      offsetZMm: -2,
    },
  },
  {
    id: 'smart-water-pump',
    titleTh: 'ระบบปั๊มน้ำอัตโนมัติ (12V → Buck 5V + Cap/Diode + MOSFET + วัดระดับน้ำ)',
    titleEn: 'MOSFET Water Pump + 12V Buck + Flyback + Liquid Probe',
    descTh: 'วงจรปั๊มน้ำครบตามหลักวิศวกรรม: แหล่งจ่าย 12V → LM2596 5V 3A → คาปาซิเตอร์ 470µF + ไดโอดกันไฟย้อน → IRLZ44N MOSFET ขับปั๊มน้ำ + เซนเซอร์ระดับน้ำจริง (ไม่ใช้ HC-SR04)',
    descEn: 'Real-world pump power chain: 12V PSU -> LM2596 5V 3A Buck -> 470uF cap + 1N5819 flyback -> IRLZ44N MOSFET driving 5V pump with LM393 liquid level probe.',
    boardPose: { xMm: -50, zMm: 16, rotationDeg: 0 },
    code: `// Closed-Loop Smart Water Pump (12V->5V Buck + 470uF/Flyback + IRLZ44N MOSFET + Liquid Probe)
const int MOSFET_PIN = 26; // Logic-level MOSFET Gate (drives Pump)
const int LEVEL_AO   = 34; // Water Level Analog Probe
const int LEVEL_DO   = 35; // LM393 High-Level Digital Alert
const int LED_PIN    = 2;

bool pumping = true;

void setup() {
  Serial.begin(115200);
  pinMode(MOSFET_PIN, OUTPUT);
  pinMode(LEVEL_DO, INPUT);
  pinMode(LED_PIN, OUTPUT);
  Serial.println("MOSFET + Liquid Level Pump Controller Ready");
}

void loop() {
  int raw = analogRead(LEVEL_AO);
  int levelPct = map(raw, 0, 4095, 0, 100);
  int fullAlert = digitalRead(LEVEL_DO);

  // Hysteresis level control: stop at >= 85%, resume filling when <= 25%
  if (levelPct >= 85 || fullAlert == HIGH) {
    pumping = false;
  } else if (levelPct <= 25) {
    pumping = true;
  }

  if (pumping) {
    digitalWrite(MOSFET_PIN, HIGH);
    digitalWrite(LED_PIN, HIGH);
    Serial.println("MOSFET: ON -> PUMPING | Level=" + String(levelPct) + "%");
  } else {
    digitalWrite(MOSFET_PIN, LOW);
    digitalWrite(LED_PIN, LOW);
    Serial.println("TANK FULL (" + String(levelPct) + "%) | MOSFET: OFF");
  }
  delay(350);
}`,
    components: [
      {
        id: 'psu-12v',
        type: 'dc_power_12v',
        label: '12V 2A DC PSU',
        xMm: -74,
        zMm: -40,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { gnd: 'GND' },
      },
      {
        id: 'buck-1',
        type: 'buck_converter',
        label: 'LM2596 5V 3A',
        xMm: -24,
        zMm: -40,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { out_pos: 'VIN', gnd: 'GND' },
      },
      {
        id: 'cap-1',
        type: 'capacitor_module',
        label: '470µF + Flyback',
        xMm: -14,
        zMm: -8,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'mosfet-pump',
        type: 'mosfet_driver',
        label: 'IRLZ44N MOSFET',
        xMm: -18,
        zMm: 25,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D26', gnd: 'GND' },
      },
      {
        id: 'pump-1',
        type: 'water_pump',
        label: '5V Water Pump',
        xMm: 30,
        zMm: -34,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'tank-1',
        type: 'prop_water_tank',
        label: 'Water Tank',
        xMm: 30,
        zMm: 14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
      {
        id: 'level-1',
        type: 'water_level_sensor',
        label: 'Water Level Probe',
        xMm: 64,
        zMm: 14,
        yMm: 0,
        rotationDeg: 0,
        standVertical: true,
        pinMap: { vcc: '3V3', ao: 'D34', do: 'D35', gnd: 'GND' },
      },
    ],
    extraWires: [
      {
        id: 'ew-pump-12v-buck',
        from: { kind: 'comp', compId: 'psu-12v', pinKey: 'vcc' },
        to: { kind: 'comp', compId: 'buck-1', pinKey: 'in_pos' },
        color: '#DC2626',
      },
      {
        id: 'ew-pump-cap-mosfet',
        from: { kind: 'comp', compId: 'cap-1', pinKey: 'load_pos' },
        to: { kind: 'comp', compId: 'mosfet-pump', pinKey: 'vcc' },
        color: '#EF4444',
      },
      {
        id: 'ew-pump-mosfet-out',
        from: { kind: 'comp', compId: 'mosfet-pump', pinKey: 'out' },
        to: { kind: 'comp', compId: 'pump-1', pinKey: 'in' },
        color: '#F97316',
      },
    ],
    enclosureOverrides: {
      style: 'open_frame',
      innerWidthMm: 196,
      innerLengthMm: 120,
      innerHeightMm: 42,
      offsetXMm: -12,
      offsetZMm: -4,
    },
  },
  {
    id: 'robot-arm-radar',
    titleTh: 'แขนกลหยิบจับ + เรดาร์ 24GHz + แหล่งจ่าย 12V → Buck 5V',
    titleEn: 'Robotic Arm + 24GHz Radar + 12V PSU → LM2596 5V',
    descTh: 'แหล่งจ่าย 12V → LM2596 5V 3A + คาปาซิเตอร์ 470µF กันไฟตกขณะเซอร์โวดึงกระแส พร้อมเรดาร์ 24GHz และใช้ขา PWM ปลอดภัย D13/D14',
    descEn: '12V PSU -> LM2596 5V 3A Buck + 470uF decoupling buffer + 24GHz radar driving 2-DOF gripper arm on safe PWM pins D13/D14.',
    boardPose: { xMm: -44, zMm: 14, rotationDeg: 0 },
    code: `#include <ESP32Servo.h>

const int RADAR_PIN = 32;
const int LED_PIN = 2;
Servo armBase;
Servo armGrip;

void setup() {
  Serial.begin(115200);
  pinMode(RADAR_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
  armBase.attach(13);
  armGrip.attach(14); // Safe PWM GPIO14 (avoids boot-strapping GPIO12)
  armBase.write(90);
  armGrip.write(140);
  Serial.println("Radar + Robotic Arm (12V->5V Buck) Ready");
}

void loop() {
  int detected = digitalRead(RADAR_PIN);
  if (detected == HIGH) {
    digitalWrite(LED_PIN, HIGH);
    Serial.println("RADAR: TARGET LOCKED -> GRABBING!");
    armBase.write(125);
    armGrip.write(30);
    delay(650);
    armBase.write(60);
    armGrip.write(145);
    delay(650);
  } else {
    digitalWrite(LED_PIN, LOW);
    armBase.write(90);
    armGrip.write(140);
    Serial.println("RADAR: CLEAR -> STANDBY");
    delay(500);
  }
}`,
    components: [
      {
        id: 'psu-12v',
        type: 'dc_power_12v',
        label: '12V 2A Supply',
        xMm: -90,
        zMm: -38,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { gnd: 'GND' },
      },
      {
        id: 'buck-1',
        type: 'buck_converter',
        label: 'LM2596 5V 3A',
        xMm: -38,
        zMm: -38,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { out_pos: 'VIN', gnd: 'GND' },
      },
      {
        id: 'cap-1',
        type: 'capacitor_module',
        label: '470µF Servo Cap',
        xMm: -82,
        zMm: 6,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'radar-1',
        type: 'radar',
        label: '24GHz Radar',
        xMm: 6,
        zMm: -36,
        yMm: 0,
        rotationDeg: 0,
        standVertical: true,
        pinMap: { vcc: 'VIN', out: 'D32', gnd: 'GND' },
      },
      {
        id: 'car-1',
        type: 'prop_car',
        label: 'Test Rover',
        xMm: 6,
        zMm: 14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
      {
        id: 'arm-1',
        type: 'robot_arm',
        label: 'Robotic Arm',
        xMm: 52,
        zMm: -14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', base: 'D13', grip: 'D14', gnd: 'GND' },
      },
      {
        id: 'box-1',
        type: 'prop_box',
        label: 'Target Cube',
        xMm: 52,
        zMm: 26,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
    ],
    extraWires: [
      {
        id: 'ew-arm-12v-buck',
        from: { kind: 'comp', compId: 'psu-12v', pinKey: 'vcc' },
        to: { kind: 'comp', compId: 'buck-1', pinKey: 'in_pos' },
        color: '#DC2626',
      },
    ],
    enclosureOverrides: {
      style: 'open_frame',
      innerWidthMm: 196,
      innerLengthMm: 112,
      innerHeightMm: 54,
      offsetXMm: -16,
      offsetZMm: -4,
    },
  },
  {
    id: 'solar-servo-tracker',
    titleTh: 'ระบบติดตามแสงอาทิตย์ (Solar + TP4056 + MT3608 5V + INA219)',
    titleEn: 'Solar Tracker + TP4056 + MT3608 Boost + INA219',
    descTh: 'แผงโซลาร์เซลล์ 6V ชาร์จถ่าน 18650 ผ่าน TP4056 แล้วเพิ่มไฟ 3.7V→5V ด้วย MT3608 เลี้ยง Servo + วัดกำลังไฟจริงด้วยชิป INA219 บนจอ OLED',
    descEn: '6V Solar panel -> TP4056 -> 18650 -> MT3608 5V Boost -> INA219 I2C power monitor + LDR light tracker + SG90 servo & OLED.',
    boardPose: { xMm: -46, zMm: 12, rotationDeg: 0 },
    code: `#include <Servo.h>
#include <Adafruit_SSD1306.h>
#include <Adafruit_INA219.h>

const int LDR_PIN = 34;
const int PV_PIN  = 35;
Servo trackerServo;
Adafruit_SSD1306 display(128, 64);
Adafruit_INA219 ina219;

void setup() {
  Serial.begin(115200);
  trackerServo.attach(13);
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  ina219.begin();
  Serial.println("Solar Tracker + MT3608 5V + INA219 Ready");
}

void loop() {
  int luxAdc = analogRead(LDR_PIN);
  int pvAdc = analogRead(PV_PIN);
  int angle = map(luxAdc, 0, 4095, 15, 165);
  float pvVolts = (pvAdc / 4095.0) * 6.0;
  float powerMw = ina219.getPower_mW();

  trackerServo.write(angle);

  display.clearDisplay();
  display.drawRect(0, 0, 128, 64, WHITE);
  display.setTextSize(1);
  display.setCursor(8, 8);
  display.println("SOLAR BMS · INA219");
  display.setTextSize(2);
  display.setCursor(8, 22);
  display.println(String(pvVolts, 1) + " V");
  display.setTextSize(1);
  display.setCursor(8, 48);
  display.println("SRV:" + String(angle) + "d " + String(powerMw, 0) + "mW");
  display.display();

  Serial.println("PV=" + String(pvVolts, 2) + "V Angle=" + String(angle) + " P=" + String(powerMw, 0) + "mW");
  delay(350);
}`,
    components: [
      {
        id: 'solar-1',
        type: 'solar_panel',
        label: '6V Solar Panel',
        xMm: 28,
        zMm: -32,
        yMm: 0,
        rotationDeg: 0,
        rotXDeg: -16,
        pinMap: { sense: 'D35', gnd: 'GND' },
      },
      {
        id: 'servo-1',
        type: 'servo',
        label: 'Tracker Servo',
        xMm: -46,
        zMm: -34,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', sig: 'D13', gnd: 'GND' },
      },
      {
        id: 'ldr-1',
        type: 'ldr',
        label: 'LDR Sun Sensor',
        xMm: -18,
        zMm: -32,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', ao: 'D34', gnd: 'GND' },
      },
      {
        id: 'tp4056-1',
        type: 'tp4056_charger',
        label: 'TP4056 Charger',
        xMm: -14,
        zMm: 10,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { gnd: 'GND' },
      },
      {
        id: 'boost-1',
        type: 'boost_converter',
        label: 'MT3608 5V Boost',
        xMm: 26,
        zMm: 10,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { in_neg: 'GND' },
      },
      {
        id: 'ina-1',
        type: 'ina219',
        label: 'INA219 Power',
        xMm: 74,
        zMm: -22,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21', vin_m: 'VIN' },
      },
      {
        id: 'oled-1',
        type: 'oled',
        label: 'Status OLED',
        xMm: 72,
        zMm: 16,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21' },
      },
      {
        id: 'bat-1',
        type: 'battery18650',
        label: '18650 Cell',
        xMm: 12,
        zMm: 42,
        yMm: 0,
        rotationDeg: 90,
        pinMap: {},
      },
    ],
    extraWires: [
      {
        id: 'ew-solar-vin',
        from: { kind: 'comp', compId: 'solar-1', pinKey: 'vpos' },
        to: { kind: 'comp', compId: 'tp4056-1', pinKey: 'in_pos' },
        color: '#EF4444',
      },
      {
        id: 'ew-solar-tp-boost',
        from: { kind: 'comp', compId: 'tp4056-1', pinKey: 'out_pos' },
        to: { kind: 'comp', compId: 'boost-1', pinKey: 'in_pos' },
        color: '#DC2626',
      },
      {
        id: 'ew-solar-boost-ina',
        from: { kind: 'comp', compId: 'boost-1', pinKey: 'out_pos' },
        to: { kind: 'comp', compId: 'ina-1', pinKey: 'vin_p' },
        color: '#F59E0B',
      },
      {
        id: 'ew-solar-bat-pos',
        from: { kind: 'comp', compId: 'bat-1', pinKey: 'vcc' },
        to: { kind: 'comp', compId: 'tp4056-1', pinKey: 'bat_pos' },
        color: '#F97316',
      },
      {
        id: 'ew-solar-bat-gnd',
        from: { kind: 'comp', compId: 'bat-1', pinKey: 'gnd' },
        to: { kind: 'comp', compId: 'tp4056-1', pinKey: 'gnd' },
        color: '#334155',
      },
    ],
    enclosureOverrides: {
      style: 'open_frame',
      innerWidthMm: 170,
      innerLengthMm: 130,
      innerHeightMm: 36,
      offsetXMm: 12,
      offsetZMm: 0,
    },
  },
  {
    id: 'smart-greenhouse-irrigation',
    titleTh: 'โรงเรือนอัจฉริยะ (Solar + รดน้ำอัตโนมัติ + พัดลมระบายอากาศ)',
    titleEn: 'Solar Smart Greenhouse: Soil Irrigation & Fan',
    descTh: 'ระบบเกษตรอัตโนมัติครบวงจร: โซลาร์เซลล์ 6V → TP4056 + 18650 → MT3608 5V + เซนเซอร์ความชื้นดินขับปั๊มน้ำผ่าน MOSFET + DHT22 ขับพัดลมผ่าน 2N2222',
    descEn: 'Autonomous solar greenhouse: 6V PV -> TP4056 + 18650 -> MT3608 5V, Capacitive Soil Moisture -> IRLZ44N MOSFET -> Water Pump, DHT22 -> 2N2222 NPN -> Cooling Fan & OLED.',
    boardPose: { xMm: -48, zMm: 10, rotationDeg: 0 },
    code: `#include <DHT.h>
#include <Adafruit_SSD1306.h>

DHT dht(27, DHT22);
Adafruit_SSD1306 display(128, 64);
const int SOIL_AO   = 34; // Capacitive Soil Moisture Probe
const int PUMP_FET  = 25; // IRLZ44N Logic-Level MOSFET -> Water Pump
const int FAN_NPN   = 26; // 2N2222 NPN Transistor -> 40mm Cooling Fan

void setup() {
  Serial.begin(115200);
  pinMode(PUMP_FET, OUTPUT);
  pinMode(FAN_NPN, OUTPUT);
  dht.begin();
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  Serial.println("Solar Smart Greenhouse Booted");
}

void loop() {
  int soilRaw = analogRead(SOIL_AO);
  int soilPct = constrain(map(soilRaw, 3800, 1150, 0, 100), 0, 100);
  float tempC = dht.readTemperature();

  int pumpOn = (soilPct < 45);
  int fanOn  = (tempC > 27.5);

  digitalWrite(PUMP_FET, pumpOn ? HIGH : LOW);
  digitalWrite(FAN_NPN, fanOn ? HIGH : LOW);

  display.clearDisplay();
  display.drawRect(0, 0, 128, 64, WHITE);
  display.setTextSize(1);
  display.setCursor(8, 8);
  display.println("SOLAR GREENHOUSE");
  display.setCursor(8, 24);
  display.println("SOIL: " + String(soilPct) + "%  PUMP:" + (pumpOn ? "ON" : "OFF"));
  display.setCursor(8, 42);
  display.println("TEMP: " + String(tempC, 1) + "C FAN:" + (fanOn ? "ON" : "OFF"));
  display.display();

  Serial.println("SOIL=" + String(soilPct) + "% TEMP=" + String(tempC, 1) + "C PUMP=" + String(pumpOn) + " FAN=" + String(fanOn));
  delay(400);
}`,
    components: [
      {
        id: 'solar-gh',
        type: 'solar_panel',
        label: '6V Solar Panel',
        xMm: -50,
        zMm: -48,
        yMm: 0,
        rotationDeg: 0,
        rotXDeg: -14,
        pinMap: { sense: 'D35', gnd: 'GND' },
      },
      {
        id: 'tp-gh',
        type: 'tp4056_charger',
        label: 'TP4056 Charger',
        xMm: 2,
        zMm: -52,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { gnd: 'GND' },
      },
      {
        id: 'boost-gh',
        type: 'boost_converter',
        label: 'MT3608 5V Boost',
        xMm: 42,
        zMm: -52,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { out_pos: 'VIN', in_neg: 'GND' },
      },
      {
        id: 'bat-gh',
        type: 'battery18650',
        label: '18650 Pack',
        xMm: 24,
        zMm: -22,
        yMm: 0,
        rotationDeg: 90,
        pinMap: {},
      },
      {
        id: 'oled-gh',
        type: 'oled',
        label: 'Status OLED',
        xMm: -14,
        zMm: 12,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21' },
      },
      {
        id: 'dht-gh',
        type: 'dht22',
        label: 'DHT22 Temp/RH',
        xMm: -14,
        zMm: 46,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', data: 'D27', gnd: 'GND' },
      },
      {
        id: 'mosfet-gh',
        type: 'mosfet_driver',
        label: 'IRLZ44N Pump FET',
        xMm: 18,
        zMm: 8,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D25', vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'npn-gh',
        type: 'npn_transistor',
        label: '2N2222 Fan NPN',
        xMm: 18,
        zMm: 36,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { base: 'D26', vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'pump-gh',
        type: 'water_pump',
        label: '5V Water Pump',
        xMm: 54,
        zMm: 8,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'tank-gh',
        type: 'prop_water_tank',
        label: 'Irrigation Tank',
        xMm: 98,
        zMm: 8,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
      {
        id: 'fan-gh',
        type: 'dc_fan',
        label: '40mm Exhaust Fan',
        xMm: 54,
        zMm: 48,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'soil-gh',
        type: 'soil_moisture',
        label: 'Capacitive Soil',
        xMm: -32,
        zMm: 76,
        yMm: 0,
        rotationDeg: 90,
        pinMap: { vcc: '3V3', ao: 'D34', gnd: 'GND' },
      },
    ],
    extraWires: [
      {
        id: 'ew-gh-solar-tp',
        from: { kind: 'comp', compId: 'solar-gh', pinKey: 'vpos' },
        to: { kind: 'comp', compId: 'tp-gh', pinKey: 'in_pos' },
        color: '#EF4444',
      },
      {
        id: 'ew-gh-tp-boost',
        from: { kind: 'comp', compId: 'tp-gh', pinKey: 'out_pos' },
        to: { kind: 'comp', compId: 'boost-gh', pinKey: 'in_pos' },
        color: '#DC2626',
      },
      {
        id: 'ew-gh-bat-pos',
        from: { kind: 'comp', compId: 'bat-gh', pinKey: 'vcc' },
        to: { kind: 'comp', compId: 'tp-gh', pinKey: 'bat_pos' },
        color: '#F97316',
      },
      {
        id: 'ew-gh-bat-gnd',
        from: { kind: 'comp', compId: 'bat-gh', pinKey: 'gnd' },
        to: { kind: 'comp', compId: 'tp-gh', pinKey: 'gnd' },
        color: '#334155',
      },
      {
        id: 'ew-gh-fet-pump',
        from: { kind: 'comp', compId: 'mosfet-gh', pinKey: 'out' },
        to: { kind: 'comp', compId: 'pump-gh', pinKey: 'in' },
        color: '#F97316',
      },
      {
        id: 'ew-gh-npn-fan',
        from: { kind: 'comp', compId: 'npn-gh', pinKey: 'collector' },
        to: { kind: 'comp', compId: 'fan-gh', pinKey: 'in' },
        color: '#0EA5E9',
      },
    ],
    enclosureOverrides: {
      style: 'open_frame',
      innerWidthMm: 222,
      innerLengthMm: 184,
      innerHeightMm: 42,
      offsetXMm: 18,
      offsetZMm: 10,
    },
  },
  {
    id: 'mini-piano-touch',
    titleTh: 'มินิเปียโน ESP32 (ปุ่มโน้ต C–G + Passive Buzzer)',
    titleEn: 'ESP32 Mini Piano (5-Key Tactile + Passive Buzzer)',
    descTh: 'ESP32 ต่อกับปุ่มกดโน้ตดนตรี 5 คีย์ (C4–G4) และลำโพง Passive Buzzer ขา D25 กดเล่นเสียงโน้ตจริงพร้อมไฟ LED สถานะ',
    descEn: 'ESP32 wired to 5 tactile note keys (C4–G4) and a passive buzzer on GPIO 25 with live Web Audio tone synthesis.',
    boardPose: { xMm: -34, zMm: 0, rotationDeg: 0 },
    code: `// ESP32 Mini Piano — 5 Tactile Keys + Passive Buzzer
const int KEYS[5]  = {13, 12, 14, 27, 33};
const int NOTES[5] = {262, 294, 330, 349, 392}; // C4 D4 E4 F4 G4
const int BUZZER_PIN = 25;
const int LED_PIN = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  for (int i = 0; i < 5; i++) {
    pinMode(KEYS[i], INPUT_PULLUP);
  }
  Serial.println("ESP32 Mini Piano Ready (Press keys C4-G4)");
}

void loop() {
  bool played = false;
  for (int i = 0; i < 5; i++) {
    if (digitalRead(KEYS[i]) == LOW) {
      tone(BUZZER_PIN, NOTES[i]);
      digitalWrite(LED_PIN, HIGH);
      Serial.print("note_hz:");
      Serial.println(NOTES[i]);
      played = true;
      break;
    }
  }
  if (!played) {
    noTone(BUZZER_PIN);
    digitalWrite(LED_PIN, LOW);
  }
  delay(40);
}`,
    components: [
      {
        id: 'key-c4',
        type: 'button',
        label: 'Key C4 (262Hz)',
        xMm: 12,
        zMm: -28,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D13', gnd: 'GND' },
      },
      {
        id: 'key-d4',
        type: 'button',
        label: 'Key D4 (294Hz)',
        xMm: 12,
        zMm: -14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D12', gnd: 'GND' },
      },
      {
        id: 'key-e4',
        type: 'button',
        label: 'Key E4 (330Hz)',
        xMm: 12,
        zMm: 0,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D14', gnd: 'GND' },
      },
      {
        id: 'key-f4',
        type: 'button',
        label: 'Key F4 (349Hz)',
        xMm: 12,
        zMm: 14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D27', gnd: 'GND' },
      },
      {
        id: 'key-g4',
        type: 'button',
        label: 'Key G4 (392Hz)',
        xMm: 12,
        zMm: 28,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D33', gnd: 'GND' },
      },
      {
        id: 'piano-buz',
        type: 'buzzer',
        label: 'Passive Buzzer',
        xMm: 42,
        zMm: 0,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D25', gnd: 'GND' },
      },
    ],
    enclosureOverrides: {
      style: 'snap_fit',
      innerWidthMm: 118,
      innerLengthMm: 88,
      innerHeightMm: 26,
      offsetXMm: 4,
      offsetZMm: 0,
    },
  },
];

export interface MergeTemplateResult {
  components: PlacedComponent[];
  extraWires: WireConnection[];
  code: string;
  addedComponentIds: string[];
}

/**
 * Merges a starter template cleanly into an active simulator workspace without removing
 * existing boards/components, shifting cloned template hardware into free +X space,
 * remapping IDs + extraWires, and safely combining Arduino code without duplicate setup/loop.
 */
export function mergeTemplateIntoWorkspace(opts: {
  preset: StarterPreset;
  existingBoardPose: BoardPose;
  existingBoardPresent: boolean;
  existingComponents: PlacedComponent[];
  existingExtraWires: WireConnection[];
  existingCode: string;
  idSuffix?: string;
}): MergeTemplateResult {
  const {
    preset,
    existingBoardPose,
    existingBoardPresent,
    existingComponents,
    existingExtraWires,
    existingCode,
  } = opts;
  const suffix = opts.idSuffix ?? `${Date.now().toString(36)}`;

  const existingObstacles = existingComponents.map((c) => getComponentFootprint(c));
  if (existingBoardPresent) {
    existingObstacles.push(getEsp32Footprint(existingBoardPose));
  }

  let existingMaxX = 20;
  for (const ob of existingObstacles) {
    existingMaxX = Math.max(existingMaxX, ob.xMm + ob.halfW);
  }

  let templateMinX = Infinity;
  for (const c of preset.components) {
    const fp = getComponentFootprint(c);
    templateMinX = Math.min(templateMinX, c.xMm - fp.halfW);
  }
  if (!Number.isFinite(templateMinX)) templateMinX = 0;

  let clusterShiftX =
    existingObstacles.length > 0 ? Math.ceil(existingMaxX - templateMinX + 18) : 0;

  // Verify entire template cluster doesn't collide with any existing footprint
  for (let attempt = 0; attempt < 16; attempt++) {
    const hasCollision = preset.components.some((tc) => {
      const shiftedFp = getComponentFootprint({ ...tc, xMm: tc.xMm + clusterShiftX });
      return existingObstacles.some((ob) => footprintsOverlap(shiftedFp, ob, 4));
    });
    if (!hasCollision) break;
    clusterShiftX += 18;
  }

  const idMap = new Map<string, string>();
  const addedComponents: PlacedComponent[] = [];
  const existingIds = new Set(existingComponents.map((c) => c.id));

  for (let i = 0; i < preset.components.length; i++) {
    const src = preset.components[i];
    let nextId = `${src.type}-${suffix}-${i + 1}`;
    while (existingIds.has(nextId)) {
      nextId = `${nextId}x`;
    }
    existingIds.add(nextId);
    idMap.set(src.id, nextId);

    // Fine-nudge only if cluster shift was 0 and single part happened to collide
    let placedX = src.xMm + clusterShiftX;
    let placedZ = src.zMm;
    const allCurrentObs = [
      ...existingObstacles,
      ...addedComponents.map((ac) => getComponentFootprint(ac)),
    ];
    for (let guard = 0; guard < 12; guard++) {
      const fp = getComponentFootprint({ ...src, xMm: placedX, zMm: placedZ });
      if (!allCurrentObs.some((ob) => footprintsOverlap(fp, ob, 2.5))) break;
      placedZ += 14;
    }

    addedComponents.push({
      ...src,
      id: nextId,
      xMm: Math.round(placedX),
      zMm: Math.round(placedZ),
      pinMap: { ...src.pinMap },
    });
  }

  const addedExtraWires: WireConnection[] = [];
  for (let i = 0; i < (preset.extraWires ?? []).length; i++) {
    const ew = preset.extraWires![i];
    const remapEp = (ep: WireConnection['from']): WireConnection['from'] => {
      if (ep.kind === 'comp') {
        return { kind: 'comp', compId: idMap.get(ep.compId) ?? ep.compId, pinKey: ep.pinKey };
      }
      return { ...ep };
    };
    addedExtraWires.push({
      ...ew,
      id: `${ew.id}-${suffix}-${i + 1}`,
      from: remapEp(ew.from),
      to: remapEp(ew.to),
    });
  }

  const isBlankCode =
    !existingCode.trim() || existingCode.trim() === DEFAULT_FREEFORM_CODE.trim();
  let mergedCode = existingCode;
  if (isBlankCode) {
    mergedCode = preset.code;
  } else if (preset.code.trim() && preset.code.trim() !== DEFAULT_FREEFORM_CODE.trim()) {
    const pinHints = addedComponents
      .flatMap((c) =>
        Object.entries(c.pinMap).map(([k, v]) => `//   ${c.label}.${k} -> ${v}`),
      )
      .slice(0, 12);
    const noteBlock = [
      '',
      `// --- Added Template Hardware: ${preset.titleEn} ---`,
      ...(pinHints.length > 0 ? pinHints : ['//   Connected components merged onto workbench.']),
    ].join('\n');
    mergedCode = `${existingCode.trimEnd()}\n${noteBlock}\n`;
  }

  return {
    components: [...existingComponents, ...addedComponents],
    extraWires: [...existingExtraWires, ...addedExtraWires],
    code: mergedCode,
    addedComponentIds: addedComponents.map((c) => c.id),
  };
}

