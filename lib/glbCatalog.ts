import rawCatalog from '../public/catalog.json';
import { ComponentPinDef } from './types';

export type GlbCategory =
  | 'maker'
  | 'rf'
  | 'display'
  | 'ic'
  | 'relay'
  | 'usb'
  | 'header'
  | 'socket'
  | 'switch'
  | 'buzzer'
  | 'led'
  | 'resistor'
  | 'capacitor';

export interface GlbPinDef extends ComponentPinDef {
  xMm: number;
  yMm: number;
  zMm: number;
}

export interface RawCatalogAsset {
  id: string;
  label: string;
  category: string;
  sourceType: string;
  sourcePath: string;
  sourceUrl?: string;
  license: string;
  pinMarkers: Array<{ node: string; kind: string; electricalPin: string | null }>;
  pinoutVerified: boolean;
  meshNodes: string[];
  modelUrl: string;
  bytes: number;
  boundsM: {
    min: [number, number, number];
    max: [number, number, number];
  };
  detailLevel: string;
  coverage: string;
  assemblyView?: {
    mode: string;
    selectableCount: number;
    completeBom: boolean;
  };
}

export interface GlbCatalogAsset {
  id: string;
  label: string;
  nameTh: string;
  nameEn: string;
  descTh: string;
  descEn: string;
  category: GlbCategory;
  modelUrl: string;
  bytes: number;
  license: string;
  detailLevel: string;
  meshNodeCount: number;
  selectableCount: number;
  pinMarkerNames: string[];
  isBoard: boolean;
  featuredRank: number;
  footprintMm: {
    width: number;
    length: number;
    height: number;
  };
  pins: GlbPinDef[];
}

export interface GlbCategoryMeta {
  id: GlbCategory;
  labelTh: string;
  labelEn: string;
  accentHex: string;
}

export const GLB_CATEGORY_ORDER: GlbCategoryMeta[] = [
  { id: 'maker', labelTh: 'บอร์ด Maker / Pi / ESP', labelEn: 'Maker & Dev Boards', accentHex: '#15803D' },
  { id: 'rf', labelTh: 'โมดูล RF / ESP32', labelEn: 'ESP32 RF Modules', accentHex: '#EA580C' },
  { id: 'display', labelTh: 'จอแสดงผล CAD', labelEn: 'CAD Displays', accentHex: '#0284C7' },
  { id: 'ic', labelTh: 'ชิป IC (DIP/SOIC/LQFP/QFN)', labelEn: 'IC Packages', accentHex: '#4F46E5' },
  { id: 'relay', labelTh: 'รีเลย์อุตสาหกรรม', labelEn: 'Relays (Omron/Finder)', accentHex: '#0F766E' },
  { id: 'usb', labelTh: 'พอร์ต USB-C / Micro', labelEn: 'USB Connectors', accentHex: '#2563EB' },
  { id: 'header', labelTh: 'หัวเข็ม Pin Header', labelEn: 'Pin Headers', accentHex: '#B45309' },
  { id: 'socket', labelTh: 'ซ็อกเก็ต Pin Socket', labelEn: 'Pin Sockets', accentHex: '#78716C' },
  { id: 'switch', labelTh: 'สวิตช์ปุ่มกด', labelEn: 'Tactile Switches', accentHex: '#DC2626' },
  { id: 'buzzer', labelTh: 'ลำโพง Buzzer', labelEn: 'Buzzers', accentHex: '#9333EA' },
  { id: 'led', labelTh: 'หลอด LED (SMD/THT)', labelEn: 'LEDs (SMD & THT)', accentHex: '#E11D48' },
  { id: 'resistor', labelTh: 'ตัวต้านทาน (SMD/Axial)', labelEn: 'Resistors', accentHex: '#D97706' },
  { id: 'capacitor', labelTh: 'ตัวเก็บประจุ (SMD/Elec)', labelEn: 'Capacitors', accentHex: '#0891B2' },
];

