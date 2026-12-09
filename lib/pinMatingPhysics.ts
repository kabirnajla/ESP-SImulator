import { MCU_BOARD_PINOUTS } from './boardPinouts';
import {
  BREADBOARD_SOCKETS,
  COMPONENT_CATALOG,
  ESP32_BOARD_DIMS,
  ESP32_PINS,
  getComponentFootprintMm,
} from './esp32Pinout';
import { getGlbPins } from './glbCatalog';
import { BoardPose, ComponentType, PlacedComponent, WireEndpointRef } from './types';

// ---------------------------------------------------------------------------
// Realistic 2.54mm Pin-Header & Breadboard Contact Physics Constants
// ---------------------------------------------------------------------------

/** Minimum metal pin insertion depth into a 2.54mm female spring-clip socket to guarantee reliable electrical contact. */
export const MIN_ELECTRICAL_INSERTION_MM = 2.8;

/** Ideal seated pin insertion depth when auto-seating or snapping a male header into a female socket. */
export const TARGET_SEAT_INSERTION_MM = 4.4;

/** Maximum mechanical socket throat depth inside a standard 400-point breadboard or 8.5mm female header. */
export const MAX_SOCKET_DEPTH_MM = 6.6;

/** Horizontal alignment tolerance (mm) for 2.54mm male pins entering tapered female breadboard/header throats. */
export const PIN_ALIGN_TOLERANCE_MM = 0.95;

/** Dot-product threshold requiring opposing pin normals (dot < -0.88 => within ~28° of anti-parallel). */
const OPPOSING_NORMAL_DOT_MAX = -0.88;

/** Standard 2.54mm male header gold pin length from plastic insulator top to pyramidal tip (matches esp32Model.ts). */
const MALE_PIN_EXPOSED_LEN_MM = 5.9;

export interface Vec3Mm {
  x: number;
  y: number;
  z: number;
}

export interface Aabb3D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface LocalSolidBox extends Aabb3D {
  labelTh: string;
  labelEn: string;
}

export interface LocalPinFeature {
  pinKey: string;
  pinLabel: string;
  gender: 'male' | 'female';
  /** Base of exposed metal pin (for male) or socket mouth entry surface (for female). */
  base: Vec3Mm;
  /** Outward tip of metal pin (for male) or socket mouth entry surface (for female). */
  tip: Vec3Mm;
  /** Outward unit normal in local coordinates (usually +Y = {0,1,0}). */
  normal: Vec3Mm;
  /** Length of exposed male pin or usable depth of female socket. */
  lengthMm: number;
  /** Breadboard tie-strip busGroup (e.g. 'rowL_5') for intra-strip short-circuit detection. */
  busGroup?: string;
}

export interface WorldPinFeature {
  itemId: string;
  pinKey: string;
  pinLabel: string;
  gender: 'male' | 'female';
  base: Vec3Mm;
  tip: Vec3Mm;
  normal: Vec3Mm;
  lengthMm: number;
  busGroup?: string;
}

export interface WorldSolidBox extends Aabb3D {
  itemId: string;
  itemLabel: string;
  labelTh: string;
  labelEn: string;
}

export interface HardwarePhysicalProfile {
  itemId: string;
  itemLabel: string;
  isEsp32Main: boolean;
  compType?: ComponentType;
  widthMm: number;
  lengthMm: number;
  totalHeightMm: number;
  solidBoxes: LocalSolidBox[];
  pins: LocalPinFeature[];
}

export interface HardwareItemPose {
  itemId: string;
  itemLabel: string;
  isEsp32Main: boolean;
  comp?: PlacedComponent;
  boardPose?: BoardPose;
  xMm: number;
  yMm: number;
  zMm: number;
  rotXDeg: number;
  rotationDeg: number;
  rotZDeg: number;
}

export interface MatchedPinPair {
  movingPinKey: string;
  movingPinLabel: string;
  targetPinKey: string;
  targetPinLabel: string;
  targetBusGroup?: string;
  depthMm: number;
  xzErrorMm: number;
}

export type PinMatingStatus =
  | 'none'
  | 'overhead_clear'
  | 'seated'
  | 'partial_obstructed'
  | 'short_circuit_risk'
  | 'misaligned'
  | 'incompatible_gender';

export interface PinMatingReport {
  movingId: string;
  movingLabel: string;
  status: PinMatingStatus;
  targetId: string | null;
  targetLabel: string | null;
  matchedPinCount: number;
  totalMovingMalePins: number;
  matchedPairs: MatchedPinPair[];
  /** Current average insertion depth (mm) into female sockets. */
  insertionDepthMm: number;
  /** Maximum depth achievable at this XZ & rotation before a solid body blocks downward movement. */
  maxAchievableDepthMm: number;
  minRequiredDepthMm: number;
  /** True ONLY when status === 'seated' (aligned, unobstructed, depth >= 2.8mm, no bus short). */
  electricallyConnected: boolean;
  /** Physical minimum yMm allowed before a solid body part collides with the target or another component. */
  minAllowedYMm: number;
  /** Recommended yMm for full seated insertion (if mechanically achievable). */
  recommendedSeatYMm: number | null;
  /** Exact name of solid part or neighbor blocking full insertion. */
  blockingPartLabelTh?: string;
  blockingPartLabelEn?: string;
  /** Short-circuit details if two different pins of the same board land in the same breadboard strip. */
  shortedPinPairs?: Array<[string, string]>;
  summaryTh: string;
  summaryEn: string;
}

export interface DirectMatedConnection {
  from: WireEndpointRef;
  to: WireEndpointRef;
  movingId: string;
  targetId: string;
  depthMm: number;
}

export interface DirectMatingWarning {
  id: string;
  compId?: string;
  severity: 'error' | 'warning';
  messageTh: string;
  messageEn: string;
}

export interface AllDirectMatingResult {
  connections: DirectMatedConnection[];
  reports: Record<string, PinMatingReport>;
  warnings: DirectMatingWarning[];
}

export interface BestPlugInPoseResult {
  found: boolean;
  targetId: string | null;
  targetLabel: string | null;
  pose?: {
    xMm: number;
    yMm: number;
    zMm: number;
    rotXDeg: number;
    rotationDeg: number;
    rotZDeg: number;
    standVertical: boolean;
  };
  report?: PinMatingReport;
  reasonTh: string;
  reasonEn: string;
}

// ---------------------------------------------------------------------------
// Exact Euler YXZ Math (Matches layoutPhysics.ts & Workbench3D.tsx)
// ---------------------------------------------------------------------------

interface Mat3 {
  m00: number; m01: number; m02: number;
  m10: number; m11: number; m12: number;
  m20: number; m21: number; m22: number;
}

function buildEulerYxzMatrix(rotXDeg: number, rotYDeg: number, rotZDeg: number): Mat3 {
  const rx = (rotXDeg * Math.PI) / 180;
  const ry = (rotYDeg * Math.PI) / 180;
  const rz = (rotZDeg * Math.PI) / 180;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  return {
    m00: cy * cz + sy * sx * sz,
    m01: -cy * sz + sy * sx * cz,
    m02: sy * cx,
    m10: cx * sz,
    m11: cx * cz,
    m12: -sx,
    m20: -sy * cz + cy * sx * sz,
    m21: sy * sz + cy * sx * cz,
    m22: cy * cx,
  };
}

function rotateVec(m: Mat3, v: Vec3Mm): Vec3Mm {
  return {
    x: m.m00 * v.x + m.m01 * v.y + m.m02 * v.z,
    y: m.m10 * v.x + m.m11 * v.y + m.m12 * v.z,
    z: m.m20 * v.x + m.m21 * v.y + m.m22 * v.z,
  };
}

function computeGroundLiftY(
  widthMm: number,
  heightMm: number,
  lengthMm: number,
  m: Mat3,
): number {
  const hx = widthMm / 2;
  const hz = lengthMm / 2;
  let minY = Infinity;
  for (const lx of [-hx, hx]) {
    for (const ly of [0, heightMm]) {
      for (const lz of [-hz, hz]) {
        const wy = m.m10 * lx + m.m11 * ly + m.m12 * lz;
        if (wy < minY) minY = wy;
      }
    }
  }
  return -minY;
}

function transformBoxToWorld(
  box: LocalSolidBox,
  origin: Vec3Mm,
  m: Mat3,
  itemId: string,
  itemLabel: string,
): WorldSolidBox {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const lx of [box.minX, box.maxX]) {
    for (const ly of [box.minY, box.maxY]) {
      for (const lz of [box.minZ, box.maxZ]) {
        const wx = origin.x + m.m00 * lx + m.m01 * ly + m.m02 * lz;
        const wy = origin.y + m.m10 * lx + m.m11 * ly + m.m12 * lz;
        const wz = origin.z + m.m20 * lx + m.m21 * ly + m.m22 * lz;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy;
        if (wy > maxY) maxY = wy;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }
    }
  }
  return {
    minX, maxX, minY, maxY, minZ, maxZ,
    itemId,
    itemLabel,
    labelTh: box.labelTh,
    labelEn: box.labelEn,
  };
}

function aabbOverlapXZ(a: Aabb3D, b: Aabb3D, margin = 0): boolean {
  return (
    a.minX < b.maxX - margin &&
    a.maxX > b.minX + margin &&
    a.minZ < b.maxZ - margin &&
    a.maxZ > b.minZ + margin
  );
}

function aabbOverlap3D(a: Aabb3D, b: Aabb3D, eps = 0.15): boolean {
  return (
    a.minX < b.maxX - eps &&
    a.maxX > b.minX + eps &&
    a.minY < b.maxY - eps &&
    a.maxY > b.minY + eps &&
    a.minZ < b.maxZ - eps &&
    a.maxZ > b.minZ + eps
  );
}

function dot3(a: Vec3Mm, b: Vec3Mm): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

// ---------------------------------------------------------------------------
// Component Local Pin & Solid Body Geometry Profiles (Matching esp32Model.ts)
// ---------------------------------------------------------------------------

interface ComponentPinAnchorDef {
  pinKey: string;
  x: number;
  y: number;
  z: number;
  normal?: Vec3Mm;
  withHeader?: boolean;
}

