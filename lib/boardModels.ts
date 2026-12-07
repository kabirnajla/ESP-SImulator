import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { COMPONENT_CATALOG } from './esp32Pinout';
import { getMcuBoardPinout } from './boardPinouts';
import {
  getSharedBoxGeometry,
  getSharedCanvasTexture,
  getSharedCylGeometry,
  isSharedAsset,
} from './modelAssetCache';
import { ComponentType, PlacedComponent } from './types';

export interface BoardSubpartHandle {
  key: string;
  group: THREE.Group;
  baseY: number;
  anchorHeight: number;
}

export interface BoardButtonPlungerHandle {
  id: string;
  mesh: THREE.Mesh;
  restY: number;
  travel: number;
}

export interface BoardVisualResult {
  group: THREE.Group;
  pinOffsets: Record<string, THREE.Vector3>;
  pinNormals?: Record<string, THREE.Vector3>;
  subparts: Record<string, BoardSubpartHandle>;
  buttonPlungers?: BoardButtonPlungerHandle[];
  updateVisual: (params: { digitalVal?: number; pwmDuty?: number }) => void;
  tickVisual?: (dt: number, elapsedSec: number) => void;
  setPumpTarget?: (targetInCompLocal: THREE.Vector3 | null, waterSurfaceLocalY?: number) => void;
  dispose: () => void;
}

const MCU_BOARD_TYPES = new Set<ComponentType>([
  'rpi_5',
  'rpi_4b',
  'rpi_zero2w',
  'rpi_pico_w',
  'arduino_uno',
  'arduino_mega',
  'arduino_nano',
  'esp32_s3',
  'esp32_c3',
  'esp32_c6',
  'esp32_cam',
  'esp8266_nodemcu',
  'wemos_d1_mini',
  'xiao_esp32c3',
  'teensy_41',
  'stm32_bluepill',
  'microbit_v2',
]);

export function isMcuBoardType(type: ComponentType): boolean {
  return MCU_BOARD_TYPES.has(type);
}

// ---------------------------------------------------------------------------
// Deterministic RNG & High-DPI Procedural Canvas Helpers
// ---------------------------------------------------------------------------

function createSeededRng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s += 0x6d2b79f5;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashBoardSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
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

function makeRoundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const shape = new THREE.Shape();
  const x0 = -w / 2;
  const y0 = -h / 2;
  const rad = Math.min(r, w / 2 - 0.1, h / 2 - 0.1);
  shape.moveTo(x0 + rad, y0);
  shape.lineTo(x0 + w - rad, y0);
  shape.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + rad);
  shape.lineTo(x0 + w, y0 + h - rad);
  shape.quadraticCurveTo(x0 + w, y0 + h, x0 + w - rad, y0 + h);
  shape.lineTo(x0 + rad, y0 + h);
  shape.quadraticCurveTo(x0, y0 + h, x0, y0 + h - rad);
  shape.lineTo(x0, y0 + rad);
  shape.quadraticCurveTo(x0, y0, x0 + rad, y0);
  return shape;
}

function makeBoardTex(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, cw: number, ch: number) => void,
  disposables: Array<{ dispose: () => void }>,
  cacheKey?: string,
): THREE.Texture {
  if (cacheKey) {
    return getSharedCanvasTexture(cacheKey, w, h, 8, draw);
  }
  if (typeof document === 'undefined') {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    tex.needsUpdate = true;
    disposables.push(tex);
    return tex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    tex.needsUpdate = true;
    disposables.push(tex);
    return tex;
  }
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  disposables.push(tex);
  return tex;
}