const FEATURED_OVERRIDES: Record<
  string,
  {
    nameTh: string;
    nameEn: string;
    descTh: string;
    descEn: string;
    isBoard: boolean;
    rank: number;
  }
> = {
  'raspberrypi-pico-w': {
    nameTh: 'Raspberry Pi Pico W (โมเดล CAD ผู้ผลิต)',
    nameEn: 'Raspberry Pi Pico W (Manufacturer CAD)',
    descTh: 'โมเดล 3D จริงจากไฟล์ CAD ผู้ผลิต (77 ชิ้นส่วนย่อย · RP2040 + CYW43439 Wi-Fi + 40 ขา GPIO)',
    descEn: 'Official manufacturer-layout KiCad 3D assembly (77 mesh nodes · RP2040 + Wi-Fi + 40 GPIO).',
    isBoard: true,
    rank: 1,
  },
  'raspberrypi-pico': {
    nameTh: 'Raspberry Pi Pico R3 (โมเดล CAD ผู้ผลิต)',
    nameEn: 'Raspberry Pi Pico R3 (Manufacturer CAD)',
    descTh: 'โมเดล 3D จริงจากไฟล์ CAD ผู้ผลิต (51 ชิ้นส่วนย่อย · RP2040 Dual-Core + 40 ขา GPIO)',
    descEn: 'Official manufacturer-layout KiCad 3D assembly (51 mesh nodes · RP2040 + 40 GPIO).',
    isBoard: true,
    rank: 2,
  },
  'esp32-devkit-30pin-visual': {
    nameTh: 'ESP32 DevKit 30-Pin (GLB 3D)',
    nameEn: 'ESP32 DevKit 30-Pin (GLB CAD)',
    descTh: 'บอร์ด ESP32 30 ขาแบบ 3D GLB พร้อมพินมาร์กเกอร์ครบ 30 ขา เกราะโลหะ RF และ USB',
    descEn: '30-pin ESP32 DevKit GLB model with 30 pin markers, RF shield, buttons & USB port.',
    isBoard: true,
    rank: 3,
  },
  'esp32-s3-wroom-1': {
    nameTh: 'โมดูล ESP32-S3-WROOM-1 (KiCad STEP)',
    nameEn: 'ESP32-S3-WROOM-1 RF Module',
    descTh: 'โมดูล RF แพ็กเกจจริงจาก KiCad STEP (18×25.5 มม.) สำหรับออกแบบ PCB และกล่อง CAD',
    descEn: 'Official KiCad STEP package CAD for ESP32-S3-WROOM-1 (18×25.5mm).',
    isBoard: true,
    rank: 4,
  },
  'esp32-wroom-32e': {
    nameTh: 'โมดูล ESP32-WROOM-32E (KiCad STEP)',
    nameEn: 'ESP32-WROOM-32E RF Module',
    descTh: 'โมดูล Wi-Fi/BT รุ่นอัปเกรด ECO V3 แพ็กเกจขนาดจริง 18×25.5 มม. จาก KiCad STEP',
    descEn: 'KiCad STEP package CAD for ESP32-WROOM-32E (18×25.5mm).',
    isBoard: true,
    rank: 5,
  },
  'esp32-wroom-32': {
    nameTh: 'โมดูล ESP32-WROOM-32 (KiCad STEP)',
    nameEn: 'ESP32-WROOM-32 RF Module',
    descTh: 'โมดูล ESP32 คลาสสิกแพ็กเกจขนาดจริงจาก KiCad STEP พร้อมเสา PCB ในตัว',
    descEn: 'Classic ESP32-WROOM-32 RF module CAD model from KiCad STEP library.',
    isBoard: true,
    rank: 6,
  },
  'adafruit-ssd1306': {
    nameTh: 'จอ OLED Adafruit SSD1306 (CAD 3D)',
    nameEn: 'Adafruit SSD1306 OLED (CAD)',
    descTh: 'บอร์ดจอ OLED 128×64 รุ่น Adafruit ขนาดจริง 35×35.6 มม. พร้อมรูยึดน็อต 4 มุม',
    descEn: 'Adafruit SSD1306 128×64 OLED breakout CAD model (35×35.6mm).',
    isBoard: true,
    rank: 7,
  },
  'lcd1602-visual': {
    nameTh: 'จอ LCD 1602 Raystar RC1602A (CAD 3D)',
    nameEn: 'LCD1602 Raystar RC1602A CAD',
    descTh: 'โมเดล CAD แพ็กเกจมาตรฐาน Raystar RC1602A ขนาดจริง 84×44 มม. สำหรับออกแบบช่องเจาะกล่อง',
    descEn: 'Raystar RC1602A 16×2 LCD mechanical package CAD (84×44mm).',
    isBoard: true,
    rank: 8,
  },
  'breadboard-400-style-visual': {
    nameTh: 'บอร์ดทดลอง Breadboard 400 จุด (GLB 3D)',
    nameEn: '400-Point Breadboard (GLB)',
    descTh: 'บอร์ดทดลอง 400 รูแบบหลุมลึก 3D จริง ขนาด 82.6×55 มม.',
    descEn: '400-point recessed-socket breadboard GLB model (82.6×55mm).',
    isBoard: true,
    rank: 9,
  },
  'hc-sr04-visual': {
    nameTh: 'เซนเซอร์อัลตราโซนิก HC-SR04 (GLB 3D)',
    nameEn: 'HC-SR04 Ultrasonic (GLB)',
    descTh: 'โมเดล 3D อัลตราโซนิกพร้อมตะแกรงหัวส่ง-รับคลื่นและขาต่อ 4 ขา',
    descEn: 'Detailed HC-SR04 ultrasonic sensor GLB with dual transducers & 4 pins.',
    isBoard: false,
    rank: 10,
  },
  'sg90-visual': {
    nameTh: 'เซอร์โวมอเตอร์ SG90 (GLB 3D)',
    nameEn: 'SG90 Micro Servo (GLB)',
    descTh: 'โมเดล 3D เซอร์โวมอเตอร์ SG90 ขนาดจริงพร้อมชุดเกียร์และแขน Horn',
    descEn: 'Detailed SG90 micro servo 3D GLB model with mounting ears and horn.',
    isBoard: false,
    rank: 11,
  },
  'dht22-visual': {
    nameTh: 'เซนเซอร์อุณหภูมิ/ความชื้น DHT22 (GLB 3D)',
    nameEn: 'DHT22 Sensor (GLB)',
    descTh: 'โมเดล 3D เซนเซอร์ DHT22 พร้อมกรอบระบายอากาศและขาต่อ 4 ขา',
    descEn: 'DHT22 vented enclosure 3D GLB model with 4 pin leads.',
    isBoard: false,
    rank: 12,
  },
};

