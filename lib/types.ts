export type Language = 'th' | 'en';

export type WorkspaceMode = 'simulator' | 'enclosure';

export type ComponentType =
  | 'rpi_5'
  | 'rpi_4b'
  | 'rpi_zero2w'
  | 'rpi_pico_w'
  | 'arduino_uno'
  | 'arduino_mega'
  | 'arduino_nano'
  | 'esp32_s3'
  | 'esp32_c3'
  | 'esp32_c6'
  | 'esp32_cam'
  | 'esp8266_nodemcu'
  | 'wemos_d1_mini'
  | 'xiao_esp32c3'
  | 'teensy_41'
  | 'stm32_bluepill'
  | 'microbit_v2'
  | 'cad_glb'
  | 'breadboard'
  | 'led'
  | 'button'
  | 'potentiometer'
  | 'dht22'
  | 'hcsr04'
  | 'radar'
  | 'servo'
  | 'water_pump'
  | 'robot_arm'
  | 'oled'
  | 'lcd1602'
  | 'buzzer'
  | 'neopixel'
  | 'relay'
  | 'mosfet_driver'
  | 'npn_transistor'
  | 'motor_driver'
  | 'ldr'
  | 'pir'
  | 'water_level_sensor'
  | 'soil_moisture'
  | 'ina219'
  | 'microsd'
  | 'battery18650'
  | 'solar_panel'
  | 'tp4056_charger'
  | 'buck_converter'
  | 'boost_converter'
  | 'dc_power_12v'
  | 'level_shifter'
  | 'capacitor_module'
  | 'dc_fan'
  | 'mq2_gas'
  | 'prop_box'
  | 'prop_car'
  | 'prop_water_tank';

export interface ComponentPinDef {
  key: string;
  label: string;
  kind: 'gpio' | 'power3v3' | 'power5v' | 'gnd' | 'i2c_sda' | 'i2c_scl' | 'bus';
  defaultGpio?: number | string;
  busGroup?: string;
}

export type ComponentSpatialRole =
  | 'controller'
  | 'sensing_directional'
  | 'sensing_ambient'
  | 'sensing_contact'
  | 'actuator_motion'
  | 'actuator_fluid'
  | 'actuator_airflow'
  | 'actuator_switch'
  | 'ui_display'
  | 'ui_input'
  | 'ui_indicator'
  | 'power_source'
  | 'power_stage'
  | 'interconnect'
  | 'target_prop';

export type SpatialLocalAxis = '+Z' | '-Z' | '+X' | '-X' | '+Y';

export type SpatialPinSide = '+Z' | '-Z' | '+X' | '-X' | 'left_right' | 'bottom';

export type SpatialMountingZone =
  | 'center_core'
  | 'front_panel'
  | 'edge_facing_target'
  | 'power_rail_side'
  | 'external_stage';

export interface SpatialInteractionZone {
  kind:
    | 'fov_cone'
    | 'swing_arc'
    | 'fluid_pipe'
    | 'airflow'
    | 'probe_tip'
    | 'camera_fov'
    | 'display_view'
    | 'usb_port'
    | 'sd_slot';
  direction: SpatialLocalAxis;
  rangeMm: number;
  coneHalfAngleDeg?: number;
  sweepDeg?: number;
  radiusMm?: number;
}

export interface SpatialKeepOutMm {
  front?: number;
  back?: number;
  left?: number;
  right?: number;
  top?: number;
}

export interface ComponentCatalogItem {
  type: ComponentType;
  nameTh: string;
  nameEn: string;
  descTh: string;
  descEn: string;
  specTag?: string;
  category:
    | 'mcu'
    | 'board'
    | 'output'
    | 'input'
    | 'sensor'
    | 'display'
    | 'actuator'
    | 'power'
    | 'prop';
  footprintMm: { width: number; length: number; height: number };
  pins: ComponentPinDef[];
  /** Universal spatial & physical engineering metadata shared by Renderer, Auto-Layout, Enclosure & MCP */
  role: ComponentSpatialRole;
  /** True physical front face in local coordinates (screen, lens, sensor eyes, USB port, or user-facing side) */
  frontAxis: SpatialLocalAxis;
  /** Local side where pins/wires exit so wire routing avoids crossing the front face */
  pinSide: SpatialPinSide;
  /** Semantic workbench placement zone */
  mountingZone: SpatialMountingZone;
  /** Directional field-of-view, sweep arc, airflow, fluid pipe, probe tip, display view, or port access envelope */
  interactionZone?: SpatialInteractionZone;
  /** Clearance keep-out margins (mm) around local faces so obstacles and wires do not occlude or collide */
  keepOutMm: SpatialKeepOutMm;
  cutoutHint?: {
    shape: 'circle' | 'rect' | 'dual_circle';
    widthMm: number;
    lengthMm: number;
    diameterMm?: number;
  };
  mountingHolesMm?: Array<{ xMm: number; zMm: number; holeDiaMm: number }>;
}