const STANDARD_COMPONENT_PIN_ANCHORS: Partial<Record<ComponentType, ComponentPinAnchorDef[]>> = {
  led: [
    { pinKey: 'anode', x: -3.81, y: 1.4, z: 2.1 },
    { pinKey: 'cathode', x: 2.54, y: 1.4, z: 2.1 },
  ],
  button: [
    { pinKey: 'sig', x: -1.27, y: 1.6, z: 4.8 },
    { pinKey: 'gnd', x: 1.27, y: 1.6, z: 4.8 },
  ],
  potentiometer: [
    { pinKey: 'vcc', x: -2.54, y: 1.6, z: 9.4 },
    { pinKey: 'sig', x: 0, y: 1.6, z: 9.4 },
    { pinKey: 'gnd', x: 2.54, y: 1.6, z: 9.4 },
  ],
  dht22: [
    { pinKey: 'vcc', x: -2.54, y: 1.4, z: 10.4 },
    { pinKey: 'data', x: 0, y: 1.4, z: 10.4 },
    { pinKey: 'gnd', x: 2.54, y: 1.4, z: 10.4 },
  ],
  hcsr04: [
    { pinKey: 'vcc', x: -3.81, y: 1.6, z: 8.6 },
    { pinKey: 'trig', x: -1.27, y: 1.6, z: 8.6 },
    { pinKey: 'echo', x: 1.27, y: 1.6, z: 8.6 },
    { pinKey: 'gnd', x: 3.81, y: 1.6, z: 8.6 },
  ],
  servo: [
    { pinKey: 'gnd', x: -15.8, y: 1.6, z: -2.54 },
    { pinKey: 'vcc', x: -15.8, y: 1.6, z: 0 },
    { pinKey: 'sig', x: -15.8, y: 1.6, z: 2.54 },
  ],
  oled: [
    { pinKey: 'gnd', x: -3.81, y: 1.6, z: -11.4 },
    { pinKey: 'vcc', x: -1.27, y: 1.6, z: -11.4 },
    { pinKey: 'scl', x: 1.27, y: 1.6, z: -11.4 },
    { pinKey: 'sda', x: 3.81, y: 1.6, z: -11.4 },
  ],
  lcd1602: [
    { pinKey: 'gnd', x: -37.8, y: 1.8, z: -3.81 },
    { pinKey: 'vcc', x: -37.8, y: 1.8, z: -1.27 },
    { pinKey: 'sda', x: -37.8, y: 1.8, z: 1.27 },
    { pinKey: 'scl', x: -37.8, y: 1.8, z: 3.81 },
  ],
  buzzer: [
    { pinKey: 'sig', x: -1.27, y: 1.6, z: 5.6 },
    { pinKey: 'gnd', x: 1.27, y: 1.6, z: 5.6 },
  ],
  neopixel: [
    { pinKey: 'vcc', x: -2.54, y: 1.6, z: 11.4 },
    { pinKey: 'din', x: 0, y: 1.6, z: 11.4 },
    { pinKey: 'gnd', x: 2.54, y: 1.6, z: 11.4 },
  ],
  relay: [
    { pinKey: 'vcc', x: 19.6, y: 1.6, z: -2.54 },
    { pinKey: 'gnd', x: 19.6, y: 1.6, z: 0 },
    { pinKey: 'in', x: 19.6, y: 1.6, z: 2.54 },
  ],
  ldr: [
    { pinKey: 'vcc', x: -2.54, y: 1.6, z: 14.0 },
    { pinKey: 'gnd', x: 0, y: 1.6, z: 14.0 },
    { pinKey: 'ao', x: 2.54, y: 1.6, z: 14.0 },
  ],
  pir: [
    { pinKey: 'vcc', x: -2.54, y: 1.6, z: 10.6 },
    { pinKey: 'out', x: 0, y: 1.6, z: 10.6 },
    { pinKey: 'gnd', x: 2.54, y: 1.6, z: 10.6 },
  ],
  microsd: [
    { pinKey: 'vcc', x: -6.35, y: 1.6, z: 18.8 },
    { pinKey: 'gnd', x: -3.81, y: 1.6, z: 18.8 },
    { pinKey: 'miso', x: -1.27, y: 1.6, z: 18.8 },
    { pinKey: 'mosi', x: 1.27, y: 1.6, z: 18.8 },
    { pinKey: 'sck', x: 3.81, y: 1.6, z: 18.8 },
    { pinKey: 'cs', x: 6.35, y: 1.6, z: 18.8 },
  ],
  battery18650: [
    { pinKey: 'vcc', x: -2.54, y: 3.2, z: 38.4 },
    { pinKey: 'gnd', x: 2.54, y: 3.2, z: 38.4 },
  ],
  radar: [
    { pinKey: 'vcc', x: 3.2, y: 1.6, z: 7.2 },
    { pinKey: 'out', x: 5.74, y: 1.6, z: 7.2 },
    { pinKey: 'gnd', x: 8.28, y: 1.6, z: 7.2 },
  ],
  water_pump: [
    { pinKey: 'vcc', x: -2.54, y: 3.0, z: -14.8 },
    { pinKey: 'in', x: 0, y: 3.0, z: -14.8 },
    { pinKey: 'gnd', x: 2.54, y: 3.0, z: -14.8 },
  ],
  robot_arm: [
    { pinKey: 'vcc', x: -3.81, y: 3.2, z: -18.2 },
    { pinKey: 'base', x: -1.27, y: 3.2, z: -18.2 },
    { pinKey: 'grip', x: 1.27, y: 3.2, z: -18.2 },
    { pinKey: 'gnd', x: 3.81, y: 3.2, z: -18.2 },
  ],
  mosfet_driver: [
    { pinKey: 'sig', x: -8.5, y: 1.6, z: 6.8 },
    { pinKey: 'vcc', x: -5.96, y: 1.6, z: 6.8 },
    { pinKey: 'gnd', x: -3.42, y: 1.6, z: 6.8 },
  ],
  npn_transistor: [
    { pinKey: 'base', x: -3.81, y: 1.6, z: 7.2 },
    { pinKey: 'collector', x: -1.27, y: 1.6, z: 7.2 },
    { pinKey: 'vcc', x: 1.27, y: 1.6, z: 7.2 },
    { pinKey: 'gnd', x: 3.81, y: 1.6, z: 7.2 },
  ],
  motor_driver: [
    { pinKey: 'ena', x: -12.7, y: 1.6, z: 18.8 },
    { pinKey: 'in1', x: -10.16, y: 1.6, z: 18.8 },
    { pinKey: 'in2', x: -7.62, y: 1.6, z: 18.8 },
    { pinKey: 'in3', x: -5.08, y: 1.6, z: 18.8 },
    { pinKey: 'in4', x: -2.54, y: 1.6, z: 18.8 },
    { pinKey: 'enb', x: 0, y: 1.6, z: 18.8 },
  ],
  water_level_sensor: [
    { pinKey: 'vcc', x: -3.81, y: 1.6, z: -28.0 },
    { pinKey: 'ao', x: -1.27, y: 1.6, z: -28.0 },
    { pinKey: 'do', x: 1.27, y: 1.6, z: -28.0 },
    { pinKey: 'gnd', x: 3.81, y: 1.6, z: -28.0 },
  ],
  soil_moisture: [
    { pinKey: 'vcc', x: -2.54, y: 5.8, z: -44.0 },
    { pinKey: 'ao', x: 0, y: 5.8, z: -44.0 },
    { pinKey: 'gnd', x: 2.54, y: 5.8, z: -44.0 },
  ],
  ina219: [
    { pinKey: 'vcc', x: -5.08, y: 1.6, z: 8.8 },
    { pinKey: 'gnd', x: -2.54, y: 1.6, z: 8.8 },
    { pinKey: 'scl', x: 0, y: 1.6, z: 8.8 },
    { pinKey: 'sda', x: 2.54, y: 1.6, z: 8.8 },
  ],
  solar_panel: [
    { pinKey: 'vpos', x: -2.54, y: 5.0, z: -20.0 },
    { pinKey: 'sense', x: 0, y: 5.0, z: -20.0 },
    { pinKey: 'gnd', x: 2.54, y: 5.0, z: -20.0 },
  ],
  tp4056_charger: [
    { pinKey: 'in_pos', x: -7.62, y: 1.6, z: 6.8 },
    { pinKey: 'bat_pos', x: -2.54, y: 1.6, z: 6.8 },
    { pinKey: 'out_pos', x: 2.54, y: 1.6, z: 6.8 },
    { pinKey: 'gnd', x: 7.62, y: 1.6, z: 6.8 },
  ],
  buck_converter: [
    { pinKey: 'in_pos', x: -18.0, y: 1.6, z: -5.5 },
    { pinKey: 'gnd', x: -18.0, y: 1.6, z: 5.5 },
    { pinKey: 'out_pos', x: 18.0, y: 1.6, z: -5.5 },
  ],
  boost_converter: [
    { pinKey: 'in_pos', x: -15.0, y: 1.6, z: -5.0 },
    { pinKey: 'in_neg', x: -15.0, y: 1.6, z: 5.0 },
    { pinKey: 'out_pos', x: 15.0, y: 1.6, z: -5.0 },
    { pinKey: 'out_neg', x: 15.0, y: 1.6, z: 5.0 },
  ],
  level_shifter: [
    { pinKey: 'hv1', x: -5.4, y: 1.6, z: -5.2 },
    { pinKey: 'hv', x: 0.0, y: 1.6, z: -5.2 },
    { pinKey: 'hv2', x: 5.4, y: 1.6, z: -5.2 },
    { pinKey: 'lv1', x: -5.4, y: 1.6, z: 5.2 },
    { pinKey: 'lv', x: -1.8, y: 1.6, z: 5.2 },
    { pinKey: 'gnd', x: 1.8, y: 1.6, z: 5.2 },
    { pinKey: 'lv2', x: 5.4, y: 1.6, z: 5.2 },
  ],
  capacitor_module: [
    { pinKey: 'vcc', x: -9.5, y: 1.6, z: -4.2 },
    { pinKey: 'gnd', x: -9.5, y: 1.6, z: 4.2 },
    { pinKey: 'load_pos', x: 9.5, y: 1.6, z: -4.2 },
    { pinKey: 'load_neg', x: 9.5, y: 1.6, z: 4.2 },
  ],
  dc_fan: [
    { pinKey: 'vcc', x: -3.2, y: 2.8, z: 18.2 },
    { pinKey: 'in', x: 0.0, y: 2.8, z: 18.2 },
    { pinKey: 'gnd', x: 3.2, y: 2.8, z: 18.2 },
  ],
  mq2_gas: [
    { pinKey: 'vcc', x: 13.8, y: 1.6, z: -4.5 },
    { pinKey: 'gnd', x: 13.8, y: 1.6, z: -1.5 },
    { pinKey: 'do', x: 13.8, y: 1.6, z: 1.5 },
    { pinKey: 'ao', x: 13.8, y: 1.6, z: 4.5 },
  ],
};