function humanizePartNames(raw: RawCatalogAsset): {
  nameTh: string;
  nameEn: string;
  descTh: string;
  descEn: string;
} {
  const override = FEATURED_OVERRIDES[raw.id];
  if (override) {
    return {
      nameTh: override.nameTh,
      nameEn: override.nameEn,
      descTh: override.descTh,
      descEn: override.descEn,
    };
  }

  const cleanLabel = raw.label.replace(/_/g, ' ');
  const dims = [
    ((raw.boundsM.max[0] - raw.boundsM.min[0]) * 1000).toFixed(1),
    ((raw.boundsM.max[2] - raw.boundsM.min[2]) * 1000).toFixed(1),
    ((raw.boundsM.max[1] - raw.boundsM.min[1]) * 1000).toFixed(1),
  ].join('×');

  const catPrefixTh: Record<GlbCategory, string> = {
    maker: 'โมดูล Maker',
    rf: 'โมดูล RF',
    display: 'จอแสดงผล',
    ic: 'ชิป IC',
    relay: 'รีเลย์',
    usb: 'พอร์ต USB',
    header: 'หัวเข็ม Header',
    socket: 'ซ็อกเก็ต Socket',
    switch: 'สวิตช์กด',
    buzzer: 'ลำโพง Buzzer',
    led: 'หลอด LED',
    resistor: 'ตัวต้านทาน',
    capacitor: 'คาปาซิเตอร์',
  };

  const cat = (raw.category as GlbCategory) || 'ic';
  return {
    nameTh: `${catPrefixTh[cat]} ${cleanLabel}`,
    nameEn: cleanLabel,
    descTh: `โมเดล CAD KiCad ขนาดจริง ${dims} มม. (${raw.license}) · วางจัดเลย์เอาต์และเช็กขนาดกล่อง 3 มิติได้แม่นยำ`,
    descEn: `KiCad STEP 3D CAD package (${dims} mm · ${raw.license}) for mechanical fit & enclosure design.`,
  };
}