function makeBox(
  w: number,
  h: number,
  d: number,
  mat: THREE.Material | THREE.Material[],
  x: number,
  yBottom: number,
  z: number,
  _disposables: Array<{ dispose: () => void }>,
  rotY = 0,
): THREE.Mesh {
  const geo = getSharedBoxGeometry(w, h, d);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, yBottom + h / 2, z);
  mesh.rotation.y = rotY;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function makeCyl(
  rTop: number,
  rBot: number,
  h: number,
  seg: number,
  mat: THREE.Material | THREE.Material[],
  x: number,
  yBottom: number,
  z: number,
  _disposables: Array<{ dispose: () => void }>,
): THREE.Mesh {
  const geo = getSharedCylGeometry(rTop, rBot, h, seg);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, yBottom + h / 2, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

interface SilkLabelSpec {
  text: string;
  xMm: number;
  zMm: number;
  sizeMm?: number;
  align?: CanvasTextAlign;
  rotDeg?: number;
  color?: string;
}

interface SilkPadSpec {
  xMm: number;
  zMm: number;
  wMm: number;
  dMm: number;
  rotDeg?: number;
}

interface ShadowFootprintSpec {
  xMm: number;
  zMm: number;
  wMm: number;
  dMm: number;
  hMm: number;
  rotDeg?: number;
  silkOutline?: boolean;
}

// ---------------------------------------------------------------------------
// ESP32-Grade Detailed Composite Builder for All 11 MCU & SBC Boards
// ---------------------------------------------------------------------------

// Persistent shared PBR material & hit collider pool across all MCU board instances
let sharedBoardPalette: ReturnType<typeof createSharedBoardPalette> | null = null;
function createSharedBoardPalette() {
  return {
    matBlackPlastic: new THREE.MeshStandardMaterial({ color: '#1b1f27', roughness: 0.56, metalness: 0.06 }),
    matHole: new THREE.MeshStandardMaterial({ color: '#090b10', roughness: 0.92, metalness: 0.02 }),
    matChip: new THREE.MeshStandardMaterial({ color: '#21252f', roughness: 0.42, metalness: 0.14 }),
    matSilver: new THREE.MeshStandardMaterial({ color: '#d0d6df', roughness: 0.24, metalness: 0.88 }),
    matBrushed: new THREE.MeshStandardMaterial({ color: '#c4cbd6', roughness: 0.30, metalness: 0.82 }),
    matPinSilver: new THREE.MeshStandardMaterial({ color: '#dadfe6', roughness: 0.22, metalness: 0.90 }),
    matGold: new THREE.MeshStandardMaterial({ color: '#dfb147', roughness: 0.24, metalness: 0.88 }),
    matUsbBlue: new THREE.MeshStandardMaterial({ color: '#1d6ce0', roughness: 0.38, metalness: 0.06 }),
    matWhitePlastic: new THREE.MeshStandardMaterial({ color: '#eeebe2', roughness: 0.48, metalness: 0.04 }),
    matBtnBody: new THREE.MeshStandardMaterial({ color: '#2d323e', roughness: 0.52, metalness: 0.1 }),
    matYellow: new THREE.MeshStandardMaterial({ color: '#f5b800', roughness: 0.42, metalness: 0.06 }),
    matRedCeramic: new THREE.MeshStandardMaterial({ color: '#c4322a', roughness: 0.40, metalness: 0.1 }),
    matResBody: new THREE.MeshStandardMaterial({ color: '#1b1e28', roughness: 0.50, metalness: 0.08 }),
    matCapTan: new THREE.MeshStandardMaterial({ color: '#a87d4b', roughness: 0.36, metalness: 0.12 }),
    matFerrite: new THREE.MeshStandardMaterial({ color: '#2c303a', roughness: 0.58, metalness: 0.18 }),
    matStripe: new THREE.MeshStandardMaterial({ color: '#d7dbe4', roughness: 0.35, metalness: 0.45 }),
    matLedBase: new THREE.MeshStandardMaterial({ color: '#e5e0d4', roughness: 0.45, metalness: 0.04 }),
    matPolyfuse: new THREE.MeshStandardMaterial({ color: '#c29c2c', roughness: 0.34, metalness: 0.62 }),
    matLedGreen: new THREE.MeshStandardMaterial({
      color: '#22c55e',
      emissive: '#22c55e',
      emissiveIntensity: 1.45,
      roughness: 0.22,
    }),
    matLedRed: new THREE.MeshStandardMaterial({
      color: '#ef4444',
      emissive: '#ef4444',
      emissiveIntensity: 1.45,
      roughness: 0.22,
    }),
    matLedAmber: new THREE.MeshStandardMaterial({
      color: '#f59e0b',
      emissive: '#f59e0b',
      emissiveIntensity: 1.15,
      roughness: 0.22,
    }),
    matLedBlue: new THREE.MeshStandardMaterial({
      color: '#3b82f6',
      emissive: '#3b82f6',
      emissiveIntensity: 1.5,
      roughness: 0.22,
    }),
    matLedPurple: new THREE.MeshStandardMaterial({
      color: '#a855f7',
      emissive: '#a855f7',
      emissiveIntensity: 1.75,
      roughness: 0.2,
    }),
    matHit: new THREE.MeshBasicMaterial({ visible: false }),
    // Tight non-overlapping pin colliders (< 2.54mm pitch diameter) so every adjacent pin is individually clickable
    hitMalePinGeo: new THREE.CylinderGeometry(1.12, 1.12, 6.4, 10),
    hitFemaleSockGeo: new THREE.CylinderGeometry(1.16, 1.16, 3.8, 10),
    hitRingGeo: new THREE.CylinderGeometry(1.75, 1.75, 2.6, 12),
    hitEdgePinGeo: new THREE.BoxGeometry(1.06, 2.6, 2.4),
  };
}
function getSharedBoardPalette() {
  if (!sharedBoardPalette) sharedBoardPalette = createSharedBoardPalette();
  return sharedBoardPalette;
}

export function buildMcuBoardVisual(comp: PlacedComponent): BoardVisualResult {
  const group = new THREE.Group();
  group.name = `COMP_${comp.id}`;
  const disposables: Array<{ dispose: () => void }> = [];
  const pinOffsets: Record<string, THREE.Vector3> = {};
  const pinNormals: Record<string, THREE.Vector3> = {};
  const subparts: Record<string, BoardSubpartHandle> = {};
  const buttonPlungers: BoardButtonPlungerHandle[] = [];

  const {
    matBlackPlastic, matHole, matChip, matSilver, matBrushed, matPinSilver, matGold,
    matUsbBlue, matWhitePlastic, matBtnBody, matYellow, matRedCeramic, matResBody,
    matCapTan, matFerrite, matStripe, matLedBase, matPolyfuse,
    matLedGreen, matLedRed, matLedAmber, matLedBlue, matLedPurple,
    matHit, hitMalePinGeo, hitFemaleSockGeo, hitRingGeo, hitEdgePinGeo,
  } = getSharedBoardPalette();

  const pcbT = 1.6;
  const spec = COMPONENT_CATALOG[comp.type];

  const upVec = new THREE.Vector3(0, 1, 0);
  const registerPin = (
    key: string,
    x: number,
    y: number,
    z: number,
    kind: 'male' | 'female' | 'ring' | 'edge' = 'male',
    normal?: THREE.Vector3,
    hitPosOverride?: THREE.Vector3,
  ) => {
    pinOffsets[key] = new THREE.Vector3(x, y, z);
    if (normal) {
      pinNormals[key] = normal.clone().normalize();
    }
    const geo =
      kind === 'female'
        ? hitFemaleSockGeo
        : kind === 'ring'
          ? hitRingGeo
          : kind === 'edge'
            ? hitEdgePinGeo
            : hitMalePinGeo;
    const yCenter =
      kind === 'female'
        ? y + 0.1
        : kind === 'ring'
          ? y + 0.65
          : kind === 'edge'
            ? y + 0.65
            : y + 2.95;
    const hit = new THREE.Mesh(geo, matHit);
    if (hitPosOverride) {
      hit.position.copy(hitPosOverride);
    } else {
      hit.position.set(x, yCenter, z);
      if (normal && normal.dot(upVec) < 0.999) {
        hit.quaternion.setFromUnitVectors(upVec, normal.clone().normalize());
      }
    }
    hit.userData.compId = comp.id;
    hit.userData.compPinKey = key;
    group.add(hit);
  };

  const registerAllBoardPins = (kind: 'male' | 'female') => {
    const boardPins = getMcuBoardPinout(comp.type);
    if (boardPins && boardPins.length > 0) {
      for (const p of boardPins) {
        const pinKind = p.key.startsWith('icsp') || p.key.startsWith('poe') || p.key.startsWith('sw') ? 'male' : kind;
        registerPin(p.key, p.xMm, p.yMm, p.zMm, pinKind);
      }
      return;
    }
    for (const p of spec.pins) {
      registerPin(p.key, 0, pcbT + 8.0, 0, kind);
    }
  };

  const registerMicrobitPins = () => {
    const boardPins = getMcuBoardPinout('microbit_v2') ?? [];
    const ringNormal = new THREE.Vector3(0, 0.22, 1).normalize();
    const edgeNormal = new THREE.Vector3(0, 0.42, 1).normalize();
    for (const p of boardPins) {
      const isRing =
        p.key === 'p0' || p.key === 'p1' || p.key === 'p2' || p.key === '3v' || p.key === 'gnd';
      if (isRing) {
        // Clamp alligator clip radially along the bottom PCB edge while keeping clickable collider on the ring
        registerPin(
          p.key,
          p.xMm,
          pcbT * 0.55,
          20.5,
          'ring',
          ringNormal,
          new THREE.Vector3(p.xMm, p.yMm + 0.65, p.zMm),
        );
      } else {
        registerPin(
          p.key,
          p.xMm,
          p.yMm + 0.08,
          Math.max(p.zMm, 20.3),
          'edge',
          edgeNormal,
          new THREE.Vector3(p.xMm, p.yMm + 0.65, p.zMm),
        );
      }
    }
  };

  /** Registers an individually liftable & inspectable board subpart with tight physical pick bounds */
  const registerSubpart = (
    key: string,
    subGroup: THREE.Group,
    x: number,
    z: number,
    anchorHeight: number,
    rotY = 0,
    pickPadSize?: [number, number, number],
  ) => {
    subGroup.position.set(x, pcbT, z);
    subGroup.rotation.y = rotY;
    if (pickPadSize) {
      const padGeo = new THREE.BoxGeometry(pickPadSize[0], pickPadSize[1], pickPadSize[2]);
      const pad = new THREE.Mesh(padGeo, matHit);
      pad.position.y = pickPadSize[1] / 2;
      subGroup.add(pad);
      disposables.push(padGeo);
    }
    subGroup.userData.compId = comp.id;
    subGroup.userData.compSubpartKey = key;
    let hasPlunger = false;
    subGroup.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        child.userData.compId = comp.id;
        child.userData.compSubpartKey = key;
        if (child.userData.isTactilePlunger) {
          hasPlunger = true;
          const btnId = `${comp.id}:${key}`;
          buttonPlungers.push({
            id: btnId,
            mesh: child as THREE.Mesh,
            restY: typeof child.userData.plungerRestY === 'number' ? child.userData.plungerRestY : child.position.y,
            travel: typeof child.userData.plungerTravel === 'number' ? child.userData.plungerTravel : 0.42,
          });
        }
      }
    });
    if (hasPlunger) {
      const btnId = `${comp.id}:${key}`;
      subGroup.traverse((child) => {
        if ((child as THREE.Mesh).isMesh && (child as THREE.Mesh).material !== matHit) {
          child.userData.interactiveBoardBtnId = btnId;
        }
      });
    }
    group.add(subGroup);
    subparts[key] = {
      key,
      group: subGroup,
      baseY: pcbT,
      anchorHeight,
    };
  };

  // -------------------------------------------------------------------------
  // High-DPI Detailed PCB Builder (45° Copper Traces, Micro-Vias, Gold Pads, Silkscreen)
  // -------------------------------------------------------------------------
  const addDetailedBoardPcb = (opts: {
    w: number;
    l: number;
    radius: number;
    baseColor: string;
    traceLight: string;
    traceDark: string;
    edgeColor: string;
    titleText: string;
    subText: string;
    titlePos?: [number, number];
    silkLabels?: SilkLabelSpec[];
    goldPads?: SilkPadSpec[];
    shadowFootprints?: ShadowFootprintSpec[];
    pin1Pads?: Array<{ xMm: number; zMm: number; sizeMm?: number }>;
    headerPadRows?: Array<{ x0: number; z0: number; count: number; pitch: number; along: 'x' | 'z'; dualOffset?: number }>;
    viaCount?: number;
    traceCount?: number;
    accentHex?: string;
    customDraw?: (
      ctx: CanvasRenderingContext2D,
      tx: (xMm: number) => number,
      ty: (zMm: number) => number,
      pxPerMm: number,
    ) => void;
  }) => {
    const {
      w, l, radius, baseColor, traceLight, traceDark, edgeColor,
      titleText, subText, titlePos, silkLabels = [], goldPads = [],
      shadowFootprints = [], pin1Pads = [],
      headerPadRows = [], viaCount = 48, traceCount = 44, accentHex = '#f1f5f9',
      customDraw,
    } = opts;
    const pxPerMm = Math.min(28, Math.max(12, Math.floor(1024 / Math.max(w, l))));
    const cw = Math.max(256, Math.round(w * pxPerMm));
    const ch = Math.max(256, Math.round(l * pxPerMm));
    const tx = (xMm: number) => (xMm + w / 2) * pxPerMm;
    const ty = (zMm: number) => (zMm + l / 2) * pxPerMm;

    const tex = makeBoardTex(cw, ch, (ctx) => {
      const rng = createSeededRng(hashBoardSeed(comp.type));
      ctx.fillStyle = baseColor;
      ctx.fillRect(0, 0, cw, ch);

      // Subtle radial solder-mask sheen (matching ESP32 finish)
      const grad = ctx.createRadialGradient(cw * 0.48, ch * 0.46, cw * 0.08, cw * 0.5, ch * 0.5, Math.max(cw, ch) * 0.72);
      grad.addColorStop(0, 'rgba(255,255,255,0.065)');
      grad.addColorStop(1, 'rgba(0,0,0,0.16)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, cw, ch);

      // 45-degree routed copper traces
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const traces: Array<Array<[number, number]>> = [];
      for (const row of headerPadRows) {
        const offsets = row.dualOffset ? [-row.dualOffset, row.dualOffset] : [0];
        for (let i = 0; i < row.count; i++) {
          for (const off of offsets) {
            const px = row.along === 'x' ? row.x0 + i * row.pitch : row.x0 + off;
            const pz = row.along === 'z' ? row.z0 + i * row.pitch : row.z0 + off;
            const insetX = px > 0 ? px - 4.5 - (i % 4) * 1.1 : px + 4.5 + (i % 4) * 1.1;
            const insetZ = pz > 0 ? pz - 4.2 - (i % 3) * 1.2 : pz + 4.2 + (i % 3) * 1.2;
            traces.push(buildDogleg45([px, pz], [insetX * 0.85, insetZ * 0.85], i % 2 === 0));
          }
        }
      }
      for (let k = 0; k < traceCount; k++) {
        const p0: [number, number] = [(rng() - 0.5) * (w - 4), (rng() - 0.5) * (l - 4)];
        const len = 3 + rng() * Math.min(14, Math.min(w, l) * 0.45);
        const ang = Math.floor(rng() * 8) * (Math.PI / 4);
        const p1: [number, number] = [p0[0] + Math.cos(ang) * len, p0[1] + Math.sin(ang) * len];
        const p2: [number, number] = [p1[0] + (rng() - 0.5) * 8, p1[1] + (rng() - 0.5) * 8];
        traces.push(buildDogleg45(p0, p1, rng() > 0.5).concat(buildDogleg45(p1, p2, rng() > 0.5).slice(1)));
      }
      const strokeTrace = (pts: Array<[number, number]>) => {
        ctx.beginPath();
        pts.forEach(([x, z], idx) => {
          const cx = tx(Math.max(-w / 2 + 1.2, Math.min(w / 2 - 1.2, x)));
          const cy = ty(Math.max(-l / 2 + 1.2, Math.min(l / 2 - 1.2, z)));
          if (idx === 0) ctx.moveTo(cx, cy);
          else ctx.lineTo(cx, cy);
        });
        ctx.stroke();
      };
      for (const tr of traces) {
        ctx.strokeStyle = traceDark;
        ctx.lineWidth = Math.max(1.8, 0.44 * pxPerMm);
        strokeTrace(tr);
        ctx.strokeStyle = traceLight;
        ctx.lineWidth = Math.max(1.0, 0.24 * pxPerMm);
        strokeTrace(tr);
      }

      // Micro-vias (metallic annular ring + dark drill center)
      for (let v = 0; v < viaCount; v++) {
        const vx = (rng() - 0.5) * (w - 5);
        const vz = (rng() - 0.5) * (l - 5);
        ctx.fillStyle = '#c9b27a';
        ctx.beginPath();
        ctx.arc(tx(vx), ty(vz), Math.max(2.2, 0.36 * pxPerMm), 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#111318';
        ctx.beginPath();
        ctx.arc(tx(vx), ty(vz), Math.max(1.0, 0.16 * pxPerMm), 0, Math.PI * 2);
        ctx.fill();
      }

      // Ambient component shadow footprints + white silkscreen courtyards (matching ESP32 DevKit V1)
      for (const fp of shadowFootprints) {
        const blurPx = Math.min(18, (0.28 + Math.sqrt(Math.max(0.5, fp.hMm)) * 0.34) * pxPerMm);
        const padMm = Math.min(0.75, 0.12 + fp.hMm * 0.06);
        const offMm = Math.min(0.75, fp.hMm * 0.08);
        ctx.save();
        ctx.translate(tx(fp.xMm - offMm * 0.55), ty(fp.zMm + offMm * 0.55));
        if (fp.rotDeg) ctx.rotate((fp.rotDeg * Math.PI) / 180);
        ctx.filter = `blur(${blurPx}px)`;
        ctx.fillStyle = `rgba(0,0,0,${Math.min(0.55, 0.26 + fp.hMm * 0.035)})`;
        ctx.fillRect(
          -((fp.wMm + padMm) * pxPerMm) / 2,
          -((fp.dMm + padMm) * pxPerMm) / 2,
          (fp.wMm + padMm) * pxPerMm,
          (fp.dMm + padMm) * pxPerMm,
        );
        ctx.restore();

        if (fp.silkOutline) {
          ctx.save();
          ctx.translate(tx(fp.xMm), ty(fp.zMm));
          if (fp.rotDeg) ctx.rotate((fp.rotDeg * Math.PI) / 180);
          ctx.strokeStyle = 'rgba(248, 250, 252, 0.75)';
          ctx.lineWidth = Math.max(1.2, 0.12 * pxPerMm);
          ctx.strokeRect(
            -((fp.wMm + 0.7) * pxPerMm) / 2,
            -((fp.dMm + 0.7) * pxPerMm) / 2,
            (fp.wMm + 0.7) * pxPerMm,
            (fp.dMm + 0.7) * pxPerMm,
          );
          ctx.restore();
        }
      }

      // Gold annular pads for header rows
      for (const row of headerPadRows) {
        const offsets = row.dualOffset ? [-row.dualOffset, row.dualOffset] : [0];
        for (let i = 0; i < row.count; i++) {
          for (const off of offsets) {
            const px = row.along === 'x' ? row.x0 + i * row.pitch : row.x0 + off;
            const pz = row.along === 'z' ? row.z0 + i * row.pitch : row.z0 + off;
            ctx.fillStyle = '#d7b46b';
            ctx.beginPath();
            ctx.arc(tx(px), ty(pz), 0.92 * pxPerMm, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#1b1d24';
            ctx.beginPath();
            ctx.arc(tx(px), ty(pz), 0.36 * pxPerMm, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Square gold Pin-1 indicator pads + crisp white Pin-1 index marker
      for (const p1 of pin1Pads) {
        const sz = (p1.sizeMm ?? 1.85) * pxPerMm;
        const cx = tx(p1.xMm);
        const cy = ty(p1.zMm);
        ctx.fillStyle = '#dbb76e';
        ctx.fillRect(cx - sz / 2, cy - sz / 2, sz, sz);
        ctx.fillStyle = '#1b1d24';
        ctx.beginPath();
        ctx.arc(cx, cy, 0.38 * pxPerMm, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.arc(cx - sz * 0.78, cy - sz * 0.78, 0.25 * pxPerMm, 0, Math.PI * 2);
        ctx.fill();
      }

      // Gold rectangular SMD solder pads
      for (const pad of goldPads) {
        ctx.save();
        ctx.translate(tx(pad.xMm), ty(pad.zMm));
        if (pad.rotDeg) ctx.rotate((pad.rotDeg * Math.PI) / 180);
        const pw = pad.wMm * pxPerMm;
        const pd = pad.dMm * pxPerMm;
        ctx.fillStyle = '#a48447';
        ctx.fillRect(-pw / 2 - 1, -pd / 2 - 1, pw + 2, pd + 2);
        ctx.fillStyle = '#dbb76e';
        ctx.fillRect(-pw / 2, -pd / 2, pw, pd);
        ctx.restore();
      }

      // Subtle silkscreen board outline
      ctx.strokeStyle = 'rgba(255,255,255,0.24)';
      ctx.lineWidth = Math.max(1.5, 0.14 * pxPerMm);
      ctx.strokeRect(0.9 * pxPerMm, 0.9 * pxPerMm, cw - 1.8 * pxPerMm, ch - 1.8 * pxPerMm);

      // Optional board-specific custom artwork (e.g., micro:bit graphic waves, Arduino infinity)
      if (customDraw) {
        customDraw(ctx, tx, ty, pxPerMm);
      }

      // Silkscreen reference & pin labels
      for (const lbl of silkLabels) {
        ctx.save();
        ctx.translate(tx(lbl.xMm), ty(lbl.zMm));
        if (lbl.rotDeg) ctx.rotate((lbl.rotDeg * Math.PI) / 180);
        ctx.fillStyle = lbl.color ?? '#f1f5f9';
        const sz = Math.max(9, (lbl.sizeMm ?? 1.25) * pxPerMm);
        ctx.font = `700 ${sz}px "Barlow Semi Condensed", "Space Grotesk", sans-serif`;
        ctx.textAlign = lbl.align ?? 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(lbl.text, 0, 0);
        ctx.restore();
      }

      // Board silkscreen title & subtitle
      const [tX, tZ] = titlePos ?? [-w / 2 + 2.8, l / 2 - 4.4];
      ctx.fillStyle = accentHex;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${Math.max(12, Math.min(24, 1.9 * pxPerMm))}px "Barlow Semi Condensed", sans-serif`;
      ctx.fillText(titleText, tx(tX), ty(tZ));
      if (subText) {
        ctx.fillStyle = 'rgba(255,255,255,0.82)';
        ctx.font = `600 ${Math.max(9, Math.min(15, 1.15 * pxPerMm))}px monospace`;
        ctx.fillText(subText, tx(tX), ty(tZ + 2.4));
      }
    }, disposables, `board_pcb:${comp.type}:${cw}x${ch}`);

    const matTop = new THREE.MeshStandardMaterial({
      color: tex ? '#ffffff' : baseColor,
      map: tex ?? undefined,
      roughness: 0.42,
      metalness: 0.1,
    });
    const matEdge = new THREE.MeshStandardMaterial({
      color: edgeColor,
      roughness: 0.58,
      metalness: 0.06,
    });
    disposables.push(matTop, matEdge);

    const shape = makeRoundedRectShape(w, l, radius);
    const pcbGeo = new THREE.ExtrudeGeometry(shape, { depth: pcbT, bevelEnabled: false, curveSegments: 12 });
    pcbGeo.rotateX(-Math.PI / 2);
    const pos = pcbGeo.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = (pos.getX(i) + w / 2) / w;
      uv[i * 2 + 1] = 1 - (pos.getZ(i) + l / 2) / l;
    }
    pcbGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const pcbMesh = new THREE.Mesh(pcbGeo, [matTop, matEdge]);
    pcbMesh.castShadow = true;
    pcbMesh.receiveShadow = true;
    // CRITICAL: Tag bare PCB substrate so subpart raycasting stops cleanly without leaking!
    pcbMesh.userData.isBarePcb = true;
    pcbMesh.userData.compId = comp.id;
    group.add(pcbMesh);
    disposables.push(pcbGeo);
  };

  // -------------------------------------------------------------------------
  // Composite 3D Electronic Sub-Part Builders (ESP32-Grade Fidelity)
  // -------------------------------------------------------------------------

  const addMountingRings = (holes: Array<{ xMm: number; zMm: number; holeDiaMm: number }>) => {
    for (const h of holes) {
      const rOuter = h.holeDiaMm / 2 + 1.15;
      const rInner = h.holeDiaMm / 2;
      const ringGeo = new THREE.RingGeometry(rInner, rOuter, 20);
      ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(ringGeo, matGold);
      ring.position.set(h.xMm, pcbT + 0.06, h.zMm);
      ring.userData.isBarePcb = true;
      ring.userData.compId = comp.id;
      const holeGeo = new THREE.CylinderGeometry(rInner * 0.94, rInner * 0.94, pcbT + 0.14, 16);
      const holeMesh = new THREE.Mesh(holeGeo, matHole);
      holeMesh.position.set(h.xMm, pcbT / 2, h.zMm);
      holeMesh.userData.isBarePcb = true;
      holeMesh.userData.compId = comp.id;
      group.add(ring, holeMesh);
      disposables.push(ringGeo, holeGeo);
    }
  };

  const buildUsbC = (): THREE.Group => {
    const g = new THREE.Group();
    const h = 3.2;
    const makeStadium = (sw: number, sh: number) => {
      const r = sh / 2;
      const s = new THREE.Shape();
      s.moveTo(-sw / 2 + r, -r);
      s.lineTo(sw / 2 - r, -r);
      s.absarc(sw / 2 - r, 0, r, -Math.PI / 2, Math.PI / 2, false);
      s.lineTo(-sw / 2 + r, r);
      s.absarc(-sw / 2 + r, 0, r, Math.PI / 2, Math.PI * 1.5, false);
      return s;
    };
    const shellGeo = new THREE.ExtrudeGeometry(makeStadium(8.94, h), { depth: 7.2, bevelEnabled: false, curveSegments: 16 });
    shellGeo.translate(0, h / 2, -3.6);
    const shell = new THREE.Mesh(shellGeo, matSilver);
    shell.castShadow = true;
    shell.receiveShadow = true;
    const holeGeo = new THREE.ExtrudeGeometry(makeStadium(8.1, h - 0.65), { depth: 0.4, bevelEnabled: false, curveSegments: 14 });
    holeGeo.translate(0, h / 2, 3.35);
    const hole = new THREE.Mesh(holeGeo, matHole);
    const tongue = makeBox(6.6, 0.55, 4.2, matBlackPlastic, 0, h / 2 - 0.27, 1.5, disposables);
    const tabL = makeBox(0.7, 0.35, 1.8, matSilver, -4.65, 0, -1.6, disposables);
    const tabR = makeBox(0.7, 0.35, 1.8, matSilver, 4.65, 0, -1.6, disposables);
    g.add(shell, hole, tongue, tabL, tabR);
    disposables.push(shellGeo, holeGeo);
    return g;
  };

  const buildMicroUsb = (): THREE.Group => {
    const g = new THREE.Group();
    const shell = makeBox(7.6, 2.75, 5.4, matSilver, 0, 0, 0, disposables);
    const cavity = makeBox(6.7, 1.95, 0.5, matHole, 0, 0.4, 2.55, disposables);
    const tongue = makeBox(5.2, 0.45, 2.6, matBlackPlastic, 0, 1.15, 1.4, disposables);
    const flL = makeBox(0.6, 2.5, 0.4, matSilver, -3.9, 0.15, 2.6, disposables);
    const flR = makeBox(0.6, 2.5, 0.4, matSilver, 3.9, 0.15, 2.6, disposables);
    g.add(shell, cavity, tongue, flL, flR);
    return g;
  };

  const buildUsbB = (): THREE.Group => {
    const g = new THREE.Group();
    const shell = makeBox(16.0, 10.8, 12.0, matSilver, 0, 0, 0, disposables);
    const cavity = makeBox(0.6, 7.6, 8.2, matHole, -7.85, 1.6, 0, disposables);
    const core = makeBox(4.0, 3.6, 4.4, matWhitePlastic, -6.2, 3.6, 0, disposables);
    const lipTop = makeBox(0.8, 0.5, 12.4, matBrushed, -7.9, 10.5, 0, disposables);
    g.add(shell, cavity, core, lipTop);
    return g;
  };

  const buildStackedUsbA = (isUsb3: boolean): THREE.Group => {
    const g = new THREE.Group();
    const shell = makeBox(17.2, 15.2, 13.6, matSilver, 0, 0, 0, disposables);
    const tongueMat = isUsb3 ? matUsbBlue : matBlackPlastic;
    // Two stacked recessed USB-A slots facing +X
    for (const slotY of [2.1, 8.8]) {
      const cav = makeBox(0.8, 4.9, 11.4, matHole, 8.35, slotY, 0, disposables);
      const tongue = makeBox(4.8, 1.35, 10.2, tongueMat, 6.2, slotY + 2.8, 0, disposables);
      g.add(cav, tongue);
    }
    const midBar = makeBox(0.5, 1.2, 13.6, matBrushed, 8.55, 7.1, 0, disposables);
    const rimTop = makeBox(1.2, 0.45, 13.8, matBrushed, 8.2, 15.0, 0, disposables);
    g.add(shell, midBar, rimTop);
    return g;
  };

  const buildRj45Port = (): THREE.Group => {
    const g = new THREE.Group();
    const shell = makeBox(21.2, 13.6, 15.8, matSilver, 0, 0, 0, disposables);
    const cavMain = makeBox(0.9, 8.4, 11.8, matHole, 10.3, 2.2, 0, disposables);
    const cavTab = makeBox(0.9, 2.4, 5.4, matHole, 10.3, 10.2, 0, disposables);
    // 8 tiny gold Ethernet contact fingers inside the jack
    for (let i = 0; i < 8; i++) {
      const fz = -4.2 + i * 1.2;
      g.add(makeBox(1.6, 0.3, 0.45, matGold, 9.6, 2.6, fz, disposables));
    }
    // Iconic top-corner green & amber link/activity LED windows
    const ledG = makeBox(0.6, 1.8, 2.2, matLedGreen, 10.45, 10.8, -5.8, disposables);
    const ledA = makeBox(0.6, 1.8, 2.2, matLedAmber, 10.45, 10.8, 5.8, disposables);
    g.add(shell, cavMain, cavTab, ledG, ledA);
    return g;
  };

  const buildMiniOrMicroHdmi = (w: number, h: number, d: number): THREE.Group => {
    const g = new THREE.Group();
    const shell = makeBox(w, h, d, matSilver, 0, 0, 0, disposables);
    const cav = makeBox(w - 1.1, h - 0.9, 0.5, matHole, 0, 0.45, d / 2 - 0.15, disposables);
    const blade = makeBox(w - 2.0, 0.45, 2.5, matBlackPlastic, 0, h / 2 - 0.22, d / 2 - 1.4, disposables);
    g.add(shell, cav, blade);
    return g;
  };

  const buildDcBarrelJack = (): THREE.Group => {
    const g = new THREE.Group();
    const body = makeBox(14.2, 10.8, 9.0, matBlackPlastic, 0, 0, 0, disposables);
    const boreGeo = new THREE.CylinderGeometry(2.8, 2.8, 2.2, 18);
    boreGeo.rotateZ(Math.PI / 2);
    const bore = new THREE.Mesh(boreGeo, matHole);
    bore.position.set(-6.2, 5.4, 0);
    const pinGeo = new THREE.CylinderGeometry(0.9, 0.9, 3.0, 14);
    pinGeo.rotateZ(Math.PI / 2);
    const centerPin = new THREE.Mesh(pinGeo, matGold);
    centerPin.position.set(-5.7, 5.4, 0);
    const bezel = makeBox(0.5, 10.2, 8.4, matBtnBody, -7.0, 0.3, 0, disposables);
    g.add(body, bezel, bore, centerPin);
    disposables.push(boreGeo, pinGeo);
    return g;
  };

  const buildAudioJack = (): THREE.Group => {
    const g = new THREE.Group();
    const body = makeBox(6.6, 5.8, 11.4, matBlackPlastic, 0, 0, -0.6, disposables);
    const ringGeo = new THREE.CylinderGeometry(2.6, 2.6, 2.4, 18);
    ringGeo.rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(ringGeo, matSilver);
    ring.position.set(0, 2.9, 5.8);
    const holeGeo = new THREE.CylinderGeometry(1.75, 1.75, 2.55, 16);
    holeGeo.rotateX(Math.PI / 2);
    const hole = new THREE.Mesh(holeGeo, matHole);
    hole.position.set(0, 2.9, 5.85);
    g.add(body, ring, hole);
    disposables.push(ringGeo, holeGeo);
    return g;
  };

  const buildTactileBtn = (capMat: THREE.Material, scale = 1): THREE.Group => {
    const g = new THREE.Group();
    const b1 = makeBox(4.2 * scale, 1.15 * scale, 3.4 * scale, matBtnBody, 0, 0, 0, disposables);
    const b2 = makeBox(3.9 * scale, 0.14 * scale, 3.1 * scale, matSilver, 0, 1.15 * scale, 0, disposables);
    const cap = makeCyl(0.95 * scale, 1.0 * scale, 0.72 * scale, 14, capMat, 0, 1.28 * scale, 0, disposables);
    cap.userData.isTactilePlunger = true;
    cap.userData.plungerRestY = cap.position.y;
    cap.userData.plungerTravel = 0.42 * scale;
    g.add(b1, b2, cap);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        g.add(makeBox(0.8 * scale, 0.28 * scale, 0.65 * scale, matPinSilver, sx * 2.45 * scale, 0, sz * 1.15 * scale, disposables));
      }
    }
    return g;
  };

  const buildSot223 = (): THREE.Group => {
    const g = new THREE.Group();
    g.add(makeBox(6.5, 1.6, 3.5, matChip, 0, 0.1, 0, disposables));
    g.add(makeBox(3.1, 0.28, 1.75, matPinSilver, 0, 0, -2.55, disposables));
    for (const lx of [-2.3, 0, 2.3]) {
      g.add(makeBox(0.7, 0.24, 1.75, matPinSilver, lx, 0, 2.45, disposables));
      g.add(makeBox(0.7, 0.62, 0.26, matPinSilver, lx, 0.18, 1.72, disposables));
    }
    return g;
  };

  const buildSot23 = (): THREE.Group => {
    const g = new THREE.Group();
    g.add(makeBox(2.9, 1.0, 1.4, matChip, 0, 0.22, 0, disposables));
    for (const [lx, lz, side] of [
      [-0.95, 1.02, 1],
      [0.95, 1.02, 1],
      [0, -1.02, -1],
    ] as const) {
      g.add(makeBox(0.45, 0.14, 0.62, matPinSilver, lx, 0.04, lz, disposables));
      g.add(makeBox(0.42, 0.42, 0.22, matPinSilver, lx, 0.16, lz - side * 0.28, disposables));
      g.add(makeBox(0.62, 0.06, 0.8, matGold, lx, 0, lz + side * 0.06, disposables));
    }
    return g;
  };

  const buildIcPackage = (opts: {
    w: number;
    h: number;
    d: number;
    label: string;
    subLabel?: string;
    metallicTop?: boolean;
    gullWingPinsPerSide?: number;
  }): THREE.Group => {
    const { w, h, d, label, subLabel, metallicTop = false, gullWingPinsPerSide = 0 } = opts;
    const g = new THREE.Group();
    const topTex = makeBoardTex(256, 256, (ctx, cw, ch) => {
      ctx.fillStyle = metallicTop ? '#c8cfd8' : '#232732';
      ctx.fillRect(0, 0, cw, ch);
      if (metallicTop) {
        for (let r = 0; r < 64; r++) {
          ctx.fillStyle = `rgba(255,255,255,${0.035 + (r % 4) * 0.014})`;
          ctx.fillRect(0, (r * ch) / 64, cw, 2);
        }
      }
      // Subtle bevel border
      ctx.strokeStyle = metallicTop ? 'rgba(60,68,80,0.35)' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 5;
      ctx.strokeRect(8, 8, cw - 16, ch - 16);
      // Pin-1 orientation dot
      ctx.fillStyle = metallicTop ? '#475569' : '#64748b';
      ctx.beginPath();
      ctx.arc(32, 32, 11, 0, Math.PI * 2);
      ctx.fill();
      // Laser etched IC typography
      ctx.fillStyle = metallicTop ? '#334155' : '#cbd5e1';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `700 ${label.length > 9 ? 28 : 34}px "Barlow Semi Condensed", monospace`;
      ctx.fillText(label, cw / 2, subLabel ? ch * 0.46 : ch * 0.54);
      if (subLabel) {
        ctx.fillStyle = metallicTop ? '#475569' : '#94a3b8';
        ctx.font = '600 22px monospace';
        ctx.fillText(subLabel, cw / 2, ch * 0.68);
      }
    }, disposables, `ic_top:${label}:${subLabel ?? ''}:${metallicTop ? 'm' : 'p'}`);

    const sideMat = metallicTop ? matBrushed : matChip;
    const topMat = new THREE.MeshStandardMaterial({
      color: '#ffffff',
      map: topTex ?? undefined,
      roughness: metallicTop ? 0.28 : 0.44,
      metalness: metallicTop ? 0.84 : 0.14,
    });
    disposables.push(topMat);
    const body = makeBox(w, h, d, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat], 0, 0.06, 0, disposables);
    g.add(body);

    if (gullWingPinsPerSide > 0) {
      const total = gullWingPinsPerSide * 4;
      const pinGeo = new THREE.BoxGeometry(0.28, 0.22, 0.72);
      const inst = new THREE.InstancedMesh(pinGeo, matPinSilver, total);
      const dummy = new THREE.Object3D();
      let idx = 0;
      for (let i = 0; i < gullWingPinsPerSide; i++) {
        const t = -0.38 + (0.76 * i) / Math.max(1, gullWingPinsPerSide - 1);
        // Front (+Z) & Back (-Z)
        for (const sz of [-1, 1]) {
          dummy.position.set(t * w, 0.14, sz * (d / 2 + 0.34));
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          inst.setMatrixAt(idx++, dummy.matrix);
        }
        // Left (-X) & Right (+X)
        for (const sx of [-1, 1]) {
          dummy.position.set(sx * (w / 2 + 0.34), 0.14, t * d);
          dummy.rotation.set(0, Math.PI / 2, 0);
          dummy.updateMatrix();
          inst.setMatrixAt(idx++, dummy.matrix);
        }
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      g.add(inst);
      disposables.push(pinGeo);
    }
    return g;
  };

  const buildDip28 = (label: string): THREE.Group => {
    const g = new THREE.Group();
    const sock = makeBox(35.6, 3.0, 9.2, matBlackPlastic, 0, 0, 0, disposables);
    const topTex = makeBoardTex(512, 140, (ctx, cw, ch) => {
      ctx.fillStyle = '#20242e';
      ctx.fillRect(0, 0, cw, ch);
      // Pin-1 semicircular notch on left
      ctx.fillStyle = '#0d0f14';
      ctx.beginPath();
      ctx.arc(0, ch / 2, 26, -Math.PI / 2, Math.PI / 2);
      ctx.fill();
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '700 36px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cw * 0.53, ch * 0.45);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '600 20px monospace';
      ctx.fillText('ATMEL · AVR 16MHz', cw * 0.53, ch * 0.74);
    }, disposables, `dip28_top:${label}`);
    const topMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: topTex ?? undefined, roughness: 0.45, metalness: 0.1 });
    disposables.push(topMat);
    const ic = makeBox(34.2, 2.8, 7.2, [matChip, matChip, topMat, matChip, matChip, matChip], 0, 2.8, 0, disposables);
    g.add(sock, ic);
    // 28 metallic DIP legs (14 per side)
    const legGeo = new THREE.BoxGeometry(0.55, 2.4, 0.55);
    const legs = new THREE.InstancedMesh(legGeo, matPinSilver, 28);
    const dummy = new THREE.Object3D();
    let idx = 0;
    for (let i = 0; i < 14; i++) {
      const lx = -16.51 + i * 2.54;
      for (const sz of [-3.9, 3.9]) {
        dummy.position.set(lx, 2.6, sz);
        dummy.updateMatrix();
        legs.setMatrixAt(idx++, dummy.matrix);
      }
    }
    legs.instanceMatrix.needsUpdate = true;
    legs.computeBoundingSphere();
    g.add(legs);
    disposables.push(legGeo);
    return g;
  };

  const buildRfShield = (w: number, h: number, d: number, title: string, sub: string): THREE.Group => {
    const g = new THREE.Group();
    const tex = makeBoardTex(512, 512, (ctx, cw, ch) => {
      ctx.fillStyle = '#d4d4ce';
      ctx.fillRect(0, 0, cw, ch);
      for (let r = 0; r < 80; r++) {
        ctx.fillStyle = `rgba(255,255,255,${0.04 + (r % 5) * 0.015})`;
        ctx.fillRect(0, (r * ch) / 80, cw, 2);
      }
      ctx.strokeStyle = '#475569';
      ctx.lineWidth = 6;
      ctx.strokeRect(14, 14, cw - 28, ch - 28);
      // Wi-Fi arc icon
      ctx.strokeStyle = '#334155';
      ctx.fillStyle = '#334155';
      ctx.lineCap = 'round';
      ctx.lineWidth = 10;
      for (const rad of [24, 44, 64]) {
        ctx.beginPath();
        ctx.arc(cw / 2, 145, rad, -Math.PI * 0.78, -Math.PI * 0.22);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(cw / 2, 145, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '800 50px "Barlow Semi Condensed", sans-serif';
      ctx.fillText(title, cw / 2, 260);
      ctx.font = '600 28px monospace';
      ctx.fillText(sub, cw / 2, 330);
      ctx.font = '600 24px monospace';
      ctx.fillText('FCC · CE · 2.4/5GHz', cw / 2, 420);
    }, disposables, `rf_shield:${title}:${sub}`);
    const topMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex ?? undefined, roughness: 0.28, metalness: 0.8 });
    disposables.push(topMat);
    g.add(makeBox(w, h, d, [matBrushed, matBrushed, topMat, matBrushed, matBrushed, matBrushed], 0, 0, 0, disposables));
    return g;
  };

  const buildElectrolyticCap = (r: number, h: number): THREE.Group => {
    const g = new THREE.Group();
    const base = makeBox(r * 2.15, 0.55, r * 2.15, matBlackPlastic, 0, 0, 0, disposables);
    const topTex = makeBoardTex(128, 128, (ctx) => {
      ctx.fillStyle = '#cfd5de';
      ctx.fillRect(0, 0, 128, 128);
      // Black cathode polarity crescent on left
      ctx.fillStyle = '#181c24';
      ctx.fillRect(0, 0, 38, 128);
      // Scored vent cross
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(42, 42);
      ctx.lineTo(86, 86);
      ctx.moveTo(86, 42);
      ctx.lineTo(42, 86);
      ctx.stroke();
    }, disposables, 'elec_cap_top');
    const topMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: topTex ?? undefined, roughness: 0.25, metalness: 0.85 });
    disposables.push(topMat);
    const cyl = makeCyl(r, r, h, 18, [matSilver, topMat, matSilver], 0, 0.55, 0, disposables);
    g.add(base, cyl);
    return g;
  };

  const buildCrystalCan = (w: number, h: number, d: number, freqText = '16.000'): THREE.Group => {
    const g = new THREE.Group();
    const flange = makeBox(w + 0.8, 0.45, d + 0.6, matSilver, 0, 0, 0, disposables);
    const topTex = makeBoardTex(256, 128, (ctx, cw, ch) => {
      ctx.fillStyle = '#d4dae3';
      ctx.fillRect(0, 0, cw, ch);
      ctx.fillStyle = '#334155';
      ctx.font = '700 44px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(freqText, cw / 2, ch / 2);
    }, disposables, `xtal_can:${freqText}`);
    const topMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: topTex ?? undefined, roughness: 0.24, metalness: 0.88 });
    disposables.push(topMat);
    const can = makeBox(w, h, d, [matSilver, matSilver, topMat, matSilver, matSilver, matSilver], 0, 0.45, 0, disposables);
    g.add(flange, can);
    return g;
  };

  const buildSmdCrystal = (w: number, h: number, d: number): THREE.Group => {
    const g = new THREE.Group();
    g.add(makeBox(w, h * 0.35, d, matBtnBody, 0, 0, 0, disposables));
    g.add(makeBox(w * 0.9, h * 0.65, d * 0.9, matSilver, 0, h * 0.35, 0, disposables));
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        g.add(makeBox(0.55, 0.25, 0.55, matGold, sx * (w * 0.36), 0, sz * (d * 0.36), disposables));
      }
    }
    return g;
  };

  const buildInductor = (size: number, h: number, label = '2R2'): THREE.Group => {
    const g = new THREE.Group();
    const tex = makeBoardTex(128, 128, (ctx) => {
      ctx.fillStyle = '#2d313c';
      ctx.fillRect(0, 0, 128, 128);
      ctx.fillStyle = '#cbd5e1';
      ctx.font = '700 44px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 64, 64);
    }, disposables, `ind_top:${label}`);
    const topMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: tex ?? undefined, roughness: 0.52, metalness: 0.2 });
    disposables.push(topMat);
    g.add(makeBox(size, h, size, [matFerrite, matFerrite, topMat, matFerrite, matFerrite, matFerrite], 0, 0, 0, disposables));
    g.add(makeBox(0.45, h * 0.55, size * 0.72, matPinSilver, -size / 2 - 0.1, 0, 0, disposables));
    g.add(makeBox(0.45, h * 0.55, size * 0.72, matPinSilver, size / 2 + 0.1, 0, 0, disposables));
    return g;
  };

  const buildFfcConnector = (w: number, h: number, d: number, darkBody = false): THREE.Group => {
    const g = new THREE.Group();
    const baseMat = darkBody ? matBlackPlastic : matWhitePlastic;
    const latchMat = darkBody ? matBtnBody : matBlackPlastic;
    g.add(makeBox(w, h * 0.78, d, baseMat, 0, 0, 0, disposables));
    // Hinged ribbon locking latch on top
    g.add(makeBox(w * 0.65, h * 0.32, d * 0.92, latchMat, 0, h * 0.72, 0, disposables));
    // Metallic retention clips at both ends
    g.add(makeBox(w * 0.9, 0.5, 0.8, matSilver, 0, 0, -d / 2 - 0.2, disposables));
    g.add(makeBox(w * 0.9, 0.5, 0.8, matSilver, 0, 0, d / 2 + 0.2, disposables));
    return g;
  };

  const buildSmd0603 = (kind: 'res' | 'cap' | 'diode' | 'led', ledMat?: THREE.Material): THREE.Group => {
    const g = new THREE.Group();
    if (kind === 'res' || kind === 'cap') {
      const h = kind === 'res' ? 0.5 : 0.82;
      g.add(makeBox(1.15, h, 0.85, kind === 'res' ? matResBody : matCapTan, 0, 0, 0, disposables));
      g.add(makeBox(0.36, h + 0.03, 0.88, matPinSilver, -0.72, 0, 0, disposables));
      g.add(makeBox(0.36, h + 0.03, 0.88, matPinSilver, 0.72, 0, 0, disposables));
    } else if (kind === 'diode') {
      g.add(makeBox(2.6, 1.05, 1.5, matChip, 0, 0, 0, disposables));
      g.add(makeBox(0.42, 0.05, 1.52, matStripe, -0.88, 1.05, 0, disposables));
      g.add(makeBox(0.45, 0.3, 0.9, matPinSilver, -1.5, 0, 0, disposables));
      g.add(makeBox(0.45, 0.3, 0.9, matPinSilver, 1.5, 0, 0, disposables));
    } else {
      g.add(makeBox(1.7, 0.32, 0.9, matLedBase, 0, 0, 0, disposables));
      g.add(makeBox(1.25, 0.38, 0.78, ledMat ?? matLedGreen, 0, 0.32, 0, disposables));
    }
    return g;
  };

  const makePointedPinGeo = (shaftH: number, width = 0.64): THREE.BufferGeometry => {
    const shaft = new THREE.BoxGeometry(width, shaftH, width);
    shaft.translate(0, shaftH / 2, 0);
    const tip = new THREE.ConeGeometry(width * 0.7, 0.48, 4, 1);
    tip.rotateY(Math.PI / 4);
    tip.translate(0, shaftH + 0.24, 0);
    const merged = mergeGeometries([shaft.toNonIndexed(), tip.toNonIndexed()]);
    shaft.dispose();
    tip.dispose();
    if (merged) {
      disposables.push(merged);
      return merged;
    }
    const fallback = new THREE.BoxGeometry(width, shaftH + 0.4, width);
    fallback.translate(0, (shaftH + 0.4) / 2, 0);
    disposables.push(fallback);
    return fallback;
  };

  const buildPinHeader2x3 = (is2x3 = true, count = 6): THREE.Group => {
    const g = new THREE.Group();
    const pinGeo = makePointedPinGeo(5.4, 0.64);
    if (is2x3) {
      g.add(makeBox(5.1, 2.5, 7.62, matBlackPlastic, 0, 0, 0, disposables));
      for (const sz of [-1.27, 1.27]) {
        g.add(makeBox(5.14, 0.45, 0.14, matHole, 0, 2.1, sz, disposables));
      }
      g.add(makeBox(0.14, 0.45, 7.64, matHole, 0, 2.1, 0, disposables));
      for (const sx of [-1.27, 1.27]) {
        for (const sz of [-2.54, 0, 2.54]) {
          const pin = new THREE.Mesh(pinGeo, matGold);
          pin.position.set(sx, 2.5, sz);
          pin.castShadow = true;
          g.add(pin);
        }
      }
    } else {
      const stripW = count * 2.54;
      g.add(makeBox(stripW, 2.5, 2.54, matBlackPlastic, 0, 0, 0, disposables));
      for (let i = 1; i < count; i++) {
        const nx = -stripW / 2 + i * 2.54;
        g.add(makeBox(0.14, 0.45, 2.56, matHole, nx, 2.1, 0, disposables));
      }
      for (let i = 0; i < count; i++) {
        const px = -((count - 1) * 2.54) / 2 + i * 2.54;
        const pin = new THREE.Mesh(pinGeo, matGold);
        pin.position.set(px, 2.5, 0);
        pin.castShadow = true;
        g.add(pin);
      }
    }
    return g;
  };

  const addDualRowHeader40 = (cx: number, z: number) => {
    const stripW = 50.8;
    const base = makeBox(stripW, 2.5, 5.1, matBlackPlastic, cx, pcbT, z, disposables);
    group.add(base);
    // Recessed inter-pin notches on header plastic (ESP32-grade detail)
    const notchParts: THREE.BufferGeometry[] = [];
    for (let i = 1; i < 20; i++) {
      const ng = new THREE.BoxGeometry(0.14, 0.48, 5.14);
      ng.translate(cx - stripW / 2 + i * 2.54, pcbT + 2.28, z);
      notchParts.push(ng.toNonIndexed());
      ng.dispose();
    }
    const midGroove = new THREE.BoxGeometry(stripW + 0.04, 0.48, 0.14);
    midGroove.translate(cx, pcbT + 2.28, z);
    notchParts.push(midGroove.toNonIndexed());
    midGroove.dispose();
    const mergedNotches = mergeGeometries(notchParts);
    notchParts.forEach((p) => p.dispose());
    if (mergedNotches) {
      group.add(new THREE.Mesh(mergedNotches, matHole));
      disposables.push(mergedNotches);
    }

    const pinGeo = makePointedPinGeo(5.4, 0.64);
    const inst = new THREE.InstancedMesh(pinGeo, matGold, 40);
    const dummy = new THREE.Object3D();
    let idx = 0;
    for (let col = 0; col < 20; col++) {
      const px = cx - (19 * 2.54) / 2 + col * 2.54;
      for (const rz of [-1.27, 1.27]) {
        dummy.position.set(px, pcbT + 2.5, z + rz);
        dummy.updateMatrix();
        inst.setMatrixAt(idx++, dummy.matrix);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = true;
    group.add(inst);
  };

  const addSingleRowMalePins = (
    count: number,
    x: number,
    zStart: number,
    pitch: number,
    along: 'z' | 'x' = 'z',
  ) => {
    const len = count * pitch;
    const midX = along === 'x' ? x + ((count - 1) * pitch) / 2 : x;
    const midZ = along === 'z' ? zStart + ((count - 1) * pitch) / 2 : zStart;
    const base =
      along === 'z'
        ? makeBox(2.5, 2.5, len, matBlackPlastic, midX, pcbT, midZ, disposables)
        : makeBox(len, 2.5, 2.5, matBlackPlastic, midX, pcbT, midZ, disposables);
    group.add(base);

    const notchParts: THREE.BufferGeometry[] = [];
    for (let i = 1; i < count; i++) {
      const ng =
        along === 'z'
          ? new THREE.BoxGeometry(2.54, 0.45, 0.14)
          : new THREE.BoxGeometry(0.14, 0.45, 2.54);
      if (along === 'z') ng.translate(x, pcbT + 2.3, zStart + (i - 0.5) * pitch);
      else ng.translate(x + (i - 0.5) * pitch, pcbT + 2.3, zStart);
      notchParts.push(ng.toNonIndexed());
      ng.dispose();
    }
    const mergedNotches = mergeGeometries(notchParts);
    notchParts.forEach((p) => p.dispose());
    if (mergedNotches) {
      group.add(new THREE.Mesh(mergedNotches, matHole));
      disposables.push(mergedNotches);
    }

    const pinGeo = makePointedPinGeo(5.4, 0.62);
    const inst = new THREE.InstancedMesh(pinGeo, matGold, count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const px = along === 'x' ? x + i * pitch : x;
      const pz = along === 'z' ? zStart + i * pitch : zStart;
      dummy.position.set(px, pcbT + 2.5, pz);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = true;
    group.add(inst);
  };

  const addFemaleHeader = (cols: number, rows: number, x: number, z: number) => {
    const w = cols * 2.54 + 0.4;
    const d = rows * 2.54 + 0.4;
    const block = makeBox(w, 8.2, d, matBlackPlastic, x, pcbT, z, disposables);
    group.add(block);
    const total = cols * rows;
    const slotGeo = new THREE.BoxGeometry(1.16, 0.28, 1.16);
    const inst = new THREE.InstancedMesh(slotGeo, matHole, total);
    const contactGeo = new THREE.BoxGeometry(0.45, 0.16, 0.45);
    const contactInst = new THREE.InstancedMesh(contactGeo, matGold, total);
    const dummy = new THREE.Object3D();
    let idx = 0;
    for (let c = 0; c < cols; c++) {
      const cx = x - ((cols - 1) * 2.54) / 2 + c * 2.54;
      for (let r = 0; r < rows; r++) {
        const cz = z - ((rows - 1) * 2.54) / 2 + r * 2.54;
        dummy.position.set(cx, pcbT + 8.12, cz);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);
        dummy.position.set(cx, pcbT + 7.98, cz);
        dummy.updateMatrix();
        contactInst.setMatrixAt(idx, dummy.matrix);
        idx++;
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    contactInst.instanceMatrix.needsUpdate = true;
    contactInst.computeBoundingSphere();
    group.add(inst, contactInst);
    disposables.push(slotGeo, contactGeo);
  };

  /** Helper to place numbered 0603 SMD capacitors & resistors with tight pick bounds */
  const placeSmdBank = (
    items: Array<{ key: string; kind: 'res' | 'cap'; x: number; z: number; rotY?: number }>,
  ) => {
    for (const it of items) {
      const sg = buildSmd0603(it.kind);
      registerSubpart(it.key, sg, it.x, it.z, 1.6, it.rotY ?? 0, [1.85, 0.9, 1.0]);
    }
  };

  // =========================================================================
  // BUILD ALL 11 BOARDS AT FULL ESP32-GRADE VISUAL & INTERACTIVE FIDELITY
  // =========================================================================
  switch (comp.type) {
    // -----------------------------------------------------------------------
    // 1 & 2. RASPBERRY PI 5 & RASPBERRY PI 4 MODEL B
    // -----------------------------------------------------------------------
    case 'rpi_5':
    case 'rpi_4b': {
      const isPi5 = comp.type === 'rpi_5';
      const w = 85;
      const l = 56;
      addDetailedBoardPcb({
        w,
        l,
        radius: 3.0,
        baseColor: isPi5 ? '#1b7a3f' : '#19743a',
        traceLight: 'rgba(134, 239, 172, 0.30)',
        traceDark: 'rgba(8, 45, 22, 0.48)',
        edgeColor: '#12542b',
        titleText: isPi5 ? 'Raspberry Pi 5' : 'Raspberry Pi 4 Model B',
        subText: isPi5 ? 'BCM2712 · RP1 · PCIe 2.0 · 40-Pin GPIO' : 'BCM2711 · Dual 4K · Gigabit Eth',
        titlePos: [-36, 17.5],
        viaCount: 72,
        traceCount: 64,
        headerPadRows: [{ x0: -34.13, z0: -24.5, count: 20, pitch: 2.54, along: 'x', dualOffset: 1.27 }],
        pin1Pads: [{ xMm: -34.13, zMm: -23.23, sizeMm: 1.9 }],
        shadowFootprints: [
          { xMm: -10, zMm: -24.5, wMm: 50.8, dMm: 5.1, hMm: 2.5, silkOutline: true },
          { xMm: -8, zMm: -1.5, wMm: 15.6, dMm: 15.6, hMm: 2.2, silkOutline: true },
          { xMm: 8.6, zMm: -1.5, wMm: 11.4, dMm: 9.2, hMm: 1.4, silkOutline: true },
          { xMm: -31.2, zMm: -10.8, wMm: 11.6, dMm: 12.6, hMm: 2.0, silkOutline: true },
          { xMm: -22.5, zMm: 12.5, wMm: 6.2, dMm: 6.2, hMm: 1.1, silkOutline: true },
          { xMm: 33.8, zMm: isPi5 ? 16.5 : -16.5, wMm: 21.2, dMm: 15.8, hMm: 13.6 },
          { xMm: 35.6, zMm: 0, wMm: 17.2, dMm: 13.6, hMm: 15.2 },
          { xMm: 35.6, zMm: isPi5 ? -16.5 : 16.5, wMm: 17.2, dMm: 13.6, hMm: 15.2 },
        ],
        silkLabels: [
          { text: 'GPIO (40-PIN)', xMm: -10, zMm: -20.2, sizeMm: 1.25 },
          { text: 'J8', xMm: -37.8, zMm: -24.5, sizeMm: 1.0 },
          { text: 'USB-C PWR', xMm: -31.5, zMm: 20.0, sizeMm: 1.05 },
          { text: 'HDMI0', xMm: -16.5, zMm: 20.0, sizeMm: 1.05 },
          { text: 'HDMI1', xMm: -3.5, zMm: 20.0, sizeMm: 1.05 },
          ...(isPi5 ? [{ text: 'UART', xMm: -10.0, zMm: 18.6, sizeMm: 0.88 }] : []),
          { text: isPi5 ? 'PCIe' : 'DISPLAY', xMm: -34.0, zMm: 2.5, sizeMm: 1.1, rotDeg: -90 },
          { text: isPi5 ? 'CAM/DISP 0·1' : 'CAMERA', xMm: isPi5 ? 19.5 : 6.2, zMm: isPi5 ? -4.2 : 0.8, sizeMm: 1.0 },
          { text: isPi5 ? 'RP1' : 'VL805', xMm: isPi5 ? 16.0 : 21.0, zMm: isPi5 ? 6.2 : -11.5, sizeMm: 1.05 },
          { text: 'PWR / ACT', xMm: -35.5, zMm: 19.8, sizeMm: 0.9 },
        ],
      });
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm);
      addDualRowHeader40(-10, -24.5);

      // Broadcom Heat-Spreader SoC + LPDDR4X RAM + Wi-Fi RF Shield
      registerSubpart(
        isPi5 ? 'bcm2712_soc' : 'bcm2711_soc',
        buildIcPackage({
          w: 15.6,
          h: 2.2,
          d: 15.6,
          label: isPi5 ? 'BCM2712' : 'BCM2711',
          subLabel: isPi5 ? 'QUAD A76' : 'QUAD A72',
          metallicTop: true,
        }),
        -8,
        -1.5,
        3.2,
      );
      registerSubpart(
        isPi5 ? 'lpddr4x_ram' : 'lpddr4_ram',
        buildIcPackage({
          w: 11.4,
          h: 1.35,
          d: 9.2,
          label: isPi5 ? 'LPDDR4X' : 'LPDDR4',
          subLabel: '8GB RAM',
        }),
        8.6,
        -1.5,
        2.4,
      );
      registerSubpart(
        'wifi_rf_shield',
        buildRfShield(11.6, 2.0, 12.6, 'Wi-Fi 5', 'BLE 5.0'),
        -31.2,
        -10.8,
        3.0,
      );

      // PMIC Power Management IC + 2 Shielded Power Inductors
      registerSubpart(
        isPi5 ? 'pmic_da9091' : 'pmic_mxl7704',
        buildIcPackage({ w: 6.2, h: 1.1, d: 6.2, label: isPi5 ? 'DA9091' : 'MxL7704', subLabel: 'PMIC' }),
        -22.5,
        12.5,
        2.0,
      );
      registerSubpart('inductor_1', buildInductor(4.0, 2.1, '2R2'), -29.8, 12.2, 2.8);
      registerSubpart('inductor_2', buildInductor(4.0, 2.1, '1R0'), -16.5, 13.8, 2.8);

      // Right-edge stacked I/O (Ethernet + Dual USB 3.0 Blue + Dual USB 2.0)
      const ethZ = isPi5 ? 16.5 : -16.5;
      const usb3Z = 0;
      const usb2Z = isPi5 ? -16.5 : 16.5;
      registerSubpart('rj45_eth', buildRj45Port(), 33.8, ethZ, 14.2);
      registerSubpart('usb3_dual', buildStackedUsbA(true), 35.6, usb3Z, 15.8);
      registerSubpart('usb2_dual', buildStackedUsbA(false), 35.6, usb2Z, 15.8);

      // Front-edge hollow USB-C + Dual Micro-HDMI
      registerSubpart('usbc_pwr', buildUsbC(), -31.5, 24.8, 4.0);
      registerSubpart('hdmi_0', buildMiniOrMicroHdmi(6.8, 3.0, 7.4), -16.5, 24.8, 3.8);
      registerSubpart('hdmi_1', buildMiniOrMicroHdmi(6.8, 3.0, 7.4), -3.5, 24.8, 3.8);

      if (isPi5) {
        registerSubpart(
          'rp1_southbridge',
          buildIcPackage({ w: 10.6, h: 1.35, d: 10.6, label: 'RP1', subLabel: 'I/O CTRL' }),
          15.5,
          12.5,
          2.4,
        );
        registerSubpart('pcie_ffc', buildFfcConnector(4.2, 4.4, 17.5, true), -39.4, 2.5, 5.2);
        registerSubpart('csi_0', buildFfcConnector(3.1, 5.2, 14.5, false), 16.8, -13.5, 5.8);
        registerSubpart('csi_1', buildFfcConnector(3.1, 5.2, 14.5, false), 21.6, -13.5, 5.8);
        registerSubpart('pwr_btn', buildTactileBtn(matWhitePlastic, 0.88), -40.0, 14.8, 2.8, Math.PI / 2);
        // RTC Battery, 4-Pin PWM Fan & 3-Pin UART Debug JST-SH headers
        const rtcHdr = new THREE.Group();
        rtcHdr.add(makeBox(4.8, 3.6, 3.4, matWhitePlastic, 0, 0, 0, disposables));
        rtcHdr.add(makeBox(3.4, 1.8, 1.8, matHole, 0, 1.9, 0, disposables));
        registerSubpart('rtc_bat_hdr', rtcHdr, -23.5, 19.6, 4.2);
        const fanHdr = new THREE.Group();
        fanHdr.add(makeBox(6.8, 3.8, 3.6, matWhitePlastic, 0, 0, 0, disposables));
        fanHdr.add(makeBox(5.2, 2.0, 1.6, matHole, 0, 1.9, 0, disposables));
        registerSubpart('fan_hdr', fanHdr, 26.2, -23.5, 4.4);
        const uartDbg = new THREE.Group();
        uartDbg.add(makeBox(4.4, 3.2, 3.2, matWhitePlastic, 0, 0, 0, disposables));
        uartDbg.add(makeBox(3.1, 1.8, 1.4, matHole, 0, 1.5, 0.3, disposables));
        for (const ux of [-1.0, 0, 1.0]) {
          uartDbg.add(makeBox(0.35, 1.4, 0.35, matGold, ux, 1.3, 0.3, disposables));
        }
        registerSubpart('uart_dbg', uartDbg, -10.0, 22.8, 4.0);
      } else {
        registerSubpart(
          'vl805_usb',
          buildIcPackage({ w: 8.6, h: 1.2, d: 8.6, label: 'VL805', subLabel: 'USB 3.0' }),
          20.5,
          -12.0,
          2.2,
        );
        registerSubpart('audio_jack', buildAudioJack(), 11.2, 22.0, 6.4);
        registerSubpart('csi_port', buildFfcConnector(3.0, 5.4, 21.5, false), 5.5, 12.8, 6.0);
        registerSubpart('dsi_port', buildFfcConnector(3.0, 5.4, 21.5, false), -39.0, 0.5, 6.0);
        const poe = new THREE.Group();
        poe.add(makeBox(5.2, 2.5, 5.2, matBlackPlastic, 0, 0, 0, disposables));
        const poePinGeo = makePointedPinGeo(5.4, 0.64);
        for (const sx of [-1.27, 1.27]) {
          for (const sz of [-1.27, 1.27]) {
            const p = new THREE.Mesh(poePinGeo, matGold);
            p.position.set(sx, 2.5, sz);
            p.castShadow = true;
            poe.add(p);
          }
        }
        registerSubpart('poe_hdr', poe, 20.5, -24.5, 8.6);
      }

      // Status LEDs + SMD Caps & Resistors
      registerSubpart('led_pwr', buildSmd0603('led', matLedRed), -39.5, 20.8, 1.8, 0, [2.0, 0.9, 1.1]);
      registerSubpart('led_act', buildSmd0603('led', matLedGreen), -39.5, 18.6, 1.8, 0, [2.0, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -21.5, z: 5.5, rotY: Math.PI / 2 },
        { key: 'smd_cap_2', kind: 'cap', x: 2.5, z: -13.5 },
        { key: 'smd_res_1', kind: 'res', x: -24.8, z: -14.5 },
        { key: 'smd_res_2', kind: 'res', x: 1.5, z: 12.8, rotY: Math.PI / 2 },
      ]);

      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 3. RASPBERRY PI ZERO 2 W
    // -----------------------------------------------------------------------
    case 'rpi_zero2w': {
      addDetailedBoardPcb({
        w: 65,
        l: 30,
        radius: 2.8,
        baseColor: '#1d7d41',
        traceLight: 'rgba(134, 239, 172, 0.28)',
        traceDark: 'rgba(8, 45, 22, 0.46)',
        edgeColor: '#12542b',
        titleText: 'Raspberry Pi Zero 2 W',
        subText: 'RP3A0-AU · 40-Pin · Wi-Fi',
        titlePos: [-12, 8.5],
        viaCount: 42,
        traceCount: 38,
        headerPadRows: [{ x0: -24.13, z0: -11.5, count: 20, pitch: 2.54, along: 'x', dualOffset: 1.27 }],
        pin1Pads: [{ xMm: -24.13, zMm: -10.23, sizeMm: 1.85 }],
        shadowFootprints: [
          { xMm: 0, zMm: -11.5, wMm: 50.8, dMm: 5.1, hMm: 2.5, silkOutline: true },
          { xMm: -2.5, zMm: 0.5, wMm: 11.4, dMm: 11.4, hMm: 1.5, silkOutline: true },
          { xMm: 12.2, zMm: -0.5, wMm: 9.2, dMm: 8.6, hMm: 1.8, silkOutline: true },
          { xMm: -24.6, zMm: 1.2, wMm: 14.0, dMm: 12.5, hMm: 1.9 },
        ],
        silkLabels: [
          { text: 'MICRO SD', xMm: -24.5, zMm: -5.5, sizeMm: 0.95 },
          { text: 'HDMI', xMm: -15.5, zMm: 6.5, sizeMm: 0.95 },
          { text: 'USB', xMm: 6.0, zMm: 7.2, sizeMm: 0.95 },
          { text: 'PWR IN', xMm: 18.0, zMm: 7.2, sizeMm: 0.95 },
          { text: 'ACT', xMm: 24.5, zMm: 7.5, sizeMm: 0.9 },
        ],
      });
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm);
      addDualRowHeader40(0, -11.5);

      registerSubpart(
        'rp3a0_sip',
        buildIcPackage({ w: 11.4, h: 1.5, d: 11.4, label: 'RP3A0', subLabel: 'QUAD 1GHz' }),
        -2.5,
        0.5,
        2.5,
      );
      registerSubpart('wifi_rf_shield', buildRfShield(9.2, 1.8, 8.6, 'Wi-Fi', 'BT 4.2'), 12.2, -0.5, 2.6);

      // Detailed MicroSD slot with card lip
      const sdGroup = new THREE.Group();
      sdGroup.add(makeBox(14.0, 1.9, 12.5, matSilver, 0, 0, 0, disposables));
      sdGroup.add(makeBox(2.2, 0.9, 10.6, matBlackPlastic, -6.8, 0.5, 0, disposables));
      registerSubpart('microsd_slot', sdGroup, -24.6, 1.2, 2.8);

      registerSubpart('mini_hdmi', buildMiniOrMicroHdmi(11.2, 3.2, 7.2), -15.5, 11.8, 4.0);
      registerSubpart('usb_data', buildMicroUsb(), 6.0, 12.4, 3.5);
      registerSubpart('usb_pwr', buildMicroUsb(), 18.0, 12.4, 3.5);
      registerSubpart('csi_port', buildFfcConnector(4.4, 2.6, 16.5, true), 30.0, 1.5, 3.4);
      registerSubpart('pmic_reg', buildIcPackage({ w: 3.8, h: 0.9, d: 3.8, label: 'PMIC' }), 22.8, 4.2, 1.8);
      registerSubpart('inductor_1', buildInductor(3.0, 1.6, '2R2'), 23.2, -2.5, 2.4);
      registerSubpart('led_act', buildSmd0603('led', matLedGreen), 24.5, 10.4, 1.8, 0, [2.0, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -12.0, z: -2.0 },
        { key: 'smd_cap_2', kind: 'cap', x: 5.5, z: 3.2, rotY: Math.PI / 2 },
        { key: 'smd_res_1', kind: 'res', x: 18.2, z: 4.5 },
        { key: 'smd_res_2', kind: 'res', x: -10.5, z: 4.2, rotY: Math.PI / 2 },
      ]);

      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 4. RASPBERRY PI PICO W (RP2040)
    // -----------------------------------------------------------------------
    case 'rpi_pico_w': {
      const picoLeftLabels = ['GP0', 'GP1', 'GND', 'GP2', 'GP3', 'GP4', 'GP5', 'GND', 'GP6', 'GP7', 'GP8', 'GP9', 'GND', 'GP10', 'GP11', 'GP12', 'GP13', 'GND', 'GP14', 'GP15'];
      const picoRightLabels = ['VBUS', 'VSYS', 'GND', '3V3E', '3V3', 'VREF', 'GP28', 'AGND', 'GP27', 'GP26', 'RUN', 'GP22', 'GND', 'GP21', 'GP20', 'GP19', 'GP18', 'GND', 'GP17', 'GP16'];
      const silkLabels: SilkLabelSpec[] = [
        { text: 'BOOTSEL', xMm: -2.5, zMm: -10.2, sizeMm: 0.9 },
        { text: 'LED', xMm: 4.0, zMm: -14.2, sizeMm: 0.85 },
        { text: 'SWD', xMm: 0, zMm: 5.6, sizeMm: 0.85 },
      ];
      picoLeftLabels.forEach((t, i) => silkLabels.push({ text: t, xMm: -6.8, zMm: -24.13 + i * 2.54, sizeMm: 0.82, align: 'left' }));
      picoRightLabels.forEach((t, i) => silkLabels.push({ text: t, xMm: 6.8, zMm: -24.13 + i * 2.54, sizeMm: 0.82, align: 'right' }));

      const castellatedPads: SilkPadSpec[] = [];
      for (let i = 0; i < 20; i++) {
        const pz = -24.13 + i * 2.54;
        castellatedPads.push({ xMm: -10.15, zMm: pz, wMm: 0.8, dMm: 1.35 });
        castellatedPads.push({ xMm: 10.15, zMm: pz, wMm: 0.8, dMm: 1.35 });
      }

      addDetailedBoardPcb({
        w: 21,
        l: 51,
        radius: 1.2,
        baseColor: '#1a7d3e',
        traceLight: 'rgba(134, 239, 172, 0.28)',
        traceDark: 'rgba(8, 45, 22, 0.45)',
        edgeColor: '#115229',
        titleText: 'Pico W',
        subText: 'RP2040',
        titlePos: [-4.5, 1.8],
        viaCount: 38,
        traceCount: 32,
        headerPadRows: [
          { x0: -8.89, z0: -24.13, count: 20, pitch: 2.54, along: 'z' },
          { x0: 8.89, z0: -24.13, count: 20, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -8.89, zMm: -24.13, sizeMm: 1.85 }],
        goldPads: castellatedPads,
        shadowFootprints: [
          { xMm: -8.89, zMm: 0, wMm: 2.5, dMm: 50.8, hMm: 2.4 },
          { xMm: 8.89, zMm: 0, wMm: 2.5, dMm: 50.8, hMm: 2.4 },
          { xMm: 0, zMm: -2.5, wMm: 7.0, dMm: 7.0, hMm: 1.0, silkOutline: true },
          { xMm: 0, zMm: 12.0, wMm: 9.8, dMm: 10.6, hMm: 1.9, silkOutline: true },
          { xMm: -3.2, zMm: -7.8, wMm: 4.0, dMm: 3.4, hMm: 0.9, silkOutline: true },
        ],
        customDraw: (ctx, tx, ty, pxPerMm) => {
          // RF antenna keep-out zone hatching at tail
          ctx.strokeStyle = 'rgba(255,255,255,0.28)';
          ctx.lineWidth = Math.max(1, 0.1 * pxPerMm);
          ctx.strokeRect(tx(-4.8), ty(18.5), 9.6 * pxPerMm, 6.2 * pxPerMm);
        },
        silkLabels,
      });
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm);
      addSingleRowMalePins(20, -8.89, -24.13, 2.54, 'z');
      addSingleRowMalePins(20, 8.89, -24.13, 2.54, 'z');

      registerSubpart('micro_usb', buildMicroUsb(), 0, -23.6, 3.4, Math.PI);
      registerSubpart('btn_bootsel', buildTactileBtn(matWhitePlastic, 0.92), -2.4, -13.6, 2.4);
      registerSubpart('rp2040_mcu', buildIcPackage({ w: 7.0, h: 0.95, d: 7.0, label: 'RP2040', subLabel: 'M0+' }), 0, -2.5, 2.0);
      registerSubpart('flash_qspi', buildIcPackage({ w: 4.0, h: 0.85, d: 3.4, label: 'W25Q16' }), -3.2, -7.8, 1.8);
      registerSubpart('rt6150_buck', buildIcPackage({ w: 3.4, h: 0.9, d: 3.4, label: 'RT6150' }), 3.2, -19.2, 1.8);
      registerSubpart('inductor_1', buildInductor(2.6, 1.35, '3R3'), -3.6, -19.2, 2.2);
      registerSubpart('xtal_12mhz', buildSmdCrystal(3.2, 0.85, 2.5), 3.4, -8.2, 1.8);
      registerSubpart('cyw43439_wifi', buildRfShield(9.8, 1.9, 10.6, 'CYW43', 'Wi-Fi'), 0, 12.0, 2.8);
      registerSubpart('swd_pico', buildPinHeader2x3(false, 3), 0, 3.8, 7.6);

      // Abracon triangular copper PCB antenna at tail
      const antGroup = new THREE.Group();
      const triShape = new THREE.Shape();
      triShape.moveTo(0, -2.8);
      triShape.lineTo(4.6, 2.6);
      triShape.lineTo(-4.6, 2.6);
      triShape.closePath();
      const triGeo = new THREE.ExtrudeGeometry(triShape, { depth: 0.25, bevelEnabled: false });
      triGeo.rotateX(-Math.PI / 2);
      const triMesh = new THREE.Mesh(triGeo, matGold);
      antGroup.add(triMesh);
      disposables.push(triGeo);
      registerSubpart('pcb_antenna', antGroup, 0, 21.8, 1.8, 0, [9.2, 0.8, 5.6]);

      registerSubpart('led_wl', buildSmd0603('led', matLedGreen), 4.0, -16.2, 1.8, 0, [1.9, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -4.8, z: 2.5 },
        { key: 'smd_cap_2', kind: 'cap', x: 4.8, z: 2.5 },
        { key: 'smd_res_1', kind: 'res', x: 3.8, z: -12.5, rotY: Math.PI / 2 },
        { key: 'smd_res_2', kind: 'res', x: -3.8, z: -16.6 },
      ]);

      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 5. ARDUINO UNO R3 (ATmega328P)
    // -----------------------------------------------------------------------
    case 'arduino_uno': {
      const unoTop10 = ['SCL', 'SDA', 'AREF', 'GND', '13', '12', '~11', '~10', '~9', '8'];
      const unoTop8 = ['7', '~6', '~5', '4', '~3', '2', 'TX1', 'RX0'];
      const unoBot8 = ['NC', 'IOREF', 'RST', '3V3', '5V', 'GND', 'GND', 'VIN'];
      const unoBot6 = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
      const silkLabels: SilkLabelSpec[] = [
        { text: 'DIGITAL (PWM~)', xMm: 9.5, zMm: -17.2, sizeMm: 1.05 },
        { text: 'POWER', xMm: -1.8, zMm: 17.2, sizeMm: 1.05 },
        { text: 'ANALOG IN', xMm: 21.0, zMm: 17.2, sizeMm: 1.05 },
        { text: 'ICSP', xMm: 26.2, zMm: 1.0, sizeMm: 0.95, rotDeg: -90 },
        { text: 'ICSP1', xMm: -18.5, zMm: -14.8, sizeMm: 0.8 },
        { text: 'ON', xMm: 18.0, zMm: -12.5, sizeMm: 0.9 },
        { text: 'L', xMm: -10.0, zMm: -16.0, sizeMm: 0.9 },
        { text: 'TX', xMm: -10.0, zMm: -10.0, sizeMm: 0.85 },
        { text: 'RX', xMm: -10.0, zMm: -6.8, sizeMm: 0.85 },
        { text: 'RESET', xMm: -27.2, zMm: -18.0, sizeMm: 0.95 },
      ];
      unoTop10.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: -13.93 + i * 2.54, zMm: -20.5, sizeMm: 0.82, rotDeg: -90 }));
      unoTop8.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: 13.91 + i * 2.54, zMm: -20.5, sizeMm: 0.82, rotDeg: -90 }));
      unoBot8.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: -10.39 + i * 2.54, zMm: 20.5, sizeMm: 0.82, rotDeg: -90 }));
      unoBot6.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: 14.65 + i * 2.54, zMm: 20.5, sizeMm: 0.82, rotDeg: -90 }));

      addDetailedBoardPcb({
        w: 68.6,
        l: 53.4,
        radius: 1.6,
        baseColor: '#007a7e',
        traceLight: 'rgba(103, 232, 249, 0.26)',
        traceDark: 'rgba(0, 48, 52, 0.5)',
        edgeColor: '#005053',
        titleText: 'ARDUINO UNO R3',
        subText: 'ATmega328P · 5V · 16MHz',
        titlePos: [-12, -11.8],
        viaCount: 64,
        traceCount: 54,
        headerPadRows: [
          { x0: -13.93, z0: -24.1, count: 10, pitch: 2.54, along: 'x' },
          { x0: 13.91, z0: -24.1, count: 8, pitch: 2.54, along: 'x' },
          { x0: -10.39, z0: 24.1, count: 8, pitch: 2.54, along: 'x' },
          { x0: 14.65, z0: 24.1, count: 6, pitch: 2.54, along: 'x' },
        ],
        pin1Pads: [
          { xMm: -13.93, zMm: -24.1, sizeMm: 1.85 },
          { xMm: -10.39, zMm: 24.1, sizeMm: 1.85 },
          { xMm: 29.53, zMm: -2.04, sizeMm: 1.85 },
        ],
        shadowFootprints: [
          { xMm: -29.2, zMm: -11.5, wMm: 16.0, dMm: 12.0, hMm: 10.8 },
          { xMm: -28.0, zMm: 16.5, wMm: 14.2, dMm: 9.0, hMm: 10.8 },
          { xMm: 11.5, zMm: 9.8, wMm: 35.6, dMm: 9.2, hMm: 5.8, silkOutline: true },
          { xMm: -16.2, zMm: -11.5, wMm: 6.4, dMm: 6.4, hMm: 1.0, rotDeg: 45, silkOutline: true },
          { xMm: -5.5, zMm: -2.5, wMm: 10.0, dMm: 4.0, hMm: 3.2, silkOutline: true },
        ],
        customDraw: (ctx, tx, ty, pxPerMm) => {
          // Iconic white Arduino infinity symbol badge
          ctx.strokeStyle = 'rgba(255,255,255,0.85)';
          ctx.lineWidth = Math.max(2, 0.36 * pxPerMm);
          ctx.beginPath();
          ctx.arc(tx(5.2), ty(-6.2), 2.1 * pxPerMm, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(tx(10.0), ty(-6.2), 2.1 * pxPerMm, 0, Math.PI * 2);
          ctx.stroke();
        },
        silkLabels,
      });
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm);

      // Female header banks (10 + 8 + 8 + 6 = 32 sockets)
      addFemaleHeader(10, 1, -2.5, -24.1);
      addFemaleHeader(8, 1, 22.8, -24.1);
      addFemaleHeader(8, 1, -1.5, 24.1);
      addFemaleHeader(6, 1, 21.0, 24.1);

      // Major Connectors & Socketed ATmega328P DIP-28
      registerSubpart('usb_b', buildUsbB(), -29.2, -11.5, 11.4);
      registerSubpart('dc_barrel', buildDcBarrelJack(), -28.0, 16.5, 11.4);
      registerSubpart('atmega328p_dip', buildDip28('ATMEGA328P-PU'), 11.5, 9.8, 6.2);
      registerSubpart('atmega16u2', buildIcPackage({ w: 6.4, h: 1.0, d: 6.4, label: '16U2', gullWingPinsPerSide: 8 }), -16.2, -11.5, 2.0, Math.PI / 4);
      registerSubpart('ncp1117_reg', buildSot223(), -17.5, 16.5, 2.6, Math.PI / 2);
      registerSubpart('xtal_16mhz', buildCrystalCan(10.0, 3.2, 4.0, '16.000'), -5.5, -2.5, 4.2);
      registerSubpart('btn_reset', buildTactileBtn(matRedCeramic, 1.12), -27.2, -21.8, 3.2);
      registerSubpart('icsp_hdr', buildPinHeader2x3(true), 30.8, 0.5, 8.6);
      registerSubpart('icsp_16u2', buildPinHeader2x3(true), -18.5, -18.5, 8.4, Math.PI / 2);
      registerSubpart('cap_elec_1', buildElectrolyticCap(3.0, 5.4), -13.5, 11.5, 6.4);
      registerSubpart('cap_elec_2', buildElectrolyticCap(3.0, 5.4), -6.2, 11.5, 6.4);

      // Iconic Gold/Green 500mA Polyfuse + LMV358 Comparator Op-Amp
      const fuseG = new THREE.Group();
      fuseG.add(makeBox(4.8, 1.1, 3.2, matPolyfuse, 0, 0, 0, disposables));
      fuseG.add(makeBox(3.2, 1.14, 2.4, matLedGreen, 0, 0, 0, disposables));
      registerSubpart('polyfuse', fuseG, -22.5, -2.2, 2.0);
      registerSubpart('opamp_lm358', buildIcPackage({ w: 4.8, h: 1.1, d: 3.8, label: 'LM358', gullWingPinsPerSide: 4 }), -15.2, 2.5, 2.0);

      // 4 Status LEDs (ON, L13, TX, RX) + SMD Caps & Resistors
      registerSubpart('led_on', buildSmd0603('led', matLedGreen), 18.0, -10.5, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_l13', buildSmd0603('led', matLedAmber), -10.0, -14.2, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_tx', buildSmd0603('led', matLedAmber), -10.0, -8.5, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_rx', buildSmd0603('led', matLedAmber), -10.0, -5.5, 1.8, 0, [1.9, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: 5.2, z: -4.2 },
        { key: 'smd_cap_2', kind: 'cap', x: 14.5, z: -2.0, rotY: Math.PI / 2 },
        { key: 'smd_res_1', kind: 'res', x: 14.8, z: -10.5 },
        { key: 'smd_res_2', kind: 'res', x: -6.5, z: -14.2 },
      ]);

      registerAllBoardPins('female');
      break;
    }

    // -----------------------------------------------------------------------
    // 6. ARDUINO MEGA 2560
    // -----------------------------------------------------------------------
    case 'arduino_mega': {
      const megaTop10 = ['SCL', 'SDA', 'AREF', 'GND', '13', '12', '11', '10', '9', '8'];
      const megaTopMid8 = ['7', '6', '5', '4', '3', '2', 'TX0', 'RX0'];
      const megaTopR8 = ['TX3', 'RX3', 'TX2', 'RX2', 'TX1', 'RX1', 'SDA', 'SCL'];
      const megaBotL8 = ['NC', 'IOREF', 'RST', '3V3', '5V', 'GND', 'GND', 'VIN'];
      const megaBotMid8 = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'];
      const megaBotR8 = ['A8', 'A9', 'A10', 'A11', 'A12', 'A13', 'A14', 'A15'];
      const silkLabels: SilkLabelSpec[] = [
        { text: 'PWM (2–13)', xMm: -8.0, zMm: -17.2, sizeMm: 1.0 },
        { text: 'COMMUNICATION', xMm: 30.5, zMm: -17.2, sizeMm: 1.0 },
        { text: 'POWER', xMm: -18.0, zMm: 17.2, sizeMm: 1.0 },
        { text: 'ANALOG IN (A0–A15)', xMm: 17.0, zMm: 17.2, sizeMm: 1.0 },
        { text: 'DIGITAL 22–53', xMm: 39.0, zMm: 0, sizeMm: 1.0, rotDeg: -90 },
        { text: 'ICSP', xMm: 25.0, zMm: 5.5, sizeMm: 0.9 },
        { text: 'ICSP1', xMm: -34.5, zMm: -14.8, sizeMm: 0.8 },
      ];
      megaTop10.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: -29.93 + i * 2.54, zMm: -20.5, sizeMm: 0.8, rotDeg: -90 }));
      megaTopMid8.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: -1.39 + i * 2.54, zMm: -20.5, sizeMm: 0.8, rotDeg: -90 }));
      megaTopR8.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: 21.61 + i * 2.54, zMm: -20.5, sizeMm: 0.8, rotDeg: -90 }));
      megaBotL8.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: -26.89 + i * 2.54, zMm: 20.5, sizeMm: 0.8, rotDeg: -90 }));
      megaBotMid8.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: -3.39 + i * 2.54, zMm: 20.5, sizeMm: 0.8, rotDeg: -90 }));
      megaBotR8.forEach((lbl, i) => silkLabels.push({ text: lbl, xMm: 19.61 + i * 2.54, zMm: 20.5, sizeMm: 0.8, rotDeg: -90 }));
      for (let r = 0; r < 18; r += 2) {
        const z = -((18 - 1) * 2.54) / 2 + r * 2.54;
        const lbl = r === 0 ? '5V' : r === 17 ? 'GND' : `${20 + r}`;
        silkLabels.push({ text: lbl, xMm: 42.4, zMm: z, sizeMm: 0.78 });
      }

      addDetailedBoardPcb({
        w: 101.5,
        l: 53.3,
        radius: 1.6,
        baseColor: '#007074',
        traceLight: 'rgba(103, 232, 249, 0.25)',
        traceDark: 'rgba(0, 44, 48, 0.5)',
        edgeColor: '#004b4e',
        titleText: 'ARDUINO MEGA 2560',
        subText: 'ATmega2560 · 54 Digital · 16 Analog',
        titlePos: [-22, -11.5],
        viaCount: 80,
        traceCount: 68,
        headerPadRows: [
          { x0: -29.93, z0: -24.1, count: 10, pitch: 2.54, along: 'x' },
          { x0: -1.39, z0: -24.1, count: 8, pitch: 2.54, along: 'x' },
          { x0: 21.61, z0: -24.1, count: 8, pitch: 2.54, along: 'x' },
          { x0: -26.89, z0: 24.1, count: 8, pitch: 2.54, along: 'x' },
          { x0: -3.39, z0: 24.1, count: 8, pitch: 2.54, along: 'x' },
          { x0: 19.61, z0: 24.1, count: 8, pitch: 2.54, along: 'x' },
          { x0: 46.8, z0: -21.59, count: 18, pitch: 2.54, along: 'z', dualOffset: 1.27 },
        ],
        pin1Pads: [
          { xMm: -29.93, zMm: -24.1, sizeMm: 1.85 },
          { xMm: 45.53, zMm: -21.59, sizeMm: 1.85 },
        ],
        shadowFootprints: [
          { xMm: -45.5, zMm: -11.5, wMm: 16.0, dMm: 12.0, hMm: 10.8 },
          { xMm: -44.2, zMm: 16.5, wMm: 14.2, dMm: 9.0, hMm: 10.8 },
          { xMm: 10.5, zMm: 2.0, wMm: 14.2, dMm: 14.2, hMm: 1.5, silkOutline: true },
          { xMm: 46.8, zMm: 0, wMm: 5.5, dMm: 46.0, hMm: 8.2, silkOutline: true },
          { xMm: -32.2, zMm: -11.5, wMm: 6.4, dMm: 6.4, hMm: 1.0, rotDeg: 45, silkOutline: true },
        ],
        silkLabels,
      });
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm);

      // Extended Female Headers + Iconic 36-Pin (2x18) Rear Double-Row Header = 86 sockets
      addFemaleHeader(10, 1, -18.5, -24.1);
      addFemaleHeader(8, 1, 7.5, -24.1);
      addFemaleHeader(8, 1, 30.5, -24.1);
      addFemaleHeader(8, 1, -18.0, 24.1);
      addFemaleHeader(8, 1, 5.5, 24.1);
      addFemaleHeader(8, 1, 28.5, 24.1);
      addFemaleHeader(2, 18, 46.8, 0);

      registerSubpart('usb_b', buildUsbB(), -45.5, -11.5, 11.4);
      registerSubpart('dc_barrel', buildDcBarrelJack(), -44.2, 16.5, 11.4);
      registerSubpart(
        'atmega2560_mcu',
        buildIcPackage({ w: 14.2, h: 1.45, d: 14.2, label: 'ATmega2560', subLabel: '16AU · 256K', gullWingPinsPerSide: 14 }),
        10.5,
        2.0,
        2.6,
      );
      registerSubpart('atmega16u2', buildIcPackage({ w: 6.4, h: 1.0, d: 6.4, label: '16U2', gullWingPinsPerSide: 8 }), -32.2, -11.5, 2.0, Math.PI / 4);
      registerSubpart('ncp1117_reg', buildSot223(), -34.0, 16.5, 2.6, Math.PI / 2);
      registerSubpart('xtal_16mhz', buildCrystalCan(9.6, 3.0, 3.8, '16.000'), -5.5, -3.5, 4.0);
      registerSubpart('btn_reset', buildTactileBtn(matRedCeramic, 1.12), -43.0, -21.8, 3.2);
      registerSubpart('icsp_hdr', buildPinHeader2x3(true), 25.0, 0.5, 8.6);
      registerSubpart('icsp_16u2', buildPinHeader2x3(true), -34.5, -18.5, 8.4, Math.PI / 2);
      registerSubpart('cap_elec_1', buildElectrolyticCap(3.0, 5.4), -29.5, 12.0, 6.4);
      registerSubpart('cap_elec_2', buildElectrolyticCap(3.0, 5.4), -22.2, 12.0, 6.4);

      const fuseG = new THREE.Group();
      fuseG.add(makeBox(4.8, 1.1, 3.2, matPolyfuse, 0, 0, 0, disposables));
      fuseG.add(makeBox(3.2, 1.14, 2.4, matLedGreen, 0, 0, 0, disposables));
      registerSubpart('polyfuse', fuseG, -38.5, -2.2, 2.0);
      registerSubpart('opamp_lm358', buildIcPackage({ w: 4.8, h: 1.1, d: 3.8, label: 'LM358', gullWingPinsPerSide: 4 }), -30.5, 2.5, 2.0);

      registerSubpart('led_on', buildSmd0603('led', matLedGreen), 28.0, -10.5, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_l13', buildSmd0603('led', matLedAmber), -24.5, -14.2, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_tx', buildSmd0603('led', matLedAmber), -24.5, -8.8, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_rx', buildSmd0603('led', matLedAmber), -24.5, -5.8, 1.8, 0, [1.9, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -1.5, z: 10.5 },
        { key: 'smd_cap_2', kind: 'cap', x: 24.0, z: 11.2, rotY: Math.PI / 2 },
        { key: 'smd_res_1', kind: 'res', x: 25.0, z: -10.5 },
        { key: 'smd_res_2', kind: 'res', x: -20.5, z: -14.2 },
      ]);

      registerAllBoardPins('female');
      break;
    }

    // -----------------------------------------------------------------------
    // 7. ARDUINO NANO V3
    // -----------------------------------------------------------------------
    case 'arduino_nano': {
      const leftNano = ['D13', '3V3', 'REF', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', '5V', 'RST', 'GND', 'VIN'];
      const rightNano = ['D12', 'D11', 'D10', 'D9', 'D8', 'D7', 'D6', 'D5', 'D4', 'D3', 'D2', 'GND', 'RST', 'RX0', 'TX1'];
      const silkLabels: SilkLabelSpec[] = [
        { text: 'RST', xMm: 0, zMm: -6.4, sizeMm: 0.85 },
        { text: 'ICSP', xMm: 0, zMm: 14.5, sizeMm: 0.85 },
      ];
      leftNano.forEach((t, i) => silkLabels.push({ text: t, xMm: -5.6, zMm: -17.78 + i * 2.54, sizeMm: 0.78, align: 'left' }));
      rightNano.forEach((t, i) => silkLabels.push({ text: t, xMm: 5.6, zMm: -17.78 + i * 2.54, sizeMm: 0.78, align: 'right' }));

      addDetailedBoardPcb({
        w: 18,
        l: 45,
        radius: 1.0,
        baseColor: '#007b80',
        traceLight: 'rgba(103, 232, 249, 0.28)',
        traceDark: 'rgba(0, 44, 48, 0.48)',
        edgeColor: '#005054',
        titleText: 'NANO V3',
        subText: 'ATmega328P',
        titlePos: [-4.2, 10.6],
        viaCount: 34,
        traceCount: 30,
        headerPadRows: [
          { x0: -7.62, z0: -17.78, count: 15, pitch: 2.54, along: 'z' },
          { x0: 7.62, z0: -17.78, count: 15, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -7.62, zMm: -17.78, sizeMm: 1.85 }],
        shadowFootprints: [
          { xMm: -7.62, zMm: 0, wMm: 2.5, dMm: 38.1, hMm: 2.4 },
          { xMm: 7.62, zMm: 0, wMm: 2.5, dMm: 38.1, hMm: 2.4 },
          { xMm: 0, zMm: 1.5, wMm: 6.8, dMm: 6.8, hMm: 1.0, rotDeg: 45, silkOutline: true },
          { xMm: 0, zMm: -14.2, wMm: 4.8, dMm: 3.6, hMm: 1.0, silkOutline: true },
          { xMm: 0, zMm: 19.2, wMm: 7.62, dMm: 5.1, hMm: 2.4, silkOutline: true },
        ],
        silkLabels,
      });
      addSingleRowMalePins(15, -7.62, -17.78, 2.54, 'z');
      addSingleRowMalePins(15, 7.62, -17.78, 2.54, 'z');

      registerSubpart('usbc_port', buildUsbC(), 0, -19.8, 3.8, Math.PI);
      registerSubpart(
        'atmega328p_tqfp',
        buildIcPackage({ w: 6.8, h: 1.0, d: 6.8, label: '328P', subLabel: 'AVR', gullWingPinsPerSide: 8 }),
        0,
        1.5,
        2.0,
        Math.PI / 4,
      );
      registerSubpart('ch340_usb', buildIcPackage({ w: 4.8, h: 0.95, d: 3.6, label: 'CH340', gullWingPinsPerSide: 6 }), 0, -14.2, 1.8);
      registerSubpart('ams1117_reg', buildSot223(), 0, 11.2, 2.2, 0);
      registerSubpart('xtal_16mhz', buildSmdCrystal(3.2, 0.8, 2.4), -3.2, -5.2, 1.8);
      registerSubpart('btn_reset', buildTactileBtn(matWhitePlastic, 0.82), 0, -9.2, 2.2);
      registerSubpart('icsp_hdr', buildPinHeader2x3(true), 0, 19.2, 8.2, Math.PI / 2);
      registerSubpart('diode_mbr', buildSmd0603('diode'), 3.2, -14.5, 1.8, Math.PI / 2, [2.7, 1.1, 1.6]);

      registerSubpart('led_pwr', buildSmd0603('led', matLedGreen), -3.6, -12.6, 1.6, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_l13', buildSmd0603('led', matLedAmber), 3.6, -12.6, 1.6, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_tx', buildSmd0603('led', matLedAmber), -3.6, -10.4, 1.6, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_rx', buildSmd0603('led', matLedAmber), 3.6, -10.4, 1.6, 0, [1.9, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -3.6, z: 7.5 },
        { key: 'smd_cap_2', kind: 'cap', x: 3.6, z: 7.5 },
        { key: 'smd_res_1', kind: 'res', x: -3.5, z: -15.5, rotY: Math.PI / 2 },
        { key: 'smd_res_2', kind: 'res', x: 3.5, z: -5.2, rotY: Math.PI / 2 },
      ]);

      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 8. ESP32-S3-DevKitC-1 (Dual USB-C + WROOM-1 + RGB WS2812)
    // -----------------------------------------------------------------------
    case 'esp32_s3': {
      const s3Left = ['3V3', '3V3', 'RST', 'IO4', 'IO5', 'IO6', 'IO7', 'IO15', 'IO16', 'IO17', 'IO18', 'IO8', 'IO3', 'IO46', 'IO9', 'IO10', 'IO11', 'IO12', 'IO13', 'IO14', '5V', 'GND'];
      const s3Right = ['GND', 'TX', 'RX', 'IO1', 'IO2', 'IO42', 'IO41', 'IO40', 'IO39', 'IO38', 'IO37', 'IO36', 'IO35', 'IO0', 'IO45', 'IO48', 'IO47', 'IO21', 'IO20', 'IO19', 'GND', 'GND'];
      const silkLabels: SilkLabelSpec[] = [
        { text: 'RGB IO48', xMm: 0, zMm: 5.2, sizeMm: 0.9 },
        { text: 'RST', xMm: -5.5, zMm: 18.0, sizeMm: 0.95 },
        { text: 'BOOT', xMm: 5.5, zMm: 18.0, sizeMm: 0.95 },
        { text: 'USB', xMm: -5.2, zMm: 23.4, sizeMm: 0.9 },
        { text: 'UART', xMm: 5.2, zMm: 23.4, sizeMm: 0.9 },
      ];
      s3Left.forEach((t, i) => silkLabels.push({ text: t, xMm: -10.6, zMm: -26.67 + i * 2.54, sizeMm: 0.85, align: 'left' }));
      s3Right.forEach((t, i) => silkLabels.push({ text: t, xMm: 10.6, zMm: -26.67 + i * 2.54, sizeMm: 0.85, align: 'right' }));

      addDetailedBoardPcb({
        w: 28,
        l: 62.7,
        radius: 1.4,
        baseColor: '#22252e',
        traceLight: 'rgba(110, 118, 145, 0.45)',
        traceDark: 'rgba(8, 9, 13, 0.52)',
        edgeColor: '#12141a',
        titleText: 'ESP32-S3-DevKitC',
        subText: 'Dual LX7 · AI · Dual USB-C',
        titlePos: [-8.5, -1.2],
        viaCount: 64,
        traceCount: 52,
        headerPadRows: [
          { x0: -12.7, z0: -26.67, count: 22, pitch: 2.54, along: 'z' },
          { x0: 12.7, z0: -26.67, count: 22, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [
          { xMm: -12.7, zMm: -26.67, sizeMm: 2.0 },
          { xMm: 12.7, zMm: -26.67, sizeMm: 2.0 },
        ],
        shadowFootprints: [
          { xMm: -12.7, zMm: 0, wMm: 2.54, dMm: 55.9, hMm: 2.5 },
          { xMm: 12.7, zMm: 0, wMm: 2.54, dMm: 55.9, hMm: 2.5 },
          { xMm: 0, zMm: -18.2, wMm: 18.0, dMm: 25.5, hMm: 3.2, silkOutline: true },
          { xMm: -5.3, zMm: 28.0, wMm: 9.0, dMm: 7.4, hMm: 3.2, silkOutline: true },
          { xMm: 5.3, zMm: 28.0, wMm: 9.0, dMm: 7.4, hMm: 3.2, silkOutline: true },
          { xMm: 4.2, zMm: 13.5, wMm: 4.6, dMm: 4.6, hMm: 1.0, rotDeg: 45, silkOutline: true },
          { xMm: -4.5, zMm: 11.2, wMm: 3.5, dMm: 6.5, hMm: 1.6 },
          { xMm: -5.5, zMm: 21.0, wMm: 4.0, dMm: 3.2, hMm: 1.8 },
          { xMm: 5.5, zMm: 21.0, wMm: 4.0, dMm: 3.2, hMm: 1.8 },
        ],
        silkLabels,
      });
      addSingleRowMalePins(22, -12.7, -26.67, 2.54, 'z');
      addSingleRowMalePins(22, 12.7, -26.67, 2.54, 'z');

      // ESP32-S3-WROOM-1 Module with Castellated Pads + Copper Meander Antenna + Brushed Shield!
      const s3Mod = new THREE.Group();
      const modTex = makeBoardTex(384, 512, (ctx, cw, ch) => {
        ctx.fillStyle = '#2b303e';
        ctx.fillRect(0, 0, cw, ch);
        // Castellated gold edge pads
        ctx.fillStyle = '#d4b26e';
        for (let r = 0; r < 14; r++) {
          const py = ch - 28 - r * 24;
          ctx.fillRect(0, py - 6, 18, 12);
          ctx.fillRect(cw - 18, py - 6, 18, 12);
        }
        // Copper PCB meander antenna at top
        ctx.strokeStyle = '#dfb147';
        ctx.lineWidth = 12;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(42, 115);
        ctx.lineTo(42, 24);
        let cx = 42;
        let up = false;
        while (cx < cw - 65) {
          cx += 36;
          ctx.lineTo(cx, up ? 24 : 98);
          up = !up;
          ctx.lineTo(cx, up ? 24 : 98);
        }
        ctx.stroke();
      }, disposables, 'esp32_s3_wroom_mod');
      const modTopMat = new THREE.MeshStandardMaterial({ color: '#ffffff', map: modTex ?? undefined, roughness: 0.44, metalness: 0.14 });
      disposables.push(modTopMat);
      s3Mod.add(makeBox(18.0, 0.8, 25.5, [matChip, matChip, modTopMat, matChip, matChip, matChip], 0, 0, 0, disposables));
      const shield = buildRfShield(16.0, 2.4, 18.2, 'ESP32-S3', 'WROOM-1');
      shield.position.set(0, 0.8, 3.1);
      s3Mod.add(shield);
      registerSubpart('wroom_s3_module', s3Mod, 0, -18.2, 4.2);

      // Dual Hollow USB-C Ports (Native USB OTG + UART Bridge)
      registerSubpart('usbc_otg', buildUsbC(), -5.3, 28.0, 3.8);
      registerSubpart('usbc_uart', buildUsbC(), 5.3, 28.0, 3.8);
      registerSubpart('cp2102_bridge', buildIcPackage({ w: 4.6, h: 0.9, d: 4.6, label: 'CP2102N' }), 4.2, 13.5, 1.8, Math.PI / 4);
      registerSubpart('ams1117_reg', buildSot223(), -4.5, 11.2, 2.4, Math.PI / 2);
      registerSubpart('btn_rst', buildTactileBtn(matWhitePlastic, 0.92), -5.5, 21.0, 2.4);
      registerSubpart('btn_boot', buildTactileBtn(matWhitePlastic, 0.92), 5.5, 21.0, 2.4);
      registerSubpart('diode_d1', buildSmd0603('diode'), 0.2, 17.5, 1.8, 0, [2.7, 1.1, 1.6]);
      registerSubpart('q1_auto', buildSot23(), 5.8, 7.6, 1.8, 0, [3.0, 1.15, 2.2]);
      registerSubpart('q2_auto', buildSot23(), -5.8, 16.5, 1.8, Math.PI / 2, [3.0, 1.15, 2.2]);

      // Iconic WS2812 RGB LED Package (white ceramic housing + glowing RGB lens)
      const rgbG = new THREE.Group();
      rgbG.add(makeBox(3.4, 0.7, 3.4, matWhitePlastic, 0, 0, 0, disposables));
      rgbG.add(makeCyl(1.15, 1.15, 0.35, 16, matLedPurple, 0, 0.7, 0, disposables));
      registerSubpart('rgb_ws2812', rgbG, 0, 2.2, 2.0);
      registerSubpart('led_pwr', buildSmd0603('led', matLedRed), -5.2, 2.2, 1.8, 0, [1.9, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -7.2, z: 6.2, rotY: Math.PI / 2 },
        { key: 'smd_cap_2', kind: 'cap', x: 7.2, z: 12.2, rotY: Math.PI / 2 },
        { key: 'smd_cap_3', kind: 'cap', x: -1.5, z: 6.8 },
        { key: 'smd_res_1', kind: 'res', x: 2.2, z: 7.8 },
        { key: 'smd_res_2', kind: 'res', x: -1.8, z: 14.5, rotY: Math.PI / 2 },
        { key: 'smd_res_3', kind: 'res', x: 4.5, z: 2.2, rotY: Math.PI / 2 },
      ]);

      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 9. ESP32-C3 SuperMini (RISC-V)
    // -----------------------------------------------------------------------
    case 'esp32_c3': {
      const c3L = ['5', '6', '7', '8', '9', '10', '20', '21'];
      const c3R = ['5V', 'G', '3V3', '4', '3', '2', '1', '0'];
      const silkLabels: SilkLabelSpec[] = [
        { text: 'B', xMm: -3.8, zMm: 1.6, sizeMm: 0.78 },
        { text: 'R', xMm: 3.8, zMm: 1.6, sizeMm: 0.78 },
        { text: 'ANT', xMm: 0, zMm: -6.4, sizeMm: 0.75 },
      ];
      c3L.forEach((t, i) => silkLabels.push({ text: t, xMm: -5.6, zMm: -8.89 + i * 2.54, sizeMm: 0.78, align: 'left' }));
      c3R.forEach((t, i) => silkLabels.push({ text: t, xMm: 5.6, zMm: -8.89 + i * 2.54, sizeMm: 0.78, align: 'right' }));

      addDetailedBoardPcb({
        w: 18,
        l: 22.5,
        radius: 1.0,
        baseColor: '#1d2028',
        traceLight: 'rgba(110, 118, 145, 0.45)',
        traceDark: 'rgba(8, 9, 13, 0.5)',
        edgeColor: '#0e1015',
        titleText: 'ESP32-C3',
        subText: 'SuperMini',
        titlePos: [-4.4, -4.6],
        viaCount: 24,
        traceCount: 20,
        headerPadRows: [
          { x0: -7.62, z0: -8.89, count: 8, pitch: 2.54, along: 'z' },
          { x0: 7.62, z0: -8.89, count: 8, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [
          { xMm: -7.62, zMm: -8.89, sizeMm: 1.9 },
          { xMm: 7.62, zMm: -8.89, sizeMm: 1.9 },
        ],
        shadowFootprints: [
          { xMm: -7.62, zMm: 0, wMm: 2.54, dMm: 20.32, hMm: 2.5 },
          { xMm: 7.62, zMm: 0, wMm: 2.54, dMm: 20.32, hMm: 2.5 },
          { xMm: 0, zMm: -0.8, wMm: 5.2, dMm: 5.2, hMm: 1.0, silkOutline: true },
          { xMm: 0, zMm: -8.9, wMm: 4.8, dMm: 2.1, hMm: 1.4, silkOutline: true },
          { xMm: 0, zMm: 8.6, wMm: 9.0, dMm: 7.4, hMm: 3.2, silkOutline: true },
          { xMm: -3.8, zMm: 3.8, wMm: 3.0, dMm: 2.4, hMm: 1.4 },
          { xMm: 3.8, zMm: 3.8, wMm: 3.0, dMm: 2.4, hMm: 1.4 },
        ],
        silkLabels,
      });
      addSingleRowMalePins(8, -7.62, -8.89, 2.54, 'z');
      addSingleRowMalePins(8, 7.62, -8.89, 2.54, 'z');

      registerSubpart('usbc_port', buildUsbC(), 0, 8.6, 3.8);
      registerSubpart('esp32_c3_qfn', buildIcPackage({ w: 5.2, h: 0.9, d: 5.2, label: 'C3FH4', subLabel: 'RISC-V' }), 0, -0.8, 1.8);
      // Red Ceramic 2.4GHz SMD Chip Antenna with Silver End Caps
      const antG = new THREE.Group();
      antG.add(makeBox(4.8, 1.35, 2.1, matRedCeramic, 0, 0, 0, disposables));
      antG.add(makeBox(0.6, 1.38, 2.15, matPinSilver, -2.2, 0, 0, disposables));
      antG.add(makeBox(0.6, 1.38, 2.15, matPinSilver, 2.2, 0, 0, disposables));
      registerSubpart('ceramic_ant', antG, 0, -8.9, 2.2);

      registerSubpart('xtal_40mhz', buildSmdCrystal(2.6, 0.75, 2.0), -3.8, -5.2, 1.6);
      registerSubpart('ldo_reg', buildSot23(), 3.8, -4.8, 1.6, 0, [2.9, 1.1, 2.1]);
      registerSubpart('btn_boot', buildTactileBtn(matWhitePlastic, 0.68), -3.8, 3.8, 2.0);
      registerSubpart('btn_rst', buildTactileBtn(matWhitePlastic, 0.68), 3.8, 3.8, 2.0);
      registerSubpart('led_io8', buildSmd0603('led', matLedBlue), -3.8, -8.2, 1.6, 0, [1.8, 0.85, 1.0]);
      registerSubpart('led_pwr', buildSmd0603('led', matLedRed), 3.8, -8.2, 1.6, 0, [1.8, 0.85, 1.0]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -3.8, z: -1.8, rotY: Math.PI / 2 },
        { key: 'smd_cap_2', kind: 'cap', x: 3.8, z: -1.6, rotY: Math.PI / 2 },
        { key: 'smd_res_1', kind: 'res', x: -1.5, z: 4.2 },
        { key: 'smd_res_2', kind: 'res', x: 1.5, z: 4.2 },
      ]);

      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 10. STM32F103C8T6 BLUE PILL
    // -----------------------------------------------------------------------
    case 'stm32_bluepill': {
      const bpL = ['VB', 'C13', 'C14', 'C15', 'A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'B0', 'B1', 'B10', 'B11', 'R', '3V3', 'G', 'G'];
      const bpR = ['B12', 'B13', 'B14', 'B15', 'A8', 'A9', 'A10', 'A11', 'A12', 'A15', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', '5V', 'G', '3V3'];
      const silkLabels: SilkLabelSpec[] = [
        { text: 'BOOT0', xMm: -5.4, zMm: 10.8, sizeMm: 0.85 },
        { text: 'BOOT1', xMm: -5.4, zMm: 14.5, sizeMm: 0.85 },
        { text: 'RESET', xMm: 0, zMm: -17.6, sizeMm: 0.85 },
        { text: 'PWR', xMm: 5.2, zMm: -16.5, sizeMm: 0.8 },
        { text: 'PC13', xMm: 5.2, zMm: -12.6, sizeMm: 0.8 },
        { text: 'SWD', xMm: 0, zMm: 21.0, sizeMm: 0.9 },
      ];
      bpL.forEach((t, i) => silkLabels.push({ text: t, xMm: -8.0, zMm: -24.13 + i * 2.54, sizeMm: 0.82, align: 'left' }));
      bpR.forEach((t, i) => silkLabels.push({ text: t, xMm: 8.0, zMm: -24.13 + i * 2.54, sizeMm: 0.82, align: 'right' }));

      addDetailedBoardPcb({
        w: 22.8,
        l: 53,
        radius: 1.1,
        baseColor: '#114a9e',
        traceLight: 'rgba(147, 197, 253, 0.28)',
        traceDark: 'rgba(7, 26, 66, 0.52)',
        edgeColor: '#0b326e',
        titleText: 'STM32F103',
        subText: 'Blue Pill · 72MHz',
        titlePos: [-5.4, 5.8],
        viaCount: 46,
        traceCount: 40,
        headerPadRows: [
          { x0: -10.16, z0: -24.13, count: 20, pitch: 2.54, along: 'z' },
          { x0: 10.16, z0: -24.13, count: 20, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [
          { xMm: -10.16, zMm: -24.13, sizeMm: 1.95 },
          { xMm: 10.16, zMm: -24.13, sizeMm: 1.95 },
        ],
        shadowFootprints: [
          { xMm: -10.16, zMm: 0, wMm: 2.54, dMm: 50.8, hMm: 2.5 },
          { xMm: 10.16, zMm: 0, wMm: 2.54, dMm: 50.8, hMm: 2.5 },
          { xMm: 0, zMm: -2.2, wMm: 7.4, dMm: 7.4, hMm: 1.3, rotDeg: 45, silkOutline: true },
          { xMm: -5.4, zMm: -10.2, wMm: 3.6, dMm: 7.4, hMm: 2.2, silkOutline: true },
          { xMm: 0, zMm: -24.2, wMm: 7.6, dMm: 5.4, hMm: 2.8, silkOutline: true },
          { xMm: 1.2, zMm: 10.8, wMm: 7.62, dMm: 2.54, hMm: 2.4, silkOutline: true },
          { xMm: 1.2, zMm: 14.5, wMm: 7.62, dMm: 2.54, hMm: 2.4, silkOutline: true },
          { xMm: 0, zMm: 24.4, wMm: 10.2, dMm: 2.54, hMm: 2.5, silkOutline: true },
        ],
        silkLabels,
      });
      addSingleRowMalePins(20, -10.16, -24.13, 2.54, 'z');
      addSingleRowMalePins(20, 10.16, -24.13, 2.54, 'z');

      registerSubpart('micro_usb', buildMicroUsb(), 0, -24.2, 3.4, Math.PI);
      registerSubpart(
        'stm32f103_lqfp',
        buildIcPackage({ w: 7.4, h: 1.25, d: 7.4, label: 'STM32', subLabel: 'F103C8', gullWingPinsPerSide: 12 }),
        0,
        -2.2,
        2.2,
        Math.PI / 4,
      );
      registerSubpart('xtal_8mhz', buildCrystalCan(3.2, 2.1, 7.2, '8.000'), -5.4, -10.2, 3.0);
      // Iconic cylindrical 32.768kHz watch crystal!
      const rtcXtal = new THREE.Group();
      const canGeo = new THREE.CylinderGeometry(0.95, 0.95, 5.2, 14);
      canGeo.rotateX(Math.PI / 2);
      const canMesh = new THREE.Mesh(canGeo, matSilver);
      canMesh.position.set(0, 1.0, 0);
      rtcXtal.add(canMesh);
      rtcXtal.add(makeBox(0.35, 0.35, 1.2, matPinSilver, -0.45, 0.3, 3.0, disposables));
      rtcXtal.add(makeBox(0.35, 0.35, 1.2, matPinSilver, 0.45, 0.3, 3.0, disposables));
      disposables.push(canGeo);
      registerSubpart('xtal_32khz', rtcXtal, 5.2, -7.8, 2.2);

      registerSubpart('ldo_rt9193', buildSot23(), -5.2, -18.5, 1.8, 0, [3.0, 1.15, 2.2]);

      // Iconic Yellow BOOT0 & BOOT1 Jumper Shunts on 3-Pin Pointed Headers!
      const bootPinGeo = makePointedPinGeo(5.2, 0.64);
      const makeBootJumper = () => {
        const jg = new THREE.Group();
        jg.add(makeBox(7.62, 2.2, 2.54, matBlackPlastic, 0, 0, 0, disposables));
        for (const sx of [-1.27, 1.27]) {
          jg.add(makeBox(0.14, 0.42, 2.56, matHole, sx, 1.82, 0, disposables));
        }
        for (const px of [-2.54, 0, 2.54]) {
          const pin = new THREE.Mesh(bootPinGeo, matGold);
          pin.position.set(px, 2.2, 0);
          pin.castShadow = true;
          jg.add(pin);
        }
        // Yellow plastic shunt cap bridging pins 0 & 1
        jg.add(makeBox(5.1, 4.4, 2.55, matYellow, -1.27, 2.25, 0, disposables));
        return jg;
      };
      registerSubpart('boot0_jmp', makeBootJumper(), 1.2, 10.8, 7.2);
      registerSubpart('boot1_jmp', makeBootJumper(), 1.2, 14.5, 7.2);
      registerSubpart('btn_reset', buildTactileBtn(matWhitePlastic, 0.85), 0, -14.8, 2.4);
      registerSubpart('swd_hdr', buildPinHeader2x3(false, 4), 0, 24.4, 8.2);
      registerSubpart('led_pwr', buildSmd0603('led', matLedRed), 5.2, -14.6, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('led_pc13', buildSmd0603('led', matLedGreen), 5.2, -11.4, 1.8, 0, [1.9, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -5.4, z: 3.5 },
        { key: 'smd_cap_2', kind: 'cap', x: 5.4, z: 3.5 },
        { key: 'smd_cap_3', kind: 'cap', x: 0, z: -19.8 },
        { key: 'smd_res_1', kind: 'res', x: 5.2, z: -18.2 },
        { key: 'smd_res_2', kind: 'res', x: -5.2, z: -15.2, rotY: Math.PI / 2 },
        { key: 'smd_res_3', kind: 'res', x: 5.4, z: 6.5, rotY: Math.PI / 2 },
      ]);

      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 11. BBC MICRO:BIT V2 (5x5 LED Matrix, Touch Logo, Mic, Speaker, nRF52833)
    // -----------------------------------------------------------------------
    case 'microbit_v2': {
      addDetailedBoardPcb({
        w: 52,
        l: 42,
        radius: 2.4,
        baseColor: '#191b22',
        traceLight: 'rgba(120, 130, 160, 0.38)',
        traceDark: 'rgba(6, 7, 10, 0.55)',
        edgeColor: '#0e1014',
        titleText: 'micro:bit V2',
        subText: '',
        titlePos: [-21, -17.0],
        viaCount: 44,
        traceCount: 36,
        accentHex: '#38bdf8',
        shadowFootprints: [
          { xMm: 0, zMm: 0.2, wMm: 19.6, dMm: 18.4, hMm: 0.9, silkOutline: true },
          { xMm: -18.5, zMm: 0.5, wMm: 6.2, dMm: 5.0, hMm: 1.6 },
          { xMm: 18.5, zMm: 0.5, wMm: 6.2, dMm: 5.0, hMm: 1.6 },
          { xMm: 0, zMm: -14.2, wMm: 11.6, dMm: 4.8, hMm: 0.6 },
          { xMm: 0, zMm: -19.2, wMm: 7.6, dMm: 5.4, hMm: 2.8, silkOutline: true },
          { xMm: -15.5, zMm: -11.5, wMm: 7.0, dMm: 7.0, hMm: 1.8, silkOutline: true },
          { xMm: -15.2, zMm: 9.2, wMm: 6.2, dMm: 6.2, hMm: 1.0, silkOutline: true },
          { xMm: 15.2, zMm: 9.2, wMm: 3.8, dMm: 3.8, hMm: 1.0, silkOutline: true },
          { xMm: 13.5, zMm: -12.0, wMm: 3.6, dMm: 2.8, hMm: 1.2 },
        ],
        customDraw: (ctx, tx, ty, pxPerMm) => {
          // Iconic colorful top-corner geometric chevron accents
          ctx.fillStyle = '#38bdf8';
          ctx.beginPath();
          ctx.moveTo(tx(-26), ty(-21));
          ctx.lineTo(tx(-12), ty(-21));
          ctx.lineTo(tx(-26), ty(-10));
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = '#f43f5e';
          ctx.beginPath();
          ctx.moveTo(tx(26), ty(-21));
          ctx.lineTo(tx(14), ty(-21));
          ctx.lineTo(tx(26), ty(-11));
          ctx.closePath();
          ctx.fill();
          // Gold edge trace leads feeding into the 16 small fingers & 5 alligator rings
          const edgePins = getMcuBoardPinout('microbit_v2') ?? [];
          ctx.fillStyle = '#d7b46b';
          for (const ep of edgePins) {
            if (ep.key === 'p0' || ep.key === 'p1' || ep.key === 'p2' || ep.key === '3v' || ep.key === 'gnd') {
              ctx.fillRect(tx(ep.xMm) - 0.6 * pxPerMm, ty(12.2), 1.2 * pxPerMm, 3.0 * pxPerMm);
            } else {
              ctx.fillRect(tx(ep.xMm) - 0.42 * pxPerMm, ty(13.2), 0.84 * pxPerMm, 6.8 * pxPerMm);
            }
          }
        },
        silkLabels: [
          { text: 'A', xMm: -18.5, zMm: 6.2, sizeMm: 2.2, color: '#f8fafc' },
          { text: 'B', xMm: 18.5, zMm: 6.2, sizeMm: 2.2, color: '#f8fafc' },
          { text: '0', xMm: -19.5, zMm: 12.6, sizeMm: 1.7, color: '#fbbf24' },
          { text: '1', xMm: -9.8, zMm: 12.6, sizeMm: 1.7, color: '#fbbf24' },
          { text: '2', xMm: 0, zMm: 12.6, sizeMm: 1.7, color: '#fbbf24' },
          { text: '3V', xMm: 9.8, zMm: 12.6, sizeMm: 1.6, color: '#fbbf24' },
          { text: 'GND', xMm: 19.5, zMm: 12.6, sizeMm: 1.5, color: '#fbbf24' },
          { text: 'MIC', xMm: 13.5, zMm: -14.8, sizeMm: 0.95, color: '#e2e8f0' },
        ],
      });

      // Sculpted Gold Edge Connector (InstancedMesh batched): 5 plated rings + 16 individual gold fingers
      const edgeGroup = new THREE.Group();
      edgeGroup.add(makeBox(49.0, 0.12, 6.2, matBlackPlastic, 0, 0.02, 0, disposables));
      const ringXs = [-19.5, -9.8, 0, 9.8, 19.5];
      const ringShape = new THREE.Shape();
      ringShape.absarc(0, 0, 2.88, 0, Math.PI * 2, false);
      const ringHolePath = new THREE.Path();
      ringHolePath.absarc(0, 0, 1.95, 0, Math.PI * 2, true);
      ringShape.holes.push(ringHolePath);
      const ringCollarGeo = new THREE.ExtrudeGeometry(ringShape, { depth: 0.32, bevelEnabled: false, curveSegments: 22 });
      ringCollarGeo.rotateX(-Math.PI / 2);
      const holeGeo = new THREE.CylinderGeometry(1.9, 1.9, pcbT + 0.24, 16);
      disposables.push(ringCollarGeo, holeGeo);

      const ringsInst = new THREE.InstancedMesh(ringCollarGeo, matGold, ringXs.length);
      const holesInst = new THREE.InstancedMesh(holeGeo, matHole, ringXs.length);
      const edgeDummy = new THREE.Object3D();
      ringXs.forEach((rx, rIdx) => {
        edgeDummy.position.set(rx, 0.08, 0);
        edgeDummy.updateMatrix();
        ringsInst.setMatrixAt(rIdx, edgeDummy.matrix);
        edgeDummy.position.set(rx, -pcbT / 2 + 0.04, 0);
        edgeDummy.updateMatrix();
        holesInst.setMatrixAt(rIdx, edgeDummy.matrix);
      });
      ringsInst.instanceMatrix.needsUpdate = true;
      ringsInst.computeBoundingSphere();
      holesInst.instanceMatrix.needsUpdate = true;
      holesInst.computeBoundingSphere();
      edgeGroup.add(ringsInst, holesInst);

      const mbPins = getMcuBoardPinout('microbit_v2') ?? [];
      const smallEdgePins = mbPins.filter(
        (ep) => ep.key !== 'p0' && ep.key !== 'p1' && ep.key !== 'p2' && ep.key !== '3v' && ep.key !== 'gnd',
      );
      if (smallEdgePins.length > 0) {
        const fingerGeo = new THREE.BoxGeometry(0.94, 0.24, 3.2);
        const fingerInst = new THREE.InstancedMesh(fingerGeo, matGold, smallEdgePins.length);
        smallEdgePins.forEach((ep, idx) => {
          edgeDummy.position.set(ep.xMm, 0.14, 19.3 - 17.2);
          edgeDummy.updateMatrix();
          fingerInst.setMatrixAt(idx, edgeDummy.matrix);
        });
        fingerInst.instanceMatrix.needsUpdate = true;
        fingerInst.computeBoundingSphere();
        edgeGroup.add(fingerInst);
        disposables.push(fingerGeo);
      }
      registerSubpart('edge_gold', edgeGroup, 0, 17.2, 2.2);
      registerMicrobitPins();

      // 5x5 Red LED Matrix (heart pattern, InstancedMesh batched!) — individually liftable assembly!
      const matrixGroup = new THREE.Group();
      const heart = [
        [0, 1, 0, 1, 0],
        [1, 1, 1, 1, 1],
        [1, 1, 1, 1, 1],
        [0, 1, 1, 1, 0],
        [0, 0, 1, 0, 0],
      ];
      const ledOffMat = new THREE.MeshStandardMaterial({ color: '#3b1c20', roughness: 0.45 });
      const matBaseGeo = new THREE.BoxGeometry(1.9, 0.25, 2.4);
      const matLensGeo = new THREE.BoxGeometry(1.5, 0.55, 1.95);
      disposables.push(ledOffMat, matBaseGeo, matLensGeo);

      const litCoords: Array<[number, number]> = [];
      const offCoords: Array<[number, number]> = [];
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          const x = (c - 2) * 4.2;
          const z = (r - 2) * 3.9;
          if (heart[r][c] === 1) litCoords.push([x, z]);
          else offCoords.push([x, z]);
        }
      }

      const baseInst = new THREE.InstancedMesh(matBaseGeo, matLedBase, 25);
      const litInst = new THREE.InstancedMesh(matLensGeo, matLedRed, litCoords.length);
      const offInst = new THREE.InstancedMesh(matLensGeo, ledOffMat, offCoords.length);
      const mDummy = new THREE.Object3D();
      let bIdx = 0;
      litCoords.forEach(([x, z], i) => {
        mDummy.position.set(x, 0.125, z);
        mDummy.updateMatrix();
        baseInst.setMatrixAt(bIdx++, mDummy.matrix);
        mDummy.position.set(x, 0.525, z);
        mDummy.updateMatrix();
        litInst.setMatrixAt(i, mDummy.matrix);
      });
      offCoords.forEach(([x, z], i) => {
        mDummy.position.set(x, 0.125, z);
        mDummy.updateMatrix();
        baseInst.setMatrixAt(bIdx++, mDummy.matrix);
        mDummy.position.set(x, 0.525, z);
        mDummy.updateMatrix();
        offInst.setMatrixAt(i, mDummy.matrix);
      });
      baseInst.instanceMatrix.needsUpdate = true;
      baseInst.computeBoundingSphere();
      litInst.instanceMatrix.needsUpdate = true;
      litInst.computeBoundingSphere();
      offInst.instanceMatrix.needsUpdate = true;
      offInst.computeBoundingSphere();
      matrixGroup.add(baseInst, litInst, offInst);
      registerSubpart('led_matrix_5x5', matrixGroup, 0, 0.2, 2.4, 0, [19.4, 1.2, 18.2]);

      // Tactile Buttons A & B (with crisp metallic bezels & 4 gull-wing legs)
      registerSubpart('btn_a', buildTactileBtn(matWhitePlastic, 1.38), -18.5, 0.5, 3.6);
      registerSubpart('btn_b', buildTactileBtn(matWhitePlastic, 1.38), 18.5, 0.5, 3.6);

      // Iconic Gold Capacitive Touch Logo (oval pill + two eyes)
      const logoG = new THREE.Group();
      const logoShape = makeRoundedRectShape(11.4, 4.6, 2.2);
      const logoGeo = new THREE.ExtrudeGeometry(logoShape, { depth: 0.32, bevelEnabled: false, curveSegments: 14 });
      logoGeo.rotateX(-Math.PI / 2);
      logoG.add(new THREE.Mesh(logoGeo, matGold));
      logoG.add(makeCyl(0.85, 0.85, 0.36, 14, matBlackPlastic, -2.5, 0.02, 0, disposables));
      logoG.add(makeCyl(0.85, 0.85, 0.36, 14, matBlackPlastic, 2.5, 0.02, 0, disposables));
      disposables.push(logoGeo);
      registerSubpart('touch_logo', logoG, 0, -14.2, 1.8, 0, [11.6, 0.8, 4.8]);

      // Micro-USB Port + MEMS Microphone + Mic Active LED + Speaker + nRF52833 MCU + Accelerometer
      registerSubpart('micro_usb', buildMicroUsb(), 0, -19.2, 3.4, Math.PI);
      const micG = new THREE.Group();
      micG.add(makeBox(3.4, 1.1, 2.6, matGold, 0, 0, 0, disposables));
      micG.add(makeCyl(0.55, 0.55, 0.15, 12, matHole, 0, 1.1, 0, disposables));
      registerSubpart('mic_mems', micG, 13.5, -12.0, 2.0);
      registerSubpart('mic_led', buildSmd0603('led', matLedRed), 10.2, -12.0, 1.6, 0, [1.9, 0.9, 1.1]);

      const spkG = new THREE.Group();
      spkG.add(makeBox(6.8, 1.8, 6.8, matBlackPlastic, 0, 0, 0, disposables));
      spkG.add(makeCyl(2.2, 2.2, 0.3, 16, matSilver, 0, 1.8, 0, disposables));
      spkG.add(makeCyl(0.7, 0.7, 0.34, 12, matHole, 0, 1.82, 0, disposables));
      registerSubpart('speaker_piezo', spkG, -15.5, -11.5, 2.8);

      registerSubpart('nrf52833_mcu', buildIcPackage({ w: 6.0, h: 0.95, d: 6.0, label: 'nRF52833', subLabel: 'M4 BLE' }), -15.2, 9.2, 1.9);
      registerSubpart('accel_lsm303', buildIcPackage({ w: 3.4, h: 0.9, d: 3.4, label: 'IMU' }), 15.2, 9.2, 1.8);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -9.5, z: -14.2 },
        { key: 'smd_cap_2', kind: 'cap', x: 18.8, z: -8.2, rotY: Math.PI / 2 },
        { key: 'smd_res_1', kind: 'res', x: -18.8, z: -6.2, rotY: Math.PI / 2 },
        { key: 'smd_res_2', kind: 'res', x: 10.5, z: 9.2 },
      ]);
      break;
    }

    // -----------------------------------------------------------------------
    // 12. ESP32-C6 DevKitC-1 (Wi-Fi 6 + Zigbee 3.0 + Matter · Dual USB-C)
    // -----------------------------------------------------------------------
    case 'esp32_c6': {
      addDetailedBoardPcb({
        w: 25.4,
        l: 51.8,
        radius: 1.4,
        baseColor: '#1e242b',
        traceLight: 'rgba(148, 163, 184, 0.24)',
        traceDark: 'rgba(15, 23, 42, 0.55)',
        edgeColor: '#0f172a',
        titleText: 'ESP32-C6',
        subText: 'Wi-Fi 6 · Zigbee · Matter',
        titlePos: [-5.4, 7.6],
        viaCount: 36,
        traceCount: 30,
        headerPadRows: [
          { x0: -11.43, z0: -16.51, count: 14, pitch: 2.54, along: 'z' },
          { x0: 11.43, z0: -16.51, count: 14, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -11.43, zMm: -16.51, sizeMm: 1.85 }],
        shadowFootprints: [
          { xMm: -11.43, zMm: 0, wMm: 2.5, dMm: 35.6, hMm: 2.4 },
          { xMm: 11.43, zMm: 0, wMm: 2.5, dMm: 35.6, hMm: 2.4 },
          { xMm: 0, zMm: -11.5, wMm: 17.5, dMm: 17.5, hMm: 3.0, silkOutline: true },
        ],
        silkLabels: [
          { text: 'UART', xMm: -5.2, zMm: 20.5, sizeMm: 0.85 },
          { text: 'USB', xMm: 5.2, zMm: 20.5, sizeMm: 0.85 },
          { text: 'RGB', xMm: 0, zMm: 2.4, sizeMm: 0.82 },
          { text: 'RST', xMm: -5.8, zMm: 13.0, sizeMm: 0.82 },
          { text: 'BOOT', xMm: 5.8, zMm: 13.0, sizeMm: 0.82 },
        ],
      });
      addSingleRowMalePins(14, -11.43, -16.51, 2.54, 'z');
      addSingleRowMalePins(14, 11.43, -16.51, 2.54, 'z');

      registerSubpart('esp32_c6_wroom', buildRfShield(17.5, 3.0, 17.5, 'ESP32-C6', 'Wi-Fi 6'), 0, -11.5, 3.8);
      registerSubpart('rgb_ws2812', buildSmd0603('led', matLedBlue), 0, 5.2, 1.8, 0, [3.2, 1.0, 3.2]);
      registerSubpart('led_pwr', buildSmd0603('led', matLedRed), -5.8, 7.6, 1.8, 0, [1.9, 0.9, 1.1]);
      registerSubpart('cp2102_bridge', buildIcPackage({ w: 5.0, h: 0.95, d: 5.0, label: 'CP2102' }), -3.8, 12.2, 1.8);
      registerSubpart('ams1117_reg', buildIcPackage({ w: 6.2, h: 1.5, d: 3.5, label: '1117' }), 4.0, 12.2, 2.2);
      registerSubpart('diode_d1', buildSmd0603('diode', matBlackPlastic), 5.6, 7.6, 1.8, 0, [2.2, 1.0, 1.3]);
      registerSubpart('btn_rst', buildTactileBtn(matWhitePlastic, 0.82), -5.8, 17.2, 2.2);
      registerSubpart('btn_boot', buildTactileBtn(matWhitePlastic, 0.82), 5.8, 17.2, 2.2);
      registerSubpart('usbc_uart', buildUsbC(), -5.0, 23.6, 3.8);
      registerSubpart('usbc_otg', buildUsbC(), 5.0, 23.6, 3.8);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -5.5, z: 3.5 },
        { key: 'smd_cap_2', kind: 'cap', x: 5.5, z: 3.5 },
        { key: 'smd_res_1', kind: 'res', x: -1.5, z: 9.2 },
        { key: 'smd_res_2', kind: 'res', x: 1.5, z: 9.2 },
      ]);
      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 13. ESP32-CAM AI-Thinker (OV2640 2MP Camera + MicroSD + Flash LED)
    // -----------------------------------------------------------------------
    case 'esp32_cam': {
      addDetailedBoardPcb({
        w: 27,
        l: 40.5,
        radius: 1.2,
        baseColor: '#1b1f24',
        traceLight: 'rgba(148, 163, 184, 0.22)',
        traceDark: 'rgba(15, 23, 42, 0.52)',
        edgeColor: '#0f172a',
        titleText: 'ESP32-CAM',
        subText: 'OV2640 · MicroSD',
        titlePos: [-5.5, 16.0],
        viaCount: 30,
        traceCount: 24,
        headerPadRows: [
          { x0: -11.43, z0: -8.89, count: 8, pitch: 2.54, along: 'z' },
          { x0: 11.43, z0: -8.89, count: 8, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -11.43, zMm: -8.89, sizeMm: 1.8 }],
        shadowFootprints: [
          { xMm: -11.43, zMm: 0, wMm: 2.5, dMm: 20.4, hMm: 2.4 },
          { xMm: 11.43, zMm: 0, wMm: 2.5, dMm: 20.4, hMm: 2.4 },
          { xMm: 0, zMm: -10.5, wMm: 14.5, dMm: 14.0, hMm: 2.2, silkOutline: true },
        ],
        silkLabels: [
          { text: 'OV2640', xMm: 0, zMm: 10.5, sizeMm: 0.9 },
          { text: 'FLASH', xMm: -6.2, zMm: 13.5, sizeMm: 0.85 },
          { text: 'SD', xMm: 0, zMm: -17.2, sizeMm: 0.9 },
        ],
      });
      addSingleRowMalePins(8, -11.43, -8.89, 2.54, 'z');
      addSingleRowMalePins(8, 11.43, -8.89, 2.54, 'z');

      // MicroSD Cage at top
      const sdCam = new THREE.Group();
      sdCam.add(makeBox(14.5, 2.0, 14.0, matSilver, 0, 0, 0, disposables));
      sdCam.add(makeBox(10.8, 0.9, 2.2, matBlackPlastic, 0, 0.55, -6.9, disposables));
      registerSubpart('microsd_slot', sdCam, 0, -11.5, 2.8);

      // OV2640 Camera Module + Lens Barrel + Recessed Optical Glass
      const camGrp = new THREE.Group();
      const lensGlassMat = new THREE.MeshStandardMaterial({
        color: '#1e3a8a',
        roughness: 0.08,
        metalness: 0.45,
      });
      disposables.push(lensGlassMat);
      camGrp.add(makeBox(8.6, 4.4, 8.6, matBlackPlastic, 0, 0, 0, disposables));
      camGrp.add(makeCyl(3.4, 3.6, 2.8, 22, matBlackPlastic, 0, 4.4, 0, disposables));
      camGrp.add(makeCyl(2.4, 2.4, 0.4, 20, matSilver, 0, 7.15, 0, disposables));
      camGrp.add(makeCyl(1.75, 1.75, 0.45, 20, lensGlassMat, 0, 7.25, 0, disposables));
      // FFC ribbon tail into FPC socket
      camGrp.add(makeBox(5.2, 0.4, 6.2, matGold, 0, 0.2, 6.6, disposables));
      registerSubpart('ov2640_camera', camGrp, 0, 3.2, 8.2);

      // High-Power White Flash LED
      const flashGrp = new THREE.Group();
      const flashMat = new THREE.MeshStandardMaterial({
        color: '#fef08a',
        emissive: '#f59e0b',
        emissiveIntensity: 0.35,
        roughness: 0.25,
      });
      disposables.push(flashMat);
      flashGrp.add(makeBox(3.6, 1.1, 3.6, matWhitePlastic, 0, 0, 0, disposables));
      flashGrp.add(makeCyl(1.25, 1.25, 0.45, 16, flashMat, 0, 1.05, 0, disposables));
      registerSubpart('flash_led_high', flashGrp, -6.4, 14.5, 2.2);

      registerSubpart('ams1117_reg', buildIcPackage({ w: 5.4, h: 1.4, d: 3.4, label: '1117' }), 5.8, 13.8, 2.2);
      registerSubpart('ldo_reg', buildIcPackage({ w: 3.0, h: 0.9, d: 2.6, label: '2.8V' }), 6.6, 4.2, 1.8);
      registerSubpart('flash_qspi', buildIcPackage({ w: 4.0, h: 0.85, d: 3.4, label: 'PSRAM' }), -6.6, 2.0, 1.8);
      registerSubpart('xtal_40mhz', buildSmdCrystal(3.2, 0.85, 2.5), -6.4, -4.5, 1.8);
      registerSubpart('q1_auto', buildSot23(), -6.4, 10.6, 1.7, 0, [3.0, 1.15, 2.2]);
      registerSubpart('led_pwr', buildSmd0603('led', matLedRed), 6.4, -13.2, 1.7, 0, [1.9, 0.9, 1.1]);
      registerSubpart('btn_rst', buildTactileBtn(matWhitePlastic, 0.78), 6.2, -16.5, 2.0);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -6.5, z: -15.5 },
        { key: 'smd_cap_2', kind: 'cap', x: -6.5, z: 7.5 },
        { key: 'smd_res_1', kind: 'res', x: 6.2, z: 8.5 },
        { key: 'smd_res_2', kind: 'res', x: 6.2, z: -2.5 },
      ]);
      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 14. ESP8266 NodeMCU V2 (Amica · ESP-12E · CP2102)
    // -----------------------------------------------------------------------
    case 'esp8266_nodemcu': {
      addDetailedBoardPcb({
        w: 25.5,
        l: 48.5,
        radius: 1.4,
        baseColor: '#182b49',
        traceLight: 'rgba(147, 197, 253, 0.26)',
        traceDark: 'rgba(15, 23, 42, 0.52)',
        edgeColor: '#0f1c33',
        titleText: 'NodeMCU',
        subText: 'ESP8266 · ESP-12E',
        titlePos: [-5.5, 6.2],
        viaCount: 38,
        traceCount: 34,
        headerPadRows: [
          { x0: -11.43, z0: -17.78, count: 15, pitch: 2.54, along: 'z' },
          { x0: 11.43, z0: -17.78, count: 15, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -11.43, zMm: -17.78, sizeMm: 1.8 }],
        shadowFootprints: [
          { xMm: -11.43, zMm: 0, wMm: 2.5, dMm: 38.1, hMm: 2.4 },
          { xMm: 11.43, zMm: 0, wMm: 2.5, dMm: 38.1, hMm: 2.4 },
          { xMm: 0, zMm: -11.0, wMm: 16.0, dMm: 16.0, hMm: 2.8, silkOutline: true },
        ],
        silkLabels: [
          { text: 'RST', xMm: -6.0, zMm: 17.0, sizeMm: 0.85 },
          { text: 'FLASH', xMm: 6.0, zMm: 17.0, sizeMm: 0.85 },
          { text: 'Wi-Fi 2.4G', xMm: 0, zMm: -21.8, sizeMm: 0.8 },
        ],
      });
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm);
      addSingleRowMalePins(15, -11.43, -17.78, 2.54, 'z');
      addSingleRowMalePins(15, 11.43, -17.78, 2.54, 'z');

      registerSubpart('esp12e_module', buildRfShield(15.6, 2.8, 16.2, 'ESP-12E', 'Wi-Fi'), 0, -10.0, 3.6);
      registerSubpart('cp2102_bridge', buildIcPackage({ w: 5.0, h: 0.95, d: 5.0, label: 'CP2102' }), 0, 11.2, 1.8);
      registerSubpart('ams1117_reg', buildIcPackage({ w: 6.0, h: 1.5, d: 3.5, label: '1117' }), -5.8, 11.2, 2.2);
      registerSubpart('q1_auto', buildSot23(), -4.5, 16.2, 1.7, 0, [3.0, 1.15, 2.2]);
      registerSubpart('q2_auto', buildSot23(), 4.5, 16.2, 1.7, 0, [3.0, 1.15, 2.2]);
      registerSubpart('diode_d1', buildSmd0603('diode', matBlackPlastic), 5.6, 7.6, 1.8, 0, [2.2, 1.0, 1.3]);
      registerSubpart('btn_rst', buildTactileBtn(matWhitePlastic, 0.82), -6.2, 20.0, 2.2);
      registerSubpart('btn_boot', buildTactileBtn(matWhitePlastic, 0.82), 6.2, 20.0, 2.2);
      registerSubpart('micro_usb', buildMicroUsb(), 0, 22.0, 3.4);
      registerSubpart('led_pwr', buildSmd0603('led', matLedBlue), 5.8, 11.2, 1.8, 0, [2.0, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -5.2, z: 3.5 },
        { key: 'smd_cap_2', kind: 'cap', x: 5.2, z: 3.5 },
        { key: 'smd_res_1', kind: 'res', x: -2.0, z: 4.5 },
        { key: 'smd_res_2', kind: 'res', x: 2.0, z: 4.5 },
      ]);
      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 15. Wemos D1 Mini (ESP8266EX · Compact 34×25.6mm · USB-C)
    // -----------------------------------------------------------------------
    case 'wemos_d1_mini': {
      addDetailedBoardPcb({
        w: 25.6,
        l: 34.2,
        radius: 1.4,
        baseColor: '#1d4ed8',
        traceLight: 'rgba(191, 219, 254, 0.3)',
        traceDark: 'rgba(30, 58, 138, 0.5)',
        edgeColor: '#1e3a8a',
        titleText: 'D1 mini',
        subText: 'ESP8266 · 4MB',
        titlePos: [-5.0, 7.2],
        viaCount: 28,
        traceCount: 24,
        headerPadRows: [
          { x0: -10.16, z0: -8.89, count: 8, pitch: 2.54, along: 'z' },
          { x0: 10.16, z0: -8.89, count: 8, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -10.16, zMm: -8.89, sizeMm: 1.8 }],
        shadowFootprints: [
          { xMm: -10.16, zMm: 0, wMm: 2.5, dMm: 20.4, hMm: 2.4 },
          { xMm: 10.16, zMm: 0, wMm: 2.5, dMm: 20.4, hMm: 2.4 },
          { xMm: 0, zMm: -4.2, wMm: 15.6, dMm: 15.6, hMm: 2.8, silkOutline: true },
        ],
        silkLabels: [
          { text: 'RST', xMm: -6.5, zMm: 12.6, sizeMm: 0.8 },
          { text: 'USB-C', xMm: 0, zMm: 12.2, sizeMm: 0.8 },
        ],
      });
      addSingleRowMalePins(8, -10.16, -8.89, 2.54, 'z');
      addSingleRowMalePins(8, 10.16, -8.89, 2.54, 'z');

      registerSubpart('esp12e_module', buildRfShield(15.6, 2.8, 15.6, 'ESP-12F', 'Wi-Fi'), 0, -4.5, 3.6);
      registerSubpart('usbc_port', buildUsbC(), 0, 14.8, 3.8);
      registerSubpart('btn_rst', buildTactileBtn(matWhitePlastic, 0.78), -7.6, 13.8, 2.2, Math.PI / 2);
      registerSubpart('ch340_usb', buildIcPackage({ w: 4.6, h: 0.9, d: 3.6, label: 'CH340C' }), 5.4, 8.6, 1.8);
      registerSubpart('ldo_reg', buildIcPackage({ w: 3.2, h: 0.9, d: 2.8, label: 'ME6211' }), -5.4, 8.6, 1.8);
      registerSubpart('diode_d1', buildSmd0603('diode', matBlackPlastic), 5.6, 12.8, 1.8, 0, [2.2, 1.0, 1.3]);
      registerSubpart('q1_auto', buildSot23(), -4.6, 5.4, 1.7, 0, [3.0, 1.15, 2.2]);
      registerSubpart('q2_auto', buildSot23(), 4.6, 5.4, 1.7, 0, [3.0, 1.15, 2.2]);
      registerSubpart('led_pwr', buildSmd0603('led', matLedBlue), -1.6, 5.4, 1.7, 0, [1.9, 0.85, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -2.2, z: 9.2 },
        { key: 'smd_cap_2', kind: 'cap', x: 1.6, z: 5.4 },
        { key: 'smd_res_1', kind: 'res', x: 2.2, z: 9.2 },
        { key: 'smd_res_2', kind: 'res', x: -5.4, z: 11.4 },
      ]);
      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 16. Seeed Studio XIAO ESP32-C3 (Thumb-sized 17.8×21mm · USB-C)
    // -----------------------------------------------------------------------
    case 'xiao_esp32c3': {
      addDetailedBoardPcb({
        w: 17.8,
        l: 21.0,
        radius: 1.2,
        baseColor: '#171717',
        traceLight: 'rgba(163, 163, 163, 0.25)',
        traceDark: 'rgba(10, 10, 10, 0.55)',
        edgeColor: '#0a0a0a',
        titleText: 'XIAO',
        subText: 'ESP32-C3',
        titlePos: [-3.5, 3.2],
        viaCount: 20,
        traceCount: 16,
        headerPadRows: [
          { x0: -7.62, z0: -7.62, count: 7, pitch: 2.54, along: 'z' },
          { x0: 7.62, z0: -7.62, count: 7, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -7.62, zMm: -7.62, sizeMm: 1.75 }],
        shadowFootprints: [
          { xMm: -7.62, zMm: 0, wMm: 2.5, dMm: 17.8, hMm: 2.4 },
          { xMm: 7.62, zMm: 0, wMm: 2.5, dMm: 17.8, hMm: 2.4 },
          { xMm: 0, zMm: 1.5, wMm: 11.2, dMm: 10.8, hMm: 2.0, silkOutline: true },
        ],
        silkLabels: [
          { text: 'B', xMm: -3.6, zMm: -4.2, sizeMm: 0.78 },
          { text: 'R', xMm: 3.6, zMm: -4.2, sizeMm: 0.78 },
        ],
      });
      addSingleRowMalePins(7, -7.62, -7.62, 2.54, 'z');
      addSingleRowMalePins(7, 7.62, -7.62, 2.54, 'z');

      registerSubpart('usbc_port', buildUsbC(), 0, -8.8, 3.8, Math.PI);
      registerSubpart('xiao_shield', buildRfShield(11.0, 2.0, 10.6, 'XIAO', 'ESP32C3'), 0, 2.6, 2.8);
      registerSubpart('btn_boot', buildTactileBtn(matWhitePlastic, 0.65), -3.6, -4.0, 1.8);
      registerSubpart('btn_rst', buildTactileBtn(matWhitePlastic, 0.65), 3.6, -4.0, 1.8);
      registerSubpart('led_pwr', buildSmd0603('led', matLedAmber), -3.8, -6.2, 1.6, 0, [1.8, 0.8, 1.0]);
      registerSubpart('led_act', buildSmd0603('led', matLedGreen), 3.8, -8.2, 1.6, 0, [1.8, 0.8, 1.0]);
      registerSubpart('ldo_reg', buildIcPackage({ w: 2.4, h: 0.8, d: 2.2, label: '3V3' }), -3.8, -8.2, 1.6);
      registerSubpart('xtal_40mhz', buildSmdCrystal(2.4, 0.75, 2.0), -3.2, 9.2, 1.6);
      const cerAnt = new THREE.Group();
      cerAnt.add(makeBox(3.4, 1.15, 1.6, matRedCeramic, 0, 0, 0, disposables));
      cerAnt.add(makeBox(0.55, 1.18, 1.64, matSilver, -1.5, 0, 0, disposables));
      cerAnt.add(makeBox(0.55, 1.18, 1.64, matSilver, 1.5, 0, 0, disposables));
      registerSubpart('ceramic_ant', cerAnt, 3.2, 9.2, 1.8);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: 3.8, z: -6.2 },
        { key: 'smd_cap_2', kind: 'cap', x: -1.2, z: -5.6 },
        { key: 'smd_res_1', kind: 'res', x: 0, z: -4.2 },
        { key: 'smd_res_2', kind: 'res', x: 1.2, z: -5.6 },
      ]);
      registerAllBoardPins('male');
      break;
    }

    // -----------------------------------------------------------------------
    // 17. Teensy 4.1 (ARM Cortex-M7 600MHz · MicroSD · 48 Pins)
    // -----------------------------------------------------------------------
    case 'teensy_41': {
      addDetailedBoardPcb({
        w: 18.0,
        l: 61.0,
        radius: 1.2,
        baseColor: '#14532d',
        traceLight: 'rgba(134, 239, 172, 0.28)',
        traceDark: 'rgba(5, 46, 22, 0.52)',
        edgeColor: '#052e16',
        titleText: 'Teensy 4.1',
        subText: '600MHz Cortex-M7',
        titlePos: [-4.5, 6.0],
        viaCount: 44,
        traceCount: 38,
        headerPadRows: [
          { x0: -7.62, z0: -29.21, count: 24, pitch: 2.54, along: 'z' },
          { x0: 7.62, z0: -29.21, count: 24, pitch: 2.54, along: 'z' },
        ],
        pin1Pads: [{ xMm: -7.62, zMm: -29.21, sizeMm: 1.75 }],
        shadowFootprints: [
          { xMm: -7.62, zMm: 0, wMm: 2.5, dMm: 60.5, hMm: 2.4 },
          { xMm: 7.62, zMm: 0, wMm: 2.5, dMm: 60.5, hMm: 2.4 },
          { xMm: 0, zMm: -5.5, wMm: 10.2, dMm: 10.2, hMm: 1.3, silkOutline: true },
        ],
        silkLabels: [
          { text: 'SD', xMm: 0, zMm: 22.0, sizeMm: 0.9 },
          { text: 'PGM', xMm: 0, zMm: 10.5, sizeMm: 0.82 },
        ],
      });
      addSingleRowMalePins(24, -7.62, -29.21, 2.54, 'z');
      addSingleRowMalePins(24, 7.62, -29.21, 2.54, 'z');

      registerSubpart('micro_usb', buildMicroUsb(), 0, -28.0, 3.4, Math.PI);
      registerSubpart(
        'imxrt1062_mcu',
        buildIcPackage({ w: 10.0, h: 1.3, d: 10.0, label: 'RT1062', subLabel: '600MHz' }),
        0,
        -5.5,
        2.2,
      );
      registerSubpart('flash_qspi', buildIcPackage({ w: 4.8, h: 0.95, d: 4.0, label: '8MB' }), 0, -16.2, 1.8);
      registerSubpart('ldo_reg', buildIcPackage({ w: 3.4, h: 0.9, d: 3.0, label: 'TLV757' }), -3.4, -20.0, 1.8);
      registerSubpart('inductor_1', buildInductor(2.6, 1.35, '4R7'), 3.4, -19.8, 2.2);
      registerSubpart('xtal_16mhz', buildSmdCrystal(3.0, 0.85, 2.4), -3.2, 7.6, 1.8);
      registerSubpart('xtal_32khz', buildSmdCrystal(2.4, 0.8, 1.6), 3.2, 7.6, 1.8);
      registerSubpart('btn_boot', buildTactileBtn(matWhitePlastic, 0.82), 0, 12.2, 2.2);

      const sdTeensy = new THREE.Group();
      sdTeensy.add(makeBox(11.8, 1.9, 13.8, matSilver, 0, 0, 0, disposables));
      sdTeensy.add(makeBox(9.6, 0.85, 2.0, matBlackPlastic, 0, 0.55, 6.8, disposables));
      registerSubpart('microsd_slot', sdTeensy, 0, 23.0, 2.8);

      registerSubpart('led_pwr', buildSmd0603('led', matLedAmber), -3.8, -22.5, 1.8, 0, [1.9, 0.9, 1.1]);
      placeSmdBank([
        { key: 'smd_cap_1', kind: 'cap', x: -3.5, z: 3.5 },
        { key: 'smd_cap_2', kind: 'cap', x: 3.5, z: 3.5 },
        { key: 'smd_res_1', kind: 'res', x: 3.5, z: -22.5 },
        { key: 'smd_res_2', kind: 'res', x: -3.5, z: -13.0 },
      ]);
      registerAllBoardPins('male');
      break;
    }

    default:
      break;
  }

  return {
    group,
    pinOffsets,
    pinNormals,
    subparts,
    ...(buttonPlungers.length > 0 ? { buttonPlungers } : {}),
    updateVisual: () => {},
    dispose: () => {
      disposables.forEach((d) => {
        if (!isSharedAsset(d)) d.dispose();
      });
    },
  };
}
