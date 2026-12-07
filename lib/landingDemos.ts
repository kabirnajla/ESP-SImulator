export type LandingSceneId = 'mini-piano-touch' | 'smart-climate-node' | 'radar-servo-pack';

export type CameraFocusId = 'overview' | 'board' | 'top';

export interface PianoKeySpec {
  index: number;
  note: string;
  labelTh: string;
  freqHz: number;
  gpio: string;
  touchChannel: string;
  keyboardKey: string;
  wireColor: string;
}

export interface BoardHotspotSpec {
  id: string;
  labelTh: string;
  labelEn: string;
  summaryTh: string;
  summaryEn: string;
  pinHint: string;
  focus: CameraFocusId;
}

export interface LandingSceneSpec {
  id: LandingSceneId;
  presetId: string;
  orderLabel: string;
  titleTh: string;
  titleEn: string;
  subtitleTh: string;
  subtitleEn: string;
  hardwareList: string[];
  codeLines: string[];
  pinConnections: Array<{
    from: string;
    to: string;
    signal: string;
    color: string;
  }>;
}

export const PIANO_KEYS: PianoKeySpec[] = [
  { index: 0, note: 'C4', labelTh: 'โด', freqHz: 262, gpio: 'D13', touchChannel: 'T4', keyboardKey: 'A', wireColor: '#EA580C' },
  { index: 1, note: 'D4', labelTh: 'เร', freqHz: 294, gpio: 'D12', touchChannel: 'T5', keyboardKey: 'S', wireColor: '#D97706' },
  { index: 2, note: 'E4', labelTh: 'มี', freqHz: 330, gpio: 'D14', touchChannel: 'T6', keyboardKey: 'D', wireColor: '#16A34A' },
  { index: 3, note: 'F4', labelTh: 'ฟา', freqHz: 349, gpio: 'D27', touchChannel: 'T7', keyboardKey: 'F', wireColor: '#0284C7' },
  { index: 4, note: 'G4', labelTh: 'ซอล', freqHz: 392, gpio: 'D33', touchChannel: 'T8', keyboardKey: 'G', wireColor: '#2563EB' },
  { index: 5, note: 'A4', labelTh: 'ลา', freqHz: 440, gpio: 'D32', touchChannel: 'T9', keyboardKey: 'H', wireColor: '#7C3AED' },
  { index: 6, note: 'B4', labelTh: 'ที', freqHz: 494, gpio: 'D15', touchChannel: 'T3', keyboardKey: 'J', wireColor: '#DB2777' },
];

export const PIANO_DEMO_MELODY: number[] = [0, 0, 4, 4, 5, 5, 4, 3, 3, 2, 2, 1, 1, 0];

export const BOARD_HOTSPOTS: BoardHotspotSpec[] = [
  {
    id: 'wroom',
    labelTh: 'ชิป ESP-WROOM-32',
    labelEn: 'ESP-WROOM-32 Module',
    summaryTh: 'ซีพียู Dual-Core Xtensa 240 MHz พร้อม Wi-Fi 2.4GHz และ Bluetooth BLE ในตัว',
    summaryEn: 'Dual-Core 240 MHz Xtensa MCU with integrated 2.4 GHz Wi-Fi and Bluetooth BLE.',
    pinHint: '240 MHz · 4 MB Flash',
    focus: 'board',
  },
  {
    id: 'touch',
    labelTh: 'ขา Capacitive Touch',
    labelEn: 'Capacitive Touch Pins',
    summaryTh: 'อ่านค่าการสัมผัสผ่านขา T3–T9 (GPIO 12, 13, 14, 15, 27, 32, 33) โดยไม่ต้องใช้ชิปเสริม',
    summaryEn: 'Hardware capacitive sensing on T3–T9 (GPIO 12–15, 27, 32, 33) with no extra IC.',
    pinHint: 'T3–T9 · touchRead()',
    focus: 'top',
  },
  {
    id: 'pwm',
    labelTh: 'ขา PWM / Buzzer / Servo',
    labelEn: 'PWM / Buzzer / Servo Bus',
    summaryTh: 'ขับลำโพง Passive Buzzer (GPIO 25), พัดลม PWM (GPIO 26) หรือเซอร์โว SG90 (GPIO 18) ด้วยความถี่แม่นยำ',
    summaryEn: 'Hardware LEDC PWM outputs drive passive buzzers, cooling fans, and 50Hz servos.',
    pinHint: 'GPIO 18 / 25 / 26 · LEDC',
    focus: 'overview',
  },
  {
    id: 'power',
    labelTh: 'พอร์ต USB-C & 3.3V',
    labelEn: 'USB-C & 3.3V Regulator',
    summaryTh: 'แปลงไฟ 5V จาก USB ผ่าน AMS1117-3.3V พร้อมชิป CP2102 ส่งข้อมูล Serial Monitor สองทาง',
    summaryEn: 'AMS1117 3.3V LDO regulator plus CP2102 USB-UART bridge for two-way Serial telemetry.',
    pinHint: '5V VIN -> 3.3V · 115200 baud',
    focus: 'board',
  },
];

