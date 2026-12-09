import {
  COMPONENT_CATALOG,
  ESP32_PINS,
  extractGpioNumber,
  findBreadboardSocket,
  findPinByLabel,
  getComponentPinDefs,
} from './esp32Pinout';
import {
  BoardPose,
  ComponentPinDef,
  ComponentType,
  PinRuntimeState,
  PlacedComponent,
  WireConnection,
  WireEndpointRef,
} from './types';
import {
  PinMatingReport,
  resolveAllDirectMatedConnections,
} from './pinMatingPhysics';

// ---------------------------------------------------------------------------
// ESP32 Hardware Electrical Constraints (Espressif Schematic Checklist)
// ---------------------------------------------------------------------------

/** GPIOs 34, 35, 36 (VP), 39 (VN) are strictly INPUT-ONLY on ESP32 (no output driver, no internal pull-up/pull-down). */
export const ESP32_INPUT_ONLY_GPIOS: ReadonlySet<number> = new Set([34, 35, 36, 39]);

/** GPIOs 6..11 are wired internally to SPI Flash on ESP32-WROOM-32 and must not be used as general GPIO. */
export const ESP32_FLASH_GPIOS: ReadonlySet<number> = new Set([6, 7, 8, 9, 10, 11]);

/** Strapping pins that affect boot mode / flash voltage on reset. */
export const ESP32_STRAPPING_GPIOS: ReadonlySet<number> = new Set([0, 2, 5, 12, 15]);

export type ElectricalPinRole =
  | 'power_source'
  | 'power_in'
  | 'gnd'
  | 'input'
  | 'output'
  | 'io'
  | 'input_only'
  | 'adc'
  | 'i2c'
  | 'bus'
  | 'enable';

export type SimulationSupportTier = 'live_sim' | 'power_passive' | 'visual_cad_only';

export interface ComponentSimulationSupport {
  tier: SimulationSupportTier;
  badgeTh: string;
  badgeEn: string;
  reasonTh: string;
  reasonEn: string;
}

export interface CircuitNet {
  id: number;
  nodes: string[];
  esp32Pins: string[];
  esp32Gpios: number[];
  isPowered: boolean;
  isGround: boolean;
  voltageHint: '5V' | '3.3V' | '12V' | 'GND' | 'SIGNAL' | 'FLOATING';
}

export interface CircuitNetlist {
  boardPresent: boolean;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  nets: CircuitNet[];
  nodeToNetId: Map<string, number>;
  poweredNetIds: Set<number>;
  groundNetIds: Set<number>;
  primaryMcuId?: string | null;
  directMatingWarnings?: WiringAuditWarning[];
  pinMatingReports?: Record<string, PinMatingReport>;
}

export interface ComponentPowerCheck {
  powered: boolean;
  hasVcc: boolean;
  hasGnd: boolean;
  missingPins: string[];
  reasonTh?: string;
  reasonEn?: string;
}

export interface WiringAuditWarning {
  id: string;
  compId?: string;
  severity: 'error' | 'warning';
  messageTh: string;
  messageEn: string;
}

// ---------------------------------------------------------------------------
// Button Hover-Lift Guard (Shared between 3D Workbench and Unit Tests)
// ---------------------------------------------------------------------------

const BUTTON_SUBPART_PATTERN = /(^|_)(btn|button|switch|sw_push|en_btn|boot_btn|pwr_btn)($|_)/i;

/**
 * Returns true if a board sub-part ID represents a tactile/push button that must
 * NEVER lift away from the cursor on hover.
 */
export function isButtonSubpart(subpartId: string): boolean {
  return BUTTON_SUBPART_PATTERN.test(subpartId);
}

/**
 * Returns true if a placed 3D component should smoothly lift on hover.
 * Boards, breadboards, and standalone push-buttons stay grounded so clicking/pressing is stable.
 */
export function shouldHoverLiftComponent(comp: Pick<PlacedComponent, 'type'>): boolean {
  if (comp.type === 'breadboard' || comp.type === 'button') return false;
  const spec = COMPONENT_CATALOG[comp.type];
  if (spec?.category === 'mcu') return false;
  return true;
}

// ---------------------------------------------------------------------------
// Honest Hardware Simulation Support Matrix
// ---------------------------------------------------------------------------

const LIVE_SIM_TYPES: ReadonlySet<ComponentType> = new Set([
  'led',
  'button',
  'potentiometer',
  'dht22',
  'hcsr04',
  'radar',
  'servo',
  'water_pump',
  'robot_arm',
  'oled',
  'lcd1602',
  'buzzer',
  'neopixel',
  'relay',
  'ldr',
  'pir',
  'water_level_sensor',
  'soil_moisture',
  'ina219',
  'microsd',
  'dc_fan',
  'mq2_gas',
]);

const POWER_PASSIVE_TYPES: ReadonlySet<ComponentType> = new Set([
  'breadboard',
  'mosfet_driver',
  'npn_transistor',
  'motor_driver',
  'level_shifter',
  'battery18650',
  'solar_panel',
  'tp4056_charger',
  'buck_converter',
  'boost_converter',
  'dc_power_12v',
  'capacitor_module',
]);

const MULTI_BOARD_SIM_TYPES: ReadonlySet<ComponentType> = new Set([
  'esp32_s3',
  'esp32_c3',
  'esp32_c6',
  'esp32_cam',
  'esp8266_nodemcu',
  'wemos_d1_mini',
  'xiao_esp32c3',
]);

const COMPILE_DROPDOWN_BOARD_TYPES: ReadonlySet<ComponentType> = new Set([
  'arduino_uno',
  'arduino_mega',
  'arduino_nano',
  'rpi_pico_w',
  'stm32_bluepill',
]);

export interface BoardGpioProfile {
  boardType: string;
  label: string;
  validGpios: ReadonlySet<number>;
  inputOnlyGpios: ReadonlySet<number>;
  flashGpios: ReadonlySet<number>;
  defaultSda: number;
  defaultScl: number;
}

const BOARD_GPIO_PROFILES: Record<string, BoardGpioProfile> = {
  esp32_devkit_v1: {
    boardType: 'esp32_devkit_v1',
    label: 'ESP32 DevKit V1',
    validGpios: new Set([0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 32, 33, 34, 35, 36, 39]),
    inputOnlyGpios: new Set([34, 35, 36, 39]),
    flashGpios: new Set([6, 7, 8, 9, 10, 11]),
    defaultSda: 21,
    defaultScl: 22,
  },
  esp32_s3: {
    boardType: 'esp32_s3',
    label: 'ESP32-S3',
    validGpios: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48]),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 8,
    defaultScl: 9,
  },
  esp32_c3: {
    boardType: 'esp32_c3',
    label: 'ESP32-C3',
    validGpios: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 21]),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 8,
    defaultScl: 9,
  },
  xiao_esp32c3: {
    boardType: 'xiao_esp32c3',
    label: 'Seeed XIAO ESP32C3',
    validGpios: new Set([2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 21]),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 6,
    defaultScl: 7,
  },
  esp32_c6: {
    boardType: 'esp32_c6',
    label: 'ESP32-C6',
    validGpios: new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 15, 16, 17, 18, 19, 20, 21, 22, 23]),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 6,
    defaultScl: 7,
  },
  esp32_cam: {
    boardType: 'esp32_cam',
    label: 'ESP32-CAM',
    validGpios: new Set([0, 1, 2, 3, 4, 12, 13, 14, 15, 16]),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 21,
    defaultScl: 22,
  },
  esp8266_nodemcu: {
    boardType: 'esp8266_nodemcu',
    label: 'NodeMCU ESP8266',
    validGpios: new Set([0, 1, 2, 3, 4, 5, 9, 10, 12, 13, 14, 15, 16]),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 4,
    defaultScl: 5,
  },
  wemos_d1_mini: {
    boardType: 'wemos_d1_mini',
    label: 'Wemos D1 Mini (ESP8266)',
    validGpios: new Set([0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16]),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 4,
    defaultScl: 5,
  },
  arduino_uno: {
    boardType: 'arduino_uno',
    label: 'Arduino Uno',
    validGpios: new Set(Array.from({ length: 20 }, (_, i) => i)),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 18,
    defaultScl: 19,
  },
  arduino_nano: {
    boardType: 'arduino_nano',
    label: 'Arduino Nano',
    validGpios: new Set(Array.from({ length: 22 }, (_, i) => i)),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 18,
    defaultScl: 19,
  },
  arduino_mega: {
    boardType: 'arduino_mega',
    label: 'Arduino Mega 2560',
    validGpios: new Set(Array.from({ length: 70 }, (_, i) => i)),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 20,
    defaultScl: 21,
  },
  rpi_pico_w: {
    boardType: 'rpi_pico_w',
    label: 'Raspberry Pi Pico W',
    validGpios: new Set(Array.from({ length: 29 }, (_, i) => i)),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 4,
    defaultScl: 5,
  },
  stm32_bluepill: {
    boardType: 'stm32_bluepill',
    label: 'STM32 Blue Pill',
    validGpios: new Set(Array.from({ length: 48 }, (_, i) => i)),
    inputOnlyGpios: new Set(),
    flashGpios: new Set(),
    defaultSda: 7,
    defaultScl: 6,
  },
};

