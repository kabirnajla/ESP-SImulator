import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createSimulatorRuntime, stepSimulation } from './simulatorEngine';
import {
  buildEnclosureGeometries,
  computeAutoFitEnclosurePatch,
  computeEnclosureBounds,
  DEFAULT_BOARD_POSE,
  DEFAULT_ENCLOSURE_CONFIG,
} from './enclosureBuilder';
import {
  clampEnclosureConfigToHardware,
  connectComponentWire,
  disconnectComponentWire,
  findNonOverlappingSpawn,
  footprintsOverlap,
  getComponentFootprint,
  getEsp32Footprint,
  reconnectWireEndpoint,
  resolveNonOverlappingPose,
} from './layoutPhysics';
import {
  computeEnclosureMetrics,
  computeGeometryVolumeMm3,
  exportPartsToBinaryStl,
} from './stlExporter';
import { EnclosureConfig, EnvironmentInputs, PlacedComponent } from './types';

const defaultEnv: EnvironmentInputs = {
  temperatureC: 26.5,
  humidityPct: 58,
  distanceCm: 40,
  lightLux: 450,
  motionDetected: false,
  potValues: {},
  buttonStates: {},
};

test('simulator executes setup, loop, digitalWrite, Serial.println, and delay yields', () => {
  const code = `
    const int LED = 2;
    void setup() {
      Serial.begin(115200);
      pinMode(LED, OUTPUT);
      Serial.println("BOOT");
    }
    void loop() {
      digitalWrite(LED, HIGH);
      delay(500);
      digitalWrite(LED, LOW);
      delay(500);
    }
  `;
  const rt = createSimulatorRuntime(code, [], defaultEnv);
  const s1 = stepSimulation(rt, 50, defaultEnv);
  assert.equal(s1.error, null);
  assert.equal(s1.pins[2].digital, 1);
  assert.equal(s1.serialLogs[0]?.text, 'BOOT');

  const s2 = stepSimulation(rt, 500, defaultEnv);
  assert.equal(s2.pins[2].digital, 0);

  const s3 = stepSimulation(rt, 500, defaultEnv);
  assert.equal(s3.pins[2].digital, 1);
});

test('simulator supports button, pot, DHT22, OLED, Servo, LCD1602, PIR, and LDR', () => {
  const components: PlacedComponent[] = [
    {
      id: 'btn1',
      type: 'button',
      label: 'Btn',
      xMm: 26,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { sig: 'D15', gnd: 'GND' },
    },
    {
      id: 'pot1',
      type: 'potentiometer',
      label: 'Pot',
      xMm: -26,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', sig: 'D34', gnd: 'GND' },
    },
    {
      id: 'pir1',
      type: 'pir',
      label: 'PIR',
      xMm: 0,
      zMm: -40,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', out: 'D33', gnd: 'GND' },
    },
    {
      id: 'ldr1',
      type: 'ldr',
      label: 'LDR',
      xMm: 40,
      zMm: 10,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', ao: 'D35', gnd: 'GND' },
    },
  ];
  const env: EnvironmentInputs = {
    temperatureC: 31.4,
    humidityPct: 72,
    distanceCm: 15,
    lightLux: 800,
    motionDetected: true,
    potValues: { pot1: 3000 },
    buttonStates: { btn1: true },
  };
  const code = `
    Servo myServo;
    DHT dht(27, DHT22);
    Adafruit_SSD1306 display(128, 64);
    LiquidCrystal_I2C lcd(0x27, 16, 2);
    void setup() {
      pinMode(15, INPUT_PULLUP);
      pinMode(33, INPUT);
      myServo.attach(13);
      lcd.init();
    }
    void loop() {
      int btn = digitalRead(15);
      int pot = analogRead(34);
      int pir = digitalRead(33);
      int lux = analogRead(35);
      float t = dht.readTemperature();
      if (btn == LOW && pot > 2000 && pir == HIGH) {
        myServo.write(135);
      }
      display.clearDisplay();
      display.setCursor(0, 0);
      display.println("T=" + String(t));
      display.display();
      lcd.clear();
      lcd.setCursor(0, 0);
      lcd.print("LUX=" + String(lux));
      delay(200);
    }
  `;
  const rt = createSimulatorRuntime(code, components, env);
  const s = stepSimulation(rt, 50, env);
  assert.equal(s.error, null);
  assert.equal(s.servoAngles[13], 135);
  assert.equal(s.oledCommands.length, 1);
  assert.equal(s.oledCommands[0]?.text, 'T=31.4');
  assert.match(s.lcdLines[0], /^LUX=\d+/);
});