function makeEsp32MainProfile(): HardwarePhysicalProfile {
  const hw = ESP32_BOARD_DIMS.widthMm / 2;
  const hl = ESP32_BOARD_DIMS.lengthMm / 2;
  const solidBoxes: LocalSolidBox[] = [
    {
      labelTh: 'แผ่น PCB ESP32',
      labelEn: 'ESP32 PCB Substrate',
      minX: -hw, maxX: hw, minY: 0, maxY: 1.6, minZ: -hl, maxZ: hl,
    },
    {
      labelTh: 'ฝาครอบโลหะ WROOM-32',
      labelEn: 'ESP-WROOM-32 RF Shield',
      minX: -9.0, maxX: 9.0, minY: 1.6, maxY: 4.8, minZ: -25.0, maxZ: 0.7,
    },
    {
      labelTh: 'พอร์ต USB-C',
      labelEn: 'USB-C Receptacle',
      minX: -4.5, maxX: 4.5, minY: 1.6, maxY: 4.9, minZ: 19.0, maxZ: 26.0,
    },
    {
      labelTh: 'ฐานพลาสติกขา Header ซ้าย',
      labelEn: 'Left Header Insulator',
      minX: -14.0, maxX: -11.4, minY: 1.6, maxY: 4.1, minZ: -20.1, maxZ: 18.0,
    },
    {
      labelTh: 'ฐานพลาสติกขา Header ขวา',
      labelEn: 'Right Header Insulator',
      minX: 11.4, maxX: 14.0, minY: 1.6, maxY: 4.1, minZ: -20.1, maxZ: 18.0,
    },
  ];

  const pins: LocalPinFeature[] = ESP32_PINS.map((p) => ({
    pinKey: p.label === 'GND' ? (p.side === 'left' ? 'GND_L' : 'GND_R') : p.label,
    pinLabel: p.label,
    gender: 'male',
    base: { x: p.xMm, y: 4.1, z: p.zMm },
    tip: { x: p.xMm, y: 10.2, z: p.zMm },
    normal: { x: 0, y: 1, z: 0 },
    lengthMm: 6.1,
  }));

  return {
    itemId: '__esp32__',
    itemLabel: 'ESP32 DevKit V1',
    isEsp32Main: true,
    widthMm: ESP32_BOARD_DIMS.widthMm,
    lengthMm: ESP32_BOARD_DIMS.lengthMm,
    totalHeightMm: ESP32_BOARD_DIMS.totalHeightMm,
    solidBoxes,
    pins,
  };
}

function makeMcuComponentProfile(comp: PlacedComponent): HardwarePhysicalProfile {
  const fp = getComponentFootprintMm(comp);
  const hw = fp.width / 2;
  const hl = fp.length / 2;
  const specs =
    comp.type in MCU_BOARD_PINOUTS
      ? MCU_BOARD_PINOUTS[comp.type as keyof typeof MCU_BOARD_PINOUTS]
      : [];

  const solidBoxes: LocalSolidBox[] = [
    {
      labelTh: `แผ่น PCB ${comp.label}`,
      labelEn: `${comp.label} PCB`,
      minX: -hw, maxX: hw, minY: 0, maxY: 1.6, minZ: -hl, maxZ: hl,
    },
  ];

  const isFemaleBoard = comp.type === 'arduino_uno' || comp.type === 'arduino_mega';
  if (comp.type === 'rpi_5' || comp.type === 'rpi_4b') {
    // Tall Ethernet + Dual USB-A metal cages on the +X edge (height ~16.5mm, taller than 10.0mm GPIO pins!)
    solidBoxes.push(
      {
        labelTh: 'พอร์ต Ethernet & USB-A สูง',
        labelEn: 'Tall Ethernet & USB-A Ports',
        minX: 21.0, maxX: hw, minY: 1.6, maxY: 16.5, minZ: -26.0, maxZ: 26.0,
      },
      {
        labelTh: 'ฐานพลาสติก GPIO 40 ขา',
        labelEn: '40-Pin Header Base',
        minX: -35.0, maxX: 15.0, minY: 1.6, maxY: 4.1, minZ: -27.2, maxZ: -21.8,
      },
    );
  } else if (comp.type === 'arduino_uno' || comp.type === 'arduino_mega') {
    const usbX = comp.type === 'arduino_mega' ? -hw : -hw;
    solidBoxes.push(
      {
        labelTh: 'พอร์ต USB-B และแจ็คไฟ DC',
        labelEn: 'USB-B & DC Barrel Jack',
        minX: usbX, maxX: usbX + 16.5, minY: 1.6, maxY: 12.6, minZ: -hl + 3, maxZ: hl - 3,
      },
      {
        labelTh: 'รางเสียบตัวเมีย (Female Headers)',
        labelEn: 'Female Header Banks',
        minX: -hw + 8, maxX: hw - 1, minY: 1.6, maxY: 9.8, minZ: -hl + 1, maxZ: hl - 1,
      },
    );
  } else if (comp.type === 'esp32_cam') {
    // OV2640 camera module lens + SD cage sit on the same face (~7.8mm tall vs 10.0mm pin tip -> only 2.2mm clearance if over board!)
    solidBoxes.push({
      labelTh: 'โมดูลกล้อง OV2640 + ช่อง MicroSD',
      labelEn: 'OV2640 Camera Module & MicroSD Slot',
      minX: -9.5, maxX: 9.5, minY: 1.6, maxY: 8.2, minZ: -16.0, maxZ: 14.0,
    });
  } else {
    // Low-profile SMD/RF shield/USB-C on breadboard-friendly MCUs (Nano, Pico W, ESP32-S3/C3/C6, NodeMCU, Wemos, XIAO, Teensy, Blue Pill)
    solidBoxes.push({
      labelTh: `ชิปและพอร์ต USB ของ ${comp.label}`,
      labelEn: `${comp.label} MCU & USB Housing`,
      minX: -Math.max(3, hw - 2.6),
      maxX: Math.max(3, hw - 2.6),
      minY: 1.6,
      maxY: 4.9,
      minZ: -Math.max(4, hl - 1.5),
      maxZ: Math.max(4, hl - 1.5),
    });
  }

  const pins: LocalPinFeature[] = specs.map((p) => {
    const isIcsp = p.key.startsWith('icsp');
    const isFemale = isFemaleBoard && !isIcsp;
    const isEdgePad = comp.type === 'microbit_v2';
    if (isEdgePad) {
      return {
        pinKey: p.key,
        pinLabel: p.label,
        gender: 'female',
        base: { x: p.xMm, y: p.yMm, z: p.zMm },
        tip: { x: p.xMm, y: p.yMm, z: p.zMm },
        normal: { x: 0, y: 1, z: 0 },
        lengthMm: 0.5,
      };
    }
    if (isFemale) {
      return {
        pinKey: p.key,
        pinLabel: p.label,
        gender: 'female',
        base: { x: p.xMm, y: p.yMm, z: p.zMm },
        tip: { x: p.xMm, y: p.yMm, z: p.zMm },
        normal: { x: 0, y: 1, z: 0 },
        lengthMm: MAX_SOCKET_DEPTH_MM,
      };
    }
    return {
      pinKey: p.key,
      pinLabel: p.label,
      gender: 'male',
      base: { x: p.xMm, y: p.yMm, z: p.zMm },
      tip: { x: p.xMm, y: p.yMm + MALE_PIN_EXPOSED_LEN_MM, z: p.zMm },
      normal: { x: 0, y: 1, z: 0 },
      lengthMm: MALE_PIN_EXPOSED_LEN_MM,
    };
  });

  return {
    itemId: comp.id,
    itemLabel: comp.label,
    isEsp32Main: false,
    compType: comp.type,
    widthMm: fp.width,
    lengthMm: fp.length,
    totalHeightMm: fp.height,
    solidBoxes,
    pins,
  };
}