export function getBoardGpioProfile(boardType = 'esp32_devkit_v1'): BoardGpioProfile {
  return BOARD_GPIO_PROFILES[boardType] ?? BOARD_GPIO_PROFILES.esp32_devkit_v1;
}

/** Extracts physical GPIO number from a secondary MCU board's pin key. */
export function extractBoardPinGpio(boardType: ComponentType, pinKey: string): number | null {
  const k = pinKey.toLowerCase();
  if (boardType === 'esp32_s3') {
    if (k === 'tx') return 43;
    if (k === 'rx') return 44;
    const m = k.match(/^io(\d+)$/);
    return m ? Number(m[1]) : null;
  }
  if (boardType === 'esp32_c3') {
    const m = k.match(/^io(\d+)$/);
    return m ? Number(m[1]) : null;
  }
  if (boardType === 'xiao_esp32c3') {
    const map: Record<string, number> = { d0: 2, d1: 3, d2: 4, d3: 5, d4: 6, d5: 7, d6: 21, d7: 20, d8: 8, d9: 9, d10: 10 };
    return map[k] ?? null;
  }
  if (boardType === 'esp32_c6') {
    if (k === 'tx') return 16;
    if (k === 'rx') return 17;
    const m = k.match(/^io(\d+)$/);
    return m ? Number(m[1]) : null;
  }
  if (boardType === 'esp32_cam') {
    if (k === 'u0t') return 1;
    if (k === 'u0r') return 3;
    const m = k.match(/^io(\d+)$/);
    return m ? Number(m[1]) : null;
  }
  if (boardType === 'esp8266_nodemcu' || boardType === 'wemos_d1_mini') {
    const map: Record<string, number> = {
      d0: 16, d1: 5, d2: 4, d3: 0, d4: 2, d5: 14, d6: 12, d7: 13, d8: 15,
      tx: 1, rx: 3, sd2: 9, sd3: 10,
    };
    return map[k] ?? null;
  }
  const generic = k.match(/^(?:gpio|gp|io|d)(\d+)$/);
  if (generic) return Number(generic[1]);
  const analog = k.match(/^a(\d+)$/);
  if (analog) return 14 + Number(analog[1]);
  return null;
}

/**
 * Returns the primary standalone MCU board when the default ESP32 DevKit V1 is hidden (`boardPresent === false`).
 */
export function getPrimaryStandaloneMcu(
  boardPresent: boolean,
  components: PlacedComponent[],
): PlacedComponent | null {
  if (boardPresent) return null;
  return components.find((c) => COMPONENT_CATALOG[c.type]?.category === 'mcu') ?? null;
}

export function getComponentSimulationSupport(
  comp: Pick<PlacedComponent, 'type' | 'cadAssetId'>,
): ComponentSimulationSupport {
  if (MULTI_BOARD_SIM_TYPES.has(comp.type)) {
    return {
      tier: 'live_sim',
      badgeTh: 'รันโค้ดได้',
      badgeEn: 'Runs Code',
      reasonTh: 'บอร์ด MCU ที่รันสเก็ตช์แยกอิสระ แสดง Serial และสื่อสาร ESP-NOW กับบอร์ดหลักได้',
      reasonEn: 'Independent MCU sketch runtime with per-board Serial & shared ESP-NOW radio bus.',
    };
  }
  if (LIVE_SIM_TYPES.has(comp.type)) {
    return {
      tier: 'live_sim',
      badgeTh: 'จำลองสัญญาณได้',
      badgeEn: 'Live Signal',
      reasonTh: 'จำลองไฟเลี้ยง กราวด์ และสัญญาณตามสายที่ต่อจริงในตัวจำลอง',
      reasonEn: 'Full electrical power/GND + signal behavior simulated from real wires.',
    };
  }
  if (POWER_PASSIVE_TYPES.has(comp.type)) {
    return {
      tier: 'power_passive',
      badgeTh: 'รางไฟ / ต่อสาย',
      badgeEn: 'Power / Net',
      reasonTh: 'เชื่อมต่อโหนดไฟเลี้ยง กราวด์ หรือส่งผ่านสัญญาณควบคุมใน Netlist จริง',
      reasonEn: 'Participates in the shared power, ground, and signal-driver netlist.',
    };
  }
  if (comp.type === 'cad_glb') {
    return {
      tier: 'visual_cad_only',
      badgeTh: '3D เท่านั้น',
      badgeEn: '3D Only',
      reasonTh: 'โมเดล 3D KiCad สำหรับจัดวางและออกแบบกล่อง (ยังไม่จำลองไฟฟ้า · ไม่ใช่ตัวรันโค้ด)',
      reasonEn: 'KiCad 3D mechanical model for layout & enclosure CAD only (not electrically simulated).',
    };
  }
  if (COMPONENT_CATALOG[comp.type]?.category === 'prop') {
    return {
      tier: 'visual_cad_only',
      badgeTh: '3D เท่านั้น',
      badgeEn: '3D Test Prop',
      reasonTh: 'วัตถุจำลอง 3D สำหรับทดสอบระยะเซนเซอร์และระดับน้ำ (ไม่มีวงจรไฟฟ้า)',
      reasonEn: '3D physical test prop coupled to Ultrasonic/Radar/Pump sensors.',
    };
  }
  if (COMPILE_DROPDOWN_BOARD_TYPES.has(comp.type)) {
    return {
      tier: 'visual_cad_only',
      badgeTh: '3D · ตรวจ Syntax ได้',
      badgeEn: '3D · Syntax Target',
      reasonTh: 'บอร์ด 3D สำหรับจัดวาง ต่อสาย และเลือกเป็นเป้าหมายตรวจ Syntax C++ (ไม่ได้รันโค้ดสถาปัตยกรรมนี้ในเบราว์เซอร์)',
      reasonEn: '3D layout & C++ syntax-check target (browser simulator does not run firmware for this architecture).',
    };
  }
  return {
    tier: 'visual_cad_only',
    badgeTh: '3D ต่อสายเท่านั้น',
    badgeEn: '3D Wiring Only',
    reasonTh: 'บอร์ด 3D สำหรับจัดวางและต่อสาย (ไม่มีตัวตรวจคอมไพล์หรือรันโค้ดสำหรับรุ่นนี้ในหน้าเว็บ)',
    reasonEn: '3D board for physical layout and wiring only (no compiler target or firmware runtime for this board).',
  };
}

// ---------------------------------------------------------------------------
// Explicit Electrical Pin Role Metadata
// ---------------------------------------------------------------------------

