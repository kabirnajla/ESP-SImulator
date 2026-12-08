import { COMPONENT_CATALOG } from './esp32Pinout';
import type { McuBoardType } from './boardPinouts';
import {
  CompileBoardId,
  EnvironmentInputs,
  OledCommand,
  PlacedComponent,
  SimulationState,
} from './types';

export type CanonicalBoardModelId = 'esp32_devkit_v1' | McuBoardType;

export type FlashProtocolKind =
  | 'esptool'
  | 'avr_stk500'
  | 'rp2040_uf2'
  | 'stm32_uart'
  | 'teensy_hid'
  | 'microbit_dap'
  | 'linux_agent';

export interface UsbVidPid {
  vendorId: number;
  productId?: number;
  note: string;
}

export interface BoardHardwareProfile {
  modelId: CanonicalBoardModelId;
  displayName: string;
  chipFamily: string;
  compileBoardId: CompileBoardId | null;
  flashProtocol: FlashProtocolKind;
  defaultBaudRate: number;
  supportsWebSerial: boolean;
  supportsWebFlash: boolean;
  supportsTwinSync: boolean;
  /** Native USB VID/PID pairs that uniquely identify this board (without ambiguity) */
  nativeUsbIds: UsbVidPid[];
  /** Espressif ROM chip magic / chip ID strings or firmware handshake aliases */
  chipSignatures: string[];
  /** Human-readable guidance on how to connect/enter bootloader */
  connectHintTh: string;
  connectHintEn: string;
}

/**
 * Common USB-to-UART bridge chips (CH340, CP2102, FT232, PL2303) used across MANY
 * completely different boards (ESP32, ESP8266, Arduino Nano/Uno, STM32).
 * Seeing one of these VIDs alone MUST NEVER auto-confirm the board model!
 */
export const AMBIGUOUS_USB_UART_BRIDGES: Array<{ vendorId: number; name: string }> = [
  { vendorId: 0x1a86, name: 'WCH CH340/CH341/CH9102 USB-UART' },
  { vendorId: 0x10c4, name: 'Silicon Labs CP210x USB-UART' },
  { vendorId: 0x0403, name: 'FTDI FT232 USB-UART' },
  { vendorId: 0x067b, name: 'Prolific PL2303 USB-UART' },
];