export interface PlacedComponent {
  id: string;
  type: ComponentType;
  label: string;
  /** Position in mm relative to workbench origin */
  xMm: number;
  zMm: number;
  yMm: number;
  /** Yaw rotation around vertical Y axis (degrees) */
  rotationDeg: number;
  /** Pitch rotation around X axis (degrees, -180..180) */
  rotXDeg?: number;
  /** Roll rotation around Z axis (degrees, -180..180) */
  rotZDeg?: number;
  /** Legacy vertical flag — maps to rotXDeg = 90 when rotXDeg is undefined */
  standVertical?: boolean;
  /** Map of component pin key -> ESP32 pin label (e.g. 'D4', '3V3', 'GND', 'GND_R') */
  pinMap: Record<string, string>;
  color?: string;
  /** Asset ID in public/catalog.json when type === 'cad_glb' */
  cadAssetId?: string;
  /** Optional explicit resistance value in Ohms for resistor CAD parts */
  resistanceOhm?: number;
}

export type WireEndpointRef =
  | { kind: 'esp32'; pinLabel: string }
  | { kind: 'comp'; compId: string; pinKey: string };

export type WireRouteMode =
  | 'auto'
  | 'direct'
  | 'perimeter'
  | 'low_profile'
  | 'under_pcb'
  | 'custom';

export interface WireWaypoint {
  xMm: number;
  yMm: number;
  zMm: number;
  pinned?: boolean;
}

export interface WireRouteSpec {
  mode: WireRouteMode;
  waypoints?: WireWaypoint[];
  bundleGroup?: string;
  maxHeightMm?: number;
}

export interface WireClipAnchor {
  id: string;
  xMm: number;
  yMm: number;
  zMm: number;
  rotationDeg: number;
  widthMm?: number;
}

export interface WireCollisionIssue {
  wireId: string;
  wireLabel: string;
  segmentIndex: number;
  xMm: number;
  yMm: number;
  zMm: number;
  blockingPart: 'lid' | 'lip' | 'screw_boss' | 'wall' | 'sloped_roof';
  penetrationMm: number;
  physicallyFixableByReroute: boolean;
  causeEn: string;
  causeTh: string;
}

export interface WireBendWarning {
  wireId: string;
  wireLabel: string;
  minBendRadiusMm: number;
  recommendedMinMm: number;
  severity: 'warning' | 'error';
  messageEn: string;
  messageTh: string;
}

export interface WireOcclusionIssue {
  wireId: string;
  wireLabel: string;
  occludedItemId: string;
  occludedItemLabel: string;
  occlusionType: 'display' | 'mcu' | 'sensor';
}

export interface WireClearanceReport {
  wireCount: number;
  peakWireYmm: number;
  enclosureRoofClearanceMm: number;
  fitsInsideEnclosure: boolean;
  requiredInnerHeightForWiresMm: number;
  recommendedInnerHeightMm: number;
  collidingSegments: WireCollisionIssue[];
  bendRadiusWarnings: WireBendWarning[];
  occludedItems: WireOcclusionIssue[];
  routeModeCounts: Record<WireRouteMode, number>;
  perWireStats: Array<{
    wireId: string;
    label: string;
    mode: WireRouteMode;
    peakYmm: number;
    minBendRadiusMm: number;
    occludesDisplayOrMcu: boolean;
    lengthMm: number;
  }>;
}

export interface WireConnection {
  id: string;
  from: WireEndpointRef;
  to: WireEndpointRef;
  color?: string;
  route?: WireRouteSpec;
}

export interface BoardPose {
  xMm: number;
  zMm: number;
  /** Optional manual elevation above grounded floor (mm) */
  yMm?: number;
  /** Yaw rotation around vertical Y axis (degrees) */
  rotationDeg: number;
  /** Pitch rotation around X axis (degrees, -180..180) */
  rotXDeg?: number;
  /** Roll rotation around Z axis (degrees, -180..180) */
  rotZDeg?: number;
  /** Legacy vertical flag — maps to rotXDeg = 90 when rotXDeg is undefined */
  standVertical?: boolean;
}

export type SelectionTarget =
  | { kind: 'esp32' }
  | { kind: 'comp'; id: string }
  | { kind: 'wire'; compId: string; pinKey: string }
  | { kind: 'extra_wire'; id: string }
  | { kind: 'enclosure' }
  | null;

export type EnclosureStyle =
  | 'snap_fit'
  | 'screw_lid'
  | 'flanged_mount'
  | 'sloped_console'
  | 'open_frame'
  | 'split_ribbed'
  | 'desk_stand';

export type EnclosureShapeProfile = 'rounded_rect' | 'chamfered_oct' | 'pill_stadium';

