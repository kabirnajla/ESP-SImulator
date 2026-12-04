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
  {
    id: 'smart-water-pump',
    titleTh: 'ระบบปั๊มน้ำอัตโนมัติ + ถังน้ำใส',
    titleEn: 'Smart 5V Water Pump & Acrylic Tank',
    descTh: 'ปั๊มน้ำ 5V สูบน้ำเข้าถังจำลอง 3D จริง พร้อมเซนเซอร์ Ultrasonic แนวตั้ง',
    descEn: '5V DC water pump filling a live 3D transparent tank paired with an upright ultrasonic sensor.',
    boardPose: { xMm: -38, zMm: 10, rotationDeg: 0 },
    code: `// Smart Water Pump + Tank Simulation
const int PUMP_PIN = 26;
const int TRIG_PIN = 5;
const int ECHO_PIN = 18;
const int LED_PIN = 2;

void setup() {
  Serial.begin(115200);
  pinMode(PUMP_PIN, OUTPUT);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
  Serial.println("Smart Water Pump System Ready");
}

void loop() {
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  int dist = pulseIn(ECHO_PIN, HIGH) / 58;

  // Pump active cycle fills the 3D transparent tank live
  digitalWrite(PUMP_PIN, HIGH);
  digitalWrite(LED_PIN, HIGH);
  Serial.println("PUMP: ON  | Sensor Dist=" + String(dist) + " cm");
  delay(1400);

  digitalWrite(PUMP_PIN, LOW);
  digitalWrite(LED_PIN, LOW);
  Serial.println("PUMP: PAUSE | Monitoring level...");
  delay(500);
}`,
    components: [
      {
        id: 'pump-1',
        type: 'water_pump',
        label: '5V Water Pump',
        xMm: 18,
        zMm: -27,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', in: 'D26', gnd: 'GND' },
      },
      {
        id: 'tank-1',
        type: 'prop_water_tank',
        label: 'Water Tank',
        xMm: 18,
        zMm: 12,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
      {
        id: 'ultra-pump',
        type: 'hcsr04',
        label: 'HC-SR04 (Upright)',
        xMm: 18,
        zMm: 42,
        yMm: 0,
        rotationDeg: 180,
        rotXDeg: 90,
        standVertical: true,
        pinMap: { vcc: 'VIN', trig: 'D5', echo: 'D18', gnd: 'GND' },
      },
    ],
    enclosureOverrides: {
      style: 'open_frame',
      innerWidthMm: 112,
      innerLengthMm: 106,
      innerHeightMm: 36,
      offsetXMm: -10,
      offsetZMm: 4,
    },
  },
  {
    id: 'robot-arm-radar',
    titleTh: 'แขนกลหยิบจับ + เรดาร์ 24GHz + รถจำลอง',
    titleEn: 'Robotic Gripper Arm + 24GHz Radar + Rover',
    descTh: 'เรดาร์แนวตั้งตรวจจับรถจำลอง 3D สั่งแขนกลหมุนฐานและคีบวัตถุอัตโนมัติ',
    descEn: 'Upright 24GHz radar detecting a draggable 3D rover to actuate a 2-DOF robotic gripper arm.',
    boardPose: { xMm: -46, zMm: 8, rotationDeg: 0 },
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
  armGrip.attach(12);
  armBase.write(90);
  armGrip.write(140);
  Serial.println("Radar + Robotic Arm Ready");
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
        id: 'radar-1',
        type: 'radar',
        label: '24GHz Radar',
        xMm: 0,
        zMm: -34,
        yMm: 0,
        rotationDeg: 0,
        standVertical: true,
        pinMap: { vcc: 'VIN', out: 'D32', gnd: 'GND' },
      },
      {
        id: 'car-1',
        type: 'prop_car',
        label: 'Test Rover',
        xMm: 0,
        zMm: 14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
      {
        id: 'arm-1',
        type: 'robot_arm',
        label: 'Robotic Arm',
        xMm: 48,
        zMm: -14,
        yMm: 0,
        rotationDeg: 0,
        pinMap: { vcc: 'VIN', base: 'D13', grip: 'D12', gnd: 'GND' },
      },
      {
        id: 'box-1',
        type: 'prop_box',
        label: 'Target Cube',
        xMm: 48,
        zMm: 24,
        yMm: 0,
        rotationDeg: 0,
        pinMap: {},
      },
    ],
    enclosureOverrides: {
      style: 'open_frame',
      innerWidthMm: 130,
      innerLengthMm: 100,
      innerHeightMm: 48,
      offsetXMm: 0,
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