export function getEsp32PinElectricalRole(pinLabel: string): ElectricalPinRole {
  const def = findPinByLabel(pinLabel);
  if (!def) {
    if (pinLabel === 'GND' || pinLabel === 'GND_L' || pinLabel === 'GND_R') return 'gnd';
    if (pinLabel === '3V3' || pinLabel === 'VIN') return 'power_source';
    return 'io';
  }
  if (def.role === 'power') return 'power_source';
  if (def.role === 'gnd') return 'gnd';
  if (def.role === 'enable') return 'enable';
  if (def.role === 'input_only') return 'input_only';
  if (def.gpio === 21 || def.gpio === 22) return 'i2c';
  return 'io';
}

export function getComponentPinElectricalRole(
  comp: Pick<PlacedComponent, 'type' | 'cadAssetId'>,
  pinKey: string,
): ElectricalPinRole {
  const defs = getComponentPinDefs(comp);
  const def = defs.find((p) => p.key === pinKey);
  if (!def) return 'io';

  if (def.kind === 'gnd') return 'gnd';
  if (def.kind === 'bus') return 'bus';
  if (def.kind === 'i2c_sda' || def.kind === 'i2c_scl') return 'i2c';

  if (def.kind === 'power3v3' || def.kind === 'power5v') {
    if (
      comp.type === 'battery18650' ||
      comp.type === 'dc_power_12v' ||
      (comp.type === 'solar_panel' && pinKey === 'vpos') ||
      ((comp.type === 'buck_converter' ||
        comp.type === 'boost_converter' ||
        comp.type === 'tp4056_charger') &&
        pinKey === 'out_pos')
    ) {
      return 'power_source';
    }
    return 'power_in';
  }

  // Classify signal pin directions accurately
  switch (comp.type) {
    case 'led':
    case 'buzzer':
    case 'neopixel':
    case 'servo':
    case 'relay':
    case 'water_pump':
    case 'robot_arm':
    case 'dc_fan':
      return pinKey === 'no' || pinKey === 'nc' ? 'output' : 'input';
    case 'button':
    case 'potentiometer':
    case 'ldr':
    case 'pir':
    case 'radar':
    case 'water_level_sensor':
    case 'soil_moisture':
    case 'mq2_gas':
    case 'solar_panel':
      return 'output';
    case 'dht22':
      return 'io'; // Single-wire open-drain bidirectional DATA bus
    case 'hcsr04':
      return pinKey === 'trig' ? 'input' : 'output';
    case 'mosfet_driver':
      return pinKey === 'out' ? 'output' : 'input';
    case 'npn_transistor':
      return pinKey === 'collector' || pinKey === 'out' ? 'output' : 'input';
    case 'motor_driver':
      return pinKey === 'out_a' || pinKey === 'out_b' ? 'output' : 'input';
    default:
      return 'io';
  }
}

// ---------------------------------------------------------------------------
// Canonical Netlist Builder (Single Source of Truth)
// ---------------------------------------------------------------------------

function canonicalEspNodeId(pinLabel: string): string {
  if (pinLabel === 'GND' || pinLabel === 'GND_L' || pinLabel === 'GND_R') {
    return 'esp:GND';
  }
  const def = findPinByLabel(pinLabel);
  if (def) {
    if (def.role === 'gnd') return 'esp:GND';
    return `esp:${def.label}`;
  }
  return `esp:${pinLabel}`;
}

function compNodeId(compId: string, pinKey: string): string {
  return `comp:${compId}:${pinKey}`;
}

function endpointNodeId(ep: WireEndpointRef): string {
  return ep.kind === 'esp32' ? canonicalEspNodeId(ep.pinLabel) : compNodeId(ep.compId, ep.pinKey);
}

/**
 * Normalizes legacy template pin key aliases on NPN transistor (`sig` <-> `base`, `out` <-> `collector`).
 */
function normalizePinKey(comp: PlacedComponent, pinKey: string): string {
  if (comp.type === 'npn_transistor') {
    if (pinKey === 'sig') return 'base';
    if (pinKey === 'out') return 'collector';
  }
  return pinKey;
}

