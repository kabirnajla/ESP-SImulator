import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  BREADBOARD_LEGACY_ALIASES,
  BREADBOARD_SOCKETS,
  COMPONENT_CATALOG,
  ESP32_BOARD_DIMS,
  ESP32_PINS,
  findPinByLabel,
  getComponentFootprintMm,
} from './esp32Pinout';
import { getGlbAssetById, getGlbPins } from './glbCatalog';
import { instantiateGlbModel } from './glbLoader';
import type { Esp32SubpartId } from './hardwareSnippets';
import {
  BoardButtonPlungerHandle,
  BoardSubpartHandle,
  buildMcuBoardVisual,
  isMcuBoardType,
} from './boardModels';
import {
  getSharedCanvasTexture,
  isSharedAsset,
  markSharedAsset,
} from './modelAssetCache';
import { get3DRotatedBoxMetrics, getEffectiveRotXDeg, getEffectiveRotZDeg } from './layoutPhysics';
import { BoardPose, OledCommand, PlacedComponent, WireClipAnchor, WireEndpointRef } from './types';
import {
  DUPONT_PLUG_H,
  SPLITTER_PORT_SPACING,
  SPLITTER_STEM_H,
  WIRE_RADIUS_MM,
  buildRoutedWireCurve,
  computeSharedPinPorts,
  getPlugTailLength,
  sampleWireCurvePolyline,
  type EndpointPortRequest,
  type ResolvedPortAssignment,
  type SplitterManifoldSpec,
  type WireCurveWithHandles,
  type WireEndPinKind,
  type WireObstacleBox,
  type WirePolylineSample,
  type WireRouteBuildOptions,
} from './wireRouting';

export {
  DUPONT_PLUG_H,
  SPLITTER_PORT_SPACING,
  SPLITTER_STEM_H,
  WIRE_RADIUS_MM,
  buildRoutedWireCurve,
  buildRoutedWireCurve as buildWireCurve,
  computeSharedPinPorts,
  getPlugTailLength,
  sampleWireCurvePolyline,
  type EndpointPortRequest,
  type ResolvedPortAssignment,
  type SplitterManifoldSpec,
  type WireCurveWithHandles,
  type WireEndPinKind,
  type WireObstacleBox,
  type WirePolylineSample,
  type WireRouteBuildOptions,
};

// ---------------------------------------------------------------------------
// Shared procedural helpers & textures
// ---------------------------------------------------------------------------

const BOARD_W = ESP32_BOARD_DIMS.widthMm; // 28.3
const BOARD_L = ESP32_BOARD_DIMS.lengthMm; // 51.5
const PCB_T = ESP32_BOARD_DIMS.pcbThicknessMm; // 1.6
const PIN_PITCH = ESP32_BOARD_DIMS.pinPitchMm; // 2.54
const HEADER_H = 2.5;
const PX_PER_MM = 48;

let currentMaxAnisotropy = 8;
let fontsLoadedOnce = false;

export function setModelMaxAnisotropy(maxAniso: number): void {
  if (Number.isFinite(maxAniso) && maxAniso > 0) {
    currentMaxAnisotropy = Math.min(16, Math.max(4, maxAniso));
  }
}

export async function ensureHardwareFontsReady(): Promise<void> {
  if (fontsLoadedOnce || typeof document === 'undefined' || !('fonts' in document)) {
    return;
  }
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load('600 16px "Barlow Semi Condensed"'),
        document.fonts.load('700 16px "Barlow Semi Condensed"'),
        document.fonts.load('800 24px "Barlow Semi Condensed"'),
        document.fonts.ready,
      ]),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1200)),
    ]);
  } catch {
    // Proceed cleanly even if offline/blocked
  } finally {
    fontsLoadedOnce = true;
  }
}

const LEFT_PIN_NAMES = [
  'EN', 'VP', 'VN', 'D34', 'D35', 'D32', 'D33', 'D25', 'D26', 'D27', 'D14', 'D12', 'D13', 'GND', 'VIN',
];
const RIGHT_PIN_NAMES = [
  'D23', 'D22', 'TX0', 'RX0', 'D21', 'D19', 'D18', 'D5', 'TX2', 'RX2', 'D4', 'D2', 'D15', 'GND', '3V3',
];