export const LANDING_SCENES: LandingSceneSpec[] = [
  {
    id: 'mini-piano-touch',
    presetId: 'mini-piano-touch',
    orderLabel: '01',
    titleTh: 'มินิเปียโน ESP32 (7 ปุ่มสัมผัส + Buzzer)',
    titleEn: 'ESP32 Mini Piano (7 Touch Keys + Buzzer)',
    subtitleTh: 'วงจรอ่านสัญญาณ Capacitive Touch 7 ช่อง (T3–T9) ของ ESP32 เพื่อขับเสียงโน้ตบน Passive Buzzer และไฟสถานะ GPIO 2 แบบเรียลไทม์',
    subtitleEn: 'Seven ESP32 capacitive touch channels (T3–T9) driving real-time Passive Buzzer melodies and onboard GPIO 2 LED feedback.',
    hardwareList: ['ESP32 DevKit V1', '7x Capacitive Touch Keys', 'Passive Buzzer (GPIO 25)', 'LED (GPIO 2)'],
    codeLines: [
      'const int KEYS[7] = {13, 12, 14, 27, 33, 32, 15};',
      'const int NOTES[7] = {262, 294, 330, 349, 392, 440, 494};',
      'const int BUZZER_PIN = 25;',
      '',
      'void loop() {',
      '  for (int i = 0; i < 7; i++) {',
      '    if (touchRead(KEYS[i]) < 35) {',
      '      tone(BUZZER_PIN, NOTES[i]);',
      '      digitalWrite(2, HIGH);',
      '      return;',
      '    }',
      '  }',
      '  noTone(BUZZER_PIN);',
      '  digitalWrite(2, LOW);',
      '}',
    ],
    pinConnections: [
      { from: 'ESP32 D13–D15', to: 'Touch Keys C4–B4', signal: 'Capacitive T3–T9', color: '#EA580C' },
      { from: 'ESP32 D25', to: 'Buzzer SIG (+)', signal: 'PWM Tone 262–494 Hz', color: '#2563EB' },
      { from: 'ESP32 GND', to: 'Buzzer GND & Strip', signal: 'Common Ground (0V)', color: '#334155' },
      { from: 'ESP32 D2', to: 'Onboard Blue LED', signal: 'Active Note Indicator', color: '#0284C7' },
    ],
  },
  {
    id: 'smart-climate-node',
    presetId: 'smart-climate-node',
    orderLabel: '02',
    titleTh: 'สถานีวัดอากาศ 3D (OLED + DHT22 + พัดลม)',
    titleEn: '3D Smart Climate (OLED + DHT22 + Fan)',
    subtitleTh: 'อ่านค่าอุณหภูมิและความชื้นจากเซ็นเซอร์ DHT22 แสดงผลสดบนหน้าจอ SSD1306 OLED และเร่งรอบพัดลม PWM อัตโนมัติเมื่อเกิน 30°C',
    subtitleEn: 'Reads live DHT22 temperature and humidity onto a 3D SSD1306 OLED display while ramping the PWM cooling fan above 30°C.',
    hardwareList: ['ESP32 DevKit V1', 'SSD1306 OLED (I2C)', 'DHT22 Sensor (D27)', '5V Cooling Fan (D26)'],
    codeLines: [
      '#include <DHT.h>',
      '#include <Adafruit_SSD1306.h>',
      'DHT dht(27, DHT22);',
      'const int FAN_PIN = 26;',
      '',
      'void loop() {',
      '  float t = dht.readTemperature();',
      '  display.printf("TEMP: %.1f C", t);',
      '  if (t >= 30.0) {',
      '    analogWrite(FAN_PIN, map(t, 30, 45, 130, 255));',
      '    digitalWrite(2, HIGH);',
      '  } else {',
      '    analogWrite(FAN_PIN, 0);',
      '    digitalWrite(2, LOW);',
      '  }',
      '}',
    ],
    pinConnections: [
      { from: 'ESP32 D21 / D22', to: 'OLED SDA / SCL', signal: 'I2C Bus (0x3C)', color: '#0284C7' },
      { from: 'ESP32 D27', to: 'DHT22 DATA', signal: '1-Wire Temp/Hum', color: '#16A34A' },
      { from: 'ESP32 D26', to: 'Fan Driver PWM', signal: '0–100% Speed Control', color: '#EA580C' },
      { from: 'ESP32 3V3 / GND', to: 'Sensor & Display Rail', signal: '3.3V Regulated Bus', color: '#DC2626' },
    ],
  },
  {
    id: 'radar-servo-pack',
    presetId: 'radar-servo-pack',
    orderLabel: '03',
    titleTh: 'เรดาร์อัลตราโซนิก & แขนเซอร์โว 3D',
    titleEn: '3D Ultrasonic Radar & SG90 Servo',
    subtitleTh: 'ทดสอบระยะวัตถุหน้าเซ็นเซอร์ HC-SR04 ดูแขนเซอร์โว SG90 หมุนตามองศาจริง พร้อมส่งเสียงเตือน Buzzer เมื่อวัตถุเข้าใกล้กว่า 40 ซม.',
    subtitleEn: 'Sweep target distance in front of the 3D HC-SR04 sensor to rotate the 3D SG90 servo horn and trigger the proximity buzzer under 40 cm.',
    hardwareList: ['ESP32 DevKit V1', 'HC-SR04 (D14/D12)', 'SG90 Servo (D18)', 'Piezo Buzzer (D25)'],
    codeLines: [
      '#include <ESP32Servo.h>',
      'Servo radarServo;',
      'const int TRIG = 14, ECHO = 12, BUZ = 25;',
      '',
      'void loop() {',
      '  float dist = readDistanceCm(TRIG, ECHO);',
      '  int deg = map(dist, 5, 160, 15, 165);',
      '  radarServo.write(deg);',
      '  if (dist < 40.0) {',
      '    tone(BUZ, 2400);',
      '    digitalWrite(2, HIGH);',
      '  } else {',
      '    noTone(BUZ);',
      '    digitalWrite(2, LOW);',
      '  }',
      '}',
    ],
    pinConnections: [
      { from: 'ESP32 D14 / D12', to: 'HC-SR04 TRIG / ECHO', signal: '40 kHz Ultrasonic Pulse', color: '#0284C7' },
      { from: 'ESP32 D18', to: 'SG90 Servo SIG', signal: '50 Hz PWM (15°–165°)', color: '#EA580C' },
      { from: 'ESP32 D25', to: 'Buzzer SIG (+)', signal: '2.4 kHz Proximity Alert', color: '#7C3AED' },
      { from: 'ESP32 VIN / GND', to: 'Servo & Sensor Power', signal: '5.0V Rail + GND', color: '#DC2626' },
    ],
  },
];