export function buildCircuitNetlist(
  boardPresent: boolean,
  components: PlacedComponent[],
  extraWires: WireConnection[] = [],
  boardPose?: BoardPose,
): CircuitNetlist {
  const parent = new Map<string, string>();
  const ensure = (id: string) => {
    if (!parent.has(id)) parent.set(id, id);
  };
  const find = (id: string): string => {
    ensure(id);
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let cur = id;
    while (cur !== r) {
      const next = parent.get(cur)!;
      parent.set(cur, r);
      cur = next;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };

  const compById = new Map<string, PlacedComponent>();
  for (const c of components) {
    compById.set(c.id, c);
  }

  // 1. Register ESP32 pins if main board is present
  if (boardPresent) {
    ensure('esp:GND');
    ensure('esp:3V3');
    ensure('esp:VIN');
    for (const p of ESP32_PINS) {
      ensure(canonicalEspNodeId(p.label));
    }
  }

  // 2. Register component pins + internal breadboard tie strips & passive pass-through rails
  for (const c of components) {
    if (c.type === 'breadboard') {
      const firstByBus = new Map<string, string>();
      for (const sock of COMPONENT_CATALOG.breadboard.pins) {
        const nid = compNodeId(c.id, sock.key);
        ensure(nid);
        if (sock.busGroup) {
          const prev = firstByBus.get(sock.busGroup);
          if (prev) union(prev, nid);
          else firstByBus.set(sock.busGroup, nid);
        }
      }
      continue;
    }

    const pinDefs = getComponentPinDefs(c);
    for (const p of pinDefs) {
      ensure(compNodeId(c.id, p.key));
    }

    // Union internal ground & power planes across all pins of placed MCU boards
    if (COMPONENT_CATALOG[c.type]?.category === 'mcu') {
      const gndKeys = pinDefs.filter((p) => p.kind === 'gnd').map((p) => compNodeId(c.id, p.key));
      for (let i = 1; i < gndKeys.length; i++) {
        union(gndKeys[0], gndKeys[i]);
      }
      const v33Keys = pinDefs.filter((p) => p.kind === 'power3v3').map((p) => compNodeId(c.id, p.key));
      for (let i = 1; i < v33Keys.length; i++) {
        union(v33Keys[0], v33Keys[i]);
      }
      const v5Keys = pinDefs.filter((p) => p.kind === 'power5v').map((p) => compNodeId(c.id, p.key));
      for (let i = 1; i < v5Keys.length; i++) {
        union(v5Keys[0], v5Keys[i]);
      }
    }

    // Passive copper pass-throughs (filter caps, common regulator GND).
    // NOTE: INA219 vin_p and vin_m remain distinct shunt nodes so open circuits read 0 mA.
    if (c.type === 'capacitor_module') {
      union(compNodeId(c.id, 'vcc'), compNodeId(c.id, 'load_pos'));
      union(compNodeId(c.id, 'gnd'), compNodeId(c.id, 'load_neg'));
    } else if (c.type === 'boost_converter') {
      union(compNodeId(c.id, 'in_neg'), compNodeId(c.id, 'out_neg'));
    }
  }

  // 3. Connect direct comp.pinMap wires (only when ESP32 board is present)
  if (boardPresent) {
    for (const c of components) {
      for (const [rawKey, espLabel] of Object.entries(c.pinMap)) {
        if (!espLabel) continue;
        const pinKey = normalizePinKey(c, rawKey);
        const a = compNodeId(c.id, pinKey);
        const b = canonicalEspNodeId(espLabel);
        union(a, b);
      }
    }
  }

  // 4. Connect all point-to-point extraWires
  for (const w of extraWires) {
    if (!boardPresent && (w.from.kind === 'esp32' || w.to.kind === 'esp32')) continue;
    const fromNorm =
      w.from.kind === 'comp'
        ? {
            ...w.from,
            pinKey: compById.get(w.from.compId)
              ? normalizePinKey(compById.get(w.from.compId)!, w.from.pinKey)
              : w.from.pinKey,
          }
        : w.from;
    const toNorm =
      w.to.kind === 'comp'
        ? {
            ...w.to,
            pinKey: compById.get(w.to.compId)
              ? normalizePinKey(compById.get(w.to.compId)!, w.to.pinKey)
              : w.to.pinKey,
          }
        : w.to;

    // Resolve legacy breadboard socket aliases too
    const resolveKey = (ep: WireEndpointRef): string => {
      if (ep.kind === 'comp') {
        const c = compById.get(ep.compId);
        if (c?.type === 'breadboard') {
          const sock = findBreadboardSocket(ep.pinKey);
          if (sock) return compNodeId(ep.compId, sock.key);
        }
      }
      return endpointNodeId(ep);
    };
    union(resolveKey(fromNorm), resolveKey(toNorm));
  }

  // 4b. Connect physically seated direct pin-to-socket matings (e.g. inverted male-pin board plugged into breadboard)
  const directMating = resolveAllDirectMatedConnections(boardPose, boardPresent, components);
  for (const conn of directMating.connections) {
    if (!boardPresent && (conn.from.kind === 'esp32' || conn.to.kind === 'esp32')) continue;
    const resolveDirectKey = (ep: WireEndpointRef): string => {
      if (ep.kind === 'comp') {
        const c = compById.get(ep.compId);
        if (c?.type === 'breadboard') {
          const sock = findBreadboardSocket(ep.pinKey);
          if (sock) return compNodeId(ep.compId, sock.key);
        }
        if (c) return compNodeId(ep.compId, normalizePinKey(c, ep.pinKey));
      }
      return endpointNodeId(ep);
    };
    union(resolveDirectKey(conn.from), resolveDirectKey(conn.to));
  }

  // 5. Group nodes into numbered nets
  const rootToNodes = new Map<string, string[]>();
  for (const node of parent.keys()) {
    const r = find(node);
    const arr = rootToNodes.get(r) ?? [];
    arr.push(node);
    rootToNodes.set(r, arr);
  }

  const nets: CircuitNet[] = [];
  const nodeToNetId = new Map<string, number>();
  const poweredNetIds = new Set<number>();
  const groundNetIds = new Set<number>();

  const primaryStandaloneMcu = getPrimaryStandaloneMcu(boardPresent, components);

  let nextId = 0;
  for (const nodes of rootToNodes.values()) {
    const id = nextId++;
    const esp32Pins: string[] = [];
    const esp32Gpios: number[] = [];
    for (const n of nodes) {
      nodeToNetId.set(n, id);
      if (n.startsWith('esp:')) {
        const lbl = n.slice(4);
        esp32Pins.push(lbl);
        const g = extractGpioNumber(lbl);
        if (g !== null && !esp32Gpios.includes(g)) esp32Gpios.push(g);
      } else if (primaryStandaloneMcu && n.startsWith(`comp:${primaryStandaloneMcu.id}:`)) {
        const pKey = n.slice(`comp:${primaryStandaloneMcu.id}:`.length);
        const pDef = getComponentPinDefs(primaryStandaloneMcu).find((p) => p.key === pKey);
        if (pDef?.kind === 'gnd' && !esp32Pins.includes('GND')) esp32Pins.push('GND');
        else if (pDef?.kind === 'power3v3' && !esp32Pins.includes('3V3')) esp32Pins.push('3V3');
        else if (pDef?.kind === 'power5v' && !esp32Pins.includes('VIN')) esp32Pins.push('VIN');
        const g = extractBoardPinGpio(primaryStandaloneMcu.type, pKey);
        if (g !== null) {
          if (!esp32Gpios.includes(g)) esp32Gpios.push(g);
          const lbl = pDef?.label ?? pKey.toUpperCase();
          if (!esp32Pins.includes(lbl)) esp32Pins.push(lbl);
        }
      }
    }
    nets.push({
      id,
      nodes,
      esp32Pins,
      esp32Gpios,
      isPowered: false,
      isGround: false,
      voltageHint: 'FLOATING',
    });
  }

  const getNet = (node: string): number | undefined => nodeToNetId.get(node);

  // 6. Seed primary power & ground sources (main ESP32 board, placed standalone MCU boards, and external PSUs)
  if (boardPresent) {
    const gndNet = getNet('esp:GND');
    if (gndNet !== undefined) groundNetIds.add(gndNet);
    const v33Net = getNet('esp:3V3');
    if (v33Net !== undefined) poweredNetIds.add(v33Net);
    const vinNet = getNet('esp:VIN');
    if (vinNet !== undefined) poweredNetIds.add(vinNet);
  }

  for (const c of components) {
    if (COMPONENT_CATALOG[c.type]?.category === 'mcu') {
      const pinDefs = getComponentPinDefs(c);
      for (const p of pinDefs) {
        const nid = getNet(compNodeId(c.id, p.key));
        if (nid === undefined) continue;
        if (p.kind === 'gnd') groundNetIds.add(nid);
        else if (p.kind === 'power3v3' || p.kind === 'power5v') poweredNetIds.add(nid);
      }
    } else if (c.type === 'battery18650' || c.type === 'dc_power_12v') {
      const pNet = getNet(compNodeId(c.id, 'vcc'));
      const gNet = getNet(compNodeId(c.id, 'gnd'));
      if (pNet !== undefined) poweredNetIds.add(pNet);
      if (gNet !== undefined) groundNetIds.add(gNet);
    } else if (c.type === 'solar_panel') {
      const pNet = getNet(compNodeId(c.id, 'vpos'));
      const gNet = getNet(compNodeId(c.id, 'gnd'));
      if (pNet !== undefined) poweredNetIds.add(pNet);
      if (gNet !== undefined) groundNetIds.add(gNet);
    }
  }

  // 7. Fixed-point propagation through active DC-DC converters / BMS chargers
  let changed = true;
  let iter = 0;
  while (changed && iter++ < 12) {
    changed = false;
    for (const c of components) {
      if (c.type === 'tp4056_charger') {
        const inNet = getNet(compNodeId(c.id, 'in_pos'));
        const batNet = getNet(compNodeId(c.id, 'bat_pos'));
        const gndNet = getNet(compNodeId(c.id, 'gnd'));
        const outNet = getNet(compNodeId(c.id, 'out_pos'));
        const hasSource =
          (inNet !== undefined && poweredNetIds.has(inNet)) ||
          (batNet !== undefined && poweredNetIds.has(batNet));
        const hasGnd = gndNet !== undefined && groundNetIds.has(gndNet);
        if (hasSource && hasGnd && outNet !== undefined && !poweredNetIds.has(outNet)) {
          poweredNetIds.add(outNet);
          changed = true;
        }
      } else if (c.type === 'buck_converter') {
        const inNet = getNet(compNodeId(c.id, 'in_pos'));
        const gndNet = getNet(compNodeId(c.id, 'gnd'));
        const outNet = getNet(compNodeId(c.id, 'out_pos'));
        if (
          inNet !== undefined &&
          poweredNetIds.has(inNet) &&
          gndNet !== undefined &&
          groundNetIds.has(gndNet) &&
          outNet !== undefined &&
          !poweredNetIds.has(outNet)
        ) {
          poweredNetIds.add(outNet);
          changed = true;
        }
      } else if (c.type === 'boost_converter') {
        const inNet = getNet(compNodeId(c.id, 'in_pos'));
        const gndNet = getNet(compNodeId(c.id, 'in_neg'));
        const outNet = getNet(compNodeId(c.id, 'out_pos'));
        if (
          inNet !== undefined &&
          poweredNetIds.has(inNet) &&
          gndNet !== undefined &&
          groundNetIds.has(gndNet) &&
          outNet !== undefined &&
          !poweredNetIds.has(outNet)
        ) {
          poweredNetIds.add(outNet);
          changed = true;
        }
      }
    }
  }

  for (const net of nets) {
    net.isPowered = poweredNetIds.has(net.id);
    net.isGround = groundNetIds.has(net.id);
    if (net.isGround) net.voltageHint = 'GND';
    else if (net.esp32Pins.includes('3V3')) net.voltageHint = '3.3V';
    else if (net.esp32Pins.includes('VIN')) net.voltageHint = '5V';
    else if (net.isPowered) net.voltageHint = '5V';
    else if (net.esp32Gpios.length > 0) net.voltageHint = 'SIGNAL';
    else net.voltageHint = 'FLOATING';
  }

  return {
    boardPresent,
    components,
    extraWires,
    nets,
    nodeToNetId,
    poweredNetIds,
    groundNetIds,
    primaryMcuId: primaryStandaloneMcu?.id ?? null,
    directMatingWarnings: directMating.warnings,
    pinMatingReports: directMating.reports,
  };
}

export interface CircuitNetlistCache {
  get: (
    boardPresent: boolean,
    components: PlacedComponent[],
    extraWires: WireConnection[],
    boardPose?: BoardPose,
  ) => CircuitNetlist;
  invalidate: () => void;
}

/**
 * Computes a deterministic structural signature for netlist topology so repeated
 * 60Hz ticks reuse the exact same CircuitNetlist unless wiring/components/3D mating pose changed.
 */
export function computeNetlistTopologySignature(
  boardPresent: boolean,
  components: PlacedComponent[],
  extraWires: WireConnection[],
  boardPose?: BoardPose,
): string {
  const bpSig = boardPose
    ? `${boardPose.xMm},${boardPose.yMm ?? 0},${boardPose.zMm},${boardPose.rotXDeg ?? 0},${boardPose.rotationDeg},${boardPose.rotZDeg ?? 0}`
    : '';
  let sig = `${boardPresent ? '1' : '0'}:${bpSig}|`;
  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    const posePart =
      Math.abs(c.rotXDeg ?? 0) > 45 || Math.abs(c.rotZDeg ?? 0) > 45 || c.type === 'breadboard'
        ? `@${c.xMm},${c.yMm ?? 0},${c.zMm},${c.rotXDeg ?? 0},${c.rotationDeg},${c.rotZDeg ?? 0}`
        : '';
    sig += `${c.id}:${c.type}:${c.cadAssetId ?? ''}:${c.resistanceOhm ?? ''}${posePart}:{`;
    const entries = Object.entries(c.pinMap);
    for (let j = 0; j < entries.length; j++) {
      sig += `${entries[j][0]}=${entries[j][1] ?? ''},`;
    }
    sig += '};';
  }
  sig += '|';
  for (let i = 0; i < extraWires.length; i++) {
    const w = extraWires[i];
    const f = w.from.kind === 'esp32' ? `E:${w.from.pinLabel}` : `C:${w.from.compId}:${w.from.pinKey}`;
    const t = w.to.kind === 'esp32' ? `E:${w.to.pinLabel}` : `C:${w.to.compId}:${w.to.pinKey}`;
    sig += `${w.id}:${f}->${t};`;
  }
  return sig;
}