function buildGlbPins(
  raw: RawCatalogAsset,
  footprint: { width: number; length: number; height: number },
): GlbPinDef[] {
  const { width, length, height } = footprint;
  const yMid = Number(Math.min(height, Math.max(1.6, height * 0.65)).toFixed(2));

  // 1. Official Raspberry Pi Pico / Pico W 40-pin headers (exact 2.54mm pitch)
  if (raw.id === 'raspberrypi-pico' || raw.id === 'raspberrypi-pico-w') {
    const leftNames = [
      'GP0', 'GP1', 'GND', 'GP2', 'GP3', 'GP4', 'GP5', 'GND', 'GP6', 'GP7',
      'GP8', 'GP9', 'GND', 'GP10', 'GP11', 'GP12', 'GP13', 'GND', 'GP14', 'GP15',
    ];
    const rightNames = [
      'VBUS', 'VSYS', 'GND', '3V3_EN', '3V3', 'VREF', 'GP28', 'AGND', 'GP27', 'GP26',
      'RUN', 'GP22', 'GND', 'GP21', 'GP20', 'GP19', 'GP18', 'GND', 'GP17', 'GP16',
    ];
    const pins: GlbPinDef[] = [];
    leftNames.forEach((lbl, i) => {
      const kind: ComponentPinDef['kind'] =
        lbl === 'GND' ? 'gnd' : lbl === 'GP4' ? 'i2c_sda' : lbl === 'GP5' ? 'i2c_scl' : 'gpio';
      pins.push({
        key: `l_${i + 1}_${lbl.toLowerCase()}`,
        label: `${lbl} (Pin ${i + 1})`,
        kind,
        xMm: -8.89,
        yMm: 2.2,
        zMm: Number((-24.13 + i * 2.54).toFixed(2)),
      });
    });
    rightNames.forEach((lbl, i) => {
      const kind: ComponentPinDef['kind'] =
        lbl === 'GND' || lbl === 'AGND'
          ? 'gnd'
          : lbl === 'VBUS' || lbl === 'VSYS'
            ? 'power5v'
            : lbl === '3V3' || lbl === 'VREF'
              ? 'power3v3'
              : 'gpio';
      pins.push({
        key: `r_${40 - i}_${lbl.toLowerCase()}`,
        label: `${lbl} (Pin ${40 - i})`,
        kind,
        xMm: 8.89,
        yMm: 2.2,
        zMm: Number((-24.13 + i * 2.54).toFixed(2)),
      });
    });
    return pins;
  }

  // 2. ESP32 DevKit 30-Pin GLB
  if (raw.id === 'esp32-devkit-30pin-visual') {
    const leftLabels = ['EN', 'VP', 'VN', 'D34', 'D35', 'D32', 'D33', 'D25', 'D26', 'D27', 'D14', 'D12', 'D13', 'GND', 'VIN'];
    const rightLabels = ['D23', 'D22', 'TX0', 'RX0', 'D21', 'D19', 'D18', 'D5', 'TX2', 'RX2', 'D4', 'D2', 'D15', 'GND', '3V3'];
    const pins: GlbPinDef[] = [];
    leftLabels.forEach((lbl, i) => {
      const kind: ComponentPinDef['kind'] = lbl === 'GND' ? 'gnd' : lbl === 'VIN' ? 'power5v' : 'gpio';
      pins.push({
        key: `Pin_L_${String(i + 1).padStart(2, '0')}`,
        label: lbl,
        kind,
        xMm: -12.0,
        yMm: 4.8,
        zMm: Number((-17.78 + i * 2.54).toFixed(2)),
      });
    });
    rightLabels.forEach((lbl, i) => {
      const kind: ComponentPinDef['kind'] =
        lbl === 'GND'
          ? 'gnd'
          : lbl === '3V3'
            ? 'power3v3'
            : lbl === 'D21'
              ? 'i2c_sda'
              : lbl === 'D22'
                ? 'i2c_scl'
                : 'gpio';
      pins.push({
        key: `Pin_R_${String(i + 1).padStart(2, '0')}`,
        label: lbl,
        kind,
        xMm: 12.0,
        yMm: 4.8,
        zMm: Number((-17.78 + i * 2.54).toFixed(2)),
      });
    });
    return pins;
  }

  // 3. HC-SR04 & DHT22 Visual GLBs with 4 pinMarkers
  if (raw.id === 'hc-sr04-visual') {
    const defs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; x: number }> = [
      { key: 'Pin_01', label: 'VCC (5V)', kind: 'power5v', x: -3.81 },
      { key: 'Pin_02', label: 'TRIG', kind: 'gpio', x: -1.27 },
      { key: 'Pin_03', label: 'ECHO', kind: 'gpio', x: 1.27 },
      { key: 'Pin_04', label: 'GND', kind: 'gnd', x: 3.81 },
    ];
    return defs.map((d) => ({ ...d, xMm: d.x, yMm: 3.2, zMm: Number((length / 2 - 1.5).toFixed(2)) }));
  }

  if (raw.id === 'dht22-visual') {
    const defs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; x: number }> = [
      { key: 'Pin_01', label: 'VCC (3V3)', kind: 'power3v3', x: -3.81 },
      { key: 'Pin_02', label: 'DATA', kind: 'gpio', x: -1.27 },
      { key: 'Pin_03', label: 'NC', kind: 'gpio', x: 1.27 },
      { key: 'Pin_04', label: 'GND', kind: 'gnd', x: 3.81 },
    ];
    return defs.map((d) => ({ ...d, xMm: d.x, yMm: 2.5, zMm: Number((length / 2 - 1.2).toFixed(2)) }));
  }

  if (raw.id === 'sg90-visual') {
    return [
      { key: 'gnd', label: 'GND (Brown)', kind: 'gnd', xMm: -2.54, yMm: 4.0, zMm: Number((length / 2).toFixed(2)) },
      { key: 'vcc', label: 'VCC 5V (Red)', kind: 'power5v', xMm: 0, yMm: 4.0, zMm: Number((length / 2).toFixed(2)) },
      { key: 'sig', label: 'PWM (Orange)', kind: 'gpio', xMm: 2.54, yMm: 4.0, zMm: Number((length / 2).toFixed(2)) },
    ];
  }

  if (raw.id === 'adafruit-ssd1306' || raw.id === 'lcd1602-visual') {
    const zEdge = Number((length / 2 - 2.0).toFixed(2));
    return [
      { key: 'vcc', label: 'VCC', kind: raw.id === 'lcd1602-visual' ? 'power5v' : 'power3v3', xMm: -3.81, yMm: yMid, zMm: zEdge },
      { key: 'gnd', label: 'GND', kind: 'gnd', xMm: -1.27, yMm: yMid, zMm: zEdge },
      { key: 'scl', label: 'SCL', kind: 'i2c_scl', xMm: 1.27, yMm: yMid, zMm: zEdge },
      { key: 'sda', label: 'SDA', kind: 'i2c_sda', xMm: 3.81, yMm: yMid, zMm: zEdge },
    ];
  }

  if (raw.category === 'rf') {
    const xL = Number((-width / 2 + 0.5).toFixed(2));
    const xR = Number((width / 2 - 0.5).toFixed(2));
    return [
      { key: 'gnd', label: 'GND', kind: 'gnd', xMm: xL, yMm: 1.2, zMm: -7.5 },
      { key: '3v3', label: '3V3', kind: 'power3v3', xMm: xL, yMm: 1.2, zMm: -5.0 },
      { key: 'en', label: 'EN (Reset)', kind: 'gpio', xMm: xL, yMm: 1.2, zMm: -2.5 },
      { key: 'io4', label: 'IO4', kind: 'gpio', xMm: xL, yMm: 1.2, zMm: 2.5 },
      { key: 'tx0', label: 'TXD0', kind: 'gpio', xMm: xR, yMm: 1.2, zMm: -5.0 },
      { key: 'rx0', label: 'RXD0', kind: 'gpio', xMm: xR, yMm: 1.2, zMm: -2.5 },
      { key: 'io0', label: 'IO0 (BOOT)', kind: 'gpio', xMm: xR, yMm: 1.2, zMm: 2.5 },
      { key: 'gnd2', label: 'GND (R)', kind: 'gnd', xMm: xR, yMm: 1.2, zMm: 7.5 },
    ];
  }

  // 4. Headers & Sockets: parse 1xNN or 2xNN
  if (raw.category === 'header' || raw.category === 'socket') {
    const m = /(\d+)x(\d+)/i.exec(raw.id);
    if (m) {
      const rows = Number(m[1]);
      const cols = Number(m[2]);
      const pins: GlbPinDef[] = [];
      const alongZ = length >= width;
      let idx = 1;
      for (let r = 0; r < rows; r++) {
        const rOff = rows === 1 ? 0 : (r - 0.5) * 2.54;
        for (let c = 0; c < cols; c++) {
          const cOff = (c - (cols - 1) / 2) * 2.54;
          pins.push({
            key: `p${idx}`,
            label: `Pin ${idx}`,
            kind: 'gpio',
            xMm: Number((alongZ ? rOff : cOff).toFixed(2)),
            yMm: Number(Math.max(2.0, height * 0.85).toFixed(2)),
            zMm: Number((alongZ ? cOff : rOff).toFixed(2)),
          });
          idx++;
        }
      }
      return pins;
    }
  }

  if (raw.category === 'relay') {
    const xOff = Number(Math.max(2.5, width * 0.35).toFixed(2));
    const zOff = Number(Math.max(2.5, length * 0.35).toFixed(2));
    return [
      { key: 'coil1', label: 'COIL (+)', kind: 'gpio', xMm: -xOff, yMm: 2.0, zMm: -zOff },
      { key: 'coil2', label: 'COIL (-)', kind: 'gnd', xMm: -xOff, yMm: 2.0, zMm: zOff },
      { key: 'com', label: 'COM', kind: 'power5v', xMm: xOff, yMm: 2.0, zMm: 0 },
      { key: 'no', label: 'NO', kind: 'gpio', xMm: xOff, yMm: 2.0, zMm: -zOff },
      { key: 'nc', label: 'NC', kind: 'gpio', xMm: xOff, yMm: 2.0, zMm: zOff },
    ];
  }

  if (raw.category === 'usb') {
    const zBack = Number((-length * 0.35).toFixed(2));
    return [
      { key: 'vbus', label: 'VBUS (5V)', kind: 'power5v', xMm: -2.2, yMm: 1.5, zMm: zBack },
      { key: 'dm', label: 'D-', kind: 'gpio', xMm: -0.75, yMm: 1.5, zMm: zBack },
      { key: 'dp', label: 'D+', kind: 'gpio', xMm: 0.75, yMm: 1.5, zMm: zBack },
      { key: 'gnd', label: 'GND', kind: 'gnd', xMm: 2.2, yMm: 1.5, zMm: zBack },
    ];
  }

  if (raw.category === 'ic') {
    const xOff = Number(Math.max(1.5, width * 0.42).toFixed(2));
    const zOff = Number(Math.max(1.5, length * 0.32).toFixed(2));
    return [
      { key: 'vcc', label: 'VCC', kind: 'power3v3', xMm: -xOff, yMm: 1.5, zMm: -zOff },
      { key: 'in1', label: 'IN / IO1', kind: 'gpio', xMm: -xOff, yMm: 1.5, zMm: zOff },
      { key: 'out1', label: 'OUT / IO2', kind: 'gpio', xMm: xOff, yMm: 1.5, zMm: -zOff },
      { key: 'gnd', label: 'GND', kind: 'gnd', xMm: xOff, yMm: 1.5, zMm: zOff },
    ];
  }

  if (raw.id.includes('rgb')) {
    return [
      { key: 'r', label: 'R (Red)', kind: 'gpio', xMm: -1.9, yMm: 2.0, zMm: 0 },
      { key: 'com', label: 'COM', kind: 'gnd', xMm: -0.63, yMm: 2.0, zMm: 0 },
      { key: 'g', label: 'G (Green)', kind: 'gpio', xMm: 0.63, yMm: 2.0, zMm: 0 },
      { key: 'b', label: 'B (Blue)', kind: 'gpio', xMm: 1.9, yMm: 2.0, zMm: 0 },
    ];
  }

  // Default 2-terminal parts (resistor, capacitor, led, buzzer, switch)
  if (raw.id === 'breadboard-400-style-visual') {
    return [
      { key: 'pos', label: '+Rail', kind: 'power5v', xMm: -35, yMm: height, zMm: -22 },
      { key: 'neg', label: '-Rail', kind: 'gnd', xMm: -35, yMm: height, zMm: -19.5 },
      { key: 'row1', label: 'Row A1', kind: 'bus', xMm: -35, yMm: height, zMm: -12 },
      { key: 'row2', label: 'Row J30', kind: 'bus', xMm: 35, yMm: height, zMm: 12 },
    ];
  }

  const spanX = Number(Math.max(1.27, width * 0.42).toFixed(2));
  const pin1Label =
    raw.category === 'led'
      ? 'Anode (+)'
      : raw.category === 'buzzer'
        ? 'Signal (+)'
        : raw.category === 'capacitor'
          ? 'Pos (+)'
          : 'Pin 1';
  const pin2Label =
    raw.category === 'led'
      ? 'Cathode (-)'
      : raw.category === 'buzzer'
        ? 'GND (-)'
        : raw.category === 'capacitor'
          ? 'Neg (-)'
          : 'Pin 2';

  return [
    { key: 'p1', label: pin1Label, kind: 'gpio', xMm: -spanX, yMm: yMid, zMm: 0 },
    { key: 'p2', label: pin2Label, kind: 'gnd', xMm: spanX, yMm: yMid, zMm: 0 },
  ];
}

