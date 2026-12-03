import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ESP32_BOARD_DIMS, ESP32_PINS, findPinByLabel } from './esp32Pinout';
import { OledCommand, PlacedComponent } from './types';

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
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = currentMaxAnisotropy;
  return tex;
}

let sharedHaloTex: THREE.CanvasTexture | null = null;
function getHaloTexture(): THREE.CanvasTexture {
  if (!sharedHaloTex) {
    sharedHaloTex = createCanvasTex(128, 128, (ctx) => {
      const grad = ctx.createRadialGradient(64, 64, 2, 64, 64, 63);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.28, 'rgba(255,255,255,0.55)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 128, 128);
    });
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

  const tex = createCanvasTex(w, h, (ctx) => {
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
  });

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
  });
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
  });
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

export interface Esp32BoardHandles {
  group: THREE.Group;
  gpio2LedMat: THREE.MeshStandardMaterial;
  powerLedMat: THREE.MeshStandardMaterial;
  dispose: () => void;
}

export function buildEsp32BoardGroup(): Esp32BoardHandles {
  const group = new THREE.Group();
  group.name = 'ESP32_DevKit_V1';
  const disposables: Array<{ dispose: () => void }> = [];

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
  botPinsInstanced.instanceMatrix.needsUpdate = true;
  group.add(topPinsInstanced, botPinsInstanced);
  disposables.push(unitTopPinGeo, unitBotPinGeo);

  // Clickable pin hit spheres centered on top pins (1.4mm radius for reliable picking)
  const hitGeo = new THREE.SphereGeometry(1.4, 8, 8);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  disposables.push(hitGeo, hitMat);
  for (const p of ESP32_PINS) {
    const hit = new THREE.Mesh(hitGeo, hitMat);
    hit.position.set(p.xMm, PCB_T + HEADER_H + 2.2, p.zMm);
    hit.userData.esp32PinLabel = p.label;
    hit.userData.esp32PinSide = p.side;
    group.add(hit);
  }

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

  for (const spec of SMD_PARTS) {
    const sg = new THREE.Group();
    if (spec.type === 'usbc') {
      sg.add(buildUsbCReceptacle(matMetal, matHole, matChip, disposables));
    } else if (spec.type === 'button') {
      const b1 = makeBox(4.2, 1.1, 3.2, matBtnBody);
      const b2 = makeBox(3.9, 0.12, 2.9, matMetal, 0, 1.1, 0);
      const b3 = makeBox(1.8, 0.55, 1.2, matBtnCap, 0, 1.2, 0);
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
      const body = makeBox(2.9, 1.0, 1.4, matChip, 0, 0.12, 0);
      sg.add(body);
      disposables.push(body.geometry);
      for (const [lx, lz] of [
        [-0.95, 1],
        [0.95, 1],
        [0, -1],
      ]) {
        const leg = makeBox(0.42, 0.18, 0.7, matPin, lx, 0, lz);
        sg.add(leg);
        disposables.push(leg.geometry);
      }
    } else if (spec.type === 'qfn') {
      const body = makeBox(4.0, 0.85, 4.0, matChip);
      const dotGeo = new THREE.CircleGeometry(0.3, 14);
      const dot = new THREE.Mesh(dotGeo, matHole);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(-1.3, 0.86, 1.3);
      sg.add(body, dot);
      disposables.push(body.geometry, dotGeo);
    } else if (spec.type === 'sod') {
      const body = makeBox(2.6, 1.0, 1.5, matChip);
      const band = makeBox(0.4, 0.04, 1.52, matStripe, -0.9, 1.0, 0);
      sg.add(body, band);
      disposables.push(body.geometry, band.geometry);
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
  }

  return {
    group,
    gpio2LedMat,
    powerLedMat,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

// ---------------------------------------------------------------------------
// 400-Point Breadboard + High-Detail 15 Hardware Components
// ---------------------------------------------------------------------------

export interface ComponentVisualHandle {
  group: THREE.Group;
  pinOffsets: Record<string, THREE.Vector3>;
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
  }) => void;
  dispose: () => void;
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
  });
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