export function createNetlistCache(): CircuitNetlistCache {
  let cachedBp: boolean | null = null;
  let cachedBoardPose: BoardPose | undefined = undefined;
  let cachedComps: PlacedComponent[] | null = null;
  let cachedWires: WireConnection[] | null = null;
  let cachedSig = '';
  let cachedNetlist: CircuitNetlist | null = null;

  return {
    get(boardPresent, components, extraWires = [], boardPose) {
      if (
        cachedNetlist &&
        cachedBp === boardPresent &&
        cachedBoardPose === boardPose &&
        cachedComps === components &&
        cachedWires === extraWires
      ) {
        return cachedNetlist;
      }
      const nextSig = computeNetlistTopologySignature(boardPresent, components, extraWires, boardPose);
      if (cachedNetlist && nextSig === cachedSig) {
        cachedBp = boardPresent;
        cachedBoardPose = boardPose;
        cachedComps = components;
        cachedWires = extraWires;
        return cachedNetlist;
      }
      cachedBp = boardPresent;
      cachedBoardPose = boardPose;
      cachedComps = components;
      cachedWires = extraWires;
      cachedSig = nextSig;
      cachedNetlist = buildCircuitNetlist(boardPresent, components, extraWires, boardPose);
      return cachedNetlist;
    },
    invalidate() {
      cachedBp = null;
      cachedBoardPose = undefined;
      cachedComps = null;
      cachedWires = null;
      cachedSig = '';
      cachedNetlist = null;
    },
  };
}

// ---------------------------------------------------------------------------
// Netlist Query Helpers (Consumed by Simulator, 3D Stage, and Pinout/Schematic)
// ---------------------------------------------------------------------------

/**
 * Resolves the ESP32 GPIO number driving or reading a component pin via the canonical netlist,
 * including breadboard strips and active signal drivers (MOSFET, NPN, L298N, Relay, Level Shifter).
 */
export function getConnectedEsp32Gpio(
  netlist: CircuitNetlist,
  compId: string,
  pinKey: string,
): number | null {
  if (!netlist.boardPresent && !netlist.primaryMcuId) return null;
  const compById = new Map(netlist.components.map((c) => [c.id, c]));
  const startComp = compById.get(compId);
  if (!startComp) return null;

  let startKey = normalizePinKey(startComp, pinKey);
  if (startComp.type === 'breadboard') {
    const sock = findBreadboardSocket(startKey);
    if (sock) startKey = sock.key;
  }

  const startNode = compNodeId(compId, startKey);
  const startNetId = netlist.nodeToNetId.get(startNode);
  if (startNetId === undefined) return null;

  const visitedNets = new Set<number>([startNetId]);
  const queue: number[] = [startNetId];

  while (queue.length > 0) {
    const curNetId = queue.shift()!;
    const net = netlist.nets[curNetId];
    if (!net) continue;
    if (net.esp32Gpios.length > 0) {
      return net.esp32Gpios[0];
    }

    // Traverse active signal-driver pass-through stages connected to this net
    for (const node of net.nodes) {
      if (!node.startsWith('comp:')) continue;
      const parts = node.split(':');
      if (parts.length < 3) continue;
      const cId = parts[1];
      const pKey = parts.slice(2).join(':');
      const comp = compById.get(cId);
      if (!comp) continue;

      const driverPassPins: string[] = [];
      if (comp.type === 'mosfet_driver' && pKey === 'out') {
        driverPassPins.push('sig');
      } else if (comp.type === 'npn_transistor' && pKey === 'collector') {
        driverPassPins.push('base');
      } else if (comp.type === 'motor_driver' && pKey === 'out_a') {
        driverPassPins.push('in1', 'ena');
      } else if (comp.type === 'motor_driver' && pKey === 'out_b') {
        driverPassPins.push('in3', 'enb');
      } else if (comp.type === 'relay' && (pKey === 'no' || pKey === 'nc')) {
        driverPassPins.push('in');
      } else if (comp.type === 'level_shifter') {
        if (pKey === 'hv1') driverPassPins.push('lv1');
        else if (pKey === 'lv1') driverPassPins.push('hv1');
        else if (pKey === 'hv2') driverPassPins.push('lv2');
        else if (pKey === 'lv2') driverPassPins.push('hv2');
      }

      for (const dp of driverPassPins) {
        const nextNetId = netlist.nodeToNetId.get(compNodeId(comp.id, dp));
        if (nextNetId !== undefined && !visitedNets.has(nextNetId)) {
          visitedNets.add(nextNetId);
          queue.push(nextNetId);
        }
      }
    }
  }

  return null;
}

/**
 * Resolves ANY connected MCU pin (main ESP32 DevKit V1 OR any placed standalone MCU board
 * such as ESP32-S3, ESP32-C3, Arduino, etc.) on the same electrical net as (compId, pinKey).
 */