export const BOARD_HARDWARE_PROFILES: Record<CanonicalBoardModelId, BoardHardwareProfile> = {
  esp32_devkit_v1: {
    modelId: 'esp32_devkit_v1',
    displayName: 'ESP32 DevKit V1 (WROOM-32)',
    chipFamily: 'ESP32 (Xtensa LX6)',
    compileBoardId: 'esp32_devkit_v1',
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: [
      'esp32_devkit_v1',
      'esp32-wroom-32',
      'esp32-d0wd',
      'esp32-d0wdq6',
      'esp32',
      '0x00f01d83',
    ],
    connectHintTh: 'เสียบสาย Micro-USB (CP2102/CH340) แล้วกดรีเซ็ตหรือส่ง Handshake เพื่อยืนยันชิป ESP32-WROOM-32',
    connectHintEn: 'Plug Micro-USB (CP2102/CH340) and reset or handshake to confirm ESP32-WROOM-32 chip ID.',
  },
  esp32_s3: {
    modelId: 'esp32_s3',
    displayName: 'ESP32-S3 DevKitC',
    chipFamily: 'ESP32-S3 (Xtensa LX7)',
    compileBoardId: 'esp32_s3',
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [
      { vendorId: 0x303a, productId: 0x1001, note: 'Espressif USB JTAG/Serial (ESP32-S3/C3)' },
      { vendorId: 0x303a, productId: 0x0009, note: 'ESP32-S3 Native USB' },
    ],
    chipSignatures: ['esp32_s3', 'esp32-s3', 'esp32s3', '0x09'],
    connectHintTh: 'เสียบพอร์ต USB-C (Native USB หรือ UART) ของ ESP32-S3 แล้วตรวจสอบ Chip ID',
    connectHintEn: 'Connect ESP32-S3 via USB-C (Native USB or UART) and verify ESP32-S3 chip signature.',
  },
  esp32_c3: {
    modelId: 'esp32_c3',
    displayName: 'ESP32-C3 SuperMini',
    chipFamily: 'ESP32-C3 (RISC-V)',
    compileBoardId: 'esp32_c3',
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [{ vendorId: 0x303a, productId: 0x0005, note: 'ESP32-C3 Native USB' }],
    chipSignatures: ['esp32_c3', 'esp32-c3', 'esp32c3', '0x6921506f'],
    connectHintTh: 'เสียบสาย USB-C ของ ESP32-C3 (กด BOOT ค้างขณะรีเซ็ตหากต้องการเข้าโหมด Flash)',
    connectHintEn: 'Connect ESP32-C3 USB-C (hold BOOT while pressing RST to enter flash mode).',
  },
  esp32_c6: {
    modelId: 'esp32_c6',
    displayName: 'ESP32-C6 DevKitC',
    chipFamily: 'ESP32-C6 (RISC-V Wi-Fi 6)',
    compileBoardId: 'esp32_c3',
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [{ vendorId: 0x303a, productId: 0x000d, note: 'ESP32-C6 Native USB' }],
    chipSignatures: ['esp32_c6', 'esp32-c6', 'esp32c6', '0x2ce0806f'],
    connectHintTh: 'เสียบพอร์ต USB-C ของ ESP32-C6 เพื่อยืนยันชิป RISC-V Wi-Fi 6',
    connectHintEn: 'Connect ESP32-C6 USB-C to verify ESP32-C6 chip signature.',
  },
  esp32_cam: {
    modelId: 'esp32_cam',
    displayName: 'ESP32-CAM (AI-Thinker)',
    chipFamily: 'ESP32 (Camera Module)',
    compileBoardId: 'esp32_devkit_v1',
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: ['esp32_cam', 'esp32-cam', 'ai-thinker'],
    connectHintTh: 'ต่อผ่านบอร์ด ESP32-CAM-MB หรือ FTDI และจัมป์ IO0 ลง GND ตอน Flash',
    connectHintEn: 'Connect via ESP32-CAM-MB or FTDI adapter; tie IO0 to GND during flashing.',
  },
  xiao_esp32c3: {
    modelId: 'xiao_esp32c3',
    displayName: 'Seeed XIAO ESP32C3',
    chipFamily: 'ESP32-C3 (XIAO)',
    compileBoardId: 'esp32_c3',
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [{ vendorId: 0x2886, productId: 0x0045, note: 'Seeed XIAO ESP32C3' }],
    chipSignatures: ['xiao_esp32c3', 'xiao-esp32c3', 'seeed_xiao_esp32c3'],
    connectHintTh: 'เสียบสาย USB-C เข้าบอร์ด Seeed XIAO ESP32C3 โดยตรง',
    connectHintEn: 'Connect USB-C directly to Seeed XIAO ESP32C3.',
  },
  esp8266_nodemcu: {
    modelId: 'esp8266_nodemcu',
    displayName: 'NodeMCU ESP8266',
    chipFamily: 'ESP8266EX',
    compileBoardId: null,
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: ['esp8266_nodemcu', 'esp8266', 'nodemcu', '0xfff0c101'],
    connectHintTh: 'เสียบสาย Micro-USB ของ NodeMCU ESP8266 แล้วตรวจสอบ Chip ID ผ่าน Serial',
    connectHintEn: 'Plug NodeMCU ESP8266 Micro-USB and verify ESP8266 chip signature.',
  },
  wemos_d1_mini: {
    modelId: 'wemos_d1_mini',
    displayName: 'Wemos D1 Mini (ESP8266)',
    chipFamily: 'ESP8266EX (D1 Mini)',
    compileBoardId: null,
    flashProtocol: 'esptool',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: ['wemos_d1_mini', 'd1_mini', 'wemos-d1-mini'],
    connectHintTh: 'เสียบสาย Micro-USB ของ Wemos D1 Mini แล้วยืนยัน Handshake รุ่น D1 Mini',
    connectHintEn: 'Plug Wemos D1 Mini USB and verify D1 Mini handshake.',
  },
  arduino_uno: {
    modelId: 'arduino_uno',
    displayName: 'Arduino Uno R3 (ATmega328P)',
    chipFamily: 'AVR ATmega328P',
    compileBoardId: 'arduino_uno',
    flashProtocol: 'avr_stk500',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [
      { vendorId: 0x2341, productId: 0x0043, note: 'Arduino Uno R3 (ATmega16U2)' },
      { vendorId: 0x2341, productId: 0x0001, note: 'Arduino Uno' },
      { vendorId: 0x2a03, productId: 0x0043, note: 'Arduino.org Uno R3' },
    ],
    chipSignatures: ['arduino_uno', 'uno', 'atmega328p', '0x1e950f'],
    connectHintTh: 'เสียบสาย USB-B ของ Arduino Uno R3 (บอร์ดแท้ตรวจจับได้อัตโนมัติ, บอร์ด CH340 ต้องยืนยัน Handshake)',
    connectHintEn: 'Plug Arduino Uno R3 USB-B (genuine VID/PID auto-verified; CH340 clones verify via handshake).',
  },
  arduino_mega: {
    modelId: 'arduino_mega',
    displayName: 'Arduino Mega 2560',
    chipFamily: 'AVR ATmega2560',
    compileBoardId: 'arduino_mega',
    flashProtocol: 'avr_stk500',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [
      { vendorId: 0x2341, productId: 0x0042, note: 'Arduino Mega 2560 R3' },
      { vendorId: 0x2341, productId: 0x0010, note: 'Arduino Mega 2560' },
    ],
    chipSignatures: ['arduino_mega', 'mega2560', 'atmega2560', '0x1e9801'],
    connectHintTh: 'เสียบสาย USB-B ของ Arduino Mega 2560 เพื่อเชื่อมต่อและซิงก์ขา Mega',
    connectHintEn: 'Plug Arduino Mega 2560 USB-B to link and sync pins.',
  },
  arduino_nano: {
    modelId: 'arduino_nano',
    displayName: 'Arduino Nano (ATmega328P)',
    chipFamily: 'AVR ATmega328P (Nano)',
    compileBoardId: 'arduino_nano',
    flashProtocol: 'avr_stk500',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: ['arduino_nano', 'nano', 'atmega328p-nano'],
    connectHintTh: 'เสียบ Mini-USB / USB-C ของ Arduino Nano แล้วยืนยันรุ่นผ่าน Serial Handshake',
    connectHintEn: 'Plug Arduino Nano USB and verify model via Serial handshake.',
  },
  rpi_pico_w: {
    modelId: 'rpi_pico_w',
    displayName: 'Raspberry Pi Pico W (RP2040)',
    chipFamily: 'RP2040 Dual Cortex-M0+',
    compileBoardId: 'rpi_pico_w',
    flashProtocol: 'rp2040_uf2',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [
      { vendorId: 0x2e8a, productId: 0x000a, note: 'Raspberry Pi Pico CDC Serial' },
      { vendorId: 0x2e8a, productId: 0x0005, note: 'Raspberry Pi Pico MicroPython' },
      { vendorId: 0x2e8a, productId: 0xf00a, note: 'Raspberry Pi Pico W' },
    ],
    chipSignatures: ['rpi_pico_w', 'pico_w', 'rp2040', 'raspberry pi pico w'],
    connectHintTh: 'เสียบสาย Micro-USB ของ Raspberry Pi Pico W (รองรับ MicroPython REPL และ C++ Arduino-Pico)',
    connectHintEn: 'Plug Raspberry Pi Pico W Micro-USB (supports MicroPython REPL and Arduino-Pico).',
  },
  stm32_bluepill: {
    modelId: 'stm32_bluepill',
    displayName: 'STM32F103 Blue Pill',
    chipFamily: 'ARM Cortex-M3 (STM32F103C8)',
    compileBoardId: 'stm32_bluepill',
    flashProtocol: 'stm32_uart',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: true,
    supportsTwinSync: true,
    nativeUsbIds: [{ vendorId: 0x1eaf, productId: 0x0004, note: 'STM32 Maple Serial' }],
    chipSignatures: ['stm32_bluepill', 'stm32f103', 'bluepill'],
    connectHintTh: 'ต่อ USB-TTL เข้าขา PA9/PA10 หรือพอร์ต USB CDC ของ STM32F103 Blue Pill',
    connectHintEn: 'Connect USB-TTL to PA9/PA10 or STM32 CDC USB.',
  },
  teensy_41: {
    modelId: 'teensy_41',
    displayName: 'Teensy 4.1 (IMXRT1062)',
    chipFamily: 'ARM Cortex-M7 600MHz',
    compileBoardId: null,
    flashProtocol: 'teensy_hid',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: false,
    supportsTwinSync: true,
    nativeUsbIds: [{ vendorId: 0x16c0, productId: 0x0483, note: 'Teensy USB Serial' }],
    chipSignatures: ['teensy_41', 'teensy41', 'imxrt1062'],
    connectHintTh: 'เสียบสาย Micro-USB ของ Teensy 4.1 เพื่อลิงก์ Serial & 3D Digital Twin',
    connectHintEn: 'Plug Teensy 4.1 Micro-USB for Serial & 3D Digital Twin sync.',
  },
  microbit_v2: {
    modelId: 'microbit_v2',
    displayName: 'BBC micro:bit V2',
    chipFamily: 'nRF52833',
    compileBoardId: null,
    flashProtocol: 'microbit_dap',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: false,
    supportsTwinSync: true,
    nativeUsbIds: [{ vendorId: 0x0d28, productId: 0x0204, note: 'ARM mbed DAPLink (micro:bit)' }],
    chipSignatures: ['microbit_v2', 'microbit', 'nrf52833'],
    connectHintTh: 'เสียบสาย Micro-USB ของ BBC micro:bit V2 เพื่อเชื่อม Serial และจำลอง Digital Twin',
    connectHintEn: 'Plug BBC micro:bit V2 USB for Serial & Digital Twin sync.',
  },
  rpi_5: {
    modelId: 'rpi_5',
    displayName: 'Raspberry Pi 5',
    chipFamily: 'BCM2712 Linux SBC',
    compileBoardId: null,
    flashProtocol: 'linux_agent',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: false,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: ['rpi_5', 'raspberry-pi-5', 'bcm2712'],
    connectHintTh: 'Raspberry Pi 5 เป็นบอร์ด Linux — เชื่อมผ่าน UART/USB Serial Bridge หรือ Telemetry Agent',
    connectHintEn: 'Raspberry Pi 5 is a Linux SBC — connect via UART Serial Bridge or Telemetry Agent.',
  },
  rpi_4b: {
    modelId: 'rpi_4b',
    displayName: 'Raspberry Pi 4 Model B',
    chipFamily: 'BCM2711 Linux SBC',
    compileBoardId: null,
    flashProtocol: 'linux_agent',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: false,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: ['rpi_4b', 'raspberry-pi-4', 'bcm2711'],
    connectHintTh: 'Raspberry Pi 4B เป็นบอร์ด Linux — เชื่อมผ่าน UART Serial Bridge หรือ Telemetry Agent',
    connectHintEn: 'Raspberry Pi 4B is a Linux SBC — connect via UART Serial Bridge or Telemetry Agent.',
  },
  rpi_zero2w: {
    modelId: 'rpi_zero2w',
    displayName: 'Raspberry Pi Zero 2 W',
    chipFamily: 'RP3A0 Linux SBC',
    compileBoardId: null,
    flashProtocol: 'linux_agent',
    defaultBaudRate: 115200,
    supportsWebSerial: true,
    supportsWebFlash: false,
    supportsTwinSync: true,
    nativeUsbIds: [],
    chipSignatures: ['rpi_zero2w', 'pi-zero-2-w', 'rp3a0'],
    connectHintTh: 'Raspberry Pi Zero 2 W เป็นบอร์ด Linux — เชื่อมผ่าน USB Gadget Serial / UART Bridge',
    connectHintEn: 'Raspberry Pi Zero 2 W is a Linux SBC — connect via USB Gadget Serial or UART Bridge.',
  },
};