test('non-overlapping physics prevents board/component overlap and safe-spawns new parts', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'bb-1',
      type: 'breadboard',
      label: 'Breadboard',
      xMm: 28,
      zMm: 0,
      yMm: 0,
      rotationDeg: 0,
      pinMap: {},
    },
  ];

  // Try dragging breadboard straight onto the ESP32 at (-26, 0)
  const bbFp = getComponentFootprint(comps[0]);
  const espFp = getEsp32Footprint(DEFAULT_BOARD_POSE);
  const resolved = resolveNonOverlappingPose({
    movingId: 'bb-1',
    targetX: DEFAULT_BOARD_POSE.xMm,
    targetZ: DEFAULT_BOARD_POSE.zMm,
    prevX: comps[0].xMm,
    prevZ: comps[0].zMm,
    halfW: bbFp.halfW,
    halfL: bbFp.halfL,
    boardPose: DEFAULT_BOARD_POSE,
    boardPresent: true,
    components: comps,
  });

  assert.equal(resolved.collided, true);
  assert.equal(
    footprintsOverlap(
      { xMm: resolved.xMm, zMm: resolved.zMm, halfW: bbFp.halfW, halfL: bbFp.halfL },
      espFp,
      1.0,
    ),
    false,
    'resolved breadboard position must not overlap ESP32 board',
  );

  // Spawn an OLED and verify zero overlap with both ESP32 and Breadboard
  const spawn = findNonOverlappingSpawn('oled', DEFAULT_BOARD_POSE, true, comps);
  const oledFp = { xMm: spawn.xMm, zMm: spawn.zMm, halfW: 13.5, halfL: 13.5 };
  assert.equal(footprintsOverlap(oledFp, espFp, 1.5), false);
  assert.equal(footprintsOverlap(oledFp, bbFp, 1.5), false);
});

test('enclosure containment clamps minimum size and offset so hardware never pokes through', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'lcd-1',
      type: 'lcd1602',
      label: 'LCD 16x2',
      xMm: 24,
      zMm: -20,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
    },
  ];

  const tinyAttempt: EnclosureConfig = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    innerWidthMm: 36,
    innerLengthMm: 48,
    innerHeightMm: 14,
    offsetXMm: -50,
    offsetZMm: 45,
  };

  const clamped = clampEnclosureConfigToHardware(tinyAttempt, DEFAULT_BOARD_POSE, true, comps);
  assert.ok(clamped.innerWidthMm >= 100, `width ${clamped.innerWidthMm} must enclose ESP32 + LCD`);
  assert.ok(clamped.innerLengthMm >= 66, `length ${clamped.innerLengthMm} must enclose ESP32 + LCD`);
  assert.ok(clamped.innerHeightMm >= 20, `height ${clamped.innerHeightMm} must clear components`);

  // Verify ESP32 and LCD both remain strictly inside clamped enclosure
  const halfInW = clamped.innerWidthMm / 2;
  const halfInL = clamped.innerLengthMm / 2;
  const espFp = getEsp32Footprint(DEFAULT_BOARD_POSE);
  const lcdFp = getComponentFootprint(comps[0]);
  assert.ok(espFp.xMm - espFp.halfW >= clamped.offsetXMm - halfInW);
  assert.ok(espFp.xMm + espFp.halfW <= clamped.offsetXMm + halfInW);
  assert.ok(lcdFp.xMm + lcdFp.halfW <= clamped.offsetXMm + halfInW);
  assert.ok(lcdFp.zMm - lcdFp.halfL >= clamped.offsetZMm - halfInL);
});

test('wiring graph helpers support connect, reconnect endpoint, and disconnect/delete', () => {
  const comps: PlacedComponent[] = [
    {
      id: 'led-1',
      type: 'led',
      label: 'Red LED',
      xMm: 20,
      zMm: 10,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { anode: 'D4', cathode: 'GND' },
    },
  ];

  // Reconnect ESP32 end from D4 -> D13
  const reconnected = reconnectWireEndpoint(
    comps,
    { compId: 'led-1', pinKey: 'anode' },
    'esp32',
    { kind: 'esp32', pinLabel: 'D13' },
  );
  assert.equal(reconnected[0].pinMap.anode, 'D13');

  // Disconnect anode wire
  const disconnected = disconnectComponentWire(reconnected, 'led-1', 'anode');
  assert.equal(disconnected[0].pinMap.anode, undefined);
  assert.equal(disconnected[0].pinMap.cathode, 'GND');

  // Reconnect fresh wire
  const wired = connectComponentWire(disconnected, 'led-1', 'anode', 'D25');
  assert.equal(wired[0].pinMap.anode, 'D25');
});