export function getConnectedAnyMcuPin(
  netlist: CircuitNetlist,
  compId: string,
  pinKey: string,
): { boardId: string; boardLabel: string; pinKey: string; pinLabel: string; gpio: number | null } | null {
  const compById = new Map(netlist.components.map((c) => [c.id, c]));
  const startComp = compById.get(compId);
  if (!startComp) return null;

  let startKey = normalizePinKey(startComp, pinKey);
  if (startComp.type === 'breadboard') {
    const sock = findBreadboardSocket(startKey);
    if (sock) startKey = sock.key;
  }

  const startNode = compNodeId(compId, startKey);
  const startNetId = netlist.nodeToNetId.get(startNode);
  if (startNetId === undefined) return null;

  const net = netlist.nets[startNetId];
  if (!net) return null;

  if (netlist.boardPresent) {
    for (const n of net.nodes) {
      if (n.startsWith('esp:')) {
        const lbl = n.slice(4);
        return {
          boardId: 'esp32',
          boardLabel: 'ESP32',
          pinKey: lbl,
          pinLabel: lbl,
          gpio: extractGpioNumber(lbl),
        };
      }
    }
  }

  for (const n of net.nodes) {
    if (!n.startsWith('comp:')) continue;
    const parts = n.split(':');
    if (parts.length < 3) continue;
    const cId = parts[1];
    const pKey = parts.slice(2).join(':');
    if (cId === compId) continue;
    const c = compById.get(cId);
    if (!c || COMPONENT_CATALOG[c.type]?.category !== 'mcu') continue;
    const pDef = getComponentPinDefs(c).find((p) => p.key === pKey);
    return {
      boardId: c.id,
      boardLabel: c.label,
      pinKey: pKey,
      pinLabel: pDef?.label ?? pKey.toUpperCase(),
      gpio: extractBoardPinGpio(c.type, pKey),
    };
  }

  return null;
}

/** Returns true if two MCU boards share a common GND net in the circuit netlist. */
export function areBoardsSharingGround(
  netlist: CircuitNetlist,
  boardIdA: string,
  boardIdB: string,
): boolean {
  if (boardIdA === boardIdB) return true;
  const getBoardGndNetIds = (bId: string): Set<number> => {
    const out = new Set<number>();
    if (bId === 'esp32') {
      const nid = netlist.nodeToNetId.get('esp:GND');
      if (nid !== undefined) out.add(nid);
      return out;
    }
    const comp = netlist.components.find((c) => c.id === bId);
    if (!comp) return out;
    for (const p of getComponentPinDefs(comp)) {
      if (p.kind === 'gnd') {
        const nid = netlist.nodeToNetId.get(compNodeId(comp.id, p.key));
        if (nid !== undefined) out.add(nid);
      }
    }
    return out;
  };
  const gA = getBoardGndNetIds(boardIdA);
  const gB = getBoardGndNetIds(boardIdB);
  for (const id of gA) {
    if (gB.has(id)) return true;
  }
  return false;
}

/**
 * Finds all GPIO endpoints on the same electrical net as (boardId, gpio) — supporting
 * direct GPIO-to-GPIO wires, breadboard bridges, and cross-board links when sharing GND.
 */
export function getConnectedGpioPeers(
  netlist: CircuitNetlist,
  boardId: string,
  gpio: number,
): Array<{ boardId: string; gpio: number }> {
  const peers: Array<{ boardId: string; gpio: number }> = [];
  const startNetIds = new Set<number>();

  if (boardId === 'esp32') {
    for (const pin of ESP32_PINS) {
      if (pin.gpio === gpio) {
        const nid = netlist.nodeToNetId.get(canonicalEspNodeId(pin.label));
        if (nid !== undefined) startNetIds.add(nid);
      }
    }
  } else {
    const comp = netlist.components.find((c) => c.id === boardId);
    if (comp) {
      for (const p of getComponentPinDefs(comp)) {
        if (extractBoardPinGpio(comp.type, p.key) === gpio) {
          const nid = netlist.nodeToNetId.get(compNodeId(comp.id, p.key));
          if (nid !== undefined) startNetIds.add(nid);
        }
      }
    }
  }

  if (startNetIds.size === 0) return peers;

  const compById = new Map(netlist.components.map((c) => [c.id, c]));
  const seenKey = new Set<string>([`${boardId}:${gpio}`]);

  for (const nid of startNetIds) {
    const net = netlist.nets[nid];
    if (!net) continue;
    for (const g of net.esp32Gpios) {
      const k = `esp32:${g}`;
      if (!seenKey.has(k) && areBoardsSharingGround(netlist, boardId, 'esp32')) {
        seenKey.add(k);
        peers.push({ boardId: 'esp32', gpio: g });
      }
    }
    for (const node of net.nodes) {
      if (!node.startsWith('comp:')) continue;
      const parts = node.split(':');
      if (parts.length < 3) continue;
      const cId = parts[1];
      const pKey = parts.slice(2).join(':');
      const comp = compById.get(cId);
      if (!comp || COMPONENT_CATALOG[comp.type]?.category !== 'mcu') continue;
      const peerGpio = extractBoardPinGpio(comp.type, pKey);
      if (peerGpio === null) continue;
      const k = `${cId}:${peerGpio}`;
      if (!seenKey.has(k) && areBoardsSharingGround(netlist, boardId, cId)) {
        seenKey.add(k);
        peers.push({ boardId: cId, gpio: peerGpio });
      }
    }
  }

  return peers;
}

/**
 * Checks whether a placed component has valid electrical power (VCC/rail) and ground (GND)
 * through the canonical netlist.
 */