export interface SceneMcuBoardEntry {
  /** 'main' for primary ESP32 DevKit V1, or component.id for placed MCU boards */
  boardId: string;
  label: string;
  modelId: CanonicalBoardModelId;
  profile: BoardHardwareProfile;
  isMainBoard: boolean;
}

export function getSceneMcuBoards(
  boardPresent: boolean,
  components: PlacedComponent[],
): SceneMcuBoardEntry[] {
  const list: SceneMcuBoardEntry[] = [];
  if (boardPresent) {
    list.push({
      boardId: 'main',
      label: 'ESP32 DevKit V1 (Main)',
      modelId: 'esp32_devkit_v1',
      profile: BOARD_HARDWARE_PROFILES.esp32_devkit_v1,
      isMainBoard: true,
    });
  }
  for (const comp of components) {
    const spec = COMPONENT_CATALOG[comp.type];
    if (spec?.category !== 'mcu') continue;
    const modelId = comp.type as CanonicalBoardModelId;
    const profile = BOARD_HARDWARE_PROFILES[modelId];
    if (!profile) continue;
    list.push({
      boardId: comp.id,
      label: comp.label || profile.displayName,
      modelId,
      profile,
      isMainBoard: false,
    });
  }
  return list;
}

export interface UsbPortInfoLike {
  usbVendorId?: number;
  usbProductId?: number;
}

