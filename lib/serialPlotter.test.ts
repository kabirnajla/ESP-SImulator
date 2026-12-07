import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGpioPinVoltage,
  extractSerialPlotSeries,
  parseSerialPlotLine,
} from './serialPlotter';
import { createSimulatorRuntime, stepSimulation } from './simulatorEngine';
import type { EnvironmentInputs } from './types';

const BASE_ENV: EnvironmentInputs = {
  temperatureC: 27.5,
  humidityPct: 62,
  distanceCm: 35,
  lightLux: 450,
  motionDetected: false,
  radarDetected: false,
  waterLevelPct: 25,
  potValues: {},
  buttonStates: {},
};

test('parseSerialPlotLine handles labeled pairs, units, and numeric CSV', () => {
  assert.deepEqual(parseSerialPlotLine('Temp:27.5C, Hum:62%'), {
    Temp: 27.5,
    Hum: 62,
  });
  assert.deepEqual(parseSerialPlotLine('dist=35.2 pwm=128'), {
    dist: 35.2,
    pwm: 128,
  });
  assert.deepEqual(parseSerialPlotLine('10.5, 20, -3.5'), {
    CH1: 10.5,
    CH2: 20,
    CH3: -3.5,
  });
  assert.equal(parseSerialPlotLine('> ON'), null);
  assert.equal(parseSerialPlotLine('Booting ESP32 Studio...'), null);
});

test('extractSerialPlotSeries computes channels and min/max bounds', () => {
  const series = extractSerialPlotSeries([
    { id: 1, timeMs: 100, text: 'ESP32 Ready' },
    { id: 2, timeMs: 200, text: 'temp:25.0, hum:55' },
    { id: 3, timeMs: 300, text: 'temp:28.5, hum:61' },
  ]);
  assert.deepEqual(series.channels, ['temp', 'hum']);
  assert.equal(series.points.length, 2);
  assert.equal(series.minVal, 25);
  assert.equal(series.maxVal, 61);
});

test('computeGpioPinVoltage reflects 3.3V digital and PWM duty cycle', () => {
  assert.equal(computeGpioPinVoltage({ digital: 1, pwmDuty: 0 }), 3.3);
  assert.equal(computeGpioPinVoltage({ digital: 0, pwmDuty: 0 }), 0);
  assert.equal(computeGpioPinVoltage({ digital: 0, pwmDuty: 128 }), 1.66);
});

test('simulatorEngine supports Two-Way Serial RX (available, readStringUntil, parseInt)', () => {
  const sketch = `
void setup() {
  Serial.begin(115200);
  pinMode(2, OUTPUT);
}
void loop() {
  if (Serial.available() > 0) {
    String cmd = Serial.readStringUntil('\\n');
    if (cmd == "ON") {
      digitalWrite(2, HIGH);
      Serial.println("LED_IS_ON");
    } else if (cmd == "OFF") {
      digitalWrite(2, LOW);
      Serial.println("LED_IS_OFF");
    }
  }
  delay(20);
}
`;
  const rt = createSimulatorRuntime(sketch, [], BASE_ENV, [], true);
  const initState = stepSimulation(rt, 30, BASE_ENV);
  assert.equal(initState.pins[2]?.digital, 0);

  rt.serialInputQueue += 'ON\n';
  const stateOn = stepSimulation(rt, 40, BASE_ENV);
  assert.equal(stateOn.pins[2]?.digital, 1);
  assert.ok(stateOn.serialLogs.some((l) => l.text === 'LED_IS_ON'));

  rt.serialInputQueue += 'OFF\n';
  const stateOff = stepSimulation(rt, 40, BASE_ENV);
  assert.equal(stateOff.pins[2]?.digital, 0);
  assert.ok(stateOff.serialLogs.some((l) => l.text === 'LED_IS_OFF'));
});

test('simulatorEngine Serial.parseInt reads numeric command cleanly', () => {
  const sketch = `
void setup() {
  Serial.begin(115200);
}
void loop() {
  if (Serial.available() > 0) {
    int pwmVal = Serial.parseInt();
    analogWrite(2, pwmVal);
    Serial.print("PWM:");
    Serial.println(pwmVal);
  }
  delay(20);
}
`;
  const rt = createSimulatorRuntime(sketch, [], BASE_ENV, [], true);
  rt.serialInputQueue += '180\n';
  const state = stepSimulation(rt, 40, BASE_ENV);
  assert.equal(state.pins[2]?.pwmDuty, 180);
  assert.ok(state.serialLogs.some((l) => l.text === 'PWM:180'));
});