export function checkComponentPower(
  netlist: CircuitNetlist,
  compId: string,
): ComponentPowerCheck {
  const comp = netlist.components.find((c) => c.id === compId);
  if (!comp) {
    return { powered: false, hasVcc: false, hasGnd: false, missingPins: ['not_found'] };
  }

  const support = getComponentSimulationSupport(comp);
  if (
    support.tier === 'visual_cad_only' ||
    comp.type === 'breadboard' ||
    COMPONENT_CATALOG[comp.type]?.category === 'mcu'
  ) {
    return { powered: true, hasVcc: true, hasGnd: true, missingPins: [] };
  }
  if (
    comp.type === 'battery18650' ||
    comp.type === 'dc_power_12v' ||
    comp.type === 'solar_panel' ||
    comp.type === 'tp4056_charger' ||
    comp.type === 'buck_converter' ||
    comp.type === 'boost_converter' ||
    comp.type === 'capacitor_module'
  ) {
    return { powered: true, hasVcc: true, hasGnd: true, missingPins: [] };
  }

  const pinIsPowered = (pinKey: string): boolean => {
    const nid = netlist.nodeToNetId.get(compNodeId(comp.id, pinKey));
    if (nid === undefined) return false;
    if (netlist.poweredNetIds.has(nid)) return true;
    // Also recognize valid series switching through a relay contact (NO/NC) whose COM is powered
    const net = netlist.nets[nid];
    if (!net) return false;
    for (const node of net.nodes) {
      if (!node.startsWith('comp:')) continue;
      const parts = node.split(':');
      if (parts.length < 3) continue;
      const driverId = parts[1];
      const driverPin = parts.slice(2).join(':');
      const driverComp = netlist.components.find((c) => c.id === driverId);
      if (!driverComp) continue;
      if (driverComp.type === 'relay' && (driverPin === 'no' || driverPin === 'nc')) {
        const comNetId = netlist.nodeToNetId.get(compNodeId(driverComp.id, 'com'));
        if (comNetId !== undefined && netlist.poweredNetIds.has(comNetId)) {
          return true;
        }
      }
      if (driverComp.type === 'mosfet_driver' && driverPin === 'out') {
        const drvVinNet = netlist.nodeToNetId.get(compNodeId(driverComp.id, 'vcc'));
        if (drvVinNet !== undefined && netlist.poweredNetIds.has(drvVinNet)) {
          return true;
        }
      }
    }
    return false;
  };
  const pinIsGrounded = (pinKey: string): boolean => {
    const nid = netlist.nodeToNetId.get(compNodeId(comp.id, pinKey));
    return nid !== undefined && netlist.groundNetIds.has(nid);
  };

  // Two-pin sink/switch devices: need GND return path; signal drives voltage
  if (comp.type === 'led') {
    const hasGnd = pinIsGrounded('cathode');
    return {
      powered: hasGnd,
      hasVcc: true,
      hasGnd,
      missingPins: hasGnd ? [] : ['cathode (GND)'],
      reasonTh: hasGnd ? undefined : `${comp.label}: ขา Cathode (-) ไม่ได้ต่อ GND`,
      reasonEn: hasGnd ? undefined : `${comp.label}: Cathode (-) is not connected to GND`,
    };
  }
  if (comp.type === 'buzzer' || comp.type === 'button') {
    const hasGnd = pinIsGrounded('gnd');
    return {
      powered: hasGnd,
      hasVcc: true,
      hasGnd,
      missingPins: hasGnd ? [] : ['gnd'],
      reasonTh: hasGnd ? undefined : `${comp.label}: ไม่มีสาย GND`,
      reasonEn: hasGnd ? undefined : `${comp.label}: Missing GND connection`,
    };
  }

  if (comp.type === 'level_shifter') {
    const hasHv = pinIsPowered('hv');
    const hasLv = pinIsPowered('lv');
    const hasGnd = pinIsGrounded('gnd');
    const missing: string[] = [];
    if (!hasHv) missing.push('HV (5V)');
    if (!hasLv) missing.push('LV (3.3V)');
    if (!hasGnd) missing.push('GND');
    return {
      powered: hasHv && hasLv && hasGnd,
      hasVcc: hasHv && hasLv,
      hasGnd,
      missingPins: missing,
      reasonTh: missing.length ? `${comp.label}: ขาดสายไฟ ${missing.join(', ')}` : undefined,
      reasonEn: missing.length ? `${comp.label}: Missing ${missing.join(', ')}` : undefined,
    };
  }

  // Standard VCC + GND modules (DHT22, HC-SR04, OLED, LCD, Servo, Pump, Fan, PIR, Radar, etc.)
  const defs = getComponentPinDefs(comp);
  const vccPins = defs.filter(
    (p: ComponentPinDef) =>
      (p.kind === 'power3v3' || p.kind === 'power5v') &&
      p.key !== 'com' &&
      p.key !== 'vin_p' &&
      p.key !== 'vin_m',
  );
  const gndPins = defs.filter((p: ComponentPinDef) => p.kind === 'gnd');

  const hasVcc = vccPins.length === 0 || vccPins.some((p) => pinIsPowered(p.key));
  const hasGnd = gndPins.length === 0 || gndPins.some((p) => pinIsGrounded(p.key));
  const missing: string[] = [];
  if (!hasVcc) missing.push('VCC');
  if (!hasGnd) missing.push('GND');

  return {
    powered: hasVcc && hasGnd,
    hasVcc,
    hasGnd,
    missingPins: missing,
    reasonTh: missing.length ? `${comp.label}: ไม่มีไฟเลี้ยง/กราวด์ (${missing.join(', ')})` : undefined,
    reasonEn: missing.length ? `${comp.label}: Missing power/ground (${missing.join(', ')})` : undefined,
  };
}

/**
 * Returns true when a relay module has valid VCC/GND and its IN coil pin is driven HIGH/PWM.
 */
export function isRelayCoilEnergized(
  netlist: CircuitNetlist,
  pins: Record<number, PinRuntimeState>,
  relayId: string,
): boolean {
  const relayPower = checkComponentPower(netlist, relayId);
  if (!relayPower.powered) return false;
  const gpio = getConnectedEsp32Gpio(netlist, relayId, 'in');
  if (gpio === null) return false;
  const ps = pins[gpio];
  return Boolean(ps && (ps.digital === 1 || ps.pwmDuty > 0.1));
}

/**
 * Evaluates whether a load's power terminal is fed through an SPDT relay contact (NO/NC)
 * and whether that contact currently supplies power from the relay's COM terminal.
 */
export function evaluateRelaySwitchedPower(
  netlist: CircuitNetlist,
  pins: Record<number, PinRuntimeState>,
  compId: string,
  powerPinKey = 'vcc',
): { switchedByRelay: boolean; energized: boolean; relayActive: boolean } {
  const pwr = checkComponentPower(netlist, compId);
  if (!pwr.hasGnd) {
    return { switchedByRelay: false, energized: false, relayActive: false };
  }
  const nid = netlist.nodeToNetId.get(compNodeId(compId, powerPinKey));
  if (nid === undefined) {
    return { switchedByRelay: false, energized: false, relayActive: false };
  }
  const net = netlist.nets[nid];
  if (!net) {
    return { switchedByRelay: false, energized: false, relayActive: false };
  }

  let sawRelayContact = false;
  let anyContactClosedAndPowered = false;
  let anyRelayActive = false;

  for (const node of net.nodes) {
    if (!node.startsWith('comp:')) continue;
    const parts = node.split(':');
    if (parts.length < 3) continue;
    const relayId = parts[1];
    const pinKey = parts.slice(2).join(':');
    const relayComp = netlist.components.find((c) => c.id === relayId);
    if (!relayComp || relayComp.type !== 'relay') continue;
    if (pinKey !== 'no' && pinKey !== 'nc') continue;

    sawRelayContact = true;
    const comNetId = netlist.nodeToNetId.get(compNodeId(relayId, 'com'));
    const comPowered = comNetId !== undefined && netlist.poweredNetIds.has(comNetId);
    const active = isRelayCoilEnergized(netlist, pins, relayId);
    if (active) anyRelayActive = true;

    if (comPowered && ((pinKey === 'no' && active) || (pinKey === 'nc' && !active))) {
      anyContactClosedAndPowered = true;
    }
  }

  if (sawRelayContact) {
    return {
      switchedByRelay: true,
      energized: anyContactClosedAndPowered || netlist.poweredNetIds.has(nid),
      relayActive: anyRelayActive,
    };
  }

  return {
    switchedByRelay: false,
    energized: netlist.poweredNetIds.has(nid),
    relayActive: false,
  };
}

/**
 * Checks whether an INA219 high-side shunt has a closed path:
 * `vin_p` connected to a powered source rail and `vin_m` wired onward to a downstream load/bus
 * (rather than floating open-circuit).
 */
export function isIna219ShuntClosed(netlist: CircuitNetlist, inaCompId: string): boolean {
  const vinPNetId = netlist.nodeToNetId.get(compNodeId(inaCompId, 'vin_p'));
  const vinMNetId = netlist.nodeToNetId.get(compNodeId(inaCompId, 'vin_m'));
  if (vinPNetId === undefined || vinMNetId === undefined) return false;
  if (!netlist.poweredNetIds.has(vinPNetId)) return false;
  const vinMNet = netlist.nets[vinMNetId];
  if (!vinMNet) return false;
  // Open circuit if vin_m is only attached to itself
  if (vinMNet.nodes.length <= 1) return false;
  return true;
}

/**
 * Audits all placed components on the workbench using the canonical netlist,
 * reporting missing power/GND, disconnected DATA lines, and ESP32 input-only pin conflicts.
 */
