import { ComponentCatalogItem, ComponentType } from './types';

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
  totalHeightMm: 13.5,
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
  if (label === 'GND_L') return ESP32_PINS.find((p) => p.label === 'GND' && p.side === 'left');
  if (label === 'GND_R') return ESP32_PINS.find((p) => p.label === 'GND' && p.side === 'right');
  const normalized = label.replace(/^GPIO/i, 'D');
  return (
    ESP32_PINS.find((p) => p.label === label) ||
    ESP32_PINS.find((p) => p.label === normalized) ||
    ESP32_PINS.find((p) => p.gpio !== null && `GPIO${p.gpio}` === label.toUpperCase())
  );
}

export function extractGpioNumber(pinRef: string | undefined): number | null {
  if (!pinRef) return null;
  const found = findPinByLabel(pinRef);
  if (found && found.gpio !== null) return found.gpio;
  const num = Number(pinRef.replace(/[^0-9]/g, ''));
  return Number.isFinite(num) && pinRef.match(/\d+/) ? num : null;
}

export const SELECTABLE_GPIO_PINS = ESP32_PINS.filter((p) => p.gpio !== null);

export const COMPONENT_CATALOG: Record<ComponentType, ComponentCatalogItem> = {
  breadboard: {
    type: 'breadboard',
    nameTh: 'แผงวงจร Breadboard 400 จุด',
    nameEn: '400-Point Breadboard',
    descTh: 'แผงทดลองไร้บัดกรีพร้อมรางไฟ +/- สำหรับต่อวงจรอิสระ',
    descEn: 'Half-size solderless prototyping board with dual power rails.',
    category: 'board',
    footprintMm: { width: 55, length: 82, height: 8.5 },
    pins: [],
  },
  led: {
    type: 'led',
    nameTh: 'หลอดไฟ LED 5mm',
    nameEn: '5mm LED + Resistor',
    descTh: 'หลอด LED 5mm พร้อมตัวต้านทานจำกัดกระแส',
    descEn: 'Standard 5mm epoxy dome LED with metallic anode/cathode leads.',
    category: 'output',
    footprintMm: { width: 8, length: 8, height: 11 },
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
    footprintMm: { width: 12, length: 12, height: 9 },
    pins: [
      { key: 'sig', label: 'Signal', kind: 'gpio', defaultGpio: 'D15' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 7.4, lengthMm: 7.4, diameterMm: 7.4 },
  },
  potentiometer: {
    type: 'potentiometer',
    nameTh: 'วอลุ่มหมุน Potentiometer',
    nameEn: 'Rotary Potentiometer',
    descTh: 'ตัวต้านทานปรับค่าได้ 10kΩ สำหรับขา Analog ADC',
    descEn: '10kΩ rotary analog dial with pointer cap and threaded bushing.',
    category: 'input',
    footprintMm: { width: 17, length: 17, height: 22 },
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
    footprintMm: { width: 15.5, length: 20, height: 8 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'data', label: 'DATA', kind: 'gpio', defaultGpio: 'D27' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 16, lengthMm: 14 },
  },
  hcsr04: {
    type: 'hcsr04',
    nameTh: 'เซนเซอร์อัลตราโซนิก HC-SR04',
    nameEn: 'HC-SR04 Ultrasonic',
    descTh: 'วัดระยะทางด้วยคลื่นเสียง 2–400 ซม.',
    descEn: 'Dual-transducer ultrasonic distance sensor with crystal oscillator.',
    category: 'sensor',
    footprintMm: { width: 45, length: 20, height: 15 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'trig', label: 'TRIG', kind: 'gpio', defaultGpio: 'D5' },
      { key: 'echo', label: 'ECHO', kind: 'gpio', defaultGpio: 'D18' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'dual_circle', widthMm: 42, lengthMm: 18, diameterMm: 16.6 },
  },
  servo: {
    type: 'servo',
    nameTh: 'เซอร์โวมอเตอร์ SG90',
    nameEn: 'SG90 Micro Servo',
    descTh: 'มอเตอร์กำหนดองศา 0°–180° พร้อมแขน Horn',
    descEn: '9g geared micro servo motor with spline horn.',
    category: 'actuator',
    footprintMm: { width: 23, length: 12.5, height: 24 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'sig', label: 'PWM', kind: 'gpio', defaultGpio: 'D13' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 12, lengthMm: 12, diameterMm: 10 },
  },
  oled: {
    type: 'oled',
    nameTh: 'จอ OLED 0.96" I2C',
    nameEn: '0.96" SSD1306 OLED',
    descTh: 'จอแสดงผลกราฟิก 128×64 พิกเซล',
    descEn: '128×64 monochrome I2C OLED screen module.',
    category: 'display',
    footprintMm: { width: 27, length: 27, height: 5 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'scl', label: 'SCL', kind: 'i2c_scl', defaultGpio: 'D22' },
      { key: 'sda', label: 'SDA', kind: 'i2c_sda', defaultGpio: 'D21' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 24.5, lengthMm: 14.5 },
  },
  lcd1602: {
    type: 'lcd1602',
    nameTh: 'จอ LCD 16×2 I2C',
    nameEn: '16×2 I2C Character LCD',
    descTh: 'จอข้อความ 2 บรรทัด 16 ตัวอักษร พร้อมแบ็คไลท์',
    descEn: 'Classic 16×2 backlit character LCD with I2C backpack.',
    category: 'display',
    footprintMm: { width: 80, length: 36, height: 12 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
      { key: 'sda', label: 'SDA', kind: 'i2c_sda', defaultGpio: 'D21' },
      { key: 'scl', label: 'SCL', kind: 'i2c_scl', defaultGpio: 'D22' },
    ],
    cutoutHint: { shape: 'rect', widthMm: 71.5, lengthMm: 25.0 },
  },
  buzzer: {
    type: 'buzzer',
    nameTh: 'ลำโพง Piezo Buzzer',
    nameEn: 'Piezo Buzzer',
    descTh: 'ลำโพงสร้างเสียงความถี่จริงด้วย Web Audio',
    descEn: 'Piezo acoustic buzzer playing synthesized frequencies.',
    category: 'output',
    footprintMm: { width: 12, length: 12, height: 9.5 },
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
    footprintMm: { width: 26, length: 26, height: 4 },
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
    footprintMm: { width: 43, length: 17, height: 18 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'in', label: 'IN', kind: 'gpio', defaultGpio: 'D25' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  ldr: {
    type: 'ldr',
    nameTh: 'เซนเซอร์วัดแสง LDR',
    nameEn: 'LDR Light Sensor',
    descTh: 'ตรวจจับความสว่างแสงแวดล้อม (Analog/Digital)',
    descEn: 'CdS photoresistor breakout module with comparator trimmer.',
    category: 'sensor',
    footprintMm: { width: 14, length: 32, height: 7 },
    pins: [
      { key: 'vcc', label: 'VCC (3V3)', kind: 'power3v3', defaultGpio: '3V3' },
      { key: 'ao', label: 'AO (ADC)', kind: 'gpio', defaultGpio: 'D35' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 6.5, lengthMm: 6.5, diameterMm: 6.5 },
  },
  pir: {
    type: 'pir',
    nameTh: 'เซนเซอร์ตรวจจับความเคลื่อนไหว PIR',
    nameEn: 'HC-SR501 PIR Motion',
    descTh: 'ตรวจจับการเคลื่อนไหวด้วยรังสีอินฟราเรดพร้อมเลนส์ Fresnel',
    descEn: 'Passive infrared motion detector with dome Fresnel lens.',
    category: 'sensor',
    footprintMm: { width: 32, length: 24, height: 25 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'out', label: 'OUT', kind: 'gpio', defaultGpio: 'D33' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
    cutoutHint: { shape: 'circle', widthMm: 23.5, lengthMm: 23.5, diameterMm: 23.5 },
  },
  microsd: {
    type: 'microsd',
    nameTh: 'โมดูลอ่าน MicroSD Card',
    nameEn: 'MicroSD SPI Reader',
    descTh: 'บันทึกข้อมูล Data Logger ลงการ์ด MicroSD ผ่าน SPI',
    descEn: 'SPI MicroSD card reader/writer with stainless push-push slot.',
    category: 'board',
    footprintMm: { width: 24, length: 42, height: 6 },
    pins: [
      { key: 'vcc', label: 'VCC (5V)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'cs', label: 'CS', kind: 'gpio', defaultGpio: 'D5' },
      { key: 'sck', label: 'SCK', kind: 'gpio', defaultGpio: 'D18' },
      { key: 'mosi', label: 'MOSI', kind: 'gpio', defaultGpio: 'D23' },
      { key: 'miso', label: 'MISO', kind: 'gpio', defaultGpio: 'D19' },
      { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
  battery18650: {
    type: 'battery18650',
    nameTh: 'รางถ่านแบตเตอรี่ 18650',
    nameEn: '18650 Battery Pack',
    descTh: 'แหล่งจ่ายไฟพกพา Li-Ion 18650 สำหรับงานโปรเจกต์ไร้สาย',
    descEn: 'Single-cell 18650 Li-Ion battery cradle with power leads.',
    category: 'power',
    footprintMm: { width: 21, length: 76, height: 21 },
    pins: [
      { key: 'vcc', label: 'POS (+)', kind: 'power5v', defaultGpio: 'VIN' },
      { key: 'gnd', label: 'NEG (-)', kind: 'gnd', defaultGpio: 'GND' },
    ],
  },
};