const CAT_PRIORITY: Record<GlbCategory, number> = {
  maker: 10,
  rf: 20,
  display: 30,
  ic: 40,
  relay: 50,
  usb: 60,
  header: 70,
  socket: 80,
  switch: 90,
  buzzer: 100,
  led: 110,
  resistor: 120,
  capacitor: 130,
};

const rawAssets = (rawCatalog as unknown as { assets: RawCatalogAsset[] }).assets;

export const GLB_CATALOG: GlbCatalogAsset[] = rawAssets
  .map((raw): GlbCatalogAsset => {
    const width = Math.max(0.5, Number(((raw.boundsM.max[0] - raw.boundsM.min[0]) * 1000).toFixed(2)));
    const height = Math.max(0.35, Number(((raw.boundsM.max[1] - raw.boundsM.min[1]) * 1000).toFixed(2)));
    const length = Math.max(0.5, Number(((raw.boundsM.max[2] - raw.boundsM.min[2]) * 1000).toFixed(2)));
    const footprintMm = { width, length, height };
    const names = humanizePartNames(raw);
    const override = FEATURED_OVERRIDES[raw.id];
    const category = (raw.category as GlbCategory) || 'ic';

    return {
      id: raw.id,
      label: raw.label,
      nameTh: names.nameTh,
      nameEn: names.nameEn,
      descTh: names.descTh,
      descEn: names.descEn,
      category,
      modelUrl: raw.modelUrl.startsWith('/') ? raw.modelUrl : `/${raw.modelUrl}`,
      bytes: raw.bytes,
      license: raw.license,
      detailLevel: raw.detailLevel,
      meshNodeCount: raw.meshNodes?.length ?? 1,
      selectableCount: raw.assemblyView?.selectableCount ?? 0,
      pinMarkerNames: (raw.pinMarkers ?? []).map((p) => p.node),
      isBoard: override?.isBoard ?? false,
      featuredRank: override?.rank ?? CAT_PRIORITY[category] * 100,
      footprintMm,
      pins: buildGlbPins(raw, footprintMm),
    };
  })
  .sort((a, b) => a.featuredRank - b.featuredRank || a.label.localeCompare(b.label));