export interface PianoTelemetryState {
  activeKey: PianoKeySpec | null;
  freqHz: number;
  gpio2High: boolean;
  busCurrentMa: number;
  activeCodeLine: number;
  serialLine: string;
}

export function computePianoTelemetry(activeKeyIndex: number | null): PianoTelemetryState {
  const key =
    activeKeyIndex !== null && activeKeyIndex >= 0 && activeKeyIndex < PIANO_KEYS.length
      ? PIANO_KEYS[activeKeyIndex]
      : null;

  if (!key) {
    return {
      activeKey: null,
      freqHz: 0,
      gpio2High: false,
      busCurrentMa: 44.2,
      activeCodeLine: 12, // noTone(BUZZER_PIN)
      serialLine: 'touch:IDLE, tone_hz:0, gpio2:LOW',
    };
  }

  return {
    activeKey: key,
    freqHz: key.freqHz,
    gpio2High: true,
    busCurrentMa: 68.5,
    activeCodeLine: 7, // tone(BUZZER_PIN, NOTES[i])
    serialLine: `touch:${key.touchChannel}(${key.gpio}) -> note:${key.note}, tone_hz:${key.freqHz}, gpio2:HIGH`,
  };
}

export interface ClimateTelemetryState {
  tempC: number;
  humidityPct: number;
  fanActive: boolean;
  fanPwmPct: number;
  gpio2High: boolean;
  busCurrentMa: number;
  activeCodeLine: number;
  oledLines: [string, string, string];
  serialLine: string;
}

