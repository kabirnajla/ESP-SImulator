import { StarterPreset } from './types';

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
    titleTh: 'สถานีวัดอากาศ OLED + DHT22',
    titleEn: 'OLED Weather & Climate Node',
    descTh: 'ESP32 + จอ OLED 0.96" + DHT22 + ปุ่มกด พร้อมกล่องขอบโค้งมน',
    descEn: 'ESP32 DevKit + 128x64 OLED + DHT22 sensor + tactile switch.',
    boardPose: { xMm: 0, zMm: 10, rotationDeg: 0 },
    code: `#include <DHT.h>
#include <Adafruit_SSD1306.h>

DHT dht(27, DHT22);
Adafruit_SSD1306 display(128, 64);
const int LED = 2;

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
  dht.begin();
  display.begin(SSD1306_SWITCHCAPVCC, 0x3C);
  Serial.println("Climate Node Booted");
}

void loop() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  digitalWrite(LED, HIGH);

  display.clearDisplay();
  display.drawRect(0, 0, 128, 64, WHITE);
  display.setTextSize(1);
  display.setCursor(8, 8);
  display.println("CLIMATE MONITOR");
  display.setTextSize(2);
  display.setCursor(8, 24);
  display.println(String(t) + " C");
  display.setTextSize(1);
  display.setCursor(8, 48);
  display.println("RH: " + String(h) + "%");
  display.display();

  Serial.println("Temp=" + String(t) + "C  Hum=" + String(h) + "%");
  delay(450);
  digitalWrite(LED, LOW);
  delay(350);
}`,
    components: [
      {
        id: 'oled-1',
        type: 'oled',
        label: '0.96" OLED',
        xMm: 0,
        zMm: -34,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21' },
      },
      {
        id: 'dht-1',
        type: 'dht22',
        label: 'DHT22',
        xMm: 28,
        zMm: 4,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', data: 'D27', gnd: 'GND' },
      },
    ],
    enclosureOverrides: {
      style: 'snap_fit',
      innerWidthMm: 78,
      innerLengthMm: 98,
      innerHeightMm: 28,
      offsetXMm: 6,
      offsetZMm: -6,
    },
  },
  {
    id: 'automation-console',
    titleTh: 'คอนโซลควบคุมรีเลย์ + LCD 16×2',
    titleEn: 'Relay & 16×2 LCD Control Console',
    descTh: 'LCD 16×2 I2C + รีเลย์ 5V + ปุ่มกด + วอลุ่ม ในกล่องคอนโซลหน้าเอียง',
    descEn: '16x2 I2C LCD + 5V Relay + Rotary Knob + Button inside a sloped console.',
    boardPose: { xMm: -24, zMm: 10, rotationDeg: 0 },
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
  lcd.print(relayOn ? "RELAY: ACTIVE" : "RELAY: STANDBY");

  Serial.println("POT=" + String(pct) + "% RELAY=" + String(relayOn));
  delay(350);
}`,
    components: [
      {
        id: 'lcd-1',
        type: 'lcd1602',
        label: 'LCD 16x2',
        xMm: 0,
        zMm: -28,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
      },
      {
        id: 'relay-1',
        type: 'relay',
        label: '5V Relay',
        xMm: 22,
        zMm: 10,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', in: 'D25', gnd: 'GND' },
      },
      {
        id: 'pot-1',
        type: 'potentiometer',
        label: 'Control Knob',
        xMm: 10,
        zMm: 36,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: '3V3', sig: 'D34', gnd: 'GND' },
      },
      {
        id: 'btn-1',
        type: 'button',
        label: 'Override Btn',
        xMm: 34,
        zMm: 36,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D15', gnd: 'GND' },
      },
    ],
    enclosureOverrides: {
      style: 'sloped_console',
      innerWidthMm: 98,
      innerLengthMm: 108,
      innerHeightMm: 32,
      slopeDropMm: 10,
      offsetXMm: 0,
      offsetZMm: 0,
    },
  },
  {
    id: 'radar-servo-pack',
    titleTh: 'ชุดเรดาร์อัลตราโซนิก + Servo + 18650',
    titleEn: 'Portable Ultrasonic Gate + 18650 Pack',
    descTh: 'HC-SR04 + SG90 Servo + Buzzer + รางถ่าน 18650',
    descEn: 'Battery-powered ultrasonic detector driving a micro servo and piezo alarm.',
    boardPose: { xMm: 0, zMm: 14, rotationDeg: 0 },
    code: `#include <Servo.h>

const int TRIG = 5;
const int ECHO = 18;
const int BUZ = 14;
Servo gateServo;

void setup() {
  Serial.begin(115200);
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
  gateServo.attach(13);
  Serial.println("Portable Gate Ready");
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
        label: 'HC-SR04',
        xMm: 0,
        zMm: -32,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', trig: 'D5', echo: 'D18', gnd: 'GND' },
      },
      {
        id: 'servo-1',
        type: 'servo',
        label: 'SG90 Servo',
        xMm: -32,
        zMm: 6,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', sig: 'D13', gnd: 'GND' },
      },
      {
        id: 'bat-1',
        type: 'battery18650',
        label: '18650 Cell',
        xMm: 34,
        zMm: 8,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', gnd: 'GND' },
      },
      {
        id: 'buz-1',
        type: 'buzzer',
        label: 'Piezo',
        xMm: -30,
        zMm: 30,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { sig: 'D14', gnd: 'GND' },
      },
    ],
    enclosureOverrides: {
      style: 'screw_lid',
      innerWidthMm: 96,
      innerLengthMm: 102,
      innerHeightMm: 30,
      offsetXMm: 0,
      offsetZMm: 4,
    },
  },
];