export type LidStyle = 'solid' | 'recessed_bezel' | 'perforated_grille' | 'none';

export type PcbMountType = 'standoff_m25' | 'snap_rails' | 'slide_cradle' | 'screw_clamps';

export type PcbScrewSize = 'M2' | 'M2_5' | 'M3';

export type ComponentBracketStyle =
  | 'auto_cradle'
  | 'pcb_screw_holes'
  | 'clip_pillars'
  | 'cable_channels';

export type MountAccessoryType =
  | 'none'
  | 'wall_tabs'
  | 'din_rail_clip'
  | 'cable_tie_anchors'
  | 'vesa_75'
  | 'desk_feet';

export type CableExitSide = 'none' | 'back' | 'left' | 'right';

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
  lidStyle: LidStyle;
  pcbMountType: PcbMountType;
  pcbScrewSize?: PcbScrewSize;
  componentBracketStyle: ComponentBracketStyle;
  includeComponentBrackets: boolean;
  mountAccessory: MountAccessoryType;
  cableExitSide: CableExitSide;
  cableExitWidthMm: number;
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
  radarDetected?: boolean;
  waterLevelPct?: number;
  drainValveOpen?: boolean;
  gasPpm?: number;
  soilMoisturePct?: number;
  wifiSsid?: string;
  wifiPass?: string;
  wifiApOnline?: boolean;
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
  lcdDisplayOn?: boolean;
  servoAngles: Record<number, number>;
  neopixelColors: Record<number, string[]>;
  buzzerFreq: number;
  sdFiles?: Record<string, string>;
  sdActive?: boolean;
  waterLevelPct?: number;
  pumpActive?: boolean;
  pumpFlowLph?: number;
  tankOverflow?: boolean;
  wifiConnected?: boolean;
  wifiSsid?: string;
  wifiIp?: string;
  wifiApActive?: boolean;
  wifiSoftApIp?: string;
  wifiApSsid?: string;
  espNowActive?: boolean;
  currentLine?: number | null;
  boardStates?: Record<
    string,
    {
      boardLabel: string;
      running: boolean;
      serialLogs: SerialLogEntry[];
      error: string | null;
      wifiConnected?: boolean;
      wifiIp?: string;
      wifiApActive?: boolean;
      wifiSoftApIp?: string;
      espNowActive?: boolean;
      currentLine?: number | null;
    }
  >;
  espNowPackets?: Array<{ fromBoardId: string; toMac: string; payload: string; timeMs: number }>;
  hardwareWarnings?: string[];
  engineMode?: SimEngineMode;
  electrical?: ElectricalTelemetry;
  riscv?: RiscvTelemetry;
  error: string | null;
}

export type SimEngineMode = 'cpp_interpret' | 'cpp_gcc_hal' | 'micropython' | 'riscv_c3';

export interface ComponentElectricalState {
  voltageV: number;
  currentMa: number;
  powerMw: number;
  overcurrent: boolean;
  burned: boolean;
  missingGnd: boolean;
  unpowered: boolean;
  adcVolts?: number;
  warning?: string;
}

export interface I2cDeviceStatus {
  addr: number;
  compId: string;
  type: string;
  label: string;
  ack: boolean;
  sdaPin: number | null;
  sclPin: number | null;
  reason?: string;
}

export interface ElectricalTelemetry {
  boardPowered: boolean;
  shortCircuit: boolean;
  overvoltageGpio: number[];
  faultMessage: string | null;
  totalCurrentMa: number;
  rail3v3V: number;
  rail5vV: number;
  nodeVoltages: Record<string, number>;
  components: Record<string, ComponentElectricalState>;
  i2cDevices: I2cDeviceStatus[];
  wireSdaPin: number;
  wireSclPin: number;
}

export interface RiscvTelemetry {
  pc: number;
  cycleCount: number;
  regs: number[];
  gpioOut: number;
  gpioEnable: number;
  halted: boolean;
  lastInstrHex: string;
}

export type CompileBoardId =
  | 'esp32_devkit_v1'
  | 'esp32_s3'
  | 'esp32_c3'
  | 'arduino_uno'
  | 'arduino_mega'
  | 'arduino_nano'
  | 'rpi_pico_w'
  | 'stm32_bluepill';

export interface CompileDiagnostic {
  severity: 'error' | 'warning';
  line: number | null;
  col: number | null;
  message: string;
  source: 'compiler' | 'board_check';
}

export interface CompileResult {
  ok: boolean;
  compilerEngine: 'arduino-cli' | 'g++' | 'browser-checker';
  board: CompileBoardId;
  boardLabel: string;
  fqbn: string;
  durationMs: number;
  diagnostics: CompileDiagnostic[];
  rawLog: string;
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
  extraWires?: WireConnection[];
  wireRoutes?: Record<string, WireRouteSpec>;
  wireClips?: WireClipAnchor[];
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
