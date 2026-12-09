import { MCU_BOARD_PINOUTS, toCatalogPins } from './boardPinouts';
import { getGlbAssetById, getGlbFootprintMm, getGlbPins } from './glbCatalog';
import {
  ComponentCatalogItem,
  ComponentPinDef,
  ComponentSpatialRole,
  ComponentType,
  PlacedComponent,
  SpatialInteractionZone,
  SpatialKeepOutMm,
  SpatialLocalAxis,
  SpatialMountingZone,
  SpatialPinSide,
} from './types';

export interface ComponentSpatialMeta {
  role: ComponentSpatialRole;
  frontAxis: SpatialLocalAxis;
  pinSide: SpatialPinSide;
  mountingZone: SpatialMountingZone;
  interactionZone?: SpatialInteractionZone;
  keepOutMm: SpatialKeepOutMm;
}

export const ESP32_SPATIAL_META: ComponentSpatialMeta = {
  role: 'controller',
  frontAxis: '+Z',
  pinSide: 'left_right',
  mountingZone: 'center_core',
  interactionZone: { kind: 'usb_port', direction: '+Z', rangeMm: 18 },
  keepOutMm: { front: 12, back: 6, left: 4, right: 4, top: 6 },
};

export interface Esp32PinDef {
  label: string;
  gpio: number | null;
  side: 'left' | 'right';
  index: number;
  xMm: number;
  zMm: number;
  role: 'power' | 'gnd' | 'gpio' | 'input_only' | 'enable';
  adc?: string;
  touch?: string;
  notes?: string;
  defaultColor: string;
}

export const ESP32_BOARD_DIMS = {
  widthMm: 28.3,
  lengthMm: 51.5,
  pcbThicknessMm: 1.6,
  totalHeightMm: 14.0,
  headerRowOffsetXMm: 12.7,
  pinPitchMm: 2.54,
  pinStartZMm: -18.85,
  usbCenterXMm: 0,
  usbCenterZMm: 25.75,
  usbWidthMm: 9.0,
  usbHeightMm: 3.3,
  mountingHoleInsetMm: 2.3,
};

const LEFT_PINS: Array<Omit<Esp32PinDef, 'side' | 'index' | 'xMm' | 'zMm'>> = [
  { label: 'EN', gpio: null, role: 'enable', notes: 'Reset / Chip Enable', defaultColor: '#94A3B8' },
  { label: 'VP', gpio: 36, role: 'input_only', adc: 'ADC1_0', notes: 'GPIO36 Input only', defaultColor: '#F59E0B' },
  { label: 'VN', gpio: 39, role: 'input_only', adc: 'ADC1_3', notes: 'GPIO39 Input only', defaultColor: '#F59E0B' },
  { label: 'D34', gpio: 34, role: 'input_only', adc: 'ADC1_6', notes: 'GPIO34 Input only', defaultColor: '#F59E0B' },
  { label: 'D35', gpio: 35, role: 'input_only', adc: 'ADC1_7', notes: 'GPIO35 Input only', defaultColor: '#F59E0B' },
  { label: 'D32', gpio: 32, role: 'gpio', adc: 'ADC1_4', touch: 'T9', defaultColor: '#10B981' },
  { label: 'D33', gpio: 33, role: 'gpio', adc: 'ADC1_5', touch: 'T8', defaultColor: '#10B981' },
  { label: 'D25', gpio: 25, role: 'gpio', adc: 'ADC2_8', notes: 'DAC1', defaultColor: '#10B981' },
  { label: 'D26', gpio: 26, role: 'gpio', adc: 'ADC2_9', notes: 'DAC2', defaultColor: '#10B981' },
  { label: 'D27', gpio: 27, role: 'gpio', adc: 'ADC2_7', touch: 'T7', defaultColor: '#10B981' },
  { label: 'D14', gpio: 14, role: 'gpio', adc: 'ADC2_6', touch: 'T6', defaultColor: '#3B82F6' },
  { label: 'D12', gpio: 12, role: 'gpio', adc: 'ADC2_5', touch: 'T5', notes: 'Boot strapping', defaultColor: '#3B82F6' },
  { label: 'D13', gpio: 13, role: 'gpio', adc: 'ADC2_4', touch: 'T4', defaultColor: '#3B82F6' },
  { label: 'GND', gpio: null, role: 'gnd', notes: 'Ground (Left)', defaultColor: '#18181B' },
  { label: 'VIN', gpio: null, role: 'power', notes: '5V Input / USB VBUS', defaultColor: '#EF4444' },
];

const RIGHT_PINS: Array<Omit<Esp32PinDef, 'side' | 'index' | 'xMm' | 'zMm'>> = [
  { label: 'D23', gpio: 23, role: 'gpio', notes: 'SPI MOSI', defaultColor: '#8B5CF6' },
  { label: 'D22', gpio: 22, role: 'gpio', notes: 'I2C SCL', defaultColor: '#06B6D4' },
  { label: 'TX0', gpio: 1, role: 'gpio', notes: 'UART0 TX', defaultColor: '#64748B' },
  { label: 'RX0', gpio: 3, role: 'gpio', notes: 'UART0 RX', defaultColor: '#64748B' },
  { label: 'D21', gpio: 21, role: 'gpio', notes: 'I2C SDA', defaultColor: '#06B6D4' },
  { label: 'D19', gpio: 19, role: 'gpio', notes: 'SPI MISO', defaultColor: '#8B5CF6' },
  { label: 'D18', gpio: 18, role: 'gpio', notes: 'SPI SCK', defaultColor: '#8B5CF6' },
  { label: 'D5', gpio: 5, role: 'gpio', notes: 'SPI CS / Strapping', defaultColor: '#EC4899' },
  { label: 'TX2', gpio: 17, role: 'gpio', notes: 'UART2 TX', defaultColor: '#10B981' },
  { label: 'RX2', gpio: 16, role: 'gpio', notes: 'UART2 RX', defaultColor: '#10B981' },
  { label: 'D4', gpio: 4, role: 'gpio', adc: 'ADC2_0', touch: 'T0', defaultColor: '#F97316' },
  { label: 'D2', gpio: 2, role: 'gpio', adc: 'ADC2_2', notes: 'Onboard Blue LED', defaultColor: '#3B82F6' },
  { label: 'D15', gpio: 15, role: 'gpio', adc: 'ADC2_3', touch: 'T3', defaultColor: '#10B981' },
  { label: 'GND', gpio: null, role: 'gnd', notes: 'Ground (Right)', defaultColor: '#18181B' },
  { label: '3V3', gpio: null, role: 'power', notes: '3.3V Regulated Output', defaultColor: '#DC2626' },
];

export const ESP32_PINS: Esp32PinDef[] = [
  ...LEFT_PINS.map((p, idx) => ({
    ...p,
    side: 'left' as const,
    index: idx,
    xMm: -ESP32_BOARD_DIMS.headerRowOffsetXMm,
    zMm: ESP32_BOARD_DIMS.pinStartZMm + idx * ESP32_BOARD_DIMS.pinPitchMm,
  })),
  ...RIGHT_PINS.map((p, idx) => ({
    ...p,
    side: 'right' as const,
    index: idx,
    xMm: ESP32_BOARD_DIMS.headerRowOffsetXMm,
    zMm: ESP32_BOARD_DIMS.pinStartZMm + idx * ESP32_BOARD_DIMS.pinPitchMm,
  })),
];

export function findPinByLabel(label: string): Esp32PinDef | undefined {
  const upper = label.trim().toUpperCase();
  if (upper === 'GND_L' || upper === 'GND1') {
    return ESP32_PINS.find((p) => p.label === 'GND' && p.side === 'left');
  }
  if (upper === 'GND_R' || upper === 'GND2') {
    return ESP32_PINS.find((p) => p.label === 'GND' && p.side === 'right');
  }
  if (upper === '5V') {
    return ESP32_PINS.find((p) => p.label === 'VIN');
  }
  const normalized = upper.replace(/^GPIO/i, 'D');
  return (
    ESP32_PINS.find((p) => p.label === label) ||
    ESP32_PINS.find((p) => p.label.toUpperCase() === upper) ||
    ESP32_PINS.find((p) => p.label.toUpperCase() === normalized) ||
    ESP32_PINS.find((p) => p.gpio !== null && `GPIO${p.gpio}` === upper)
  );
}

export function extractGpioNumber(pinRef: string | undefined): number | null {
  if (!pinRef) return null;
  const found = findPinByLabel(pinRef);
  if (found && found.gpio !== null) return found.gpio;
  if (pinRef === 'GND' || pinRef === 'GND_L' || pinRef === 'GND_R' || pinRef === '3V3' || pinRef === 'VIN' || pinRef === 'EN') {
    return null;
  }
  const num = Number(pinRef.replace(/[^0-9]/g, ''));
  return Number.isFinite(num) && pinRef.match(/\d+/) ? num : null;
}

export const SELECTABLE_GPIO_PINS = ESP32_PINS.filter((p) => p.gpio !== null);

export interface BreadboardSocketDef {
  key: string;
  label: string;
  busGroup: string;
  xMm: number;
  zMm: number;
  kind: 'power5v' | 'gnd' | 'bus';
}

const BB_TERMINAL_COLS: Array<{ letter: string; xMm: number; side: 'L' | 'R' }> = [
  { letter: 'a', xMm: -13.5, side: 'L' },
  { letter: 'b', xMm: -11.0, side: 'L' },
  { letter: 'c', xMm: -8.5, side: 'L' },
  { letter: 'd', xMm: -6.0, side: 'L' },
  { letter: 'e', xMm: -3.5, side: 'L' },
  { letter: 'f', xMm: 3.5, side: 'R' },
  { letter: 'g', xMm: 6.0, side: 'R' },
  { letter: 'h', xMm: 8.5, side: 'R' },
  { letter: 'i', xMm: 11.0, side: 'R' },
  { letter: 'j', xMm: 13.5, side: 'R' },
];

function breadboardRailZMm(idx0to24: number): number {
  const groupIdx = Math.floor(idx0to24 / 5);
  const inGroup = idx0to24 % 5;
  return -34.26 + (groupIdx * 6 + inGroup) * 2.54;
}