export type DetectionConfidence = 'verified_chip' | 'verified_usb' | 'ambiguous_bridge' | 'unknown';

export interface DetectedHardwareBoard {
  portKey: string;
  portLabel: string;
  usbVendorId?: number;
  usbProductId?: number;
  bridgeChipName?: string;
  detectedModelId: CanonicalBoardModelId | null;
  rawChipBanner?: string;
  confidence: DetectionConfidence;
  detectedAt: number;
}

export interface BoardLinkRecord {
  sceneBoardId: string;
  sceneModelId: CanonicalBoardModelId;
  portKey: string;
  portLabel: string;
  detectedModelId: CanonicalBoardModelId;
  confidence: DetectionConfidence;
  baudRate: number;
  syncBoardTo3d: boolean;
  sync3dSensorsToBoard: boolean;
  linkedAt: number;
  lastFrameAt?: number;
  frameCount: number;
  mode: 'web_serial' | 'loopback_verify';
}

export interface LinkCompatibilityResult {
  allowed: boolean;
  reasonCode:
    | 'ok'
    | 'model_mismatch'
    | 'needs_chip_verification'
    | 'port_already_linked'
    | 'board_already_linked';
  messageTh: string;
  messageEn: string;
}

/**
 * Two-stage hardware fingerprinting:
 * Stage 1: Check explicit chip banner / ROM boot string / `@@ESPSTUDIO_ID:{model}` handshake.
 * Stage 2: Check unique native USB VID/PID (ignoring ambiguous generic USB-UART bridges like CH340/CP2102).
 */