test('enclosure builder generates printable PCB mounts, component brackets, DIN clip, open_frame, and valid STL', () => {
  const components: PlacedComponent[] = [
    {
      id: 'lcd-1',
      type: 'lcd1602',
      label: 'LCD 16x2',
      xMm: 10,
      zMm: -20,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND', sda: 'D21', scl: 'D22' },
    },
    {
      id: 'servo-1',
      type: 'servo',
      label: 'SG90 Servo',
      xMm: -28,
      zMm: -30,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', sig: 'D13', gnd: 'GND' },
    },
  ];

  const autoPatch = computeAutoFitEnclosurePatch(
    DEFAULT_BOARD_POSE,
    components,
    DEFAULT_ENCLOSURE_CONFIG,
  );
  assert.ok((autoPatch.innerWidthMm ?? 0) >= 80, 'auto-fit width should encompass LCD + ESP32');

  const customCfg: EnclosureConfig = {
    ...DEFAULT_ENCLOSURE_CONFIG,
    style: 'sloped_console',
    shapeProfile: 'chamfered_oct',
    pcbMountType: 'snap_rails',
    includeComponentBrackets: true,
    mountAccessory: 'din_rail_clip',
    innerWidthMm: 120,
    innerLengthMm: 110,
    innerHeightMm: 34,
    slopeDropMm: 10,
    offsetXMm: 4,
    offsetZMm: -4,
    customCutouts: [
      {
        id: 'c1',
        label: 'Floor Drain',
        surface: 'floor',
        shape: 'slot',
        offsetXMm: 0,
        offsetYMm: 0,
        widthMm: 18,
        heightMm: 6,
        diameterMm: 6,
      },
    ],
  };

  const bounds = computeEnclosureBounds(customCfg, DEFAULT_BOARD_POSE);
  assert.equal(bounds.innerWidthMm, 120);
  assert.equal(bounds.frontInnerHeightMm, 24);
  assert.ok(bounds.lidTiltRad > 0.05, 'sloped_console lid should tilt');

  const built = buildEnclosureGeometries(customCfg, components, DEFAULT_BOARD_POSE, true);
  const metrics = computeEnclosureMetrics(
    built.baseGeometry,
    built.lidGeometry,
    built.mountsGeometry,
    built.bounds,
    built.warnings,
  );
  assert.ok(metrics.baseTriangleCount > 100);
  assert.ok(metrics.lidTriangleCount > 50);
  assert.ok(metrics.mountsTriangleCount > 24, 'mountsGeometry must include rails, brackets & DIN clip');
  assert.ok(metrics.mountsVolumeCm3 > 0.5);

  const stlBytes = exportPartsToBinaryStl([
    { geometry: built.baseGeometry },
    { geometry: built.mountsGeometry },
  ]);
  assert.equal(
    stlBytes.byteLength,
    84 + (metrics.baseTriangleCount + metrics.mountsTriangleCount) * 50,
  );

  // Open-frame tray style builds without top lid triangles
  const openTray = buildEnclosureGeometries(
    { ...customCfg, style: 'open_frame', pcbMountType: 'slide_cradle' },
    components,
    DEFAULT_BOARD_POSE,
    true,
  );
  const openMetrics = computeEnclosureMetrics(
    openTray.baseGeometry,
    openTray.lidGeometry,
    openTray.mountsGeometry,
    openTray.bounds,
    openTray.warnings,
  );
  assert.equal(openMetrics.lidTriangleCount, 0);
  assert.ok(openMetrics.baseTriangleCount > 50);
  assert.ok(openMetrics.mountsTriangleCount > 20);
});

test('volume calculation matches known 10x10x10 mm box = 1000 mm^3', () => {
  const box = new THREE.BoxGeometry(10, 10, 10);
  const vol = computeGeometryVolumeMm3(box);
  assert.ok(Math.abs(vol - 1000) < 0.01, `expected 1000 mm^3, got ${vol}`);
});