export function buildComponentVisual(comp: PlacedComponent): ComponentVisualHandle {
  const group = new THREE.Group();
  group.name = `COMP_${comp.id}`;
  const disposables: Array<{ dispose: () => void }> = [];
  const pinOffsets: Record<string, THREE.Vector3> = {};
  let updateVisual: ComponentVisualHandle['updateVisual'] = () => {};

  const addPinCollider = (pinKey: string, pos: THREE.Vector3) => {
    pinOffsets[pinKey] = pos;
    const g = new THREE.SphereGeometry(1.4, 8, 8);
    const m = new THREE.MeshBasicMaterial({ visible: false });
    const mesh = new THREE.Mesh(g, m);
    mesh.position.copy(pos);
    mesh.userData.compId = comp.id;
    mesh.userData.compPinKey = pinKey;
    group.add(mesh);
    disposables.push(g, m);
  };

  if (comp.type === 'breadboard') {
    const bbTex = createBreadboardTopTexture();
    const bbGeo = new THREE.BoxGeometry(54.5, 8.2, 82.0);
    const bbTopMat = new THREE.MeshStandardMaterial({ map: bbTex, roughness: 0.72 });
    const bbSideMat = new THREE.MeshStandardMaterial({ color: '#ebe3d2', roughness: 0.72 });
    const bbBaseMat = new THREE.MeshStandardMaterial({ color: '#d9cfbb', roughness: 0.8 });

    const bb = new THREE.Mesh(bbGeo, [
      bbSideMat, bbSideMat, bbTopMat, bbSideMat, bbSideMat, bbSideMat,
    ]);
    bb.position.y = 4.1;
    bb.castShadow = true;
    bb.receiveShadow = true;

    const footGeo = new THREE.BoxGeometry(52.5, 0.5, 80.0);
    const foot = new THREE.Mesh(footGeo, bbBaseMat);
    foot.position.y = -0.25;

    group.add(bb, foot);
    disposables.push(bbTex, bbGeo, bbTopMat, bbSideMat, bbBaseMat, footGeo);
  } else if (comp.type === 'led') {
    const colHex = comp.color || '#EF4444';
    const col = new THREE.Color(colHex);
    const ledMat = new THREE.MeshStandardMaterial({
      color: col,
      emissive: col,
      emissiveIntensity: 0.08,
      roughness: 0.18,
      transparent: true,
      opacity: 0.85,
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
    dome.position.y = 3.4;
    dome.castShadow = true;

    const leadMat = new THREE.MeshStandardMaterial({ color: '#d2cfc8', metalness: 0.72, roughness: 0.28 });
    const legA = makeBox(0.55, 3.6, 0.55, leadMat, -1.27, 0, 0);
    const legK = makeBox(0.55, 3.6, 0.55, leadMat, 1.27, 0, 0);

    const resistor = buildInlineResistor(disposables);
    resistor.scale.setScalar(0.68);
    resistor.position.set(-3.2, 1.3, 0);

    const halo = createHaloSprite(colHex, 24, 0);
    halo.position.y = 7.8;

    group.add(dome, legA, legK, resistor, halo);
    disposables.push(domeGeo, ledMat, leadMat, legA.geometry, legK.geometry, halo.material);

    addPinCollider('anode', new THREE.Vector3(-4.8, 0.8, 0));
    addPinCollider('cathode', new THREE.Vector3(1.27, 0.6, 0));

    updateVisual = ({ pwmDuty = 0, digitalVal = 0 }) => {
      const ratio = pwmDuty > 0 ? pwmDuty / 255 : digitalVal ? 1 : 0;
      ledMat.emissiveIntensity = 0.06 + ratio * 2.2;
      (halo.material as THREE.SpriteMaterial).opacity = ratio * 0.78;
    };
  } else if (comp.type === 'button') {
    const tex = createCanvasTex(144, 144, (ctx, w, h) => {
      ctx.fillStyle = '#25344f';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(238,239,238,0.6)';
      ctx.lineWidth = 2;
      ctx.strokeRect(10, 10, w - 20, h - 20);
      ctx.fillStyle = '#eeefee';
      ctx.font = '700 18px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('BTN', w / 2, 32);
      ctx.font = '600 15px sans-serif';
      ctx.fillText('SIG   GND', w / 2, h - 18);
    });
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#1f2b42', roughness: 0.6 });
    const pcbGeo = new THREE.BoxGeometry(12, 1.6, 12);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const bodyMat = new THREE.MeshStandardMaterial({ color: '#2a2d3a', roughness: 0.5 });
    const bezelMat = new THREE.MeshStandardMaterial({ color: '#d9d6cf', metalness: 0.6, roughness: 0.32 });
    const capMat = new THREE.MeshStandardMaterial({ color: '#e3604b', roughness: 0.38 });

    const body = makeBox(6.8, 3.2, 6.8, bodyMat, 0, 1.6, 0);
    const bezel = makeBox(7.2, 0.45, 7.2, bezelMat, 0, 4.8, 0);
    const capProfile = [
      [0, 0], [2.4, 0], [2.4, 1.8], [2.1, 2.3], [1.4, 2.5], [0, 2.55],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const capGeo = new THREE.LatheGeometry(capProfile, 32);
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.y = 5.25;
    cap.castShadow = true;
    cap.userData.interactiveButtonId = comp.id;

    group.add(pcb, body, bezel, cap);
    disposables.push(tex, pcbGeo, pcbMatTop, pcbMatSide, bodyMat, bezelMat, capMat, body.geometry, bezel.geometry, capGeo);

    addPinCollider('sig', new THREE.Vector3(-2.5, 1.2, 5.2));
    addPinCollider('gnd', new THREE.Vector3(2.5, 1.2, 5.2));

    updateVisual = ({ buttonPressed }) => {
      cap.position.y = buttonPressed ? 4.4 : 5.25;
    };
  } else if (comp.type === 'potentiometer') {
    const tex = createCanvasTex(240, 240, (ctx, w, h) => {
      ctx.fillStyle = '#2b5aa8';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = '700 22px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('10K POT', w / 2, 34);
      ctx.font = '700 18px sans-serif';
      ctx.fillText('VCC  OUT  GND', w / 2, h - 22);
    });
    const pcbMatTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 });
    const pcbMatSide = new THREE.MeshStandardMaterial({ color: '#234b8c', roughness: 0.6 });
    const pcbGeo = new THREE.BoxGeometry(20, 1.6, 22);
    const pcb = new THREE.Mesh(pcbGeo, [pcbMatSide, pcbMatSide, pcbMatTop, pcbMatSide, pcbMatSide, pcbMatSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const potBodyMat = new THREE.MeshStandardMaterial({ color: '#3b62b3', roughness: 0.45 });
    const potBody = makeBox(11, 6.5, 10.5, potBodyMat, 0, 1.6, -1.5);
    const metalMat = new THREE.MeshStandardMaterial({ color: '#d9d6cf', metalness: 0.65, roughness: 0.3 });
    const bushGeo = new THREE.CylinderGeometry(4.0, 4.0, 1.4, 24);
    const bush = new THREE.Mesh(bushGeo, metalMat);
    bush.position.set(0, 8.8, -1.5);

    const knobGroup = new THREE.Group();
    knobGroup.position.set(0, 9.5, -1.5);
    const knobGeo = new THREE.CylinderGeometry(5.6, 6.0, 7.0, 20);
    const knobMat = new THREE.MeshStandardMaterial({ color: '#2c3242', roughness: 0.45, flatShading: true });
    const knob = new THREE.Mesh(knobGeo, knobMat);
    knob.position.y = 3.5;
    knob.castShadow = true;
    const capGeo = new THREE.CylinderGeometry(5.0, 5.6, 0.8, 24);
    const capMat = new THREE.MeshStandardMaterial({ color: '#353b4d', roughness: 0.4 });
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.y = 7.4;
    const tickMat = new THREE.MeshStandardMaterial({ color: '#f4efe3', roughness: 0.4 });
    const tick = makeBox(1.1, 0.45, 4.2, tickMat, 0, 7.75, 2.2);
    knobGroup.add(knob, cap, tick);

    group.add(pcb, potBody, bush, knobGroup);
    disposables.push(
      tex, pcbGeo, pcbMatTop, pcbMatSide, potBodyMat, potBody.geometry,
      metalMat, bushGeo, knobGeo, knobMat, capGeo, capMat, tickMat, tick.geometry,
    );

    addPinCollider('vcc', new THREE.Vector3(-2.54, 1.2, 9.5));
    addPinCollider('sig', new THREE.Vector3(0, 1.2, 9.5));
    addPinCollider('gnd', new THREE.Vector3(2.54, 1.2, 9.5));

    updateVisual = ({ potValue = 2048 }) => {
      const norm = potValue / 4095;
      knobGroup.rotation.y = (0.75 - norm * 1.5) * Math.PI;
    };
  } else if (comp.type === 'dht22') {
    const tex = createCanvasTex(240, 320, (ctx, w, h) => {
      ctx.fillStyle = '#f5f2eb';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#334155';
      for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 4; c++) {
          ctx.fillRect(36 + c * 44, 42 + r * 30, 34, 18);
        }
      }
      ctx.fillStyle = '#475569';
      ctx.font = '700 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('AM2302 / DHT22', w / 2, 260);
    });
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#f4f0e8', roughness: 0.45 });
    const topMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 });
    const bodyGeo = new THREE.BoxGeometry(15.2, 7.6, 20.0);
    const body = new THREE.Mesh(bodyGeo, [bodyMat, bodyMat, topMat, bodyMat, bodyMat, bodyMat]);
    body.position.y = 3.8;
    body.castShadow = true;
    const tab = makeBox(15.2, 1.8, 4.0, bodyMat, 0, 0, -11.8);
    group.add(body, tab);
    disposables.push(tex, bodyMat, topMat, bodyGeo, tab.geometry);

    addPinCollider('vcc', new THREE.Vector3(-2.54, 1.5, 10));
    addPinCollider('data', new THREE.Vector3(0, 1.5, 10));
    addPinCollider('gnd', new THREE.Vector3(2.54, 1.5, 10));
  } else if (comp.type === 'hcsr04') {
    const tex = createCanvasTex(900, 400, (ctx, w, h) => {
      ctx.fillStyle = '#3a56a0';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.arc(190, 190, 172, 0, Math.PI * 2);
      ctx.arc(710, 190, 172, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = '700 40px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('HC-SR04P', 450, 70);
      ctx.font = '700 30px sans-serif';
      ctx.fillText('T', 190, 385);
      ctx.fillText('R', 710, 385);
      ctx.font = '600 26px sans-serif';
      ['VCC', 'Trig', 'Echo', 'Gnd'].forEach((lbl, i) => ctx.fillText(lbl, 374 + i * 51, 370));
    });
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#33509a', roughness: 0.6 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.58 });
    const pcbGeo = new THREE.BoxGeometry(45, 1.6, 20);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const aluMat = new THREE.MeshStandardMaterial({ color: '#e2e1dc', roughness: 0.28, metalness: 0.62 });
    const innerMat = new THREE.MeshStandardMaterial({ color: '#3b3e48', roughness: 0.85 });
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
      disc.position.set(cx, 12.8, 0);
      const lip = new THREE.Mesh(coneGeo, aluMat);
      lip.position.set(cx, 13.2, 0);
      group.add(barrel, rim, disc, lip);
    }

    const xtal = makeBox(6.0, 2.6, 2.4, aluMat, 0, 1.6, -5.5);
    const ic = makeBox(5.0, 1.2, 4.0, new THREE.MeshStandardMaterial({ color: '#262833', roughness: 0.5 }), 0, 1.6, 3.0);
    group.add(pcb, xtal, ic);
    disposables.push(tex, pcbSide, pcbTop, pcbGeo, aluMat, innerMat, barrelGeo, rimGeo, meshGeo, coneGeo, xtal.geometry, ic.geometry);

    addPinCollider('vcc', new THREE.Vector3(-3.81, 0.8, 9.5));
    addPinCollider('trig', new THREE.Vector3(-1.27, 0.8, 9.5));
    addPinCollider('echo', new THREE.Vector3(1.27, 0.8, 9.5));
    addPinCollider('gnd', new THREE.Vector3(3.81, 0.8, 9.5));
  } else if (comp.type === 'servo') {
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#3f67c4', roughness: 0.4 });
    const body = makeBox(22.8, 22.7, 12.2, bodyMat, 0, 0, 0);
    const flange = makeBox(32.4, 2.5, 12.2, bodyMat, 0, 15.6, 0);
    const boss1Geo = new THREE.CylinderGeometry(6.1, 6.1, 4.2, 32);
    const boss1 = new THREE.Mesh(boss1Geo, bodyMat);
    boss1.position.set(5.6, 24.8, 0);
    const boss2Geo = new THREE.CylinderGeometry(3.2, 3.2, 4.2, 24);
    const boss2 = new THREE.Mesh(boss2Geo, bodyMat);
    boss2.position.set(-1.4, 24.8, 0);

    const lblTex = createCanvasTex(400, 300, (ctx, w, h) => {
      ctx.fillStyle = '#3f67c4';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#f4efe3';
      ctx.font = '800 92px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SG90', w / 2, 150);
      ctx.font = '600 38px "Barlow Semi Condensed", sans-serif';
      ctx.fillText('MICRO SERVO 9g', w / 2, 210);
    });
    const lblMat = new THREE.MeshStandardMaterial({ map: lblTex, roughness: 0.45 });
    const lblGeo = new THREE.PlaneGeometry(20, 13);
    const lbl = new THREE.Mesh(lblGeo, lblMat);
    lbl.position.set(0, 7.5, 6.12);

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
    const hornMat = new THREE.MeshStandardMaterial({ color: '#f4efe3', roughness: 0.45 });
    const hornMesh = new THREE.Mesh(hornGeo, hornMat);
    const screwGeo = new THREE.CylinderGeometry(1.2, 1.2, 0.6, 16);
    const screwMat = new THREE.MeshStandardMaterial({ color: '#bfbdb8', metalness: 0.7, roughness: 0.3 });
    const screw = new THREE.Mesh(screwGeo, screwMat);
    screw.position.y = 1.9;
    const hornGroup = new THREE.Group();
    hornGroup.position.set(5.6, 26.9, 0);
    hornGroup.add(hornMesh, screw);

    group.add(body, flange, boss1, boss2, lbl, hornGroup);
    disposables.push(
      bodyMat, body.geometry, flange.geometry, boss1Geo, boss2Geo,
      lblTex, lblMat, lblGeo, hornGeo, hornMat, screwGeo, screwMat,
    );

    addPinCollider('vcc', new THREE.Vector3(-12.2, 3.4, 0));
    addPinCollider('sig', new THREE.Vector3(-12.2, 4.8, 1.5));
    addPinCollider('gnd', new THREE.Vector3(-12.2, 3.4, -1.5));

    updateVisual = ({ servoAngle = 90 }) => {
      hornGroup.rotation.y = ((servoAngle - 90) * Math.PI) / 180;
    };
  } else if (comp.type === 'oled') {
    const pcbTex = createCanvasTex(270, 270, (ctx, w, h) => {
      ctx.fillStyle = '#1e3a5c';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.font = '700 18px sans-serif';
      ctx.textAlign = 'center';
      ['GND', 'VCC', 'SCL', 'SDA'].forEach((lbl, i) => ctx.fillText(lbl, w / 2 + (i - 1.5) * 25.4, 24));
    });
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#1b3554', roughness: 0.55 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.55 });
    const pcbGeo = new THREE.BoxGeometry(27, 1.6, 27);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const glassMat = new THREE.MeshStandardMaterial({ color: '#0d1016', roughness: 0.2, metalness: 0.2 });
    const glass = makeBox(24.5, 1.4, 15.0, glassMat, 0, 1.6, -1.0);

    const oledCanvas = document.createElement('canvas');
    oledCanvas.width = 256;
    oledCanvas.height = 128;
    const octx = oledCanvas.getContext('2d')!;
    const oledTex = new THREE.CanvasTexture(oledCanvas);
    oledTex.colorSpace = THREE.SRGBColorSpace;
    const screenGeo = new THREE.PlaneGeometry(22.4, 11.2);
    const screenMat = new THREE.MeshBasicMaterial({ map: oledTex });
    const screen = new THREE.Mesh(screenGeo, screenMat);
    screen.rotation.x = -Math.PI / 2;
    screen.position.set(0, 3.04, -1.0);
    screen.layers.set(1);

    group.add(pcb, glass, screen);
    disposables.push(pcbTex, pcbSide, pcbTop, pcbGeo, glassMat, glass.geometry, oledTex, screenGeo, screenMat);

    addPinCollider('gnd', new THREE.Vector3(-3.81, 0.8, 11.5));
    addPinCollider('vcc', new THREE.Vector3(-1.27, 0.8, 11.5));
    addPinCollider('scl', new THREE.Vector3(1.27, 0.8, 11.5));
    addPinCollider('sda', new THREE.Vector3(3.81, 0.8, 11.5));

    const drawOled = (cmds: OledCommand[]) => {
      octx.fillStyle = '#05070b';
      octx.fillRect(0, 0, 256, 128);
      if (!cmds || cmds.length === 0) {
        octx.fillStyle = '#38bdf8';
        octx.font = 'bold 16px monospace';
        octx.fillText('SSD1306 128x64', 52, 68);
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
      oledTex.needsUpdate = true;
    };
    drawOled([]);
    updateVisual = ({ oledCommands }) => drawOled(oledCommands ?? []);
  } else if (comp.type === 'lcd1602') {
    const pcbMat = new THREE.MeshStandardMaterial({ color: '#1e5b38', roughness: 0.52 });
    const pcb = makeBox(80, 1.8, 36, pcbMat);
    const bezelMat = new THREE.MeshStandardMaterial({ color: '#1b1d24', roughness: 0.42, metalness: 0.25 });
    const bezel = makeBox(71.5, 7.6, 26.2, bezelMat, 0, 1.8, 0);

    const lcdCanvas = document.createElement('canvas');
    lcdCanvas.width = 512;
    lcdCanvas.height = 176;
    const lctx = lcdCanvas.getContext('2d')!;
    const lcdTex = new THREE.CanvasTexture(lcdCanvas);
    lcdTex.colorSpace = THREE.SRGBColorSpace;
    const screenGeo = new THREE.PlaneGeometry(64.5, 16.5);
    const screenMat = new THREE.MeshBasicMaterial({ map: lcdTex });
    const screen = new THREE.Mesh(screenGeo, screenMat);
    screen.rotation.x = -Math.PI / 2;
    screen.position.y = 9.45;
    screen.layers.set(1);

    group.add(pcb, bezel, screen);
    disposables.push(pcbMat, pcb.geometry, bezelMat, bezel.geometry, lcdTex, screenGeo, screenMat);

    addPinCollider('gnd', new THREE.Vector3(-37, 1.0, -3.81));
    addPinCollider('vcc', new THREE.Vector3(-37, 1.0, -1.27));
    addPinCollider('sda', new THREE.Vector3(-37, 1.0, 1.27));
    addPinCollider('scl', new THREE.Vector3(-37, 1.0, 3.81));

    const drawLcd = (lines: [string, string]) => {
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
      lcdTex.needsUpdate = true;
    };
    drawLcd(['LCD 16x2 I2C', 'Ready @ 0x27']);
    updateVisual = ({ lcdLines }) => {
      if (lcdLines) drawLcd(lcdLines);
    };
  } else if (comp.type === 'buzzer') {
    const baseMat = new THREE.MeshStandardMaterial({ color: '#1f2128', roughness: 0.55 });
    const bodyMat = new THREE.MeshStandardMaterial({ color: '#25272f', roughness: 0.45 });
    const rimMat = new THREE.MeshStandardMaterial({ color: '#2f323c', roughness: 0.4 });
    const holeMat = new THREE.MeshStandardMaterial({ color: '#0d0f17', roughness: 0.9 });
    const plusMat = new THREE.MeshStandardMaterial({ color: '#e9e4d8', roughness: 0.5 });

    const base = makeBox(12.6, 1.8, 12.6, baseMat);
    const cylGeo = new THREE.CylinderGeometry(6.0, 6.0, 7.6, 40);
    const cyl = new THREE.Mesh(cylGeo, bodyMat);
    cyl.position.y = 5.6;
    cyl.castShadow = true;

    const rimGeo = new THREE.TorusGeometry(5.8, 0.25, 8, 40);
    const rim = new THREE.Mesh(rimGeo, rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 9.4;

    const holeGeo = new THREE.CircleGeometry(1.2, 24);
    const hole = new THREE.Mesh(holeGeo, holeMat);
    hole.rotation.x = -Math.PI / 2;
    hole.position.y = 9.43;

    const p1 = makeBox(0.35, 0.06, 1.6, plusMat, -3.3, 9.4, 0);
    const p2 = makeBox(1.6, 0.06, 0.35, plusMat, -3.3, 9.4, 0);

    group.add(base, cyl, rim, hole, p1, p2);
    disposables.push(
      baseMat, base.geometry, bodyMat, rimMat, holeMat, plusMat,
      cylGeo, rimGeo, holeGeo, p1.geometry, p2.geometry,
    );

    addPinCollider('sig', new THREE.Vector3(-2.5, 0.5, 4));
    addPinCollider('gnd', new THREE.Vector3(2.5, 0.5, 4));
  } else if (comp.type === 'neopixel') {
    const ringShape = new THREE.Shape();
    ringShape.absarc(0, 0, 13.5, 0, Math.PI * 2, false);
    const hole = new THREE.Path();
    hole.absarc(0, 0, 7.2, 0, Math.PI * 2, true);
    ringShape.holes.push(hole);
    const ringGeo = new THREE.ExtrudeGeometry(ringShape, {
      depth: 1.6,
      bevelEnabled: false,
      curveSegments: 36,
    });
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshStandardMaterial({ color: '#1d2028', roughness: 0.55 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.castShadow = true;
    group.add(ring);
    disposables.push(ringGeo, ringMat);

    const caseMat = new THREE.MeshStandardMaterial({ color: '#f1eee6', roughness: 0.45 });
    const chipMats: Array<{ mat: THREE.MeshStandardMaterial; halo: THREE.Sprite }> = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const cx = Math.cos(a) * 10.2;
      const cz = Math.sin(a) * 10.2;
      const body = makeBox(3.4, 1.1, 3.4, caseMat, cx, 1.6, cz);
      body.rotation.y = -a;
      const lensMat = new THREE.MeshStandardMaterial({
        color: '#e9e6df',
        emissive: '#000000',
        emissiveIntensity: 0.05,
        roughness: 0.25,
      });
      const lensGeo = new THREE.CylinderGeometry(1.1, 1.1, 0.35, 18);
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.set(cx, 2.8, cz);
      const halo = createHaloSprite('#ffffff', 16, 0);
      halo.position.set(cx, 4.0, cz);

      group.add(body, lens, halo);
      chipMats.push({ mat: lensMat, halo });
      disposables.push(body.geometry, lensGeo, lensMat, halo.material);
    }
    disposables.push(caseMat);

    addPinCollider('vcc', new THREE.Vector3(-2.54, 0.8, 12.2));
    addPinCollider('din', new THREE.Vector3(0, 0.8, 12.2));
    addPinCollider('gnd', new THREE.Vector3(2.54, 0.8, 12.2));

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
    const pcbTex = createCanvasTex(430, 170, (ctx, w, h) => {
      ctx.fillStyle = '#2d5bb0';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.font = '700 18px sans-serif';
      ctx.fillText('1 RELAY 5V', 28, h - 22);
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = 3;
      ctx.strokeRect(110, 18, 190, 134);
    });
    const pcbSide = new THREE.MeshStandardMaterial({ color: '#284f99', roughness: 0.55 });
    const pcbTop = new THREE.MeshStandardMaterial({ map: pcbTex, roughness: 0.55 });
    const pcbGeo = new THREE.BoxGeometry(43, 1.6, 17);
    const pcb = new THREE.Mesh(pcbGeo, [pcbSide, pcbSide, pcbTop, pcbSide, pcbSide, pcbSide]);
    pcb.position.y = 0.8;
    pcb.castShadow = true;

    const cubeTex = createCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#2f63d0';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      ctx.textAlign = 'center';
      ctx.font = '700 32px sans-serif';
      ctx.fillText('SRD-05VDC', w / 2, 90);
      ctx.font = '600 24px sans-serif';
      ctx.fillText('10A 250VAC', w / 2, 145);
      ctx.fillText('10A 30VDC', w / 2, 182);
    });
    const cubeSide = new THREE.MeshStandardMaterial({ color: '#2f63d0', roughness: 0.42 });
    const cubeTop = new THREE.MeshStandardMaterial({ map: cubeTex, roughness: 0.42 });
    const cubeGeo = new THREE.BoxGeometry(19, 15.2, 15.2);
    const cube = new THREE.Mesh(cubeGeo, [cubeSide, cubeSide, cubeTop, cubeSide, cubeSide, cubeSide]);
    cube.position.set(-2, 9.2, 0);
    cube.castShadow = true;

    const termMat = new THREE.MeshStandardMaterial({ color: '#2f8f5b', roughness: 0.45 });
    const term = makeBox(8.2, 10, 15, termMat, -16.5, 1.6, 0);
    const ledMat = new THREE.MeshStandardMaterial({ color: '#e8392e', emissive: '#e8392e', emissiveIntensity: 0.08 });
    const led = makeBox(1.8, 1.0, 1.2, ledMat, 11.5, 1.6, 4.0);
    const halo = createHaloSprite('#e8392e', 14, 0);
    halo.position.set(11.5, 3.2, 4.0);

    group.add(pcb, cube, term, led, halo);
    disposables.push(
      pcbTex, pcbSide, pcbTop, pcbGeo, cubeTex, cubeSide, cubeTop, cubeGeo,
      termMat, term.geometry, ledMat, led.geometry, halo.material,
    );

    addPinCollider('vcc', new THREE.Vector3(19.5, 1.2, -2.54));
    addPinCollider('gnd', new THREE.Vector3(19.5, 1.2, 0));
    addPinCollider('in', new THREE.Vector3(19.5, 1.2, 2.54));

    updateVisual = ({ digitalVal }) => {
      ledMat.emissiveIntensity = digitalVal ? 1.8 : 0.08;
      (halo.material as THREE.SpriteMaterial).opacity = digitalVal ? 0.65 : 0;
    };
  } else if (comp.type === 'ldr') {
    const pcbMat = new THREE.MeshStandardMaterial({ color: '#1e40af', roughness: 0.5 });
    const pcb = makeBox(14, 1.6, 32, pcbMat);
    const ldrMat = new THREE.MeshStandardMaterial({ color: '#b91c1c', roughness: 0.4 });
    const ldrGeo = new THREE.CylinderGeometry(2.6, 2.6, 2.2, 20);
    const ldrCell = new THREE.Mesh(ldrGeo, ldrMat);
    ldrCell.position.set(0, 3.6, -12);
    const potMat = new THREE.MeshStandardMaterial({ color: '#0284c7', roughness: 0.4 });
    const pot = makeBox(9, 4.6, 4.6, potMat, 0, 1.6, 2);
    group.add(pcb, ldrCell, pot);
    disposables.push(pcbMat, pcb.geometry, ldrMat, ldrGeo, potMat, pot.geometry);

    addPinCollider('vcc', new THREE.Vector3(-2.54, 1.0, 14.5));
    addPinCollider('gnd', new THREE.Vector3(0, 1.0, 14.5));
    addPinCollider('ao', new THREE.Vector3(2.54, 1.0, 14.5));
  } else if (comp.type === 'pir') {
    const pcbMat = new THREE.MeshStandardMaterial({ color: '#15803d', roughness: 0.55 });
    const pcb = makeBox(32, 1.6, 24, pcbMat);
    const domeMat = new THREE.MeshStandardMaterial({
      color: '#f8fafc',
      roughness: 0.35,
      transparent: true,
      opacity: 0.9,
      flatShading: true,
    });
    const rim = makeBox(23.5, 3.5, 23.5, domeMat, 0, 1.6, 0);
    const domeGeo = new THREE.IcosahedronGeometry(11.4, 1);
    const dome = new THREE.Mesh(domeGeo, domeMat);
    dome.position.y = 5.0;
    const indMat = new THREE.MeshStandardMaterial({ color: '#ef4444', emissive: '#ef4444', emissiveIntensity: 0.05 });
    const indGeo = new THREE.SphereGeometry(1.4, 10, 10);
    const ind = new THREE.Mesh(indGeo, indMat);
    ind.position.set(0, 4.5, 0);
    group.add(pcb, rim, dome, ind);
    disposables.push(pcbMat, pcb.geometry, domeMat, rim.geometry, domeGeo, indMat, indGeo);

    addPinCollider('vcc', new THREE.Vector3(-2.54, 1.0, 11.2));
    addPinCollider('out', new THREE.Vector3(0, 1.0, 11.2));
    addPinCollider('gnd', new THREE.Vector3(2.54, 1.0, 11.2));

    updateVisual = ({ motionDetected, digitalVal }) => {
      indMat.emissiveIntensity = motionDetected || digitalVal ? 2.4 : 0.05;
    };
  } else if (comp.type === 'microsd') {
    const pcbMat = new THREE.MeshStandardMaterial({ color: '#1d4ed8', roughness: 0.5 });
    const steelMat = new THREE.MeshStandardMaterial({ color: '#d1d5db', metalness: 0.85, roughness: 0.24 });
    const cardMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.45 });
    const pcb = makeBox(24, 1.6, 42, pcbMat);
    const cage = makeBox(15, 2.2, 16.5, steelMat, 0, 1.6, -9);
    const card = makeBox(11, 0.9, 15, cardMat, 0, 2.0, -13.5);
    group.add(pcb, cage, card);
    disposables.push(pcbMat, pcb.geometry, steelMat, cage.geometry, cardMat, card.geometry);

    addPinCollider('vcc', new THREE.Vector3(-6.35, 1.0, 19.5));
    addPinCollider('gnd', new THREE.Vector3(-3.81, 1.0, 19.5));
    addPinCollider('miso', new THREE.Vector3(-1.27, 1.0, 19.5));
    addPinCollider('mosi', new THREE.Vector3(1.27, 1.0, 19.5));
    addPinCollider('sck', new THREE.Vector3(3.81, 1.0, 19.5));
    addPinCollider('cs', new THREE.Vector3(6.35, 1.0, 19.5));
  } else if (comp.type === 'battery18650') {
    const cradleMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.65 });
    const cellMat = new THREE.MeshStandardMaterial({ color: '#10b981', roughness: 0.3, metalness: 0.2 });
    const steelMat = new THREE.MeshStandardMaterial({ color: '#d1d5db', metalness: 0.85, roughness: 0.25 });
    const cradle = makeBox(21, 16, 76, cradleMat);
    const cellGeo = new THREE.CylinderGeometry(9, 9, 65, 28);
    const cell = new THREE.Mesh(cellGeo, cellMat);
    cell.rotation.x = Math.PI / 2;
    cell.position.y = 11.2;
    const capGeo = new THREE.CylinderGeometry(4.5, 4.5, 1.4, 18);
    const cap = new THREE.Mesh(capGeo, steelMat);
    cap.rotation.x = Math.PI / 2;
    cap.position.set(0, 11.2, 33);
    group.add(cradle, cell, cap);
    disposables.push(cradleMat, cradle.geometry, cellMat, cellGeo, steelMat, capGeo);

    addPinCollider('vcc', new THREE.Vector3(-3.5, 4.0, 38.0));
    addPinCollider('gnd', new THREE.Vector3(3.5, 4.0, 38.0));
  }

  return {
    group,
    pinOffsets,
    updateVisual,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

// ---------------------------------------------------------------------------
// DuPont-Tipped Jumper Wire Mesh (Pickable & Reconnectable)
// ---------------------------------------------------------------------------

export interface JumperWireMeta {
  compId: string;
  pinKey: string;
  esp32PinLabel: string;
}

export interface JumperWireHandle {
  mesh: THREE.Group;
  meta?: JumperWireMeta;
  setHighlighted: (active: boolean) => void;
  dispose: () => void;
}

export function buildWireCurve(startWorld: THREE.Vector3, endWorld: THREE.Vector3): THREE.CubicBezierCurve3 {
  const plugH = 5.6;
  const dist = startWorld.distanceTo(endWorld);
  const archH = Math.min(11, Math.max(3.8, dist * 0.15));

  const p0 = startWorld.clone().add(new THREE.Vector3(0, plugH, 0));
  const p3 = endWorld.clone().add(new THREE.Vector3(0, plugH, 0));
  const peakY = Math.max(p0.y, p3.y) + archH;
  const p1 = new THREE.Vector3(p0.x, peakY, p0.z).lerp(p3, 0.22);
  p1.y = peakY;
  const p2 = new THREE.Vector3(p3.x, peakY, p3.z).lerp(p0, 0.22);
  p2.y = peakY;

  return new THREE.CubicBezierCurve3(p0, p1, p2, p3);
}

export function buildJumperWireMesh(
  startWorld: THREE.Vector3,
  endWorld: THREE.Vector3,
  colorHex: string,
  meta?: JumperWireMeta,
): JumperWireHandle {
  const wireGroup = new THREE.Group();
  const plugH = 5.6;
  const curve = buildWireCurve(startWorld, endWorld);

  const tubeGeo = new THREE.TubeGeometry(curve, 52, 0.56, 8, false);
  const pickTubeGeo = new THREE.TubeGeometry(curve, 24, 1.55, 6, false);
  const baseColor = new THREE.Color(colorHex);
  const wireMat = new THREE.MeshStandardMaterial({
    color: baseColor,
    roughness: 0.42,
    metalness: 0.06,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 0,
  });
  const pickMat = new THREE.MeshBasicMaterial({ visible: false });

  const tube = new THREE.Mesh(tubeGeo, wireMat);
  tube.castShadow = true;
  const pickTube = new THREE.Mesh(pickTubeGeo, pickMat);
  if (meta) {
    tube.userData.wireRef = meta;
    pickTube.userData.wireRef = meta;
  }
  wireGroup.add(tube, pickTube);

  const housingMat = new THREE.MeshStandardMaterial({ color: '#24272f', roughness: 0.5 });
  const pinMat = new THREE.MeshStandardMaterial({ color: '#d9d4ca', roughness: 0.3, metalness: 0.7 });
  const housingGeo = new THREE.BoxGeometry(2.1, plugH, 2.1);
  const collarGeo = new THREE.BoxGeometry(2.26, 1.3, 2.26);
  const pinTipGeo = new THREE.BoxGeometry(0.55, 1.2, 0.55);
  const plugPickGeo = new THREE.BoxGeometry(3.8, plugH + 2.4, 3.8);

  const ends: Array<{ pt: THREE.Vector3; end: 'esp32' | 'comp' }> = [
    { pt: startWorld, end: 'esp32' },
    { pt: endWorld, end: 'comp' },
  ];

  for (const { pt, end } of ends) {
    const plug = new THREE.Group();
    plug.position.copy(pt);

    const hMesh = new THREE.Mesh(housingGeo, housingMat);
    hMesh.position.y = plugH / 2;
    hMesh.castShadow = true;

    const cMesh = new THREE.Mesh(collarGeo, wireMat);
    cMesh.position.y = plugH - 0.5;

    const pMesh = new THREE.Mesh(pinTipGeo, pinMat);
    pMesh.position.y = -0.5;

    const hitMesh = new THREE.Mesh(plugPickGeo, pickMat);
    hitMesh.position.y = plugH / 2;

    if (meta) {
      const epData = { ...meta, end };
      hMesh.userData.wireEndpoint = epData;
      cMesh.userData.wireEndpoint = epData;
      hitMesh.userData.wireEndpoint = epData;
      hMesh.userData.wireRef = meta;
      cMesh.userData.wireRef = meta;
      hitMesh.userData.wireRef = meta;
    }

    plug.add(hMesh, cMesh, pMesh, hitMesh);
    wireGroup.add(plug);
  }

  return {
    mesh: wireGroup,
    meta,
    setHighlighted: (active: boolean) => {
      if (active) {
        wireMat.emissive.set('#EA580C');
        wireMat.emissiveIntensity = 0.85;
      } else {
        wireMat.emissive.set('#000000');
        wireMat.emissiveIntensity = 0;
      }
    },
    dispose: () => {
      tubeGeo.dispose();
      pickTubeGeo.dispose();
      housingGeo.dispose();
      collarGeo.dispose();
      pinTipGeo.dispose();
      plugPickGeo.dispose();
      wireMat.dispose();
      pickMat.dispose();
      housingMat.dispose();
      pinMat.dispose();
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