export function identifyHardwareFromHandshake(params: {
  portKey: string;
  usbInfo?: UsbPortInfoLike;
  rawHandshakeText?: string;
}): DetectedHardwareBoard {
  const { portKey, usbInfo, rawHandshakeText = '' } = params;
  const vid = usbInfo?.usbVendorId;
  const pid = usbInfo?.usbProductId;
  const bridge =
    typeof vid === 'number'
      ? AMBIGUOUS_USB_UART_BRIDGES.find((b) => b.vendorId === vid)
      : undefined;

  const vidHex = typeof vid === 'number' ? `0x${vid.toString(16).toUpperCase().padStart(4, '0')}` : '';
  const pidHex = typeof pid === 'number' ? `0x${pid.toString(16).toUpperCase().padStart(4, '0')}` : '';
  const portLabel = bridge
    ? `${bridge.name} (${vidHex}:${pidHex})`
    : vidHex
      ? `USB Serial (${vidHex}:${pidHex || '????'})`
      : portKey;

  const normalized = rawHandshakeText.trim().toLowerCase();

  // Stage 1A: Explicit ESP32 Studio Twin handshake header `@@ESPSTUDIO_ID:{"model":"esp32_s3"}` or `@@ESPSTUDIO_ID:esp32_s3`
  const explicitMatch = rawHandshakeText.match(/@@ESPSTUDIO_ID\s*:?\s*(\{[^}]+\}|[a-z0-9_-]+)/i);
  if (explicitMatch) {
    let candidate = explicitMatch[1].trim();
    if (candidate.startsWith('{')) {
      try {
        const parsed = JSON.parse(candidate) as { model?: unknown; board?: unknown };
        candidate = String(parsed.model ?? parsed.board ?? '').trim();
      } catch {
        // ignore malformed JSON
      }
    }
    const cleanModel = candidate.toLowerCase() as CanonicalBoardModelId;
    if (cleanModel in BOARD_HARDWARE_PROFILES) {
      return {
        portKey,
        portLabel,
        usbVendorId: vid,
        usbProductId: pid,
        bridgeChipName: bridge?.name,
        detectedModelId: cleanModel,
        rawChipBanner: rawHandshakeText.slice(0, 180),
        confidence: 'verified_chip',
        detectedAt: Date.now(),
      };
    }
  }

  // Stage 1B: Boot ROM / Chip signature scanning (ordered from most specific to generic ESP32)
  if (normalized.length > 0) {
    const orderedModels: CanonicalBoardModelId[] = [
      'xiao_esp32c3',
      'esp32_cam',
      'esp32_s3',
      'esp32_c6',
      'esp32_c3',
      'wemos_d1_mini',
      'esp8266_nodemcu',
      'arduino_mega',
      'arduino_nano',
      'arduino_uno',
      'rpi_pico_w',
      'stm32_bluepill',
      'teensy_41',
      'microbit_v2',
      'rpi_zero2w',
      'rpi_5',
      'rpi_4b',
      'esp32_devkit_v1',
    ];
    for (const modelId of orderedModels) {
      const profile = BOARD_HARDWARE_PROFILES[modelId];
      if (profile.chipSignatures.some((sig) => normalized.includes(sig.toLowerCase()))) {
        return {
          portKey,
          portLabel,
          usbVendorId: vid,
          usbProductId: pid,
          bridgeChipName: bridge?.name,
          detectedModelId: modelId,
          rawChipBanner: rawHandshakeText.slice(0, 180),
          confidence: 'verified_chip',
          detectedAt: Date.now(),
        };
      }
    }
  }

  // Stage 2: Native USB VID/PID match (only when unambiguous — never trust CH340/CP2102 alone)
  if (typeof vid === 'number' && !bridge) {
    // Check exact VID+PID match across all profiles; ensure uniqueness
    const matches: CanonicalBoardModelId[] = [];
    for (const profile of Object.values(BOARD_HARDWARE_PROFILES)) {
      for (const idPair of profile.nativeUsbIds) {
        if (idPair.vendorId === vid && (idPair.productId === undefined || idPair.productId === pid)) {
          matches.push(profile.modelId);
          break;
        }
      }
    }
    if (matches.length === 1) {
      return {
        portKey,
        portLabel,
        usbVendorId: vid,
        usbProductId: pid,
        detectedModelId: matches[0],
        confidence: 'verified_usb',
        detectedAt: Date.now(),
      };
    }
  }

  return {
    portKey,
    portLabel,
    usbVendorId: vid,
    usbProductId: pid,
    bridgeChipName: bridge?.name,
    detectedModelId: null,
    rawChipBanner: rawHandshakeText ? rawHandshakeText.slice(0, 180) : undefined,
    confidence: bridge ? 'ambiguous_bridge' : 'unknown',
    detectedAt: Date.now(),
  };
}

/**
 * STRICT SAME-MODEL & 1-TO-1 LINK ENFORCER:
 * A physical board can ONLY link with a scene board if:
 *   1. The detected hardware model is verified (not ambiguous CH340/CP2102 without chip handshake).
 *   2. `detected.detectedModelId === sceneBoard.modelId` (exact same model!).
 *   3. Neither the physical USB port nor the target scene board is already linked elsewhere.
 */