export function auditCircuitWiring(netlist: CircuitNetlist): WiringAuditWarning[] {
  const warnings: WiringAuditWarning[] = [];

  for (const comp of netlist.components) {
    const support = getComponentSimulationSupport(comp);
    if (support.tier === 'visual_cad_only' || comp.type === 'breadboard') continue;

    // 1. Power & GND check
    const pwr = checkComponentPower(netlist, comp.id);
    if (!pwr.powered && pwr.missingPins.length > 0) {
      warnings.push({
        id: `pwr-${comp.id}`,
        compId: comp.id,
        severity: 'error',
        messageTh: pwr.reasonTh ?? `${comp.label}: ขาดสาย ${pwr.missingPins.join(', ')}`,
        messageEn: pwr.reasonEn ?? `${comp.label}: Missing ${pwr.missingPins.join(', ')}`,
      });
    }

    // 2. DHT22 specific DATA check
    if (comp.type === 'dht22') {
      const dataGpio = getConnectedEsp32Gpio(netlist, comp.id, 'data');
      if (dataGpio === null) {
        warnings.push({
          id: `dht-data-${comp.id}`,
          compId: comp.id,
          severity: 'error',
          messageTh: `${comp.label}: สาย DATA ไม่ได้ต่อกับขา GPIO ของ ESP32 (จะอ่านได้ NaN)`,
          messageEn: `${comp.label}: DATA pin not wired to an ESP32 GPIO (will return NaN)`,
        });
      } else if (ESP32_INPUT_ONLY_GPIOS.has(dataGpio)) {
        warnings.push({
          id: `dht-input-only-${comp.id}`,
          compId: comp.id,
          severity: 'error',
          messageTh: `${comp.label}: ขา DATA ต่ออยู่กับ GPIO${dataGpio} ซึ่งเป็น Input-Only — DHT22 ต้องส่ง Start Pulse ขาออกได้ (อ่านไม่ได้ -> NaN)`,
          messageEn: `${comp.label}: DATA is wired to input-only GPIO${dataGpio} — DHT22 requires bidirectional I/O for the start signal (returns NaN)`,
        });
      }
    }

    // 3. Actuator driven from ESP32 input-only GPIO (34, 35, 36, 39)
    const actuatorInputPins: Partial<Record<ComponentType, string[]>> = {
      led: ['anode'],
      buzzer: ['sig'],
      neopixel: ['din'],
      servo: ['sig'],
      relay: ['in'],
      water_pump: ['in'],
      robot_arm: ['base', 'grip'],
      dc_fan: ['in'],
      mosfet_driver: ['sig'],
      npn_transistor: ['base'],
      hcsr04: ['trig'],
    };
    const pinsToCheck = actuatorInputPins[comp.type];
    if (pinsToCheck) {
      for (const pk of pinsToCheck) {
        const g = getConnectedEsp32Gpio(netlist, comp.id, pk);
        if (g !== null && ESP32_INPUT_ONLY_GPIOS.has(g)) {
          warnings.push({
            id: `io-only-${comp.id}-${pk}`,
            compId: comp.id,
            severity: 'error',
            messageTh: `${comp.label} (${pk}) ต่ออยู่กับ GPIO${g} ซึ่งเป็น Input-Only — ESP32 ขับสัญญาณ OUTPUT/HIGH ออกขา 34/35/36/39 ไม่ได้`,
            messageEn: `${comp.label} (${pk}) is wired to input-only GPIO${g} — ESP32 cannot drive OUTPUT/HIGH on GPIO 34/35/36/39`,
          });
        }
      }
    }
  }

  if (netlist.directMatingWarnings && netlist.directMatingWarnings.length > 0) {
    for (const mw of netlist.directMatingWarnings) {
      warnings.push(mw);
    }
  }

  return warnings;
}

// ---------------------------------------------------------------------------
// Wokwi diagram.json Exporter (for side-by-side verification in Wokwi)
// ---------------------------------------------------------------------------

const WOKWI_TYPE_MAP: Partial<Record<ComponentType, string>> = {
  led: 'wokwi-led',
  button: 'wokwi-pushbutton',
  potentiometer: 'wokwi-potentiometer',
  dht22: 'wokwi-dht22',
  hcsr04: 'wokwi-hc-sr04',
  servo: 'wokwi-servo',
  oled: 'board-ssd1306',
  lcd1602: 'wokwi-lcd1602',
  buzzer: 'wokwi-buzzer',
  neopixel: 'wokwi-neopixel-ring',
  relay: 'wokwi-relay-module',
  pir: 'wokwi-pir-motion-sensor',
  ldr: 'wokwi-photoresistor-sensor',
  microsd: 'wokwi-microsd-card',
  breadboard: 'wokwi-breadboard-half',
};

function mapEsp32PinToWokwi(pinLabel: string): string {
  if (pinLabel === 'GND' || pinLabel === 'GND_L') return 'GND.1';
  if (pinLabel === 'GND_R') return 'GND.2';
  if (pinLabel === '3V3') return '3V3';
  if (pinLabel === 'VIN') return 'VIN';
  const def = findPinByLabel(pinLabel);
  if (def && def.gpio !== null) return `${def.gpio}`;
  return pinLabel;
}

function mapCompPinToWokwi(type: ComponentType, pinKey: string): string {
  const k = pinKey.toUpperCase();
  if (type === 'led') return pinKey === 'anode' ? 'A' : 'C';
  if (type === 'dht22') {
    if (pinKey === 'vcc') return 'VCC';
    if (pinKey === 'data') return 'SDA';
    if (pinKey === 'gnd') return 'GND';
  }
  if (type === 'servo') {
    if (pinKey === 'vcc') return 'V+';
    if (pinKey === 'sig') return 'PWM';
    if (pinKey === 'gnd') return 'GND';
  }
  if (type === 'potentiometer') {
    if (pinKey === 'vcc') return 'VCC';
    if (pinKey === 'sig') return 'SIG';
    if (pinKey === 'gnd') return 'GND';
  }
  return k;
}

export function exportWokwiDiagramJson(
  boardPresent: boolean,
  components: PlacedComponent[],
  extraWires: WireConnection[] = [],
): string {
  const parts: Array<Record<string, unknown>> = [];
  const connections: Array<[string, string, string, string[]]> = [];

  if (boardPresent) {
    parts.push({
      type: 'board-esp32-devkit-c-v4',
      id: 'esp',
      top: 0,
      left: 0,
      attrs: {},
    });
  }

  for (const c of components) {
    const wType = WOKWI_TYPE_MAP[c.type];
    if (!wType) continue;
    const attrs: Record<string, string> = {};
    if (c.type === 'led' && c.color) attrs.color = c.color;
    if (c.type === 'lcd1602') attrs.pins = 'i2c';
    if (c.type === 'neopixel') attrs.pixels = '8';
    parts.push({
      type: wType,
      id: c.id,
      top: Math.round(c.zMm * 3),
      left: Math.round(c.xMm * 3),
      attrs,
    });

    if (boardPresent) {
      for (const [pinKey, espPin] of Object.entries(c.pinMap)) {
        if (!espPin) continue;
        const color =
          pinKey === 'gnd' || pinKey === 'cathode'
            ? 'black'
            : pinKey === 'vcc'
              ? 'red'
              : 'green';
        connections.push([
          `esp:${mapEsp32PinToWokwi(espPin)}`,
          `${c.id}:${mapCompPinToWokwi(c.type, pinKey)}`,
          color,
          ['v0'],
        ]);
      }
    }
  }

  const placedWokwiIds = new Set(parts.map((p) => String(p.id)));
  for (const ew of extraWires) {
    const epToStr = (ep: WireEndpointRef): string | null => {
      if (ep.kind === 'esp32') {
        return boardPresent ? `esp:${mapEsp32PinToWokwi(ep.pinLabel)}` : null;
      }
      if (!placedWokwiIds.has(ep.compId)) return null;
      const comp = components.find((c) => c.id === ep.compId);
      if (!comp) return null;
      return `${ep.compId}:${mapCompPinToWokwi(comp.type, ep.pinKey)}`;
    };
    const a = epToStr(ew.from);
    const b = epToStr(ew.to);
    if (a && b) {
      connections.push([a, b, ew.color || 'blue', ['v0']]);
    }
  }

  return JSON.stringify(
    {
      version: 1,
      author: 'ESP32 Studio',
      editor: 'wokwi',
      parts,
      connections,
      dependencies: {},
    },
    null,
    2,
  );
}