export const BREADBOARD_SOCKETS: BreadboardSocketDef[] = [
  // 4 x 25 Power Rail Sockets (100 rail sockets total)
  ...Array.from({ length: 25 }, (_, i): BreadboardSocketDef[] => {
    const zMm = breadboardRailZMm(i);
    const n = i + 1;
    return [
      { key: `pl_${n}`, label: `+Rail L ${n}`, busGroup: 'rail_pos_l', xMm: -22.5, zMm, kind: 'power5v' },
      { key: `nl_${n}`, label: `-Rail L ${n}`, busGroup: 'rail_neg_l', xMm: -20.0, zMm, kind: 'gnd' },
      { key: `pr_${n}`, label: `+Rail R ${n}`, busGroup: 'rail_pos_r', xMm: 22.5, zMm, kind: 'power5v' },
      { key: `nr_${n}`, label: `-Rail R ${n}`, busGroup: 'rail_neg_r', xMm: 20.0, zMm, kind: 'gnd' },
    ];
  }).flat(),
  // 30 Rows x 10 Columns = 300 Terminal Strip Sockets (a1..e30 share rowL_r; f1..j30 share rowR_r)
  ...Array.from({ length: 30 }, (_, rowIdx) => {
    const row = rowIdx + 1;
    const zMm = -36.8 + rowIdx * 2.54;
    return BB_TERMINAL_COLS.map(
      (col): BreadboardSocketDef => ({
        key: `${col.letter}${row}`,
        label: `Row ${row}${col.letter}`,
        busGroup: `row${col.side}_${row}`,
        xMm: col.xMm,
        zMm,
        kind: 'bus',
      }),
    );
  }).flat(),
];

export const BREADBOARD_LEGACY_ALIASES: Record<string, string> = {
  pos_l_t: 'pl_1',
  pos_l_m: 'pl_13',
  pos_l_b: 'pl_25',
  neg_l_t: 'nl_1',
  neg_l_m: 'nl_13',
  neg_l_b: 'nl_25',
  pos_r_t: 'pr_1',
  pos_r_m: 'pr_13',
  pos_r_b: 'pr_25',
  neg_r_t: 'nr_1',
  neg_r_m: 'nr_13',
  neg_r_b: 'nr_25',
};

const BREADBOARD_SOCKET_MAP = new Map<string, BreadboardSocketDef>(
  BREADBOARD_SOCKETS.map((s) => [s.key, s]),
);

export function findBreadboardSocket(key: string): BreadboardSocketDef | undefined {
  const mapped = BREADBOARD_LEGACY_ALIASES[key] ?? key;
  return BREADBOARD_SOCKET_MAP.get(mapped);
}

export function findNearestBreadboardSocket(xMm: number, zMm: number, maxDistMm = 2.0): BreadboardSocketDef | null {
  let best: BreadboardSocketDef | null = null;
  let bestD2 = maxDistMm * maxDistMm;
  for (const s of BREADBOARD_SOCKETS) {
    const dx = xMm - s.xMm;
    const dz = zMm - s.zMm;
    const d2 = dx * dx + dz * dz;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = s;
    }
  }
  return best;
}

export const CATALOG_SPATIAL_METADATA: Record<ComponentType, ComponentSpatialMeta> = {
  // --- 17 MCU / SBC Boards ---
  rpi_5: {
    role: 'controller',
    frontAxis: '+X',
    pinSide: '-Z',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+X', rangeMm: 22 },
    keepOutMm: { front: 14, back: 6, left: 6, right: 6, top: 8 },
  },
  rpi_4b: {
    role: 'controller',
    frontAxis: '+X',
    pinSide: '-Z',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+X', rangeMm: 22 },
    keepOutMm: { front: 14, back: 6, left: 6, right: 6, top: 8 },
  },
  rpi_zero2w: {
    role: 'controller',
    frontAxis: '+Z',
    pinSide: '-Z',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+Z', rangeMm: 16 },
    keepOutMm: { front: 10, back: 5, left: 4, right: 4, top: 6 },
  },
  rpi_pico_w: {
    role: 'controller',
    frontAxis: '-Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '-Z', rangeMm: 16 },
    keepOutMm: { front: 12, back: 5, left: 4, right: 4, top: 6 },
  },
  arduino_uno: {
    role: 'controller',
    frontAxis: '-X',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '-X', rangeMm: 20 },
    keepOutMm: { front: 14, back: 6, left: 6, right: 6, top: 8 },
  },
  arduino_mega: {
    role: 'controller',
    frontAxis: '-X',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '-X', rangeMm: 20 },
    keepOutMm: { front: 14, back: 6, left: 6, right: 6, top: 8 },
  },
  arduino_nano: {
    role: 'controller',
    frontAxis: '-Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '-Z', rangeMm: 16 },
    keepOutMm: { front: 12, back: 4, left: 4, right: 4, top: 6 },
  },
  esp32_s3: {
    role: 'controller',
    frontAxis: '+Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+Z', rangeMm: 18 },
    keepOutMm: { front: 12, back: 6, left: 4, right: 4, top: 6 },
  },
  esp32_c3: {
    role: 'controller',
    frontAxis: '+Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+Z', rangeMm: 15 },
    keepOutMm: { front: 10, back: 5, left: 4, right: 4, top: 6 },
  },
  esp32_c6: {
    role: 'controller',
    frontAxis: '+Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+Z', rangeMm: 18 },
    keepOutMm: { front: 12, back: 6, left: 4, right: 4, top: 6 },
  },
  esp32_cam: {
    role: 'controller',
    frontAxis: '+Y',
    pinSide: 'left_right',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'camera_fov', direction: '+Y', rangeMm: 160, coneHalfAngleDeg: 34 },
    keepOutMm: { front: 18, back: 12, left: 4, right: 4, top: 24 },
  },
  esp8266_nodemcu: {
    role: 'controller',
    frontAxis: '+Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+Z', rangeMm: 16 },
    keepOutMm: { front: 12, back: 6, left: 4, right: 4, top: 6 },
  },
  wemos_d1_mini: {
    role: 'controller',
    frontAxis: '+Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '+Z', rangeMm: 16 },
    keepOutMm: { front: 10, back: 5, left: 4, right: 4, top: 6 },
  },
  xiao_esp32c3: {
    role: 'controller',
    frontAxis: '-Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '-Z', rangeMm: 15 },
    keepOutMm: { front: 10, back: 5, left: 4, right: 4, top: 6 },
  },
  teensy_41: {
    role: 'controller',
    frontAxis: '-Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '-Z', rangeMm: 16 },
    keepOutMm: { front: 12, back: 12, left: 4, right: 4, top: 6 },
  },
  stm32_bluepill: {
    role: 'controller',
    frontAxis: '-Z',
    pinSide: 'left_right',
    mountingZone: 'center_core',
    interactionZone: { kind: 'usb_port', direction: '-Z', rangeMm: 16 },
    keepOutMm: { front: 12, back: 5, left: 4, right: 4, top: 6 },
  },
  microbit_v2: {
    role: 'controller',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'front_panel',
    interactionZone: { kind: 'display_view', direction: '+Y', rangeMm: 45 },
    keepOutMm: { front: 8, back: 12, left: 4, right: 4, top: 18 },
  },

  // --- Boards & Interconnects ---
  cad_glb: {
    role: 'interconnect',
    frontAxis: '+Z',
    pinSide: 'bottom',
    mountingZone: 'center_core',
    keepOutMm: { front: 3, back: 3, left: 3, right: 3, top: 4 },
  },
  breadboard: {
    role: 'interconnect',
    frontAxis: '+Y',
    pinSide: 'bottom',
    mountingZone: 'center_core',
    keepOutMm: { front: 3, back: 3, left: 3, right: 3, top: 8 },
  },
  microsd: {
    role: 'interconnect',
    frontAxis: '-Z',
    pinSide: '+Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'sd_slot', direction: '-Z', rangeMm: 22 },
    keepOutMm: { front: 18, back: 6, left: 3, right: 3, top: 6 },
  },
  level_shifter: {
    role: 'interconnect',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'center_core',
    keepOutMm: { front: 4, back: 4, left: 3, right: 3, top: 6 },
  },

  // --- UI Displays ---
  oled: {
    role: 'ui_display',
    frontAxis: '+Y',
    pinSide: '-Z',
    mountingZone: 'front_panel',
    interactionZone: { kind: 'display_view', direction: '+Y', rangeMm: 50 },
    keepOutMm: { front: 8, back: 6, left: 4, right: 4, top: 18 },
  },
  lcd1602: {
    role: 'ui_display',
    frontAxis: '+Y',
    pinSide: '-X',
    mountingZone: 'front_panel',
    interactionZone: { kind: 'display_view', direction: '+Y', rangeMm: 60 },
    keepOutMm: { front: 8, back: 6, left: 8, right: 4, top: 20 },
  },

  // --- UI Input & Indicators ---
  led: {
    role: 'ui_indicator',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'front_panel',
    keepOutMm: { front: 4, back: 4, left: 3, right: 3, top: 12 },
  },
  button: {
    role: 'ui_input',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'front_panel',
    keepOutMm: { front: 6, back: 4, left: 4, right: 4, top: 14 },
  },
  potentiometer: {
    role: 'ui_input',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'front_panel',
    keepOutMm: { front: 6, back: 4, left: 5, right: 5, top: 16 },
  },
  buzzer: {
    role: 'ui_indicator',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'front_panel',
    keepOutMm: { front: 4, back: 4, left: 3, right: 3, top: 10 },
  },
  neopixel: {
    role: 'ui_indicator',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'front_panel',
    interactionZone: { kind: 'display_view', direction: '+Y', rangeMm: 45 },
    keepOutMm: { front: 5, back: 5, left: 5, right: 5, top: 16 },
  },

  // --- Sensors ---
  hcsr04: {
    role: 'sensing_directional',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'fov_cone', direction: '+Y', rangeMm: 180, coneHalfAngleDeg: 18 },
    keepOutMm: { front: 10, back: 6, left: 4, right: 4, top: 24 },
  },
  pir: {
    role: 'sensing_directional',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'fov_cone', direction: '+Y', rangeMm: 190, coneHalfAngleDeg: 45 },
    keepOutMm: { front: 10, back: 6, left: 5, right: 5, top: 26 },
  },
  radar: {
    role: 'sensing_directional',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'fov_cone', direction: '+Y', rangeMm: 220, coneHalfAngleDeg: 38 },
    keepOutMm: { front: 10, back: 6, left: 4, right: 4, top: 24 },
  },
  dht22: {
    role: 'sensing_ambient',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'edge_facing_target',
    keepOutMm: { front: 6, back: 4, left: 4, right: 4, top: 12 },
  },
  ldr: {
    role: 'sensing_ambient',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'front_panel',
    keepOutMm: { front: 6, back: 4, left: 3, right: 3, top: 12 },
  },
  mq2_gas: {
    role: 'sensing_ambient',
    frontAxis: '+Y',
    pinSide: '+X',
    mountingZone: 'edge_facing_target',
    keepOutMm: { front: 8, back: 6, left: 6, right: 6, top: 16 },
  },
  water_level_sensor: {
    role: 'sensing_contact',
    frontAxis: '+Z',
    pinSide: '-Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'probe_tip', direction: '+Z', rangeMm: 45 },
    keepOutMm: { front: 12, back: 6, left: 3, right: 3, top: 8 },
  },
  soil_moisture: {
    role: 'sensing_contact',
    frontAxis: '+Z',
    pinSide: '-Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'probe_tip', direction: '+Z', rangeMm: 62 },
    keepOutMm: { front: 14, back: 6, left: 3, right: 3, top: 8 },
  },
  ina219: {
    role: 'sensing_contact',
    frontAxis: '-Z',
    pinSide: '+Z',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 6, back: 6, left: 3, right: 3, top: 6 },
  },

  // --- Actuators & Power Drivers ---
  servo: {
    role: 'actuator_motion',
    frontAxis: '+Z',
    pinSide: '-X',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'swing_arc', direction: '+Z', rangeMm: 26, sweepDeg: 180, radiusMm: 22 },
    keepOutMm: { front: 22, back: 6, left: 10, right: 16, top: 14 },
  },
  robot_arm: {
    role: 'actuator_motion',
    frontAxis: '+Z',
    pinSide: '-Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'swing_arc', direction: '+Z', rangeMm: 64, sweepDeg: 180, radiusMm: 52 },
    keepOutMm: { front: 48, back: 10, left: 32, right: 32, top: 24 },
  },
  water_pump: {
    role: 'actuator_fluid',
    frontAxis: '+Z',
    pinSide: '-Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'fluid_pipe', direction: '+Z', rangeMm: 80 },
    keepOutMm: { front: 24, back: 8, left: 12, right: 8, top: 18 },
  },
  dc_fan: {
    role: 'actuator_airflow',
    frontAxis: '+Y',
    pinSide: '+Z',
    mountingZone: 'edge_facing_target',
    interactionZone: { kind: 'airflow', direction: '+Y', rangeMm: 70, radiusMm: 18 },
    keepOutMm: { front: 8, back: 8, left: 6, right: 6, top: 26 },
  },
  relay: {
    role: 'actuator_switch',
    frontAxis: '-X',
    pinSide: '+X',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 8, back: 6, left: 4, right: 4, top: 8 },
  },
  mosfet_driver: {
    role: 'actuator_switch',
    frontAxis: '+X',
    pinSide: '+Z',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 8, back: 4, left: 4, right: 4, top: 8 },
  },
  npn_transistor: {
    role: 'actuator_switch',
    frontAxis: '-Z',
    pinSide: '+Z',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 4, back: 6, left: 3, right: 3, top: 6 },
  },
  motor_driver: {
    role: 'actuator_switch',
    frontAxis: '-Z',
    pinSide: '+Z',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 8, back: 8, left: 8, right: 8, top: 10 },
  },

  // --- Power Sources & Conditioning ---
  battery18650: {
    role: 'power_source',
    frontAxis: '+Z',
    pinSide: '+Z',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 8, back: 4, left: 4, right: 4, top: 6 },
  },
  dc_power_12v: {
    role: 'power_source',
    frontAxis: '+X',
    pinSide: '+X',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 8, back: 10, left: 4, right: 4, top: 6 },
  },
  solar_panel: {
    role: 'power_source',
    frontAxis: '+Y',
    pinSide: '-Z',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 6, back: 8, left: 4, right: 4, top: 20 },
  },
  tp4056_charger: {
    role: 'power_stage',
    frontAxis: '-X',
    pinSide: '+Z',
    mountingZone: 'power_rail_side',
    interactionZone: { kind: 'usb_port', direction: '-X', rangeMm: 14 },
    keepOutMm: { front: 10, back: 6, left: 4, right: 4, top: 6 },
  },
  buck_converter: {
    role: 'power_stage',
    frontAxis: '+X',
    pinSide: 'left_right',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 6, back: 6, left: 6, right: 6, top: 8 },
  },
  boost_converter: {
    role: 'power_stage',
    frontAxis: '+X',
    pinSide: 'left_right',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 6, back: 6, left: 6, right: 6, top: 8 },
  },
  capacitor_module: {
    role: 'power_stage',
    frontAxis: '+X',
    pinSide: 'left_right',
    mountingZone: 'power_rail_side',
    keepOutMm: { front: 5, back: 5, left: 5, right: 5, top: 8 },
  },

  // --- External Stage Test Props ---
  prop_box: {
    role: 'target_prop',
    frontAxis: '+Z',
    pinSide: 'bottom',
    mountingZone: 'external_stage',
    keepOutMm: { front: 6, back: 6, left: 6, right: 6, top: 10 },
  },
  prop_car: {
    role: 'target_prop',
    frontAxis: '+Z',
    pinSide: 'bottom',
    mountingZone: 'external_stage',
    keepOutMm: { front: 8, back: 8, left: 6, right: 6, top: 10 },
  },
  prop_water_tank: {
    role: 'target_prop',
    frontAxis: '+Z',
    pinSide: 'bottom',
    mountingZone: 'external_stage',
    keepOutMm: { front: 8, back: 8, left: 8, right: 8, top: 14 },
  },
};

