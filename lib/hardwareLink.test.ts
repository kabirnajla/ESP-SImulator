import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTwinFrameToSimulationState,
  BOARD_HARDWARE_PROFILES,
  encodeEnvToHardwareCommand,
  evaluateBoardLinkCompatibility,
  generateTwinShimSnippet,
  getSceneMcuBoards,
  identifyHardwareFromHandshake,
  parseTwinFrameLine,
  type BoardLinkRecord,
} from './hardwareLink';
import { createInitialSimulationState } from './simulatorEngine';
import type { EnvironmentInputs, PlacedComponent } from './types';

test('identifyHardwareFromHandshake detects exact canonical model from @@ESPSTUDIO_ID banner', () => {
  const det = identifyHardwareFromHandshake({
    portKey: 'usb-0x10c4-0xea60-1',
    usbInfo: { usbVendorId: 0x10c4, usbProductId: 0xea60 },
    rawHandshakeText: '@@ESPSTUDIO_ID:{"model":"esp32_devkit_v1"}',
  });
  assert.equal(det.detectedModelId, 'esp32_devkit_v1');
  assert.equal(det.confidence, 'verified_chip');
  assert.equal(det.bridgeChipName, 'Silicon Labs CP210x USB-UART');
});

test('identifyHardwareFromHandshake refuses to guess model on ambiguous CH340/CP2102 bridge without handshake', () => {
  const ch340 = identifyHardwareFromHandshake({
    portKey: 'usb-ch340',
    usbInfo: { usbVendorId: 0x1a86, usbProductId: 0x7523 },
  });
  assert.equal(ch340.detectedModelId, null);
  assert.equal(ch340.confidence, 'ambiguous_bridge');

  const cp2102 = identifyHardwareFromHandshake({
    portKey: 'usb-cp2102',
    usbInfo: { usbVendorId: 0x10c4, usbProductId: 0xea60 },
  });
  assert.equal(cp2102.detectedModelId, null);
  assert.equal(cp2102.confidence, 'ambiguous_bridge');
});

test('identifyHardwareFromHandshake recognizes unique native USB VID/PID (Arduino Uno / Pico W)', () => {
  const uno = identifyHardwareFromHandshake({
    portKey: 'usb-uno',
    usbInfo: { usbVendorId: 0x2341, usbProductId: 0x0043 },
  });
  assert.equal(uno.detectedModelId, 'arduino_uno');
  assert.equal(uno.confidence, 'verified_usb');

  const pico = identifyHardwareFromHandshake({
    portKey: 'usb-pico',
    usbInfo: { usbVendorId: 0x2e8a, usbProductId: 0x000a },
  });
  assert.equal(pico.detectedModelId, 'rpi_pico_w');
  assert.equal(pico.confidence, 'verified_usb');
});

test('evaluateBoardLinkCompatibility enforces strict same-model rule and rejects mismatch', () => {
  const sceneBoards = getSceneMcuBoards(true, [
    {
      id: 'node-s3',
      type: 'esp32_s3',
      label: 'ESP32-S3 Sensor Node',
      xMm: 60,
      zMm: 0,
      rotationDeg: 0,
      pinMap: {},
    } as PlacedComponent,
  ]);

  const mainBoard = sceneBoards.find((b) => b.boardId === 'main')!;
  const s3Board = sceneBoards.find((b) => b.boardId === 'node-s3')!;

  const detectedS3 = identifyHardwareFromHandshake({
    portKey: 'port-s3',
    rawHandshakeText: '@@ESPSTUDIO_ID:{"model":"esp32_s3"}',
  });

  // Strict mismatch: ESP32-S3 plugged in while ESP32 DevKit V1 selected -> BLOCKED
  const mismatch = evaluateBoardLinkCompatibility(mainBoard, detectedS3, []);
  assert.equal(mismatch.allowed, false);
  assert.equal(mismatch.reasonCode, 'model_mismatch');

  // Exact match: ESP32-S3 plugged in while ESP32-S3 scene board selected -> ALLOWED
  const exact = evaluateBoardLinkCompatibility(s3Board, detectedS3, []);
  assert.equal(exact.allowed, true);
  assert.equal(exact.reasonCode, 'ok');
});