export function computeClimateTelemetry(
  tempC: number,
  humidityBasePct = 58.4,
): ClimateTelemetryState {
  const clampedTemp = Math.min(45, Math.max(18, Number(tempC.toFixed(1))));
  const fanActive = clampedTemp >= 30;
  const fanPwmPct = fanActive
    ? Math.min(100, Math.max(45, Math.round(45 + ((clampedTemp - 30) / 15) * 55)))
    : 0;
  const busCurrentMa = Number((46 + fanPwmPct * 1.45).toFixed(1));

  return {
    tempC: clampedTemp,
    humidityPct: Number(humidityBasePct.toFixed(1)),
    fanActive,
    fanPwmPct,
    gpio2High: fanActive,
    busCurrentMa,
    activeCodeLine: fanActive ? 9 : 12,
    oledLines: [
      `TEMP: ${clampedTemp.toFixed(1)} C`,
      `HUM : ${humidityBasePct.toFixed(1)} %`,
      fanActive ? `FAN : ON ${fanPwmPct}%` : 'FAN : STANDBY',
    ],
    serialLine: `temp:${clampedTemp.toFixed(1)}, fan_pwm:${Math.round((fanPwmPct / 100) * 255)}, bus_mA:${busCurrentMa}`,
  };
}

export interface RadarTelemetryState {
  distanceCm: number;
  servoAngleDeg: number;
  alertActive: boolean;
  buzzerFreqHz: number;
  gpio2High: boolean;
  busCurrentMa: number;
  activeCodeLine: number;
  serialLine: string;
}

export function computeRadarTelemetry(distanceCm: number): RadarTelemetryState {
  const clampedDist = Math.min(160, Math.max(5, Number(distanceCm.toFixed(1))));
  const servoAngleDeg = Math.round(15 + ((clampedDist - 5) / (160 - 5)) * 150);
  const alertActive = clampedDist < 40;
  const buzzerFreqHz = alertActive ? 2400 : 0;
  const busCurrentMa = Number((52 + (alertActive ? 88 : 34)).toFixed(1));

  return {
    distanceCm: clampedDist,
    servoAngleDeg,
    alertActive,
    buzzerFreqHz,
    gpio2High: alertActive,
    busCurrentMa,
    activeCodeLine: alertActive ? 9 : 12,
    serialLine: `dist_cm:${clampedDist.toFixed(1)}, servo_deg:${servoAngleDeg}, alarm:${alertActive ? 1 : 0}`,
  };
}

export function findPianoKeyByKeyboardKey(rawKey: string): PianoKeySpec | null {
  const upper = rawKey.trim().toUpperCase();
  return PIANO_KEYS.find((k) => k.keyboardKey === upper) ?? null;
}

export const SHOWCASE_SCENE_DURATION_SEC = 7.0;

export interface AutonomousShowcaseFrame {
  sceneIndex: number;
  sceneId: LandingSceneId;
  sceneProgress: number; // 0..1 within current scene
  activePianoKey: number | null;
  tempC: number;
  distanceCm: number;
  piano: PianoTelemetryState;
  climate: ClimateTelemetryState;
  radar: RadarTelemetryState;
  liveCodeLine: string;
  busCurrentMa: number;
  gpio2High: boolean;
  buzzerFreqHz: number;
  statusReadout: string;
}

/**
 * Pure deterministic choreographer for the locked, auto-running 3D landing showcase.
 * Cycles seamlessly across Mini Piano -> Smart Climate OLED -> Ultrasonic Radar Servo.
 */