function createCanvasTex(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  cacheKey?: string,
): THREE.CanvasTexture {
  if (cacheKey) {
    return getSharedCanvasTexture(
      cacheKey,
      w,
      h,
      currentMaxAnisotropy,
      draw,
    ) as unknown as THREE.CanvasTexture;
  }
  if (typeof document === 'undefined') {
    const fallback = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    fallback.needsUpdate = true;
    return fallback as unknown as THREE.CanvasTexture;
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = currentMaxAnisotropy;
  return tex;
}

function paintModulePcbDetails(
  ctx: CanvasRenderingContext2D,
  cw: number,
  ch: number,
  opts: {
    seedKey: string;
    traceLight?: string;
    traceDark?: string;
    traceCount?: number;
    viaCount?: number;
    pin1Pads?: Array<[number, number, number?]>;
    footprints?: Array<[number, number, number, number]>;
  },
): void {
  const {
    seedKey,
    traceLight = 'rgba(255,255,255,0.14)',
    traceDark = 'rgba(0,0,0,0.28)',
    traceCount = 16,
    viaCount = 14,
    pin1Pads = [],
    footprints = [],
  } = opts;

  let s = 2166136261;
  for (let i = 0; i < seedKey.length; i++) {
    s ^= seedKey.charCodeAt(i);
    s = Math.imul(s, 16777619);
  }
  const rng = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Radial solder-mask sheen
  const grad = ctx.createRadialGradient(cw * 0.48, ch * 0.46, cw * 0.08, cw * 0.5, ch * 0.5, Math.max(cw, ch) * 0.72);
  grad.addColorStop(0, 'rgba(255,255,255,0.065)');
  grad.addColorStop(1, 'rgba(0,0,0,0.16)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, cw, ch);

  // 45-degree routed copper traces
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const unit = Math.max(1, Math.min(cw, ch) * 0.012);
  for (let i = 0; i < traceCount; i++) {
    const x0 = (0.1 + rng() * 0.8) * cw;
    const y0 = (0.1 + rng() * 0.8) * ch;
    const len = (0.12 + rng() * 0.24) * Math.min(cw, ch);
    const ang = Math.floor(rng() * 8) * (Math.PI / 4);
    const x1 = Math.max(12, Math.min(cw - 12, x0 + Math.cos(ang) * len));
    const y1 = Math.max(12, Math.min(ch - 12, y0 + Math.sin(ang) * len));
    const x2 = Math.max(12, Math.min(cw - 12, x1 + (rng() - 0.5) * len));
    const y2 = Math.max(12, Math.min(ch - 12, y1 + (rng() - 0.5) * len));

    ctx.strokeStyle = traceDark;
    ctx.lineWidth = unit * 1.45;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.strokeStyle = traceLight;
    ctx.lineWidth = unit * 0.78;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // Micro-vias
  const rVia = Math.max(2.4, unit * 1.15);
  for (let v = 0; v < viaCount; v++) {
    const vx = (0.1 + rng() * 0.8) * cw;
    const vy = (0.1 + rng() * 0.8) * ch;
    ctx.fillStyle = '#c9b27a';
    ctx.beginPath();
    ctx.arc(vx, vy, rVia, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111318';
    ctx.beginPath();
    ctx.arc(vx, vy, rVia * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }

  // Ambient shadow footprints
  for (const [fx, fy, fw, fh] of footprints) {
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(fx - fw / 2 + unit, fy - fh / 2 + unit, fw, fh);
    ctx.strokeStyle = 'rgba(255,255,255,0.42)';
    ctx.lineWidth = Math.max(1.5, unit * 0.55);
    ctx.strokeRect(fx - fw / 2, fy - fh / 2, fw, fh);
  }

  // Square Pin-1 copper pads
  for (const [px, py, size] of pin1Pads) {
    const sz = size ?? Math.max(10, unit * 3.8);
    ctx.fillStyle = '#dfb147';
    ctx.fillRect(px - sz / 2, py - sz / 2, sz, sz);
    ctx.fillStyle = '#14171e';
    ctx.beginPath();
    ctx.arc(px, py, sz * 0.24, 0, Math.PI * 2);
    ctx.fill();
  }
}

let sharedHaloTex: THREE.CanvasTexture | null = null;
function getHaloTexture(): THREE.CanvasTexture {
  if (!sharedHaloTex) {
    sharedHaloTex = createCanvasTex(
      128,
      128,
      (ctx) => {
        const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 63);
        grad.addColorStop(0, 'rgba(255,255,255,1)');
        grad.addColorStop(0.28, 'rgba(255,255,255,0.55)');
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 128, 128);
      },
      'esp32_halo_sprite',
    );
  }
  return sharedHaloTex;
}

function createHaloSprite(colorHex: string, scaleMm: number, opacity = 0): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({
    map: getHaloTexture(),
    color: colorHex,
    transparent: true,
    opacity,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(scaleMm, scaleMm, 1);
  sprite.layers.set(1); // Skip CAD ink outline pass
  // CRITICAL: Decorative glow halo sprites must NEVER intercept pointer raycasts over bare PCB!
  sprite.raycast = () => {};
  return sprite;
}

function makeRoundedRectShape(
  w: number,
  h: number,
  r: number,
  cx = 0,
  cy = 0,
): THREE.Shape {
  const shape = new THREE.Shape();
  const x0 = cx - w / 2;
  const y0 = cy - h / 2;
  shape.moveTo(x0 + r, y0);
  shape.lineTo(x0 + w - r, y0);
  shape.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + r);
  shape.lineTo(x0 + w, y0 + h - r);
  shape.quadraticCurveTo(x0 + w, y0 + h, x0 + w - r, y0 + h);
  shape.lineTo(x0 + r, y0 + h);
  shape.quadraticCurveTo(x0, y0 + h, x0, y0 + h - r);
  shape.lineTo(x0, y0 + r);
  shape.quadraticCurveTo(x0, y0, x0 + r, y0);
  return shape;
}

function makeBox(
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x = 0,
  y = 0,
  z = 0,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  mesh.position.set(x, y + h / 2, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ---------------------------------------------------------------------------
// High-Detail ESP32 DevKit V1 Procedural Textures & Geometry
// ---------------------------------------------------------------------------

interface SmdSpec {
  type: 'usbc' | 'button' | 'sot223' | 'qfn' | 'sod' | 'sot23' | 'led' | 'r0603' | 'c0603';
  x: number;
  y: number;
  rot?: number;
  color?: 'red' | 'blue';
  name?: string;
}

const SMD_PARTS: SmdSpec[] = [
  { type: 'usbc', x: 14.15, y: 2.8 },
  { type: 'button', x: 5.2, y: 3.6, name: 'EN' },
  { type: 'button', x: 23.1, y: 3.6, name: 'BOOT' },
  { type: 'sot223', x: 9.8, y: 13.6, rot: 90 },
  { type: 'qfn', x: 18.8, y: 13.0, rot: 45 },
  { type: 'sod', x: 13.9, y: 8.4 },
  { type: 'sot23', x: 20.0, y: 8.2 },
  { type: 'sot23', x: 8.2, y: 8.0, rot: 90 },
  { type: 'led', x: 8.6, y: 20.8, color: 'red', name: 'PWR' },
  { type: 'led', x: 19.7, y: 20.8, color: 'blue', name: 'LED' },
  { type: 'c0603', x: 7.6, y: 17.6, rot: 90 },
  { type: 'c0603', x: 12.0, y: 17.6, rot: 90 },
  { type: 'r0603', x: 14.0, y: 13.4, rot: 90 },
  { type: 'c0603', x: 15.6, y: 13.4, rot: 90 },
  { type: 'r0603', x: 16.8, y: 9.2 },
  { type: 'r0603', x: 16.8, y: 7.5 },
  { type: 'c0603', x: 21.4, y: 16.2, rot: 90 },
  { type: 'c0603', x: 17.4, y: 17.4 },
  { type: 'r0603', x: 20.4, y: 18.2 },
  { type: 'r0603', x: 10.8, y: 20.8, rot: 90 },
  { type: 'r0603', x: 17.5, y: 20.8, rot: 90 },
  { type: 'c0603', x: 7.4, y: 23.4 },
  { type: 'c0603', x: 20.9, y: 23.4 },
  { type: 'r0603', x: 14.15, y: 21.0 },
];

const SMD_FOOTPRINT_DIMS: Record<
  SmdSpec['type'],
  { w: number; d: number; h: number; silk?: boolean }
> = {
  usbc: { w: 9.0, d: 7.4, h: 3.2 },
  button: { w: 4.2, d: 3.2, h: 1.6 },
  sot223: { w: 6.6, d: 7.0, h: 1.7, silk: true },
  qfn: { w: 4.0, d: 4.0, h: 0.85, silk: true },
  sod: { w: 2.8, d: 1.6, h: 1.1, silk: true },
  sot23: { w: 2.9, d: 2.5, h: 1.1, silk: true },
  led: { w: 1.6, d: 0.8, h: 0.6 },
  r0603: { w: 1.6, d: 0.8, h: 0.45 },
  c0603: { w: 1.6, d: 0.8, h: 0.8 },
};

const SILK_LABELS = [
  { t: 'EN', x: 5.2, y: 6.5, s: 1.25, w: 700 },
  { t: 'BOOT', x: 23.1, y: 6.5, s: 1.25, w: 700 },
  { t: 'PWR', x: 8.6, y: 22.3, s: 0.95, w: 700 },
  { t: 'IO2', x: 19.7, y: 22.3, s: 0.95, w: 700 },
  { t: 'U1', x: 9.8, y: 17.6, s: 0.9, w: 600 },
  { t: 'U2', x: 18.8, y: 16.3, s: 0.9, w: 600 },
  { t: 'D1', x: 13.9, y: 10.0, s: 0.9, w: 600 },
];

function createSeededRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getSmdPads(spec: SmdSpec) {
  const pads: Array<{ x: number; y: number; w: number; d: number; rot: number }> = [];
  const rot = spec.rot ?? 0;
  const rad = (rot * Math.PI) / 180;
  const pushPad = (lx: number, ly: number, w: number, d: number) => {
    pads.push({
      x: spec.x + lx * Math.cos(rad) - ly * Math.sin(rad),
      y: spec.y + lx * Math.sin(rad) + ly * Math.cos(rad),
      w,
      d,
      rot,
    });
  };

  switch (spec.type) {
    case 'r0603':
    case 'c0603':
    case 'led':
      pushPad(-0.8, 0, 0.75, 0.95);
      pushPad(0.8, 0, 0.75, 0.95);
      break;
    case 'sod':
      pushPad(-1.6, 0, 0.9, 1.2);
      pushPad(1.6, 0, 0.9, 1.2);
      break;
    case 'sot23':
      pushPad(-0.95, -1.15, 0.6, 0.8);
      pushPad(0.95, -1.15, 0.6, 0.8);
      pushPad(0, 1.15, 0.6, 0.8);
      break;
    case 'sot223':
      pushPad(-2.3, -3.1, 1.0, 1.6);
      pushPad(0, -3.1, 1.0, 1.6);
      pushPad(2.3, -3.1, 1.0, 1.6);
      pushPad(0, 3.1, 3.4, 1.6);
      break;
    case 'qfn':
      for (let i = 0; i < 7; i++) {
        const t = -1.5 + i * 0.5;
        pushPad(t, -2.2, 0.25, 0.5);
        pushPad(t, 2.2, 0.25, 0.5);
        pushPad(-2.2, t, 0.5, 0.25);
        pushPad(2.2, t, 0.5, 0.25);
      }
      break;
    case 'button':
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          pushPad(sx * 2.6, sy * 1.1, 1.1, 0.8);
        }
      }
      break;
    case 'usbc':
      pushPad(-4.9, 1.6, 1.2, 2.2);
      pushPad(4.9, 1.6, 1.2, 2.2);
      pushPad(-4.9, -2.4, 1.2, 1.8);
      pushPad(4.9, -2.4, 1.2, 1.8);
      break;
  }
  return pads;
}

function buildDogleg45(
  a: [number, number],
  b: [number, number],
  firstStraight: boolean,
): Array<[number, number]> {
  const [x1, y1] = a;
  const [x2, y2] = b;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const m = Math.min(Math.abs(dx), Math.abs(dy));
  const sx = Math.sign(dx);
  const sy = Math.sign(dy);
  if (Math.abs(dx) > Math.abs(dy)) {
    const leg = Math.abs(dx) - m;
    return firstStraight ? [a, [x1 + sx * leg, y1], b] : [a, [x1 + sx * m, y1 + sy * m], b];
  }
  const leg = Math.abs(dy) - m;
  return firstStraight ? [a, [x1, y1 + sy * leg], b] : [a, [x1 + sx * m, y1 + sy * m], b];
}

function createEsp32PcbTexture(): THREE.CanvasTexture {
  const w = Math.round(BOARD_W * PX_PER_MM);
  const h = Math.round(BOARD_L * PX_PER_MM);
  const tx = (x: number) => x * PX_PER_MM;
  const ty = (y: number) => (BOARD_L - y) * PX_PER_MM;

  const tex = createCanvasTex(
    w,
    h,
    (ctx) => {
    const rng = createSeededRng(11);
    ctx.fillStyle = '#24262e';
    ctx.fillRect(0, 0, w, h);

    // Subtle radial solder mask sheen
    const grad = ctx.createRadialGradient(tx(14), ty(22), 160, tx(14), ty(24), 1360);
    grad.addColorStop(0, 'rgba(255,255,255,0.045)');
    grad.addColorStop(1, 'rgba(0,0,0,0.14)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 45-degree copper traces
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const traces: Array<Array<[number, number]>> = [];
    const pinTop = 44.6;
    const leftX = 1.45;
    const rightX = 26.85;
    for (let i = 0; i < 15; i++) {
      const py = pinTop - i * PIN_PITCH;
      const targetY = Math.min(Math.max(py, 27.5), 40) - (i % 3) * 0.4;
      traces.push(buildDogleg45([leftX + 1.2, py], [5.8 + (i % 4) * 0.3, targetY], i % 2 === 0));
      traces.push(buildDogleg45([rightX - 1.2, py], [22.5 - (i % 4) * 0.3, targetY], i % 2 === 1));
    }
    for (let k = 0; k < 46; k++) {
      const p0: [number, number] = [3.5 + rng() * 21, 1.5 + rng() * 23];
      const len = 2 + rng() * 7;
      const ang = Math.floor(rng() * 8) * (Math.PI / 4);
      const p1: [number, number] = [p0[0] + Math.cos(ang) * len, p0[1] + Math.sin(ang) * len];
      const p2: [number, number] = [p1[0] + (rng() - 0.5) * 6, p1[1] + (rng() - 0.5) * 6];
      traces.push(buildDogleg45(p0, p1, rng() > 0.5).concat(buildDogleg45(p1, p2, rng() > 0.5).slice(1)));
    }

    const strokeTrace = (pts: Array<[number, number]>) => {
      ctx.beginPath();
      pts.forEach(([x, y], idx) => {
        const cx = tx(Math.min(Math.max(x, 0.8), BOARD_W - 0.8));
        const cy = ty(Math.min(Math.max(y, 0.8), BOARD_L - 0.8));
        if (idx === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();
    };
    for (const tr of traces) {
      ctx.strokeStyle = 'rgba(10, 11, 16, 0.42)';
      ctx.lineWidth = 0.5 * PX_PER_MM;
      strokeTrace(tr);
      ctx.strokeStyle = 'rgba(74, 79, 96, 0.58)';
      ctx.lineWidth = 0.28 * PX_PER_MM;
      strokeTrace(tr);
    }

    // 60 micro-vias
    for (let v = 0; v < 60; v++) {
      const vx = 4 + rng() * 20;
      const vy = 2 + rng() * 24;
      ctx.fillStyle = '#5b5f6c';
      ctx.beginPath();
      ctx.arc(tx(vx), ty(vy), 0.36 * PX_PER_MM, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#121318';
      ctx.beginPath();
      ctx.arc(tx(vx), ty(vy), 0.15 * PX_PER_MM, 0, Math.PI * 2);
      ctx.fill();
    }

    const withRot = (
      x: number,
      y: number,
      bw: number,
      bd: number,
      rot: number,
      fn: (rx: number, ry: number, rw: number, rh: number) => void,
    ) => {
      ctx.save();
      ctx.translate(tx(x), ty(y));
      ctx.rotate((-rot * Math.PI) / 180);
      fn(-(bw * PX_PER_MM) / 2, -(bd * PX_PER_MM) / 2, bw * PX_PER_MM, bd * PX_PER_MM);
      ctx.restore();
    };

    // Component shadow footprints on PCB
    const footprints: Array<{
      x: number;
      y: number;
      w: number;
      d: number;
      h: number;
      rot: number;
      silk?: boolean;
    }> = [];
    const pads: Array<{ x: number; y: number; w: number; d: number; rot: number }> = [];
    for (const part of SMD_PARTS) {
      const fp = SMD_FOOTPRINT_DIMS[part.type];
      footprints.push({
        x: part.x,
        y: part.y,
        w: fp.w,
        d: fp.d,
        h: fp.h,
        rot: part.rot ?? 0,
        silk: fp.silk,
      });
      pads.push(...getSmdPads(part));
    }
    const headerMidY = pinTop - (14 * PIN_PITCH) / 2;
    footprints.push({ x: leftX, y: headerMidY, w: PIN_PITCH, d: 15 * PIN_PITCH, h: HEADER_H, rot: 0 });
    footprints.push({ x: rightX, y: headerMidY, w: PIN_PITCH, d: 15 * PIN_PITCH, h: HEADER_H, rot: 0 });
    footprints.push({ x: 14.15, y: 39.25, w: 18, d: 25.7, h: 3.2, rot: 0 });

    for (const fp of footprints) {
      const blurMm = Math.min(0.3 + Math.sqrt(fp.h) * 0.38, 1.6);
      const padMm = Math.min(0.1 + fp.h * 0.07, 0.8);
      const offMm = Math.min(fp.h * 0.09, 0.9);
      ctx.save();
      ctx.filter = `blur(${blurMm * PX_PER_MM}px)`;
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.32 + fp.h * 0.04, 0.6)})`;
      withRot(fp.x - offMm * 0.6, fp.y - offMm, fp.w + padMm, fp.d + padMm, fp.rot, (rx, ry, rw, rh) => {
        ctx.fillRect(rx, ry, rw, rh);
      });
      ctx.restore();
    }

    // Gold solder pads for SMDs
    for (const p of pads) {
      withRot(p.x, p.y, p.w, p.d, p.rot, (rx, ry, rw, rh) => {
        ctx.fillStyle = '#a3854c';
        ctx.fillRect(rx - 0.05 * PX_PER_MM, ry - 0.05 * PX_PER_MM, rw + 0.1 * PX_PER_MM, rh + 0.1 * PX_PER_MM);
        ctx.fillStyle = '#d4b26e';
        ctx.fillRect(rx, ry, rw, rh);
      });
    }

    // Gold circular header pads
    for (const hx of [leftX, rightX]) {
      for (let i = 0; i < 15; i++) {
        const hy = pinTop - i * PIN_PITCH;
        ctx.fillStyle = '#d4b26e';
        ctx.beginPath();
        ctx.arc(tx(hx), ty(hy), 0.95 * PX_PER_MM, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Silkscreen outlines & text
    ctx.fillStyle = '#eeefee';
    ctx.strokeStyle = '#eeefee';
    for (const fp of footprints) {
      if (fp.silk) {
        withRot(fp.x, fp.y, fp.w + 0.8, fp.d + 0.8, fp.rot, (rx, ry, rw, rh) => {
          ctx.lineWidth = 0.14 * PX_PER_MM;
          ctx.strokeRect(rx, ry, rw, rh);
        });
      }
    }

    const drawText = (
      text: string,
      x: number,
      y: number,
      sizeMm: number,
      align: CanvasTextAlign = 'center',
      weight = 700,
    ) => {
      ctx.save();
      ctx.translate(tx(x), ty(y));
      ctx.font = `${weight} ${sizeMm * PX_PER_MM}px "Barlow Semi Condensed", "Space Grotesk", sans-serif`;
      ctx.textAlign = align;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 0, 0);
      ctx.restore();
    };

    LEFT_PIN_NAMES.forEach((lbl, i) => {
      drawText(lbl, leftX + 1.75, pinTop - i * PIN_PITCH, 1.02, 'left', 700);
    });
    RIGHT_PIN_NAMES.forEach((lbl, i) => {
      drawText(lbl, rightX - 1.75, pinTop - i * PIN_PITCH, 1.02, 'right', 700);
    });

    // Silkscreen VIN / 3V3 boxes
    ctx.lineWidth = 0.15 * PX_PER_MM;
    for (const [bx, by] of [
      [leftX + 2.8, pinTop - 14 * PIN_PITCH],
      [rightX - 2.8, pinTop - 14 * PIN_PITCH],
    ]) {
      ctx.beginPath();
      ctx.roundRect(tx(bx - 1.65), ty(by + 0.85), 3.3 * PX_PER_MM, 1.7 * PX_PER_MM, 0.3 * PX_PER_MM);
      ctx.stroke();
    }

    for (const l of SILK_LABELS) {
      drawText(l.t, l.x, l.y, l.s, 'center', l.w);
    }
    drawText('ESP32 DEVKIT V1', 14.15, 25.0, 1.25, 'center', 700);
  }, 'esp32_devkit_pcb');

  tex.repeat.set(1 / BOARD_W, 1 / BOARD_L);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

function createShieldTexture(): THREE.CanvasTexture {
  return createCanvasTex(1024, 1120, (ctx, w, h) => {
    ctx.scale(2, 2);
    const sw = 512;
    const sh = 560;
    ctx.fillStyle = '#d3d2cc';
    ctx.fillRect(0, 0, sw, sh);
    for (let r = 0; r < 90; r++) {
      ctx.fillStyle = `rgba(255,255,255,${0.04 + (r % 5) * 0.015})`;
      ctx.fillRect(0, (r * sh) / 90, sw, 1.5);
    }
    ctx.strokeStyle = '#383b46';
    ctx.fillStyle = '#383b46';
    ctx.lineCap = 'round';
    ctx.lineWidth = 16;
    for (const rad of [38, 70, 102]) {
      ctx.beginPath();
      ctx.arc(150, 200, rad, -Math.PI * 0.78, -Math.PI * 0.22);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(150, 200, 15, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = '700 100px "Barlow Semi Condensed", "Space Grotesk", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText('ESP32', 236, 152);
    ctx.font = '600 46px "Barlow Semi Condensed", "Space Grotesk", sans-serif';
    ctx.fillText('WROOM-32', 240, 228);
    ctx.font = '600 30px "Barlow Semi Condensed", "Space Grotesk", sans-serif';
    ctx.fillText('Wi-Fi · BT · BLE', 60, 330);
    ctx.fillText('FCC ID: 2AC7Z-ESPWROOM32', 60, 380);
    ctx.fillText('R 211-161007', 60, 425);
    ctx.lineWidth = 5;
    ctx.strokeRect(60, 460, 64, 50);
    ctx.font = '700 30px "Barlow Semi Condensed", "Space Grotesk", sans-serif';
    ctx.fillText('CE', 70, 487);
  }, 'esp32_wroom_shield');
}

function createWroomModulePcbTexture(): THREE.CanvasTexture {
  const modW = 18;
  const modL = 25.7;
  return createCanvasTex(Math.round(modW * 24), Math.round(modL * 24), (ctx, w, h) => {
    ctx.fillStyle = '#2c3140';
    ctx.fillRect(0, 0, w, h);

    // Castellated gold pads on left, right, bottom
    ctx.fillStyle = '#d4b26e';
    for (let r = 0; r < 14; r++) {
      const py = h - (1.2 + r * 1.27) * 24;
      ctx.fillRect(0, py - 0.35 * 24, 21.6, 0.7 * 24);
      ctx.fillRect(w - 21.6, py - 0.35 * 24, 21.6, 0.7 * 24);
    }
    for (let t = 0; t < 10; t++) {
      ctx.fillRect((3.3 + t * 1.27) * 24 - 0.35 * 24, h - 21.6, 0.7 * 24, 21.6);
    }

    // Exposed copper PCB meander antenna
    ctx.strokeStyle = '#d4b26e';
    ctx.lineWidth = 0.55 * 24;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const yTop = 21.6;
    const yBot = 5.4 * 24;
    ctx.moveTo(43.2, 6.6 * 24);
    ctx.lineTo(43.2, yTop);
    let curX = 43.2;
    let flip = true;
    while (curX < w - 81.6) {
      ctx.lineTo(curX + 1.6 * 24, flip ? yTop : yBot);
      curX += 1.6 * 24;
      ctx.lineTo(curX, flip ? yBot : yTop);
      flip = !flip;
    }
    ctx.stroke();
    ctx.fillRect(1.2 * 24, 6.3 * 24, 2.2 * 24, 0.8 * 24);
  }, 'esp32_wroom_pcb');
}

function buildUsbCReceptacle(
  metalMat: THREE.Material,
  holeMat: THREE.Material,
  tongueMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const g = new THREE.Group();
  const h = 3.26;
  const makeStadium = (w: number, sh: number) => {
    const r = sh / 2;
    const s = new THREE.Shape();
    s.moveTo(-w / 2 + r, -r);
    s.lineTo(w / 2 - r, -r);
    s.absarc(w / 2 - r, 0, r, -Math.PI / 2, Math.PI / 2, false);
    s.lineTo(-w / 2 + r, r);
    s.absarc(-w / 2 + r, 0, r, Math.PI / 2, Math.PI * 1.5, false);
    return s;
  };
  const shellGeo = new THREE.ExtrudeGeometry(makeStadium(8.94, h), {
    depth: 7.4,
    bevelEnabled: false,
    curveSegments: 20,
  });
  shellGeo.translate(0, h / 2, -3.7);
  const shell = new THREE.Mesh(shellGeo, metalMat);
  shell.castShadow = true;

  const mouthGeo = new THREE.ShapeGeometry(makeStadium(8.24, 2.56), 20);
  const mouth = new THREE.Mesh(mouthGeo, holeMat);
  mouth.position.set(0, h / 2, 3.71);

  const tongue = makeBox(6.4, 0.66, 0.3, tongueMat, 0, h / 2 - 0.33, 3.72);
  const wingL = makeBox(0.5, 1.6, 1.8, metalMat, -4.67, 0, -1.2);
  const wingR = makeBox(0.5, 1.6, 1.8, metalMat, 4.67, 0, -1.2);

  g.add(shell, mouth, tongue, wingL, wingR);
  disposables.push(shellGeo, mouthGeo, tongue.geometry, wingL.geometry, wingR.geometry);
  return g;
}

export interface Esp32SubpartHandle {
  id: Esp32SubpartId;
  group: THREE.Group;
  baseY: number;
  anchorHeight: number;
}

export interface Esp32BoardHandles {
  group: THREE.Group;
  gpio2LedMat: THREE.MeshStandardMaterial;
  powerLedMat: THREE.MeshStandardMaterial;
  subparts: Partial<Record<Esp32SubpartId, Esp32SubpartHandle>>;
  buttonPlungers: Partial<Record<'__esp32_en__' | '__esp32_boot__', { mesh: THREE.Mesh; restY: number }>>;
  dispose: () => void;
}

export function buildEsp32BoardGroup(): Esp32BoardHandles {
  const group = new THREE.Group();
  group.name = 'ESP32_DevKit_V1';
  const disposables: Array<{ dispose: () => void }> = [];
  const buttonPlungers: Esp32BoardHandles['buttonPlungers'] = {};

  // Anchor child translated so (xBoard 0..28.3, yBoard 0..51.5) maps cleanly around center (0, 0, 0)
  const boardOrigin = new THREE.Group();
  boardOrigin.position.set(-BOARD_W / 2, 0, BOARD_L / 2);
  group.add(boardOrigin);

  const placeOnBoard = (
    obj: THREE.Object3D,
    bx: number,
    by: number,
    bh = PCB_T,
    rotDeg = 0,
  ) => {
    obj.position.set(bx, bh, -by);
    obj.rotation.y = (rotDeg * Math.PI) / 180;
    boardOrigin.add(obj);
  };

  // Materials matching CAD palette
  const pcbTex = createEsp32PcbTexture();
  const shieldTex = createShieldTexture();
  const modulePcbTex = createWroomModulePcbTexture();
  disposables.push(pcbTex, shieldTex, modulePcbTex);

  const matTopPcb = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.7, metalness: 0.05 });
  const matEdge = new THREE.MeshStandardMaterial({ color: '#2b2d35', roughness: 0.7 });
  const matHeader = new THREE.MeshStandardMaterial({ color: '#1f2129', roughness: 0.55 });
  const matHole = new THREE.MeshStandardMaterial({ color: '#0d0f15', roughness: 0.9 });
  const matPin = new THREE.MeshStandardMaterial({ color: '#dcbf74', roughness: 0.28, metalness: 0.72 });
  const matMetal = new THREE.MeshStandardMaterial({ color: '#e9e6df', roughness: 0.32, metalness: 0.6 });
  const matChip = new THREE.MeshStandardMaterial({ color: '#2a2d38', roughness: 0.45 });
  const matShieldSide = new THREE.MeshStandardMaterial({ color: '#c8c7c0', roughness: 0.38, metalness: 0.45 });
  const matShieldTop = new THREE.MeshStandardMaterial({ map: shieldTex, roughness: 0.48, metalness: 0.14 });
  const matModSide = new THREE.MeshStandardMaterial({ color: '#2c3140', roughness: 0.6 });
  const matModTop = new THREE.MeshStandardMaterial({ map: modulePcbTex, roughness: 0.55, metalness: 0.1 });
  const matTan = new THREE.MeshStandardMaterial({ color: '#d6b98c', roughness: 0.5, metalness: 0.2 });
  const matRes = new THREE.MeshStandardMaterial({ color: '#25272f', roughness: 0.5 });
  const matLedBase = new THREE.MeshStandardMaterial({ color: '#f3eee4', roughness: 0.6 });
  const matBtnBody = new THREE.MeshStandardMaterial({ color: '#e8e5de', roughness: 0.5, metalness: 0.2 });
  const matBtnCap = new THREE.MeshStandardMaterial({ color: '#25272f', roughness: 0.5 });
  const matStripe = new THREE.MeshStandardMaterial({ color: '#cfd2d6', roughness: 0.5 });

  disposables.push(
    matTopPcb, matEdge, matHeader, matHole, matPin, matMetal, matChip,
    matShieldSide, matShieldTop, matModSide, matModTop, matTan, matRes,
    matLedBase, matBtnBody, matBtnCap, matStripe,
  );

  // 1. Rounded-corner PCB Substrate (0..1.6mm Y)
  const pcbGeo = new THREE.ExtrudeGeometry(
    makeRoundedRectShape(BOARD_W, BOARD_L, 1.4, BOARD_W / 2, BOARD_L / 2),
    { depth: PCB_T, bevelEnabled: false, curveSegments: 16 },
  );
  pcbGeo.rotateX(-Math.PI / 2);
  const pcbMesh = new THREE.Mesh(pcbGeo, [matTopPcb, matEdge]);
  pcbMesh.castShadow = true;
  pcbMesh.receiveShadow = true;
  pcbMesh.userData.isBarePcb = true;
  boardOrigin.add(pcbMesh);
  disposables.push(pcbGeo);

  // 2. Segmented Pin Header Strips + 30 Pointed Square Gold Pins via InstancedMesh (2 draw calls)
  const pinTopY = 44.6;
  const headerLen = 15 * PIN_PITCH;
  const headerCenterY = pinTopY - (14 * PIN_PITCH) / 2;

  for (const hx of [1.45, 26.85]) {
    const stripGroup = new THREE.Group();
    const block = makeBox(PIN_PITCH - 0.06, HEADER_H, headerLen - 0.06, matHeader);
    stripGroup.add(block);
    disposables.push(block.geometry);

    const notchParts: THREE.BufferGeometry[] = [];
    for (let i = 1; i < 15; i++) {
      const ng = new THREE.BoxGeometry(PIN_PITCH + 0.02, 0.5, 0.14);
      ng.translate(0, HEADER_H - 0.2, -headerLen / 2 + i * PIN_PITCH);
      notchParts.push(ng.toNonIndexed());
      ng.dispose();
    }
    const mergedNotches = mergeGeometries(notchParts);
    notchParts.forEach((g) => g.dispose());
    if (mergedNotches) {
      stripGroup.add(new THREE.Mesh(mergedNotches, matHole));
      disposables.push(mergedNotches);
    }

    placeOnBoard(stripGroup, hx, headerCenterY, PCB_T);
  }

  // Unit top pin (shaft + pyramidal tip) and bottom solder tail instanced across all 30 ESP32 pins
  const topShaftUnit = new THREE.BoxGeometry(0.64, 5.6, 0.64);
  topShaftUnit.translate(0, 2.8, 0);
  const topTipUnit = new THREE.ConeGeometry(0.45, 0.5, 4, 1);
  topTipUnit.rotateY(Math.PI / 4);
  topTipUnit.translate(0, 5.85, 0);
  const unitTopPinGeo = mergeGeometries([topShaftUnit.toNonIndexed(), topTipUnit.toNonIndexed()]);
  topShaftUnit.dispose();
  topTipUnit.dispose();

  const botShaftUnit = new THREE.BoxGeometry(0.6, 3.0, 0.6);
  botShaftUnit.translate(0, -1.5, 0);
  const botTipUnit = new THREE.ConeGeometry(0.42, 0.45, 4, 1);
  botTipUnit.rotateX(Math.PI);
  botTipUnit.rotateY(Math.PI / 4);
  botTipUnit.translate(0, -3.22, 0);
  const unitBotPinGeo = mergeGeometries([botShaftUnit.toNonIndexed(), botTipUnit.toNonIndexed()]);
  botShaftUnit.dispose();
  botTipUnit.dispose();

  const topPinsInstanced = new THREE.InstancedMesh(unitTopPinGeo, matPin, ESP32_PINS.length);
  topPinsInstanced.castShadow = true;
  const botPinsInstanced = new THREE.InstancedMesh(unitBotPinGeo, matPin, ESP32_PINS.length);
  botPinsInstanced.castShadow = true;

  const pinDummy = new THREE.Object3D();
  ESP32_PINS.forEach((p, idx) => {
    pinDummy.position.set(p.xMm, PCB_T + HEADER_H, p.zMm);
    pinDummy.rotation.set(0, 0, 0);
    pinDummy.updateMatrix();
    topPinsInstanced.setMatrixAt(idx, pinDummy.matrix);

    pinDummy.position.set(p.xMm, 0, p.zMm);
    pinDummy.updateMatrix();
    botPinsInstanced.setMatrixAt(idx, pinDummy.matrix);
  });
  topPinsInstanced.instanceMatrix.needsUpdate = true;
  topPinsInstanced.computeBoundingSphere();
  botPinsInstanced.instanceMatrix.needsUpdate = true;
  botPinsInstanced.computeBoundingSphere();
  group.add(topPinsInstanced, botPinsInstanced);
  disposables.push(unitTopPinGeo, unitBotPinGeo);

  // Tight non-overlapping cylindrical pin colliders centered on top pins (2.24mm dia < 2.54mm pitch)
  const hitGeo = new THREE.CylinderGeometry(1.12, 1.12, 6.0, 10);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  disposables.push(hitGeo, hitMat);
  for (const p of ESP32_PINS) {
    const hit = new THREE.Mesh(hitGeo, hitMat);
    hit.position.set(p.xMm, PCB_T + HEADER_H + 2.7, p.zMm);
    hit.userData.esp32PinLabel = p.label;
    hit.userData.esp32PinSide = p.side;
    group.add(hit);
  }

  const subparts: Partial<Record<Esp32SubpartId, Esp32SubpartHandle>> = {};
  const registerSubpart = (
    id: Esp32SubpartId,
    targetGroup: THREE.Group,
    anchorHeight: number,
    pickPadSize?: [number, number, number],
  ) => {
    if (pickPadSize) {
      const padGeo = new THREE.BoxGeometry(pickPadSize[0], pickPadSize[1], pickPadSize[2]);
      const pad = new THREE.Mesh(padGeo, hitMat);
      pad.position.y = pickPadSize[1] / 2;
      targetGroup.add(pad);
      disposables.push(padGeo);
    }
    targetGroup.userData.esp32SubpartId = id;
    targetGroup.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.userData.esp32SubpartId = id;
      }
    });
    subparts[id] = {
      id,
      group: targetGroup,
      baseY: PCB_T,
      anchorHeight,
    };
  };

  // 3. ESP-WROOM-32 Module PCB + Brushed RF Shield
  const modGroup = new THREE.Group();
  const modL = 25.7;
  const modGeo = new THREE.BoxGeometry(18, 0.8, modL);
  const modMesh = new THREE.Mesh(modGeo, [
    matModSide, matModSide, matModTop, matModSide, matModSide, matModSide,
  ]);
  modMesh.position.y = 0.4;
  modMesh.castShadow = true;
  modMesh.receiveShadow = true;

  const shieldL = 18.2;
  const shieldZ = modL / 2 - 0.9 - shieldL / 2;
  const shieldGeo = new THREE.BoxGeometry(15.8, 2.4, shieldL);
  const shieldMesh = new THREE.Mesh(shieldGeo, [
    matShieldSide, matShieldSide, matShieldTop, matShieldSide, matShieldSide, matShieldSide,
  ]);
  shieldMesh.position.set(0, 2.0, shieldZ);
  shieldMesh.castShadow = true;
  modGroup.add(modMesh, shieldMesh);
  placeOnBoard(modGroup, 14.15, 39.25, PCB_T);
  registerSubpart('wroom_module', modGroup, 4.2);
  disposables.push(modGeo, shieldGeo);

  // 4. SMD Components & Onboard LEDs
  const powerLedMat = new THREE.MeshStandardMaterial({
    color: '#ec5a4b',
    emissive: '#ec5a4b',
    emissiveIntensity: 1.35,
    roughness: 0.25,
  });
  const gpio2LedMat = new THREE.MeshStandardMaterial({
    color: '#6fa8f0',
    emissive: '#4f9dff',
    emissiveIntensity: 0.08,
    roughness: 0.25,
  });
  disposables.push(powerLedMat, gpio2LedMat);

  let sot23Idx = 0;
  let capIdx = 0;
  let resIdx = 0;

  for (const spec of SMD_PARTS) {
    const sg = new THREE.Group();
    if (spec.type === 'usbc') {
      sg.add(buildUsbCReceptacle(matMetal, matHole, matChip, disposables));
    } else if (spec.type === 'button') {
      const btnKey = spec.name === 'EN' ? '__esp32_en__' : '__esp32_boot__';
      const b1 = makeBox(4.2, 1.1, 3.2, matBtnBody);
      const b2 = makeBox(3.9, 0.12, 2.9, matMetal, 0, 1.1, 0);
      const b3 = makeBox(1.8, 0.55, 1.2, matBtnCap, 0, 1.2, 0);
      b1.userData.interactiveButtonId = btnKey;
      b2.userData.interactiveButtonId = btnKey;
      b3.userData.interactiveButtonId = btnKey;
      b3.userData.isTactilePlunger = true;
      buttonPlungers[btnKey] = { mesh: b3, restY: 1.2 };
      sg.add(b1, b2, b3);
      disposables.push(b1.geometry, b2.geometry, b3.geometry);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const leg = makeBox(0.8, 0.3, 0.6, matMetal, sx * 2.5, 0, sz * 1.1);
          sg.add(leg);
          disposables.push(leg.geometry);
        }
      }
    } else if (spec.type === 'sot223') {
      const body = makeBox(6.5, 1.6, 3.5, matChip, 0, 0.1, 0);
      const tab = makeBox(3.0, 0.25, 1.7, matPin, 0, 0, -2.6);
      sg.add(body, tab);
      disposables.push(body.geometry, tab.geometry);
      for (const lx of [-2.3, 0, 2.3]) {
        const l1 = makeBox(0.7, 0.25, 1.8, matPin, lx, 0, 2.5);
        const l2 = makeBox(0.7, 0.6, 0.25, matPin, lx, 0.2, 1.75);
        sg.add(l1, l2);
        disposables.push(l1.geometry, l2.geometry);
      }
    } else if (spec.type === 'sot23') {
      const body = makeBox(2.9, 1.0, 1.4, matChip, 0, 0.22, 0);
      sg.add(body);
      disposables.push(body.geometry);
      for (const [lx, lz, side] of [
        [-0.95, 1.02, 1],
        [0.95, 1.02, 1],
        [0, -1.02, -1],
      ] as const) {
        const foot = makeBox(0.45, 0.14, 0.62, matMetal, lx, 0.04, lz);
        const bend = makeBox(0.42, 0.42, 0.22, matMetal, lx, 0.16, lz - side * 0.28);
        const pad = makeBox(0.62, 0.06, 0.8, matPin, lx, 0, lz + side * 0.06);
        sg.add(foot, bend, pad);
        disposables.push(foot.geometry, bend.geometry, pad.geometry);
      }
    } else if (spec.type === 'qfn') {
      const body = makeBox(4.0, 0.85, 4.0, matChip, 0, 0.06, 0);
      const dotGeo = new THREE.CircleGeometry(0.3, 14);
      const dot = new THREE.Mesh(dotGeo, matHole);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(-1.3, 0.92, 1.3);
      sg.add(body, dot);
      disposables.push(body.geometry, dotGeo);
      for (let i = -3; i <= 3; i++) {
        const o = i * 0.5;
        const pN = makeBox(0.24, 0.14, 0.36, matMetal, o, 0.02, -2.06);
        const pS = makeBox(0.24, 0.14, 0.36, matMetal, o, 0.02, 2.06);
        const pW = makeBox(0.36, 0.14, 0.24, matMetal, -2.06, 0.02, o);
        const pE = makeBox(0.36, 0.14, 0.24, matMetal, 2.06, 0.02, o);
        sg.add(pN, pS, pW, pE);
        disposables.push(pN.geometry, pS.geometry, pW.geometry, pE.geometry);
      }
    } else if (spec.type === 'sod') {
      const body = makeBox(2.6, 1.0, 1.5, matChip, 0, 0.06, 0);
      const band = makeBox(0.4, 0.04, 1.52, matStripe, -0.9, 1.06, 0);
      const capL = makeBox(0.36, 0.72, 1.15, matMetal, -1.42, 0.02, 0);
      const capR = makeBox(0.36, 0.72, 1.15, matMetal, 1.42, 0.02, 0);
      sg.add(body, band, capL, capR);
      disposables.push(body.geometry, band.geometry, capL.geometry, capR.geometry);
    } else if (spec.type === 'r0603' || spec.type === 'c0603') {
      const h = spec.type === 'r0603' ? 0.45 : 0.8;
      const body = makeBox(1.0, h, 0.8, spec.type === 'r0603' ? matRes : matTan);
      const cL = makeBox(0.32, h + 0.02, 0.82, matPin, -0.66, 0, 0);
      const cR = makeBox(0.32, h + 0.02, 0.82, matPin, 0.66, 0, 0);
      sg.add(body, cL, cR);
      disposables.push(body.geometry, cL.geometry, cR.geometry);
    } else if (spec.type === 'led') {
      const base = makeBox(1.6, 0.3, 0.8, matLedBase);
      const isPwr = spec.name === 'PWR';
      const lens = makeBox(1.2, 0.34, 0.72, isPwr ? powerLedMat : gpio2LedMat, 0, 0.3, 0);
      const halo = createHaloSprite(isPwr ? '#ff5a46' : '#4f9dff', 9.0, isPwr ? 0.32 : 0);
      halo.position.y = 1.4;
      if (!isPwr) {
        gpio2LedMat.userData.halo = halo;
      }
      sg.add(base, lens, halo);
      disposables.push(base.geometry, lens.geometry, halo.material);
    }
    placeOnBoard(sg, spec.x, spec.y, PCB_T, spec.rot ?? 0);

    // Register EVERY single SMD part on the board with tight physical pick bounds (no overhang onto bare PCB!)
    if (spec.type === 'usbc') {
      registerSubpart('usb_c', sg, 3.8);
    } else if (spec.type === 'button' && spec.name === 'EN') {
      registerSubpart('btn_en', sg, 2.2, [4.6, 1.8, 3.6]);
    } else if (spec.type === 'button' && spec.name === 'BOOT') {
      registerSubpart('btn_boot', sg, 2.2, [4.6, 1.8, 3.6]);
    } else if (spec.type === 'sot223') {
      registerSubpart('ams1117', sg, 2.4, [6.6, 1.75, 5.6]);
    } else if (spec.type === 'qfn') {
      registerSubpart('cp2102', sg, 1.8, [4.1, 0.95, 4.1]);
    } else if (spec.type === 'sod') {
      registerSubpart('diode_d1', sg, 1.8, [2.7, 1.1, 1.6]);
    } else if (spec.type === 'sot23') {
      sot23Idx++;
      const qId: Esp32SubpartId = sot23Idx === 1 ? 'q1_transistor' : 'q2_transistor';
      registerSubpart(qId, sg, 1.8, [2.9, 1.15, 2.3]);
    } else if (spec.type === 'c0603') {
      capIdx++;
      const cId = `smd_cap_${Math.min(7, capIdx)}` as Esp32SubpartId;
      registerSubpart(cId, sg, 1.6, [1.75, 0.85, 0.95]);
    } else if (spec.type === 'r0603') {
      resIdx++;
      const rId = `smd_res_${Math.min(7, resIdx)}` as Esp32SubpartId;
      registerSubpart(rId, sg, 1.6, [1.75, 0.65, 0.95]);
    } else if (spec.type === 'led' && spec.name === 'PWR') {
      registerSubpart('led_pwr', sg, 1.8, [1.8, 0.85, 1.0]);
    } else if (spec.type === 'led' && spec.name === 'LED') {
      registerSubpart('led_gpio2', sg, 1.8, [1.8, 0.85, 1.0]);
    }
  }

  return {
    group,
    gpio2LedMat,
    powerLedMat,
    subparts,
    buttonPlungers,
    dispose: () => {
      disposables.forEach((d) => {
        if (!isSharedAsset(d)) d.dispose();
      });
    },
  };
}

// ---------------------------------------------------------------------------
// 400-Point Breadboard + High-Detail 15 Hardware Components
// ---------------------------------------------------------------------------

export interface ComponentVisualHandle {
  group: THREE.Group;
  pinOffsets: Record<string, THREE.Vector3>;
  pinNormals?: Record<string, THREE.Vector3>;
  subparts?: Record<string, BoardSubpartHandle>;
  buttonPlungers?: BoardButtonPlungerHandle[];
  updateVisual: (params: {
    digitalVal?: number;
    pwmDuty?: number;
    servoAngle?: number;
    neopixelColors?: string[];
    oledCommands?: OledCommand[];
    lcdLines?: [string, string];
    potValue?: number;
    buttonPressed?: boolean;
    motionDetected?: boolean;
    radarDetected?: boolean;
    pumpFlow?: number;
    waterLevelPct?: number;
    inflowActive?: boolean;
    drainActive?: boolean;
    overflowActive?: boolean;
    armBaseAngle?: number;
    armGripAngle?: number;
    toneFreq?: number;
    sdActive?: boolean;
    lightLux?: number;
    chargeActive?: boolean;
    showInteractionZone?: boolean;
    distanceCm?: number;
  }) => void;
  tickVisual?: (dt: number, elapsedSec: number) => void;
  setPumpTarget?: (
    targetInCompLocal: THREE.Vector3 | null,
    waterSurfaceLocalY?: number,
    tankRimTopLocalY?: number,
  ) => void;
  dispose: () => void;
}

interface PulsingSignalWavesHandle {
  group: THREE.Group;
  setState: (visible: boolean, active: boolean) => void;
  tick: (dt: number) => void;
  disposables: Array<{ dispose: () => void }>;
}

function createPulsingSignalWaves(opts: {
  colorIdle: string;
  colorActive: string;
  startY: number;
  travelMm: number;
  minRadius: number;
  maxRadius: number;
  offsetX?: number;
  offsetZ?: number;
  waveCount?: number;
}): PulsingSignalWavesHandle {
  const count = opts.waveCount ?? 3;
  const waveGroup = new THREE.Group();
  waveGroup.visible = false;
  const ox = opts.offsetX ?? 0;
  const oz = opts.offsetZ ?? 0;

  // Shared thin torus ring on layer 1 (zero CAD ink outline, zero per-frame allocations; crisp Wi-Fi/radar ripple from any 3D angle)
  const ringGeo = new THREE.TorusGeometry(1.0, 0.036, 8, 36);
  const rings: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; phaseOffset: number }> = [];
  const disposables: Array<{ dispose: () => void }> = [ringGeo];

  for (let i = 0; i < count; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: opts.colorIdle,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(ringGeo, mat);
    mesh.layers.set(1);
    mesh.rotation.x = Math.PI / 2;
    mesh.renderOrder = 5;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    waveGroup.add(mesh);
    rings.push({ mesh, mat, phaseOffset: i / count });
    disposables.push(mat);
  }

  let phase = 0.12;
  let isActive = false;

  const applyPositions = () => {
    const peakOpacity = isActive ? 0.72 : 0.48;
    const colorHex = isActive ? opts.colorActive : opts.colorIdle;
    for (let i = 0; i < rings.length; i++) {
      const rObj = rings[i];
      const t = (phase + rObj.phaseOffset) % 1;
      const y = opts.startY + t * opts.travelMm;
      const radius = opts.minRadius + (opts.maxRadius - opts.minRadius) * Math.pow(t, 0.85);
      const thicknessScale = Math.min(1.5, 0.55 + radius * 0.045);
      rObj.mesh.position.set(ox, y, oz);
      rObj.mesh.scale.set(radius, radius, thicknessScale);
      rObj.mat.color.set(colorHex);
      rObj.mat.opacity = Math.sin(t * Math.PI) * peakOpacity;
    }
  };

  applyPositions();

  return {
    group: waveGroup,
    setState: (visible: boolean, active: boolean) => {
      waveGroup.visible = visible;
      isActive = active;
      if (visible) {
        applyPositions();
      }
    },
    tick: (dt: number) => {
      if (!waveGroup.visible) return;
      const speed = isActive ? 1.05 : 0.62;
      phase = (phase + Math.max(0.001, dt) * speed) % 1;
      applyPositions();
    },
    disposables,
  };
}

function drawSocketHoleGraphic(ctx: CanvasRenderingContext2D, cx: number, cy: number, pxPerMm: number) {
  ctx.fillStyle = '#e1d7c4';
  ctx.fillRect(cx - 0.72 * pxPerMm, cy - 0.72 * pxPerMm, 1.44 * pxPerMm, 1.44 * pxPerMm);
  ctx.fillStyle = '#3b3d47';
  ctx.fillRect(cx - 0.48 * pxPerMm, cy - 0.48 * pxPerMm, 0.96 * pxPerMm, 0.96 * pxPerMm);
}

function createBreadboardTopTexture(): THREE.CanvasTexture {
  const wMm = 54.5;
  const lMm = 82.0;
  const scale = 16;
  return createCanvasTex(Math.round(wMm * scale), Math.round(lMm * scale), (ctx, cw, ch) => {
    ctx.fillStyle = '#f5efe3';
    ctx.fillRect(0, 0, cw, ch);

    const tx = (xMm: number) => (wMm / 2 + xMm) * scale;
    const ty = (zMm: number) => (lMm / 2 + zMm) * scale;

    // Power rail stripes (+ red, - blue)
    for (const [rx, bx] of [
      [-23.9, -18.5],
      [23.9, 18.5],
    ]) {
      ctx.fillStyle = '#d6574a';
      ctx.fillRect(tx(rx) - 3, ty(-37.5), 6, 75 * scale);
      ctx.fillStyle = '#3d6fc4';
      ctx.fillRect(tx(bx) - 3, ty(-37.5), 6, 75 * scale);
    }

    // Center DIP channel
    ctx.fillStyle = '#e5dccb';
    ctx.fillRect(tx(-1.6), 12, 3.2 * scale, ch - 24);

    // Draw beveled square sockets & labels
    const colsX = [
      -22.5, -20.0,
      -13.5, -11.0, -8.5, -6.0, -3.5,
      3.5, 6.0, 8.5, 11.0, 13.5,
      20.0, 22.5,
    ];
    for (let r = 0; r < 30; r++) {
      const zMm = -36.8 + r * 2.54;
      for (const xMm of colsX) {
        drawSocketHoleGraphic(ctx, tx(xMm), ty(zMm), scale);
      }
    }

    ctx.fillStyle = '#7a7164';
    ctx.font = `700 ${Math.round(1.35 * scale)}px "Barlow Semi Condensed", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const colLetters: Array<[number, string]> = [
      [-13.5, 'a'], [-11.0, 'b'], [-8.5, 'c'], [-6.0, 'd'], [-3.5, 'e'],
      [3.5, 'f'], [6.0, 'g'], [8.5, 'h'], [11.0, 'i'], [13.5, 'j'],
    ];
    for (const [xMm, chLbl] of colLetters) {
      ctx.fillText(chLbl, tx(xMm), ty(-39.6));
      ctx.fillText(chLbl, tx(xMm), ty(39.6));
    }

    for (let r = 1; r <= 30; r++) {
      if (r === 1 || r % 5 === 0) {
        const zMm = -36.8 + (r - 1) * 2.54;
        ctx.fillText(String(r), tx(-16.1), ty(zMm));
        ctx.fillText(String(r), tx(16.1), ty(zMm));
      }
    }

    // + and - power rail symbols
    ctx.font = `700 ${Math.round(1.8 * scale)}px sans-serif`;
    for (const [px, mx] of [
      [-22.5, -20.0],
      [22.5, 20.0],
    ]) {
      ctx.fillStyle = '#d6574a';
      ctx.fillText('+', tx(px), ty(-39.5));
      ctx.fillText('+', tx(px), ty(39.5));
      ctx.fillStyle = '#3d6fc4';
      ctx.fillText('−', tx(mx), ty(-39.5));
      ctx.fillText('−', tx(mx), ty(39.5));
    }
  }, 'breadboard_400_top');
}

interface SharedCompAssets {
  sharedMaleHitGeo: THREE.CylinderGeometry;
  sharedFlushHitGeo: THREE.CylinderGeometry;
  sharedHitMat: THREE.MeshBasicMaterial;
  sharedPadGeo: THREE.CylinderGeometry;
  sharedPadMat: THREE.MeshStandardMaterial;
  headerPlasticMat: THREE.MeshStandardMaterial;
  headerGrooveMat: THREE.MeshStandardMaterial;
  goldPinMat: THREE.MeshStandardMaterial;
  sharedHeaderBlockGeo: THREE.BoxGeometry;
  sharedHeaderGrooveGeo: THREE.BoxGeometry;
  sharedGoldPinGeo: THREE.BufferGeometry;
  smdPkgMat: THREE.MeshStandardMaterial;
  smdResMat: THREE.MeshStandardMaterial;
  smdCapMat: THREE.MeshStandardMaterial;
  silverLeadMat: THREE.MeshStandardMaterial;
}

let cachedSharedCompAssets: SharedCompAssets | null = null;
function getSharedCompAssets(): SharedCompAssets {
  if (cachedSharedCompAssets) return cachedSharedCompAssets;
  const sharedMaleHitGeo = markSharedAsset(new THREE.CylinderGeometry(1.12, 1.12, 6.2, 10));
  const sharedFlushHitGeo = markSharedAsset(new THREE.CylinderGeometry(1.12, 1.12, 2.6, 10));
  const sharedHitMat = markSharedAsset(new THREE.MeshBasicMaterial({ visible: false }));
  const sharedPadGeo = markSharedAsset(new THREE.CylinderGeometry(0.78, 0.78, 0.24, 14));
  const sharedPadMat = markSharedAsset(
    new THREE.MeshStandardMaterial({
      color: '#d9b56a',
      metalness: 0.78,
      roughness: 0.24,
    }),
  );
  const headerPlasticMat = markSharedAsset(
    new THREE.MeshStandardMaterial({
      color: '#1f232b',
      roughness: 0.62,
      metalness: 0.04,
    }),
  );
  const headerGrooveMat = markSharedAsset(
    new THREE.MeshStandardMaterial({
      color: '#0b0d12',
      roughness: 0.9,
      metalness: 0.02,
    }),
  );
  const goldPinMat = markSharedAsset(
    new THREE.MeshStandardMaterial({
      color: '#e0be6d',
      metalness: 0.88,
      roughness: 0.18,
    }),
  );
  const sharedHeaderBlockGeo = markSharedAsset(new THREE.BoxGeometry(2.44, 2.5, 2.44));
  const sharedHeaderGrooveGeo = markSharedAsset(new THREE.BoxGeometry(2.48, 0.36, 0.14));

  const pinShaftUnit = new THREE.BoxGeometry(0.64, 5.4, 0.64);
  pinShaftUnit.translate(0, 5.2, 0);
  const pinTipUnit = new THREE.ConeGeometry(0.45, 0.48, 4, 1);
  pinTipUnit.rotateY(Math.PI / 4);
  pinTipUnit.translate(0, 8.14, 0);
  const mergedPin = mergeGeometries([pinShaftUnit.toNonIndexed(), pinTipUnit.toNonIndexed()]);
  pinShaftUnit.dispose();
  pinTipUnit.dispose();
  const sharedGoldPinGeo = markSharedAsset(mergedPin ?? new THREE.BoxGeometry(0.64, 5.8, 0.64));
  if (!mergedPin) sharedGoldPinGeo.translate(0, 5.4, 0);

  const smdPkgMat = markSharedAsset(new THREE.MeshStandardMaterial({ color: '#1d2028', roughness: 0.45 }));
  const smdResMat = markSharedAsset(new THREE.MeshStandardMaterial({ color: '#2b323d', roughness: 0.5 }));
  const smdCapMat = markSharedAsset(new THREE.MeshStandardMaterial({ color: '#c48d54', roughness: 0.45 }));
  const silverLeadMat = markSharedAsset(
    new THREE.MeshStandardMaterial({
      color: '#d4d6dc',
      metalness: 0.82,
      roughness: 0.24,
    }),
  );

  cachedSharedCompAssets = {
    sharedMaleHitGeo,
    sharedFlushHitGeo,
    sharedHitMat,
    sharedPadGeo,
    sharedPadMat,
    headerPlasticMat,
    headerGrooveMat,
    goldPinMat,
    sharedHeaderBlockGeo,
    sharedHeaderGrooveGeo,
    sharedGoldPinGeo,
    smdPkgMat,
    smdResMat,
    smdCapMat,
    silverLeadMat,
  };
  return cachedSharedCompAssets;
}

function buildInlineResistor(disposables: Array<{ dispose: () => void }>): THREE.Group {
  const g = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: '#e6cfa4', roughness: 0.55 });
  const profile = [
    [0, -3.6], [0.75, -3.55], [1.25, -3.2], [1.3, -2.1], [1.08, -1.5],
    [1.08, 1.5], [1.3, 2.1], [1.25, 3.2], [0.75, 3.55], [0, 3.6],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const bodyGeo = new THREE.LatheGeometry(profile, 28);
  const body = new THREE.Mesh(bodyGeo, bodyMat);
  body.rotation.z = Math.PI / 2;
  body.castShadow = true;
  g.add(body);
  disposables.push(bodyGeo, bodyMat);

  const bandSpecs: Array<{ x: number; r: number; col: string }> = [
    { x: -2.0, r: 1.33, col: '#d0412f' }, // Red (2)
    { x: -1.0, r: 1.12, col: '#d0412f' }, // Red (2)
    { x: 0.0, r: 1.12, col: '#7a4a2a' },  // Brown (x10)
    { x: 1.9, r: 1.33, col: '#c9a54a' },  // Gold (5%)
  ];
  for (const b of bandSpecs) {
    const bg = new THREE.CylinderGeometry(b.r, b.r, 0.48, 24, 1, true);
    const bm = new THREE.MeshStandardMaterial({ color: b.col, roughness: 0.45 });
    const ring = new THREE.Mesh(bg, bm);
    ring.rotation.z = Math.PI / 2;
    ring.position.x = b.x;
    g.add(ring);
    disposables.push(bg, bm);
  }
  return g;
}

export function buildComponentVisual(
  comp: PlacedComponent,
  onAsyncLoaded?: () => void,
): ComponentVisualHandle {
  if (isMcuBoardType(comp.type)) {
    return buildMcuBoardVisual(comp);
  }

  if (comp.type === 'cad_glb') {
    const group = new THREE.Group();
    group.name = `COMP_${comp.id}`;
    const disposables: Array<{ dispose: () => void }> = [];
    const pinOffsets: Record<string, THREE.Vector3> = {};
    const pinNormals: Record<string, THREE.Vector3> = {};
    const asset = getGlbAssetById(comp.cadAssetId);
    const fp = getComponentFootprintMm(comp);

    // Immediate crisp placeholder box until Draco GLB resolves (also acts as SSR/Node test geometry)
    const phGeo = new THREE.BoxGeometry(
      Math.max(1.2, fp.width),
      Math.max(0.8, fp.height),
      Math.max(1.2, fp.length),
    );
    const phMat = new THREE.MeshStandardMaterial({
      color: asset?.isBoard ? '#1e6b3a' : '#64748b',
      roughness: 0.45,
      metalness: 0.2,
      transparent: true,
      opacity: 0.85,
    });
    const phMesh = new THREE.Mesh(phGeo, phMat);
    phMesh.position.y = Math.max(0.8, fp.height) / 2;
    phMesh.userData.compId = comp.id;
    group.add(phMesh);
    disposables.push(phGeo, phMat);

    // Invisible minimum pick proxy so ultra-tiny 0201/0402 SMD parts stay easy to click & drag
    if (fp.width < 6 || fp.length < 6 || fp.height < 3.5) {
      const hitW = Math.max(6.5, fp.width + 1.2);
      const hitH = Math.max(4.0, fp.height + 1.2);
      const hitL = Math.max(6.5, fp.length + 1.2);
      const hitGeo = new THREE.BoxGeometry(hitW, hitH, hitL);
      const hitMat = new THREE.MeshBasicMaterial({ visible: false });
      const hitMesh = new THREE.Mesh(hitGeo, hitMat);
      hitMesh.position.y = hitH / 2;
      hitMesh.userData.compId = comp.id;
      group.add(hitMesh);
      disposables.push(hitGeo, hitMat);
    }

    // Register clickable pin colliders (and visible contact headers for CAD GLBs lacking Pin_* markers)
    const glbPins = getGlbPins(comp.cadAssetId);
    const pinHitGeo = new THREE.CylinderGeometry(1.22, 1.22, 6.2, 10);
    const pinHitMat = new THREE.MeshBasicMaterial({ visible: false });
    const hasEmbeddedMarkers = (asset?.pinMarkerNames?.length ?? 0) > 0;
    const isGlbBreadboard = asset?.id === 'breadboard-400-style-visual';
    const glbPadGeo = new THREE.CylinderGeometry(0.76, 0.76, 0.28, 12);
    const glbBlkGeo = new THREE.BoxGeometry(2.38, 2.2, 2.38);
    const glbPinGeo = new THREE.BoxGeometry(0.62, 5.2, 0.62);
    const glbPadMat = new THREE.MeshStandardMaterial({ color: '#dfb147', metalness: 0.85, roughness: 0.22 });
    const glbBlkMat = new THREE.MeshStandardMaterial({ color: '#1f232b', roughness: 0.6 });
    disposables.push(pinHitGeo, pinHitMat, glbPadGeo, glbBlkGeo, glbPinGeo, glbPadMat, glbBlkMat);
    const pinColliderMeshes = new Map<string, THREE.Mesh>();

    for (const p of glbPins) {
      const seatOffsetY = !hasEmbeddedMarkers && !isGlbBreadboard ? 2.2 : 0;
      const pos = new THREE.Vector3(p.xMm, p.yMm + seatOffsetY, p.zMm);
      pinOffsets[p.key] = pos;
      pinNormals[p.key] = new THREE.Vector3(0, 1, 0);

      if (!hasEmbeddedMarkers && !isGlbBreadboard) {
        const padMesh = new THREE.Mesh(glbPadGeo, glbPadMat);
        padMesh.position.set(p.xMm, p.yMm + 0.14, p.zMm);
        const blkMesh = new THREE.Mesh(glbBlkGeo, glbBlkMat);
        blkMesh.position.set(p.xMm, p.yMm + 1.1, p.zMm);
        const pinPost = new THREE.Mesh(glbPinGeo, glbPadMat);
        pinPost.position.set(p.xMm, p.yMm + 3.6, p.zMm);
        group.add(padMesh, blkMesh, pinPost);
      }

      const hit = new THREE.Mesh(pinHitGeo, pinHitMat);
      hit.position.set(p.xMm, p.yMm + seatOffsetY + 1.4, p.zMm);
      hit.userData = {
        compId: comp.id,
        compPinKey: p.key,
        pinTarget: { kind: 'comp', compId: comp.id, pinKey: p.key },
        pinLabel: p.label,
      };
      group.add(hit);
      pinColliderMeshes.set(p.key, hit);
    }

    let disposed = false;
    let glbInstanceDispose: (() => void) | null = null;

    if (asset && typeof window !== 'undefined') {
      instantiateGlbModel(asset.modelUrl, comp.id, { castShadow: true })
        .then((inst) => {
          if (disposed) {
            inst.dispose();
            return;
          }
          group.remove(phMesh);
          group.add(inst.group);
          glbInstanceDispose = inst.dispose;

          // Refine pin anchor coordinates using exact GLB Pin_* marker nodes when available
          for (const [markerName, markerPos] of Object.entries(inst.pinMarkerPositions)) {
            if (pinOffsets[markerName]) {
              pinOffsets[markerName].copy(markerPos);
              const collider = pinColliderMeshes.get(markerName);
              if (collider) {
                collider.position.copy(markerPos);
                collider.position.y += 1.4;
              }
            }
          }
          onAsyncLoaded?.();
        })
        .catch(() => {
          // Keep placeholder box if a model fails to load
        });
    }

    return {
      group,
      pinOffsets,
      pinNormals,
      updateVisual: () => {},
      dispose: () => {
        disposed = true;
        glbInstanceDispose?.();
        disposables.forEach((d) => d.dispose());
      },
    };
  }

  const group = new THREE.Group();
  group.name = `COMP_${comp.id}`;
  const disposables: Array<{ dispose: () => void }> = [];
  const pinOffsets: Record<string, THREE.Vector3> = {};
  const pinNormals: Record<string, THREE.Vector3> = {};
  let updateVisual: ComponentVisualHandle['updateVisual'] = () => {};
  let tickVisual: ComponentVisualHandle['tickVisual'];
  let setPumpTarget: ComponentVisualHandle['setPumpTarget'];

  const {
    sharedMaleHitGeo,
    sharedFlushHitGeo,
    sharedHitMat,
    sharedPadGeo,
    sharedPadMat,
    headerPlasticMat,
    headerGrooveMat,
    goldPinMat,
    sharedHeaderBlockGeo,
    sharedHeaderGrooveGeo,
    sharedGoldPinGeo,
    smdPkgMat,
    smdResMat,
    smdCapMat,
    silverLeadMat,
  } = getSharedCompAssets();

  // Permanent 2.54mm pointed male header pin + solder pad + wire collider (never disappears when unplugged)
  const addPinHeader = (
    pinKey: string,
    pos: THREE.Vector3,
    opts?: {
      withHeader?: boolean;
      pinHeight?: number;
      hitHeightOffset?: number;
      normal?: THREE.Vector3;
    },
  ) => {
    const withHeader = opts?.withHeader ?? true;
    const normal = (opts?.normal ?? new THREE.Vector3(0, 1, 0)).clone().normalize();
    const hitOffset = opts?.hitHeightOffset ?? (withHeader ? 5.2 : 0.6);
    if (opts?.normal) {
      pinNormals[pinKey] = normal.clone();
    }
    // Seat plug on top of 2.5mm plastic base when withHeader=true so DuPont housing sleeves full exposed gold pin
    pinOffsets[pinKey] = withHeader
      ? pos.clone().addScaledVector(normal, 2.5)
      : pos.clone();

    if (withHeader) {
      const hdrSub = new THREE.Group();
      hdrSub.position.copy(pos);
      setQuaternionFromUnitVectorsSafe(hdrSub.quaternion, new THREE.Vector3(0, 1, 0), normal);

      const pad = new THREE.Mesh(sharedPadGeo, sharedPadMat);
      pad.position.set(0, -0.12, 0);
      pad.layers.set(1);
      hdrSub.add(pad);

      const blk = new THREE.Mesh(sharedHeaderBlockGeo, headerPlasticMat);
      blk.position.set(0, 1.25, 0);
      blk.castShadow = true;
      hdrSub.add(blk);

      const groove = new THREE.Mesh(sharedHeaderGrooveGeo, headerGrooveMat);
      groove.position.set(0, 2.34, 1.2);
      hdrSub.add(groove);

      const pin = new THREE.Mesh(sharedGoldPinGeo, goldPinMat);
      pin.position.set(0, 0, 0);
      pin.castShadow = true;
      hdrSub.add(pin);

      group.add(hdrSub);
    }

    const hitMesh = new THREE.Mesh(withHeader ? sharedMaleHitGeo : sharedFlushHitGeo, sharedHitMat);
    hitMesh.position.copy(pos).addScaledVector(normal, hitOffset);
    setQuaternionFromUnitVectorsSafe(hitMesh.quaternion, new THREE.Vector3(0, 1, 0), normal);
    hitMesh.userData.compId = comp.id;
    hitMesh.userData.compPinKey = pinKey;
    group.add(hitMesh);
  };

  // Real copper PCB mounting hole rings aligned with COMPONENT_CATALOG[type].mountingHolesMm
  const addCatalogMountingHoles = (pcbTopY: number) => {
    const holes = COMPONENT_CATALOG[comp.type]?.mountingHolesMm;
    if (!holes || holes.length === 0) return;
    const darkHoleMat = new THREE.MeshStandardMaterial({ color: '#14171e', roughness: 0.9 });
    disposables.push(darkHoleMat);
    for (const h of holes) {
      const rIn = Math.max(0.7, h.holeDiaMm / 2);
      const rOut = rIn + 0.85;
      const ringGeo = new THREE.RingGeometry(rIn, rOut, 18);
      const ring = new THREE.Mesh(ringGeo, sharedPadMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(h.xMm, pcbTopY + 0.03, h.zMm);
      ring.layers.set(1);
      const holeGeo = new THREE.CircleGeometry(rIn, 16);
      const hole = new THREE.Mesh(holeGeo, darkHoleMat);
      hole.rotation.x = -Math.PI / 2;
      hole.position.set(h.xMm, pcbTopY + 0.02, h.zMm);
      hole.layers.set(1);
      group.add(ring, hole);
      disposables.push(ringGeo, holeGeo);
    }
  };

  const addSmd0603 = (x: number, y: number, z: number, rotY = 0, isCap = false) => {
    const sg = new THREE.Group();
    const b = makeBox(1.1, 0.5, 0.8, isCap ? smdCapMat : smdResMat);
    const e1 = makeBox(0.35, 0.52, 0.82, silverLeadMat, -0.68, 0, 0);
    const e2 = makeBox(0.35, 0.52, 0.82, silverLeadMat, 0.68, 0, 0);
    sg.add(b, e1, e2);
    sg.position.set(x, y, z);
    sg.rotation.y = rotY;
    group.add(sg);
    disposables.push(b.geometry, e1.geometry, e2.geometry);
  };

  const addSot23 = (x: number, y: number, z: number, rotY = 0) => {
    const sg = new THREE.Group();
    const body = makeBox(2.9, 1.0, 1.4, smdPkgMat, 0, 0.22, 0);
    sg.add(body);
    disposables.push(body.geometry);
    for (const [lx, lz, side] of [
      [-0.95, 1.02, 1],
      [0.95, 1.02, 1],
      [0, -1.02, -1],
    ] as const) {
      const foot = makeBox(0.45, 0.14, 0.62, silverLeadMat, lx, 0.04, lz);
      const bend = makeBox(0.42, 0.42, 0.22, silverLeadMat, lx, 0.16, lz - side * 0.28);
      const pad = makeBox(0.62, 0.06, 0.8, sharedPadMat, lx, 0, lz + side * 0.06);
      sg.add(foot, bend, pad);
      disposables.push(foot.geometry, bend.geometry, pad.geometry);
    }
    sg.position.set(x, y, z);
    sg.rotation.y = rotY;
    group.add(sg);
  };

  if (comp.type === 'breadboard') {
    const bbTex = createBreadboardTopTexture();
    const bbTopMat = new THREE.MeshStandardMaterial({ map: bbTex, roughness: 0.72 });
    const bbSideMat = new THREE.MeshStandardMaterial({ color: '#ebe3d2', roughness: 0.72 });
    const bbGrooveMat = new THREE.MeshStandardMaterial({ color: '#ddd4c1', roughness: 0.78 });
    const bbFoamMat = new THREE.MeshStandardMaterial({ color: '#d4cab6', roughness: 0.92 });

    // Lower solid core (0..6.9mm) + stepped upper halves forming a genuine 3D recessed DIP channel (-1.7..+1.7mm)
    const bbLowerGeo = new THREE.BoxGeometry(54.5, 6.9, 82.0);
    const bbLower = new THREE.Mesh(bbLowerGeo, bbSideMat);
    bbLower.position.y = 3.45;
    bbLower.castShadow = true;
    bbLower.receiveShadow = true;

    const bbUpperGeo = new THREE.BoxGeometry(54.5, 1.3, 82.0);
    // Split top surface subtly using masked texture + physical recessed trench groove & side bevel cheeks
    const bbTopSlab = new THREE.Mesh(bbUpperGeo, [
      bbSideMat, bbSideMat, bbTopMat, bbSideMat, bbSideMat, bbSideMat,
    ]);
    bbTopSlab.position.y = 7.55;
    bbTopSlab.castShadow = true;
    bbTopSlab.receiveShadow = true;

    const dipTrenchCheekGeo = new THREE.BoxGeometry(0.45, 0.32, 79.6);
    const cheekL = new THREE.Mesh(dipTrenchCheekGeo, bbGrooveMat);
    cheekL.position.set(-1.72, 8.12, 0);
    const cheekR = new THREE.Mesh(dipTrenchCheekGeo, bbGrooveMat);
    cheekR.position.set(1.72, 8.12, 0);
    const endRimGeo = new THREE.BoxGeometry(54.5, 0.25, 0.7);
    const rimT = new THREE.Mesh(endRimGeo, bbGrooveMat);
    rimT.position.set(0, 8.28, -40.65);
    const rimB = new THREE.Mesh(endRimGeo, bbGrooveMat);
    rimB.position.set(0, 8.28, 40.65);

    // Interlocking dovetail tabs (InstancedMesh) on side walls + adhesive PE foam backing
    const tabGeo = new THREE.BoxGeometry(1.3, 6.4, 7.6);
    const tabsInst = new THREE.InstancedMesh(tabGeo, bbSideMat, 4);
    const dummy = new THREE.Object3D();
    [
      [-27.8, 3.9, -22],
      [-27.8, 3.9, 22],
      [27.8, 3.9, -22],
      [27.8, 3.9, 22],
    ].forEach(([tx, ty, tz], idx) => {
      dummy.position.set(tx, ty, tz);
      dummy.updateMatrix();
      tabsInst.setMatrixAt(idx, dummy.matrix);
    });
    tabsInst.instanceMatrix.needsUpdate = true;
    tabsInst.computeBoundingSphere();

    const footGeo = new THREE.BoxGeometry(52.5, 0.5, 80.0);
    const foot = new THREE.Mesh(footGeo, bbFoamMat);
    foot.position.y = -0.25;

    group.add(bbLower, bbTopSlab, cheekL, cheekR, rimT, rimB, tabsInst, foot);
    disposables.push(
      bbTex, bbLowerGeo, bbUpperGeo, dipTrenchCheekGeo, endRimGeo, tabGeo, footGeo,
      bbTopMat, bbSideMat, bbGrooveMat, bbFoamMat,
    );

    // 400-Point InstancedMesh metallic socket collars + dark interior throats (2 GPU draw calls total!)
    const socketMat = new THREE.MeshStandardMaterial({
      color: '#c7aa63',
      metalness: 0.76,
      roughness: 0.28,
    });
    const holeInMat = new THREE.MeshStandardMaterial({
      color: '#18191e',
      roughness: 0.92,
    });
    const socketGeo = new THREE.BoxGeometry(1.18, 0.1, 1.18);
    const throatGeo = new THREE.BoxGeometry(0.74, 0.12, 0.74);
    const inst = new THREE.InstancedMesh(socketGeo, socketMat, BREADBOARD_SOCKETS.length);
    const throatInst = new THREE.InstancedMesh(throatGeo, holeInMat, BREADBOARD_SOCKETS.length);
    BREADBOARD_SOCKETS.forEach((s, idx) => {
      dummy.position.set(s.xMm, 8.21, s.zMm);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      dummy.position.set(s.xMm, 8.23, s.zMm);
      dummy.updateMatrix();
      throatInst.setMatrixAt(idx, dummy.matrix);
      pinOffsets[s.key] = new THREE.Vector3(s.xMm, 8.32, s.zMm);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.layers.set(1);
    throatInst.instanceMatrix.needsUpdate = true;
    throatInst.computeBoundingSphere();
    throatInst.layers.set(1);
    group.add(inst, throatInst);
    disposables.push(socketMat, holeInMat, socketGeo, throatGeo);

    // Legacy socket alias offsets so existing saved presets also connect accurately
    for (const [legacyKey, canonicalKey] of Object.entries(BREADBOARD_LEGACY_ALIASES)) {
      if (pinOffsets[canonicalKey]) {
        pinOffsets[legacyKey] = pinOffsets[canonicalKey].clone();
      }
    }

    // Fast analytical top-face picker covering ALL 400 sockets seamlessly
    const bbPickerGeo = new THREE.BoxGeometry(54.5, 1.8, 82.0);
    const bbPickerMesh = new THREE.Mesh(bbPickerGeo, sharedHitMat);
    bbPickerMesh.position.set(0, 8.4, 0);
    bbPickerMesh.userData.breadboardCompId = comp.id;
    group.add(bbPickerMesh);
    disposables.push(bbPickerGeo);
  } else if (comp.type === 'led') {
    const colHex = comp.color || '#EF4444';
    const col = new THREE.Color(colHex);
    const ledMat = new THREE.MeshStandardMaterial({
      color: col,
      emissive: col,
      emissiveIntensity: 0.08,
      roughness: 0.16,
      transparent: true,
      opacity: 0.86,
    });
    // Lathe epoxy dome with base flange lip
    const pts = [
      new THREE.Vector2(0, 0),
      new THREE.Vector2(2.95, 0),
      new THREE.Vector2(2.95, 1.1),
      new THREE.Vector2(2.5, 1.1),
      new THREE.Vector2(2.5, 5.6),
    ];
    for (let i = 1; i <= 12; i++) {
      const a = (i / 12) * (Math.PI / 2);
      pts.push(new THREE.Vector2(Math.cos(a) * 2.5, 5.6 + Math.sin(a) * 2.5));
    }
    const domeGeo = new THREE.LatheGeometry(pts, 40);
    const dome = new THREE.Mesh(domeGeo, ledMat);
    dome.position.set(0.6, 3.6, -0.5);
    dome.castShadow = true;

    // Internal LED cathode/anode anvil inside epoxy dome
    const anvil = makeBox(1.1, 1.9, 0.45, silverLeadMat, 1.0, 4.9, -0.5);
    const post = makeBox(0.45, 1.7, 0.45, silverLeadMat, -0.1, 4.7, -0.5);

    // Compact green breakout carrier PCB with permanent 2-pin header
    const carrierTex = createCanvasTex(256, 192, (ctx, w, h) => {
      ctx.fillStyle = '#1f5e3b';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'led',
        traceLight: 'rgba(134, 239, 172, 0.28)',
        traceCount: 10,
        viaCount: 8,
        pin1Pads: [[42, 166, 18]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 4;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('LED 5mm + 220Ω', w / 2, 42);
      ctx.font = '700 30px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('+ A         - K', w / 2, h - 24);
    }, 'comp_led_carrier');
    const carrierTop = new THREE.MeshStandardMaterial({ map: carrierTex, roughness: 0.55 });
    const carrierSide = new THREE.MeshStandardMaterial({ color: '#184b2f', roughness: 0.55 });
    const carrierGeo = new THREE.BoxGeometry(10.8, 1.4, 7.6);
    const carrier = new THREE.Mesh(carrierGeo, [
      carrierSide, carrierSide, carrierTop, carrierSide, carrierSide, carrierSide,
    ]);
    carrier.position.y = 0.7;
    carrier.castShadow = true;

    const legA = makeBox(0.55, 2.5, 0.55, silverLeadMat, -0.4, 1.4, -0.5);
    const legK = makeBox(0.55, 2.5, 0.55, silverLeadMat, 1.7, 1.4, -0.5);

    const resistor = buildInlineResistor(disposables);
    resistor.scale.setScalar(0.56);
    resistor.position.set(-2.5, 2.2, -0.5);
    const resLeadL = makeBox(0.42, 1.0, 0.42, silverLeadMat, -4.3, 1.4, -0.5);
    const resLeadR = makeBox(0.42, 1.0, 0.42, silverLeadMat, -0.7, 1.4, -0.5);

    const halo = createHaloSprite(colHex, 24, 0);
    halo.position.set(0.6, 8.0, -0.5);

    group.add(carrier, dome, anvil, post, legA, legK, resistor, resLeadL, resLeadR, halo);
    disposables.push(
      domeGeo, ledMat, anvil.geometry, post.geometry, carrierTex, carrierTop, carrierSide,
      carrierGeo, legA.geometry, legK.geometry, resLeadL.geometry, resLeadR.geometry, halo.material,
    );

    addPinHeader('anode', new THREE.Vector3(-3.81, 1.4, 2.1));
    addPinHeader('cathode', new THREE.Vector3(2.54, 1.4, 2.1));

    updateVisual = ({ pwmDuty = 0, digitalVal = 0 }) => {
      const ratio = pwmDuty > 0 ? pwmDuty / 255 : digitalVal ? 1 : 0;
      ledMat.emissiveIntensity = 0.06 + ratio * 2.2;
      (halo.material as THREE.SpriteMaterial).opacity = ratio * 0.78;
    };
  } else if (comp.type === 'button') {
    const tex = createCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#25344f';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'button',
        traceLight: 'rgba(147, 197, 253, 0.25)',
        traceCount: 14,
        viaCount: 12,
        footprints: [[w / 2, h * 0.45, 290, 290]],
        pin1Pads: [[202, 460, 26]],
      });
      ctx.strokeStyle = 'rgba(238,239,238,0.65)';
      ctx.lineWidth = 6;
      ctx.strokeRect(28, 28, w - 56, h - 56);
      ctx.strokeStyle = '#d4b26e';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(150, 390);
      ctx.lineTo(150, 445);
      ctx.moveTo(362, 390);
      ctx.lineTo(362, 445);
      ctx.stroke();
      ctx.fillStyle = '#eeefee';
      ctx.font = '700 58px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('TACT BTN', w / 2, 86);
      ctx.font = '600 46px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('SIG   GND', w / 2, h - 42);
    }, 'comp_button_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.58 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#1f2b42', roughness: 0.58 });
    const pcbGeo = new THREE.BoxGeometry(12, 1.6, 12);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const bodyMat = new THREE.MeshStandardMaterial({ color: '#2a2d3a', roughness: 0.5 });
    const bezelMat = new THREE.MeshStandardMaterial({ color: '#d9d6cf', metalness: 0.72, roughness: 0.28 });
    const capMat = new THREE.MeshStandardMaterial({ color: '#e3604b', roughness: 0.36 });

    const body = makeBox(6.8, 3.2, 6.8, bodyMat, 0, 1.6, -0.6);
    const bezel = makeBox(7.2, 0.45, 7.2, bezelMat, 0, 4.8, -0.6);
    // 4 stamped corner crimp pins & gull-wing legs on tactile switch
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const rivetGeo = new THREE.CylinderGeometry(0.48, 0.48, 0.3, 12);
        const rivet = new THREE.Mesh(rivetGeo, bodyMat);
        rivet.position.set(sx * 2.6, 5.25, -0.6 + sz * 2.6);
        rivet.userData.interactiveButtonId = comp.id;
        const swLeg = makeBox(1.1, 0.4, 0.7, silverLeadMat, sx * 3.8, 1.6, -0.6 + sz * 2.1);
        group.add(rivet, swLeg);
        disposables.push(rivetGeo, swLeg.geometry);
      }
    }

    const capProfile = [
      [0, 0], [2.4, 0], [2.4, 1.8], [2.1, 2.3], [1.4, 2.5], [0, 2.55],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const capGeo = new THREE.LatheGeometry(capProfile, 32);
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.set(0, 5.25, -0.6);
    cap.castShadow = true;
    cap.userData.interactiveButtonId = comp.id;
    cap.userData.isTactilePlunger = true;
    bezel.userData.interactiveButtonId = comp.id;
    body.userData.interactiveButtonId = comp.id;

    group.add(pcb, body, bezel, cap);
    disposables.push(tex, pcbGeo, pcbMatTop, pcbMatSide, bodyMat, bezelMat, capMat, body.geometry, bezel.geometry, capGeo);

    addSmd0603(4.3, 1.6, 2.1, Math.PI / 2, false);
    addCatalogMountingHoles(1.6);
    addPinHeader('sig', new THREE.Vector3(-1.27, 1.6, 4.8));
    addPinHeader('gnd', new THREE.Vector3(1.27, 1.6, 4.8));

    let btnTargetPressed = false;
    let btnPressProgress = 0;
    const BUTTON_TRAVEL_MM = 1.3;
    updateVisual = ({ buttonPressed }) => {
      btnTargetPressed = Boolean(buttonPressed);
      if (btnTargetPressed) {
        btnPressProgress = Math.max(btnPressProgress, 0.94);
      }
      cap.position.y = 5.25 - btnPressProgress * BUTTON_TRAVEL_MM;
    };
    tickVisual = (dt) => {
      const target = btnTargetPressed ? 1 : 0;
      if (Math.abs(btnPressProgress - target) > 0.002) {
        btnPressProgress = THREE.MathUtils.damp(btnPressProgress, target, 28, Math.max(0.004, dt));
        if (Math.abs(btnPressProgress - target) < 0.004) btnPressProgress = target;
      }
      cap.position.y = 5.25 - btnPressProgress * BUTTON_TRAVEL_MM;
    };
  } else if (comp.type === 'potentiometer') {
    const tex = createCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#245096';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'potentiometer',
        traceLight: 'rgba(147, 197, 253, 0.25)',
        traceCount: 16,
        viaCount: 14,
        footprints: [[w / 2, 224, 285, 245]],
        pin1Pads: [[w / 2 - 64, h - 78, 24]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(w / 2, 224, 175, Math.PI * 0.75, Math.PI * 2.25);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.94)';
      ctx.font = '700 42px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('10K POT', w / 2, 56);
      ctx.font = '700 34px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('VCC  SIG  GND', w / 2, h - 34);
    }, 'comp_pot_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.56 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#1d4078', roughness: 0.58 });
    const pcbGeo = new THREE.BoxGeometry(20, 1.6, 22);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const potBodyMat = new THREE.MeshStandardMaterial({ color: '#3b62b3', roughness: 0.42 });
    const potBody = makeBox(11, 6.2, 10.5, potBodyMat, 0, 1.6, -1.6);
    const metalBracket = makeBox(11.4, 1.1, 10.8, silverLeadMat, 0, 7.6, -1.6);
    // 3 solder legs going into PCB
    for (const lx of [-2.54, 0, 2.54]) {
      const leg = makeBox(0.6, 1.6, 0.8, silverLeadMat, lx, 1.6, 4.3);
      group.add(leg);
      disposables.push(leg.geometry);
    }

    const brassMat = new THREE.MeshStandardMaterial({ color: '#d4b26e', metalness: 0.82, roughness: 0.24 });
    const bushGeo = new THREE.CylinderGeometry(3.6, 3.6, 2.8, 24);
    const bush = new THREE.Mesh(bushGeo, brassMat);
    bush.position.set(0, 9.5, -1.6);
    const hexNutGeo = new THREE.CylinderGeometry(5.2, 5.2, 1.5, 6);
    const hexNut = new THREE.Mesh(hexNutGeo, silverLeadMat);
    hexNut.position.set(0, 9.4, -1.6);

    const knobGroup = new THREE.Group();
    knobGroup.position.set(0, 10.6, -1.6);
    const knobGeo = new THREE.CylinderGeometry(5.6, 6.2, 7.2, 18);
    const knobMat = new THREE.MeshStandardMaterial({ color: '#272c3a', roughness: 0.42, flatShading: true });
    const knob = new THREE.Mesh(knobGeo, knobMat);
    knob.position.y = 3.6;
    knob.castShadow = true;
    const capGeo = new THREE.CylinderGeometry(4.8, 5.6, 0.9, 24);
    const capMat = new THREE.MeshStandardMaterial({ color: '#343a4d', roughness: 0.36 });
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.y = 7.6;
    const tickMat = new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.35 });
    const tick = makeBox(1.15, 0.45, 4.4, tickMat, 0, 7.9, 2.1);
    knobGroup.add(knob, cap, tick);

    group.add(pcb, potBody, metalBracket, bush, hexNut, knobGroup);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, potBodyMat, potBody.geometry, metalBracket.geometry,
      brassMat, bushGeo, hexNutGeo, knobGeo, knobMat, capGeo, capMat, tickMat, tick.geometry,
    );

    addSmd0603(-7.0, 1.6, 5.2, 0, true);
    addPinHeader('vcc', new THREE.Vector3(-2.54, 1.6, 9.4));
    addPinHeader('sig', new THREE.Vector3(0, 1.6, 9.4));
    addPinHeader('gnd', new THREE.Vector3(2.54, 1.6, 9.4));

    updateVisual = ({ potValue = 2048 }) => {
      const norm = potValue / 4095;
      knobGroup.rotation.y = (0.75 - norm * 1.5) * Math.PI;
    };
  } else if (comp.type === 'dht22') {
    const pcbTex = createCanvasTex(320, 480, (ctx, w, h) => {
      ctx.fillStyle = '#1e3a5f';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'dht22',
        traceLight: 'rgba(147, 197, 253, 0.25)',
        traceCount: 14,
        viaCount: 12,
        pin1Pads: [[w / 2 - 52, h - 68, 20]],
      });
      ctx.fillStyle = 'rgba(255,255,255,0.94)';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('VCC  DAT  GND', w / 2, h - 36);
    }, 'comp_dht22_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#182f4d', roughness: 0.56 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(15.6, 1.4, 24.0);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.7;
    pcb.castShadow = true;

    const bodyMat = new THREE.MeshStandardMaterial({ color: '#f4f0e8', roughness: 0.42 });
    const cavityMat = new THREE.MeshStandardMaterial({ color: '#262b36', roughness: 0.8 });
    const sensPcbMat = new THREE.MeshStandardMaterial({ color: '#1f7a4c', roughness: 0.5 });

    // Lower housing + recessed sensor cavity (with glossy polymer humidity chip & NTC thermistor) + InstancedMesh louver ribs
    const lowerBase = makeBox(15.0, 4.6, 19.2, bodyMat, 0, 1.4, -1.2);
    const innerSens = makeBox(10.0, 0.8, 12.0, sensPcbMat, 0, 5.4, -1.6);
    const cavity = makeBox(11.6, 1.2, 13.6, cavityMat, 0, 5.2, -1.6);
    const humElement = makeBox(4.4, 0.4, 5.2, smdCapMat, -1.8, 6.2, -3.2);
    const thermistorBead = makeBox(1.8, 0.7, 1.8, smdPkgMat, 2.6, 6.2, 1.2);
    const frameL = makeBox(1.8, 2.2, 19.2, bodyMat, -6.6, 6.0, -1.2);
    const frameR = makeBox(1.8, 2.2, 19.2, bodyMat, 6.6, 6.0, -1.2);
    const frameT = makeBox(11.4, 2.2, 2.6, bodyMat, 0, 6.0, -9.5);
    const frameB = makeBox(11.4, 2.2, 3.6, bodyMat, 0, 6.0, 6.6);
    const ear = makeBox(15.0, 1.6, 3.6, bodyMat, 0, 1.4, -11.4);

    const modelLblTex = createCanvasTex(256, 72, (ctx, w, h) => {
      ctx.fillStyle = '#f4f0e8';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#334155';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('AM2302 · DHT22', w / 2, h / 2);
    }, 'comp_dht22_lbl');
    const modelLblMat = new THREE.MeshStandardMaterial({ map: modelLblTex, roughness: 0.5 });
    const modelLbl = new THREE.Mesh(new THREE.PlaneGeometry(11.2, 3.0), modelLblMat);
    modelLbl.rotation.x = -Math.PI / 2;
    modelLbl.position.set(0, 8.23, 6.6);

    const ribGeo = new THREE.BoxGeometry(11.4, 0.9, 0.9);
    const ribInst = new THREE.InstancedMesh(ribGeo, bodyMat, 6);
    const dhtDummy = new THREE.Object3D();
    for (let r = -3; r <= 2; r++) {
      dhtDummy.position.set(0, 7.65, -1.6 + r * 2.1);
      dhtDummy.updateMatrix();
      ribInst.setMatrixAt(r + 3, dhtDummy.matrix);
    }
    ribInst.instanceMatrix.needsUpdate = true;
    ribInst.computeBoundingSphere();

    group.add(
      pcb, lowerBase, cavity, innerSens, humElement, thermistorBead,
      frameL, frameR, frameT, frameB, ear, modelLbl, ribInst,
    );
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, bodyMat, cavityMat, sensPcbMat,
      lowerBase.geometry, innerSens.geometry, cavity.geometry, humElement.geometry,
      thermistorBead.geometry, frameL.geometry, frameR.geometry, frameT.geometry,
      frameB.geometry, ear.geometry, modelLblTex, modelLblMat, modelLbl.geometry, ribGeo,
    );

    addSmd0603(-5.2, 1.4, 9.6, 0, false);
    addCatalogMountingHoles(3.0);
    addPinHeader('vcc', new THREE.Vector3(-2.54, 1.4, 10.4));
    addPinHeader('data', new THREE.Vector3(0, 1.4, 10.4));
    addPinHeader('gnd', new THREE.Vector3(2.54, 1.4, 10.4));
  } else if (comp.type === 'hcsr04') {
    const tex = createCanvasTex(900, 400, (ctx, w, h) => {
      ctx.fillStyle = '#345096';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'hcsr04',
        traceLight: 'rgba(191, 219, 254, 0.26)',
        traceCount: 28,
        viaCount: 24,
        footprints: [[450, 240, 108, 84], [360, 164, 88, 74]],
        pin1Pads: [[374, 340, 20]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(190, 190, 172, 0, Math.PI * 2);
      ctx.arc(710, 190, 172, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = '700 40px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('HC-SR04P', 450, 70);
      ctx.font = '700 30px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('T', 190, 385);
      ctx.fillText('R', 710, 385);
      ctx.font = '600 26px "Barlow Semi Condensed", sans-serif';
      ['VCC', 'Trig', 'Echo', 'Gnd'].forEach((lbl, i) => ctx.fillText(lbl, 374 + i * 51, 368));
    }, 'comp_hcsr04_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#2b437d', roughness: 0.56 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(45, 1.6, 20);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const aluMat = new THREE.MeshStandardMaterial({ color: '#e2e1dc', roughness: 0.25, metalness: 0.72 });
    const meshTex = createCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#252932';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#b4b8c2';
      for (let y = 12; y < h; y += 22) {
        for (let x = 12; x < w; x += 22) {
          ctx.beginPath();
          ctx.arc(x + ((y / 22) % 2) * 10, y, 5.2, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.strokeStyle = '#d1d5db';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 118, 0, Math.PI * 2);
      ctx.stroke();
    }, 'comp_hcsr04_mesh');
    const innerMat = new THREE.MeshStandardMaterial({ map: meshTex, roughness: 0.45, metalness: 0.4 });
    const barrelGeo = new THREE.CylinderGeometry(8.0, 8.0, 12.0, 40, 1, true);
    const rimGeo = new THREE.RingGeometry(6.2, 8.0, 40);
    const meshGeo = new THREE.CircleGeometry(6.2, 40);
    const coneGeo = new THREE.CylinderGeometry(6.2, 6.2, 0.8, 40, 1, true);

    for (const cx of [-13, 13]) {
      const barrel = new THREE.Mesh(barrelGeo, aluMat);
      barrel.position.set(cx, 7.6, 0);
      barrel.castShadow = true;
      const rim = new THREE.Mesh(rimGeo, aluMat);
      rim.rotation.x = -Math.PI / 2;
      rim.position.set(cx, 13.6, 0);
      const disc = new THREE.Mesh(meshGeo, innerMat);
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(cx, 13.0, 0);
      const lip = new THREE.Mesh(coneGeo, aluMat);
      lip.position.set(cx, 13.2, 0);
      group.add(barrel, rim, disc, lip);
    }

    const xtal = makeBox(6.2, 2.8, 2.5, aluMat, 0, 1.6, -5.8);
    const ic1 = makeBox(5.2, 1.1, 4.0, smdPkgMat, 0, 1.6, 2.2);
    const ic2 = makeBox(4.2, 1.1, 3.6, smdPkgMat, -4.5, 1.6, -1.8);
    // Animated ultrasonic sonar wave pulses (replaces static glass cone; radiates along local +Y frontAxis)
    const sonarWaves = createPulsingSignalWaves({
      colorIdle: '#38bdf8',
      colorActive: '#22c55e',
      startY: 14.5,
      travelMm: 46,
      minRadius: 5.0,
      maxRadius: 17.0,
      waveCount: 3,
    });

    group.add(pcb, xtal, ic1, ic2, sonarWaves.group);
    disposables.push(
      tex, meshTex, pcbSide, pcbTop, pcbGeo, aluMat, innerMat, barrelGeo, rimGeo,
      meshGeo, coneGeo, xtal.geometry, ic1.geometry, ic2.geometry,
      ...sonarWaves.disposables,
    );

    addSmd0603(4.5, 1.6, -1.8, 0, true);
    addSmd0603(4.5, 1.6, 0.5, 0, false);
    addCatalogMountingHoles(1.6);
    addPinHeader('vcc', new THREE.Vector3(-3.81, 1.6, 8.6));
    addPinHeader('trig', new THREE.Vector3(-1.27, 1.6, 8.6));
    addPinHeader('echo', new THREE.Vector3(1.27, 1.6, 8.6));
    addPinHeader('gnd', new THREE.Vector3(3.81, 1.6, 8.6));

    updateVisual = ({ showInteractionZone, distanceCm }) => {
      const hit = distanceCm !== undefined && distanceCm < 110;
      sonarWaves.setState(Boolean(showInteractionZone), hit);
    };
    tickVisual = (dt) => {
      sonarWaves.tick(dt);
    };
  } else if (comp.type === 'servo') {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: '#345eb8',
      roughness: 0.36,
      metalness: 0.06,
    });
    const lowerBody = makeBox(22.8, 16.0, 12.2, bodyMat, 0, 0, 0);
    const upperCap = makeBox(22.8, 4.6, 12.2, bodyMat, 0, 18.1, 0);
    const flange = makeBox(32.4, 2.4, 12.2, bodyMat, 0, 15.8, 0);
    const seamMat = new THREE.MeshStandardMaterial({ color: '#1d3975', roughness: 0.55 });
    const seam = makeBox(23.0, 0.35, 12.4, seamMat, 0, 18.0, 0);

    const boss1Geo = new THREE.CylinderGeometry(6.1, 6.1, 4.2, 32);
    const boss1 = new THREE.Mesh(boss1Geo, bodyMat);
    boss1.position.set(5.6, 24.8, 0);
    const boss2Geo = new THREE.CylinderGeometry(3.2, 3.2, 4.2, 24);
    const boss2 = new THREE.Mesh(boss2Geo, bodyMat);
    boss2.position.set(-1.4, 24.8, 0);

    // Strain relief boot + 3-wire flat ribbon terminating in permanent 3-pin DuPont shroud
    const grommet = makeBox(2.2, 3.2, 6.4, smdPkgMat, -12.0, 3.2, 0);
    const wireMatBrn = new THREE.MeshStandardMaterial({ color: '#5c3a21', roughness: 0.45 });
    const wireMatRed = new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.45 });
    const wireMatOrg = new THREE.MeshStandardMaterial({ color: '#f97316', roughness: 0.45 });
    const wGnd = makeBox(3.5, 1.2, 1.6, wireMatBrn, -14.2, 0.4, -2.54);
    const wVcc = makeBox(3.5, 1.2, 1.6, wireMatRed, -14.2, 0.4, 0);
    const wSig = makeBox(3.5, 1.2, 1.6, wireMatOrg, -14.2, 0.4, 2.54);
    const termHolder = makeBox(3.2, 1.6, 8.2, headerPlasticMat, -15.8, 0, 0);

    const lblTex = createCanvasTex(800, 600, (ctx, w, h) => {
      ctx.fillStyle = '#345eb8';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 8;
      ctx.strokeRect(24, 24, w - 48, h - 48);
      ctx.fillStyle = '#f4efe3';
      ctx.font = '800 180px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SG90', w / 2, 290);
      ctx.font = '600 72px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('MICRO SERVO 9g', w / 2, 420);
    }, 'comp_servo_lbl');
    const lblMat = new THREE.MeshStandardMaterial({ map: lblTex, roughness: 0.45 });
    const lblGeo = new THREE.PlaneGeometry(20, 13);
    const lbl = new THREE.Mesh(lblGeo, lblMat);
    lbl.position.set(0, 7.8, 6.12);

    // Extruded perforated white spline horn
    const hornShape = new THREE.Shape();
    hornShape.moveTo(-3.6, 0);
    hornShape.absarc(0, 0, 3.6, Math.PI, 0, false);
    hornShape.lineTo(1.6, 17);
    hornShape.absarc(0, 17, 1.6, 0, Math.PI, false);
    hornShape.closePath();
    for (let i = 0; i < 4; i++) {
      const hole = new THREE.Path();
      hole.absarc(0, 5 + i * 3.6, 0.55, 0, Math.PI * 2, true);
      hornShape.holes.push(hole);
    }
    const hornGeo = new THREE.ExtrudeGeometry(hornShape, {
      depth: 1.6,
      bevelEnabled: false,
      curveSegments: 20,
    });
    hornGeo.rotateX(-Math.PI / 2);
    const hornMat = new THREE.MeshStandardMaterial({ color: '#f4efe3', roughness: 0.42 });
    const hornMesh = new THREE.Mesh(hornGeo, hornMat);
    const screwGeo = new THREE.CylinderGeometry(1.2, 1.2, 0.6, 16);
    const screw = new THREE.Mesh(screwGeo, silverLeadMat);
    screw.position.y = 1.9;
    const tipDotGeo = new THREE.CylinderGeometry(0.95, 0.95, 0.35, 12);
    const tipDot = new THREE.Mesh(tipDotGeo, wireMatOrg);
    tipDot.position.set(0, 1.72, -16.4);
    const hornGroup = new THREE.Group();
    hornGroup.position.set(5.6, 26.9, 0);
    hornGroup.add(hornMesh, screw, tipDot);

    // Subtle 180-deg horn sweep arc overlay (shown when selected or simulating)
    const swingFillGeo = new THREE.CircleGeometry(20.5, 28, 0, Math.PI);
    const swingFillMat = new THREE.MeshBasicMaterial({
      color: '#f97316',
      transparent: true,
      opacity: 0.13,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const swingRimGeo = new THREE.RingGeometry(19.5, 20.6, 28, 1, 0, Math.PI);
    const swingRimMat = new THREE.MeshBasicMaterial({
      color: '#f97316',
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const swingArcGroup = new THREE.Group();
    swingArcGroup.visible = false;
    swingArcGroup.position.set(5.6, 26.6, 0);
    const swingFill = new THREE.Mesh(swingFillGeo, swingFillMat);
    swingFill.rotation.x = -Math.PI / 2;
    swingFill.renderOrder = 4;
    const swingRim = new THREE.Mesh(swingRimGeo, swingRimMat);
    swingRim.rotation.x = -Math.PI / 2;
    swingRim.renderOrder = 4;
    swingArcGroup.add(swingFill, swingRim);

    // 4 InstancedMesh stainless corner case screws + spline shaft collar
    const caseScrewGeo = new THREE.CylinderGeometry(0.72, 0.72, 0.35, 12);
    const caseScrewInst = new THREE.InstancedMesh(caseScrewGeo, silverLeadMat, 4);
    const servoDummy = new THREE.Object3D();
    [
      [-9.8, 22.8, -4.6],
      [-9.8, 22.8, 4.6],
      [9.8, 22.8, -4.6],
      [9.8, 22.8, 4.6],
    ].forEach(([sx, sy, sz], idx) => {
      servoDummy.position.set(sx, sy, sz);
      servoDummy.updateMatrix();
      caseScrewInst.setMatrixAt(idx, servoDummy.matrix);
    });
    caseScrewInst.instanceMatrix.needsUpdate = true;
    caseScrewInst.computeBoundingSphere();
    const splineCollarGeo = new THREE.CylinderGeometry(2.4, 2.4, 1.2, 18);
    const splineCollar = new THREE.Mesh(splineCollarGeo, silverLeadMat);
    splineCollar.position.set(5.6, 26.8, 0);

    group.add(
      lowerBody, upperCap, flange, seam, boss1, boss2, grommet,
      wGnd, wVcc, wSig, termHolder, lbl, caseScrewInst, splineCollar, hornGroup, swingArcGroup,
    );
    disposables.push(
      bodyMat, seamMat, lowerBody.geometry, upperCap.geometry, flange.geometry, seam.geometry,
      boss1Geo, boss2Geo, grommet.geometry, wireMatBrn, wireMatRed, wireMatOrg,
      wGnd.geometry, wVcc.geometry, wSig.geometry, termHolder.geometry,
      lblTex, lblMat, lblGeo, hornGeo, hornMat, screwGeo, tipDotGeo,
      swingFillGeo, swingFillMat, swingRimGeo, swingRimMat, caseScrewGeo, splineCollarGeo,
    );

    addCatalogMountingHoles(18.25);
    addPinHeader('gnd', new THREE.Vector3(-15.8, 1.6, -2.54));
    addPinHeader('vcc', new THREE.Vector3(-15.8, 1.6, 0));
    addPinHeader('sig', new THREE.Vector3(-15.8, 1.6, 2.54));

    let targetServoAngle = 90;
    let currentServoAngle = 90;
    let servoInitialized = false;
    updateVisual = ({ servoAngle = 90, showInteractionZone }) => {
      targetServoAngle = Math.max(0, Math.min(180, servoAngle));
      swingArcGroup.visible = Boolean(showInteractionZone);
      if (!servoInitialized) {
        servoInitialized = true;
        currentServoAngle = targetServoAngle;
        hornGroup.rotation.y = ((currentServoAngle - 90) * Math.PI) / 180;
      }
    };
    tickVisual = (dt) => {
      const diff = targetServoAngle - currentServoAngle;
      if (Math.abs(diff) > 0.05) {
        const step = Math.sign(diff) * Math.min(Math.abs(diff), dt * 420);
        currentServoAngle += step;
        hornGroup.rotation.y = ((currentServoAngle - 90) * Math.PI) / 180;
      }
    };
  } else if (comp.type === 'oled') {
    const pcbTex = createCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#1b365d';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'oled',
        traceLight: 'rgba(147, 197, 253, 0.24)',
        traceCount: 20,
        viaCount: 18,
        pin1Pads: [[w / 2 - 72, 72, 22]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 4;
      ctx.strokeRect(18, 18, w - 36, h - 36);
      ctx.fillStyle = 'rgba(255,255,255,0.95)';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ['GND', 'VCC', 'SCL', 'SDA'].forEach((lbl, i) => ctx.fillText(lbl, w / 2 + (i - 1.5) * 48, 44));
      ctx.font = '700 24px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('0.96" I2C OLED 128×64', w / 2, h - 22);
    }, 'comp_oled_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#152b4a', roughness: 0.55 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.55 });
    const pcbGeo = new THREE.BoxGeometry(27, 1.6, 27);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const glassMat = new THREE.MeshStandardMaterial({ color: '#0d1016', roughness: 0.18, metalness: 0.25 });
    const glass = makeBox(24.5, 1.5, 15.2, glassMat, 0, 1.6, -0.6);
    const fpcMat = new THREE.MeshStandardMaterial({ color: '#d97706', roughness: 0.4, metalness: 0.2 });
    const fpc = makeBox(11.0, 0.35, 3.8, fpcMat, 0, 1.65, 8.2);

    let octx: CanvasRenderingContext2D | null = null;
    let oledTex: THREE.Texture;
    if (typeof document !== 'undefined') {
      const oledCanvas = document.createElement('canvas');
      oledCanvas.width = 512;
      oledCanvas.height = 256;
      octx = oledCanvas.getContext('2d');
      const ct = new THREE.CanvasTexture(oledCanvas);
      ct.colorSpace = THREE.SRGBColorSpace;
      ct.anisotropy = currentMaxAnisotropy;
      oledTex = ct;
    } else {
      oledTex = new THREE.DataTexture(new Uint8Array([5, 7, 11, 255]), 1, 1);
      oledTex.needsUpdate = true;
    }
    const screenGeo = new THREE.PlaneGeometry(22.4, 11.2);
    const screenMat = new THREE.MeshBasicMaterial({ map: oledTex });
    const screen = new THREE.Mesh(screenGeo, screenMat);
    screen.rotation.x = -Math.PI / 2;
    screen.position.set(0, 3.14, -0.6);
    screen.layers.set(1);

    group.add(pcb, glass, fpc, screen);
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, glassMat, glass.geometry,
      fpcMat, fpc.geometry, oledTex, screenGeo, screenMat,
    );

    addSmd0603(-8.2, 1.6, 9.2, 0, false);
    addSmd0603(-8.2, 1.6, 11.2, 0, false);
    addSmd0603(8.2, 1.6, 9.2, 0, true);
    addCatalogMountingHoles(1.6);
    addPinHeader('gnd', new THREE.Vector3(-3.81, 1.6, -11.4));
    addPinHeader('vcc', new THREE.Vector3(-1.27, 1.6, -11.4));
    addPinHeader('scl', new THREE.Vector3(1.27, 1.6, -11.4));
    addPinHeader('sda', new THREE.Vector3(3.81, 1.6, -11.4));

    let lastOledSig = '__init__';
    const drawOled = (cmds: OledCommand[]) => {
      if (!octx) return;
      const sig = cmds && cmds.length > 0 ? JSON.stringify(cmds) : '';
      if (sig === lastOledSig) return;
      lastOledSig = sig;
      octx.save();
      octx.setTransform(2, 0, 0, 2, 0, 0);
      octx.fillStyle = '#05070b';
      octx.fillRect(0, 0, 256, 128);
      if (!cmds || cmds.length === 0) {
        octx.fillStyle = '#38bdf8';
        octx.font = 'bold 16px monospace';
        octx.fillText('SSD1306 128x64', 52, 68);
        octx.restore();
        oledTex.needsUpdate = true;
        return;
      }
      octx.fillStyle = '#d8f1ff';
      octx.strokeStyle = '#d8f1ff';
      octx.lineWidth = 2;
      for (const c of cmds) {
        const sx = c.x * 2;
        const sy = c.y * 2;
        if (c.type === 'text' && c.text) {
          octx.font = `bold ${Math.max(12, (c.size ?? 1) * 16)}px monospace`;
          octx.textBaseline = 'top';
          octx.fillText(c.text, sx, sy);
        } else if (c.type === 'rect') {
          octx.strokeRect(sx, sy, (c.w ?? 10) * 2, (c.h ?? 10) * 2);
        } else if (c.type === 'fillRect') {
          octx.fillRect(sx, sy, (c.w ?? 10) * 2, (c.h ?? 10) * 2);
        } else if (c.type === 'circle') {
          octx.beginPath();
          octx.arc(sx, sy, (c.r ?? 5) * 2, 0, Math.PI * 2);
          octx.stroke();
        } else if (c.type === 'fillCircle') {
          octx.beginPath();
          octx.arc(sx, sy, (c.r ?? 5) * 2, 0, Math.PI * 2);
          octx.fill();
        } else if (c.type === 'line') {
          octx.beginPath();
          octx.moveTo(sx, sy);
          octx.lineTo((c.x2 ?? 10) * 2, (c.y2 ?? 10) * 2);
          octx.stroke();
        }
      }
      octx.restore();
      oledTex.needsUpdate = true;
    };
    drawOled([]);
    updateVisual = ({ oledCommands }) => drawOled(oledCommands ?? []);
  } else if (comp.type === 'lcd1602') {
    const pcbTex = createCanvasTex(1024, 460, (ctx, w, h) => {
      ctx.fillStyle = '#1b5e38';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'lcd1602',
        traceLight: 'rgba(134, 239, 172, 0.24)',
        traceCount: 28,
        viaCount: 24,
        pin1Pads: [[116, 40, 18], [32, 172, 18]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 4;
      ctx.strokeRect(18, 18, w - 36, h - 36);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 22px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('1602A  QAPASS  I2C', w / 2, h - 22);
      ctx.font = '700 18px "Barlow Semi Condensed", sans-serif';
      ['GND', 'VCC', 'SDA', 'SCL'].forEach((lbl, i) => {
        ctx.fillText(lbl, 76, 170 + i * 38);
      });
    }, 'comp_lcd1602_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#154b2c', roughness: 0.52 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.52 });
    const pcbGeo = new THREE.BoxGeometry(80, 1.8, 36);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.9;
    pcb.castShadow = true;

    const bezelMat = new THREE.MeshStandardMaterial({ color: '#1b1d24', roughness: 0.38, metalness: 0.35 });
    const bezel = makeBox(71.5, 7.6, 26.2, bezelMat, 0, 1.8, 0);
    // 16 top soldered pin pads (InstancedMesh batched -> 2 draw calls instead of 32!)
    const solderGeo = new THREE.SphereGeometry(0.45, 8, 8);
    const padInst = new THREE.InstancedMesh(sharedPadGeo, sharedPadMat, 16);
    const solderInst = new THREE.InstancedMesh(solderGeo, silverLeadMat, 16);
    const lcdDummy = new THREE.Object3D();
    for (let i = 0; i < 16; i++) {
      const px = -31.0 + i * 2.54;
      lcdDummy.position.set(px, 1.84, -15.8);
      lcdDummy.updateMatrix();
      padInst.setMatrixAt(i, lcdDummy.matrix);
      lcdDummy.position.set(px, 1.9, -15.8);
      lcdDummy.updateMatrix();
      solderInst.setMatrixAt(i, lcdDummy.matrix);
    }
    padInst.instanceMatrix.needsUpdate = true;
    padInst.computeBoundingSphere();
    solderInst.instanceMatrix.needsUpdate = true;
    solderInst.computeBoundingSphere();
    group.add(padInst, solderInst);

    // Side-mounted I2C backpack extension: PCF8574T IC + blue contrast trim pot + backlight jumper + LED
    const i2cChip = makeBox(6.4, 1.2, 4.2, smdPkgMat, -37.2, 1.8, 3.2);
    const i2cTrimMat = new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.42 });
    const i2cTrim = makeBox(4.8, 2.2, 4.8, i2cTrimMat, -37.2, 1.8, 9.8);
    const blJumper = makeBox(2.6, 2.2, 4.4, headerPlasticMat, -37.2, 1.8, -5.2);
    const i2cLedMat = new THREE.MeshStandardMaterial({ color: '#22c55e', emissive: '#22c55e', emissiveIntensity: 0.9 });
    const i2cLed = makeBox(1.4, 0.8, 1.0, i2cLedMat, -37.2, 1.8, -9.8);

    // 6 metallic bezel twist retention tabs around LCD frame (InstancedMesh)
    const tabClipGeo = new THREE.BoxGeometry(2.8, 0.8, 0.9);
    const tabClipInst = new THREE.InstancedMesh(tabClipGeo, silverLeadMat, 6);
    [
      [-24, 9.45, -13.1], [0, 9.45, -13.1], [24, 9.45, -13.1],
      [-24, 9.45, 13.1], [0, 9.45, 13.1], [24, 9.45, 13.1],
    ].forEach(([tx, ty, tz], idx) => {
      lcdDummy.position.set(tx, ty, tz);
      lcdDummy.updateMatrix();
      tabClipInst.setMatrixAt(idx, lcdDummy.matrix);
    });
    tabClipInst.instanceMatrix.needsUpdate = true;
    tabClipInst.computeBoundingSphere();

    let lctx: CanvasRenderingContext2D | null = null;
    let lcdTex: THREE.Texture;
    if (typeof document !== 'undefined') {
      const lcdCanvas = document.createElement('canvas');
      lcdCanvas.width = 1024;
      lcdCanvas.height = 352;
      lctx = lcdCanvas.getContext('2d');
      const ct = new THREE.CanvasTexture(lcdCanvas);
      ct.colorSpace = THREE.SRGBColorSpace;
      ct.anisotropy = currentMaxAnisotropy;
      lcdTex = ct;
    } else {
      lcdTex = new THREE.DataTexture(new Uint8Array([3, 105, 161, 255]), 1, 1);
      lcdTex.needsUpdate = true;
    }
    const screenGeo = new THREE.PlaneGeometry(64.5, 16.5);
    const screenMat = new THREE.MeshBasicMaterial({ map: lcdTex });
    const screen = new THREE.Mesh(screenGeo, screenMat);
    screen.rotation.x = -Math.PI / 2;
    screen.position.y = 9.45;
    screen.layers.set(1);

    group.add(pcb, bezel, i2cChip, i2cTrim, blJumper, i2cLed, tabClipInst, screen);
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, bezelMat, bezel.geometry, solderGeo,
      i2cChip.geometry, i2cTrimMat, i2cTrim.geometry, blJumper.geometry,
      i2cLed.geometry, i2cLedMat, tabClipGeo, lcdTex, screenGeo, screenMat,
    );

    addCatalogMountingHoles(1.8);
    addPinHeader('gnd', new THREE.Vector3(-37.8, 1.8, -3.81));
    addPinHeader('vcc', new THREE.Vector3(-37.8, 1.8, -1.27));
    addPinHeader('sda', new THREE.Vector3(-37.8, 1.8, 1.27));
    addPinHeader('scl', new THREE.Vector3(-37.8, 1.8, 3.81));

    let lastLcdSig = '__init__';
    const drawLcd = (lines: [string, string]) => {
      if (!lctx) return;
      const sig = `${lines[0] ?? ''}\u0000${lines[1] ?? ''}`;
      if (sig === lastLcdSig) return;
      lastLcdSig = sig;
      lctx.save();
      lctx.setTransform(2, 0, 0, 2, 0, 0);
      lctx.fillStyle = '#0369a1';
      lctx.fillRect(0, 0, 512, 176);
      lctx.fillStyle = 'rgba(12, 74, 110, 0.35)';
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 16; col++) {
          lctx.fillRect(14 + col * 30.5, 22 + row * 72, 24, 56);
        }
      }
      lctx.fillStyle = '#e0f2fe';
      lctx.font = 'bold 42px monospace';
      lctx.textBaseline = 'top';
      lctx.fillText((lines[0] || '').slice(0, 16), 14, 28);
      lctx.fillText((lines[1] || '').slice(0, 16), 14, 100);
      lctx.restore();
      lcdTex.needsUpdate = true;
    };
    drawLcd(['LCD 16x2 I2C', 'Ready @ 0x27']);
    updateVisual = ({ lcdLines }) => {
      if (lcdLines) drawLcd(lcdLines);
    };
  } else if (comp.type === 'buzzer') {
    const pcbTex = createCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'buzzer',
        traceLight: 'rgba(148, 163, 184, 0.28)',
        traceCount: 12,
        viaCount: 10,
        pin1Pads: [[96, h - 52, 16]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 4;
      ctx.strokeRect(12, 12, w - 24, h - 24);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SIG   GND', w / 2, h - 24);
    }, 'comp_buzzer_pcb');
    const baseSide = new THREE.MeshStandardMaterial({ color: '#161b22', roughness: 0.55 });
    const baseTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.55 });
    const baseGeo = new THREE.BoxGeometry(12.6, 1.6, 14.0);
    const base = new THREE.Mesh(baseGeo, [baseSide, baseSide, baseTop, baseSide, baseSide, baseSide]);
    base.position.y = 0.8;
    base.castShadow = true;

    const bodyMat = new THREE.MeshStandardMaterial({ color: '#242730', roughness: 0.42 });
    const rimMat = new THREE.MeshStandardMaterial({
      color: '#333742',
      emissive: '#f97316',
      emissiveIntensity: 0.0,
      roughness: 0.35,
    });
    const brassDiskMat = new THREE.MeshStandardMaterial({
      color: '#d4b26e',
      emissive: '#f59e0b',
      emissiveIntensity: 0.0,
      metalness: 0.8,
      roughness: 0.25,
    });
    const plusMat = new THREE.MeshStandardMaterial({ color: '#e9e4d8', roughness: 0.45 });

    const cylGeo = new THREE.CylinderGeometry(5.6, 5.6, 7.6, 40);
    const cyl = new THREE.Mesh(cylGeo, bodyMat);
    cyl.position.set(0, 5.4, -1.0);
    cyl.castShadow = true;

    const rimGeo = new THREE.TorusGeometry(5.4, 0.28, 8, 40);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.set(0, 9.2, -1.0);

    const holeGeo = new THREE.CircleGeometry(1.5, 24);
    const hole = new THREE.Mesh(holeGeo, brassDiskMat);
    hole.rotation.x = -Math.PI / 2;
    hole.position.set(0, 9.23, -1.0);

    const p1 = makeBox(0.35, 0.06, 1.6, plusMat, -3.2, 9.22, -1.0);
    const p2 = makeBox(1.6, 0.06, 0.35, plusMat, -3.2, 9.22, -1.0);

    group.add(base, cyl, rim, hole, p1, p2);
    disposables.push(
      pcbTex, baseSide, baseTop, baseGeo, bodyMat, rimMat, brassDiskMat, plusMat,
      cylGeo, rimGeo, holeGeo, p1.geometry, p2.geometry,
    );

    addSot23(4.2, 1.6, 4.5, 0);
    addSmd0603(-4.0, 1.6, 4.4, 0, false);
    addPinHeader('sig', new THREE.Vector3(-1.27, 1.6, 5.6));
    addPinHeader('gnd', new THREE.Vector3(1.27, 1.6, 5.6));

    updateVisual = ({ toneFreq, digitalVal }) => {
      const active = (toneFreq ?? 0) > 0 || (digitalVal ?? 0) > 0;
      rimMat.emissiveIntensity = active ? 2.2 : 0.0;
      brassDiskMat.emissiveIntensity = active ? 1.1 : 0.0;
    };
  } else if (comp.type === 'neopixel') {
    const ringShape = new THREE.Shape();
    ringShape.absarc(0, 0, 13.5, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(0, 0, 7.2, 0, Math.PI * 2, true);
    ringShape.holes.push(hole);
    const ringGeo = new THREE.ExtrudeGeometry(ringShape, {
      depth: 1.6,
      bevelEnabled: false,
      curveSegments: 40,
    });
    ringGeo.rotateX(-Math.PI / 2);
    const ringTex = createCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#181b22';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(217,181,106,0.45)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, w * 0.37, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 22px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('WS2812B-8', w / 2, h * 0.34);
      ctx.font = '700 18px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('5V  IN  GND', w / 2, h * 0.87);
    }, 'comp_neopixel_ring');
    const ringMatSide = new THREE.MeshStandardMaterial({ color: '#161920', roughness: 0.54 });
    const ringMatTop = new THREE.MeshStandardMaterial({ map: ringTex, roughness: 0.52 });
    const ring = new THREE.Mesh(ringGeo, ringMatSide);
    ring.castShadow = true;
    const ringSilkGeo = new THREE.RingGeometry(7.25, 13.45, 48);
    const ringSilk = new THREE.Mesh(ringSilkGeo, ringMatTop);
    ringSilk.rotation.x = -Math.PI / 2;
    ringSilk.position.y = 1.612;
    ringSilk.layers.set(1);
    const copperTraceGeo = new THREE.RingGeometry(9.6, 10.7, 48);
    const copperTrace = new THREE.Mesh(copperTraceGeo, sharedPadMat);
    copperTrace.rotation.x = -Math.PI / 2;
    copperTrace.position.y = 1.622;
    copperTrace.layers.set(1);
    const viaRingGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.12, 10);
    const viaInst = new THREE.InstancedMesh(viaRingGeo, sharedPadMat, 16);
    const neoDummy = new THREE.Object3D();
    for (let v = 0; v < 16; v++) {
      const va = (v / 16) * Math.PI * 2 + Math.PI / 16;
      const r = v % 2 === 0 ? 8.1 : 12.2;
      neoDummy.position.set(Math.cos(va) * r, 1.64, Math.sin(va) * r);
      neoDummy.updateMatrix();
      viaInst.setMatrixAt(v, neoDummy.matrix);
    }
    viaInst.instanceMatrix.needsUpdate = true;
    viaInst.computeBoundingSphere();
    group.add(ring, ringSilk, copperTrace, viaInst);
    disposables.push(ringGeo, ringSilkGeo, ringTex, ringMatSide, ringMatTop, copperTraceGeo, viaRingGeo);

    const caseMat = new THREE.MeshStandardMaterial({ color: '#f3f1ea', roughness: 0.42 });
    const chipMats: Array<{ mat: THREE.MeshStandardMaterial; halo: THREE.Sprite }> = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const cx = Math.cos(a) * 10.2;
      const cz = Math.sin(a) * 10.2;
      const body = makeBox(3.5, 1.15, 3.5, caseMat, cx, 1.6, cz);
      body.rotation.y = -a;
      const lensMat = new THREE.MeshStandardMaterial({
        color: '#e9e6df',
        emissive: '#000000',
        emissiveIntensity: 0.05,
        roughness: 0.2,
      });
      const lensGeo = new THREE.CylinderGeometry(1.15, 1.15, 0.36, 20);
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.set(cx, 2.82, cz);
      const halo = createHaloSprite('#ffffff', 16, 0);
      halo.position.set(cx, 4.0, cz);

      // SMD 0603 decoupling capacitor beside every second LED
      if (i % 2 === 0) {
        const aMid = a + Math.PI / 8;
        addSmd0603(Math.cos(aMid) * 10.2, 1.6, Math.sin(aMid) * 10.2, -aMid, true);
      }

      group.add(body, lens, halo);
      chipMats.push({ mat: lensMat, halo });
      disposables.push(body.geometry, lensGeo, lensMat, halo.material);
    }
    disposables.push(caseMat);

    addPinHeader('vcc', new THREE.Vector3(-2.54, 1.6, 11.4));
    addPinHeader('din', new THREE.Vector3(0, 1.6, 11.4));
    addPinHeader('gnd', new THREE.Vector3(2.54, 1.6, 11.4));

    updateVisual = ({ neopixelColors }) => {
      if (!neopixelColors) return;
      chipMats.forEach(({ mat, halo }, idx) => {
        const hex = neopixelColors[idx] || '#18181B';
        const on = hex !== '#18181B';
        mat.emissive.set(hex);
        mat.color.set(on ? hex : '#e9e6df');
        mat.emissiveIntensity = on ? 1.8 : 0.05;
        (halo.material as THREE.SpriteMaterial).color.set(hex);
        (halo.material as THREE.SpriteMaterial).opacity = on ? 0.72 : 0;
      });
    };
  } else if (comp.type === 'relay') {
    const pcbTex = createCanvasTex(860, 340, (ctx, w, h) => {
      ctx.fillStyle = '#25509c';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'relay',
        traceLight: 'rgba(147, 197, 253, 0.28)',
        traceCount: 24,
        viaCount: 20,
        footprints: [[660, 120, 96, 124]],
        pin1Pads: [[w - 50, 118, 22]],
      });
      ctx.fillStyle = 'rgba(255,255,255,0.94)';
      ctx.font = '700 34px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('1 RELAY 5V', 58, h - 38);
      ctx.font = '700 22px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('NO  COM  NC', 74, 42);
      ctx.fillText('VCC  GND  IN', w - 135, 305);
      // HV isolation courtyard & silkscreen warning stripes
      ctx.strokeStyle = 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 6;
      ctx.strokeRect(210, 36, 390, 268);
      ctx.strokeStyle = '#fbbf24';
      ctx.setLineDash([12, 8]);
      ctx.strokeRect(200, 26, 410, 288);
      ctx.setLineDash([]);
    }, 'comp_relay_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#1e4282', roughness: 0.55 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.55 });
    const pcbGeo = new THREE.BoxGeometry(43, 1.6, 17);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const cubeTex = createCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#2f63d0';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.94)';
      ctx.textAlign = 'center';
      ctx.font = '700 64px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('SRD-05VDC', w / 2, 180);
      ctx.font = '600 48px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('10A 250VAC', w / 2, 290);
      ctx.fillText('10A 30VDC', w / 2, 364);
    }, 'comp_relay_cube');
    const cubeSide = new THREE.MeshStandardMaterial({ color: '#2f63d0', roughness: 0.42 });
    const cubeTop = new THREE.MeshStandardMaterial({ map: cubeTex, roughness: 0.42 });
    const cubeGeo = new THREE.BoxGeometry(19, 15.2, 15.2);
    const cube = new THREE.Mesh(cubeGeo, [cubeSide, cubeSide, cubeTop, cubeSide, cubeSide, cubeSide]);
    cube.position.set(-2, 9.2, 0);
    cube.castShadow = true;

    // Detailed 3-pole green screw terminal block with 3 metallic slotted screws
    const termMat = new THREE.MeshStandardMaterial({ color: '#168049', roughness: 0.45 });
    const term = makeBox(8.2, 9.6, 15, termMat, -16.5, 1.6, 0);
    const holePortMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.9 });
    for (const tz of [-4.8, 0, 4.8]) {
      const screwHeadGeo = new THREE.CylinderGeometry(1.5, 1.5, 0.7, 16);
      const screwHead = new THREE.Mesh(screwHeadGeo, silverLeadMat);
      screwHead.position.set(-16.5, 11.4, tz);
      const slot = makeBox(2.2, 0.35, 0.45, holePortMat, -16.5, 11.72, tz);
      const port = makeBox(0.5, 3.2, 3.2, holePortMat, -20.5, 4.8, tz);
      group.add(screwHead, slot, port);
      disposables.push(screwHeadGeo, slot.geometry, port.geometry);
    }

    // Optocoupler PC817 IC + 3-Lead SOT-23 Driver Transistor (Q1) + Isolation Slot + Diode + Dual LEDs
    const opto = makeBox(4.6, 2.2, 6.2, smdPkgMat, 11.5, 1.6, -2.5);
    const isoSlot = makeBox(1.2, 0.25, 11.2, holePortMat, 8.2, 1.48, 0);
    const diode = makeBox(3.4, 1.4, 1.8, smdPkgMat, 11.0, 1.6, 4.8);
    const diodeEndL = makeBox(0.36, 0.9, 1.45, silverLeadMat, 9.22, 1.6, 4.8);
    const diodeEndR = makeBox(0.36, 0.9, 1.45, silverLeadMat, 12.78, 1.6, 4.8);
    const pwrLedMat = new THREE.MeshStandardMaterial({ color: '#22c55e', emissive: '#22c55e', emissiveIntensity: 1.0 });
    const pwrLed = makeBox(1.6, 0.8, 1.0, pwrLedMat, 14.5, 1.6, -5.0);
    const ledMat = new THREE.MeshStandardMaterial({ color: '#e8392e', emissive: '#e8392e', emissiveIntensity: 0.08 });
    const led = makeBox(1.8, 1.0, 1.2, ledMat, 14.5, 1.6, 4.2);
    const halo = createHaloSprite('#e8392e', 14, 0);
    halo.position.set(14.5, 3.2, 4.2);

    group.add(pcb, cube, term, opto, isoSlot, diode, diodeEndL, diodeEndR, pwrLed, led, halo);
    addSot23(11.2, 1.6, 1.4, 0);
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, cubeTex, cubeSide, cubeTop, cubeGeo,
      termMat, term.geometry, holePortMat, opto.geometry, isoSlot.geometry,
      diode.geometry, diodeEndL.geometry, diodeEndR.geometry, pwrLedMat, pwrLed.geometry, ledMat, led.geometry, halo.material,
    );

    // Make green 3-pole screw terminal ports NO / COM / NC directly wirable + copper ferrule contacts!
    for (const [tz, portKey] of [
      [-4.8, 'no'],
      [0, 'com'],
      [4.8, 'nc'],
    ] as const) {
      const ferruleGeo = new THREE.CylinderGeometry(1.1, 1.1, 0.45, 14);
      ferruleGeo.rotateZ(Math.PI / 2);
      const ferrule = new THREE.Mesh(ferruleGeo, sharedPadMat);
      ferrule.position.set(-20.6, 4.8, tz);
      group.add(ferrule);
      disposables.push(ferruleGeo);
      addPinHeader(portKey, new THREE.Vector3(-20.6, 4.8, tz), {
        withHeader: false,
        hitHeightOffset: 0.7,
        normal: new THREE.Vector3(-1, 0, 0),
      });
    }

    addSmd0603(15.2, 1.6, -2.0, Math.PI / 2, false);
    addSmd0603(15.2, 1.6, 1.5, Math.PI / 2, false);
    addCatalogMountingHoles(1.6);
    addPinHeader('vcc', new THREE.Vector3(19.6, 1.6, -2.54));
    addPinHeader('gnd', new THREE.Vector3(19.6, 1.6, 0));
    addPinHeader('in', new THREE.Vector3(19.6, 1.6, 2.54));

    updateVisual = ({ digitalVal }) => {
      ledMat.emissiveIntensity = digitalVal ? 1.8 : 0.08;
      (halo.material as THREE.SpriteMaterial).opacity = digitalVal ? 0.65 : 0;
    };
  } else if (comp.type === 'ldr') {
    const pcbTex = createCanvasTex(256, 512, (ctx, w, h) => {
      ctx.fillStyle = '#1e40af';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'ldr',
        traceLight: 'rgba(147, 197, 253, 0.25)',
        traceCount: 16,
        viaCount: 14,
        footprints: [[w / 2, 288, 168, 86], [w / 2, 388, 102, 74]],
        pin1Pads: [[w / 2 - 46, h - 68, 18]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 4;
      ctx.strokeRect(12, 12, w - 24, h - 24);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('LDR LIGHT', w / 2, 180);
      ctx.font = '600 24px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('VCC GND AO', w / 2, h - 38);
    }, 'comp_ldr_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#173187', roughness: 0.5 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.5 });
    const pcbGeo = new THREE.BoxGeometry(14, 1.6, 32);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const ldrTopTex = createCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#d97706';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#991b1b';
      ctx.lineWidth = 14;
      ctx.beginPath();
      for (let y = 36; y <= h - 36; y += 34) {
        ctx.moveTo(28, y);
        ctx.bezierCurveTo(95, y - 16, 160, y + 16, w - 28, y);
      }
      ctx.stroke();
    }, 'comp_ldr_top');
    const ldrSideMat = new THREE.MeshStandardMaterial({ color: '#d4b886', roughness: 0.45 });
    const ldrTopMat = new THREE.MeshStandardMaterial({ map: ldrTopTex, roughness: 0.35 });
    const ldrGeo = new THREE.CylinderGeometry(2.8, 2.8, 1.8, 24);
    const ldrCell = new THREE.Mesh(ldrGeo, [ldrSideMat, ldrTopMat, ldrSideMat]);
    ldrCell.position.set(0, 3.6, -12.6);
    const ldrLegL = makeBox(0.45, 2.0, 0.45, silverLeadMat, -1.3, 1.6, -12.6);
    const ldrLegR = makeBox(0.45, 2.0, 0.45, silverLeadMat, 1.3, 1.6, -12.6);

    const potMat = new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.4 });
    const pot = makeBox(9.2, 4.8, 4.8, potMat, 0, 1.6, 2.0);
    const brassScrewGeo = new THREE.CylinderGeometry(1.1, 1.1, 0.6, 16);
    const brassScrew = new THREE.Mesh(brassScrewGeo, goldPinMat);
    brassScrew.position.set(-3.2, 6.5, 2.0);
    const trimSlot = makeBox(1.6, 0.14, 0.32, smdPkgMat, -3.2, 6.76, 2.0);
    const lm393 = makeBox(5.2, 1.5, 4.0, smdPkgMat, 0, 1.6, 8.2);
    const pwrLedMat = new THREE.MeshStandardMaterial({ color: '#22c55e', emissive: '#22c55e', emissiveIntensity: 0.9 });
    const pwrLed = makeBox(1.4, 0.6, 0.8, pwrLedMat, 4.6, 1.6, 8.2);

    group.add(pcb, ldrCell, ldrLegL, ldrLegR, pot, brassScrew, trimSlot, lm393, pwrLed);
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, ldrTopTex, ldrSideMat, ldrTopMat, ldrGeo,
      ldrLegL.geometry, ldrLegR.geometry, potMat, pot.geometry, brassScrewGeo, trimSlot.geometry,
      lm393.geometry, pwrLed.geometry, pwrLedMat,
    );

    addSmd0603(-4.6, 1.6, 8.2, 0, false);
    addCatalogMountingHoles(1.6);
    addPinHeader('vcc', new THREE.Vector3(-2.54, 1.6, 14.0));
    addPinHeader('gnd', new THREE.Vector3(0, 1.6, 14.0));
    addPinHeader('ao', new THREE.Vector3(2.54, 1.6, 14.0));
  } else if (comp.type === 'pir') {
    const pcbTex = createCanvasTex(512, 384, (ctx, w, h) => {
      ctx.fillStyle = '#157539';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'pir',
        traceLight: 'rgba(134, 239, 172, 0.25)',
        traceCount: 18,
        viaCount: 16,
        pin1Pads: [[w / 2 - 42, h - 52, 20]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 4;
      ctx.strokeRect(18, 18, w - 36, h - 36);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('HC-SR501 PIR', w / 2, 48);
      ctx.font = '700 18px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('Sx', 56, 326);
      ctx.fillText('Tx', 56, 76);
      ctx.fillText('H / L', w - 58, 326);
      ctx.font = '700 24px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('VCC  OUT  GND', w / 2, h - 22);
    }, 'comp_pir_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#115e2d', roughness: 0.55 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.55 });
    const pcbGeo = new THREE.BoxGeometry(32, 1.6, 24);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const domeMat = new THREE.MeshStandardMaterial({
      color: '#f8fafc',
      roughness: 0.32,
      transparent: true,
      opacity: 0.88,
      flatShading: true,
    });
    const collarMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.45 });
    const rim = makeBox(23.5, 3.2, 23.5, collarMat, 0, 1.6, -0.5);
    const domeGeo = new THREE.IcosahedronGeometry(11.3, 1);
    const dome = new THREE.Mesh(domeGeo, domeMat);
    dome.position.set(0, 5.2, -0.5);
    // Concentric Fresnel lens facet bands
    const fresnelRing1Geo = new THREE.TorusGeometry(9.6, 0.22, 8, 28);
    const fresnelRing1 = new THREE.Mesh(fresnelRing1Geo, collarMat);
    fresnelRing1.rotation.x = Math.PI / 2;
    fresnelRing1.position.set(0, 10.6, -0.5);
    const fresnelRing2Geo = new THREE.TorusGeometry(6.2, 0.22, 8, 24);
    const fresnelRing2 = new THREE.Mesh(fresnelRing2Geo, collarMat);
    fresnelRing2.rotation.x = Math.PI / 2;
    fresnelRing2.position.set(0, 14.3, -0.5);

    // Dual orange sensitivity/delay trimmer pots + trigger jumper cap
    const trimMat = new THREE.MeshStandardMaterial({ color: '#ea580c', roughness: 0.4 });
    const trim1 = makeBox(4.8, 2.8, 4.8, trimMat, -13.6, 1.6, 7.6);
    const trim2 = makeBox(4.8, 2.8, 4.8, trimMat, -13.6, 1.6, -7.6);
    const jumperMat = new THREE.MeshStandardMaterial({ color: '#eab308', roughness: 0.45 });
    const jumper = makeBox(4.4, 3.2, 2.4, jumperMat, 13.4, 1.6, 7.6);

    const indMat = new THREE.MeshStandardMaterial({ color: '#ef4444', emissive: '#ef4444', emissiveIntensity: 0.05 });
    const indGeo = new THREE.SphereGeometry(1.5, 10, 10);
    const ind = new THREE.Mesh(indGeo, indMat);
    ind.position.set(0, 4.8, -0.5);
    // Animated wide-angle PIR infrared detection wave pulses along local +Y frontAxis
    const pirWaves = createPulsingSignalWaves({
      colorIdle: '#f59e0b',
      colorActive: '#ef4444',
      startY: 16.0,
      travelMm: 40,
      minRadius: 8.0,
      maxRadius: 23.0,
      offsetZ: -0.5,
      waveCount: 3,
    });

    group.add(pcb, rim, dome, fresnelRing1, fresnelRing2, trim1, trim2, jumper, ind, pirWaves.group);
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, domeMat, collarMat, rim.geometry, domeGeo,
      fresnelRing1Geo, fresnelRing2Geo,
      trimMat, trim1.geometry, trim2.geometry, jumperMat, jumper.geometry, indMat, indGeo,
      ...pirWaves.disposables,
    );

    addCatalogMountingHoles(1.6);
    addPinHeader('vcc', new THREE.Vector3(-2.54, 1.6, 10.6));
    addPinHeader('out', new THREE.Vector3(0, 1.6, 10.6));
    addPinHeader('gnd', new THREE.Vector3(2.54, 1.6, 10.6));

    updateVisual = ({ motionDetected, digitalVal, showInteractionZone }) => {
      const triggered = Boolean(motionDetected || digitalVal);
      indMat.emissiveIntensity = triggered ? 2.4 : 0.05;
      pirWaves.setState(Boolean(showInteractionZone || triggered), triggered);
    };
    tickVisual = (dt) => {
      pirWaves.tick(dt);
    };
  } else if (comp.type === 'microsd') {
    const pcbTex = createCanvasTex(384, 672, (ctx, w, h) => {
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'microsd',
        traceLight: 'rgba(191, 219, 254, 0.25)',
        traceCount: 22,
        viaCount: 18,
        footprints: [[w * 0.3, h * 0.61, 102, 58], [w * 0.7, h * 0.64, 86, 138]],
        pin1Pads: [[90, h - 78, 20]],
      });
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 4;
      ctx.strokeRect(18, 18, w - 36, h - 36);
      ctx.fillStyle = 'rgba(255,255,255,0.94)';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('MicroSD SPI', w / 2, h - 104);
      ctx.font = '600 22px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('VCC GND MISO MOSI SCK CS', w / 2, h - 46);
    }, 'comp_microsd_pcb');
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#183eb0', roughness: 0.5 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.5 });
    const pcbGeo = new THREE.BoxGeometry(24, 1.6, 42);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const steelMat = new THREE.MeshStandardMaterial({ color: '#d8dce3', metalness: 0.88, roughness: 0.22 });
    const cardMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.42 });
    const cardAccentMat = new THREE.MeshStandardMaterial({ color: '#ef4444', roughness: 0.45 });
    const cage = makeBox(15.2, 2.2, 16.5, steelMat, 0, 1.6, -9);
    const card = makeBox(11.0, 0.9, 15.0, cardMat, 0, 2.0, -14.0);
    const cardStripe = makeBox(10.6, 0.12, 3.2, cardAccentMat, 0, 2.92, -18.8);
    // AMS1117 3.3V regulator + 74LVC125A buffer IC
    const ams = makeBox(6.4, 1.4, 3.6, smdPkgMat, -4.8, 1.6, 4.5);
    const buf = makeBox(5.2, 1.2, 8.6, smdPkgMat, 4.8, 1.6, 6.0);
    const sdLedMat = new THREE.MeshStandardMaterial({
      color: '#10b981',
      emissive: '#10b981',
      emissiveIntensity: 0.08,
      roughness: 0.25,
    });
    const sdLed = makeBox(1.8, 0.7, 1.1, sdLedMat, 0, 1.6, 12.2);

    group.add(pcb, cage, card, cardStripe, ams, buf, sdLed);
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, steelMat, cage.geometry, cardMat, card.geometry,
      cardAccentMat, cardStripe.geometry, ams.geometry, buf.geometry, sdLedMat, sdLed.geometry,
    );

    addSmd0603(-5.0, 1.6, 11.2, 0, true);
    addSmd0603(-5.0, 1.6, 13.5, 0, false);
    addCatalogMountingHoles(1.6);
    addPinHeader('vcc', new THREE.Vector3(-6.35, 1.6, 18.8));
    addPinHeader('gnd', new THREE.Vector3(-3.81, 1.6, 18.8));
    addPinHeader('miso', new THREE.Vector3(-1.27, 1.6, 18.8));
    addPinHeader('mosi', new THREE.Vector3(1.27, 1.6, 18.8));
    addPinHeader('sck', new THREE.Vector3(3.81, 1.6, 18.8));
    addPinHeader('cs', new THREE.Vector3(6.35, 1.6, 18.8));

    updateVisual = ({ sdActive }) => {
      sdLedMat.emissiveIntensity = sdActive ? 2.6 : 0.08;
    };
  } else if (comp.type === 'battery18650') {
    const cradleMat = new THREE.MeshStandardMaterial({ color: '#1b1d24', roughness: 0.62 });
    const cellTex = createCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#059669';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#047857';
      ctx.fillRect(0, 0, w, 46);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 48px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('18650 3.7V', w / 2, h / 2 - 12);
      ctx.font = '600 34px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('3000mAh Li-Ion', w / 2, h / 2 + 44);
    }, 'comp_18650_cell');
    const cellMat = new THREE.MeshStandardMaterial({ map: cellTex, roughness: 0.28, metalness: 0.16 });
    const steelMat = new THREE.MeshStandardMaterial({ color: '#d8dce3', metalness: 0.88, roughness: 0.22 });
    const brassMat = new THREE.MeshStandardMaterial({ color: '#d4b26e', metalness: 0.85, roughness: 0.22 });

    // Molded cradle floor + left/right retention walls + front/back caps
    const floor = makeBox(21, 2.2, 76, cradleMat, 0, 0, -1.5);
    const wallL = makeBox(2.0, 14.5, 76, cradleMat, -9.5, 2.2, -1.5);
    const wallR = makeBox(2.0, 14.5, 76, cradleMat, 9.5, 2.2, -1.5);
    const capF = makeBox(21, 16.5, 2.8, cradleMat, 0, 0, 35.2);
    const capB = makeBox(21, 16.5, 2.8, cradleMat, 0, 0, -38.2);

    const cellGeo = new THREE.CylinderGeometry(9, 9, 64.5, 32);
    const cell = new THREE.Mesh(cellGeo, cellMat);
    cell.rotation.x = Math.PI / 2;
    cell.position.set(0, 11.4, -1.2);
    cell.castShadow = true;

    const capGeo = new THREE.CylinderGeometry(4.2, 4.2, 1.4, 20);
    const cap = new THREE.Mesh(capGeo, steelMat);
    cap.rotation.x = Math.PI / 2;
    cap.position.set(0, 11.4, 31.6);

    // Helical coiled negative contact spring at back end
    const springPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 36; i++) {
      const t = i / 36;
      const a = t * Math.PI * 6;
      const r = 4.4 * (1 - t * 0.55);
      springPts.push(new THREE.Vector3(Math.cos(a) * r, 11.4 + Math.sin(a) * r, -36.6 + t * 3.2));
    }
    const springCurve = new THREE.CatmullRomCurve3(springPts);
    const springGeo = new THREE.TubeGeometry(springCurve, 40, 0.35, 6, false);
    const spring = new THREE.Mesh(springGeo, steelMat);
    const posPlate = makeBox(7.2, 7.2, 0.7, brassMat, 0, 11.4, 33.4);

    // Front power exit block with permanent 2-pin male header
    const termBlk = makeBox(11.0, 3.2, 6.2, cradleMat, 0, 0, 38.0);

    group.add(floor, wallL, wallR, capF, capB, cell, cap, spring, posPlate, termBlk);
    disposables.push(
      cradleMat, cellTex, cellMat, steelMat, brassMat,
      floor.geometry, wallL.geometry, wallR.geometry, capF.geometry, capB.geometry,
      cellGeo, capGeo, springGeo, posPlate.geometry, termBlk.geometry,
    );

    addPinHeader('vcc', new THREE.Vector3(-2.54, 3.2, 38.4));
    addPinHeader('gnd', new THREE.Vector3(2.54, 3.2, 38.4));
  } else if (comp.type === 'radar') {
    // 24GHz mmWave / RCWL Doppler Radar PCB with gold spiral patch antenna, RF shield & live detection LED
    const radarTex = createCanvasTex(512, 256, (ctx, cw, ch) => {
      ctx.fillStyle = '#0f2544';
      ctx.fillRect(0, 0, cw, ch);
      paintModulePcbDetails(ctx, cw, ch, {
        seedKey: 'radar',
        traceLight: 'rgba(147, 197, 253, 0.22)',
        traceCount: 16,
        viaCount: 14,
        footprints: [[386, 102, 152, 130]],
        pin1Pads: [[298, 228, 18]],
      });
      // Perimeter RF stitching ground vias
      for (let rx = 24; rx <= cw - 24; rx += 28) {
        for (const ry of [16, ch - 16]) {
          ctx.fillStyle = '#d4af37';
          ctx.beginPath();
          ctx.arc(rx, ry, 4.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0f2544';
          ctx.beginPath();
          ctx.arc(rx, ry, 1.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 4;
      ctx.strokeRect(8, 8, cw - 16, ch - 16);

      // Gold 24GHz microwave spiral/meander patch antenna on left & center
      ctx.strokeStyle = '#d4af37';
      ctx.lineWidth = 7;
      ctx.beginPath();
      const cx = 148;
      const cy = ch / 2;
      for (let i = 0; i < 42; i++) {
        const ang = i * 0.45;
        const r = 10 + i * 1.9;
        const px = cx + Math.cos(ang) * r;
        const py = cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();

      // Secondary patch dipole array bars
      ctx.fillStyle = '#d4af37';
      for (let k = 0; k < 4; k++) {
        ctx.fillRect(268 + k * 24, 38, 12, 76);
      }
      ctx.fillRect(268, 72, 86, 8);

      // Silkscreen legends
      ctx.fillStyle = '#e8eef7';
      ctx.font = '700 22px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('24GHz RADAR', 274, 152);
      ctx.font = '600 15px "JetBrains Mono", monospace';
      ctx.fillStyle = '#93c5fd';
      ctx.fillText('VCC  OUT  GND', 268, 224);
    }, 'comp_radar_pcb');
    const pcbMat = new THREE.MeshStandardMaterial({ map: radarTex, roughness: 0.48, metalness: 0.14 });
    const pcbEdgeMat = new THREE.MeshStandardMaterial({ color: '#0c1d36', roughness: 0.6 });
    const pcb = new THREE.Mesh(new THREE.BoxGeometry(36, 1.6, 18), [
      pcbEdgeMat, pcbEdgeMat, pcbMat, pcbEdgeMat, pcbEdgeMat, pcbEdgeMat,
    ]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const shieldMat = new THREE.MeshStandardMaterial({ color: '#c4cad4', roughness: 0.24, metalness: 0.86 });
    const shieldCan = makeBox(10.5, 2.4, 9.0, shieldMat, 9.2, 1.6, -1.8);
    const chipMat = new THREE.MeshStandardMaterial({ color: '#1b1d24', roughness: 0.42 });
    const ic = makeBox(3.4, 0.9, 3.4, chipMat, 1.2, 1.6, -3.5);
    const trimMat = new THREE.MeshStandardMaterial({ color: '#d4af37', roughness: 0.25, metalness: 0.9 });
    const holeL = new THREE.Mesh(new THREE.RingGeometry(1.1, 2.0, 20), trimMat);
    holeL.rotation.x = -Math.PI / 2;
    holeL.position.set(-15.5, 1.63, 0);
    const holeR = holeL.clone();
    holeR.position.set(15.5, 1.63, 0);

    const statusLedMat = new THREE.MeshStandardMaterial({
      color: '#f59e0b',
      emissive: '#f59e0b',
      emissiveIntensity: 0.12,
      roughness: 0.2,
    });
    const statusLed = makeBox(1.8, 0.9, 1.2, statusLedMat, 1.4, 1.6, 2.8);
    const radarHalo = createHaloSprite('#f59e0b', 16, 0);
    radarHalo.position.set(1.4, 4.2, 2.8);

    // Animated 24GHz mmWave radar wave pulses radiating along local +Y frontAxis
    const radarWaves = createPulsingSignalWaves({
      colorIdle: '#38bdf8',
      colorActive: '#f59e0b',
      startY: 3.2,
      travelMm: 48,
      minRadius: 5.5,
      maxRadius: 21.5,
      offsetX: -4.0,
      waveCount: 3,
    });

    addSmd0603(2.8, 1.6, -0.4, 0, true);
    addSmd0603(2.8, 1.6, 4.4, Math.PI / 2, false);

    group.add(pcb, shieldCan, ic, holeL, holeR, statusLed, radarHalo, radarWaves.group);
    disposables.push(
      radarTex, pcbMat, pcbEdgeMat, shieldMat, chipMat, trimMat, statusLedMat,
      pcb.geometry, shieldCan.geometry, ic.geometry, holeL.geometry, statusLed.geometry,
      radarHalo.material, ...radarWaves.disposables,
    );

    addPinHeader('vcc', new THREE.Vector3(3.2, 1.6, 7.2));
    addPinHeader('out', new THREE.Vector3(5.74, 1.6, 7.2));
    addPinHeader('gnd', new THREE.Vector3(8.28, 1.6, 7.2));

    updateVisual = ({ radarDetected, showInteractionZone }) => {
      const active = Boolean(radarDetected);
      statusLedMat.emissiveIntensity = active ? 2.4 : 0.12;
      radarHalo.material.opacity = active ? 0.65 : 0;
      radarWaves.setState(Boolean(showInteractionZone || active), active);
    };
    tickVisual = (dt) => {
      radarWaves.tick(dt);
    };
  } else if (comp.type === 'water_pump') {
    // Realistic 5V Centrifugal/Submersible Water Pump with Clear Impeller Chamber, Suction Strainer, Dynamic Hose & Parabolic Water Jet
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#1e3a4c', roughness: 0.48, metalness: 0.14 });
    const darkMat = new THREE.MeshStandardMaterial({ color: '#17202a', roughness: 0.64, metalness: 0.1 });
    const metalMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.25, metalness: 0.85 });
    const acrylicHeadMat = new THREE.MeshStandardMaterial({
      color: '#e0f2fe',
      roughness: 0.12,
      metalness: 0.08,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    const impellerMat = new THREE.MeshStandardMaterial({ color: '#38bdf8', roughness: 0.28, metalness: 0.15 });
    const hoseMat = new THREE.MeshStandardMaterial({
      color: '#bae6fd',
      roughness: 0.2,
      metalness: 0.04,
      transparent: true,
      opacity: 0.62,
    });
    const waterJetMat = new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: '#0284c7',
      emissiveIntensity: 0.85,
      roughness: 0.12,
      transparent: true,
      opacity: 0,
    });
    const splashMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ledMat = new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: '#0284c7',
      emissiveIntensity: 0.08,
      roughness: 0.2,
    });

    // Mounting foot cradle + rubber isolation pads
    const baseFoot = makeBox(24, 2.6, 22, darkMat, 0, 0, -2);
    const cylinderGeo = new THREE.CylinderGeometry(10.5, 10.8, 18.5, 28);
    const mainCan = new THREE.Mesh(cylinderGeo, bodyMat);
    mainCan.position.set(0, 11.8, -2);
    mainCan.castShadow = true;

    const topCapGeo = new THREE.CylinderGeometry(10.6, 10.6, 2.0, 28);
    const topCap = new THREE.Mesh(topCapGeo, metalMat);
    topCap.position.set(0, 22.0, -2);
    topCap.castShadow = true;

    // Clear polycarbonate impeller chamber on top + spinning 6-blade centrifugal rotor inside
    const voluteGeo = new THREE.CylinderGeometry(8.8, 9.2, 5.2, 26);
    const volute = new THREE.Mesh(voluteGeo, acrylicHeadMat);
    volute.position.set(0, 25.5, -2);
    volute.renderOrder = 3;

    const impellerGroup = new THREE.Group();
    impellerGroup.position.set(0, 25.2, -2);
    const impHubGeo = new THREE.CylinderGeometry(2.1, 2.1, 3.6, 16);
    const impHub = new THREE.Mesh(impHubGeo, metalMat);
    const bladeGeo = new THREE.BoxGeometry(6.8, 2.8, 0.7);
    for (let i = 0; i < 6; i++) {
      const ang = (i * Math.PI) / 3;
      const blade = new THREE.Mesh(bladeGeo, impellerMat);
      blade.position.set(Math.cos(ang) * 4.0, 0, Math.sin(ang) * 4.0);
      blade.rotation.y = -ang + 0.35;
      impellerGroup.add(blade);
    }
    impellerGroup.add(impHub);

    // Intake snout (-X) + stainless mesh strainer basket
    const intakeGeo = new THREE.CylinderGeometry(4.0, 4.3, 5.2, 20);
    intakeGeo.rotateZ(Math.PI / 2);
    const intake = new THREE.Mesh(intakeGeo, darkMat);
    intake.position.set(-12.2, 8.8, -2);

    const strainerGeo = new THREE.CylinderGeometry(4.4, 4.4, 3.2, 16);
    strainerGeo.rotateZ(Math.PI / 2);
    const strainer = new THREE.Mesh(strainerGeo, metalMat);
    strainer.position.set(-14.6, 8.8, -2);

    // Top discharge barb
    const barbGeo = new THREE.CylinderGeometry(2.3, 2.7, 5.0, 16);
    const barb = new THREE.Mesh(barbGeo, darkMat);
    barb.position.set(3.2, 29.4, -2);

    // Primed suction supply cup + water column feeding into intake strainer (within footprint)
    const sumpCupGeo = new THREE.CylinderGeometry(4.4, 4.1, 11.2, 18, 1, true);
    const sumpCup = new THREE.Mesh(sumpCupGeo, acrylicHeadMat);
    sumpCup.position.set(-16.6, 5.6, -2);
    const sumpBaseGeo = new THREE.CylinderGeometry(4.3, 4.3, 1.0, 18);
    const sumpBase = new THREE.Mesh(sumpBaseGeo, darkMat);
    sumpBase.position.set(-16.6, 0.5, -2);
    const sumpWaterMat = new THREE.MeshStandardMaterial({
      color: '#0ea5e9',
      emissive: '#0284c7',
      emissiveIntensity: 0.16,
      roughness: 0.14,
      transparent: true,
      opacity: 0.68,
    });
    const sumpWaterGeo = new THREE.CylinderGeometry(3.8, 3.8, 8.6, 18);
    const sumpWater = new THREE.Mesh(sumpWaterGeo, sumpWaterMat);
    sumpWater.position.set(-16.6, 4.9, -2);
    const suctionElbowGeo = new THREE.CylinderGeometry(2.0, 2.0, 4.2, 12);
    const suctionElbow = new THREE.Mesh(suctionElbowGeo, darkMat);
    suctionElbow.position.set(-16.6, 8.8, -2);

    let hoseMesh: THREE.Mesh;
    let jetMesh: THREE.Mesh;
    const nozzleClipGeo = new THREE.TorusGeometry(2.2, 0.45, 8, 18);
    nozzleClipGeo.rotateX(Math.PI / 2);
    const nozzleClip = new THREE.Mesh(nozzleClipGeo, metalMat);
    nozzleClip.visible = false;

    const splashGeo = new THREE.RingGeometry(1.4, 4.0, 24);
    const splashMesh = new THREE.Mesh(splashGeo, splashMat);
    splashMesh.rotation.x = -Math.PI / 2;
    splashMesh.position.set(3.2, 0.35, 22.0);
    splashMesh.visible = false;

    let lastTargetKey = '';
    const buildDynamicPipeAndJet = (
      targetLocal: THREE.Vector3 | null,
      waterSurfaceLocalY = 8,
      tankRimTopLocalY = 33.4,
    ) => {
      const nextKey = targetLocal
        ? `T:${targetLocal.x.toFixed(1)},${targetLocal.y.toFixed(1)},${targetLocal.z.toFixed(1)},${waterSurfaceLocalY.toFixed(1)},${tankRimTopLocalY.toFixed(1)}`
        : 'NONE';
      if (nextKey === lastTargetKey) return;
      lastTargetKey = nextKey;

      let hoseCurve: THREE.CatmullRomCurve3;
      let jetCurve: THREE.CatmullRomCurve3;

      if (targetLocal) {
        const tankCenter = targetLocal.clone();
        const dirXZ = new THREE.Vector3(tankCenter.x - 3.2, 0, tankCenter.z + 2);
        const horizDist = Math.max(1, dirXZ.length());
        dirXZ.divideScalar(horizDist);

        // Arch over the tank rim cleanly (never clipping through side/top frame rails)
        const rimClearY = Math.max(39.6, tankRimTopLocalY + 6.2, tankCenter.y + 6.5);
        const dropOffset = Math.max(4.5, Math.min(11.5, horizDist * 0.28));
        const spoutPt = new THREE.Vector3(
          tankCenter.x - dirXZ.x * dropOffset,
          Math.max(33.4, tankRimTopLocalY + 0.35),
          tankCenter.z - dirXZ.z * dropOffset,
        );
        const rimApproachDist = Math.max(4.0, horizDist - Math.min(19.5, horizDist * 0.48));
        const pumpExit = new THREE.Vector3(3.2, 31.0, -2);
        const mid1 = new THREE.Vector3(3.2, 37.8, -2).addScaledVector(dirXZ, Math.min(8, horizDist * 0.18));
        const archOverRim = new THREE.Vector3(
          3.2 + dirXZ.x * rimApproachDist,
          rimClearY,
          -2 + dirXZ.z * rimApproachDist,
        );
        const midAboveSpout = spoutPt.clone().add(new THREE.Vector3(0, 4.2, 0));

        hoseCurve = new THREE.CatmullRomCurve3([
          pumpExit,
          mid1,
          archOverRim,
          midAboveSpout,
          spoutPt,
        ]);

        nozzleClip.position.copy(spoutPt);
        nozzleClip.visible = true;

        const impactX = THREE.MathUtils.lerp(spoutPt.x, tankCenter.x, 0.28);
        const impactZ = THREE.MathUtils.lerp(spoutPt.z, tankCenter.z, 0.28);
        const surfaceY = Math.max(3.2, Math.min(spoutPt.y - 1.4, waterSurfaceLocalY));
        const jetMidY = (spoutPt.y + surfaceY) * 0.5;
        jetCurve = new THREE.CatmullRomCurve3([
          spoutPt,
          new THREE.Vector3(
            THREE.MathUtils.lerp(spoutPt.x, impactX, 0.5),
            jetMidY,
            THREE.MathUtils.lerp(spoutPt.z, impactZ, 0.5),
          ),
          new THREE.Vector3(impactX, surfaceY, impactZ),
        ]);
        splashMesh.position.set(impactX, surfaceY + 0.16, impactZ);
      } else {
        nozzleClip.visible = false;
        // Standalone free-nozzle + true projectile gravity parabola spilling onto workbench floor
        hoseCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(3.2, 31.0, -2),
          new THREE.Vector3(3.2, 36.2, 2.0),
          new THREE.Vector3(3.2, 34.4, 9.2),
          new THREE.Vector3(3.2, 29.2, 13.8),
        ]);
        const pts: THREE.Vector3[] = [];
        const x0 = 3.2;
        const y0 = 29.2;
        const z0 = 13.8;
        const vz = 16.5;
        const vy = -4.0;
        const g = 74.0;
        const totalT = (-vy + Math.sqrt(vy * vy + 2 * g * (y0 - 0.5))) / g;
        for (let i = 0; i <= 10; i++) {
          const t = (i / 10) * totalT;
          pts.push(new THREE.Vector3(x0, Math.max(0.4, y0 + vy * t - 0.5 * g * t * t), z0 + vz * t));
        }
        jetCurve = new THREE.CatmullRomCurve3(pts);
        splashMesh.position.set(x0, 0.35, z0 + vz * totalT);
      }

      const nextHoseGeo = new THREE.TubeGeometry(hoseCurve, 34, 1.85, 12, false);
      const nextJetGeo = new THREE.TubeGeometry(jetCurve, 22, 1.12, 10, false);
      disposables.push(nextHoseGeo, nextJetGeo);

      if (hoseMesh) {
        hoseMesh.geometry.dispose();
        hoseMesh.geometry = nextHoseGeo;
      } else {
        hoseMesh = new THREE.Mesh(nextHoseGeo, hoseMat);
        hoseMesh.castShadow = true;
      }
      if (jetMesh) {
        jetMesh.geometry.dispose();
        jetMesh.geometry = nextJetGeo;
      } else {
        jetMesh = new THREE.Mesh(nextJetGeo, waterJetMat);
        jetMesh.visible = false;
      }
    };

    buildDynamicPipeAndJet(null, 8, 33.4);
    setPumpTarget = (targetInCompLocal, waterSurfaceLocalY, tankRimTopLocalY) => {
      buildDynamicPipeAndJet(targetInCompLocal, waterSurfaceLocalY, tankRimTopLocalY);
    };

    const statusLed = makeBox(2.2, 1.1, 2.2, ledMat, -5.2, 23.2, -2);
    const pumpHalo = createHaloSprite('#38bdf8', 13, 0);
    pumpHalo.position.set(-5.2, 26.2, -2);

    // Metallic nameplate badge + intake louver grille + stainless hose clamp
    const pumpPlateTex = createCanvasTex(256, 128, (ctx, w, h) => {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 5;
      ctx.strokeRect(8, 8, w - 16, h - 16);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 30px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('DC 5V PUMP', w / 2, 52);
      ctx.fillStyle = '#7dd3fc';
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillText('120L/H · CENTRIF', w / 2, 92);
    }, 'comp_pump_plate');
    const pumpPlateMat = new THREE.MeshStandardMaterial({ map: pumpPlateTex, roughness: 0.32 });
    const pumpPlate = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 5.8), pumpPlateMat);
    pumpPlate.position.set(0, 13.0, 8.85);

    const clampGeo = new THREE.TorusGeometry(2.55, 0.45, 10, 22);
    clampGeo.rotateX(Math.PI / 2);
    const hoseClamp = new THREE.Mesh(clampGeo, metalMat);
    hoseClamp.position.set(3.2, 30.8, -2);
    const clampScrew = makeBox(1.8, 1.1, 1.4, metalMat, 5.6, 30.3, -2);

    const grilleInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.45, 7.2, 0.8), darkMat, 3);
    const pumpDummy = new THREE.Object3D();
    [-1.8, 0, 1.8].forEach((gz, idx) => {
      pumpDummy.position.set(-16.1, 8.8, -2 + gz);
      pumpDummy.updateMatrix();
      grilleInst.setMatrixAt(idx, pumpDummy.matrix);
    });
    grilleInst.instanceMatrix.needsUpdate = true;
    grilleInst.computeBoundingSphere();

    // Rear terminal block with 3-pin header
    const termBlk = makeBox(11.5, 3.0, 5.8, darkMat, 0, 0, -14.8);

    group.add(
      baseFoot, mainCan, topCap, impellerGroup, volute, intake, strainer, barb,
      sumpCup, sumpBase, sumpWater, suctionElbow, nozzleClip,
      hoseMesh!, jetMesh!, splashMesh, statusLed, pumpHalo,
      pumpPlate, hoseClamp, clampScrew, grilleInst, termBlk,
    );
    disposables.push(
      bodyMat, darkMat, metalMat, acrylicHeadMat, impellerMat, hoseMat, waterJetMat, splashMat, ledMat,
      sumpWaterMat, baseFoot.geometry, cylinderGeo, topCapGeo, voluteGeo, impHubGeo, bladeGeo, intakeGeo, strainerGeo, barbGeo,
      sumpCupGeo, sumpBaseGeo, sumpWaterGeo, suctionElbowGeo, nozzleClipGeo,
      splashGeo, statusLed.geometry, pumpHalo.material, termBlk.geometry,
      pumpPlateTex, pumpPlateMat, pumpPlate.geometry, clampGeo, clampScrew.geometry, grilleInst.geometry,
    );

    addPinHeader('vcc', new THREE.Vector3(-2.54, 3.0, -14.8));
    addPinHeader('in', new THREE.Vector3(0, 3.0, -14.8));
    addPinHeader('gnd', new THREE.Vector3(2.54, 3.0, -14.8));

    let curPumpFlow = 0;
    let impellerOmega = 0;
    let ripplePhase = 0;
    updateVisual = ({ pumpFlow, digitalVal, pwmDuty }) => {
      const flow = pumpFlow !== undefined ? pumpFlow : Math.max(digitalVal ?? 0, (pwmDuty ?? 0) / 255);
      curPumpFlow = Math.max(0, Math.min(1, flow));
      const active = curPumpFlow > 0.05;
      jetMesh!.visible = active;
      splashMesh.visible = active;
      waterJetMat.opacity = active ? 0.58 + curPumpFlow * 0.35 : 0;
      ledMat.emissiveIntensity = active ? 2.2 : 0.08;
      pumpHalo.material.opacity = active ? 0.6 : 0;
    };
    tickVisual = (dt) => {
      const targetOmega = curPumpFlow > 0.02 ? 8 + curPumpFlow * 28 : 0;
      impellerOmega += (targetOmega - impellerOmega) * Math.min(1, dt * 4.5);
      if (impellerOmega > 0.1) {
        impellerGroup.rotation.y += dt * impellerOmega;
      }
      if (curPumpFlow > 0.02) {
        ripplePhase = (ripplePhase + dt * 2.4) % 1;
        splashMesh.scale.setScalar(0.75 + ripplePhase * 0.9);
        splashMat.opacity = (1 - ripplePhase) * 0.55 * curPumpFlow;
      } else {
        splashMat.opacity = 0;
      }
    };
  } else if (comp.type === 'robot_arm') {
    // Articulated 2-DOF Desktop Servo Robotic Gripper Arm
    const baseMat = new THREE.MeshStandardMaterial({ color: '#272c36', roughness: 0.62, metalness: 0.18 });
    const alumMat = new THREE.MeshStandardMaterial({ color: '#d4dce6', roughness: 0.28, metalness: 0.78 });
    const accentMat = new THREE.MeshStandardMaterial({ color: '#ea580c', roughness: 0.42, metalness: 0.22 });
    const servoHousingMat = new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.38 });
    const rubberMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.88, metalness: 0.04 });
    const boltMat = new THREE.MeshStandardMaterial({ color: '#d4af37', roughness: 0.25, metalness: 0.9 });

    // Heavy circular turntable base (grounded at y = 0)
    const plinthGeo = new THREE.CylinderGeometry(16.5, 18.0, 4.5, 28);
    const plinth = new THREE.Mesh(plinthGeo, baseMat);
    plinth.position.y = 2.25;
    plinth.castShadow = true;

    const collarGeo = new THREE.CylinderGeometry(12.2, 13.0, 2.4, 24);
    const collar = new THREE.Mesh(collarGeo, accentMat);
    collar.position.y = 5.6;

    // 4 decorative brass base mounting bolts (InstancedMesh)
    const boltGeo = new THREE.CylinderGeometry(1.0, 1.0, 0.9, 10);
    const boltsInst = new THREE.InstancedMesh(boltGeo, boltMat, 4);
    const armDummy = new THREE.Object3D();
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.PI / 4;
      armDummy.position.set(Math.cos(ang) * 14.5, 4.7, Math.sin(ang) * 14.5);
      armDummy.updateMatrix();
      boltsInst.setMatrixAt(i, armDummy.matrix);
    }
    boltsInst.instanceMatrix.needsUpdate = true;
    boltsInst.computeBoundingSphere();
    group.add(boltsInst);

    // Rotating turret group (yaw controlled by BASE servo GPIO)
    const turretGroup = new THREE.Group();
    turretGroup.position.set(0, 6.8, 0);

    const turretHub = makeBox(13, 8.5, 11, baseMat, 0, 0, 0);
    const shoulderServo = makeBox(4.8, 7.6, 8.4, servoHousingMat, -8.2, 2.2, 0);
    const elbowServo = makeBox(4.6, 7.2, 8.0, servoHousingMat, 7.8, 23.6, -5.6);
    const shoulderDrumGeo = new THREE.CylinderGeometry(3.4, 3.4, 14.4, 18);
    shoulderDrumGeo.rotateZ(Math.PI / 2);
    const shoulderDrum = new THREE.Mesh(shoulderDrumGeo, accentMat);
    shoulderDrum.position.set(0, 6.2, 0);

    // Lower dual anodized aluminum arms angled upward & slightly back
    const lowerArmL = makeBox(2.2, 22, 4.6, alumMat, -5.6, 6.2, -1.0);
    lowerArmL.rotation.x = -0.22;
    const lowerArmR = makeBox(2.2, 22, 4.6, alumMat, 5.6, 6.2, -1.0);
    lowerArmR.rotation.x = -0.22;

    // Elbow joint drum
    const elbowDrumGeo = new THREE.CylinderGeometry(2.8, 2.8, 13.6, 18);
    elbowDrumGeo.rotateZ(Math.PI / 2);
    const elbowDrum = new THREE.Mesh(elbowDrumGeo, accentMat);
    elbowDrum.position.set(0, 27.2, -5.6);

    // Upper forearm reaching forward (+Z)
    const forearm = makeBox(7.2, 4.2, 22.0, alumMat, 0, 25.2, 4.8);
    const wristServo = makeBox(6.8, 4.6, 5.2, servoHousingMat, 0, 26.8, 14.2);
    const wristBlock = makeBox(11.0, 5.4, 6.0, baseMat, 0, 24.4, 16.5);

    // Articulated dual-jaw pincer gripper (controlled by GRIP servo GPIO)
    const leftJawPivot = new THREE.Group();
    leftJawPivot.position.set(-4.2, 26.8, 19.2);
    const leftFinger = makeBox(1.8, 3.2, 10.5, accentMat, -0.5, -1.6, 4.8);
    const leftPad = makeBox(1.1, 3.0, 5.2, rubberMat, 0.5, -1.5, 7.6);
    leftJawPivot.add(leftFinger, leftPad);

    const rightJawPivot = new THREE.Group();
    rightJawPivot.position.set(4.2, 26.8, 19.2);
    const rightFinger = makeBox(1.8, 3.2, 10.5, accentMat, 0.5, -1.6, 4.8);
    const rightPad = makeBox(1.1, 3.0, 5.2, rubberMat, -0.5, -1.5, 7.6);
    rightJawPivot.add(rightFinger, rightPad);

    turretGroup.add(
      turretHub,
      shoulderServo,
      elbowServo,
      shoulderDrum,
      lowerArmL,
      lowerArmR,
      elbowDrum,
      forearm,
      wristServo,
      wristBlock,
      leftJawPivot,
      rightJawPivot,
    );

    // Rear 4-pin PWM control terminal block
    const ctrlBlk = makeBox(14.0, 3.2, 5.4, baseMat, 0, 0, -18.2);

    // Translucent 180-deg reach envelope ring on workbench (+Z forward sweep)
    const reachArcGeo = new THREE.RingGeometry(23.5, 48.0, 32, 1, Math.PI, Math.PI);
    const reachArcMat = new THREE.MeshBasicMaterial({
      color: '#ea580c',
      transparent: true,
      opacity: 0.14,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const reachRimGeo = new THREE.RingGeometry(46.8, 48.2, 32, 1, Math.PI, Math.PI);
    const reachRimMat = new THREE.MeshBasicMaterial({
      color: '#ea580c',
      transparent: true,
      opacity: 0.44,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const reachArcGroup = new THREE.Group();
    reachArcGroup.visible = false;
    reachArcGroup.position.set(0, 0.55, 0);
    const reachFill = new THREE.Mesh(reachArcGeo, reachArcMat);
    reachFill.rotation.x = -Math.PI / 2;
    reachFill.renderOrder = 4;
    const reachRim = new THREE.Mesh(reachRimGeo, reachRimMat);
    reachRim.rotation.x = -Math.PI / 2;
    reachRim.renderOrder = 4;
    reachArcGroup.add(reachFill, reachRim);

    group.add(plinth, collar, turretGroup, ctrlBlk, reachArcGroup);
    disposables.push(
      baseMat, alumMat, accentMat, servoHousingMat, rubberMat, boltMat,
      plinthGeo, collarGeo, boltGeo, turretHub.geometry, shoulderServo.geometry,
      elbowServo.geometry, shoulderDrumGeo, lowerArmL.geometry, lowerArmR.geometry,
      elbowDrumGeo, forearm.geometry, wristServo.geometry, wristBlock.geometry,
      leftFinger.geometry, leftPad.geometry, rightFinger.geometry, rightPad.geometry,
      ctrlBlk.geometry, reachArcGeo, reachArcMat, reachRimGeo, reachRimMat,
    );

    addPinHeader('vcc', new THREE.Vector3(-3.81, 3.2, -18.2));
    addPinHeader('base', new THREE.Vector3(-1.27, 3.2, -18.2));
    addPinHeader('grip', new THREE.Vector3(1.27, 3.2, -18.2));
    addPinHeader('gnd', new THREE.Vector3(3.81, 3.2, -18.2));

    let targetBaseDeg = 90;
    let curBaseDeg = 90;
    let targetGripDeg = 90;
    let curGripDeg = 90;
    let armInitialized = false;
    const applyArmAngles = (baseDeg: number, gripDeg: number) => {
      turretGroup.rotation.y = ((baseDeg - 90) * Math.PI) / 180;
      const spread = -0.06 + (Math.max(0, Math.min(180, gripDeg)) / 180) * 0.54;
      leftJawPivot.rotation.y = -spread;
      rightJawPivot.rotation.y = spread;
    };
    updateVisual = ({ armBaseAngle, armGripAngle, servoAngle, showInteractionZone }) => {
      targetBaseDeg = Math.max(0, Math.min(180, armBaseAngle ?? servoAngle ?? 90));
      targetGripDeg = Math.max(0, Math.min(180, armGripAngle ?? 90));
      reachArcGroup.visible = Boolean(showInteractionZone);
      if (!armInitialized) {
        armInitialized = true;
        curBaseDeg = targetBaseDeg;
        curGripDeg = targetGripDeg;
        applyArmAngles(curBaseDeg, curGripDeg);
      }
    };
    tickVisual = (dt) => {
      const dBase = targetBaseDeg - curBaseDeg;
      const dGrip = targetGripDeg - curGripDeg;
      if (Math.abs(dBase) > 0.05 || Math.abs(dGrip) > 0.05) {
        curBaseDeg += Math.sign(dBase) * Math.min(Math.abs(dBase), dt * 380);
        curGripDeg += Math.sign(dGrip) * Math.min(Math.abs(dGrip), dt * 420);
        applyArmAngles(curBaseDeg, curGripDeg);
      }
    };
  } else if (comp.type === 'mosfet_driver') {
    // N-Channel Logic-Level MOSFET Power Driver (IRLZ44N + Flyback Diode + Gate LED)
    const tex = createCanvasTex(512, 384, (ctx, w, h) => {
      ctx.fillStyle = '#0f2942';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, {
        seedKey: 'mosfet_driver',
        traceLight: 'rgba(147, 197, 253, 0.25)',
        traceCount: 18,
        viaCount: 14,
      });
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 30px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('MOSFET 30A DRIVER', w / 2, 48);
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillText('SIG   VIN   GND        LOAD', w / 2, h - 26);
    }, 'comp_mosfet_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#0a1f33', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(24, 1.6, 19);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const heatMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.85, roughness: 0.25 });
    const mosfetMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.4 });
    const termMat = new THREE.MeshStandardMaterial({ color: '#15803d', roughness: 0.45 });
    const diodeMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.35 });
    const gateLedMat = new THREE.MeshStandardMaterial({
      color: '#f97316',
      emissive: '#ea580c',
      emissiveIntensity: 0.1,
      roughness: 0.2,
    });

    const fetBody = makeBox(10.0, 5.2, 4.4, mosfetMat, -1.5, 3.1, -1.5);
    const fetTab = makeBox(10.2, 8.6, 1.1, heatMat, -1.5, 3.1, -4.0);
    const tabHoleMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.85 });
    const tabHoleGeo = new THREE.CylinderGeometry(1.55, 1.55, 1.18, 16);
    tabHoleGeo.rotateX(Math.PI / 2);
    const tabHole = new THREE.Mesh(tabHoleGeo, tabHoleMat);
    tabHole.position.set(-1.5, 9.7, -4.0);
    for (const lx of [-4.04, -1.5, 1.04]) {
      const fLeg = makeBox(0.75, 1.65, 0.55, silverLeadMat, lx, 1.6, -1.5);
      const fPad = makeBox(1.5, 0.08, 1.5, sharedPadMat, lx, 1.6, -1.5);
      group.add(fLeg, fPad);
      disposables.push(fLeg.geometry, fPad.geometry);
    }

    const flyback = makeBox(4.8, 2.2, 2.5, diodeMat, -4.5, 2.1, 3.2);
    const diodeStripe = makeBox(0.8, 2.25, 2.55, heatMat, -6.2, 2.1, 3.2);
    for (const dx of [-7.5, -1.5]) {
      const dLeadH = makeBox(1.2, 0.45, 0.45, silverLeadMat, dx + (dx < -4.5 ? 0.5 : -0.5), 2.95, 3.2);
      const dLeadV = makeBox(0.45, 1.4, 0.45, silverLeadMat, dx, 1.6, 3.2);
      const dPad = makeBox(1.3, 0.08, 1.3, sharedPadMat, dx, 1.6, 3.2);
      group.add(dLeadH, dLeadV, dPad);
      disposables.push(dLeadH.geometry, dLeadV.geometry, dPad.geometry);
    }

    const term = makeBox(7.2, 5.8, 7.6, termMat, 7.6, 1.6, 0.5);
    for (const tz of [-1.4, 2.4]) {
      const scGeo = new THREE.CylinderGeometry(1.25, 1.25, 0.55, 14);
      const sc = new THREE.Mesh(scGeo, silverLeadMat);
      sc.position.set(7.6, 7.55, tz);
      const scSlot = makeBox(1.85, 0.28, 0.36, tabHoleMat, 7.6, 7.8, tz);
      group.add(sc, scSlot);
      disposables.push(scGeo, scSlot.geometry);
    }
    const outPort = makeBox(0.5, 3.0, 3.0, headerGrooveMat, 11.2, 4.5, 0.5);
    const ledLens = makeBox(1.8, 0.9, 1.2, gateLedMat, 1.8, 1.6, 3.6);
    const gateHalo = createHaloSprite('#f97316', 10, 0);
    gateHalo.position.set(1.8, 3.6, 3.6);

    group.add(pcb, fetBody, fetTab, tabHole, flyback, diodeStripe, term, outPort, ledLens, gateHalo);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, heatMat, mosfetMat, termMat, diodeMat, gateLedMat, tabHoleMat,
      fetBody.geometry, fetTab.geometry, tabHoleGeo, flyback.geometry, diodeStripe.geometry, term.geometry, outPort.geometry, ledLens.geometry, gateHalo.material,
    );

    addSmd0603(2.2, 1.6, -1.2, 0, false);
    addSmd0603(2.2, 1.6, 1.2, 0, false);
    addCatalogMountingHoles(1.6);
    addPinHeader('sig', new THREE.Vector3(-8.5, 1.6, 6.8));
    addPinHeader('vcc', new THREE.Vector3(-5.96, 1.6, 6.8));
    addPinHeader('gnd', new THREE.Vector3(-3.42, 1.6, 6.8));
    addPinHeader('out', new THREE.Vector3(11.2, 4.5, 0.5), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(1, 0, 0),
    });

    updateVisual = ({ digitalVal, pwmDuty }) => {
      const intensity = pwmDuty && pwmDuty > 0 ? (pwmDuty / 255) * 2.4 : digitalVal ? 2.4 : 0.1;
      gateLedMat.emissiveIntensity = intensity;
      gateHalo.material.opacity = intensity > 0.3 ? Math.min(0.65, intensity * 0.25) : 0;
    };
  } else if (comp.type === 'npn_transistor') {
    // 2N2222 / S8050 NPN Low-Side Transistor Breakout
    const tex = createCanvasTex(384, 384, (ctx, w, h) => {
      ctx.fillStyle = '#312e81';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'npn_transistor', traceCount: 12, viaCount: 10 });
      ctx.fillStyle = '#fff';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('2N2222 NPN', w / 2, 52);
      ctx.font = '600 24px "JetBrains Mono", monospace';
      ctx.fillText('B   C   V   G', w / 2, h - 28);
    }, 'comp_npn_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.52 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#1e1b4b', roughness: 0.58 });
    const pcbGeo = new THREE.BoxGeometry(18, 1.6, 20);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    // Complete solid D-shaped TO-92 epoxy package + beveled cap + 3 metal leads & gold solder pads
    const to92Mat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.4 });
    const to92Shape = new THREE.Shape();
    to92Shape.moveTo(-2.3, 0);
    to92Shape.absarc(0, 0, 2.3, Math.PI, 0, true);
    to92Shape.closePath();
    const to92Geo = new THREE.ExtrudeGeometry(to92Shape, {
      depth: 5.4,
      bevelEnabled: true,
      bevelThickness: 0.14,
      bevelSize: 0.12,
      bevelSegments: 2,
      curveSegments: 20,
    });
    to92Geo.rotateX(-Math.PI / 2);
    const to92 = new THREE.Mesh(to92Geo, to92Mat);
    to92.position.set(0, 4.6, -2.5);
    to92.castShadow = true;

    const ledMat = new THREE.MeshStandardMaterial({
      color: '#22c55e',
      emissive: '#16a34a',
      emissiveIntensity: 0.1,
      roughness: 0.2,
    });
    const led = makeBox(1.8, 0.9, 1.2, ledMat, 4.5, 1.6, 1.5);
    const baseRes = buildInlineResistor(disposables);
    baseRes.position.set(-4.6, 3.0, -1.6);
    // Resistor wire legs descending cleanly into gold solder pads on PCB
    for (const rx of [-7.5, -1.7]) {
      const rLegV = makeBox(0.42, 1.6, 0.42, silverLeadMat, rx, 1.6, -1.6);
      const rPad = makeBox(1.2, 0.08, 1.2, sharedPadMat, rx, 1.6, -1.6);
      group.add(rLegV, rPad);
      disposables.push(rLegV.geometry, rPad.geometry);
    }

    group.add(pcb, to92, led, baseRes);
    addSmd0603(4.5, 1.6, -2.4, 0, true);
    for (const lx of [-1.27, 0, 1.27]) {
      const leg = makeBox(0.45, 3.1, 0.45, silverLeadMat, lx, 1.6, -2.2);
      const pad = makeBox(1.05, 0.08, 1.05, sharedPadMat, lx, 1.6, -2.2);
      group.add(leg, pad);
      disposables.push(leg.geometry, pad.geometry);
    }
    disposables.push(tex, pcbGeo, pcbMatTop, pcbMatSide, to92Mat, to92Geo, ledMat, led.geometry);

    addPinHeader('base', new THREE.Vector3(-3.81, 1.6, 7.2));
    addPinHeader('collector', new THREE.Vector3(-1.27, 1.6, 7.2));
    addPinHeader('vcc', new THREE.Vector3(1.27, 1.6, 7.2));
    addPinHeader('gnd', new THREE.Vector3(3.81, 1.6, 7.2));

    updateVisual = ({ digitalVal, pwmDuty }) => {
      ledMat.emissiveIntensity = (digitalVal || (pwmDuty ?? 0) > 10) ? 2.2 : 0.1;
    };
  } else if (comp.type === 'motor_driver') {
    // L298N Dual H-Bridge Motor & Pump Driver Module
    const tex = createCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#991b1b';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'motor_driver', traceCount: 22, viaCount: 18 });
      ctx.fillStyle = '#fff';
      ctx.font = '700 36px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('L298N H-BRIDGE', w / 2, 52);
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillText('ENA IN1 IN2 IN3 IN4 ENB', w / 2, h - 26);
    }, 'comp_l298n_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#7f1d1d', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(44, 1.6, 44);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const heatMat = new THREE.MeshStandardMaterial({ color: '#1e293b', metalness: 0.65, roughness: 0.35 });
    const blueTermMat = new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.42 });
    const icMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.45 });
    const capMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.35 });
    const ledMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      emissive: '#dc2626',
      emissiveIntensity: 1.4,
      roughness: 0.25,
    });

    // Multi-fin aluminum heatsink + L298N Multiwatt15 IC
    const heatBack = makeBox(24, 24, 3.0, heatMat, 0, 1.6, -7.5);
    const icBody = makeBox(19.5, 16.5, 4.2, icMat, 0, 2.8, -4.0);
    for (let fx = -10.5; fx <= 10.5; fx += 3.5) {
      const fin = makeBox(1.2, 24, 7.5, heatMat, fx, 1.6, -12.5);
      group.add(fin);
      disposables.push(fin.geometry);
    }

    // Blue screw terminals (OUT A, Power shifted clear of ENA..ENB headers, OUT B)
    const termA = makeBox(7.2, 8.2, 13.0, blueTermMat, -16.8, 1.6, -2.0);
    const termB = makeBox(7.2, 8.2, 13.0, blueTermMat, 16.8, 1.6, -2.0);
    const termPwr = makeBox(12.6, 8.2, 7.2, blueTermMat, 9.5, 1.6, 14.8);
    const portA = makeBox(0.5, 3.0, 3.0, headerGrooveMat, -20.4, 5.2, -2.0);
    const portB = makeBox(0.5, 3.0, 3.0, headerGrooveMat, 20.4, 5.2, -2.0);
    const portVcc = makeBox(3.0, 3.0, 0.5, headerGrooveMat, 6.8, 5.2, 18.4);
    const portGnd = makeBox(3.0, 3.0, 0.5, headerGrooveMat, 12.2, 5.2, 18.4);

    const capGeo = new THREE.CylinderGeometry(3.6, 3.6, 9.2, 18);
    const cap1 = new THREE.Mesh(capGeo, capMat);
    cap1.position.set(-10.5, 6.2, 7.5);
    const cap2 = new THREE.Mesh(capGeo, capMat);
    cap2.position.set(10.5, 6.2, 7.5);
    const reg7805 = makeBox(9.2, 4.5, 4.5, icMat, 0, 1.6, 7.5);
    const pwrLed = makeBox(2.0, 0.9, 1.4, ledMat, -14.5, 1.6, 12.2);

    group.add(pcb, heatBack, icBody, termA, termB, termPwr, portA, portB, portVcc, portGnd, cap1, cap2, reg7805, pwrLed);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, heatMat, blueTermMat, icMat, capMat, ledMat,
      heatBack.geometry, icBody.geometry, termA.geometry, termB.geometry, termPwr.geometry,
      portA.geometry, portB.geometry, portVcc.geometry, portGnd.geometry,
      capGeo, reg7805.geometry, pwrLed.geometry,
    );

    addCatalogMountingHoles(1.6);
    addPinHeader('ena', new THREE.Vector3(-12.7, 1.6, 18.8));
    addPinHeader('in1', new THREE.Vector3(-10.16, 1.6, 18.8));
    addPinHeader('in2', new THREE.Vector3(-7.62, 1.6, 18.8));
    addPinHeader('in3', new THREE.Vector3(-5.08, 1.6, 18.8));
    addPinHeader('in4', new THREE.Vector3(-2.54, 1.6, 18.8));
    addPinHeader('enb', new THREE.Vector3(0, 1.6, 18.8));
    addPinHeader('vcc', new THREE.Vector3(6.8, 5.2, 18.4), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(0, 0, 1),
    });
    addPinHeader('gnd', new THREE.Vector3(12.2, 5.2, 18.4), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(0, 0, 1),
    });
    addPinHeader('out_a', new THREE.Vector3(-20.4, 5.2, -2.0), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(-1, 0, 0),
    });
    addPinHeader('out_b', new THREE.Vector3(20.4, 5.2, -2.0), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(1, 0, 0),
    });
  } else if (comp.type === 'water_level_sensor') {
    // Parallel Copper Trace Water Level Probe + LM393 Head Module
    const tex = createCanvasTex(320, 960, (ctx, w, h) => {
      ctx.fillStyle = '#b91c1c';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'water_level_sensor', traceCount: 14, viaCount: 10 });
      // Parallel alternating copper sensing traces down bottom 65% of probe
      const startY = Math.round(h * 0.34);
      const traceCount = 10;
      const pitch = (w - 56) / (traceCount - 1);
      for (let i = 0; i < traceCount; i++) {
        const tx = 28 + i * pitch;
        ctx.fillStyle = '#eab308';
        ctx.fillRect(tx - 5, i % 2 === 0 ? startY : startY + 28, 10, h - startY - 46);
      }
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('LEVEL PROBE', w / 2, 54);
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillText('40mm SCALE', w / 2, startY - 14);
    }, 'comp_water_lvl_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.44 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#7f1d1d', roughness: 0.54 });
    const pcbGeo = new THREE.BoxGeometry(20, 1.6, 62);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const icMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.45 });
    const trimMat = new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.4 });
    const ledMat = new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: '#0284c7',
      emissiveIntensity: 0.12,
      roughness: 0.2,
    });
    const waterFilmMat = new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: '#0284c7',
      emissiveIntensity: 0.35,
      transparent: true,
      opacity: 0.42,
      roughness: 0.1,
    });

    const lm393 = makeBox(5.2, 1.7, 5.2, icMat, -3.5, 1.6, -18.0);
    const trimPot = makeBox(6.8, 3.8, 6.8, trimMat, 4.2, 1.6, -18.0);
    const trigLed = makeBox(2.0, 0.9, 1.2, ledMat, 0, 1.6, -12.5);
    const waterFilmGeo = new THREE.BoxGeometry(19.2, 0.35, 38);
    waterFilmGeo.translate(0, 0, -19);
    const waterFilm = new THREE.Mesh(waterFilmGeo, waterFilmMat);
    waterFilm.position.set(0, 1.78, 30.0);
    waterFilm.scale.z = 0.25;

    group.add(pcb, lm393, trimPot, trigLed, waterFilm);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, icMat, trimMat, ledMat, waterFilmMat,
      lm393.geometry, trimPot.geometry, trigLed.geometry, waterFilmGeo,
    );

    addCatalogMountingHoles(1.6);
    addPinHeader('vcc', new THREE.Vector3(-3.81, 1.6, -28.0));
    addPinHeader('ao', new THREE.Vector3(-1.27, 1.6, -28.0));
    addPinHeader('do', new THREE.Vector3(1.27, 1.6, -28.0));
    addPinHeader('gnd', new THREE.Vector3(3.81, 1.6, -28.0));

    updateVisual = ({ waterLevelPct }) => {
      const pct = Math.max(0, Math.min(100, waterLevelPct ?? 25));
      waterFilm.visible = pct > 2;
      waterFilm.scale.z = Math.max(0.05, pct / 100);
      ledMat.emissiveIntensity = pct >= 60 ? 2.2 : 0.15 + (pct / 100) * 1.1;
    };
  } else if (comp.type === 'soil_moisture') {
    // Capacitive Soil Moisture Sensor v1.2 (NE555 + LDO)
    const tex = createCanvasTex(320, 1152, (ctx, w, h) => {
      ctx.fillStyle = '#18181b';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'soil_moisture', traceCount: 16, viaCount: 12 });
      ctx.strokeStyle = '#eab308';
      ctx.lineWidth = 4;
      ctx.strokeRect(26, 260, w - 52, h - 300);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('CAPACITIVE SOIL', w / 2, 54);
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillText('v1.2 · NE555', w / 2, 92);
    }, 'comp_soil_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#09090b', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(22, 1.6, 96);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const icMat = new THREE.MeshStandardMaterial({ color: '#27272a', roughness: 0.45 });
    const jstMat = new THREE.MeshStandardMaterial({ color: '#f1f5f9', roughness: 0.42 });
    const ne555 = makeBox(5.2, 1.6, 5.2, icMat, 0, 1.6, -28.0);
    const ldo = makeBox(3.4, 1.4, 3.0, icMat, 5.5, 1.6, -34.0);
    const jstHdr = makeBox(9.2, 4.2, 5.0, jstMat, 0, 1.6, -44.0);

    group.add(pcb, ne555, ldo, jstHdr);
    disposables.push(tex, pcbGeo, pcbMatTop, pcbMatSide, icMat, jstMat, ne555.geometry, ldo.geometry, jstHdr.geometry);

    addPinHeader('vcc', new THREE.Vector3(-2.54, 5.8, -44.0));
    addPinHeader('ao', new THREE.Vector3(0, 5.8, -44.0));
    addPinHeader('gnd', new THREE.Vector3(2.54, 5.8, -44.0));
  } else if (comp.type === 'ina219') {
    // INA219 I2C High-Side Current & Voltage Sensor
    const tex = createCanvasTex(384, 340, (ctx, w, h) => {
      ctx.fillStyle = '#0c4a6e';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'ina219', traceCount: 16, viaCount: 14 });
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 32px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('INA219 I2C', w / 2, 46);
      ctx.font = '600 22px "JetBrains Mono", monospace';
      ctx.fillText('R100 SHUNT', w / 2, h / 2 + 44);
    }, 'comp_ina219_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.46 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#082f49', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(25.5, 1.6, 22.5);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const icMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.45 });
    const shuntMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.35 });
    const termMat = new THREE.MeshStandardMaterial({ color: '#15803d', roughness: 0.45 });
    const chip = makeBox(3.4, 1.3, 3.0, icMat, -3.5, 1.6, 0);
    const shunt = makeBox(6.4, 1.2, 3.2, shuntMat, 4.2, 1.6, -1.5);
    const term = makeBox(8.6, 4.4, 5.2, termMat, 0, 1.6, -8.0);
    const vinpPort = makeBox(2.8, 2.8, 0.5, headerGrooveMat, -2.2, 3.8, -10.6);
    const vinmPort = makeBox(2.8, 2.8, 0.5, headerGrooveMat, 2.2, 3.8, -10.6);
    group.add(pcb, chip, shunt, term, vinpPort, vinmPort);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, icMat, shuntMat, termMat,
      chip.geometry, shunt.geometry, term.geometry, vinpPort.geometry, vinmPort.geometry,
    );

    addCatalogMountingHoles(1.6);
    addPinHeader('vcc', new THREE.Vector3(-5.08, 1.6, 8.8));
    addPinHeader('gnd', new THREE.Vector3(-2.54, 1.6, 8.8));
    addPinHeader('scl', new THREE.Vector3(0, 1.6, 8.8));
    addPinHeader('sda', new THREE.Vector3(2.54, 1.6, 8.8));
    addPinHeader('vin_p', new THREE.Vector3(-2.2, 3.8, -10.6), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(0, 0, -1),
    });
    addPinHeader('vin_m', new THREE.Vector3(2.2, 3.8, -10.6), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(0, 0, -1),
    });
  } else if (comp.type === 'solar_panel') {
    // 6V Monocrystalline Photovoltaic Solar Panel + Blocking Diode
    const pvTex = createCanvasTex(600, 480, (ctx, w, h) => {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      const cols = 6;
      const rows = 4;
      const pad = 16;
      const cw = (w - pad * 2) / cols;
      const ch = (h - pad * 2) / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const x = pad + c * cw + 3;
          const y = pad + r * ch + 3;
          const grad = ctx.createLinearGradient(x, y, x + cw - 6, y + ch - 6);
          grad.addColorStop(0, '#1e3a8a');
          grad.addColorStop(0.5, '#172554');
          grad.addColorStop(1, '#1e40af');
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, cw - 6, ch - 6);
          // Fine silver fingers + central busbar
          ctx.fillStyle = 'rgba(226, 232, 240, 0.72)';
          ctx.fillRect(x + (cw - 6) * 0.48, y, 2.5, ch - 6);
          ctx.fillStyle = 'rgba(226, 232, 240, 0.25)';
          for (let f = 1; f < 5; f++) {
            ctx.fillRect(x, y + ((ch - 6) * f) / 5, cw - 6, 1);
          }
        }
      }
    }, 'comp_solar_pv');
    const pvMat = new THREE.MeshStandardMaterial({ map: pvTex, roughness: 0.16, metalness: 0.25 });
    const frameMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.82, roughness: 0.24 });
    const jboxMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.55 });
    const pvLedMat = new THREE.MeshStandardMaterial({
      color: '#facc15',
      emissive: '#eab308',
      emissiveIntensity: 0.25,
      roughness: 0.2,
    });

    const basePlate = makeBox(60, 2.8, 48, frameMat, 0, 0, 0);
    const cellSlab = makeBox(56, 1.4, 44, pvMat, 0, 2.8, 0);
    const jbox = makeBox(14.0, 2.2, 8.0, jboxMat, 0, 2.8, -20.0);
    const pvLed = makeBox(2.0, 0.8, 1.2, pvLedMat, 5.2, 5.0, -20.0);

    group.add(basePlate, cellSlab, jbox, pvLed);
    disposables.push(pvTex, pvMat, frameMat, jboxMat, pvLedMat, basePlate.geometry, cellSlab.geometry, jbox.geometry, pvLed.geometry);

    addPinHeader('vpos', new THREE.Vector3(-2.54, 5.0, -20.0));
    addPinHeader('sense', new THREE.Vector3(0, 5.0, -20.0));
    addPinHeader('gnd', new THREE.Vector3(2.54, 5.0, -20.0));

    updateVisual = ({ lightLux }) => {
      const lux = lightLux ?? 500;
      const lvl = Math.max(0.05, Math.min(2.4, (lux / 900) * 2.2));
      pvLedMat.emissiveIntensity = lvl;
    };
  } else if (comp.type === 'tp4056_charger') {
    // TP4056 Li-Ion Solar/USB-C Charger + DW01A Protection Module
    const tex = createCanvasTex(448, 288, (ctx, w, h) => {
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'tp4056', traceCount: 16, viaCount: 12 });
      ctx.fillStyle = '#fff';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('TP4056 + DW01A', w / 2, 46);
      ctx.font = '600 20px "JetBrains Mono", monospace';
      ctx.fillText('IN+        B+   OUT+  GND', w / 2, h - 22);
    }, 'comp_tp4056_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#1e3a8a', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(28, 1.6, 18);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const icMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.45 });
    const usbMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.85, roughness: 0.25 });
    const chrgLedMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      emissive: '#dc2626',
      emissiveIntensity: 0.2,
      roughness: 0.2,
    });
    const doneLedMat = new THREE.MeshStandardMaterial({
      color: '#3b82f6',
      emissive: '#2563eb',
      emissiveIntensity: 0.9,
      roughness: 0.2,
    });

    const usbc = makeBox(7.2, 3.2, 8.8, usbMat, -10.5, 1.6, 0);
    const tpIc = makeBox(5.0, 1.5, 4.0, icMat, -1.5, 1.6, -1.5);
    const dw01 = makeBox(3.0, 1.2, 2.8, icMat, 5.5, 1.6, -2.5);
    const chrgLed = makeBox(1.6, 0.8, 1.0, chrgLedMat, -3.0, 1.6, 4.0);
    const doneLed = makeBox(1.6, 0.8, 1.0, doneLedMat, 0, 1.6, 4.0);

    group.add(pcb, usbc, tpIc, dw01, chrgLed, doneLed);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, icMat, usbMat, chrgLedMat, doneLedMat,
      usbc.geometry, tpIc.geometry, dw01.geometry, chrgLed.geometry, doneLed.geometry,
    );

    addPinHeader('in_pos', new THREE.Vector3(-7.62, 1.6, 6.8));
    addPinHeader('bat_pos', new THREE.Vector3(-2.54, 1.6, 6.8));
    addPinHeader('out_pos', new THREE.Vector3(2.54, 1.6, 6.8));
    addPinHeader('gnd', new THREE.Vector3(7.62, 1.6, 6.8));

    updateVisual = ({ chargeActive }) => {
      chrgLedMat.emissiveIntensity = chargeActive ? 2.2 : 0.15;
      doneLedMat.emissiveIntensity = chargeActive ? 0.15 : 1.5;
    };
  } else if (comp.type === 'buck_converter') {
    // LM2596 3A DC-DC Step-Down 5V Buck Converter
    const tex = createCanvasTex(512, 256, (ctx, w, h) => {
      ctx.fillStyle = '#1e3a8a';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'buck_converter', traceCount: 16, viaCount: 14 });
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('LM2596 5V BUCK', w / 2, 42);
      ctx.font = '600 20px "JetBrains Mono", monospace';
      ctx.fillText('IN+              GND              5V OUT', w / 2, h - 20);
    }, 'comp_buck_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#172554', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(43, 1.6, 21);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const indMat = new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.42 });
    const icMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.4 });
    const capMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.35 });
    const trimMat = new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.4 });
    const brassMat = new THREE.MeshStandardMaterial({ color: '#eab308', metalness: 0.85, roughness: 0.2 });
    const pwrLedMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      emissive: '#dc2626',
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });

    const inductor = makeBox(11.5, 6.2, 11.5, indMat, 5.5, 1.6, 0);
    const lmIc = makeBox(9.2, 4.5, 9.8, icMat, -6.8, 1.6, -2.5);
    const capGeo = new THREE.CylinderGeometry(3.8, 3.8, 10.2, 18);
    const capIn = new THREE.Mesh(capGeo, capMat);
    capIn.position.set(-14.5, 6.7, 2.0);
    const capOut = new THREE.Mesh(capGeo, capMat);
    capOut.position.set(14.5, 6.7, 2.0);
    const trim = makeBox(7.2, 8.2, 4.2, trimMat, -1.0, 1.6, 6.2);
    const screwGeo = new THREE.CylinderGeometry(1.1, 1.1, 1.2, 12);
    const screw = new THREE.Mesh(screwGeo, brassMat);
    screw.position.set(-3.2, 10.2, 6.2);
    const pwrLed = makeBox(1.8, 0.8, 1.2, pwrLedMat, 10.5, 1.6, 6.5);

    group.add(pcb, inductor, lmIc, capIn, capOut, trim, screw, pwrLed);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, indMat, icMat, capMat, trimMat, brassMat, pwrLedMat,
      inductor.geometry, lmIc.geometry, capGeo, trim.geometry, screwGeo, pwrLed.geometry,
    );

    addCatalogMountingHoles(1.6);
    addPinHeader('in_pos', new THREE.Vector3(-18.0, 1.6, -5.5));
    addPinHeader('gnd', new THREE.Vector3(-18.0, 1.6, 5.5));
    addPinHeader('out_pos', new THREE.Vector3(18.0, 1.6, -5.5));
  } else if (comp.type === 'boost_converter') {
    // MT3608 2A DC-DC Step-Up 3.7V -> 5V Boost Converter
    const tex = createCanvasTex(512, 256, (ctx, w, h) => {
      ctx.fillStyle = '#1d4ed8';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'boost_converter', traceCount: 16, viaCount: 12 });
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('MT3608 5V BOOST', w / 2, 42);
      ctx.font = '600 20px "JetBrains Mono", monospace';
      ctx.fillText('IN+  IN-           OUT+  OUT-', w / 2, h - 20);
    }, 'comp_boost_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.46 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#1e3a8a', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(36, 1.6, 17);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const indMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.42 });
    const icMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.4 });
    const trimMat = new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.38 });
    const brassMat = new THREE.MeshStandardMaterial({ color: '#eab308', metalness: 0.88, roughness: 0.2 });
    const diodeMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.36 });
    const silverMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.82, roughness: 0.25 });
    const pwrLedMat = new THREE.MeshStandardMaterial({
      color: '#22c55e',
      emissive: '#16a34a',
      emissiveIntensity: 1.35,
      roughness: 0.2,
    });

    const inductor = makeBox(8.2, 4.8, 8.2, indMat, -6.5, 1.6, 0);
    const mtIc = makeBox(3.4, 1.5, 3.0, icMat, 0.5, 1.6, -2.5);
    const diode = makeBox(4.8, 2.2, 2.8, diodeMat, 6.2, 1.6, -2.5);
    const diodeBand = makeBox(0.9, 2.25, 2.85, silverMat, 8.0, 1.6, -2.5);
    const trim = makeBox(8.6, 9.2, 4.2, trimMat, 1.5, 1.6, 4.2);
    const screwGeo = new THREE.CylinderGeometry(1.1, 1.1, 1.2, 12);
    const screw = new THREE.Mesh(screwGeo, brassMat);
    screw.position.set(4.6, 11.1, 4.2);
    const pwrLed = makeBox(1.8, 0.8, 1.2, pwrLedMat, 10.2, 1.6, 3.8);

    group.add(pcb, inductor, mtIc, diode, diodeBand, trim, screw, pwrLed);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, indMat, icMat, trimMat, brassMat, diodeMat, silverMat, pwrLedMat,
      inductor.geometry, mtIc.geometry, diode.geometry, diodeBand.geometry, trim.geometry, screwGeo, pwrLed.geometry,
    );

    addPinHeader('in_pos', new THREE.Vector3(-15.0, 1.6, -5.0));
    addPinHeader('in_neg', new THREE.Vector3(-15.0, 1.6, 5.0));
    addPinHeader('out_pos', new THREE.Vector3(15.0, 1.6, -5.0));
    addPinHeader('out_neg', new THREE.Vector3(15.0, 1.6, 5.0));
  } else if (comp.type === 'dc_power_12v') {
    // 12V 2A DC Power Supply Brick / 3S Pack with Barrel Jack & Rocker Switch
    const topTex = createCanvasTex(512, 256, (ctx, w, h) => {
      ctx.fillStyle = '#18181b';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#3f3f46';
      ctx.lineWidth = 6;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(24, 24, 16, h - 48);
      ctx.fillStyle = '#fafafa';
      ctx.font = '700 42px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('12V 2A DC SUPPLY', 58, 96);
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '600 24px "JetBrains Mono", monospace';
      ctx.fillText('REGULATED 3S / ADAPTER', 58, 146);
      ctx.fillStyle = '#fca5a5';
      ctx.fillText('+12V  /  GND', 58, 204);
    }, 'comp_dc12v_top');
    const bodySideMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.58, metalness: 0.14 });
    const bodyTopMat = new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.45, metalness: 0.12 });
    const bodyGeo = new THREE.BoxGeometry(38, 14.5, 25.5);
    const body = new THREE.Mesh(bodyGeo, [bodySideMat, bodySideMat, bodyTopMat, bodySideMat, bodySideMat, bodySideMat]);
    body.position.set(-2.5, 7.25, 0);
    body.castShadow = true;

    const termMat = new THREE.MeshStandardMaterial({ color: '#15803d', roughness: 0.45 });
    const jackMat = new THREE.MeshStandardMaterial({ color: '#09090b', roughness: 0.35 });
    const metalMat = new THREE.MeshStandardMaterial({ color: '#cbd5e1', metalness: 0.85, roughness: 0.22 });
    const switchMat = new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.38 });
    const ledMat = new THREE.MeshStandardMaterial({
      color: '#22c55e',
      emissive: '#16a34a',
      emissiveIntensity: 1.5,
      roughness: 0.2,
    });

    const termBlk = makeBox(6.2, 7.6, 13.5, termMat, 18.8, 0.2, 0);
    const vccPort = makeBox(0.5, 3.0, 3.0, headerGrooveMat, 21.9, 4.0, -4.2);
    const gndPort = makeBox(0.5, 3.0, 3.0, headerGrooveMat, 21.9, 4.0, 4.2);
    const barrelJack = makeBox(4.5, 8.0, 9.0, jackMat, -21.2, 2.2, 0);
    const jackRingGeo = new THREE.CylinderGeometry(2.6, 2.6, 1.4, 16);
    jackRingGeo.rotateZ(Math.PI / 2);
    const jackRing = new THREE.Mesh(jackRingGeo, metalMat);
    jackRing.position.set(-23.5, 6.2, 0);
    const rocker = makeBox(6.2, 2.2, 4.6, switchMat, 8.2, 14.5, -6.2);
    rocker.rotation.z = -0.18;
    const pwrLed = makeBox(2.2, 1.1, 2.2, ledMat, 8.2, 14.5, 6.2);

    group.add(body, termBlk, vccPort, gndPort, barrelJack, jackRing, rocker, pwrLed);
    disposables.push(
      topTex, bodySideMat, bodyTopMat, bodyGeo, termMat, jackMat, metalMat, switchMat, ledMat,
      termBlk.geometry, vccPort.geometry, gndPort.geometry, barrelJack.geometry, jackRingGeo, rocker.geometry, pwrLed.geometry,
    );

    addPinHeader('vcc', new THREE.Vector3(21.9, 4.0, -4.2), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(1, 0, 0),
    });
    addPinHeader('gnd', new THREE.Vector3(21.9, 4.0, 4.2), {
      withHeader: false,
      hitHeightOffset: 0.7,
      normal: new THREE.Vector3(1, 0, 0),
    });
  } else if (comp.type === 'level_shifter') {
    // 4-Channel Bi-Directional 3.3V <-> 5V BSS138 Logic Level Shifter
    const tex = createCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#991b1b';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'level_shifter', traceCount: 14, viaCount: 10 });
      ctx.fillStyle = '#fef2f2';
      ctx.font = '700 22px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('HV1  HV  HV2', w / 2, 34);
      ctx.font = '700 20px "JetBrains Mono", monospace';
      ctx.fillText('3.3V ↔ 5V', w / 2, h / 2 + 8);
      ctx.fillText('LV1 LV GND LV2', w / 2, h - 18);
    }, 'comp_level_shifter_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.46 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#7f1d1d', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(17, 1.6, 14);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const sotMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.35 });
    const resMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.4 });
    const padMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.85, roughness: 0.25 });

    const sotGeo = new THREE.BoxGeometry(2.4, 1.1, 1.6);
    const resGeo = new THREE.BoxGeometry(1.4, 0.7, 0.9);
    for (const sx of [-5.2, -1.8, 1.8, 5.2]) {
      const fet = new THREE.Mesh(sotGeo, sotMat);
      fet.position.set(sx, 2.15, 0);
      const rHi = new THREE.Mesh(resGeo, resMat);
      rHi.position.set(sx, 1.95, -2.4);
      const rLo = new THREE.Mesh(resGeo, resMat);
      rLo.position.set(sx, 1.95, 2.4);
      group.add(fet, rHi, rLo);
    }
    const barHi = makeBox(14.5, 0.25, 0.8, padMat, 0, 1.6, -5.2);
    const barLo = makeBox(14.5, 0.25, 0.8, padMat, 0, 1.6, 5.2);

    group.add(pcb, barHi, barLo);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, sotMat, resMat, padMat,
      sotGeo, resGeo, barHi.geometry, barLo.geometry,
    );

    addPinHeader('hv1', new THREE.Vector3(-5.4, 1.6, -5.2));
    addPinHeader('hv', new THREE.Vector3(0.0, 1.6, -5.2));
    addPinHeader('hv2', new THREE.Vector3(5.4, 1.6, -5.2));
    addPinHeader('lv1', new THREE.Vector3(-5.4, 1.6, 5.2));
    addPinHeader('lv', new THREE.Vector3(-1.8, 1.6, 5.2));
    addPinHeader('gnd', new THREE.Vector3(1.8, 1.6, 5.2));
    addPinHeader('lv2', new THREE.Vector3(5.4, 1.6, 5.2));
  } else if (comp.type === 'capacitor_module') {
    // 470uF Electrolytic Decoupling Capacitor + 1N5819 Schottky Flyback Diode Module
    const tex = createCanvasTex(384, 256, (ctx, w, h) => {
      ctx.fillStyle = '#0f766e';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'capacitor_module', traceCount: 12, viaCount: 10 });
      ctx.fillStyle = '#f0fdfa';
      ctx.font = '700 26px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('470µF + 1N5819', w / 2, 40);
      ctx.font = '600 20px "JetBrains Mono", monospace';
      ctx.fillText('5V  GND       FILT+  -', w / 2, h - 20);
    }, 'comp_cap_mod_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.46 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#115e59', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(24, 1.6, 16);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const capSleeveMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.34, metalness: 0.18 });
    const capTopMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', metalness: 0.9, roughness: 0.22 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', roughness: 0.3 });
    const diodeMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.35 });
    const ceramicMat = new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.4 });

    const capGeo = new THREE.CylinderGeometry(4.4, 4.4, 11.4, 22);
    const capBody = new THREE.Mesh(capGeo, capSleeveMat);
    capBody.position.set(-2.5, 7.3, 0);
    capBody.castShadow = true;
    const capCrownGeo = new THREE.CylinderGeometry(4.1, 4.1, 0.5, 22);
    const capCrown = new THREE.Mesh(capCrownGeo, capTopMat);
    capCrown.position.set(-2.5, 13.1, 0);
    const polarityBand = makeBox(1.1, 10.8, 0.7, stripeMat, -2.5, 1.8, 4.25);

    const diodeGeo = new THREE.CylinderGeometry(1.35, 1.35, 6.2, 14);
    diodeGeo.rotateX(Math.PI / 2);
    const flybackDiode = new THREE.Mesh(diodeGeo, diodeMat);
    flybackDiode.position.set(4.5, 3.2, 0);
    const bandGeo = new THREE.CylinderGeometry(1.4, 1.4, 1.1, 14);
    bandGeo.rotateX(Math.PI / 2);
    const cathodeBand = new THREE.Mesh(bandGeo, capTopMat);
    cathodeBand.position.set(4.5, 3.2, -1.9);

    const ceramicCap = makeBox(2.8, 4.2, 1.6, ceramicMat, 4.5, 1.6, 5.2);

    group.add(pcb, capBody, capCrown, polarityBand, flybackDiode, cathodeBand, ceramicCap);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, capSleeveMat, capTopMat, stripeMat, diodeMat, ceramicMat,
      capGeo, capCrownGeo, polarityBand.geometry, diodeGeo, bandGeo, ceramicCap.geometry,
    );

    addPinHeader('vcc', new THREE.Vector3(-9.5, 1.6, -4.2));
    addPinHeader('gnd', new THREE.Vector3(-9.5, 1.6, 4.2));
    addPinHeader('load_pos', new THREE.Vector3(9.5, 1.6, -4.2));
    addPinHeader('load_neg', new THREE.Vector3(9.5, 1.6, 4.2));
  } else if (comp.type === 'dc_fan') {
    // 40x40x12mm Brushless 5V DC Cooling Fan with 7-blade spinning impeller
    const shroudMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.48, metalness: 0.14 });
    const hubMat = new THREE.MeshStandardMaterial({ color: '#27272a', roughness: 0.4, metalness: 0.22 });
    const bladeMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.36, metalness: 0.25 });
    const labelTex = createCanvasTex(128, 128, (ctx, w, h) => {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 52, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 22px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('5V FAN', w / 2, h / 2 - 4);
      ctx.fillStyle = '#fb923c';
      ctx.font = '600 16px "JetBrains Mono", monospace';
      ctx.fillText('4010 DC', w / 2, h / 2 + 20);
    }, 'comp_dcfan_label');
    const hubCapMat = new THREE.MeshStandardMaterial({ map: labelTex, roughness: 0.35 });

    // Hollow rectangular shroud with circular 36mm bore (extruded cleanly on XZ plane)
    const outerShape = new THREE.Shape();
    const hs = 20;
    const cr = 3.2;
    outerShape.moveTo(-hs + cr, -hs);
    outerShape.lineTo(hs - cr, -hs);
    outerShape.quadraticCurveTo(hs, -hs, hs, -hs + cr);
    outerShape.lineTo(hs, hs - cr);
    outerShape.quadraticCurveTo(hs, hs, hs - cr, hs);
    outerShape.lineTo(-hs + cr, hs);
    outerShape.quadraticCurveTo(-hs, hs, -hs, hs - cr);
    outerShape.lineTo(-hs, -hs + cr);
    outerShape.quadraticCurveTo(-hs, -hs, -hs + cr, -hs);
    const borePath = new THREE.Path();
    borePath.absarc(0, 0, 17.6, 0, Math.PI * 2, true);
    outerShape.holes.push(borePath);

    const shroudGeo = new THREE.ExtrudeGeometry(outerShape, { depth: 11.4, bevelEnabled: false, curveSegments: 24 });
    shroudGeo.rotateX(-Math.PI / 2);
    const shroud = new THREE.Mesh(shroudGeo, shroudMat);
    shroud.position.y = 0.2;
    shroud.castShadow = true;

    // 4 rear stator guard struts
    const strutGeo = new THREE.BoxGeometry(36.4, 1.4, 1.8);
    const strut1 = new THREE.Mesh(strutGeo, shroudMat);
    strut1.position.set(0, 1.2, 0);
    strut1.rotation.y = Math.PI / 4;
    const strut2 = new THREE.Mesh(strutGeo, shroudMat);
    strut2.position.set(0, 1.2, 0);
    strut2.rotation.y = -Math.PI / 4;

    // Spinning rotor assembly (central hub + 7 swept airfoil blades)
    const rotorPivot = new THREE.Group();
    rotorPivot.position.set(0, 6.2, 0);
    const hubGeo = new THREE.CylinderGeometry(6.8, 6.8, 6.6, 20);
    const hub = new THREE.Mesh(hubGeo, hubMat);
    const hubCapGeo = new THREE.CylinderGeometry(6.4, 6.4, 0.4, 20);
    const hubCap = new THREE.Mesh(hubCapGeo, hubCapMat);
    hubCap.position.y = 3.45;
    rotorPivot.add(hub, hubCap);

    const bladeGeo = new THREE.BoxGeometry(10.4, 1.0, 4.6);
    for (let i = 0; i < 7; i++) {
      const ang = (i / 7) * Math.PI * 2;
      const bladeHolder = new THREE.Group();
      bladeHolder.rotation.y = ang;
      const blade = new THREE.Mesh(bladeGeo, bladeMat);
      blade.position.set(11.2, 0, 0);
      blade.rotation.x = 0.44;
      bladeHolder.add(blade);
      rotorPivot.add(bladeHolder);
    }

    // 3-pin cable terminal tab on front edge
    const termBlk = makeBox(11.0, 2.8, 4.4, hubMat, 0, 0, 18.2);

    // Animated directional airflow streamlines rising along local +Y exhaust bore
    const airflowGroup = new THREE.Group();
    airflowGroup.visible = false;
    const airRingGeo = new THREE.RingGeometry(8.2, 13.8, 24);
    const airRingMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const airRings: THREE.Mesh[] = [];
    for (let i = 0; i < 3; i++) {
      const ring = new THREE.Mesh(airRingGeo, airRingMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(0, 13 + i * 9, 0);
      ring.renderOrder = 4;
      airflowGroup.add(ring);
      airRings.push(ring);
    }

    group.add(shroud, strut1, strut2, rotorPivot, termBlk, airflowGroup);
    disposables.push(
      labelTex, shroudMat, hubMat, bladeMat, hubCapMat,
      shroudGeo, strutGeo, hubGeo, hubCapGeo, bladeGeo, termBlk.geometry,
      airRingGeo, airRingMat,
    );

    addCatalogMountingHoles(11.6);
    addPinHeader('vcc', new THREE.Vector3(-3.2, 2.8, 18.2));
    addPinHeader('in', new THREE.Vector3(0.0, 2.8, 18.2));
    addPinHeader('gnd', new THREE.Vector3(3.2, 2.8, 18.2));

    let fanDuty = 0;
    let airflowPhase = 0;
    updateVisual = ({ digitalVal, pwmDuty }) => {
      const normPwm =
        pwmDuty !== undefined ? (pwmDuty > 1 ? pwmDuty / 255 : pwmDuty) : undefined;
      const duty = normPwm !== undefined ? Math.max(0, Math.min(1, normPwm)) : digitalVal ? 1 : 0;
      fanDuty = duty;
      airflowGroup.visible = fanDuty > 0.02;
      airRingMat.opacity = fanDuty > 0.02 ? 0.14 + fanDuty * 0.20 : 0;
    };
    tickVisual = (dt) => {
      if (fanDuty > 0.02) {
        rotorPivot.rotation.y -= dt * (7.5 + fanDuty * 20.0);
        airflowPhase = (airflowPhase + dt * (1.1 + fanDuty * 1.8)) % 1;
        for (let i = 0; i < airRings.length; i++) {
          const t = (airflowPhase + i / airRings.length) % 1;
          airRings[i].position.y = 12.5 + t * 28.0;
          const sc = 0.78 + t * 0.42;
          airRings[i].scale.set(sc, sc, 1);
        }
      }
    };
  } else if (comp.type === 'mq2_gas') {
    // MQ-2 Combustible Gas & Smoke Detector Module with Stainless Mesh Dome
    const tex = createCanvasTex(384, 256, (ctx, w, h) => {
      ctx.fillStyle = '#1e40af';
      ctx.fillRect(0, 0, w, h);
      paintModulePcbDetails(ctx, w, h, { seedKey: 'mq2_gas', traceCount: 16, viaCount: 12 });
      ctx.fillStyle = '#f8fafc';
      ctx.font = '700 28px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('MQ-2 GAS', 24, 42);
      ctx.font = '600 18px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText('VCC GND DO AO', w - 16, h - 18);
    }, 'comp_mq2_pcb');
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.46 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#1e3a8a', roughness: 0.56 });
    const pcbGeo = new THREE.BoxGeometry(32, 1.6, 20);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const bakeliteMat = new THREE.MeshStandardMaterial({ color: '#27272a', roughness: 0.52 });
    const meshTex = createCanvasTex(128, 128, (ctx, w, h) => {
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 3;
      for (let i = 0; i < w; i += 10) {
        ctx.beginPath();
        ctx.moveTo(i, 0);
        ctx.lineTo(i, h);
        ctx.moveTo(0, i);
        ctx.lineTo(w, i);
        ctx.stroke();
      }
    }, 'comp_mq2_mesh');
    const meshMat = new THREE.MeshStandardMaterial({ map: meshTex, metalness: 0.78, roughness: 0.34 });
    const ringMat = new THREE.MeshStandardMaterial({ color: '#94a3b8', metalness: 0.88, roughness: 0.22 });
    const trimMat = new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.4 });
    const icMat = new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.4 });
    const pwrLedMat = new THREE.MeshStandardMaterial({
      color: '#22c55e',
      emissive: '#16a34a',
      emissiveIntensity: 1.2,
      roughness: 0.2,
    });
    const alertLedMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      emissive: '#dc2626',
      emissiveIntensity: 0.1,
      roughness: 0.2,
    });

    // Bakelite base + stainless wire-mesh sensor cylinder & domed top
    const baseCylGeo = new THREE.CylinderGeometry(8.8, 9.0, 5.2, 24);
    const baseCyl = new THREE.Mesh(baseCylGeo, bakeliteMat);
    baseCyl.position.set(-5.2, 4.2, 0);
    baseCyl.castShadow = true;
    const collarGeo = new THREE.CylinderGeometry(8.2, 8.2, 1.6, 24);
    const collar = new THREE.Mesh(collarGeo, ringMat);
    collar.position.set(-5.2, 7.6, 0);
    const meshCylGeo = new THREE.CylinderGeometry(7.6, 7.8, 10.6, 24);
    const meshCyl = new THREE.Mesh(meshCylGeo, meshMat);
    meshCyl.position.set(-5.2, 13.7, 0);
    meshCyl.castShadow = true;
    const domeGeo = new THREE.SphereGeometry(7.6, 20, 12, 0, Math.PI * 2, 0, Math.PI / 2);
    const dome = new THREE.Mesh(domeGeo, meshMat);
    dome.position.set(-5.2, 18.8, 0);

    const trim = makeBox(6.8, 5.0, 6.8, trimMat, 7.2, 1.6, -4.5);
    const lm393 = makeBox(4.8, 1.6, 4.0, icMat, 7.0, 1.6, 3.6);
    const pwrLed = makeBox(1.6, 0.9, 1.2, pwrLedMat, 6.2, 1.6, 7.4);
    const alertLed = makeBox(1.6, 0.9, 1.2, alertLedMat, 9.2, 1.6, 7.4);
    const alertHalo = createHaloSprite('#ef4444', 10, 0);
    alertHalo.position.set(9.2, 3.6, 7.4);

    group.add(pcb, baseCyl, collar, meshCyl, dome, trim, lm393, pwrLed, alertLed, alertHalo);
    disposables.push(
      tex, meshTex, pcbGeo, pcbMatTop, pcbMatSide, bakeliteMat, meshMat, ringMat, trimMat, icMat,
      pwrLedMat, alertLedMat, baseCylGeo, collarGeo, meshCylGeo, domeGeo,
      trim.geometry, lm393.geometry, pwrLed.geometry, alertLed.geometry, alertHalo.material,
    );

    addPinHeader('vcc', new THREE.Vector3(13.8, 1.6, -4.5));
    addPinHeader('gnd', new THREE.Vector3(13.8, 1.6, -1.5));
    addPinHeader('do', new THREE.Vector3(13.8, 1.6, 1.5));
    addPinHeader('ao', new THREE.Vector3(13.8, 1.6, 4.5));

    updateVisual = ({ digitalVal }) => {
      const active = Boolean(digitalVal);
      alertLedMat.emissiveIntensity = active ? 2.4 : 0.1;
      (alertHalo.material as THREE.SpriteMaterial).opacity = active ? 0.85 : 0;
    };
  } else if (comp.type === 'prop_box') {
    // Test Obstacle Calibration Cube (composite CAD target block, grounded at y = 0)
    const cubeTex = createCanvasTex(256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = '#f97316';
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = '#fff7ed';
      ctx.fillRect(20, 20, cw - 40, ch - 40);
      // Target crosshair & calibration ruler ticks
      ctx.strokeStyle = '#ea580c';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(cw / 2, ch / 2, 54, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cw / 2 - 72, ch / 2);
      ctx.lineTo(cw / 2 + 72, ch / 2);
      ctx.moveTo(cw / 2, ch / 2 - 72);
      ctx.lineTo(cw / 2, ch / 2 + 72);
      ctx.stroke();
      ctx.fillStyle = '#1e293b';
      ctx.font = '700 22px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('TEST TARGET', cw / 2, 54);
      ctx.font = '600 18px "JetBrains Mono", monospace';
      ctx.fillText('24×24mm', cw / 2, ch - 34);
    }, 'comp_prop_box');
    const coreMat = new THREE.MeshStandardMaterial({ map: cubeTex, roughness: 0.62, metalness: 0.05 });
    const frameMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.32, metalness: 0.55 });
    const core = makeBox(21.6, 21.6, 21.6, coreMat, 0, 1.2, 0);
    const botTrim = makeBox(24.0, 2.2, 24.0, frameMat, 0, 0, 0);
    const topTrim = makeBox(24.0, 2.0, 24.0, frameMat, 0, 22.0, 0);
    const postGeo = new THREE.BoxGeometry(2.2, 24.0, 2.2);
    const postsInst = new THREE.InstancedMesh(postGeo, frameMat, 4);
    const boxDummy = new THREE.Object3D();
    let pIdx = 0;
    for (const sx of [-10.9, 10.9]) {
      for (const sz of [-10.9, 10.9]) {
        boxDummy.position.set(sx, 12.0, sz);
        boxDummy.updateMatrix();
        postsInst.setMatrixAt(pIdx++, boxDummy.matrix);
      }
    }
    postsInst.instanceMatrix.needsUpdate = true;
    postsInst.computeBoundingSphere();
    postsInst.castShadow = true;
    group.add(core, botTrim, topTrim, postsInst);
    disposables.push(cubeTex, coreMat, frameMat, core.geometry, botTrim.geometry, topTrim.geometry, postGeo);
  } else if (comp.type === 'prop_car') {
    // Composite 4-Wheel Mini Test Rover Car (grounded at y = 0)
    const chassisMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.58, metalness: 0.25 });
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#2563eb', roughness: 0.34, metalness: 0.32 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: '#0f172a', roughness: 0.12, metalness: 0.45 });
    const tireMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.88, metalness: 0.04 });
    const rimMat = new THREE.MeshStandardMaterial({ color: '#e2e8f0', roughness: 0.25, metalness: 0.85 });
    const headlightMat = new THREE.MeshStandardMaterial({
      color: '#fef08a',
      emissive: '#facc15',
      emissiveIntensity: 0.75,
      roughness: 0.15,
    });
    const tailMat = new THREE.MeshStandardMaterial({
      color: '#ef4444',
      emissive: '#dc2626',
      emissiveIntensity: 0.5,
      roughness: 0.2,
    });

    const chassis = makeBox(19.5, 3.6, 38.0, chassisMat, 0, 3.6, 0);
    const lowerHull = makeBox(21.0, 5.2, 35.5, bodyMat, 0, 6.8, -0.5);
    const cabin = makeBox(16.8, 6.0, 17.5, canopyMat, 0, 11.8, -2.0);
    const frontBumper = makeBox(21.8, 2.8, 2.8, rimMat, 0, 4.4, 19.2);
    const headL = makeBox(3.6, 2.0, 1.0, headlightMat, -6.4, 8.6, 17.4);
    const headR = makeBox(3.6, 2.0, 1.0, headlightMat, 6.4, 8.6, 17.4);
    const tailBar = makeBox(15.0, 1.6, 0.9, tailMat, 0, 9.0, -18.4);

    // 4 rubber-tire wheels with metallic alloy rims (bottom of tires at y = 0!)
    const wheelR = 5.4;
    const tireGeo = new THREE.CylinderGeometry(wheelR, wheelR, 3.6, 22);
    tireGeo.rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(3.1, 3.1, 3.9, 14);
    rimGeo.rotateZ(Math.PI / 2);

    for (const sx of [-11.0, 11.0]) {
      for (const sz of [-12.0, 12.0]) {
        const tire = new THREE.Mesh(tireGeo, tireMat);
        tire.position.set(sx, wheelR, sz);
        tire.castShadow = true;
        const rim = new THREE.Mesh(rimGeo, rimMat);
        rim.position.set(sx, wheelR, sz);
        group.add(tire, rim);
      }
    }

    group.add(chassis, lowerHull, cabin, frontBumper, headL, headR, tailBar);
    disposables.push(
      chassisMat, bodyMat, canopyMat, tireMat, rimMat, headlightMat, tailMat,
      chassis.geometry, lowerHull.geometry, cabin.geometry, frontBumper.geometry,
      headL.geometry, headR.geometry, tailBar.geometry, tireGeo, rimGeo,
    );
  } else if (comp.type === 'prop_water_tank') {
    // Transparent Graduated Acrylic Water Tank with Dynamic Rising 3D Water Mesh
    const baseMat = new THREE.MeshStandardMaterial({ color: '#1e293b', roughness: 0.6, metalness: 0.22 });
    const railMat = new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.35, metalness: 0.65 });
    const brassMat = new THREE.MeshStandardMaterial({ color: '#d4af37', roughness: 0.26, metalness: 0.88 });
    const leverMat = new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.42, metalness: 0.15 });
    const pvcMat = new THREE.MeshStandardMaterial({ color: '#64748b', roughness: 0.5, metalness: 0.1 });

    // Graduated level scale canvas texture for front pane
    const scaleTex = createCanvasTex(256, 256, (ctx, cw, ch) => {
      ctx.clearRect(0, 0, cw, ch);
      ctx.fillStyle = 'rgba(224, 242, 254, 0.22)';
      ctx.fillRect(0, 0, cw, ch);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.62)';
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.lineWidth = 3;
      ctx.font = '700 18px "JetBrains Mono", monospace';
      for (let pct = 20; pct <= 100; pct += 20) {
        const y = ch - (pct / 100) * (ch - 24) - 10;
        ctx.beginPath();
        ctx.moveTo(16, y);
        ctx.lineTo(52, y);
        ctx.stroke();
        ctx.fillText(pct === 100 ? '100% MAX' : `${pct}%`, 58, y + 6);
      }
    }, 'comp_water_tank_scale');
    const glassMat = new THREE.MeshStandardMaterial({
      color: '#e0f2fe',
      roughness: 0.12,
      metalness: 0.08,
      transparent: true,
      opacity: 0.26,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const frontGlassMat = new THREE.MeshStandardMaterial({
      map: scaleTex,
      roughness: 0.14,
      metalness: 0.06,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const waterMat = new THREE.MeshStandardMaterial({
      color: '#0ea5e9',
      emissive: '#0284c7',
      emissiveIntensity: 0.22,
      roughness: 0.14,
      metalness: 0.06,
      transparent: true,
      opacity: 0.72,
    });
    const meniscusMat = new THREE.MeshStandardMaterial({
      color: '#7dd3fc',
      emissive: '#38bdf8',
      emissiveIntensity: 0.35,
      roughness: 0.08,
      transparent: true,
      opacity: 0.86,
    });
    const streamMat = new THREE.MeshStandardMaterial({
      color: '#38bdf8',
      emissive: '#0284c7',
      emissiveIntensity: 0.65,
      roughness: 0.1,
      transparent: true,
      opacity: 0.82,
    });

    // Base plinth + 4 corner frame rails + top collar rim + side brass drain valve + overflow spillway
    const basePlinth = makeBox(38, 2.8, 38, baseMat, 0, 0, 0);
    const postGeo = new THREE.BoxGeometry(2.2, 31.2, 2.2);
    for (const sx of [-17.8, 17.8]) {
      for (const sz of [-17.8, 17.8]) {
        const post = new THREE.Mesh(postGeo, railMat);
        post.position.set(sx, 2.8 + 15.6, sz);
        post.castShadow = true;
        group.add(post);
      }
    }
    const rimF = makeBox(38, 1.8, 2.0, railMat, 0, 32.4, 18.0);
    const rimB = makeBox(38, 1.8, 2.0, railMat, 0, 32.4, -18.0);
    const rimL = makeBox(2.0, 1.8, 34, railMat, -18.0, 32.4, 0);
    const rimR = makeBox(2.0, 1.8, 34, railMat, 18.0, 32.4, 0);

    // Top-rim inlet clip saddle
    const inletClip = makeBox(5.4, 1.4, 4.0, railMat, 0, 33.4, -17.6);

    // Articulated brass drain valve + quarter-turn red handle + parabolic drain stream
    const valveGeo = new THREE.CylinderGeometry(1.6, 1.6, 4.2, 12);
    valveGeo.rotateZ(Math.PI / 2);
    const valve = new THREE.Mesh(valveGeo, brassMat);
    valve.position.set(20.2, 5.2, 0);

    const drainLeverPivot = new THREE.Group();
    drainLeverPivot.position.set(20.0, 6.8, 0);
    const leverHandle = makeBox(4.2, 0.7, 1.2, leverMat, 1.4, 0, 0);
    drainLeverPivot.add(leverHandle);

    const drainPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 8; i++) {
      const t = (i / 8) * 0.35;
      drainPts.push(new THREE.Vector3(22.2 + 12.0 * t, Math.max(0.35, 5.2 - 0.5 * 82.0 * t * t), 0));
    }
    const drainStreamCurve = new THREE.CatmullRomCurve3(drainPts);
    const drainStreamGeo = new THREE.TubeGeometry(drainStreamCurve, 14, 0.92, 8, false);
    const drainStreamMesh = new THREE.Mesh(drainStreamGeo, streamMat);
    drainStreamMesh.visible = false;

    // Internal overflow standpipe + side overflow spillway spout + overflow drip stream
    const standpipeGeo = new THREE.CylinderGeometry(1.3, 1.3, 27.6, 12);
    const standpipe = new THREE.Mesh(standpipeGeo, pvcMat);
    standpipe.position.set(-14.2, 16.6, -13.6);
    const overflowSpoutGeo = new THREE.CylinderGeometry(1.2, 1.2, 4.4, 12);
    overflowSpoutGeo.rotateZ(Math.PI / 2);
    const overflowSpout = new THREE.Mesh(overflowSpoutGeo, pvcMat);
    overflowSpout.position.set(-19.8, 29.8, -13.6);

    const ovPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 10; i++) {
      const t = (i / 10) * 0.85;
      ovPts.push(new THREE.Vector3(-22.0 - 7.0 * t, Math.max(0.35, 29.8 - 0.5 * 80.0 * t * t), -13.6));
    }
    const ovCurve = new THREE.CatmullRomCurve3(ovPts);
    const ovStreamGeo = new THREE.TubeGeometry(ovCurve, 18, 0.82, 8, false);
    const ovStreamMesh = new THREE.Mesh(ovStreamGeo, streamMat);
    ovStreamMesh.visible = false;

    // 4 acrylic walls (back, left, right, graduated front)
    const paneGeo = new THREE.PlaneGeometry(34.0, 29.6);
    const paneBack = new THREE.Mesh(paneGeo, glassMat);
    paneBack.position.set(0, 17.6, -17.4);
    paneBack.renderOrder = 3;
    const paneFront = new THREE.Mesh(paneGeo, frontGlassMat);
    paneFront.position.set(0, 17.6, 17.4);
    paneFront.renderOrder = 4;
    const paneLeft = new THREE.Mesh(paneGeo, glassMat);
    paneLeft.rotation.y = Math.PI / 2;
    paneLeft.position.set(-17.4, 17.6, 0);
    paneLeft.renderOrder = 3;
    const paneRight = new THREE.Mesh(paneGeo, glassMat);
    paneRight.rotation.y = Math.PI / 2;
    paneRight.position.set(17.4, 17.6, 0);
    paneRight.renderOrder = 3;

    // Dynamic inner 3D water volume anchored cleanly at tank bottom (y = 2.9)
    const maxWaterH = 28.5;
    const waterGeo = new THREE.BoxGeometry(33.2, 1.0, 33.2);
    waterGeo.translate(0, 0.5, 0); // bottom-anchored for crisp scale.y animation!
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.set(0, 2.9, 0);
    waterMesh.scale.y = maxWaterH * 0.25;
    waterMesh.renderOrder = 1;

    const meniscusGeo = new THREE.BoxGeometry(33.3, 0.45, 33.3);
    const meniscus = new THREE.Mesh(meniscusGeo, meniscusMat);
    meniscus.position.set(0, 2.9 + maxWaterH * 0.25, 0);
    meniscus.renderOrder = 2;

    const rippleMat = new THREE.MeshBasicMaterial({
      color: '#bae6fd',
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const rippleGeo = new THREE.RingGeometry(2.2, 4.0, 28);
    const ripple = new THREE.Mesh(rippleGeo, rippleMat);
    ripple.rotation.x = -Math.PI / 2;
    ripple.position.set(0, 2.9 + maxWaterH * 0.25 + 0.3, 0);
    ripple.visible = false;

    group.add(
      basePlinth, rimF, rimB, rimL, rimR, inletClip,
      valve, drainLeverPivot, drainStreamMesh,
      standpipe, overflowSpout, ovStreamMesh,
      waterMesh, meniscus, ripple,
      paneBack, paneLeft, paneRight, paneFront,
    );
    disposables.push(
      baseMat, railMat, brassMat, leverMat, pvcMat, scaleTex, glassMat, frontGlassMat, waterMat, meniscusMat, streamMat, rippleMat,
      basePlinth.geometry, postGeo, rimF.geometry, rimB.geometry, rimL.geometry, rimR.geometry, inletClip.geometry,
      valveGeo, leverHandle.geometry, drainStreamGeo, standpipeGeo, overflowSpoutGeo, ovStreamGeo,
      paneGeo, waterGeo, meniscusGeo, rippleGeo,
    );

    let tankInflowActive = false;
    let tankRipplePhase = 0;
    updateVisual = ({ waterLevelPct, inflowActive, drainActive, overflowActive }) => {
      const pct = Math.max(0, Math.min(100, waterLevelPct ?? 25));
      const h = Math.max(0.4, (pct / 100) * maxWaterH);
      waterMesh.scale.y = h;
      waterMesh.visible = pct > 0.5;
      meniscus.position.y = 2.9 + h;
      meniscus.visible = pct > 0.5;
      ripple.position.y = 2.9 + h + 0.3;
      tankInflowActive = Boolean(inflowActive);
      ripple.visible = tankInflowActive && pct > 0.5;
      const draining = Boolean(drainActive) && pct > 0.8;
      drainLeverPivot.rotation.y = drainActive ? Math.PI / 2 : 0;
      drainStreamMesh.visible = draining;
      ovStreamMesh.visible = Boolean(overflowActive) && pct >= 98;
    };
    tickVisual = (dt) => {
      if (tankInflowActive) {
        tankRipplePhase = (tankRipplePhase + dt * 1.9) % 1;
        ripple.scale.setScalar(0.6 + tankRipplePhase * 2.8);
        rippleMat.opacity = (1 - tankRipplePhase) * 0.72;
      } else {
        rippleMat.opacity = 0;
      }
    };
  }

  return {
    group,
    pinOffsets,
    ...(Object.keys(pinNormals).length > 0 ? { pinNormals } : {}),
    updateVisual,
    ...(tickVisual ? { tickVisual } : {}),
    ...(setPumpTarget ? { setPumpTarget } : {}),
    dispose: () => {
      disposables.forEach((d) => {
        if (!isSharedAsset(d)) d.dispose();
      });
    },
  };
}

// ---------------------------------------------------------------------------
// DuPont-Tipped Jumper Wire Mesh (Pickable & Reconnectable)
// ---------------------------------------------------------------------------

export type JumperWireMeta =
  | {
      kind: 'pinMap';
      compId: string;
      pinKey: string;
      esp32PinLabel: string;
    }
  | {
      kind: 'extra';
      wireId: string;
      from: WireEndpointRef;
      to: WireEndpointRef;
    };

export interface JumperWireHandle {
  mesh: THREE.Group;
  meta?: JumperWireMeta;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  curvePolyline: WirePolylineSample;
  setHighlighted: (active: boolean) => void;
  setSignalLevel: (level: number) => void;
  setOpacity?: (opacity: number) => void;
  setHazardState?: (hazard: 'none' | 'bend' | 'collision') => void;
  updateEndpoints: (
    startWorld: THREE.Vector3,
    endWorld: THREE.Vector3,
    startNormal?: THREE.Vector3,
    endNormal?: THREE.Vector3,
    obstacles?: WireObstacleBox[],
    fastPreview?: boolean,
    existingWires?: WirePolylineSample[],
    wireLayerIndex?: number,
    routeOptions?: WireRouteBuildOptions,
  ) => void;
  dispose: () => void;
}

export interface PinSplitterVisualHandle {
  mesh: THREE.Group;
  dispose: () => void;
}

// Shared immutable connector geometries & materials (DuPont male/female, tapered rubber strain-relief boots, splitter manifold, alligator clip, edge spring, screw ferrule)
let sharedPlugAssets: {
  housingGeo: THREE.BoxGeometry;
  collarGeo: THREE.BoxGeometry;
  bootTipGeo: THREE.CylinderGeometry;
  skirtGeo: THREE.BoxGeometry;
  pinTipGeo: THREE.CylinderGeometry;
  padLugGeo: THREE.BoxGeometry;
  splitterBaseHousingGeo: THREE.BoxGeometry;
  splitterPortRingGeo: THREE.CylinderGeometry;
  splitterCrimpGeo: THREE.CylinderGeometry;
  splitterBootGeo: THREE.CylinderGeometry;
  alligatorJawTopGeo: THREE.BoxGeometry;
  alligatorJawBotGeo: THREE.BoxGeometry;
  alligatorBootGeo: THREE.BoxGeometry;
  edgeClipJawGeo: THREE.BoxGeometry;
  edgeClipBodyGeo: THREE.BoxGeometry;
  ferrulePinGeo: THREE.CylinderGeometry;
  ferruleSleeveGeo: THREE.CylinderGeometry;
  ferruleBootGeo: THREE.CylinderGeometry;
  plugPickGeo: THREE.BoxGeometry;
  housingMat: THREE.MeshStandardMaterial;
  skirtMat: THREE.MeshStandardMaterial;
  pinMat: THREE.MeshStandardMaterial;
  lugMat: THREE.MeshStandardMaterial;
  clipSteelMat: THREE.MeshStandardMaterial;
  pickMat: THREE.MeshBasicMaterial;
} | null = null;

function getSharedPlugAssets() {
  if (!sharedPlugAssets) {
    sharedPlugAssets = {
      housingGeo: new THREE.BoxGeometry(2.26, DUPONT_PLUG_H, 2.26),
      collarGeo: new THREE.BoxGeometry(2.3, 0.55, 2.3),
      bootTipGeo: new THREE.CylinderGeometry(0.68, 1.08, 1.35, 14),
      skirtGeo: new THREE.BoxGeometry(2.36, 0.4, 2.36),
      pinTipGeo: new THREE.CylinderGeometry(0.32, 0.28, 2.6, 8),
      padLugGeo: new THREE.BoxGeometry(1.3, 0.55, 1.4),
      splitterBaseHousingGeo: new THREE.BoxGeometry(2.3, 3.0, 2.3),
      splitterPortRingGeo: new THREE.CylinderGeometry(0.95, 0.95, 1.05, 14),
      splitterCrimpGeo: new THREE.CylinderGeometry(0.84, 0.78, 1.35, 12),
      splitterBootGeo: new THREE.CylinderGeometry(0.66, 0.94, 3.0, 14),
      alligatorJawTopGeo: new THREE.BoxGeometry(2.3, 4.4, 0.65),
      alligatorJawBotGeo: new THREE.BoxGeometry(2.3, 4.4, 0.65),
      alligatorBootGeo: new THREE.BoxGeometry(2.8, 6.2, 2.2),
      edgeClipJawGeo: new THREE.BoxGeometry(1.3, 2.2, 0.9),
      edgeClipBodyGeo: new THREE.BoxGeometry(1.5, 5.4, 1.6),
      ferrulePinGeo: new THREE.CylinderGeometry(0.45, 0.42, 2.0, 10),
      ferruleSleeveGeo: new THREE.CylinderGeometry(0.95, 0.85, 1.8, 12),
      ferruleBootGeo: new THREE.CylinderGeometry(0.72, 1.15, 3.6, 14),
      plugPickGeo: new THREE.BoxGeometry(2.6, 8.6, 2.6),
      housingMat: new THREE.MeshStandardMaterial({ color: '#24272f', roughness: 0.48 }),
      skirtMat: new THREE.MeshStandardMaterial({ color: '#14171f', roughness: 0.72 }),
      pinMat: new THREE.MeshStandardMaterial({ color: '#d9d4ca', roughness: 0.28, metalness: 0.78 }),
      lugMat: new THREE.MeshStandardMaterial({ color: '#e2bf6b', roughness: 0.25, metalness: 0.82 }),
      clipSteelMat: new THREE.MeshStandardMaterial({ color: '#cbd5e1', roughness: 0.24, metalness: 0.86 }),
      pickMat: new THREE.MeshBasicMaterial({ visible: false }),
    };
  }
  return sharedPlugAssets;
}

export function setQuaternionFromUnitVectorsSafe(
  targetQuat: THREE.Quaternion,
  fromUnit: THREE.Vector3,
  toUnit: THREE.Vector3,
) {
  const f = fromUnit.clone().normalize();
  const t = toUnit.clone().normalize();
  const dot = f.dot(t);
  if (dot < -0.9999) {
    const ortho = Math.abs(f.x) < 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    const axis = new THREE.Vector3().crossVectors(f, ortho).normalize();
    targetQuat.setFromAxisAngle(axis, Math.PI);
  } else {
    targetQuat.setFromUnitVectors(f, t);
  }
}

export function buildCircuitWireObstacles(
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): WireObstacleBox[] {
  const obs: WireObstacleBox[] = [];
  if (boardPresent) {
    const m = get3DRotatedBoxMetrics(
      ESP32_BOARD_DIMS.widthMm,
      ESP32_BOARD_DIMS.totalHeightMm,
      ESP32_BOARD_DIMS.lengthMm + 1.8, // include USB-C overhang
      getEffectiveRotXDeg(boardPose),
      boardPose.rotationDeg,
      getEffectiveRotZDeg(boardPose),
    );
    const by = Math.max(0, boardPose.yMm ?? 0);
    obs.push({
      id: '__esp32__',
      minX: boardPose.xMm - m.halfW,
      maxX: boardPose.xMm + m.halfW,
      minY: by,
      maxY: by + m.totalHeightMm,
      minZ: boardPose.zMm - m.halfL,
      maxZ: boardPose.zMm + m.halfL,
    });
  }
  for (const c of components) {
    const spec = COMPONENT_CATALOG[c.type];
    if (!spec) continue;
    const fp = getComponentFootprintMm(c);
    const m = get3DRotatedBoxMetrics(
      fp.width,
      fp.height,
      fp.length,
      getEffectiveRotXDeg(c),
      c.rotationDeg,
      getEffectiveRotZDeg(c),
    );
    const cy = Math.max(0, c.yMm ?? 0);
    obs.push({
      id: c.id,
      minX: c.xMm - m.halfW,
      maxX: c.xMm + m.halfW,
      minY: cy,
      maxY: cy + m.totalHeightMm,
      minZ: c.zMm - m.halfL,
      maxZ: c.zMm + m.halfL,
    });
  }
  return obs;
}

/**
 * Photorealistic 1-to-N DuPont Y-Splitter Manifold seated directly on a shared pin:
 * eliminates impossible wire-splitting-from-one-plug artifacts by providing physically spaced crimp ports.
 */
export function buildPinSplitterAdapterMesh(spec: SplitterManifoldSpec): PinSplitterVisualHandle {
  const assets = getSharedPlugAssets();
  const upVec = new THREE.Vector3(0, 1, 0);
  const root = new THREE.Group();
  root.position.copy(spec.basePos);
  setQuaternionFromUnitVectorsSafe(root.quaternion, upVec, spec.baseNormal);

  const invQuat = root.quaternion.clone().invert();
  const localSpread = spec.spreadAxis.clone().applyQuaternion(invQuat);
  localSpread.y = 0;
  if (localSpread.lengthSq() < 1e-4) localSpread.set(1, 0, 0);
  localSpread.normalize();

  const disposables: Array<{ dispose: () => void }> = [];
  const stemHeight =
    typeof spec.stemHeightMm === 'number' && Number.isFinite(spec.stemHeightMm)
      ? spec.stemHeightMm
      : spec.basePinKind === 'female'
        ? SPLITTER_STEM_H + 0.6
        : SPLITTER_STEM_H;

  // Base contact plugged into the board/breadboard/ring
  if (spec.basePinKind === 'alligator') {
    const jTop = new THREE.Mesh(assets.alligatorJawTopGeo, assets.clipSteelMat);
    jTop.position.set(0, 1.35, 0.7);
    jTop.rotation.x = 0.08;
    const jBot = new THREE.Mesh(assets.alligatorJawBotGeo, assets.clipSteelMat);
    jBot.position.set(0, 1.35, -0.7);
    jBot.rotation.x = -0.08;
    root.add(jTop, jBot);
  } else if (spec.basePinKind === 'edge_pad') {
    const jaw = new THREE.Mesh(assets.edgeClipJawGeo, assets.clipSteelMat);
    jaw.position.set(0, 0.65, 0);
    root.add(jaw);
  } else if (spec.basePinKind === 'screw_ferrule') {
    const tip = new THREE.Mesh(assets.ferrulePinGeo, assets.pinMat);
    tip.position.y = -0.5;
    const sleeve = new THREE.Mesh(assets.ferruleSleeveGeo, assets.clipSteelMat);
    sleeve.position.y = 1.25;
    root.add(tip, sleeve);
  } else {
    const baseH = new THREE.Mesh(assets.splitterBaseHousingGeo, assets.housingMat);
    baseH.position.y = 1.5;
    baseH.castShadow = true;
    const contact =
      spec.basePinKind === 'female'
        ? new THREE.Mesh(assets.pinTipGeo, assets.pinMat)
        : spec.basePinKind === 'pad'
          ? new THREE.Mesh(assets.padLugGeo, assets.lugMat)
          : new THREE.Mesh(assets.skirtGeo, assets.skirtMat);
    contact.position.y = spec.basePinKind === 'female' ? -1.0 : spec.basePinKind === 'pad' ? 0.22 : 0.2;
    root.add(baseH, contact);
  }

  // Slender riser post when elevated to clear neighboring 2.54mm DuPont plugs cleanly
  const forkBaseY = Math.max(2.2, stemHeight - 3.0);
  if (forkBaseY > 2.6) {
    const riserH = forkBaseY - 2.0;
    const riserGeo = new THREE.BoxGeometry(1.72, riserH, 1.72);
    const riser = new THREE.Mesh(riserGeo, assets.housingMat);
    riser.position.set(0, 2.0 + riserH * 0.5, 0);
    riser.castShadow = true;
    root.add(riser);
    disposables.push(riserGeo);
  }

  // Molded Y-junction distribution manifold bar oriented along localSpread
  const minOff = Math.min(...spec.ports.map((p) => p.localOffsetMm));
  const maxOff = Math.max(...spec.ports.map((p) => p.localOffsetMm));
  const spanW = Math.max(4.6, maxOff - minOff + 2.35);
  const midOff = (minOff + maxOff) * 0.5;

  const manifoldGroup = new THREE.Group();
  const spreadYaw = Math.atan2(-localSpread.z, localSpread.x);
  manifoldGroup.rotation.y = spreadYaw;

  const bridgeGeo = new THREE.BoxGeometry(spanW, 1.65, 2.2);
  const bridge = new THREE.Mesh(bridgeGeo, assets.housingMat);
  bridge.position.set(midOff, stemHeight - 0.6, 0);
  bridge.castShadow = true;
  manifoldGroup.add(bridge);
  disposables.push(bridgeGeo);

  // Diagonal molded Y-arms tapering cleanly from riser fork to distribution bar ends
  for (const p of spec.ports) {
    const armRise = Math.max(1.4, stemHeight - 0.6 - forkBaseY);
    const armLen = Math.hypot(p.localOffsetMm, armRise);
    const armGeo = new THREE.BoxGeometry(1.48, Math.max(1.8, armLen), 1.72);
    const arm = new THREE.Mesh(armGeo, assets.housingMat);
    arm.position.set(p.localOffsetMm * 0.5, forkBaseY + armRise * 0.5, 0);
    arm.rotation.z = -Math.atan2(p.localOffsetMm, armRise);
    arm.castShadow = true;
    manifoldGroup.add(arm);
    disposables.push(armGeo);

    // Individual female/crimp port socket collar receiving each outgoing wire ferrule
    const portRing = new THREE.Mesh(assets.splitterPortRingGeo, assets.skirtMat);
    portRing.position.set(p.localOffsetMm, stemHeight - 0.15, 0);
    manifoldGroup.add(portRing);

    const bandGeo = new THREE.CylinderGeometry(0.98, 0.98, 0.36, 12);
    const bandMat = new THREE.MeshStandardMaterial({ color: p.wireColor, roughness: 0.4 });
    const band = new THREE.Mesh(bandGeo, bandMat);
    band.position.set(p.localOffsetMm, stemHeight + 0.1, 0);
    manifoldGroup.add(band);
    disposables.push(bandGeo, bandMat);
  }

  root.add(manifoldGroup);

  return {
    mesh: root,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

export function buildJumperWireMesh(
  startWorld: THREE.Vector3,
  endWorld: THREE.Vector3,
  colorHex: string,
  meta?: JumperWireMeta,
  options?: {
    startNormal?: THREE.Vector3;
    endNormal?: THREE.Vector3;
    startKind?: WireEndPinKind;
    endKind?: WireEndPinKind;
    obstacles?: WireObstacleBox[];
    fastPreview?: boolean;
    existingWires?: WirePolylineSample[];
    wireLayerIndex?: number;
    routeOptions?: WireRouteBuildOptions;
  },
): JumperWireHandle {
  const wireGroup = new THREE.Group();
  const plugH = DUPONT_PLUG_H;
  const upVec = new THREE.Vector3(0, 1, 0);
  const assets = getSharedPlugAssets();
  const fast = Boolean(options?.fastPreview);

  const startKind: WireEndPinKind = options?.startKind ?? 'male';
  const endKind: WireEndPinKind = options?.endKind ?? 'male';
  const startTailMm = getPlugTailLength(startKind);
  const endTailMm = getPlugTailLength(endKind);

  const nStart = (options?.startNormal ?? upVec).clone().normalize();
  const nEnd = (options?.endNormal ?? upVec).clone().normalize();
  const curve = buildRoutedWireCurve(
    startWorld,
    endWorld,
    nStart,
    nEnd,
    options?.obstacles,
    fast,
    startTailMm,
    endTailMm,
    options?.existingWires,
    options?.wireLayerIndex ?? 0,
    options?.routeOptions,
  );
  let curvePolyline = sampleWireCurvePolyline(curve, 44);

  let tubeGeo = new THREE.TubeGeometry(curve, fast ? 18 : 64, WIRE_RADIUS_MM, fast ? 6 : 8, false);
  let pickTubeGeo = fast ? null : new THREE.TubeGeometry(curve, 22, 1.55, 6, false);
  const baseColor = new THREE.Color(colorHex);
  const wireMat = new THREE.MeshStandardMaterial({
    color: baseColor,
    roughness: 0.42,
    metalness: 0.06,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 0,
  });

  const tube = new THREE.Mesh(tubeGeo, wireMat);
  tube.castShadow = true;
  const pickTube = pickTubeGeo ? new THREE.Mesh(pickTubeGeo, assets.pickMat) : null;
  if (meta) {
    tube.userData.wireRef = meta;
    if (pickTube) pickTube.userData.wireRef = meta;
  }
  wireGroup.add(tube);
  if (pickTube) wireGroup.add(pickTube);

  const plugGroups: THREE.Group[] = [];
  const ends: Array<{ pt: THREE.Vector3; normal: THREE.Vector3; end: 'from' | 'to'; pinKind: WireEndPinKind }> = [
    { pt: startWorld, normal: nStart, end: 'from', pinKind: startKind },
    { pt: endWorld, normal: nEnd, end: 'to', pinKind: endKind },
  ];

  for (const { pt, normal, end, pinKind } of ends) {
    const plug = new THREE.Group();
    plug.position.copy(pt);
    setQuaternionFromUnitVectorsSafe(plug.quaternion, upVec, normal);

    const interactiveMeshes: THREE.Mesh[] = [];
    if (pinKind === 'splitter_ferrule') {
      const crimp = new THREE.Mesh(assets.splitterCrimpGeo, assets.clipSteelMat);
      crimp.position.y = 0.65;
      const boot = new THREE.Mesh(assets.splitterBootGeo, wireMat);
      boot.position.y = 2.8;
      boot.castShadow = true;
      const hitMesh = new THREE.Mesh(assets.plugPickGeo, assets.pickMat);
      hitMesh.position.y = 2.4;
      plug.add(crimp, boot, hitMesh);
      interactiveMeshes.push(crimp, boot, hitMesh);
    } else if (pinKind === 'alligator') {
      const jawTop = new THREE.Mesh(assets.alligatorJawTopGeo, assets.clipSteelMat);
      jawTop.position.set(0, 1.35, 0.72);
      jawTop.rotation.x = 0.08;
      jawTop.castShadow = true;
      const jawBot = new THREE.Mesh(assets.alligatorJawBotGeo, assets.clipSteelMat);
      jawBot.position.set(0, 1.35, -0.72);
      jawBot.rotation.x = -0.08;
      jawBot.castShadow = true;
      const boot = new THREE.Mesh(assets.alligatorBootGeo, wireMat);
      boot.position.set(0, 5.7, 0);
      boot.castShadow = true;
      const bootTip = new THREE.Mesh(assets.bootTipGeo, wireMat);
      bootTip.position.set(0, 9.0, 0);
      const hitMesh = new THREE.Mesh(assets.plugPickGeo, assets.pickMat);
      hitMesh.position.y = 4.5;
      plug.add(jawTop, jawBot, boot, bootTip, hitMesh);
      interactiveMeshes.push(jawTop, jawBot, boot, bootTip, hitMesh);
    } else if (pinKind === 'edge_pad') {
      const jaw = new THREE.Mesh(assets.edgeClipJawGeo, assets.clipSteelMat);
      jaw.position.set(0, 0.65, 0);
      jaw.castShadow = true;
      const body = new THREE.Mesh(assets.edgeClipBodyGeo, assets.housingMat);
      body.position.set(0, 4.1, 0);
      body.castShadow = true;
      const bootTip = new THREE.Mesh(assets.bootTipGeo, wireMat);
      bootTip.scale.set(0.84, 1.0, 0.84);
      bootTip.position.set(0, 6.9, 0);
      const hitMesh = new THREE.Mesh(assets.plugPickGeo, assets.pickMat);
      hitMesh.position.y = 3.8;
      plug.add(jaw, body, bootTip, hitMesh);
      interactiveMeshes.push(jaw, body, bootTip, hitMesh);
    } else if (pinKind === 'screw_ferrule') {
      const pinTip = new THREE.Mesh(assets.ferrulePinGeo, assets.pinMat);
      pinTip.position.y = -0.6;
      const sleeve = new THREE.Mesh(assets.ferruleSleeveGeo, assets.clipSteelMat);
      sleeve.position.y = 1.15;
      const boot = new THREE.Mesh(assets.ferruleBootGeo, wireMat);
      boot.position.y = 3.8;
      boot.castShadow = true;
      const hitMesh = new THREE.Mesh(assets.plugPickGeo, assets.pickMat);
      hitMesh.position.y = 2.8;
      plug.add(pinTip, sleeve, boot, hitMesh);
      interactiveMeshes.push(pinTip, sleeve, boot, hitMesh);
    } else {
      const yLift = pinKind === 'pad' ? 0.25 : 0;
      const hMesh = new THREE.Mesh(assets.housingGeo, assets.housingMat);
      hMesh.position.y = plugH / 2 + yLift;
      hMesh.castShadow = true;

      const cMesh = new THREE.Mesh(assets.collarGeo, wireMat);
      cMesh.position.y = plugH + 0.12 + yLift;

      // Tapered rubber strain-relief boot sealing wire collinearly into DuPont housing
      const bootTip = new THREE.Mesh(assets.bootTipGeo, wireMat);
      bootTip.position.y = plugH + 0.68 + yLift;
      bootTip.castShadow = true;

      const contactMesh =
        pinKind === 'female'
          ? new THREE.Mesh(assets.pinTipGeo, assets.pinMat)
          : pinKind === 'pad'
            ? new THREE.Mesh(assets.padLugGeo, assets.lugMat)
            : new THREE.Mesh(assets.skirtGeo, assets.skirtMat);
      contactMesh.position.y =
        pinKind === 'female' ? -1.0 : pinKind === 'pad' ? 0.22 : 0.2;

      const hitMesh = new THREE.Mesh(assets.plugPickGeo, assets.pickMat);
      hitMesh.position.y = plugH / 2;
      plug.add(hMesh, cMesh, bootTip, contactMesh, hitMesh);
      interactiveMeshes.push(hMesh, cMesh, bootTip, contactMesh, hitMesh);
    }

    if (meta) {
      const legacyEnd = end === 'from' ? 'esp32' : 'comp';
      const epData = { ...meta, end, legacyEnd };
      for (const m of interactiveMeshes) {
        m.userData.wireEndpoint = epData;
        m.userData.wireRef = meta;
      }
    }

    wireGroup.add(plug);
    plugGroups.push(plug);
  }

  const startPosRef = startWorld.clone();
  const endPosRef = endWorld.clone();

  let highlighted = false;
  let signalLevel = 0;
  let baseOpacity = 1;
  let hazardState: 'none' | 'bend' | 'collision' = 'none';
  const syncEmissive = () => {
    const nextOp = highlighted ? 1 : baseOpacity;
    const shouldBeTransparent = nextOp < 0.99;
    if (wireMat.transparent !== shouldBeTransparent) {
      wireMat.transparent = shouldBeTransparent;
      wireMat.needsUpdate = true;
    }
    wireMat.opacity = nextOp;
    if (highlighted) {
      wireMat.emissive.set('#EA580C');
      wireMat.emissiveIntensity = 0.88;
    } else if (hazardState === 'collision') {
      wireMat.emissive.set('#EF4444');
      wireMat.emissiveIntensity = 0.72;
    } else if (hazardState === 'bend') {
      wireMat.emissive.set('#F59E0B');
      wireMat.emissiveIntensity = 0.48;
    } else if (signalLevel > 0.02) {
      wireMat.emissive.set('#10B981');
      wireMat.emissiveIntensity = 0.42 + Math.min(1, signalLevel) * 0.78;
    } else {
      wireMat.emissive.set('#000000');
      wireMat.emissiveIntensity = 0;
    }
  };

  const handle: JumperWireHandle = {
    mesh: wireGroup,
    meta,
    startPos: startPosRef,
    endPos: endPosRef,
    curvePolyline,
    setHighlighted: (active: boolean) => {
      if (highlighted === active) return;
      highlighted = active;
      syncEmissive();
    },
    setSignalLevel: (level: number) => {
      const clamped = Math.max(0, Math.min(1, level));
      if (Math.abs(signalLevel - clamped) < 0.02) return;
      signalLevel = clamped;
      syncEmissive();
    },
    setOpacity: (opacity: number) => {
      const clamped = Math.max(0.12, Math.min(1, opacity));
      if (Math.abs(baseOpacity - clamped) < 0.01) return;
      baseOpacity = clamped;
      syncEmissive();
    },
    setHazardState: (hazard: 'none' | 'bend' | 'collision') => {
      if (hazardState === hazard) return;
      hazardState = hazard;
      syncEmissive();
    },
    updateEndpoints: (
      nextStart: THREE.Vector3,
      nextEnd: THREE.Vector3,
      nextStartNormal?: THREE.Vector3,
      nextEndNormal?: THREE.Vector3,
      obstacles?: WireObstacleBox[],
      fastPreview = true,
      existingWires?: WirePolylineSample[],
      wireLayerIndex = 0,
      routeOptions?: WireRouteBuildOptions,
    ) => {
      const ns = (nextStartNormal ?? upVec).clone().normalize();
      const ne = (nextEndNormal ?? upVec).clone().normalize();
      startPosRef.copy(nextStart);
      endPosRef.copy(nextEnd);

      plugGroups[0].position.copy(nextStart);
      setQuaternionFromUnitVectorsSafe(plugGroups[0].quaternion, upVec, ns);
      plugGroups[1].position.copy(nextEnd);
      setQuaternionFromUnitVectorsSafe(plugGroups[1].quaternion, upVec, ne);

      const nextCurve = buildRoutedWireCurve(
        nextStart,
        nextEnd,
        ns,
        ne,
        obstacles,
        fastPreview,
        startTailMm,
        endTailMm,
        existingWires,
        wireLayerIndex,
        routeOptions,
      );
      handle.curvePolyline = sampleWireCurvePolyline(nextCurve, fastPreview ? 20 : 44);
      const nextTubeGeo = new THREE.TubeGeometry(
        nextCurve,
        fastPreview ? 18 : 64,
        WIRE_RADIUS_MM,
        fastPreview ? 6 : 8,
        false,
      );
      tubeGeo.dispose();
      tubeGeo = nextTubeGeo;
      tube.geometry = nextTubeGeo;

      if (!fastPreview && pickTube) {
        const nextPickGeo = new THREE.TubeGeometry(nextCurve, 22, 1.55, 6, false);
        pickTubeGeo?.dispose();
        pickTubeGeo = nextPickGeo;
        pickTube.geometry = nextPickGeo;
      }
    },
    dispose: () => {
      tubeGeo.dispose();
      pickTubeGeo?.dispose();
      wireMat.dispose();
    },
  };
  return handle;
}

export function buildWireClipMesh(clip: WireClipAnchor): {
  mesh: THREE.Group;
  dispose: () => void;
} {
  const assets = getSharedPlugAssets();
  const group = new THREE.Group();
  group.position.set(clip.xMm, Math.max(0, clip.yMm || 0), clip.zMm);
  group.rotation.y = (clip.rotationDeg * Math.PI) / 180;

  const channelW = Math.max(4.8, clip.widthMm ?? 9);
  const clipLen = 6.8;
  const wallH = 4.5;

  const baseGeo = new THREE.BoxGeometry(channelW + 3.4, 0.9, clipLen);
  const wallGeo = new THREE.BoxGeometry(1.3, wallH, clipLen);
  const lipGeo = new THREE.BoxGeometry(1.1, 0.85, clipLen);
  const tabGeo = new THREE.BoxGeometry(channelW * 0.52, 0.35, 1.6);
  const pickGeo = new THREE.BoxGeometry(channelW + 5.0, wallH + 3.0, clipLen + 2.4);

  const nylonMat = new THREE.MeshStandardMaterial({
    color: '#334155',
    roughness: 0.56,
    metalness: 0.08,
  });
  const padMat = new THREE.MeshStandardMaterial({
    color: '#94A3B8',
    roughness: 0.78,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: '#EA580C',
    roughness: 0.42,
  });

  const base = new THREE.Mesh(baseGeo, nylonMat);
  base.position.y = 0.45;
  base.castShadow = true;
  base.receiveShadow = true;

  const adhesive = new THREE.Mesh(baseGeo, padMat);
  adhesive.scale.set(0.94, 0.28, 0.94);
  adhesive.position.y = 0.14;

  const leftWall = new THREE.Mesh(wallGeo, nylonMat);
  leftWall.position.set(-(channelW / 2 + 0.65), wallH / 2 + 0.4, 0);
  leftWall.castShadow = true;

  const rightWall = new THREE.Mesh(wallGeo, nylonMat);
  rightWall.position.set(channelW / 2 + 0.65, wallH / 2 + 0.4, 0);
  rightWall.castShadow = true;

  const leftLip = new THREE.Mesh(lipGeo, nylonMat);
  leftLip.position.set(-(channelW / 2 - 0.15), wallH + 0.1, 0);

  const rightLip = new THREE.Mesh(lipGeo, nylonMat);
  rightLip.position.set(channelW / 2 - 0.15, wallH + 0.1, 0);

  const indicator = new THREE.Mesh(tabGeo, accentMat);
  indicator.position.set(0, 0.98, 0);

  const pick = new THREE.Mesh(pickGeo, assets.pickMat);
  pick.position.y = wallH * 0.55;

  for (const m of [base, adhesive, leftWall, rightWall, leftLip, rightLip, indicator, pick]) {
    m.userData.wireClipId = clip.id;
    group.add(m);
  }

  return {
    mesh: group,
    dispose: () => {
      baseGeo.dispose();
      wallGeo.dispose();
      lipGeo.dispose();
      tabGeo.dispose();
      pickGeo.dispose();
      nylonMat.dispose();
      padMat.dispose();
      accentMat.dispose();
    },
  };
}

export function getEsp32PinWorldLocalPos(
  pinLabel: string,
  fallbackSide: 'left' | 'right' = 'right',
): THREE.Vector3 {
  const found = findPinByLabel(pinLabel);
  if (found) {
    return new THREE.Vector3(found.xMm, PCB_T + HEADER_H, found.zMm);
  }
  const fallback =
    ESP32_PINS.find((p) => p.label === 'GND' && p.side === fallbackSide) || ESP32_PINS[0];
  return new THREE.Vector3(fallback.xMm, PCB_T + HEADER_H, fallback.zMm);
}