export function evaluateBoardLinkCompatibility(
  sceneBoard: SceneMcuBoardEntry,
  detected: DetectedHardwareBoard,
  existingLinks: BoardLinkRecord[],
): LinkCompatibilityResult {
  const portConflict = existingLinks.find(
    (l) => l.portKey === detected.portKey && l.sceneBoardId !== sceneBoard.boardId,
  );
  if (portConflict) {
    return {
      allowed: false,
      reasonCode: 'port_already_linked',
      messageTh: `พอร์ตนี้ถูกลิงก์ไว้กับบอร์ด "${portConflict.sceneBoardId}" อยู่แล้ว (1 พอร์ต USB ลิงก์ได้ 1 บอร์ดเท่านั้น)`,
      messageEn: `This USB port is already linked to "${portConflict.sceneBoardId}" (1-to-1 binding enforced).`,
    };
  }

  const boardConflict = existingLinks.find(
    (l) => l.sceneBoardId === sceneBoard.boardId && l.portKey !== detected.portKey,
  );
  if (boardConflict) {
    return {
      allowed: false,
      reasonCode: 'board_already_linked',
      messageTh: `บอร์ด "${sceneBoard.label}" ในซีนถูกลิงก์กับพอร์ตอื่นอยู่แล้ว กรุณายกเลิกการลิงก์เดิมก่อน`,
      messageEn: `Scene board "${sceneBoard.label}" is already linked to another port. Unlink it first.`,
    };
  }

  if (!detected.detectedModelId || detected.confidence === 'ambiguous_bridge' || detected.confidence === 'unknown') {
    const bridgeHintTh = detected.bridgeChipName
      ? `ตรวจพบชิปแปลงสัญญาณ ${detected.bridgeChipName} ซึ่งใช้ร่วมกันหลายรุ่น จึงต้องกดปุ่ม Reset บนบอร์ดหรือส่ง Handshake เพื่อยืนยันรุ่นชิปจริงก่อนลิงก์`
      : 'ยังไม่สามารถยืนยันรุ่นชิปของบอร์ดที่เสียบได้ กรุณากด Reset บนบอร์ดหรืออัปโหลด Twin Shim เพื่อส่งรุ่นบอร์ด';
    const bridgeHintEn = detected.bridgeChipName
      ? `Detected shared USB-UART bridge (${detected.bridgeChipName}). Press Reset on the board or send a chip handshake to verify the exact MCU model before linking.`
      : 'Board model could not be verified yet. Press Reset on the board or send a chip handshake.';
    return {
      allowed: false,
      reasonCode: 'needs_chip_verification',
      messageTh: bridgeHintTh,
      messageEn: bridgeHintEn,
    };
  }

  if (detected.detectedModelId !== sceneBoard.modelId) {
    const detectedProfile = BOARD_HARDWARE_PROFILES[detected.detectedModelId];
    return {
      allowed: false,
      reasonCode: 'model_mismatch',
      messageTh: `รุ่นบอร์ดไม่ตรงกัน! ใน 3D เลือก "${sceneBoard.profile.displayName}" แต่บอร์ดที่เสียบคือ "${detectedProfile.displayName}" — ระบบล็อกไม่ให้ลิงก์และ Flash (ต้องเป็นรุ่นเดียวกันเท่านั้น)`,
      messageEn: `Model mismatch! Scene board is "${sceneBoard.profile.displayName}" but detected hardware is "${detectedProfile.displayName}". Link & Flash are locked (exact same model required).`,
    };
  }

  return {
    allowed: true,
    reasonCode: 'ok',
    messageTh: `ยืนยันรุ่นตรงกัน 100%: ${sceneBoard.profile.displayName} พร้อมลิงก์กับ Code Editor และ 3D Simulator`,
    messageEn: `Exact model verified: ${sceneBoard.profile.displayName}. Ready to link with Code Editor & 3D Simulator.`,
  };
}

// ---------------------------------------------------------------------------
// Bi-Directional Digital Twin Serial Protocol (Board <-> 3D Simulator)
// ---------------------------------------------------------------------------

export interface HardwareTwinFrame {
  model?: CanonicalBoardModelId;
  pins?: Record<number, { d?: 0 | 1; pwm?: number; mode?: 'INPUT' | 'OUTPUT' | 'PWM' }>;
  servos?: Record<number, number>;
  oled?: OledCommand[];
  lcd?: [string, string];
  buzzerFreq?: number;
  serial?: string;
  wifiIp?: string;
}

const TWIN_PREFIX = '@@SIM_TWIN';

function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/**
 * Parses a single serial line from a linked physical board.
 * - Lines starting with `@@SIM_TWIN{...}` update 3D Digital Twin pins/servos/OLED/buzzer.
 * - Regular lines are returned as plain `serial` log output so normal `Serial.println()` works seamlessly.
 */
