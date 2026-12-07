'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildComponentVisual,
  buildEsp32BoardGroup,
  buildJumperWireMesh,
  ComponentVisualHandle,
  ensureHardwareFontsReady,
  Esp32BoardHandles,
  getEsp32PinWorldLocalPos,
  setModelMaxAnisotropy,
} from '@/lib/esp32Model';
import {
  AutonomousShowcaseFrame,
  evaluateShowcaseTimeline,
  LandingSceneId,
  PIANO_KEYS,
} from '@/lib/landingDemos';
import type { PlacedComponent } from '@/lib/types';

export interface LandingBoard3DProps {
  onTelemetryFrame?: (frame: AutonomousShowcaseFrame) => void;
}

interface PianoKeyVisual {
  index: number;
  capMesh: THREE.Mesh;
  baseY: number;
  currentOffset: number;
  ledMat: THREE.MeshStandardMaterial;
  padMat: THREE.MeshStandardMaterial;
}

interface ActiveCircuitRig {
  root: THREE.Group;
  board: Esp32BoardHandles;
  components: Record<string, ComponentVisualHandle>;
  pianoKeys: PianoKeyVisual[];
  soundRing: THREE.Mesh | null;
  soundRingMat: THREE.MeshBasicMaterial | null;
  targetCube: THREE.Mesh | null;
  dispose: () => void;
}

const _camTarget = new THREE.Vector3(6, 5, 2);