test('evaluateBoardLinkCompatibility enforces 1-to-1 physical port exclusivity', () => {
  const sceneBoards = getSceneMcuBoards(true, [
    {
      id: 'esp-s3-a',
      type: 'esp32_s3',
      label: 'ESP32-S3 A',
      xMm: 70,
      zMm: 0,
      rotationDeg: 0,
      pinMap: {},
    } as PlacedComponent,
    {
      id: 'esp-s3-b',
      type: 'esp32_s3',
      label: 'ESP32-S3 B',
      xMm: 120,
      zMm: 0,
      rotationDeg: 0,
      pinMap: {},
    } as PlacedComponent,
  ]);
  const boardA = sceneBoards.find((b) => b.boardId === 'esp-s3-a')!;
  const boardB = sceneBoards.find((b) => b.boardId === 'esp-s3-b')!;
  const detectedS3 = identifyHardwareFromHandshake({
    portKey: 'usb-port-A',
    rawHandshakeText: '@@ESPSTUDIO_ID:{"model":"esp32_s3"}',
  });

  const existing: BoardLinkRecord[] = [
    {
      sceneBoardId: boardA.boardId,
      sceneModelId: 'esp32_s3',
      portKey: 'usb-port-A',
      portLabel: 'USB-A',
      detectedModelId: 'esp32_s3',
      confidence: 'verified_chip',
      baudRate: 115200,
      syncBoardTo3d: true,
      sync3dSensorsToBoard: true,
      linkedAt: Date.now(),
      frameCount: 0,
      mode: 'web_serial',
    },
  ];

  const dupPort = evaluateBoardLinkCompatibility(boardB, detectedS3, existing);
  assert.equal(dupPort.allowed, false);
  assert.equal(dupPort.reasonCode, 'port_already_linked');
});

test('parseTwinFrameLine & applyTwinFrameToSimulationState safely clamp values and mirror 3D state', () => {
  const frame = parseTwinFrameLine(
    '@@SIM_TWIN{"pins":{"2":{"d":1,"mode":"OUTPUT"},"5":{"pwm":999}},"servos":{"13":250},"oled":[{"type":"text","x":0,"y":8,"size":1,"text":"Temp: 28C"}],"lcd":["LINE 1","LINE 2"],"buzzerFreq":1800,"serial":"Heartbeat"}',
  );
  assert.ok(frame);
  assert.equal(frame.pins?.[2]?.d, 1);
  assert.equal(frame.pins?.[5]?.pwm, 255); // clamped
  assert.equal(frame.servos?.[13], 180); // clamped
  assert.equal(frame.buzzerFreq, 1800);

  const initial = createInitialSimulationState();
  const next = applyTwinFrameToSimulationState(initial, frame, 'main', 'ESP32 Main');
  assert.equal(next.pins[2]?.digital, 1);
  assert.equal(next.pins[5]?.pwmDuty, 255);
  assert.equal(next.servoAngles[13], 180);
  assert.equal(next.oledCommands[0]?.type, 'text');
  assert.equal(next.buzzerFreq, 1800);
  assert.ok(next.serialLogs.some((l) => l.text.includes('[HW:ESP32 Main] Heartbeat')));
});

test('encodeEnvToHardwareCommand serializes 3D sensor readings and generateTwinShimSnippet embeds model ID', () => {
  const env: EnvironmentInputs = {
    temperatureC: 29.4,
    humidityPct: 58,
    distanceCm: 22.5,
    lightLux: 310,
    motionDetected: true,
    radarDetected: false,
    waterLevelPct: 60,
    gasPpm: 240,
    soilMoisturePct: 48,
    potValues: { pot1: 512 },
    buttonStates: { btn1: true },
  };
  const cmd = encodeEnvToHardwareCommand(env);
  assert.ok(cmd.startsWith('@@SIM_ENV{'));
  const parsed = JSON.parse(cmd.slice('@@SIM_ENV'.length).trim());
  assert.equal(parsed.t, 29.4);
  assert.equal(parsed.pir, 1);

  const shim = generateTwinShimSnippet('esp32_devkit_v1');
  assert.ok(shim.includes('esp32_devkit_v1'));
  assert.ok(shim.includes('studioTwinBegin'));
  assert.equal(Object.keys(BOARD_HARDWARE_PROFILES).length >= 16, true);
});