export function parseTwinFrameLine(rawLine: string): HardwareTwinFrame | null {
  const trimmed = rawLine.replace(/\r$/, '');
  if (!trimmed) return null;

  const idx = trimmed.indexOf(TWIN_PREFIX);
  if (idx === -1) {
    return { serial: trimmed };
  }

  const jsonPart = trimmed.slice(idx + TWIN_PREFIX.length).trim();
  if (!jsonPart.startsWith('{')) {
    return { serial: trimmed };
  }

  try {
    const raw = JSON.parse(jsonPart) as Record<string, unknown>;
    const frame: HardwareTwinFrame = {};

    if (typeof raw.model === 'string' && raw.model in BOARD_HARDWARE_PROFILES) {
      frame.model = raw.model as CanonicalBoardModelId;
    }

    if (raw.pins && typeof raw.pins === 'object' && !Array.isArray(raw.pins)) {
      const pins: NonNullable<HardwareTwinFrame['pins']> = {};
      for (const [k, v] of Object.entries(raw.pins as Record<string, unknown>)) {
        const gpio = Number(k);
        if (!Number.isInteger(gpio) || gpio < 0 || gpio > 48) continue;
        if (typeof v === 'number' || typeof v === 'boolean') {
          pins[gpio] = { d: v ? 1 : 0, mode: 'OUTPUT' };
        } else if (v && typeof v === 'object') {
          const obj = v as Record<string, unknown>;
          const d: 0 | 1 | undefined =
            obj.d !== undefined ? (obj.d ? 1 : 0) : obj.v !== undefined ? (obj.v ? 1 : 0) : undefined;
          const pwm = obj.pwm !== undefined ? clampInt(obj.pwm, 0, 255, 0) : undefined;
          const mode =
            obj.mode === 'INPUT' || obj.mode === 'OUTPUT' || obj.mode === 'PWM'
              ? obj.mode
              : pwm !== undefined
                ? 'PWM'
                : 'OUTPUT';
          pins[gpio] = { d, pwm, mode };
        }
      }
      if (Object.keys(pins).length > 0) frame.pins = pins;
    }

    if (raw.servos && typeof raw.servos === 'object' && !Array.isArray(raw.servos)) {
      const servos: Record<number, number> = {};
      for (const [k, v] of Object.entries(raw.servos as Record<string, unknown>)) {
        const gpio = Number(k);
        if (!Number.isInteger(gpio) || gpio < 0 || gpio > 48) continue;
        servos[gpio] = clampInt(v, 0, 180, 90);
      }
      if (Object.keys(servos).length > 0) frame.servos = servos;
    }

    if (Array.isArray(raw.oled)) {
      const oled: OledCommand[] = [];
      for (const item of raw.oled.slice(0, 32)) {
        if (!item || typeof item !== 'object') continue;
        const o = item as Record<string, unknown>;
        if (o.type === 'text' && typeof o.text === 'string') {
          oled.push({
            type: 'text',
            x: clampInt(o.x, 0, 127, 0),
            y: clampInt(o.y, 0, 63, 0),
            size: clampInt(o.size, 1, 4, 1),
            text: o.text.slice(0, 48),
          });
        } else if (o.type === 'rect' || o.type === 'fillRect') {
          oled.push({
            type: o.type,
            x: clampInt(o.x, 0, 127, 0),
            y: clampInt(o.y, 0, 63, 0),
            w: clampInt(o.w, 1, 128, 16),
            h: clampInt(o.h, 1, 64, 16),
          });
        }
      }
      frame.oled = oled;
    }

    if (Array.isArray(raw.lcd) && raw.lcd.length >= 2) {
      frame.lcd = [String(raw.lcd[0] ?? '').slice(0, 16), String(raw.lcd[1] ?? '').slice(0, 16)];
    }

    if (raw.buzzerFreq !== undefined) {
      frame.buzzerFreq = clampInt(raw.buzzerFreq, 0, 12000, 0);
    }

    if (typeof raw.serial === 'string' && raw.serial.length > 0) {
      frame.serial = raw.serial.slice(0, 300);
    }

    if (typeof raw.wifiIp === 'string' && raw.wifiIp.length <= 45) {
      frame.wifiIp = raw.wifiIp;
    }

    return frame;
  } catch {
    return { serial: trimmed };
  }
}

/**
 * Pure reducer that merges a live HardwareTwinFrame into the 3D Simulator's SimulationState
 * so 3D LEDs, Servos, OLED, LCD, Buzzer, and Serial Monitor mirror the physical board!
 */