function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return true;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createKeyLabelTexture(note: string, gpio: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 160;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#FCF9F2';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#EFE8DA';
    ctx.fillRect(0, 0, canvas.width, 22);

    ctx.fillStyle = '#D4A056';
    ctx.fillRect(18, 194, canvas.width - 36, 40);
    ctx.fillStyle = '#8C5B1D';
    ctx.fillRect(18, 194, canvas.width - 36, 5);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#1C1917';
    ctx.font = '800 48px system-ui, -apple-system, sans-serif';
    ctx.fillText(note, canvas.width / 2, 102);

    ctx.fillStyle = '#78716C';
    ctx.font = '600 24px ui-monospace, monospace';
    ctx.fillText(gpio, canvas.width / 2, 148);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(128, 128, 14, 128, 128, 122);
    grad.addColorStop(0, 'rgba(20, 18, 16, 0.24)');
    grad.addColorStop(0.55, 'rgba(20, 18, 16, 0.11)');
    grad.addColorStop(1, 'rgba(20, 18, 16, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 256, 256);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildCircuitRig(sceneId: LandingSceneId): ActiveCircuitRig {
  const root = new THREE.Group();
  const disposables: Array<{ dispose: () => void }> = [];
  const components: Record<string, ComponentVisualHandle> = {};
  const pianoKeys: PianoKeyVisual[] = [];
  let soundRing: THREE.Mesh | null = null;
  let soundRingMat: THREE.MeshBasicMaterial | null = null;
  let targetCube: THREE.Mesh | null = null;

  const board = buildEsp32BoardGroup();
  const boardX = -26;
  const boardZ = 2;
  board.group.position.set(boardX, 0, boardZ);
  root.add(board.group);

  const espPinWorld = (pinLabel: string): THREE.Vector3 => {
    const local = getEsp32PinWorldLocalPos(pinLabel);
    if (!local) return new THREE.Vector3(boardX, 8, boardZ);
    return local.clone().add(new THREE.Vector3(boardX, 0, boardZ));
  };

  const addWire = (from: THREE.Vector3, to: THREE.Vector3, color: string) => {
    const w = buildJumperWireMesh(from, to, color, undefined, {
      startKind: 'male',
      endKind: 'male',
    });
    root.add(w.mesh);
    disposables.push(w);
  };

  const placeComp = (comp: PlacedComponent): ComponentVisualHandle => {
    const vis = buildComponentVisual(comp);
    vis.group.position.set(comp.xMm, comp.yMm ?? 0, comp.zMm);
    vis.group.rotation.y = (comp.rotationDeg * Math.PI) / 180;
    root.add(vis.group);
    components[comp.id] = vis;
    return vis;
  };

  const compPinWorld = (
    comp: PlacedComponent,
    vis: ComponentVisualHandle,
    pinKey: string,
  ): THREE.Vector3 => {
    const offset = vis.pinOffsets[pinKey] ?? new THREE.Vector3(0, 4, 0);
    const rot = (comp.rotationDeg * Math.PI) / 180;
    const rotated = offset.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), rot);
    return rotated.add(new THREE.Vector3(comp.xMm, comp.yMm ?? 0, comp.zMm));
  };

  if (sceneId === 'mini-piano-touch') {
    const stripGroup = new THREE.Group();
    const stripX = 18;
    const stripZ = 8;
    stripGroup.position.set(stripX, 0, stripZ);

    const pcbGeo = new THREE.BoxGeometry(66, 2.2, 32);
    const pcbMat = new THREE.MeshStandardMaterial({
      color: '#1E2028',
      roughness: 0.6,
      metalness: 0.14,
    });
    const pcbMesh = new THREE.Mesh(pcbGeo, pcbMat);
    pcbMesh.position.y = 1.1;
    pcbMesh.castShadow = true;
    pcbMesh.receiveShadow = true;
    stripGroup.add(pcbMesh);
    disposables.push(pcbGeo, pcbMat);

    const screwGeo = new THREE.CylinderGeometry(1.4, 1.4, 2.6, 16);
    const screwMat = new THREE.MeshStandardMaterial({
      color: '#d4af5c',
      roughness: 0.24,
      metalness: 0.86,
    });
    disposables.push(screwGeo, screwMat);
    for (const [sx, sz] of [
      [-30.5, -13.5],
      [30.5, -13.5],
      [-30.5, 13.5],
      [30.5, 13.5],
    ]) {
      const s = new THREE.Mesh(screwGeo, screwMat);
      s.position.set(sx, 1.3, sz);
      stripGroup.add(s);
    }

    const padGeo = new THREE.BoxGeometry(7.2, 0.6, 21.5);
    const capGeo = new THREE.BoxGeometry(7.0, 2.5, 20.4);
    const ledGeo = new THREE.CylinderGeometry(1.15, 1.15, 1.2, 14);
    const pinGeo = new THREE.CylinderGeometry(0.35, 0.35, 4.2, 8);
    const pinMat = new THREE.MeshStandardMaterial({
      color: '#dcbf74',
      roughness: 0.25,
      metalness: 0.84,
    });
    disposables.push(padGeo, capGeo, ledGeo, pinGeo, pinMat);

    PIANO_KEYS.forEach((keySpec, idx) => {
      const kx = -25.8 + idx * 8.6;

      const padMat = new THREE.MeshStandardMaterial({
        color: '#c99342',
        roughness: 0.28,
        metalness: 0.78,
        emissive: new THREE.Color('#000000'),
        emissiveIntensity: 0,
      });
      const pad = new THREE.Mesh(padGeo, padMat);
      pad.position.set(kx, 2.45, 2.2);
      stripGroup.add(pad);

      const tex = createKeyLabelTexture(keySpec.note, keySpec.gpio);
      const capTopMat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.36,
        metalness: 0.04,
      });
      const capSideMat = new THREE.MeshStandardMaterial({
        color: '#E7E0D3',
        roughness: 0.45,
        metalness: 0.05,
      });
      const capMesh = new THREE.Mesh(capGeo, [
        capSideMat,
        capSideMat,
        capTopMat,
        capSideMat,
        capSideMat,
        capSideMat,
      ]);
      const baseY = 3.95;
      capMesh.position.set(kx, baseY, 2.2);
      capMesh.castShadow = true;
      capMesh.receiveShadow = true;
      stripGroup.add(capMesh);

      const ledMat = new THREE.MeshStandardMaterial({
        color: '#44403c',
        emissive: new THREE.Color('#EA580C'),
        emissiveIntensity: 0.04,
        roughness: 0.22,
      });
      const led = new THREE.Mesh(ledGeo, ledMat);
      led.position.set(kx, 2.8, -10.8);
      stripGroup.add(led);

      const hPin = new THREE.Mesh(pinGeo, pinMat);
      hPin.position.set(kx, 4.1, -13.8);
      stripGroup.add(hPin);

      disposables.push(padMat, tex, capTopMat, capSideMat, ledMat);

      const pinWorldPos = new THREE.Vector3(stripX + kx, 5.2, stripZ - 13.8);
      pianoKeys.push({
        index: idx,
        capMesh,
        baseY,
        currentOffset: 0,
        ledMat,
        padMat,
      });

      addWire(espPinWorld(keySpec.gpio), pinWorldPos, keySpec.wireColor);
    });

    root.add(stripGroup);

    const buzComp: PlacedComponent = {
      id: 'demo-buzzer',
      type: 'buzzer',
      label: 'Passive Buzzer',
      xMm: 22,
      zMm: -24,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { sig: 'D25', gnd: 'GND' },
    };
    const buzVis = placeComp(buzComp);
    addWire(espPinWorld('D25'), compPinWorld(buzComp, buzVis, 'sig'), '#2563EB');
    addWire(espPinWorld('GND'), compPinWorld(buzComp, buzVis, 'gnd'), '#334155');

    const ringGeo = new THREE.RingGeometry(4.5, 6.4, 32);
    soundRingMat = new THREE.MeshBasicMaterial({
      color: '#EA580C',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    soundRing = new THREE.Mesh(ringGeo, soundRingMat);
    soundRing.rotation.x = -Math.PI / 2;
    soundRing.position.set(buzComp.xMm, 12.6, buzComp.zMm);
    root.add(soundRing);
    disposables.push(ringGeo, soundRingMat);
  } else if (sceneId === 'smart-climate-node') {
    const oledComp: PlacedComponent = {
      id: 'demo-oled',
      type: 'oled',
      label: 'SSD1306 OLED',
      xMm: 16,
      zMm: -18,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', gnd: 'GND', scl: 'D22', sda: 'D21' },
    };
    const dhtComp: PlacedComponent = {
      id: 'demo-dht',
      type: 'dht22',
      label: 'DHT22 Sensor',
      xMm: 16,
      zMm: 18,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: '3V3', sig: 'D27', gnd: 'GND' },
    };
    const fanComp: PlacedComponent = {
      id: 'demo-fan',
      type: 'dc_fan',
      label: '5V Cooling Fan',
      xMm: 48,
      zMm: 2,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', gnd: 'GND' },
    };

    const oledVis = placeComp(oledComp);
    const dhtVis = placeComp(dhtComp);
    const fanVis = placeComp(fanComp);

    addWire(espPinWorld('D21'), compPinWorld(oledComp, oledVis, 'sda'), '#0284C7');
    addWire(espPinWorld('D22'), compPinWorld(oledComp, oledVis, 'scl'), '#2563EB');
    addWire(espPinWorld('3V3'), compPinWorld(oledComp, oledVis, 'vcc'), '#DC2626');
    addWire(espPinWorld('GND'), compPinWorld(oledComp, oledVis, 'gnd'), '#334155');

    addWire(espPinWorld('D27'), compPinWorld(dhtComp, dhtVis, 'sig'), '#16A34A');
    addWire(espPinWorld('3V3'), compPinWorld(dhtComp, dhtVis, 'vcc'), '#EF4444');

    addWire(espPinWorld('D26'), compPinWorld(fanComp, fanVis, 'vcc'), '#EA580C');
    addWire(espPinWorld('GND'), compPinWorld(fanComp, fanVis, 'gnd'), '#475569');
  } else {
    const ultraComp: PlacedComponent = {
      id: 'demo-ultra',
      type: 'hcsr04',
      label: 'HC-SR04',
      xMm: 14,
      zMm: -20,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', trig: 'D14', echo: 'D12', gnd: 'GND' },
    };
    const servoComp: PlacedComponent = {
      id: 'demo-servo',
      type: 'servo',
      label: 'SG90 Servo',
      xMm: 24,
      zMm: 16,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { vcc: 'VIN', sig: 'D18', gnd: 'GND' },
    };
    const buzComp: PlacedComponent = {
      id: 'demo-radar-buz',
      type: 'buzzer',
      label: 'Alert Buzzer',
      xMm: 46,
      zMm: -14,
      yMm: 0,
      rotationDeg: 0,
      pinMap: { sig: 'D25', gnd: 'GND' },
    };

    const ultraVis = placeComp(ultraComp);
    const servoVis = placeComp(servoComp);
    const buzVis = placeComp(buzComp);

    addWire(espPinWorld('D14'), compPinWorld(ultraComp, ultraVis, 'trig'), '#0284C7');
    addWire(espPinWorld('D12'), compPinWorld(ultraComp, ultraVis, 'echo'), '#16A34A');
    addWire(espPinWorld('D18'), compPinWorld(servoComp, servoVis, 'sig'), '#EA580C');
    addWire(espPinWorld('VIN'), compPinWorld(servoComp, servoVis, 'vcc'), '#DC2626');
    addWire(espPinWorld('D25'), compPinWorld(buzComp, buzVis, 'sig'), '#7C3AED');
    addWire(espPinWorld('GND'), compPinWorld(buzComp, buzVis, 'gnd'), '#334155');

    const cubeGeo = new THREE.BoxGeometry(8, 14, 4);
    const cubeMat = new THREE.MeshStandardMaterial({
      color: '#EA580C',
      roughness: 0.38,
      metalness: 0.12,
    });
    targetCube = new THREE.Mesh(cubeGeo, cubeMat);
    targetCube.position.set(14, 7, -40);
    targetCube.castShadow = true;
    root.add(targetCube);
    disposables.push(cubeGeo, cubeMat);

    const ringGeo = new THREE.RingGeometry(4.5, 6.4, 32);
    soundRingMat = new THREE.MeshBasicMaterial({
      color: '#DC2626',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    soundRing = new THREE.Mesh(ringGeo, soundRingMat);
    soundRing.rotation.x = -Math.PI / 2;
    soundRing.position.set(buzComp.xMm, 12.6, buzComp.zMm);
    root.add(soundRing);
    disposables.push(ringGeo, soundRingMat);
  }

  return {
    root,
    board,
    components,
    pianoKeys,
    soundRing,
    soundRingMat,
    targetCube,
    dispose: () => {
      board.dispose();
      Object.values(components).forEach((c) => c.dispose());
      disposables.forEach((d) => d.dispose());
    },
  };
}

/**
 * Locked, non-interactive 3D ESP32 hardware exhibition canvas.
 * Starts playing automatically on mount with gentle cinematic camera motion
 * and cycles seamlessly across real 3D ESP32 circuits.
 */
export default function LandingBoard3D({ onTelemetryFrame }: LandingBoard3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const callbackRef = useRef(onTelemetryFrame);
  const [webglUnavailable, setWebglUnavailable] = useState(false);

  useEffect(() => {
    callbackRef.current = onTelemetryFrame;
  });

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: true,
      });
    } catch {
      queueMicrotask(() => setWebglUnavailable(true));
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    setModelMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());

    const initW = Math.max(320, container.clientWidth);
    const initH = Math.max(320, container.clientHeight);
    renderer.setSize(initW, initH);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.pointerEvents = 'none';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#F2E8DA');
    scene.fog = new THREE.Fog('#F2E8DA', 190, 360);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(33, initW / initH, 1, 600);
    camera.position.set(74, 82, 114);
    camera.lookAt(_camTarget);

    // 3-Point Warm/Cool Studio Rig
    const hemi = new THREE.HemisphereLight('#FAF3E6', '#D2C2AA', 0.9);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight('#FFF5E6', 1.7);
    keyLight.position.set(58, 98, 66);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.left = -90;
      keyLight.shadow.camera.right = 90;
      keyLight.shadow.camera.top = 80;
      keyLight.shadow.camera.bottom = -80;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight('#D8E6FF', 0.68);
    rimLight.position.set(-72, 52, -68);
    scene.add(rimLight);

    // Architectural Studio Floor + Fine Engineering Grid + Contact Shadow
    const floorGeo = new THREE.PlaneGeometry(460, 460);
    const floorMat = new THREE.MeshStandardMaterial({
      color: '#F2E8DA',
      roughness: 0.94,
      metalness: 0.0,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.08;
    floor.receiveShadow = true;
    scene.add(floor);

    const grid = new THREE.GridHelper(280, 28, '#CEBEA6', '#E1D3BE');
    grid.position.y = -0.03;
    scene.add(grid);

    const contactTex = createContactShadowTexture();
    const contactGeo = new THREE.PlaneGeometry(165, 120);
    const contactMat = new THREE.MeshBasicMaterial({
      map: contactTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.85,
    });
    const contactPlane = new THREE.Mesh(contactGeo, contactMat);
    contactPlane.rotation.x = -Math.PI / 2;
    contactPlane.position.set(6, -0.02, 2);
    scene.add(contactPlane);

    let rig: ActiveCircuitRig | null = null;
    let mountedSceneId: LandingSceneId | null = null;
    let disposed = false;
    let frameId = 0;
    const startMs = performance.now();
    let lastFrameMs = startMs;
    let lastUiReportMs = 0;
    let lastOledSig = '';

    const mountCircuit = (id: LandingSceneId, force = false) => {
      if (!force && mountedSceneId === id && rig) return;
      if (rig) {
        scene.remove(rig.root);
        rig.dispose();
        rig = null;
      }
      mountedSceneId = id;
      lastOledSig = '';
      rig = buildCircuitRig(id);
      scene.add(rig.root);
    };

    const afterDraw = (cb: () => void) => {
      if (disposed) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 85);
          }
        };
        frameId = window.setTimeout(poll, 5);
      } else {
        frameId = window.setTimeout(cb, 85);
      }
    };

    const applyFrameAndRender = (nowMs: number) => {
      const elapsedSec = (nowMs - startMs) / 1000;
      const dt = Math.min(0.08, Math.max(0.008, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;

      const frame = evaluateShowcaseTimeline(elapsedSec);
      if (mountedSceneId !== frame.sceneId) {
        mountCircuit(frame.sceneId);
      }

      if (rig) {
        // Onboard Power + GPIO 2 Blue LED
        rig.board.powerLedMat.emissiveIntensity = 1.35;
        rig.board.gpio2LedMat.emissiveIntensity = frame.gpio2High ? 2.6 : 0.08;

        if (frame.sceneId === 'mini-piano-touch') {
          for (const kv of rig.pianoKeys) {
            const pressed = frame.activePianoKey === kv.index;
            const targetOff = pressed ? -1.35 : 0;
            kv.currentOffset = THREE.MathUtils.damp(kv.currentOffset, targetOff, 18, dt);
            kv.capMesh.position.y = kv.baseY + kv.currentOffset;
            kv.ledMat.emissiveIntensity = pressed ? 2.8 : 0.04;
            kv.padMat.emissive.set(pressed ? '#EA580C' : '#000000');
            kv.padMat.emissiveIntensity = pressed ? 0.5 : 0;
          }
          rig.components['demo-buzzer']?.updateVisual({
            toneFreq: frame.buzzerFreqHz,
          });
        } else if (frame.sceneId === 'smart-climate-node') {
          const oledSig = frame.climate.oledLines.join('|');
          if (oledSig !== lastOledSig) {
            lastOledSig = oledSig;
            rig.components['demo-oled']?.updateVisual({
              oledCommands: [
                { type: 'text', x: 6, y: 8, size: 1, text: 'ESP32 CLIMATE NODE' },
                { type: 'text', x: 6, y: 24, size: 1, text: frame.climate.oledLines[0] },
                { type: 'text', x: 6, y: 38, size: 1, text: frame.climate.oledLines[1] },
                { type: 'text', x: 6, y: 52, size: 1, text: frame.climate.oledLines[2] },
              ],
            });
          }
          rig.components['demo-fan']?.updateVisual({
            pwmDuty: Math.round((frame.climate.fanPwmPct / 100) * 255),
            digitalVal: frame.climate.fanActive ? 1 : 0,
          });
        } else if (frame.sceneId === 'radar-servo-pack') {
          rig.components['demo-servo']?.updateVisual({
            servoAngle: frame.radar.servoAngleDeg,
          });
          rig.components['demo-radar-buz']?.updateVisual({
            toneFreq: frame.buzzerFreqHz,
          });
          if (rig.targetCube) {
            const norm = (frame.distanceCm - 5) / (160 - 5);
            rig.targetCube.position.z = -30 - norm * 28;
          }
        }

        // Advance active component kinematics (fan spin, etc.)
        Object.values(rig.components).forEach((c) => {
          c.tickVisual?.(dt, elapsedSec);
        });

        // Expanding acoustic ring above buzzer when active
        if (rig.soundRing && rig.soundRingMat) {
          if (frame.buzzerFreqHz > 0) {
            const pulse = (elapsedSec * 2.6) % 1;
            const scale = 0.85 + pulse * 2.05;
            rig.soundRing.scale.set(scale, scale, 1);
            rig.soundRingMat.opacity = (1 - pulse) * 0.68;
          } else {
            rig.soundRingMat.opacity = 0;
          }
        }
      }

      // Gentle locked cinematic camera orbit drift (subtle, zero user control)
      const orbitAngle = prefersReducedMotion
        ? 0.56
        : 0.54 + Math.sin(elapsedSec * 0.28) * 0.24;
      const radius = 136;
      const camY = prefersReducedMotion ? 80 : 80 + Math.sin(elapsedSec * 0.42) * 5.5;
      camera.position.set(
        _camTarget.x + Math.sin(orbitAngle) * radius,
        camY,
        _camTarget.z + Math.cos(orbitAngle) * radius,
      );
      camera.lookAt(_camTarget);

      renderer.render(scene, camera);

      // Calm throttled (~5Hz) telemetry sync to React read-only broadcast HUD
      if (nowMs - lastUiReportMs >= 180) {
        lastUiReportMs = nowMs;
        callbackRef.current?.(frame);
      }
    };

    const tick = () => {
      if (disposed) return;
      applyFrameAndRender(performance.now());
      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
    };
    const onContextRestored = () => {
      if (!disposed) tick();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    let lastW = initW;
    let lastH = initH;
    const resizeObserver = new ResizeObserver(() => {
      if (disposed || !container) return;
      const w = Math.max(280, container.clientWidth);
      const h = Math.max(280, container.clientHeight);
      if (w === lastW && h === lastH) return;
      lastW = w;
      lastH = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      renderer.render(scene, camera);
    });
    resizeObserver.observe(container);

    // Mount immediately and start autonomous showcase loop
    mountCircuit('mini-piano-touch', true);
    applyFrameAndRender(performance.now());
    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }

    void ensureHardwareFontsReady().then(() => {
      if (!disposed && mountedSceneId) {
        mountCircuit(mountedSceneId, true);
      }
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      if (rig) {
        scene.remove(rig.root);
        rig.dispose();
      }
      floorGeo.dispose();
      floorMat.dispose();
      contactTex.dispose();
      contactGeo.dispose();
      contactMat.dispose();
      envTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  if (webglUnavailable) {
    return (
      <div
        data-testid="landing-3d-fallback"
        className="w-full h-full flex flex-col items-center justify-center bg-[#EFEAE0] text-stone-700 p-6 text-center gap-2 pointer-events-none select-none"
      >
        <p className="text-sm font-semibold">ESP32 3D Hardware Showcase</p>
        <p className="text-xs text-stone-500">WebGL is unavailable in this browser context.</p>
      </div>
    );
  }

  return (
    <div
      ref={mountRef}
      data-testid="landing-3d-canvas"
      aria-hidden="true"
      className="w-full h-full pointer-events-none select-none"
    />
  );
}
