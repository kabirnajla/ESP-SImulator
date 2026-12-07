import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOARD_HOTSPOTS,
  computeClimateTelemetry,
  computePianoTelemetry,
  computeRadarTelemetry,
  evaluateShowcaseTimeline,
  findPianoKeyByKeyboardKey,
  LANDING_SCENES,
  PIANO_KEYS,
  SHOWCASE_SCENE_DURATION_SEC,
} from './landingDemos';

test('PIANO_KEYS defines 7 distinct musical notes mapped to ESP32 touch pins', () => {
  assert.equal(PIANO_KEYS.length, 7);
  const freqs = PIANO_KEYS.map((k) => k.freqHz);
  for (let i = 1; i < freqs.length; i++) {
    assert.ok(freqs[i] > freqs[i - 1], 'frequencies should ascend from C4 to B4');
  }
  assert.equal(findPianoKeyByKeyboardKey('a')?.note, 'C4');
  assert.equal(findPianoKeyByKeyboardKey('J')?.note, 'B4');
  assert.equal(findPianoKeyByKeyboardKey('Z'), null);
});

test('computePianoTelemetry switches cleanly between idle and active touch note', () => {
  const idle = computePianoTelemetry(null);
  assert.equal(idle.activeKey, null);
  assert.equal(idle.freqHz, 0);
  assert.equal(idle.gpio2High, false);
  assert.match(idle.serialLine, /touch:IDLE/);

  const noteG = computePianoTelemetry(4);
  assert.equal(noteG.activeKey?.note, 'G4');
  assert.equal(noteG.freqHz, 392);
  assert.equal(noteG.gpio2High, true);
  assert.match(noteG.serialLine, /tone_hz:392/);
});

test('computeClimateTelemetry activates fan PWM at 30C threshold and clamps range', () => {
  const cool = computeClimateTelemetry(26);
  assert.equal(cool.fanActive, false);
  assert.equal(cool.fanPwmPct, 0);
  assert.equal(cool.oledLines[2], 'FAN : STANDBY');

  const hot = computeClimateTelemetry(42);
  assert.equal(hot.fanActive, true);
  assert.ok(hot.fanPwmPct >= 80 && hot.fanPwmPct <= 100);
  assert.equal(hot.gpio2High, true);
  assert.match(hot.oledLines[0], /42\.0 C/);
});

test('computeRadarTelemetry maps distance to 15-165 deg servo angle and triggers alarm under 40cm', () => {
  const near = computeRadarTelemetry(15);
  assert.equal(near.alertActive, true);
  assert.equal(near.buzzerFreqHz, 2400);
  assert.ok(near.servoAngleDeg >= 15 && near.servoAngleDeg <= 40);

  const far = computeRadarTelemetry(160);
  assert.equal(far.alertActive, false);
  assert.equal(far.buzzerFreqHz, 0);
  assert.equal(far.servoAngleDeg, 165);
});

test('LANDING_SCENES and BOARD_HOTSPOTS contain required interactive entries', () => {
  assert.equal(LANDING_SCENES.length, 3);
  assert.equal(LANDING_SCENES[0].id, 'mini-piano-touch');
  assert.ok(BOARD_HOTSPOTS.length >= 4);
});

test('evaluateShowcaseTimeline cycles autonomously across all 3 scenes with live actuation', () => {
  const f0 = evaluateShowcaseTimeline(0.1);
  assert.equal(f0.sceneId, 'mini-piano-touch');
  assert.notEqual(f0.activePianoKey, null);
  assert.ok(f0.buzzerFreqHz > 0);
  assert.equal(f0.gpio2High, true);

  const f1 = evaluateShowcaseTimeline(SHOWCASE_SCENE_DURATION_SEC * 1.5);
  assert.equal(f1.sceneId, 'smart-climate-node');
  assert.equal(f1.climate.fanActive, true);
  assert.ok(f1.climate.fanPwmPct >= 70);

  const f2 = evaluateShowcaseTimeline(SHOWCASE_SCENE_DURATION_SEC * 2.5);
  assert.equal(f2.sceneId, 'radar-servo-pack');
  assert.equal(f2.radar.alertActive, true);
  assert.equal(f2.buzzerFreqHz, 2400);
});