type RawCatalogItem = Omit<ComponentCatalogItem, keyof ComponentSpatialMeta>;

const RAW_COMPONENT_CATALOG: Record<ComponentType, RawCatalogItem> = {
  rpi_5: {
    type: 'rpi_5',
    nameTh: 'Raspberry Pi 5 (SBC)',
    nameEn: 'Raspberry Pi 5',
    descTh: 'คอมพิวเตอร์บอร์ดเดี่ยวรุ่นใหม่ BCM2712 · 40 ขา GPIO · พอร์ต PCIe, Dual HDMI, Ethernet & USB 3.0',
    descEn: 'Flagship quad-core BCM2712 SBC with 40-pin GPIO, PCIe FFC, dual micro-HDMI, USB 3.0 & GbE.',
    specTag: '40-Pin · Quad 2.4GHz · PCIe',
    category: 'mcu',
    footprintMm: { width: 85, length: 56, height: 17 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.rpi_5),
    mountingHolesMm: [
      { xMm: -39.0, zMm: -24.5, holeDiaMm: 2.75 },
      { xMm: 19.0, zMm: -24.5, holeDiaMm: 2.75 },
      { xMm: -39.0, zMm: 24.5, holeDiaMm: 2.75 },
      { xMm: 19.0, zMm: 24.5, holeDiaMm: 2.75 },
    ],
  },
  rpi_4b: {
    type: 'rpi_4b',
    nameTh: 'Raspberry Pi 4 Model B',
    nameEn: 'Raspberry Pi 4 Model B',
    descTh: 'บอร์ด Linux ยอดนิยม BCM2711 · 40 ขา GPIO · USB-C · Dual micro-HDMI · Wi-Fi & Ethernet',
    descEn: 'Popular quad-core Linux SBC with 40-pin GPIO, USB-C power, Gigabit Ethernet & Wi-Fi shield.',
    specTag: '40-Pin · Linux SBC · USB-C',
    category: 'mcu',
    footprintMm: { width: 85, length: 56, height: 17 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.rpi_4b),
    mountingHolesMm: [
      { xMm: -39.0, zMm: -24.5, holeDiaMm: 2.75 },
      { xMm: 19.0, zMm: -24.5, holeDiaMm: 2.75 },
      { xMm: -39.0, zMm: 24.5, holeDiaMm: 2.75 },
      { xMm: 19.0, zMm: 24.5, holeDiaMm: 2.75 },
    ],
  },
  rpi_zero2w: {
    type: 'rpi_zero2w',
    nameTh: 'Raspberry Pi Zero 2 W',
    nameEn: 'Raspberry Pi Zero 2 W',
    descTh: 'บอร์ด Raspberry Pi ขนาดจิ๋วพิเศษ 65×30 มม. · ชิป RP3A0 4-Core · Wi-Fi/BT · 40 ขา GPIO',
    descEn: 'Ultra-compact 65×30mm quad-core Linux board with RP3A0 SiP, mini-HDMI & 40-pin GPIO.',
    specTag: '40-Pin · Compact 65×30mm',
    category: 'mcu',
    footprintMm: { width: 65, length: 30, height: 11 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.rpi_zero2w),
    mountingHolesMm: [
      { xMm: -29.0, zMm: -11.5, holeDiaMm: 2.75 },
      { xMm: 29.0, zMm: -11.5, holeDiaMm: 2.75 },
      { xMm: -29.0, zMm: 11.5, holeDiaMm: 2.75 },
      { xMm: 29.0, zMm: 11.5, holeDiaMm: 2.75 },
    ],
  },
  rpi_pico_w: {
    type: 'rpi_pico_w',
    nameTh: 'Raspberry Pi Pico W (RP2040)',
    nameEn: 'Raspberry Pi Pico W',
    descTh: 'ไมโครคอนโทรลเลอร์ Dual-Core RP2040 + Wi-Fi · เขียน MicroPython / C++ · 40 ขา GPIO',
    descEn: 'RP2040 dual-core Cortex-M0+ microcontroller with CYW43439 Wi-Fi shield & BOOTSEL.',
    specTag: 'RP2040 · 40-Pin · Wi-Fi',
    category: 'mcu',
    footprintMm: { width: 21, length: 51, height: 11 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.rpi_pico_w),
    mountingHolesMm: [
      { xMm: -5.7, zMm: -23.5, holeDiaMm: 2.1 },
      { xMm: 5.7, zMm: -23.5, holeDiaMm: 2.1 },
      { xMm: -5.7, zMm: 23.5, holeDiaMm: 2.1 },
      { xMm: 5.7, zMm: 23.5, holeDiaMm: 2.1 },
    ],
  },
  arduino_uno: {
    type: 'arduino_uno',
    nameTh: 'Arduino Uno R3 (ATmega328P)',
    nameEn: 'Arduino Uno R3',
    descTh: 'บอร์ดเริ่มต้นยอดนิยมตลอดกาล · ชิป DIP-28 ถอดเปลี่ยนได้ · 32 ช่องต่อสายครบทุกขา (5V)',
    descEn: 'Iconic 5V ATmega328P DIP-28 development board with USB-B, DC barrel jack & 32 female sockets.',
    specTag: 'ATmega328P · 32 Sockets',
    category: 'mcu',
    footprintMm: { width: 68.6, length: 53.4, height: 14.5 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.arduino_uno),
    mountingHolesMm: [
      { xMm: -20.0, zMm: -24.1, holeDiaMm: 3.2 },
      { xMm: 31.8, zMm: -19.0, holeDiaMm: 3.2 },
      { xMm: -19.0, zMm: 24.1, holeDiaMm: 3.2 },
      { xMm: 31.8, zMm: 9.0, holeDiaMm: 3.2 },
    ],
  },
  arduino_mega: {
    type: 'arduino_mega',
    nameTh: 'Arduino Mega 2560',
    nameEn: 'Arduino Mega 2560',
    descTh: 'บอร์ดขนาดใหญ่ขาเยอะพิเศษ 86 ช่องต่อสายครบทุกขา · 4 พอร์ต UART · เหมาะกับแขนกลและเครื่อง CNC',
    descEn: 'Extended ATmega2560 board with all 86 female sockets (54 digital I/O, 16 analog & power).',
    specTag: 'ATmega2560 · 86 Sockets',
    category: 'mcu',
    footprintMm: { width: 101.5, length: 53.3, height: 14.5 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.arduino_mega),
    mountingHolesMm: [
      { xMm: -36.5, zMm: -24.1, holeDiaMm: 3.2 },
      { xMm: 15.5, zMm: -19.0, holeDiaMm: 3.2 },
      { xMm: 45.5, zMm: -24.1, holeDiaMm: 3.2 },
      { xMm: -35.5, zMm: 24.1, holeDiaMm: 3.2 },
      { xMm: 45.5, zMm: 24.1, holeDiaMm: 3.2 },
    ],
  },
  arduino_nano: {
    type: 'arduino_nano',
    nameTh: 'Arduino Nano (USB-C)',
    nameEn: 'Arduino Nano',
    descTh: 'บอร์ด Arduino ทรงเรียวเสียบ Breadboard ได้ทันที · ชิป ATmega328P เอียง 45° · 30 ขาครบ',
    descEn: 'Breadboard-friendly compact ATmega328P board with 45° TQFP MCU, USB-C & all 30 pins.',
    specTag: 'Compact 45×18mm · 30-Pin',
    category: 'mcu',
    footprintMm: { width: 18, length: 45, height: 11 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.arduino_nano),
  },
  esp32_s3: {
    type: 'esp32_s3',
    nameTh: 'ESP32-S3 DevKitC-1 (Dual USB-C)',
    nameEn: 'ESP32-S3 DevKitC-1',
    descTh: 'บอร์ด ESP32 รุ่นใหม่รองรับ AI/Vector · พอร์ต USB-C คู่ · ไฟ RGB บนบอร์ด · 44 ขา GPIO ครบ',
    descEn: 'Next-gen AI-accelerated ESP32-S3-WROOM-1 with dual USB-C ports, onboard RGB LED & all 44 pins.',
    specTag: 'Dual USB-C · AI/BLE5 · 44-Pin',
    category: 'mcu',
    footprintMm: { width: 28, length: 62.7, height: 11.5 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.esp32_s3),
  },
  esp32_c3: {
    type: 'esp32_c3',
    nameTh: 'ESP32-C3 SuperMini (RISC-V)',
    nameEn: 'ESP32-C3 SuperMini',
    descTh: 'บอร์ด ESP32 จิ๋วที่สุดขนาดเท่าหัวแม่มือ 22.5×18 มม. · RISC-V · Wi-Fi/BLE 5 · 16 ขาครบ',
    descEn: 'Thumb-sized RISC-V ESP32-C3 board with ceramic RF antenna, USB-C & all 16 pins.',
    specTag: 'RISC-V · 16-Pin · Wi-Fi',
    category: 'mcu',
    footprintMm: { width: 18, length: 22.5, height: 10 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.esp32_c3),
  },
  esp32_c6: {
    type: 'esp32_c6',
    nameTh: 'ESP32-C6 DevKitC-1 (Wi-Fi 6 + Zigbee)',
    nameEn: 'ESP32-C6 DevKitC-1',
    descTh: 'บอร์ด Smart Home รุ่นใหม่รองรับ Wi-Fi 6, Zigbee 3.0, Thread & Matter · USB-C คู่ · 28 ขาครบ',
    descEn: 'Next-gen Wi-Fi 6, Zigbee 3.0, Thread & Matter RISC-V board with dual USB-C & 28 pins.',
    specTag: 'Wi-Fi 6 · Zigbee · Matter',
    category: 'mcu',
    footprintMm: { width: 25.4, length: 51.8, height: 11.5 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.esp32_c6),
  },
  esp32_cam: {
    type: 'esp32_cam',
    nameTh: 'ESP32-CAM (กล้อง OV2640 + MicroSD)',
    nameEn: 'ESP32-CAM AI-Thinker',
    descTh: 'บอร์ดกล้อง Wi-Fi พร้อมเลนส์ OV2640 2MP, ช่อง MicroSD และไฟแฟลช LED กำลังสูง · 16 ขาครบ',
    descEn: 'Wi-Fi camera board with OV2640 2MP lens, MicroSD slot, high-power flash LED & 16 pins.',
    specTag: 'OV2640 2MP · MicroSD · Flash',
    category: 'mcu',
    footprintMm: { width: 27, length: 40.5, height: 12.5 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.esp32_cam),
  },
  esp8266_nodemcu: {
    type: 'esp8266_nodemcu',
    nameTh: 'NodeMCU ESP8266 V2 (ESP-12E)',
    nameEn: 'NodeMCU ESP8266 V2',
    descTh: 'บอร์ด IoT Wi-Fi ยอดนิยมตลอดกาล · โมดูล ESP-12E · ชิป CP2102 · 30 ขาเสียบ Breadboard ได้',
    descEn: 'Classic Wi-Fi IoT development board with ESP-12E RF shield, CP2102 bridge & 30 pins.',
    specTag: 'ESP-12E · Wi-Fi · 30-Pin',
    category: 'mcu',
    footprintMm: { width: 25.5, length: 48.5, height: 11.5 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.esp8266_nodemcu),
    mountingHolesMm: [
      { xMm: -10.2, zMm: -21.8, holeDiaMm: 2.5 },
      { xMm: 10.2, zMm: -21.8, holeDiaMm: 2.5 },
      { xMm: -10.2, zMm: 21.8, holeDiaMm: 2.5 },
      { xMm: 10.2, zMm: 21.8, holeDiaMm: 2.5 },
    ],
  },
  wemos_d1_mini: {
    type: 'wemos_d1_mini',
    nameTh: 'Wemos D1 Mini (ESP8266 USB-C)',
    nameEn: 'Wemos D1 Mini',
    descTh: 'บอร์ด ESP8266 ขนาดกะทัดรัด 34×25.6 มม. · โมดูล ESP-12F 4MB · พอร์ต USB-C · 16 ขาครบ',
    descEn: 'Compact 34×25.6mm ESP8266 board with ESP-12F shield, USB-C & 16 header pins.',
    specTag: 'ESP-12F · Compact · 16-Pin',
    category: 'mcu',
    footprintMm: { width: 25.6, length: 34.2, height: 11 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.wemos_d1_mini),
  },
  xiao_esp32c3: {
    type: 'xiao_esp32c3',
    nameTh: 'Seeed XIAO ESP32-C3 (บอร์ดจิ๋ว LiPo)',
    nameEn: 'Seeed XIAO ESP32-C3',
    descTh: 'บอร์ดจิ๋วพิเศษขนาด 17.8×21 มม. · RISC-V · ชาร์จแบต LiPo ในตัว · พอร์ต USB-C · 14 ขาครบ',
    descEn: 'Ultra-compact 17.8×21mm Seeed XIAO ESP32-C3 with EMI shield, USB-C & 14 pins.',
    specTag: '21×17.8mm · LiPo · 14-Pin',
    category: 'mcu',
    footprintMm: { width: 17.8, length: 21, height: 10 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.xiao_esp32c3),
  },
  teensy_41: {
    type: 'teensy_41',
    nameTh: 'Teensy 4.1 (ARM Cortex-M7 600MHz)',
    nameEn: 'Teensy 4.1 (600MHz)',
    descTh: 'บอร์ดความเร็วสูงพิเศษ 600MHz ARM Cortex-M7 · ช่อง MicroSD ในตัว · 48 ขา GPIO สำหรับ DSP & หุ่นยนต์',
    descEn: 'Blazing-fast 600MHz ARM Cortex-M7 MCU with native MicroSD slot & 48 I/O pins.',
    specTag: '600MHz M7 · MicroSD · 48-Pin',
    category: 'mcu',
    footprintMm: { width: 18, length: 61, height: 11 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.teensy_41),
  },
  stm32_bluepill: {
    type: 'stm32_bluepill',
    nameTh: 'STM32F103 Blue Pill (ARM)',
    nameEn: 'STM32F103C8T6 Blue Pill',
    descTh: 'บอร์ด ARM Cortex-M3 72MHz สีน้ำเงินคลาสสิก · มีจัมเปอร์ BOOT สีเหลือง · 40 ขาครบ',
    descEn: 'Classic ARM Cortex-M3 72MHz board with 45° STM32F103 chip, BOOT jumpers & all 40 pins.',
    specTag: 'ARM 72MHz · 40-Pin · SWD',
    category: 'mcu',
    footprintMm: { width: 22.8, length: 53, height: 11.5 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.stm32_bluepill),
  },
  microbit_v2: {
    type: 'microbit_v2',
    nameTh: 'BBC micro:bit V2 (5×5 LED)',
    nameEn: 'BBC micro:bit V2',
    descTh: 'บอร์ดเพื่อการเรียนรู้ STEM · จอ LED เมทริกซ์ 5×5 · ปุ่ม A/B · 5 ห่วงใหญ่ + 16 ขาขอบทอง',
    descEn: 'STEM education board with 5×5 red LED matrix, A/B buttons, 5 rings & 16 gold edge pins.',
    specTag: '5×5 LED · 21 Edge Pins',
    category: 'mcu',
    footprintMm: { width: 52, length: 42, height: 9 },
    pins: toCatalogPins(MCU_BOARD_PINOUTS.microbit_v2),
  },
  cad_glb: {
    type: 'cad_glb',
    nameTh: 'โมเดล 3D CAD (KiCad GLB)',
    nameEn: 'KiCad 3D CAD Model (GLB)',
    descTh: 'ชิ้นส่วน 3D CAD ขนาดจริงจากคลัง KiCad STEP/GLB รองรับการจัดวางและออกแบบกล่อง 3 มิติ',
    descEn: 'Real-scale KiCad STEP/GLB 3D CAD component for mechanical layout and enclosure design.',
    specTag: 'KiCad 3D · Draco GLB',
    category: 'board',
    footprintMm: { width: 20, length: 20, height: 8 },
    pins: [],
  },
  breadboard: {
    type: 'breadboard',
    nameTh: 'แผงวงจร Breadboard 400 จุด',
    nameEn: '400-Point Breadboard',
    descTh: 'แผงทดลองไร้บัดกรี 400 จุดเชื่อมต่อจริง พร้อมรางไฟ +/- และแถวสัญญาณต่อวงจรอิสระ',
    descEn: 'Full 400-point solderless prototyping board with dual power rails and 60 terminal tie strips.',
    specTag: '400 รู · รางไฟ +/-',
    category: 'board',
    footprintMm: { width: 55, length: 82.5, height: 8.8 },
    pins: BREADBOARD_SOCKETS.map((s) => ({
      key: s.key,
      label: s.label,
      kind: s.kind,
      busGroup: s.busGroup,
    })),
  },
  led: {
    type: 'led',
    nameTh: 'หลอดไฟ LED 5mm',
    nameEn: '5mm LED + Resistor',
    descTh: 'หลอด LED 5mm พร้อมตัวต้านทานจำกัดกระแส',
    descEn: 'Standard 5mm epoxy dome LED with metallic anode/cathode leads.',
    category: 'output',
    footprintMm: { width: 11, length: 8, height: 12 },
    pins: [
      { key: 'anode', label: 'Anode (+)', kind: 'gpio', defaultGpio: 'D4' },
      { key: 'cathode', label: 'Cathode (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 5.5, lengthMm: 5.5, diameterMm: 5.5 },
  },
  button: {
    type: 'button',
    nameTh: 'ปุ่มกด Tactile Module',
    nameEn: 'Tactile Push Button',
    descTh: 'โมดูลปุ่มกดสวิตช์พร้อมพินต่อสาย',
    descEn: 'Momentary 6x6mm tactile switch mounted on breakout PCB.',
    category: 'input',
    footprintMm: { width: 12.5, length: 12.5, height: 9 },
    pins: [
      { key: 'sig', label: 'Signal', kind: 'gpio', defaultGpio: 'D15' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 7.4, lengthMm: 7.4, diameterMm: 7.4 },
    mountingHolesMm: [
      { xMm: -4.4, zMm: -4.4, holeDiaMm: 2.0 },
      { xMm: 4.4, zMm: -4.4, holeDiaMm: 2.0 },
    ],
  },
  potentiometer: {
    type: 'potentiometer',
    nameTh: 'วอลุ่มหมุน Potentiometer',
    nameEn: 'Rotary Potentiometer',
    descTh: 'ตัวต้านทานปรับค่าได้ 10kΩ สำหรับขา Analog ADC',
    descEn: '10kΩ rotary analog dial with pointer cap and threaded bushing.',
    category: 'input',
    footprintMm: { width: 20.5, length: 22.5, height: 22 },
    pins: [
      { key: 'vcc', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'sig', label: 'WIPER (ADC)', kind: 'gpio', defaultGpio: 'D34' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 7.8, lengthMm: 7.8, diameterMm: 7.8 },
  },
  dht22: {
    type: 'dht22',
    nameTh: 'เซนเซอร์ DHT22',
    nameEn: 'DHT22 Temp/Humidity',
    descTh: 'วัดอุณหภูมิและความชื้นสัมพัทธ์ความแม่นยำสูง',
    descEn: 'Digital ambient temperature & humidity sensor module.',
    category: 'sensor',
    footprintMm: { width: 16, length: 24.5, height: 8.5 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'data', label: 'DATA', kind: 'gpio', defaultGpio: 'D27' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 16, lengthMm: 14 },
    mountingHolesMm: [{ xMm: 0, zMm: -11.5, holeDiaMm: 3.0 }],
  },
  hcsr04: {
    type: 'hcsr04',
    nameTh: 'เซนเซอร์อัลตราโซนิก HC-SR04',
    nameEn: 'HC-SR04 Ultrasonic',
    descTh: 'วัดระยะทางด้วยคลื่นเสียง 2–400 ซม.',
    descEn: 'Dual-transducer ultrasonic distance sensor with crystal oscillator.',
    category: 'sensor',
    footprintMm: { width: 45.5, length: 20.5, height: 15 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'trig', label: 'TRIG', kind: 'gpio', defaultGpio: 'D5' },
      { key: 'echo', label: 'ECHO', kind: 'gpio', defaultGpio: 'D18' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'dual_circle', widthMm: 42, lengthMm: 18, diameterMm: 16.6 },
    mountingHolesMm: [
      { xMm: -20.5, zMm: -8.0, holeDiaMm: 2.0 },
      { xMm: 20.5, zMm: -8.0, holeDiaMm: 2.0 },
      { xMm: -20.5, zMm: 8.0, holeDiaMm: 2.0 },
      { xMm: 20.5, zMm: 8.0, holeDiaMm: 2.0 },
    ],
  },
  servo: {
    type: 'servo',
    nameTh: 'เซอร์โวมอเตอร์ SG90',
    nameEn: 'SG90 Micro Servo',
    descTh: 'มอเตอร์กำหนดองศา 0°–180° พร้อมแขน Horn',
    descEn: '9g geared micro servo motor with spline horn.',
    category: 'actuator',
    footprintMm: { width: 33, length: 13, height: 29 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'sig', label: 'PWM', kind: 'gpio', defaultGpio: 'D13' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 12, lengthMm: 12, diameterMm: 10 },
    mountingHolesMm: [
      { xMm: -14.1, zMm: 0, holeDiaMm: 2.2 },
      { xMm: 14.1, zMm: 0, holeDiaMm: 2.2 },
    ],
  },
  oled: {
    type: 'oled',
    nameTh: 'จอ OLED 0.96" I2C',
    nameEn: '0.96" SSD1306 OLED',
    descTh: 'จอแสดงผลกราฟิก 128×64 พิกเซล',
    descEn: '128×64 monochrome I2C OLED screen module.',
    category: 'display',
    footprintMm: { width: 27.5, length: 27.5, height: 5.5 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'scl', label: 'SCL', kind: 'i2c_scl', defaultGpio: 'D22' },
      { key: 'sda', label: 'SDA', kind: 'i2c_sda', defaultGpio: 'D21' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 24.5, lengthMm: 14.5 },
    mountingHolesMm: [
      { xMm: -11.5, zMm: -11.5, holeDiaMm: 2.2 },
      { xMm: 11.5, zMm: -11.5, holeDiaMm: 2.2 },
      { xMm: -11.5, zMm: 11.5, holeDiaMm: 2.2 },
      { xMm: 11.5, zMm: 11.5, holeDiaMm: 2.2 },
    ],
  },
  lcd1602: {
    type: 'lcd1602',
    nameTh: 'จอ LCD 16×2 I2C',
    nameEn: '16×2 I2C Character LCD',
    descTh: 'จอข้อความ 2 บรรทัด 16 ตัวอักษร พร้อมแบ็คไลท์',
    descEn: 'Classic 16×2 backlit character LCD with I2C backpack.',
    category: 'display',
    footprintMm: { width: 80.5, length: 36.5, height: 12 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'sda', label: 'SDA', kind: 'i2c_sda', defaultGpio: 'D21' },
      { key: 'scl', label: 'SCL', kind: 'i2c_scl', defaultGpio: 'D22' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 71.5, lengthMm: 25.0 },
    mountingHolesMm: [
      { xMm: -37.5, zMm: -15.5, holeDiaMm: 3.0 },
      { xMm: 37.5, zMm: -15.5, holeDiaMm: 3.0 },
      { xMm: -37.5, zMm: 15.5, holeDiaMm: 3.0 },
      { xMm: 37.5, zMm: 15.5, holeDiaMm: 3.0 },
    ],
  },
  buzzer: {
    type: 'buzzer',
    nameTh: 'ลำโพง Piezo Buzzer',
    nameEn: 'Piezo Buzzer',
    descTh: 'ลำโพงสร้างเสียงความถี่จริงด้วย Web Audio',
    descEn: 'Piezo acoustic buzzer playing synthesized frequencies.',
    category: 'output',
    footprintMm: { width: 13, length: 13, height: 10 },
    pins: [
      { key: 'sig', label: 'Signal (+)', kind: 'gpio', defaultGpio: 'D14' },
      { key: 'gnd', label: 'GND (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 8, lengthMm: 8, diameterMm: 7.5 },
  },
  neopixel: {
    type: 'neopixel',
    nameTh: 'วงแหวนไฟ WS2812B RGB',
    nameEn: 'NeoPixel 8-LED Ring',
    descTh: 'หลอด LED RGB ปรับสีอิสระ 8 ดวง',
    descEn: 'Addressable 8-LED WS2812B RGB ring.',
    category: 'output',
    footprintMm: { width: 27.5, length: 27.5, height: 4.5 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'din', label: 'DIN', kind: 'gpio', defaultGpio: 'D26' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 26, lengthMm: 26, diameterMm: 26 },
  },
  relay: {
    type: 'relay',
    nameTh: 'โมดูลรีเลย์ 1 ช่อง 5V',
    nameEn: '1-Ch 5V Relay Module',
    descTh: 'สวิตช์ตัดต่อโหลดกำลังสูงพร้อมเทอร์มินัลสกรู',
    descEn: 'Opto-isolated 10A relay breakout with screw terminals.',
    category: 'actuator',
    footprintMm: { width: 43.5, length: 17.5, height: 18 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'in', label: 'IN', kind: 'gpio', defaultGpio: 'D25' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'no', label: 'NO (Normally Open)', kind: 'gpio' },
      { key: 'com', label: 'COM (Common)', kind: 'power5v' },
      { key: 'nc', label: 'NC (Normally Closed)', kind: 'gpio' },
    ],
    mountingHolesMm: [
      { xMm: -19.2, zMm: -6.3, holeDiaMm: 3.0 },
      { xMm: 19.2, zMm: -6.3, holeDiaMm: 3.0 },
      { xMm: -19.2, zMm: 6.3, holeDiaMm: 3.0 },
      { xMm: 19.2, zMm: 6.3, holeDiaMm: 3.0 },
    ],
  },
  ldr: {
    type: 'ldr',
    nameTh: 'เซนเซอร์วัดแสง LDR',
    nameEn: 'LDR Light Sensor',
    descTh: 'ตรวจจับความสว่างแสงแวดล้อม (Analog/Digital)',
    descEn: 'CdS photoresistor breakout module with comparator trimmer.',
    category: 'sensor',
    footprintMm: { width: 14.5, length: 32.5, height: 7 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'ao', label: 'AO (ADC)', kind: 'gpio', defaultGpio: 'D35' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 6.5, lengthMm: 6.5, diameterMm: 6.5 },
    mountingHolesMm: [{ xMm: 0, zMm: -5.2, holeDiaMm: 3.0 }],
  },
  pir: {
    type: 'pir',
    nameTh: 'เซนเซอร์ตรวจจับความเคลื่อนไหว PIR',
    nameEn: 'HC-SR501 PIR Motion',
    descTh: 'ตรวจจับการเคลื่อนไหวด้วยรังสีอินฟราเรดพร้อมเลนส์ Fresnel',
    descEn: 'Passive infrared motion detector with dome Fresnel lens.',
    category: 'sensor',
    footprintMm: { width: 32.5, length: 24.5, height: 25 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'out', label: 'OUT', kind: 'gpio', defaultGpio: 'D33' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 23.5, lengthMm: 23.5, diameterMm: 23.5 },
    mountingHolesMm: [
      { xMm: -14.0, zMm: 0, holeDiaMm: 2.2 },
      { xMm: 14.0, zMm: 0, holeDiaMm: 2.2 },
    ],
  },
  microsd: {
    type: 'microsd',
    nameTh: 'โมดูลอ่าน MicroSD Card',
    nameEn: 'MicroSD SPI Reader',
    descTh: 'บันทึกข้อมูล Data Logger ลงการ์ด MicroSD ผ่าน SPI',
    descEn: 'SPI MicroSD card reader/writer with stainless push-push slot.',
    category: 'board',
    footprintMm: { width: 24.5, length: 42.5, height: 6 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'cs', label: 'CS', kind: 'gpio', defaultGpio: 'D5' },
      { key: 'sck', label: 'SCK', kind: 'gpio', defaultGpio: 'D18' },
      { key: 'mosi', label: 'MOSI', kind: 'gpio', defaultGpio: 'D23' },
      { key: 'miso', label: 'MISO', kind: 'gpio', defaultGpio: 'D19' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    mountingHolesMm: [
      { xMm: -9.8, zMm: -18.5, holeDiaMm: 2.5 },
      { xMm: 9.8, zMm: -18.5, holeDiaMm: 2.5 },
      { xMm: -9.8, zMm: 18.5, holeDiaMm: 2.5 },
      { xMm: 9.8, zMm: 18.5, holeDiaMm: 2.5 },
    ],
  },
  battery18650: {
    type: 'battery18650',
    nameTh: 'รางถ่านแบตเตอรี่ 18650',
    nameEn: '18650 Battery Pack',
    descTh: 'แหล่งจ่ายไฟพกพา Li-Ion 18650 สำหรับงานโปรเจกต์ไร้สาย',
    descEn: 'Single-cell 18650 Li-Ion battery cradle with power leads.',
    category: 'power',
    footprintMm: { width: 21.5, length: 80.5, height: 21 },
    pins: [
      { key: 'vcc', label: 'POS (+)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'NEG (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  radar: {
    type: 'radar',
    nameTh: 'เซนเซอร์เรดาร์ 24GHz (mmWave)',
    nameEn: 'RCWL / 24GHz mmWave Radar',
    descTh: 'ตรวจจับวัตถุและการเคลื่อนไหวด้วยคลื่นไมโครเวฟ 24GHz เชื่อมกับวัตถุจำลอง 3D',
    descEn: 'Microwave Doppler / 24GHz radar presence & obstacle sensor coupled to 3D props.',
    category: 'sensor',
    footprintMm: { width: 36, length: 18, height: 6.5 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'out', label: 'OUT', kind: 'gpio', defaultGpio: 'D32' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 34, lengthMm: 16 },
    mountingHolesMm: [
      { xMm: -15.5, zMm: 0, holeDiaMm: 2.2 },
      { xMm: 15.5, zMm: 0, holeDiaMm: 2.2 },
    ],
  },
  water_pump: {
    type: 'water_pump',
    nameTh: 'ปั๊มน้ำจิ๋ว DC 5V + ท่อซิลิโคน',
    nameEn: 'Mini 5V DC Water Pump',
    descTh: 'ปั๊มน้ำขนาดเล็กควบคุมผ่าน GPIO/PWM สูบน้ำเข้าถังจำลอง 3D ได้จริง',
    descEn: 'Submersible mini 5V DC pump with silicone hose; visibly fills placed 3D Water Tanks.',
    category: 'actuator',
    footprintMm: { width: 28, length: 34, height: 34 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'in', label: 'CTRL (IN)', kind: 'gpio', defaultGpio: 'D26' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  robot_arm: {
    type: 'robot_arm',
    nameTh: 'แขนกลหยิบจับ 2 แกน (Robotic Arm)',
    nameEn: '2-DOF Servo Robotic Gripper Arm',
    descTh: 'แขนกลตั้งโต๊ะควบคุมฐานหมุนและปากคีบด้วยสัญญาณ Servo/PWM 2 ช่อง',
    descEn: 'Desktop articulated robotic arm with rotating base and dual-jaw servo gripper.',
    category: 'actuator',
    footprintMm: { width: 38, length: 38, height: 48 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'base', label: 'BASE (PWM)', kind: 'gpio', defaultGpio: 'D13' },
      { key: 'grip', label: 'GRIP (PWM)', kind: 'gpio', defaultGpio: 'D12' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  prop_box: {
    type: 'prop_box',
    nameTh: 'วัตถุทรงเหลี่ยมทดสอบ (Test Cube)',
    nameEn: 'Test Obstacle Cube',
    descTh: 'บล็อกสี่เหลี่ยมสำหรับลากทดสอบระยะหน้าเซนเซอร์ Ultrasonic, Radar และแขนกล',
    descEn: 'Draggable calibration cube for real-time Ultrasonic, Radar, and Robotic Arm testing.',
    category: 'prop',
    footprintMm: { width: 24, length: 24, height: 24 },
    pins: [],
  },
  prop_car: {
    type: 'prop_car',
    nameTh: 'รถจำลองทดสอบ (Mini Test Rover)',
    nameEn: 'Mini Test Rover Car',
    descTh: 'รถจำลอง 4 ล้อสำหรับลากทดสอบการตรวจจับวัตถุเคลื่อนที่หน้าเรดาร์และอัลตราโซนิก',
    descEn: 'Draggable 4-wheel miniature rover for live Radar, Ultrasonic, and PIR obstacle testing.',
    category: 'prop',
    footprintMm: { width: 26, length: 42, height: 19 },
    pins: [],
  },
  prop_water_tank: {
    type: 'prop_water_tank',
    nameTh: 'ถังน้ำใสจำลอง (Water Tank)',
    nameEn: 'Transparent Water Tank',
    descTh: 'ถังน้ำอะคริลิกใสพร้อมสเกลวัดระดับ ระดับน้ำจะเพิ่มขึ้นจริงเมื่อเปิดปั๊มน้ำ 5V',
    descEn: 'Graduated acrylic tank with dynamic 3D water level that fills live when a 5V Pump runs.',
    category: 'prop',
    footprintMm: { width: 38, length: 38, height: 34 },
    pins: [],
  },
  mosfet_driver: {
    type: 'mosfet_driver',
    nameTh: 'โมดูลทรานซิสเตอร์ MOSFET (IRLZ44N)',
    nameEn: 'MOSFET Power Driver Module',
    descTh: 'สวิตช์กำลัง N-Channel Logic-Level MOSFET พร้อมไดโอด Flyback ป้องกันไฟย้อนสำหรับปั๊มน้ำและมอเตอร์',
    descEn: 'Logic-level N-Channel MOSFET driver with flyback diode & gate resistor for safely switching pumps/motors.',
    specTag: 'IRLZ44N · 30A · Flyback',
    category: 'actuator',
    footprintMm: { width: 24, length: 19, height: 11.5 },
    pins: [
      { key: 'sig', label: 'SIG (Gate PWM)', kind: 'gpio', defaultGpio: 'D26' },
      { key: 'vcc', label: 'VIN (+5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'out', label: 'LOAD (Drain)', kind: 'gpio' },
    ],
    mountingHolesMm: [
      { xMm: -9.5, zMm: -7.0, holeDiaMm: 2.2 },
      { xMm: 9.5, zMm: 7.0, holeDiaMm: 2.2 },
    ],
  },
  npn_transistor: {
    type: 'npn_transistor',
    nameTh: 'โมดูลทรานซิสเตอร์ NPN (2N2222)',
    nameEn: 'NPN Transistor Switch (2N2222)',
    descTh: 'ทรานซิสเตอร์สวิตช์กระแสต่ำ-กลาง พร้อมตัวต้านทานขา Base 1kΩ สำหรับรีเลย์และบัซเซอร์',
    descEn: 'NPN BJT low-side driver breakout with 1kΩ base resistor and protection diode.',
    specTag: '2N2222 · 800mA · 1kΩ Base',
    category: 'actuator',
    footprintMm: { width: 18, length: 20, height: 11 },
    pins: [
      { key: 'base', label: 'BASE (Signal)', kind: 'gpio', defaultGpio: 'D25' },
      { key: 'collector', label: 'LOAD (Collector)', kind: 'gpio' },
      { key: 'vcc', label: 'VCC (+5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND (Emitter)', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  motor_driver: {
    type: 'motor_driver',
    nameTh: 'บอร์ดขับมอเตอร์ L298N Dual H-Bridge',
    nameEn: 'L298N Dual H-Bridge Driver',
    descTh: 'โมดูลขับมอเตอร์ DC และปั๊มน้ำ 2 ช่องกำลังสูง พร้อมฮีทซิงค์และเรกูเลเตอร์ 5V (78M05)',
    descEn: 'Dual H-Bridge motor/pump driver with aluminum heatsink, flyback diodes & onboard 78M05 5V regulator.',
    specTag: 'L298N · Dual 2A · 78M05',
    category: 'actuator',
    footprintMm: { width: 44, length: 44, height: 27 },
    pins: [
      { key: 'ena', label: 'ENA (PWM A)', kind: 'gpio', defaultGpio: 'D25' },
      { key: 'in1', label: 'IN1', kind: 'gpio', defaultGpio: 'D26' },
      { key: 'in2', label: 'IN2', kind: 'gpio', defaultGpio: 'D27' },
      { key: 'in3', label: 'IN3', kind: 'gpio', defaultGpio: 'D14' },
      { key: 'in4', label: 'IN4', kind: 'gpio', defaultGpio: 'D12' },
      { key: 'enb', label: 'ENB (PWM B)', kind: 'gpio', defaultGpio: 'D13' },
      { key: 'vcc', label: '5V Logic', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'out_a', label: 'OUT A (Motor+)', kind: 'gpio' },
      { key: 'out_b', label: 'OUT B (Motor+)', kind: 'gpio' },
    ],
    mountingHolesMm: [
      { xMm: -19.0, zMm: -19.0, holeDiaMm: 3.0 },
      { xMm: 19.0, zMm: -19.0, holeDiaMm: 3.0 },
      { xMm: -19.0, zMm: 19.0, holeDiaMm: 3.0 },
      { xMm: 19.0, zMm: 19.0, holeDiaMm: 3.0 },
    ],
  },
  water_level_sensor: {
    type: 'water_level_sensor',
    nameTh: 'เซนเซอร์วัดระดับน้ำ (Liquid Level + LM393)',
    nameEn: 'Water Level Sensor Module',
    descTh: 'หัววัดระดับน้ำแบบรางทองแดงขนานพร้อมชิป LM393 อ่านระดับน้ำในถังแบบ Analog/Digital จริง',
    descEn: 'Parallel copper probe liquid level sensor with LM393 comparator reading live tank depth.',
    specTag: 'Analog + DO · LM393',
    category: 'sensor',
    footprintMm: { width: 20, length: 62, height: 8.5 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'ao', label: 'AO (Analog)', kind: 'gpio', defaultGpio: 'D34' },
      { key: 'do', label: 'DO (Alert)', kind: 'gpio', defaultGpio: 'D35' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    mountingHolesMm: [
      { xMm: -7.0, zMm: -26.0, holeDiaMm: 2.5 },
      { xMm: 7.0, zMm: -26.0, holeDiaMm: 2.5 },
    ],
  },
  soil_moisture: {
    type: 'soil_moisture',
    nameTh: 'เซนเซอร์ความชื้นดินแบบ Capacitive v1.2',
    nameEn: 'Capacitive Soil Moisture v1.2',
    descTh: 'เซนเซอร์วัดความชื้นในดินไม่เป็นสนิม ใช้ชิป NE555 และเรกูเลเตอร์ 3.3V',
    descEn: 'Corrosion-resistant capacitive soil moisture probe with onboard NE555 timer IC.',
    specTag: 'NE555 · 3.3V Analog',
    category: 'sensor',
    footprintMm: { width: 22, length: 96, height: 6.5 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'ao', label: 'AOUT (ADC)', kind: 'gpio', defaultGpio: 'D34' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  ina219: {
    type: 'ina219',
    nameTh: 'เซนเซอร์วัดกระแส/แรงดัน I2C (INA219)',
    nameEn: 'INA219 I2C Current/Power Sensor',
    descTh: 'วัดแรงดัน กระแส และกำลังไฟฟ้าผ่านบัส I2C ด้วยตัวต้านทานชันต์ R100 (0.1Ω)',
    descEn: 'High-side I2C voltage, current & power monitor with 0.1Ω precision shunt.',
    specTag: 'I2C 0x40 · 26V 3.2A',
    category: 'sensor',
    footprintMm: { width: 25.5, length: 22.5, height: 6.0 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'scl', label: 'SCL', kind: 'i2c_scl', defaultGpio: 'D22' },
      { key: 'sda', label: 'SDA', kind: 'i2c_sda', defaultGpio: 'D21' },
      { key: 'vin_p', label: 'VIN+ (Source)', kind: 'power5v' },
      { key: 'vin_m', label: 'VIN- (Load)', kind: 'power5v' },
    ],
    mountingHolesMm: [
      { xMm: -10.2, zMm: -8.8, holeDiaMm: 2.2 },
      { xMm: 10.2, zMm: -8.8, holeDiaMm: 2.2 },
    ],
  },
  solar_panel: {
    type: 'solar_panel',
    nameTh: 'แผงโซลาร์เซลล์ Monocrystalline 6V',
    nameEn: '6V Monocrystalline Solar Panel',
    descTh: 'แผงโซลาร์เซลล์ 6V 1W พร้อมไดโอดกันไฟย้อนและขาอ่านแรงดันแสงแดด (ADC)',
    descEn: '6V 1W monocrystalline PV cell with Schottky blocking diode and solar voltage sense pin.',
    specTag: '6V PV · 160mA · Sense',
    category: 'power',
    footprintMm: { width: 60, length: 48, height: 6.0 },
    pins: [
      { key: 'vpos', label: 'V+ (6V Out)', kind: 'power5v' },
      { key: 'sense', label: 'VSENSE (ADC)', kind: 'gpio', defaultGpio: 'D35' },
      { key: 'gnd', label: 'GND (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 56, lengthMm: 44 },
  },
  tp4056_charger: {
    type: 'tp4056_charger',
    nameTh: 'โมดูลชาร์จแบต Solar/USB-C (TP4056)',
    nameEn: 'TP4056 Li-Ion Charger + DW01',
    descTh: 'บอร์ดชาร์จและป้องกันแบตเตอรี่ 18650 (DW01A + USB-C) รับไฟจากโซลาร์เซลล์หรือ USB 5V',
    descEn: '1A Li-Ion charger with DW01A protection & CHRG/DONE LEDs for solar + 18650 packs.',
    specTag: 'TP4056 · DW01A · 1A',
    category: 'power',
    footprintMm: { width: 28, length: 18, height: 5.5 },
    pins: [
      { key: 'in_pos', label: 'IN+ (5V/Solar)', kind: 'power5v' },
      { key: 'bat_pos', label: 'B+ (Battery+)', kind: 'power5v' },
      { key: 'out_pos', label: 'OUT+ (5V/VIN)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  buck_converter: {
    type: 'buck_converter',
    nameTh: 'โมดูลแปลงไฟ Step-Down 5V (LM2596)',
    nameEn: 'LM2596 DC-DC Buck Regulator',
    descTh: 'โมดูลลดแรงดัน DC-DC 3A จ่ายไฟ 5V เสถียรให้เซอร์โว ปั๊มน้ำ และบอร์ดควบคุม',
    descEn: 'High-efficiency 3A DC-DC step-down converter providing clean regulated 5V to servos & motors.',
    specTag: 'LM2596 · 3A · 5V Reg',
    category: 'power',
    footprintMm: { width: 43, length: 21, height: 14 },
    pins: [
      { key: 'in_pos', label: 'IN+ (7-24V)', kind: 'power5v' },
      { key: 'out_pos', label: 'OUT+ (5V Reg)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
    mountingHolesMm: [
      { xMm: -17.5, zMm: 7.0, holeDiaMm: 3.0 },
      { xMm: 17.5, zMm: -7.0, holeDiaMm: 3.0 },
    ],
  },
  boost_converter: {
    type: 'boost_converter',
    nameTh: 'โมดูลเพิ่มแรงดัน 3.7V → 5V (MT3608)',
    nameEn: 'MT3608 5V Step-Up Boost Converter',
    descTh: 'แปลงไฟแบตเตอรี่ 18650 (3.7V) จาก TP4056 เป็นไฟ 5V คงที่ 2A สำหรับ ESP32 VIN, เซอร์โว และเซนเซอร์ 5V',
    descEn: '2A DC-DC step-up boost regulator converting 3.7V Li-Ion / TP4056 output into regulated 5V for servos & VIN.',
    specTag: 'MT3608 · 2A · 3.7→5V',
    category: 'power',
    footprintMm: { width: 36, length: 17, height: 11.5 },
    pins: [
      { key: 'in_pos', label: 'VIN+ (3-4.2V)', kind: 'power5v' },
      { key: 'in_neg', label: 'VIN- (GND)', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'out_pos', label: 'VOUT+ (5V Reg)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'out_neg', label: 'VOUT- (GND)', kind: 'gnd' },
    ],
  },
  dc_power_12v: {
    type: 'dc_power_12v',
    nameTh: 'แหล่งจ่ายไฟ 12V 2A DC / แพ็คแบต 3S',
    nameEn: '12V 2A DC Power Supply / 3S Pack',
    descTh: 'แหล่งจ่ายไฟหลัก 12V DC พร้อมหัวแจ็คและสวิตช์ เปิด-ปิด สำหรับจ่ายให้ Buck Converter LM2596 และบอร์ดขับมอเตอร์',
    descEn: 'Regulated 12V 2A DC barrel supply with power switch for feeding LM2596 Buck Converters & L298N drivers.',
    specTag: '12V DC · 2A · Switch',
    category: 'power',
    footprintMm: { width: 44, length: 26, height: 16 },
    pins: [
      { key: 'vcc', label: '+12V OUT', kind: 'power5v' },
      { key: 'gnd', label: 'GND (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  level_shifter: {
    type: 'level_shifter',
    nameTh: 'ชิปแปลงระดับสัญญาณ 3.3V ↔ 5V (BSS138)',
    nameEn: '4-Ch Logic Level Shifter (BSS138)',
    descTh: 'โมดูล MOSFET BSS138 แปลงลอจิก 5V ↔ 3.3V แบบสองทิศทาง ป้องกันขา GPIO ESP32 เสียหายจากเซนเซอร์ 5V',
    descEn: '4-channel bi-directional BSS138 MOSFET level shifter protecting 3.3V ESP32 GPIOs from 5V sensors/LCDs.',
    specTag: 'BSS138 · 3.3V↔5V',
    category: 'board',
    footprintMm: { width: 17, length: 14, height: 9 },
    pins: [
      { key: 'hv', label: 'HV (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'lv', label: 'LV (3.3V)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'hv1', label: 'HV1 (5V Sig)', kind: 'gpio' },
      { key: 'lv1', label: 'LV1 (3.3V GPIO)', kind: 'gpio', defaultGpio: 'D18' },
      { key: 'hv2', label: 'HV2 (5V Sig)', kind: 'gpio' },
      { key: 'lv2', label: 'LV2 (3.3V GPIO)', kind: 'gpio' },
    ],
  },
  capacitor_module: {
    type: 'capacitor_module',
    nameTh: 'ชุดคาปาซิเตอร์กรองไฟ 470µF + ไดโอดกันไฟย้อน',
    nameEn: '470µF Decoupling Cap + 1N5819 Flyback',
    descTh: 'บอร์ดกรองไฟกระชาก 470µF และไดโอด Schottky 1N5819 ป้องกันแรงดันตก (Brownout) และไฟย้อนจากปั๊มน้ำ/มอเตอร์',
    descEn: '470µF bulk electrolytic capacitor & 1N5819 Schottky flyback diode protecting ESP32 from motor back-EMF & brownouts.',
    specTag: '470µF · 1N5819 · Anti-EMF',
    category: 'power',
    footprintMm: { width: 24, length: 16, height: 14 },
    pins: [
      { key: 'vcc', label: '5V IN (+)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND (-)', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'load_pos', label: 'FILT+ (Load)', kind: 'power5v' },
      { key: 'load_neg', label: 'FILT- (GND)', kind: 'gnd' },
    ],
  },
  dc_fan: {
    type: 'dc_fan',
    nameTh: 'พัดลมระบายความร้อน Brushless 5V (40mm)',
    nameEn: '40mm Brushless DC Cooling Fan',
    descTh: 'พัดลมระบายอากาศ 7 ใบพัด ควบคุมความเร็วรอบได้ผ่าน MOSFET / ทรานซิสเตอร์ / รีเลย์ สำหรับระบบเรือนกระจกและตู้คุม',
    descEn: '7-blade 40mm brushless DC cooling fan driven via MOSFET, NPN transistor, or relay with live spinning animation.',
    specTag: '5V DC · 40mm · PWM',
    category: 'actuator',
    footprintMm: { width: 40, length: 40, height: 12 },
    pins: [
      { key: 'in', label: 'DRIVE / PWM', kind: 'gpio', defaultGpio: 'D26' },
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 36, lengthMm: 36, diameterMm: 36 },
    mountingHolesMm: [
      { xMm: -16, zMm: -16, holeDiaMm: 3.2 },
      { xMm: 16, zMm: -16, holeDiaMm: 3.2 },
      { xMm: -16, zMm: 16, holeDiaMm: 3.2 },
      { xMm: 16, zMm: 16, holeDiaMm: 3.2 },
    ],
  },
  mq2_gas: {
    type: 'mq2_gas',
    nameTh: 'เซนเซอร์ตรวจจับแก๊สและควัน (MQ-2)',
    nameEn: 'MQ-2 Smoke & Gas Sensor Module',
    descTh: 'ตรวจจับแก๊สไวไฟ LPG ควัน และมีเทน พร้อมหัวตะแกรงสเตนเลสและขา AO (อนาล็อก) / DO (ดิจิทัล)',
    descEn: 'Combustible gas & smoke detector with stainless wire-mesh dome, LM393 comparator, and AO/DO outputs.',
    specTag: 'MQ-2 · LPG/Smoke · ADC',
    category: 'sensor',
    footprintMm: { width: 32, length: 20, height: 22 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'ao', label: 'AO (Analog)', kind: 'gpio', defaultGpio: 'D32' },
      { key: 'do', label: 'DO (Alert)', kind: 'gpio' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 19, lengthMm: 19, diameterMm: 19 },
  },
};

export const COMPONENT_CATALOG: Record<ComponentType, ComponentCatalogItem> = (
  Object.keys(RAW_COMPONENT_CATALOG) as ComponentType[]
).reduce(
  (acc, key) => {
    acc[key] = {
      ...RAW_COMPONENT_CATALOG[key],
      ...CATALOG_SPATIAL_METADATA[key],
    };
    return acc;
  },
  {} as Record<ComponentType, ComponentCatalogItem>,
);

/**
 * Returns the canonical spatial & physical metadata for any catalog component type.
 */
export function getCatalogSpatialMeta(type: ComponentType): ComponentSpatialMeta {
  return CATALOG_SPATIAL_METADATA[type];
}

/**
 * Returns the true physical footprint (mm) of any placed component, dynamically
 * resolving KiCad/GLB dimensions when `comp.type === 'cad_glb'`.
 */
export function getComponentFootprintMm(
  comp: Pick<PlacedComponent, 'type' | 'cadAssetId'>,
): { width: number; length: number; height: number } {
  if (comp.type === 'cad_glb' && comp.cadAssetId) {
    return getGlbFootprintMm(comp.cadAssetId);
  }
  return COMPONENT_CATALOG[comp.type]?.footprintMm ?? { width: 20, length: 20, height: 10 };
}

/**
 * Returns the electrical/visual pin list for any placed component, dynamically
 * resolving KiCad/GLB pin layouts when `comp.type === 'cad_glb'`.
 */
export function getComponentPinDefs(
  comp: Pick<PlacedComponent, 'type' | 'cadAssetId'>,
): ComponentPinDef[] {
  if (comp.type === 'cad_glb' && comp.cadAssetId) {
    return getGlbPins(comp.cadAssetId);
  }
  return COMPONENT_CATALOG[comp.type]?.pins ?? [];
}

/**
 * Returns localized display title for any placed component (including KiCad GLB models).
 */
export function getComponentDisplayName(
  comp: Pick<PlacedComponent, 'type' | 'cadAssetId'>,
  lang: 'th' | 'en',
): string {
  if (comp.type === 'cad_glb' && comp.cadAssetId) {
    const asset = getGlbAssetById(comp.cadAssetId);
    if (asset) return lang === 'th' ? asset.nameTh : asset.nameEn;
  }
  const item = COMPONENT_CATALOG[comp.type];
  return lang === 'th' ? item.nameTh : item.nameEn;
}

const ESP32_OUTPUT_SAFE_POOL = [4, 5, 13, 14, 15, 16, 17, 18, 19, 23, 25, 26, 27, 32, 33, 2];
const ESP32_ADC_ANALOG_POOL = [34, 35, 36, 39, 32, 33, 25, 26, 27, 14, 13, 4, 15];

function gpioToEsp32Label(gpio: number): string {
  const pin = ESP32_PINS.find((p) => p.gpio === gpio);
  return pin ? pin.label : `D${gpio}`;
}

function isAnalogSensorPin(compType: ComponentType, pinKey: string): boolean {
  if (pinKey === 'ao' || pinKey === 'sense') return true;
  if (compType === 'potentiometer' && pinKey === 'sig') return true;
  return false;
}

/**
 * Computes a collision-free ESP32 pinMap for a newly placed component so adding
 * multiple LEDs, servos, or sensors automatically picks unused GPIOs while
 * respecting ESP32 input-only restrictions and sharing power/I2C rails.
 */
export function autoAssignComponentPinMap(
  type: ComponentType,
  existingComponents: PlacedComponent[],
  extraWires: Array<{ from: { kind: string; pinLabel?: string }; to: { kind: string; pinLabel?: string } }> = [],
): Record<string, string> {
  const spec = COMPONENT_CATALOG[type];
  if (!spec) return {};

  const usedGpios = new Set<number>();
  for (const c of existingComponents) {
    for (const espPin of Object.values(c.pinMap)) {
      const g = extractGpioNumber(espPin);
      if (g !== null) usedGpios.add(g);
    }
  }
  for (const w of extraWires) {
    if (w.from.kind === 'esp32' && w.from.pinLabel) {
      const g = extractGpioNumber(w.from.pinLabel);
      if (g !== null) usedGpios.add(g);
    }
    if (w.to.kind === 'esp32' && w.to.pinLabel) {
      const g = extractGpioNumber(w.to.pinLabel);
      if (g !== null) usedGpios.add(g);
    }
  }

  const pinMap: Record<string, string> = {};
  for (const pin of spec.pins) {
    if (pin.defaultGpio === undefined) continue;
    const rawDefault = String(pin.defaultGpio);

    // Power rails and I2C buses share safely
    if (
      pin.kind === 'power3v3' ||
      pin.kind === 'power5v' ||
      pin.kind === 'gnd' ||
      pin.kind === 'i2c_sda' ||
      pin.kind === 'i2c_scl'
    ) {
      pinMap[pin.key] = rawDefault;
      continue;
    }

    const defaultNum = extractGpioNumber(rawDefault);
    if (defaultNum !== null && !usedGpios.has(defaultNum)) {
      pinMap[pin.key] = rawDefault;
      usedGpios.add(defaultNum);
      continue;
    }

    const pool = isAnalogSensorPin(type, pin.key) ? ESP32_ADC_ANALOG_POOL : ESP32_OUTPUT_SAFE_POOL;
    const freeGpio = pool.find((g) => !usedGpios.has(g));
    if (freeGpio !== undefined) {
      pinMap[pin.key] = gpioToEsp32Label(freeGpio);
      usedGpios.add(freeGpio);
    } else {
      pinMap[pin.key] = rawDefault;
    }
  }

  return pinMap;
}