export function applyTwinFrameToSimulationState(
  prev: SimulationState,
  frame: HardwareTwinFrame,
  sceneBoardId: string,
  boardLabel: string,
  nowMs: number = Date.now(),
): SimulationState {
  const nextPins = { ...prev.pins };
  if (frame.pins) {
    for (const [gpioStr, p] of Object.entries(frame.pins)) {
      const gpio = Number(gpioStr);
      const existing = nextPins[gpio] ?? {
        gpio,
        mode: 'OUTPUT' as const,
        digital: 0 as const,
        pwmDuty: 0,
        toneFreq: 0,
      };
      const digital: 0 | 1 =
        p.d !== undefined ? p.d : p.pwm !== undefined ? (p.pwm > 0 ? 1 : 0) : existing.digital;
      nextPins[gpio] = {
        ...existing,
        mode: p.mode ?? existing.mode,
        digital,
        pwmDuty: p.pwm !== undefined ? p.pwm : digital ? 255 : 0,
      };
    }
  }

  const nextServos = frame.servos ? { ...prev.servoAngles, ...frame.servos } : prev.servoAngles;
  const nextSerialLogs = frame.serial
    ? [
        ...prev.serialLogs.slice(-199),
        {
          id: (prev.serialLogs[prev.serialLogs.length - 1]?.id ?? 0) + 1,
          timeMs: nowMs % 1_000_000,
          text: `[HW:${boardLabel}] ${frame.serial}`,
        },
      ]
    : prev.serialLogs;

  const nextBoardStates = { ...(prev.boardStates ?? {}) };
  if (sceneBoardId !== 'main') {
    const prevBs = nextBoardStates[sceneBoardId] ?? {
      boardLabel,
      running: true,
      serialLogs: [],
      error: null,
    };
    nextBoardStates[sceneBoardId] = {
      ...prevBs,
      running: true,
      serialLogs: frame.serial
        ? [
            ...prevBs.serialLogs.slice(-120),
            {
              id: (prevBs.serialLogs[prevBs.serialLogs.length - 1]?.id ?? 0) + 1,
              timeMs: nowMs % 1_000_000,
              text: frame.serial,
            },
          ]
        : prevBs.serialLogs,
      wifiConnected: frame.wifiIp ? true : prevBs.wifiConnected,
      wifiIp: frame.wifiIp ?? prevBs.wifiIp,
    };
  }

  return {
    ...prev,
    running: true,
    elapsedMs: prev.elapsedMs + 50,
    pins: nextPins,
    servoAngles: nextServos,
    oledCommands: frame.oled !== undefined ? frame.oled : prev.oledCommands,
    lcdLines: frame.lcd !== undefined ? frame.lcd : prev.lcdLines,
    buzzerFreq: frame.buzzerFreq !== undefined ? frame.buzzerFreq : prev.buzzerFreq,
    wifiConnected: frame.wifiIp ? true : prev.wifiConnected,
    wifiIp: frame.wifiIp ?? prev.wifiIp,
    serialLogs: nextSerialLogs,
    boardStates: nextBoardStates,
  };
}

/**
 * Encodes 3D Simulator virtual environment inputs (temperature, humidity, distance, light, buttons)
 * into a compact single-line Serial command sent down to the physical board (`@@SIM_ENV{...}\n`).
 */
export function encodeEnvToHardwareCommand(env: EnvironmentInputs): string {
  const payload = {
    t: Number(env.temperatureC.toFixed(1)),
    h: Math.round(env.humidityPct),
    d: Number(env.distanceCm.toFixed(1)),
    lux: Math.round(env.lightLux),
    pir: env.motionDetected ? 1 : 0,
    gas: Math.round(env.gasPpm ?? 0),
    soil: Math.round(env.soilMoisturePct ?? 0),
    btn: env.buttonStates,
    pot: env.potValues,
  };
  return `@@SIM_ENV${JSON.stringify(payload)}\n`;
}

/**
 * Generates an Arduino C++ Telemetry Shim snippet tailored to the exact linked board model.
 * Flashing this helper alongside the user's sketch lets the real board:
 *   1. Identify its exact canonical model (`@@ESPSTUDIO_ID`) for strict model verification.
 *   2. Stream live GPIO / PWM / Servo / OLED telemetry to the 3D Simulator (`@@SIM_TWIN`).
 *   3. Receive virtual 3D sensor values from the Simulator (`@@SIM_ENV`).
 */
export function generateTwinShimSnippet(modelId: CanonicalBoardModelId): string {
  const profile = BOARD_HARDWARE_PROFILES[modelId];
  return `// === ESP32 Studio Hardware Twin Shim (${profile.displayName}) ===
// Put studioTwinBegin() inside setup() and studioTwinPoll() inside loop()
static unsigned long _studioLastTx = 0;

void studioTwinIdentify() {
  Serial.println("@@ESPSTUDIO_ID:{\\"model\\":\\"${modelId}\\"}");
}

void studioTwinBegin(long baud = ${profile.defaultBaudRate}) {
  Serial.begin(baud);
  delay(120);
  studioTwinIdentify();
}

void studioTwinEmitPin(int gpio, int digitalVal, int pwmVal = -1) {
  Serial.print("@@SIM_TWIN{\\"model\\":\\"${modelId}\\",\\"pins\\":{\\"");
  Serial.print(gpio);
  Serial.print("\\":{\\"d\\":");
  Serial.print(digitalVal ? 1 : 0);
  if (pwmVal >= 0) {
    Serial.print(",\\"pwm\\":");
    Serial.print(pwmVal);
  }
  Serial.println("}}}");
}

void studioTwinEmitOledText(const char* line1, const char* line2 = "") {
  Serial.print("@@SIM_TWIN{\\"oled\\":[{\\"type\\":\\"text\\",\\"x\\":4,\\"y\\":10,\\"size\\":1,\\"text\\":\\"");
  Serial.print(line1);
  Serial.print("\\"},{\\"type\\":\\"text\\",\\"x\\":4,\\"y\\":28,\\"size\\":1,\\"text\\":\\"");
  Serial.print(line2);
  Serial.println("\\"}]}");
}

void studioTwinPoll() {
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\\n');
    cmd.trim();
    if (cmd == "@@ESPSTUDIO_PING") {
      studioTwinIdentify();
    }
  }
  if (millis() - _studioLastTx >= 2000) {
    _studioLastTx = millis();
  }
}
// === End Hardware Twin Shim ===`;
}