export const GLB_CATALOG_MAP: Record<string, GlbCatalogAsset> = Object.fromEntries(
  GLB_CATALOG.map((a) => [a.id, a]),
);

export const GLB_CATEGORY_COUNTS: Record<GlbCategory, number> = GLB_CATALOG.reduce(
  (acc, item) => {
    acc[item.category] = (acc[item.category] ?? 0) + 1;
    return acc;
  },
  {} as Record<GlbCategory, number>,
);

/**
 * Bare PCB sub-components (chips, passives, pin headers, sockets, USB ports, tactile buttons,
 * bare through-hole relays, SMD LEDs/buzzers, bare WROOM modules) belong mounted inside complete
 * boards and assemblies rather than standalone simulator catalog items.
 */
export function isUsableGlbAsset(asset: Pick<GlbCatalogAsset, 'category'>): boolean {
  return asset.category === 'maker' || asset.category === 'display';
}

export const USABLE_GLB_CATALOG: GlbCatalogAsset[] = GLB_CATALOG.filter(isUsableGlbAsset);

export const USABLE_GLB_CATEGORY_ORDER: GlbCategoryMeta[] = GLB_CATEGORY_ORDER.filter(
  (c) => c.id === 'maker' || c.id === 'display',
);

export const USABLE_GLB_CATEGORY_COUNTS: Record<GlbCategory, number> = USABLE_GLB_CATALOG.reduce(
  (acc, item) => {
    acc[item.category] = (acc[item.category] ?? 0) + 1;
    return acc;
  },
  {} as Record<GlbCategory, number>,
);

export function getGlbAssetById(assetId?: string): GlbCatalogAsset | undefined {
  if (!assetId) return undefined;
  return GLB_CATALOG_MAP[assetId];
}

export function getGlbFootprintMm(assetId?: string): { width: number; length: number; height: number } {
  const asset = getGlbAssetById(assetId);
  if (!asset) return { width: 20, length: 20, height: 8 };
  return asset.footprintMm;
}

export function getGlbPins(assetId?: string): GlbPinDef[] {
  return getGlbAssetById(assetId)?.pins ?? [];
}