function makeStandardComponentProfile(comp: PlacedComponent): HardwarePhysicalProfile {
  const fp = getComponentFootprintMm(comp);
  const hw = fp.width / 2;
  const hl = fp.length / 2;

  if (comp.type === 'breadboard') {
    const solidBoxes: LocalSolidBox[] = [
      {
        labelTh: 'ตัวบอร์ด Breadboard 400 จุด',
        labelEn: '400-Point Breadboard Body',
        minX: -27.25, maxX: 27.25, minY: 0, maxY: 8.21, minZ: -41.0, maxZ: 41.0,
      },
    ];
    const pins: LocalPinFeature[] = BREADBOARD_SOCKETS.map((s) => ({
      pinKey: s.key,
      pinLabel: s.label,
      gender: 'female',
      base: { x: s.xMm, y: 8.21, z: s.zMm },
      tip: { x: s.xMm, y: 8.21, z: s.zMm },
      normal: { x: 0, y: 1, z: 0 },
      lengthMm: MAX_SOCKET_DEPTH_MM,
      busGroup: s.busGroup,
    }));
    return {
      itemId: comp.id,
      itemLabel: comp.label,
      isEsp32Main: false,
      compType: comp.type,
      widthMm: fp.width,
      lengthMm: fp.length,
      totalHeightMm: fp.height,
      solidBoxes,
      pins,
    };
  }

  if (comp.type === 'cad_glb') {
    const glbPins = comp.cadAssetId ? getGlbPins(comp.cadAssetId) : [];
    const solidBoxes: LocalSolidBox[] = [
      {
        labelTh: `ตัวชิ้นส่วน ${comp.label}`,
        labelEn: `${comp.label} Body`,
        minX: -hw, maxX: hw, minY: 0, maxY: fp.height, minZ: -hl, maxZ: hl,
      },
    ];
    const pins: LocalPinFeature[] = glbPins.map((gp) => ({
      pinKey: gp.key,
      pinLabel: gp.label,
      gender: 'male',
      base: { x: gp.xMm, y: gp.yMm, z: gp.zMm },
      tip: { x: gp.xMm, y: gp.yMm + MALE_PIN_EXPOSED_LEN_MM, z: gp.zMm },
      normal: { x: 0, y: 1, z: 0 },
      lengthMm: MALE_PIN_EXPOSED_LEN_MM,
    }));
    return {
      itemId: comp.id,
      itemLabel: comp.label,
      isEsp32Main: false,
      compType: comp.type,
      widthMm: fp.width,
      lengthMm: fp.length,
      totalHeightMm: fp.height,
      solidBoxes,
      pins,
    };
  }

  const catalogSpec = COMPONENT_CATALOG[comp.type];
  const pinLabelByKey = new Map((catalogSpec?.pins ?? []).map((p) => [p.key, p.label]));
  const anchors = STANDARD_COMPONENT_PIN_ANCHORS[comp.type] ?? [];

  const pins: LocalPinFeature[] = anchors.map((a) => {
    const n = a.normal ?? { x: 0, y: 1, z: 0 };
    const base = { x: a.x + n.x * 2.5, y: a.y + n.y * 2.5, z: a.z + n.z * 2.5 };
    const tip = {
      x: base.x + n.x * MALE_PIN_EXPOSED_LEN_MM,
      y: base.y + n.y * MALE_PIN_EXPOSED_LEN_MM,
      z: base.z + n.z * MALE_PIN_EXPOSED_LEN_MM,
    };
    return {
      pinKey: a.pinKey,
      pinLabel: pinLabelByKey.get(a.pinKey) ?? a.pinKey.toUpperCase(),
      gender: 'male',
      base,
      tip,
      normal: n,
      lengthMm: MALE_PIN_EXPOSED_LEN_MM,
    };
  });

  // Realistic sub-box breakdown separating PCB substrate from tall protruding parts!
  const solidBoxes: LocalSolidBox[] = [];
  switch (comp.type) {
    case 'led':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB หลอด LED', labelEn: 'LED Carrier PCB', minX: -5.4, maxX: 5.4, minY: 0, maxY: 1.4, minZ: -3.8, maxZ: 3.8 },
        { labelTh: 'โดมหลอด LED 5mm', labelEn: '5mm LED Epoxy Dome', minX: -2.4, maxX: 3.6, minY: 1.4, maxY: 11.7, minZ: -3.5, maxZ: 2.5 },
      );
      break;
    case 'button':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB ปุ่มกด', labelEn: 'Button PCB', minX: -6.2, maxX: 6.2, minY: 0, maxY: 1.6, minZ: -6.2, maxZ: 6.2 },
        { labelTh: 'ตัวปุ่มกด Tactile', labelEn: 'Tactile Button Cap', minX: -3.5, maxX: 3.5, minY: 1.6, maxY: 6.2, minZ: -4.5, maxZ: 2.5 },
      );
      break;
    case 'oled':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB จอ OLED', labelEn: 'OLED PCB', minX: -13.7, maxX: 13.7, minY: 0, maxY: 1.6, minZ: -13.7, maxZ: 13.7 },
        { labelTh: 'กระจกหน้าจอ OLED', labelEn: 'OLED Glass Panel', minX: -12.8, maxX: 12.8, minY: 1.6, maxY: 4.5, minZ: -7.5, maxZ: 11.5 },
      );
      break;
    case 'dht22':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB DHT22', labelEn: 'DHT22 PCB', minX: -8.0, maxX: 8.0, minY: 0, maxY: 1.4, minZ: -12.2, maxZ: 12.2 },
        { labelTh: 'ตัวเรือนเซนเซอร์ DHT22', labelEn: 'DHT22 Housing', minX: -7.6, maxX: 7.6, minY: 1.4, maxY: 7.8, minZ: -11.5, maxZ: 6.5 },
      );
      break;
    case 'hcsr04':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB HC-SR04', labelEn: 'HC-SR04 PCB', minX: -22.7, maxX: 22.7, minY: 0, maxY: 1.6, minZ: -10.2, maxZ: 10.2 },
        { labelTh: 'กระบอกหัววัดอัลตราโซนิก', labelEn: 'Ultrasonic Transducer Cans', minX: -21.0, maxX: 21.0, minY: 1.6, maxY: 15.0, minZ: -8.5, maxZ: 6.5 },
      );
      break;
    case 'potentiometer':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB วอลุ่ม', labelEn: 'Potentiometer PCB', minX: -10.2, maxX: 10.2, minY: 0, maxY: 1.6, minZ: -11.2, maxZ: 11.2 },
        { labelTh: 'ลูกบิดหมุน Potentiometer', labelEn: 'Rotary Potentiometer Knob', minX: -8.5, maxX: 8.5, minY: 1.6, maxY: 22.0, minZ: -9.5, maxZ: 6.5 },
      );
      break;
    case 'pir':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB PIR', labelEn: 'PIR PCB', minX: -16.2, maxX: 16.2, minY: 0, maxY: 1.6, minZ: -12.2, maxZ: 12.2 },
        { labelTh: 'โดมเลนส์ Fresnel PIR', labelEn: 'PIR Fresnel Dome', minX: -11.8, maxX: 11.8, minY: 1.6, maxY: 25.0, minZ: -11.8, maxZ: 8.5 },
      );
      break;
    case 'relay':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB รีเลย์', labelEn: 'Relay PCB', minX: -21.7, maxX: 21.7, minY: 0, maxY: 1.6, minZ: -8.7, maxZ: 8.7 },
        { labelTh: 'กล่องรีเลย์ 5V สีฟ้า', labelEn: '5V Relay Cube Housing', minX: -14.0, maxX: 14.5, minY: 1.6, maxY: 18.0, minZ: -7.8, maxZ: 7.8 },
      );
      break;
    case 'buzzer':
      solidBoxes.push(
        { labelTh: 'แผ่น PCB Buzzer', labelEn: 'Buzzer PCB', minX: -6.5, maxX: 6.5, minY: 0, maxY: 1.6, minZ: -6.5, maxZ: 6.5 },
        { labelTh: 'ตัวลำโพงทรงกระบอก Buzzer', labelEn: 'Piezo Buzzer Cylinder', minX: -6.0, maxX: 6.0, minY: 1.6, maxY: 9.8, minZ: -6.0, maxZ: 3.5 },
      );
      break;
    case 'neopixel':
    case 'ldr':
    case 'microsd':
    case 'radar':
    case 'ina219':
    case 'tp4056_charger':
    case 'level_shifter':
    case 'water_level_sensor':
      solidBoxes.push(
        { labelTh: `แผ่น PCB ${comp.label}`, labelEn: `${comp.label} PCB`, minX: -hw, maxX: hw, minY: 0, maxY: 1.6, minZ: -hl, maxZ: hl },
        { labelTh: `ตัวเรือน ${comp.label}`, labelEn: `${comp.label} Body`, minX: -hw * 0.85, maxX: hw * 0.85, minY: 1.6, maxY: Math.min(5.2, fp.height), minZ: -hl * 0.78, maxZ: hl * 0.78 },
      );
      break;
    default:
      solidBoxes.push({
        labelTh: `ตัวอุปกรณ์ ${comp.label}`,
        labelEn: `${comp.label} Body`,
        minX: -hw, maxX: hw, minY: 0, maxY: fp.height, minZ: -hl, maxZ: hl,
      });
      break;
  }

  return {
    itemId: comp.id,
    itemLabel: comp.label,
    isEsp32Main: false,
    compType: comp.type,
    widthMm: fp.width,
    lengthMm: fp.length,
    totalHeightMm: fp.height,
    solidBoxes,
    pins,
  };
}

export function getHardwarePhysicalProfile(item: HardwareItemPose): HardwarePhysicalProfile {
  if (item.isEsp32Main) return makeEsp32MainProfile();
  if (!item.comp) return makeEsp32MainProfile();
  if (item.comp.type in MCU_BOARD_PINOUTS) return makeMcuComponentProfile(item.comp);
  return makeStandardComponentProfile(item.comp);
}

// ---------------------------------------------------------------------------
// World-Space Pose Conversion
// ---------------------------------------------------------------------------

export function buildHardwareItemPoseFromBoard(boardPose: BoardPose): HardwareItemPose {
  return {
    itemId: '__esp32__',
    itemLabel: 'ESP32 DevKit V1',
    isEsp32Main: true,
    boardPose,
    xMm: boardPose.xMm,
    yMm: Math.max(0, boardPose.yMm ?? 0),
    zMm: boardPose.zMm,
    rotXDeg: typeof boardPose.rotXDeg === 'number' ? boardPose.rotXDeg : boardPose.standVertical ? 90 : 0,
    rotationDeg: boardPose.rotationDeg,
    rotZDeg: typeof boardPose.rotZDeg === 'number' ? boardPose.rotZDeg : 0,
  };
}

export function buildHardwareItemPoseFromComponent(comp: PlacedComponent): HardwareItemPose {
  return {
    itemId: comp.id,
    itemLabel: comp.label,
    isEsp32Main: false,
    comp,
    xMm: comp.xMm,
    yMm: Math.max(0, comp.yMm ?? 0),
    zMm: comp.zMm,
    rotXDeg: typeof comp.rotXDeg === 'number' ? comp.rotXDeg : comp.standVertical ? 90 : 0,
    rotationDeg: comp.rotationDeg,
    rotZDeg: typeof comp.rotZDeg === 'number' ? comp.rotZDeg : 0,
  };
}

export interface TransformedHardwareState {
  pose: HardwareItemPose;
  profile: HardwarePhysicalProfile;
  origin: Vec3Mm;
  groundLiftY: number;
  solidBoxes: WorldSolidBox[];
  pins: WorldPinFeature[];
  overallBounds: Aabb3D;
  bodyBounds: Aabb3D;
}

export function transformHardwareToWorld(item: HardwareItemPose): TransformedHardwareState {
  const profile = getHardwarePhysicalProfile(item);
  const mat = buildEulerYxzMatrix(item.rotXDeg, item.rotationDeg, item.rotZDeg);
  const groundLiftY = computeGroundLiftY(
    profile.widthMm,
    profile.totalHeightMm,
    profile.lengthMm,
    mat,
  );
  const origin: Vec3Mm = {
    x: item.xMm,
    y: groundLiftY + Math.max(0, item.yMm),
    z: item.zMm,
  };

  const solidBoxes = profile.solidBoxes.map((b) =>
    transformBoxToWorld(b, origin, mat, item.itemId, item.itemLabel),
  );

  const pins: WorldPinFeature[] = profile.pins.map((p) => {
    const rb = rotateVec(mat, p.base);
    const rt = rotateVec(mat, p.tip);
    const rn = rotateVec(mat, p.normal);
    const nLen = Math.hypot(rn.x, rn.y, rn.z) || 1;
    return {
      itemId: item.itemId,
      pinKey: p.pinKey,
      pinLabel: p.pinLabel,
      gender: p.gender,
      base: { x: origin.x + rb.x, y: origin.y + rb.y, z: origin.z + rb.z },
      tip: { x: origin.x + rt.x, y: origin.y + rt.y, z: origin.z + rt.z },
      normal: { x: rn.x / nLen, y: rn.y / nLen, z: rn.z / nLen },
      lengthMm: p.lengthMm,
      busGroup: p.busGroup,
    };
  });

  const bodyBounds: Aabb3D = {
    minX: Infinity, maxX: -Infinity,
    minY: Infinity, maxY: -Infinity,
    minZ: Infinity, maxZ: -Infinity,
  };
  for (const b of solidBoxes) {
    if (b.minX < bodyBounds.minX) bodyBounds.minX = b.minX;
    if (b.maxX > bodyBounds.maxX) bodyBounds.maxX = b.maxX;
    if (b.minY < bodyBounds.minY) bodyBounds.minY = b.minY;
    if (b.maxY > bodyBounds.maxY) bodyBounds.maxY = b.maxY;
    if (b.minZ < bodyBounds.minZ) bodyBounds.minZ = b.minZ;
    if (b.maxZ > bodyBounds.maxZ) bodyBounds.maxZ = b.maxZ;
  }
  if (!Number.isFinite(bodyBounds.minX)) {
    bodyBounds.minX = item.xMm - profile.widthMm / 2;
    bodyBounds.maxX = item.xMm + profile.widthMm / 2;
    bodyBounds.minY = item.yMm;
    bodyBounds.maxY = item.yMm + profile.totalHeightMm;
    bodyBounds.minZ = item.zMm - profile.lengthMm / 2;
    bodyBounds.maxZ = item.zMm + profile.lengthMm / 2;
  }

  const overallBounds: Aabb3D = { ...bodyBounds };
  for (const p of pins) {
    for (const pt of [p.base, p.tip]) {
      if (pt.x < overallBounds.minX) overallBounds.minX = pt.x;
      if (pt.x > overallBounds.maxX) overallBounds.maxX = pt.x;
      if (pt.y < overallBounds.minY) overallBounds.minY = pt.y;
      if (pt.y > overallBounds.maxY) overallBounds.maxY = pt.y;
      if (pt.z < overallBounds.minZ) overallBounds.minZ = pt.z;
      if (pt.z > overallBounds.maxZ) overallBounds.maxZ = pt.z;
    }
  }

  return {
    pose: item,
    profile,
    origin,
    groundLiftY,
    solidBoxes,
    pins,
    overallBounds,
    bodyBounds,
  };
}

