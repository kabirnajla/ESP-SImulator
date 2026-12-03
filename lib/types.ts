export type Language = 'th' | 'en';

export type WorkspaceMode = 'simulator' | 'enclosure';

export type ComponentType =
  | 'breadboard'
  | 'led'
  | 'button'
  | 'potentiometer'
  | 'dht22'
  | 'hcsr04'
  | 'servo'
  | 'oled'
  | 'lcd1602'
  | 'buzzer'
  | 'neopixel'
  | 'relay'
  | 'ldr'
  | 'pir'
  | 'microsd'
  | 'battery18650';

export interface ComponentCatalogItem {
  type: ComponentType;
  nameTh: string;
  nameEn: string;
  descTh: string;
  descEn: string;
  category: 'board' | 'output' | 'input' | 'sensor' | 'display' | 'actuator' | 'power';
  footprintMm: { width: number; length: number; height: number };
  pins: {
    key: string;
    label: string;
    kind: 'gpio' | 'power3v3' | 'power5v' | 'gnd' | 'i2c_sda' | 'i2c_scl';
    defaultGpio?: number | string;
  }[];
  cutoutHint?: {
    shape: 'circle' | 'rect' | 'dual_circle';
    widthMm: number;
    lengthMm: number;
    diameterMm?: number;
  };
}

export interface PlacedComponent {
  id: string;
  type: ComponentType;
  label: string;
  /** Position in mm relative to workbench origin */
  xMm: number;
  zMm: number;
  yMm: number;
  rotationDeg: number;
  /** Map of component pin key -> ESP32 pin label (e.g. 'D4', '3V3', 'GND') */
  pinMap: Record<string, string>;
  color?: string;
}

export interface BoardPose {
  xMm: number;
  zMm: number;
  rotationDeg: number;
}

export type SelectionTarget =
  | { kind: 'esp32' }
  | { kind: 'comp'; id: string }
  | { kind: 'wire'; compId: string; pinKey: string }
  | null;

export type EnclosureStyle =
  | 'snap_fit'
  | 'screw_lid'
  | 'flanged_mount'
  | 'sloped_console'
  | 'open_frame';

export type EnclosureShapeProfile = 'rounded_rect' | 'chamfered_oct';

export type PcbMountType = 'standoff_m25' | 'snap_rails' | 'slide_cradle';

export type MountAccessoryType =
  | 'none'
  | 'wall_tabs'
  | 'din_rail_clip'
  | 'cable_tie_anchors';

export type ViewPresentation = 'assembled' | 'exploded' | 'print_bed';

export interface CustomCutout {
  id: string;
  label: string;
  surface: 'lid' | 'front' | 'back' | 'left' | 'right' | 'floor';
  shape: 'rect' | 'circle' | 'slot';
  /** Offset in mm relative to center of that surface */
  offsetXMm: number;
  offsetYMm: number;
  widthMm: number;
  heightMm: number;
  diameterMm: number;
}

export interface EnclosureConfig {
  style: EnclosureStyle;
  shapeProfile: EnclosureShapeProfile;
  pcbMountType: PcbMountType;
  includeComponentBrackets: boolean;
  mountAccessory: MountAccessoryType;
  /** User-controlled inner dimensions in mm */
  innerWidthMm: number;
  innerLengthMm: number;
  innerHeightMm: number;
  /** User-controlled enclosure center offset relative to workbench (mm) */
  offsetXMm: number;
  offsetZMm: number;
  /** Front slope height drop in mm when style === 'sloped_console' */
  slopeDropMm: number;
  wallThicknessMm: number;
  floorThicknessMm: number;
  cornerRadiusMm: number;
  toleranceMm: number;
  standoffHeightMm: number;
  lidThicknessMm: number;
  lipHeightMm: number;
  includeUsbCutout: boolean;
  usbCutoutOffsetXMm: number;
  usbCutoutWidthMm: number;
  usbCutoutHeightMm: number;
  includeVentSlots: boolean;
  ventCount: number;
  includePcbStandoffs: boolean;
  autoComponentCutouts: boolean;
  caseColorHex: string;
  lidColorHex: string;
  translucentLid: boolean;
  customCutouts: CustomCutout[];
}

export interface PinRuntimeState {
  gpio: number;
  mode: 'INPUT' | 'OUTPUT' | 'INPUT_PULLUP' | 'PWM' | 'UNSET';
  digital: 0 | 1;
  pwmDuty: number;
  toneFreq: number;
}

export interface OledCommand {
  type: 'text' | 'rect' | 'fillRect' | 'circle' | 'fillCircle' | 'line';
  x: number;
  y: number;
  w?: number;
  h?: number;
  r?: number;
  x2?: number;
  y2?: number;
  size?: number;
  text?: string;
}

export interface SerialLogEntry {
  id: number;
  timeMs: number;
  text: string;
}

export interface EnvironmentInputs {
  temperatureC: number;
  humidityPct: number;
  distanceCm: number;
  lightLux: number;
  motionDetected: boolean;
  potValues: Record<string, number>;
  buttonStates: Record<string, boolean>;
}

export interface SimulationState {
  running: boolean;
  elapsedMs: number;
  pins: Record<number, PinRuntimeState>;
  serialLogs: SerialLogEntry[];
  oledCommands: OledCommand[];
  lcdLines: [string, string];
  servoAngles: Record<number, number>;
  neopixelColors: Record<number, string[]>;
  buzzerFreq: number;
  error: string | null;
}

export interface StarterPreset {
  id: string;
  titleTh: string;
  titleEn: string;
  descTh: string;
  descEn: string;
  code: string;
  boardPose: BoardPose;
  components: PlacedComponent[];
  enclosureOverrides?: Partial<EnclosureConfig>;
}

export interface EnclosureMetrics {
  outerWidthMm: number;
  outerLengthMm: number;
  outerHeightMm: number;
  baseTriangleCount: number;
  lidTriangleCount: number;
  mountsTriangleCount: number;
  baseVolumeCm3: number;
  lidVolumeCm3: number;
  mountsVolumeCm3: number;
  totalFilamentGrams: number;
  estimatedPrintMinutes: number;
  warnings: string[];
}