export function evaluateShowcaseTimeline(elapsedSec: number): AutonomousShowcaseFrame {
  const safeT = Math.max(0, Number.isFinite(elapsedSec) ? elapsedSec : 0);
  const totalCycle = SHOWCASE_SCENE_DURATION_SEC * LANDING_SCENES.length;
  const wrapped = safeT % totalCycle;
  const sceneIndex = Math.min(
    LANDING_SCENES.length - 1,
    Math.floor(wrapped / SHOWCASE_SCENE_DURATION_SEC),
  );
  const localSec = wrapped - sceneIndex * SHOWCASE_SCENE_DURATION_SEC;
  const sceneProgress = Math.min(1, Math.max(0, localSec / SHOWCASE_SCENE_DURATION_SEC));
  const sceneSpec = LANDING_SCENES[sceneIndex];
  const sceneId = sceneSpec.id;

  // 1. Piano melody cadence (~2.1 notes/sec with brief crisp release gaps)
  const noteStepFloat = localSec * 2.15;
  const noteStepIdx = Math.floor(noteStepFloat);
  const notePhase = noteStepFloat - noteStepIdx;
  const activePianoKey =
    sceneId === 'mini-piano-touch' && notePhase < 0.72
      ? PIANO_DEMO_MELODY[noteStepIdx % PIANO_DEMO_MELODY.length]
      : null;

  // 2. Climate temperature sweep (25.5 C -> 39.5 C -> 25.5 C) crossing 30 C fan trigger
  const tempWave = 0.5 - 0.5 * Math.cos(sceneProgress * Math.PI * 2);
  const tempC = Number((25.5 + tempWave * 14.0).toFixed(1));

  // 3. Ultrasonic radar distance sweep (145 cm -> 14 cm -> 145 cm) crossing 40 cm alert trigger
  const distWave = 0.5 + 0.5 * Math.cos(sceneProgress * Math.PI * 2);
  const distanceCm = Number((14 + distWave * 131).toFixed(1));

  const piano = computePianoTelemetry(activePianoKey);
  const climate = computeClimateTelemetry(tempC, 58.2 + Math.sin(localSec * 0.9) * 1.4);
  const radar = computeRadarTelemetry(distanceCm);

  if (sceneId === 'mini-piano-touch') {
    return {
      sceneIndex,
      sceneId,
      sceneProgress,
      activePianoKey,
      tempC,
      distanceCm,
      piano,
      climate,
      radar,
      liveCodeLine: piano.activeKey
        ? `tone(BUZZER_PIN, ${piano.freqHz}); // ${piano.activeKey.note} · ${piano.activeKey.gpio}`
        : 'noTone(BUZZER_PIN); // Waiting next touch note',
      busCurrentMa: piano.busCurrentMa,
      gpio2High: piano.gpio2High,
      buzzerFreqHz: piano.freqHz,
      statusReadout: piano.activeKey
        ? `${piano.activeKey.note} · ${piano.freqHz} Hz · ${piano.activeKey.touchChannel}(${piano.activeKey.gpio})`
        : 'Capacitive Touch Ready · T3–T9',
    };
  }

  if (sceneId === 'smart-climate-node') {
    return {
      sceneIndex,
      sceneId,
      sceneProgress,
      activePianoKey: null,
      tempC,
      distanceCm,
      piano,
      climate,
      radar,
      liveCodeLine: climate.fanActive
        ? `analogWrite(FAN_PIN, ${Math.round((climate.fanPwmPct / 100) * 255)}); // ${climate.tempC.toFixed(1)}°C -> Fan ${climate.fanPwmPct}%`
        : `display.printf("TEMP: %.1f C", ${climate.tempC.toFixed(1)}); // Fan Standby`,
      busCurrentMa: climate.busCurrentMa,
      gpio2High: climate.gpio2High,
      buzzerFreqHz: 0,
      statusReadout: `${climate.oledLines[0]} · ${climate.oledLines[2]}`,
    };
  }

  return {
    sceneIndex,
    sceneId,
    sceneProgress,
    activePianoKey: null,
    tempC,
    distanceCm,
    piano,
    climate,
    radar,
    liveCodeLine: radar.alertActive
      ? `radarServo.write(${radar.servoAngleDeg}); tone(BUZ, 2400); // ALERT ${radar.distanceCm.toFixed(0)}cm`
      : `radarServo.write(${radar.servoAngleDeg}); noTone(BUZ); // CLEAR ${radar.distanceCm.toFixed(0)}cm`,
    busCurrentMa: radar.busCurrentMa,
    gpio2High: radar.gpio2High,
    buzzerFreqHz: radar.buzzerFreqHz,
    statusReadout: `DIST ${radar.distanceCm.toFixed(0)} cm · SG90 ${radar.servoAngleDeg}° · ${radar.alertActive ? 'ALARM' : 'CLEAR'}`,
  };
}