/**
 * Checks whether a moving item has downward-pointing male pins (e.g. flipped 180°).
 */
export function hasDownwardMalePins(state: TransformedHardwareState): boolean {
  return state.pins.some((p) => p.gender === 'male' && p.normal.y < -0.75);
}

/**
 * Checks whether a target item has upward-facing female sockets (e.g. 400pt breadboard or Arduino Uno/Mega).
 */
export function hasUpwardFemaleSockets(state: TransformedHardwareState): boolean {
  return state.pins.some((p) => p.gender === 'female' && p.normal.y > 0.75 && p.lengthMm >= 2.5);
}

// ---------------------------------------------------------------------------
// Core Pin-Mating, Insertion-Depth & Body-Obstruction Analyzer
// ---------------------------------------------------------------------------

/**
 * Computes the physical minimum `yMm` allowed for `moving` before any of its solid body boxes
 * collides with any solid box of `allOthers` (including the target breadboard AND any component
 * already sitting on or near the breadboard).
 */
export function computeSolidBodyStopYMm(
  moving: TransformedHardwareState,
  allOthers: TransformedHardwareState[],
): {
  minAllowedYMm: number;
  blockingBox: WorldSolidBox | null;
  movingBox: WorldSolidBox | null;
} {
  let minAllowedYMm = 0;
  let blockingBox: WorldSolidBox | null = null;
  let movingBox: WorldSolidBox | null = null;

  for (const other of allOthers) {
    if (other.pose.itemId === moving.pose.itemId) continue;
    if (!aabbOverlapXZ(moving.bodyBounds, other.bodyBounds, 0.25)) continue;

    for (const mb of moving.solidBoxes) {
      for (const ob of other.solidBoxes) {
        if (!aabbOverlapXZ(mb, ob, 0.25)) continue;
        // Relative to current moving.pose.yMm:
        // At y = yCandidate, mb.minY(yCandidate) = mb.minY - moving.pose.yMm + yCandidate.
        // To stay above ob.maxY: mb.minY - moving.pose.yMm + yCandidate >= ob.maxY
        // => yCandidate >= ob.maxY - (mb.minY - moving.pose.yMm)
        const baseLocalBottomY = mb.minY - moving.pose.yMm;
        const requiredY = ob.maxY - baseLocalBottomY;
        if (requiredY > minAllowedYMm) {
          minAllowedYMm = requiredY;
          blockingBox = ob;
          movingBox = mb;
        }
      }
    }
  }

  return {
    minAllowedYMm: Math.max(0, Number(minAllowedYMm.toFixed(2))),
    blockingBox,
    movingBox,
  };
}

/**
 * Evaluates full 3D mechanical & electrical pin mating for one moving item against all other items.
 */
export function evaluatePinMatingForItem(
  movingPose: HardwareItemPose,
  otherPoses: HardwareItemPose[],
): PinMatingReport {
  const moving = transformHardwareToWorld(movingPose);
  const others = otherPoses
    .filter((o) => o.itemId !== movingPose.itemId)
    .map((o) => transformHardwareToWorld(o));

  const movingMaleDown = moving.pins.filter((p) => p.gender === 'male' && p.normal.y < -0.75);
  const movingFemaleDown = moving.pins.filter((p) => p.gender === 'female' && p.normal.y < -0.75);

  const emptyReport = (
    status: PinMatingStatus,
    summaryTh: string,
    summaryEn: string,
    extra?: Partial<PinMatingReport>,
  ): PinMatingReport => ({
    movingId: movingPose.itemId,
    movingLabel: movingPose.itemLabel,
    status,
    targetId: null,
    targetLabel: null,
    matchedPinCount: 0,
    totalMovingMalePins: movingMaleDown.length,
    matchedPairs: [],
    insertionDepthMm: 0,
    maxAchievableDepthMm: 0,
    minRequiredDepthMm: MIN_ELECTRICAL_INSERTION_MM,
    electricallyConnected: false,
    minAllowedYMm: 0,
    recommendedSeatYMm: null,
    summaryTh,
    summaryEn,
    ...extra,
  });

  // Identify any obstacle horizontally underneath moving's overall footprint
  const xzUnder = others.filter((o) => aabbOverlapXZ(moving.overallBounds, o.overallBounds, 0.2));
  if (xzUnder.length === 0) {
    return emptyReport('none', 'ไม่ได้อยู่เหนือช่องเสียบของอุปกรณ์อื่น', 'Not positioned over another socketed board');
  }

  // Pick best target directly underneath (prefer upward female-socket targets first)
  const femaleTargets = xzUnder.filter((o) => hasUpwardFemaleSockets(o));
  const bestTarget =
    femaleTargets.sort((a, b) => b.bodyBounds.maxY - a.bodyBounds.maxY)[0] ??
    xzUnder.sort((a, b) => b.bodyBounds.maxY - a.bodyBounds.maxY)[0];

  const stopInfo = computeSolidBodyStopYMm(moving, others);

  // Check if moving item clears ALL obstacles underneath vertically (free overhead flight!)
  const lowestMovingY = moving.overallBounds.minY;
  const highestUnderY = Math.max(...xzUnder.map((o) => o.overallBounds.maxY));
  const verticalClearanceMm = Number((lowestMovingY - highestUnderY).toFixed(2));

  // If no downward male pins, check for female-on-female or male-on-male incompatibility when close
  if (movingMaleDown.length === 0) {
    if (verticalClearanceMm > 0.35) {
      return emptyReport(
        'overhead_clear',
        `ลอยเหนือ ${bestTarget.pose.itemLabel} (+${verticalClearanceMm.toFixed(1)} มม.) — ลากผ่านได้อิสระ`,
        `Clear overhead above ${bestTarget.pose.itemLabel} (+${verticalClearanceMm.toFixed(1)}mm)`,
        { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
      );
    }
    if (movingFemaleDown.length > 0 && hasUpwardFemaleSockets(bestTarget)) {
      return emptyReport(
        'incompatible_gender',
        `เสียบไม่ได้ — รูตัวเมียชนรูตัวเมีย (${movingPose.itemLabel} ↔ ${bestTarget.pose.itemLabel})`,
        `Incompatible: female sockets cannot plug directly into female sockets`,
        { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
      );
    }
    return emptyReport(
      'none',
      `วางเหนือ ${bestTarget.pose.itemLabel}`,
      `Positioned above ${bestTarget.pose.itemLabel}`,
      { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
    );
  }

  // Moving item HAS downward male pins! Check if target has upward female sockets
  if (!hasUpwardFemaleSockets(bestTarget)) {
    const targetHasMaleUp = bestTarget.pins.some((p) => p.gender === 'male' && p.normal.y > 0.75);
    if (verticalClearanceMm > 0.35) {
      return emptyReport(
        'overhead_clear',
        `ลอยเหนือ ${bestTarget.pose.itemLabel} (+${verticalClearanceMm.toFixed(1)} มม.) — ลากผ่านได้อิสระ`,
        `Clear overhead above ${bestTarget.pose.itemLabel} (+${verticalClearanceMm.toFixed(1)}mm)`,
        { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
      );
    }
    if (targetHasMaleUp) {
      return emptyReport(
        'incompatible_gender',
        `เสียบไม่ได้ — ขาตัวผู้ชนขาตัวผู้ (${bestTarget.pose.itemLabel} ไม่มีรูตัวเมีย)`,
        `Incompatible: male pins hitting male pins on ${bestTarget.pose.itemLabel}`,
        { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
      );
    }
    return emptyReport(
      'incompatible_gender',
      `เสียบไม่ได้ — ${bestTarget.pose.itemLabel} ไม่มีช่องเสียบตัวเมียรองรับ`,
      `${bestTarget.pose.itemLabel} has no female sockets to accept pins`,
      { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
    );
  }

  // Match downward male pins to target's upward female sockets
  const targetFemaleUp = bestTarget.pins.filter(
    (p) => p.gender === 'female' && p.normal.y > 0.75 && p.lengthMm >= 2.5,
  );

  const matchedPairs: MatchedPinPair[] = [];
  const usedTargetPins = new Set<string>();

  for (const mp of movingMaleDown) {
    let bestSock: WorldPinFeature | null = null;
    let bestErr = PIN_ALIGN_TOLERANCE_MM;
    for (const tf of targetFemaleUp) {
      if (usedTargetPins.has(tf.pinKey)) continue;
      if (dot3(mp.normal, tf.normal) > OPPOSING_NORMAL_DOT_MAX) continue;
      const err = Math.hypot(mp.tip.x - tf.base.x, mp.tip.z - tf.base.z);
      if (err <= bestErr) {
        bestErr = err;
        bestSock = tf;
      }
    }
    if (bestSock) {
      usedTargetPins.add(bestSock.pinKey);
      // Insertion depth = how far below the socket mouth (tf.base.y) the male pin tip reaches,
      // capped by the exposed pin length and socket depth.
      const rawDepth = bestSock.base.y - mp.tip.y;
      const clampedDepth = Math.max(0, Math.min(mp.lengthMm, bestSock.lengthMm, rawDepth));
      matchedPairs.push({
        movingPinKey: mp.pinKey,
        movingPinLabel: mp.pinLabel,
        targetPinKey: bestSock.pinKey,
        targetPinLabel: bestSock.pinLabel,
        targetBusGroup: bestSock.busGroup,
        depthMm: Number(clampedDepth.toFixed(2)),
        xzErrorMm: Number(bestErr.toFixed(2)),
      });
    }
  }

  // Check if moving is high overhead above the target sockets (free flight!)
  const lowestPinTipY = Math.min(...movingMaleDown.map((p) => p.tip.y));
  const socketMouthY = targetFemaleUp[0]?.base.y ?? bestTarget.bodyBounds.maxY;
  const tipClearanceAboveSocket = lowestPinTipY - socketMouthY;

  if (matchedPairs.length === 0) {
    if (tipClearanceAboveSocket > 0.35 && verticalClearanceMm > 0.35) {
      return emptyReport(
        'overhead_clear',
        `ลอยเหนือ ${bestTarget.pose.itemLabel} (+${tipClearanceAboveSocket.toFixed(1)} มม.) — ลากผ่านได้อิสระ`,
        `Clear overhead above ${bestTarget.pose.itemLabel} (+${tipClearanceAboveSocket.toFixed(1)}mm)`,
        { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
      );
    }
    return emptyReport(
      'misaligned',
      `ขาไม่ตรงรูเสียบของ ${bestTarget.pose.itemLabel} (ระยะห่างขาไม่ตรงช่อง 2.54 มม.)`,
      `Pins are misaligned with ${bestTarget.pose.itemLabel} 2.54mm sockets`,
      { targetId: bestTarget.pose.itemId, targetLabel: bestTarget.pose.itemLabel, minAllowedYMm: stopInfo.minAllowedYMm },
    );
  }

  // Check intra-board short circuit (e.g. 2x20 RPi dual-row header landing two different pins in the SAME 5-hole breadboard strip!)
  const pinsByBus = new Map<string, string[]>();
  for (const mp of matchedPairs) {
    if (!mp.targetBusGroup) continue;
    const arr = pinsByBus.get(mp.targetBusGroup) ?? [];
    arr.push(mp.movingPinLabel);
    pinsByBus.set(mp.targetBusGroup, arr);
  }
  const shortedPinPairs: Array<[string, string]> = [];
  for (const labels of pinsByBus.values()) {
    if (labels.length >= 2) {
      // Allow two GND pins sharing a strip, flag any other pair
      const nonGnd = labels.filter((l) => !/^gnd/i.test(l));
      if (nonGnd.length >= 2 || (nonGnd.length >= 1 && labels.length >= 2)) {
        shortedPinPairs.push([labels[0], labels[1]]);
      }
    }
  }

  // Compute current average insertion depth and max achievable depth before solid-body stop!
  const avgDepth =
    matchedPairs.reduce((acc, p) => acc + p.depthMm, 0) / Math.max(1, matchedPairs.length);

  // At minAllowedYMm, how deep do the matched pins reach?
  const deltaYToStop = movingPose.yMm - stopInfo.minAllowedYMm;
  const maxAchievableDepthRaw =
    matchedPairs.reduce((acc, pair) => {
      const mp = movingMaleDown.find((p) => p.pinKey === pair.movingPinKey)!;
      const tf = targetFemaleUp.find((p) => p.pinKey === pair.targetPinKey)!;
      const tipYAtStop = mp.tip.y - deltaYToStop;
      const dAtStop = Math.max(0, Math.min(mp.lengthMm, tf.lengthMm, tf.base.y - tipYAtStop));
      return acc + dAtStop;
    }, 0) / Math.max(1, matchedPairs.length);

  const maxAchievableDepthMm = Number(maxAchievableDepthRaw.toFixed(2));
  const insertionDepthMm = Number(avgDepth.toFixed(2));

  // Compute ideal yMm for TARGET_SEAT_INSERTION_MM (clamped to >= minAllowedYMm)
  const desiredTipDrop = TARGET_SEAT_INSERTION_MM - (socketMouthY - lowestPinTipY);
  const rawSeatY = Math.max(0, movingPose.yMm - desiredTipDrop);
  const recommendedSeatYMm =
    maxAchievableDepthMm >= MIN_ELECTRICAL_INSERTION_MM && shortedPinPairs.length === 0
      ? Number(Math.max(stopInfo.minAllowedYMm, rawSeatY).toFixed(2))
      : null;

  // Determine exact blocking part description if maxAchievableDepthMm < MIN_ELECTRICAL_INSERTION_MM
  let blockingPartLabelTh: string | undefined;
  let blockingPartLabelEn: string | undefined;
  if (stopInfo.blockingBox && stopInfo.movingBox) {
    if (stopInfo.blockingBox.itemId === bestTarget.pose.itemId) {
      blockingPartLabelTh = `${stopInfo.movingBox.labelTh} ชนกับ ${stopInfo.blockingBox.labelTh}`;
      blockingPartLabelEn = `${stopInfo.movingBox.labelEn} hits ${stopInfo.blockingBox.labelEn}`;
    } else {
      blockingPartLabelTh = `${stopInfo.movingBox.labelTh} ติดอุปกรณ์ ${stopInfo.blockingBox.itemLabel}`;
      blockingPartLabelEn = `${stopInfo.movingBox.labelEn} obstructed by ${stopInfo.blockingBox.itemLabel}`;
    }
  }

  // Check if solid body is ALREADY penetrating something at current yMm
  let currentBodyCollision: { mb: WorldSolidBox; ob: WorldSolidBox } | null = null;
  for (const other of others) {
    if (!aabbOverlapXZ(moving.bodyBounds, other.bodyBounds, 0.25)) continue;
    for (const mb of moving.solidBoxes) {
      for (const ob of other.solidBoxes) {
        if (aabbOverlap3D(mb, ob, 0.25)) {
          currentBodyCollision = { mb, ob };
          break;
        }
      }
      if (currentBodyCollision) break;
    }
    if (currentBodyCollision) break;
  }

  // Case 1: Floating cleanly above sockets (not lowered into holes yet)
  if (tipClearanceAboveSocket > 0.35) {
    if (shortedPinPairs.length > 0) {
      return {
        movingId: movingPose.itemId,
        movingLabel: movingPose.itemLabel,
        status: 'short_circuit_risk',
        targetId: bestTarget.pose.itemId,
        targetLabel: bestTarget.pose.itemLabel,
        matchedPinCount: matchedPairs.length,
        totalMovingMalePins: movingMaleDown.length,
        matchedPairs,
        insertionDepthMm: 0,
        maxAchievableDepthMm,
        minRequiredDepthMm: MIN_ELECTRICAL_INSERTION_MM,
        electricallyConnected: false,
        minAllowedYMm: stopInfo.minAllowedYMm,
        recommendedSeatYMm: null,
        shortedPinPairs,
        summaryTh: `เตือน: ขา ${shortedPinPairs[0][0]} กับ ${shortedPinPairs[0][1]} จะช็อตกันในแถว Breadboard เดียวกัน`,
        summaryEn: `Short-circuit risk: ${shortedPinPairs[0][0]} & ${shortedPinPairs[0][1]} would share the same breadboard strip`,
      };
    }
    if (maxAchievableDepthMm < MIN_ELECTRICAL_INSERTION_MM) {
      const restingOnBlocker = movingPose.yMm <= stopInfo.minAllowedYMm + 0.35;
      return {
        movingId: movingPose.itemId,
        movingLabel: movingPose.itemLabel,
        status: restingOnBlocker ? 'partial_obstructed' : 'overhead_clear',
        targetId: bestTarget.pose.itemId,
        targetLabel: bestTarget.pose.itemLabel,
        matchedPinCount: matchedPairs.length,
        totalMovingMalePins: movingMaleDown.length,
        matchedPairs,
        insertionDepthMm: 0,
        maxAchievableDepthMm,
        minRequiredDepthMm: MIN_ELECTRICAL_INSERTION_MM,
        electricallyConnected: false,
        minAllowedYMm: stopInfo.minAllowedYMm,
        recommendedSeatYMm: null,
        blockingPartLabelTh,
        blockingPartLabelEn,
        summaryTh: restingOnBlocker
          ? `เสียบไม่สุด — ติด${blockingPartLabelTh ?? 'ชิ้นส่วนอื่น'} ทำให้ขาลงไม่ถึงช่องเสียบ (${maxAchievableDepthMm.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM} มม. · ไม่ต่อวงจร)`
          : `ลอยเหนือ ${bestTarget.pose.itemLabel} (+${tipClearanceAboveSocket.toFixed(1)} มม.) · หากกดลงจะติด ${blockingPartLabelTh ?? 'ชิ้นส่วนอื่น'} (ลึกได้สูงสุด ${maxAchievableDepthMm.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM} มม.)`,
        summaryEn: restingOnBlocker
          ? `Blocked by ${blockingPartLabelEn ?? 'body obstruction'} — pins cannot reach socket (${maxAchievableDepthMm.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM}mm, no electrical contact)`
          : `Overhead (+${tipClearanceAboveSocket.toFixed(1)}mm) · Lowering would hit ${blockingPartLabelEn ?? 'body obstruction'} (max depth ${maxAchievableDepthMm.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM}mm)`,
      };
    }
    return {
      movingId: movingPose.itemId,
      movingLabel: movingPose.itemLabel,
      status: 'overhead_clear',
      targetId: bestTarget.pose.itemId,
      targetLabel: bestTarget.pose.itemLabel,
      matchedPinCount: matchedPairs.length,
      totalMovingMalePins: movingMaleDown.length,
      matchedPairs,
      insertionDepthMm: 0,
      maxAchievableDepthMm,
      minRequiredDepthMm: MIN_ELECTRICAL_INSERTION_MM,
      electricallyConnected: false,
      minAllowedYMm: stopInfo.minAllowedYMm,
      recommendedSeatYMm,
      summaryTh: `ตรงรูเสียบ ${matchedPairs.length} ขา (ลอยสูง +${tipClearanceAboveSocket.toFixed(1)} มม.) — ลดความสูง Y ลงเพื่อเสียบ`,
      summaryEn: `Aligned over ${matchedPairs.length} sockets (+${tipClearanceAboveSocket.toFixed(1)}mm overhead) — lower Y to seat`,
    };
  }

  // Case 2: Intra-strip short circuit while inserted!
  if (shortedPinPairs.length > 0) {
    return {
      movingId: movingPose.itemId,
      movingLabel: movingPose.itemLabel,
      status: 'short_circuit_risk',
      targetId: bestTarget.pose.itemId,
      targetLabel: bestTarget.pose.itemLabel,
      matchedPinCount: matchedPairs.length,
      totalMovingMalePins: movingMaleDown.length,
      matchedPairs,
      insertionDepthMm,
      maxAchievableDepthMm,
      minRequiredDepthMm: MIN_ELECTRICAL_INSERTION_MM,
      electricallyConnected: false,
      minAllowedYMm: stopInfo.minAllowedYMm,
      recommendedSeatYMm: null,
      shortedPinPairs,
      summaryTh: `เสียบไม่ได้ — ขา ${shortedPinPairs[0][0]} และ ${shortedPinPairs[0][1]} ช็อตกันในแถว Breadboard เดียวกัน`,
      summaryEn: `Cannot seat: pins ${shortedPinPairs[0][0]} and ${shortedPinPairs[0][1]} short on the same breadboard strip`,
    };
  }

  // Case 3: Solid body obstruction OR insufficient insertion depth (< 2.8mm)!
  if (
    currentBodyCollision !== null ||
    maxAchievableDepthMm < MIN_ELECTRICAL_INSERTION_MM ||
    insertionDepthMm < MIN_ELECTRICAL_INSERTION_MM
  ) {
    const blockerTh = currentBodyCollision
      ? `${currentBodyCollision.mb.labelTh} ชนกับ ${currentBodyCollision.ob.itemId === bestTarget.pose.itemId ? currentBodyCollision.ob.labelTh : currentBodyCollision.ob.itemLabel}`
      : blockingPartLabelTh;
    const blockerEn = currentBodyCollision
      ? `${currentBodyCollision.mb.labelEn} collides with ${currentBodyCollision.ob.itemId === bestTarget.pose.itemId ? currentBodyCollision.ob.labelEn : currentBodyCollision.ob.itemLabel}`
      : blockingPartLabelEn;

    const effectiveDepth = currentBodyCollision ? maxAchievableDepthMm : insertionDepthMm;
    const reasonTh = blockerTh
      ? `เสียบไม่สุด — ติด${blockerTh} ทำให้ขาลงได้เพียง ${effectiveDepth.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM} มม. (ไม่ต่อวงจร)`
      : `เสียบไม่ลึกพอ — ขาลงเพียง ${effectiveDepth.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM} มม. (กดลงเพิ่มเพื่อให้หน้าสัมผัสแตะ)`;
    const reasonEn = blockerEn
      ? `Partial insertion blocked: ${blockerEn} limits pin depth to ${effectiveDepth.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM}mm (no electrical contact)`
      : `Shallow insertion (${effectiveDepth.toFixed(1)}/${MIN_ELECTRICAL_INSERTION_MM}mm) — lower further for electrical contact`;

    return {
      movingId: movingPose.itemId,
      movingLabel: movingPose.itemLabel,
      status: 'partial_obstructed',
      targetId: bestTarget.pose.itemId,
      targetLabel: bestTarget.pose.itemLabel,
      matchedPinCount: matchedPairs.length,
      totalMovingMalePins: movingMaleDown.length,
      matchedPairs,
      insertionDepthMm: effectiveDepth,
      maxAchievableDepthMm,
      minRequiredDepthMm: MIN_ELECTRICAL_INSERTION_MM,
      electricallyConnected: false,
      minAllowedYMm: stopInfo.minAllowedYMm,
      recommendedSeatYMm,
      blockingPartLabelTh: blockerTh,
      blockingPartLabelEn: blockerEn,
      summaryTh: reasonTh,
      summaryEn: reasonEn,
    };
  }

  // Case 4: Fully seated, unobstructed, depth >= 2.8mm, no bus short!
  return {
    movingId: movingPose.itemId,
    movingLabel: movingPose.itemLabel,
    status: 'seated',
    targetId: bestTarget.pose.itemId,
    targetLabel: bestTarget.pose.itemLabel,
    matchedPinCount: matchedPairs.length,
    totalMovingMalePins: movingMaleDown.length,
    matchedPairs,
    insertionDepthMm,
    maxAchievableDepthMm,
    minRequiredDepthMm: MIN_ELECTRICAL_INSERTION_MM,
    electricallyConnected: true,
    minAllowedYMm: stopInfo.minAllowedYMm,
    recommendedSeatYMm,
    summaryTh: `เสียบแน่นกับ ${bestTarget.pose.itemLabel} (${matchedPairs.length} ขา · ลึก ${insertionDepthMm.toFixed(1)} มม. · ต่อวงจรอัตโนมัติ)`,
    summaryEn: `Seated into ${bestTarget.pose.itemLabel} (${matchedPairs.length} pins · ${insertionDepthMm.toFixed(1)}mm depth · electrically connected)`,
  };
}

// ---------------------------------------------------------------------------
// Resolve All Direct Mated Electrical Connections Across the Scene
// ---------------------------------------------------------------------------

export function resolveAllDirectMatedConnections(
  boardPose: BoardPose | undefined,
  boardPresent: boolean,
  components: PlacedComponent[],
): AllDirectMatingResult {
  const reports: Record<string, PinMatingReport> = {};
  const connections: DirectMatedConnection[] = [];
  const warnings: DirectMatingWarning[] = [];

  if (components.length === 0) {
    return { connections, reports, warnings };
  }

  const effBoardPose: BoardPose = boardPose ?? { xMm: 0, zMm: 0, rotationDeg: 0 };
  const allPoses: HardwareItemPose[] = [];
  if (boardPresent) {
    allPoses.push(buildHardwareItemPoseFromBoard(effBoardPose));
  }
  for (const c of components) {
    allPoses.push(buildHardwareItemPoseFromComponent(c));
  }

  // Fast exit: if NO item is tilted/inverted (rotX !== 0 || rotZ !== 0), skip heavy pin-mating work!
  const anyPotentialMating = allPoses.some(
    (p) => Math.abs(p.rotXDeg) > 45 || Math.abs(p.rotZDeg) > 45,
  );
  if (!anyPotentialMating) {
    return { connections, reports, warnings };
  }

  const seenEdge = new Set<string>();

  for (const item of allPoses) {
    if (Math.abs(item.rotXDeg) <= 45 && Math.abs(item.rotZDeg) <= 45) continue;
    const report = evaluatePinMatingForItem(item, allPoses);
    reports[item.itemId] = report;

    if (report.status === 'seated' && report.electricallyConnected && report.targetId) {
      for (const pair of report.matchedPairs) {
        const from: WireEndpointRef = item.isEsp32Main
          ? { kind: 'esp32', pinLabel: pair.movingPinKey }
          : { kind: 'comp', compId: item.itemId, pinKey: pair.movingPinKey };
        const to: WireEndpointRef =
          report.targetId === '__esp32__'
            ? { kind: 'esp32', pinLabel: pair.targetPinKey }
            : { kind: 'comp', compId: report.targetId, pinKey: pair.targetPinKey };
        const edgeKey = `${item.itemId}:${pair.movingPinKey}->${report.targetId}:${pair.targetPinKey}`;
        if (!seenEdge.has(edgeKey)) {
          seenEdge.add(edgeKey);
          connections.push({
            from,
            to,
            movingId: item.itemId,
            targetId: report.targetId,
            depthMm: pair.depthMm,
          });
        }
      }
    } else if (report.status === 'partial_obstructed') {
      warnings.push({
        id: `mating-obstructed-${item.itemId}`,
        compId: item.isEsp32Main ? undefined : item.itemId,
        severity: 'warning',
        messageTh: `${item.itemLabel}: ${report.summaryTh}`,
        messageEn: `${item.itemLabel}: ${report.summaryEn}`,
      });
    } else if (report.status === 'short_circuit_risk') {
      warnings.push({
        id: `mating-short-${item.itemId}`,
        compId: item.isEsp32Main ? undefined : item.itemId,
        severity: 'error',
        messageTh: `${item.itemLabel}: ${report.summaryTh}`,
        messageEn: `${item.itemLabel}: ${report.summaryEn}`,
      });
    }
  }

  return { connections, reports, warnings };
}

// ---------------------------------------------------------------------------
// Magnetic Socket Snap Helper (Used During Live 3D Horizontal Drag)
// ---------------------------------------------------------------------------

export function snapHorizontalDragToTargetSockets(
  movingPose: HardwareItemPose,
  otherPoses: HardwareItemPose[],
  captureRadiusMm = 1.35,
): { xMm: number; zMm: number; snapped: boolean; report: PinMatingReport } {
  const moving = transformHardwareToWorld(movingPose);
  if (!hasDownwardMalePins(moving)) {
    return {
      xMm: movingPose.xMm,
      zMm: movingPose.zMm,
      snapped: false,
      report: evaluatePinMatingForItem(movingPose, otherPoses),
    };
  }

  const others = otherPoses
    .filter((o) => o.itemId !== movingPose.itemId)
    .map((o) => transformHardwareToWorld(o));
  const femaleTargets = others.filter(
    (o) => hasUpwardFemaleSockets(o) && aabbOverlapXZ(moving.overallBounds, o.overallBounds, -2.5),
  );

  if (femaleTargets.length === 0) {
    return {
      xMm: movingPose.xMm,
      zMm: movingPose.zMm,
      snapped: false,
      report: evaluatePinMatingForItem(movingPose, otherPoses),
    };
  }

  const movingMaleDown = moving.pins.filter((p) => p.gender === 'male' && p.normal.y < -0.75);
  const anchorPin = movingMaleDown[0];
  if (!anchorPin) {
    return {
      xMm: movingPose.xMm,
      zMm: movingPose.zMm,
      snapped: false,
      report: evaluatePinMatingForItem(movingPose, otherPoses),
    };
  }

  let bestDx = 0;
  let bestDz = 0;
  let bestDist = captureRadiusMm;
  let foundSnap = false;

  for (const target of femaleTargets) {
    const sockets = target.pins.filter(
      (p) => p.gender === 'female' && p.normal.y > 0.75 && p.lengthMm >= 2.5,
    );
    // Only snap when pin tips are reasonably near socket mouth height (within 5mm above or inside)
    const sockY = sockets[0]?.base.y ?? target.bodyBounds.maxY;
    if (anchorPin.tip.y > sockY + 5.5) continue;

    for (const s of sockets) {
      const dx = s.base.x - anchorPin.tip.x;
      const dz = s.base.z - anchorPin.tip.z;
      const dist = Math.hypot(dx, dz);
      if (dist < bestDist) {
        // Verify candidate snap matches multiple pins if multi-pin
        const candPose: HardwareItemPose = {
          ...movingPose,
          xMm: Number((movingPose.xMm + dx).toFixed(2)),
          zMm: Number((movingPose.zMm + dz).toFixed(2)),
        };
        const candReport = evaluatePinMatingForItem(candPose, otherPoses);
        if (candReport.matchedPinCount >= Math.min(2, movingMaleDown.length)) {
          bestDist = dist;
          bestDx = dx;
          bestDz = dz;
          foundSnap = true;
        }
      }
    }
  }

  if (!foundSnap) {
    return {
      xMm: movingPose.xMm,
      zMm: movingPose.zMm,
      snapped: false,
      report: evaluatePinMatingForItem(movingPose, otherPoses),
    };
  }

  const snappedX = Number((movingPose.xMm + bestDx).toFixed(2));
  const snappedZ = Number((movingPose.zMm + bestDz).toFixed(2));
  const snappedReport = evaluatePinMatingForItem(
    { ...movingPose, xMm: snappedX, zMm: snappedZ },
    otherPoses,
  );
  return { xMm: snappedX, zMm: snappedZ, snapped: true, report: snappedReport };
}

// ---------------------------------------------------------------------------
// Smart Solver: Find Best Physically Valid, Unobstructed Plug-In Pose
// ---------------------------------------------------------------------------

/**
 * Automatically searches for the best physically valid, collision-free, fully-seated 3D pose
 * (`insertionDepthMm >= 2.8mm`, no body obstruction, no breadboard intra-strip short circuit)
 * to plug `movingId` into `targetId` (or the best available female-socket target in the scene).
 */
export function findBestPlugInPose(opts: {
  movingId: string;
  targetId?: string;
  boardPose: BoardPose;
  boardPresent: boolean;
  components: PlacedComponent[];
}): BestPlugInPoseResult {
  const allPoses: HardwareItemPose[] = [];
  if (opts.boardPresent) {
    allPoses.push(buildHardwareItemPoseFromBoard(opts.boardPose));
  }
  for (const c of opts.components) {
    allPoses.push(buildHardwareItemPoseFromComponent(c));
  }

  const movingBase = allPoses.find((p) => p.itemId === opts.movingId);
  if (!movingBase) {
    return {
      found: false,
      targetId: null,
      targetLabel: null,
      reasonTh: 'ไม่พบอุปกรณ์ที่เลือกในฉาก 3D',
      reasonEn: 'Selected hardware item not found in scene',
    };
  }

  const movingProfile = getHardwarePhysicalProfile(movingBase);
  const malePins = movingProfile.pins.filter((p) => p.gender === 'male');
  if (malePins.length === 0) {
    return {
      found: false,
      targetId: null,
      targetLabel: null,
      reasonTh: `${movingBase.itemLabel} ไม่มีขาตัวผู้ (Male Header Pins) สำหรับเสียบลงช่องตัวเมีย`,
      reasonEn: `${movingBase.itemLabel} has no male header pins to plug into female sockets`,
    };
  }

  const others = allPoses.filter((p) => p.itemId !== opts.movingId);
  const transformedOthers = others.map((o) => transformHardwareToWorld(o));
  const femaleTargets = transformedOthers.filter((o) => {
    if (opts.targetId && o.pose.itemId !== opts.targetId) return false;
    return hasUpwardFemaleSockets(o);
  });

  if (femaleTargets.length === 0) {
    return {
      found: false,
      targetId: null,
      targetLabel: null,
      reasonTh: 'ไม่พบบอร์ดที่มีช่องเสียบตัวเมีย (เช่น Breadboard 400 จุด หรือ Arduino Uno/Mega) ในฉาก',
      reasonEn: 'No female-socket target (such as a 400-point Breadboard or Arduino Uno/Mega) found in scene',
    };
  }

  // Pick nearest compatible target
  const target = femaleTargets.sort((a, b) => {
    const da = Math.hypot(a.pose.xMm - movingBase.xMm, a.pose.zMm - movingBase.zMm);
    const db = Math.hypot(b.pose.xMm - movingBase.xMm, b.pose.zMm - movingBase.zMm);
    return da - db;
  })[0];

  const targetSockets = target.pins.filter(
    (p) => p.gender === 'female' && p.normal.y > 0.75 && p.lengthMm >= 2.5,
  );

  // Candidate flip orientations: rotX=180° (flips +Y pins to -Y) across 4 cardinal yaw angles (0, 90, 180, 270)
  const yawCandidates = [0, 180, 90, 270];
  let bestCandidate: {
    score: number;
    pose: NonNullable<BestPlugInPoseResult['pose']>;
    report: PinMatingReport;
  } | null = null;
  let closestFailure: PinMatingReport | null = null;

  for (const yaw of yawCandidates) {
    // Evaluate pins in inverted orientation at origin (0, 0, 0) to know exact local offsets from origin
    const protoPose: HardwareItemPose = {
      ...movingBase,
      xMm: 0,
      yMm: 0,
      zMm: 0,
      rotXDeg: 180,
      rotationDeg: yaw,
      rotZDeg: 0,
    };
    const protoWorld = transformHardwareToWorld(protoPose);
    const protoMaleDown = protoWorld.pins.filter((p) => p.gender === 'male' && p.normal.y < -0.75);
    if (protoMaleDown.length === 0) continue;

    // Anchor on the first male pin (index 0) and compute local pin-span bounds for O(1) candidate rejection
    const anchorPin = protoMaleDown[0];
    let pinMinX = Infinity, pinMaxX = -Infinity, pinMinZ = Infinity, pinMaxZ = -Infinity;
    for (const p of protoMaleDown) {
      if (p.tip.x < pinMinX) pinMinX = p.tip.x;
      if (p.tip.x > pinMaxX) pinMaxX = p.tip.x;
      if (p.tip.z < pinMinZ) pinMinZ = p.tip.z;
      if (p.tip.z > pinMaxZ) pinMaxZ = p.tip.z;
    }
    const tb = target.overallBounds;

    // Deduplicate candidate (xMm, zMm) placements generated by aligning anchorPin with each target socket
    const triedKeys = new Set<string>();
    const socketStride = 1;

    for (let si = 0; si < targetSockets.length; si += socketStride) {
      const sock = targetSockets[si];
      // Skip power rails for multi-row boards (boards with span > 6mm across X)
      if (
        target.profile.compType === 'breadboard' &&
        sock.busGroup?.startsWith('rail_') &&
        malePins.length > 4
      ) {
        continue;
      }
      const candX = Number((sock.base.x - anchorPin.tip.x).toFixed(2));
      const candZ = Number((sock.base.z - anchorPin.tip.z).toFixed(2));
      // Fast O(1) rejection if the moving pin array clearly falls outside target socket area
      if (
        candX + pinMinX < tb.minX - 2.0 ||
        candX + pinMaxX > tb.maxX + 2.0 ||
        candZ + pinMinZ < tb.minZ - 2.0 ||
        candZ + pinMaxZ > tb.maxZ + 2.0
      ) {
        continue;
      }
      const key = `${Math.round(candX * 4)},${Math.round(candZ * 4)}`;
      if (triedKeys.has(key)) continue;
      triedKeys.add(key);

      // Compute ideal seat Y so anchor pin tip sits TARGET_SEAT_INSERTION_MM below socket mouth
      // anchorPin.tip.y at yMm=0 => tipY(y) = anchorPin.tip.y + y
      // We want sock.base.y - (anchorPin.tip.y + y) = TARGET_SEAT_INSERTION_MM
      // => y = sock.base.y - TARGET_SEAT_INSERTION_MM - anchorPin.tip.y
      const desiredY = Math.max(0, Number((sock.base.y - TARGET_SEAT_INSERTION_MM - anchorPin.tip.y).toFixed(2)));

      const candPose: HardwareItemPose = {
        ...movingBase,
        xMm: candX,
        yMm: desiredY,
        zMm: candZ,
        rotXDeg: 180,
        rotationDeg: yaw,
        rotZDeg: 0,
      };

      const prelim = evaluatePinMatingForItem(candPose, others);

      // If solid body forces a slightly higher yMm, re-evaluate at minAllowedYMm!
      let finalPose = candPose;
      let finalReport = prelim;
      if (prelim.minAllowedYMm > candPose.yMm + 0.05) {
        finalPose = { ...candPose, yMm: prelim.minAllowedYMm };
        finalReport = evaluatePinMatingForItem(finalPose, others);
      }

      if (finalReport.status === 'seated' && finalReport.electricallyConnected) {
        const distFromCurrent = Math.hypot(
          finalPose.xMm - movingBase.xMm,
          finalPose.zMm - movingBase.zMm,
        );
        // Require at least all pins (or >= 50% for large boards on smaller headers) to be seated,
        // strongly rewarding maximum matched pin ratio, healthy insertion depth, and proximity to current position
        const matchRatio = finalReport.matchedPinCount / Math.max(1, finalReport.totalMovingMalePins);
        const score =
          matchRatio * 1000 +
          finalReport.matchedPinCount * 20 +
          Math.min(5, finalReport.insertionDepthMm) * 8 -
          distFromCurrent * 0.25 -
          (yaw === 0 ? 0 : 1.5);

        if (!bestCandidate || score > bestCandidate.score) {
          bestCandidate = {
            score,
            pose: {
              xMm: finalPose.xMm,
              yMm: finalPose.yMm,
              zMm: finalPose.zMm,
              rotXDeg: 180,
              rotationDeg: yaw,
              rotZDeg: 0,
              standVertical: false,
            },
            report: finalReport,
          };
        }
      } else if (
        finalReport.matchedPinCount > 0 &&
        (!closestFailure ||
          finalReport.matchedPinCount > closestFailure.matchedPinCount ||
          (finalReport.matchedPinCount === closestFailure.matchedPinCount &&
            finalReport.maxAchievableDepthMm > closestFailure.maxAchievableDepthMm))
      ) {
        closestFailure = finalReport;
      }
    }
  }

  if (bestCandidate) {
    return {
      found: true,
      targetId: target.pose.itemId,
      targetLabel: target.pose.itemLabel,
      pose: bestCandidate.pose,
      report: bestCandidate.report,
      reasonTh: bestCandidate.report.summaryTh,
      reasonEn: bestCandidate.report.summaryEn,
    };
  }

  if (closestFailure) {
    return {
      found: false,
      targetId: target.pose.itemId,
      targetLabel: target.pose.itemLabel,
      report: closestFailure,
      reasonTh: `ไม่พบตำแหน่งเสียบที่รองรับบน ${target.pose.itemLabel}: ${closestFailure.summaryTh}`,
      reasonEn: `No valid plug-in spot on ${target.pose.itemLabel}: ${closestFailure.summaryEn}`,
    };
  }

  return {
    found: false,
    targetId: target.pose.itemId,
    targetLabel: target.pose.itemLabel,
    reasonTh: `ระยะห่างขาหรือโครงสร้างของ ${movingBase.itemLabel} ไม่สามารถเสียบลง ${target.pose.itemLabel} ได้พอดี (ควรต่อด้วยสายจัมเปอร์แทน)`,
    reasonEn: `${movingBase.itemLabel} pin geometry cannot directly seat onto ${target.pose.itemLabel} (use jumper wires instead)`,
  };
}
