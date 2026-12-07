import { ComponentPinDef, ComponentType } from './types';

export interface BoardPinSpec extends ComponentPinDef {
  xMm: number;
  yMm: number;
  zMm: number;
}

export type McuBoardType =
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
  | 'microbit_v2';

const PCB_T = 1.6;

/**
 * Generates the complete 40-pin (2x20) Raspberry Pi GPIO header pinout
 * with exact 2.54mm physical pitch coordinates matching `addDualRowHeader40`.
 * Preserves backward-compatible primary keys ('3v3', '5v', 'sda', 'scl', 'tx', 'rx', 'gnd', 'gpio17', 'gpio18', 'gpio27').
 */
function buildRpi40Pins(cx: number, zCenter: number): BoardPinSpec[] {
  // Seat DuPont plug at top of 2.5mm plastic header so the 6.5mm housing sleeves the full 5.88mm gold pin
  const yTip = PCB_T + 2.5;
  const x0 = cx - (19 * 2.54) / 2;

  // Standard 40-pin Raspberry Pi header ordered Pin 1..40:
  // Odd pins (1,3..39) -> bottom/inner row (zCenter + 1.27), Even pins (2,4..40) -> top/outer row (zCenter - 1.27)
  const defs: Array<{
    pinNum: number;
    key: string;
    label: string;
    kind: ComponentPinDef['kind'];
    defaultGpio?: string;
  }> = [
    { pinNum: 1, key: '3v3', label: '3V3 (Pin 1)', kind: 'power3v3', defaultGpio: '3V3' },
    { pinNum: 2, key: '5v', label: '5V (Pin 2)', kind: 'power5v', defaultGpio: 'VIN' },
    { pinNum: 3, key: 'sda', label: 'GPIO2 / SDA1 (Pin 3)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { pinNum: 4, key: '5v_4', label: '5V (Pin 4)', kind: 'power5v' },
    { pinNum: 5, key: 'scl', label: 'GPIO3 / SCL1 (Pin 5)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { pinNum: 6, key: 'gnd', label: 'GND (Pin 6)', kind: 'gnd', defaultGpio: 'GND' },
    { pinNum: 7, key: 'gpio4', label: 'GPIO4 / GPCLK0 (Pin 7)', kind: 'gpio' },
    { pinNum: 8, key: 'tx', label: 'GPIO14 / TXD (Pin 8)', kind: 'gpio', defaultGpio: 'TX2' },
    { pinNum: 9, key: 'gnd_9', label: 'GND (Pin 9)', kind: 'gnd' },
    { pinNum: 10, key: 'rx', label: 'GPIO15 / RXD (Pin 10)', kind: 'gpio', defaultGpio: 'RX2' },
    { pinNum: 11, key: 'gpio17', label: 'GPIO17 (Pin 11)', kind: 'gpio', defaultGpio: 'D18' },
    { pinNum: 12, key: 'gpio18', label: 'GPIO18 / PWM0 (Pin 12)', kind: 'gpio', defaultGpio: 'D13' },
    { pinNum: 13, key: 'gpio27', label: 'GPIO27 (Pin 13)', kind: 'gpio', defaultGpio: 'D19' },
    { pinNum: 14, key: 'gnd_14', label: 'GND (Pin 14)', kind: 'gnd' },
    { pinNum: 15, key: 'gpio22', label: 'GPIO22 (Pin 15)', kind: 'gpio' },
    { pinNum: 16, key: 'gpio23', label: 'GPIO23 (Pin 16)', kind: 'gpio' },
    { pinNum: 17, key: '3v3_17', label: '3V3 (Pin 17)', kind: 'power3v3' },
    { pinNum: 18, key: 'gpio24', label: 'GPIO24 (Pin 18)', kind: 'gpio' },
    { pinNum: 19, key: 'gpio10', label: 'GPIO10 / MOSI (Pin 19)', kind: 'gpio' },
    { pinNum: 20, key: 'gnd_20', label: 'GND (Pin 20)', kind: 'gnd' },
    { pinNum: 21, key: 'gpio9', label: 'GPIO9 / MISO (Pin 21)', kind: 'gpio' },
    { pinNum: 22, key: 'gpio25', label: 'GPIO25 (Pin 22)', kind: 'gpio' },
    { pinNum: 23, key: 'gpio11', label: 'GPIO11 / SCLK (Pin 23)', kind: 'gpio' },
    { pinNum: 24, key: 'gpio8', label: 'GPIO8 / CE0 (Pin 24)', kind: 'gpio' },
    { pinNum: 25, key: 'gnd_25', label: 'GND (Pin 25)', kind: 'gnd' },
    { pinNum: 26, key: 'gpio7', label: 'GPIO7 / CE1 (Pin 26)', kind: 'gpio' },
    { pinNum: 27, key: 'id_sd', label: 'ID_SD / GPIO0 (Pin 27)', kind: 'i2c_sda' },
    { pinNum: 28, key: 'id_sc', label: 'ID_SC / GPIO1 (Pin 28)', kind: 'i2c_scl' },
    { pinNum: 29, key: 'gpio5', label: 'GPIO5 (Pin 29)', kind: 'gpio' },
    { pinNum: 30, key: 'gnd_30', label: 'GND (Pin 30)', kind: 'gnd' },
    { pinNum: 31, key: 'gpio6', label: 'GPIO6 (Pin 31)', kind: 'gpio' },
    { pinNum: 32, key: 'gpio12', label: 'GPIO12 / PWM0 (Pin 32)', kind: 'gpio' },
    { pinNum: 33, key: 'gpio13', label: 'GPIO13 / PWM1 (Pin 33)', kind: 'gpio' },
    { pinNum: 34, key: 'gnd_34', label: 'GND (Pin 34)', kind: 'gnd' },
    { pinNum: 35, key: 'gpio19', label: 'GPIO19 / MISO1 (Pin 35)', kind: 'gpio' },
    { pinNum: 36, key: 'gpio16', label: 'GPIO16 (Pin 36)', kind: 'gpio' },
    { pinNum: 37, key: 'gpio26', label: 'GPIO26 (Pin 37)', kind: 'gpio' },
    { pinNum: 38, key: 'gpio20', label: 'GPIO20 / MOSI1 (Pin 38)', kind: 'gpio' },
    { pinNum: 39, key: 'gnd_39', label: 'GND (Pin 39)', kind: 'gnd' },
    { pinNum: 40, key: 'gpio21', label: 'GPIO21 / SCLK1 (Pin 40)', kind: 'gpio' },
  ];

  return defs.map((d) => {
    const col = Math.floor((d.pinNum - 1) / 2);
    const isEven = d.pinNum % 2 === 0;
    return {
      key: d.key,
      label: d.label,
      kind: d.kind,
      defaultGpio: d.defaultGpio,
      xMm: Number((x0 + col * 2.54).toFixed(3)),
      yMm: yTip,
      zMm: Number((zCenter + (isEven ? -1.27 : 1.27)).toFixed(3)),
    };
  });
}

function buildPicoWPins(): BoardPinSpec[] {
  // 2.5mm plastic header base so 6.5mm DuPont sleeves over full 5.88mm gold pins
  const yTip = PCB_T + 2.5;
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'gp0', label: 'GP0 (TX0)', kind: 'gpio', defaultGpio: 'TX2' },
    { key: 'gp1', label: 'GP1 (RX0)', kind: 'gpio', defaultGpio: 'RX2' },
    { key: 'gnd_3', label: 'GND (Pin 3)', kind: 'gnd' },
    { key: 'gp2', label: 'GP2 (SCK0)', kind: 'gpio' },
    { key: 'gp3', label: 'GP3 (TX0)', kind: 'gpio' },
    { key: 'gp4', label: 'GP4 (SDA0)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'gp5', label: 'GP5 (SCL0)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'gnd_8', label: 'GND (Pin 8)', kind: 'gnd' },
    { key: 'gp6', label: 'GP6 (SDA1)', kind: 'i2c_sda' },
    { key: 'gp7', label: 'GP7 (SCL1)', kind: 'i2c_scl' },
    { key: 'gp8', label: 'GP8 (UART1 TX)', kind: 'gpio' },
    { key: 'gp9', label: 'GP9 (UART1 RX)', kind: 'gpio' },
    { key: 'gnd_13', label: 'GND (Pin 13)', kind: 'gnd' },
    { key: 'gp10', label: 'GP10 (SCK1)', kind: 'gpio' },
    { key: 'gp11', label: 'GP11 (MOSI1)', kind: 'gpio' },
    { key: 'gp12', label: 'GP12 (MISO1)', kind: 'gpio' },
    { key: 'gp13', label: 'GP13 (CS1)', kind: 'gpio' },
    { key: 'gnd_18', label: 'GND (Pin 18)', kind: 'gnd' },
    { key: 'gp14', label: 'GP14 (PWM7A)', kind: 'gpio' },
    { key: 'gp15', label: 'GP15 (PWM7B)', kind: 'gpio', defaultGpio: 'D15' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'vbus', label: 'VBUS (5V)', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'vsys', label: 'VSYS (1.8–5.5V)', kind: 'power5v' },
    { key: 'gnd', label: 'GND (Pin 38)', kind: 'gnd', defaultGpio: 'GND' },
    { key: '3v3_en', label: '3V3_EN', kind: 'gpio' },
    { key: '3v3', label: '3V3 OUT', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'adc_vref', label: 'ADC_VREF', kind: 'power3v3' },
    { key: 'gp28', label: 'GP28 (ADC2)', kind: 'gpio' },
    { key: 'agnd', label: 'AGND', kind: 'gnd' },
    { key: 'gp27', label: 'GP27 (ADC1)', kind: 'gpio' },
    { key: 'gp26', label: 'GP26 (ADC0)', kind: 'gpio' },
    { key: 'run', label: 'RUN (Reset)', kind: 'gpio' },
    { key: 'gp22', label: 'GP22', kind: 'gpio' },
    { key: 'gnd_28', label: 'GND (Pin 28)', kind: 'gnd' },
    { key: 'gp21', label: 'GP21', kind: 'gpio' },
    { key: 'gp20', label: 'GP20', kind: 'gpio' },
    { key: 'gp19', label: 'GP19 (MOSI0)', kind: 'gpio' },
    { key: 'gp18', label: 'GP18 (SCK0)', kind: 'gpio' },
    { key: 'gnd_23', label: 'GND (Pin 23)', kind: 'gnd' },
    { key: 'gp17', label: 'GP17 (CS0)', kind: 'gpio' },
    { key: 'gp16', label: 'GP16 (MISO0)', kind: 'gpio' },
  ];

  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => {
    out.push({ ...p, xMm: -8.89, yMm: yTip, zMm: Number((-24.13 + i * 2.54).toFixed(3)) });
  });
  rightDefs.forEach((p, i) => {
    out.push({ ...p, xMm: 8.89, yMm: yTip, zMm: Number((-24.13 + i * 2.54).toFixed(3)) });
  });
  // 3-pin SWD Debug Header seated on top of 2.5mm header plastic
  const ySwd = PCB_T + 2.5;
  out.push(
    { key: 'swclk', label: 'SWCLK (SWD Pin 1)', kind: 'gpio', xMm: -2.54, yMm: ySwd, zMm: 3.8 },
    { key: 'swd_gnd', label: 'GND (SWD Pin 2)', kind: 'gnd', xMm: 0, yMm: ySwd, zMm: 3.8 },
    { key: 'swdio', label: 'SWDIO (SWD Pin 3)', kind: 'gpio', xMm: 2.54, yMm: ySwd, zMm: 3.8 },
  );
  return out;
}

function buildHorizontalFemaleBank(
  centerX: number,
  z: number,
  y: number,
  pins: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }>,
): BoardPinSpec[] {
  const n = pins.length;
  return pins.map((p, i) => ({
    ...p,
    xMm: Number((centerX - ((n - 1) * 2.54) / 2 + i * 2.54).toFixed(3)),
    yMm: y,
    zMm: z,
  }));
}

function buildArduinoUnoPins(): BoardPinSpec[] {
  const ySock = PCB_T + 8.2;
  // Exact 4 female header banks on Arduino Uno R3 (10 + 8 + 8 + 6 = 32 sockets)
  const topLeft10 = buildHorizontalFemaleBank(-2.5, -24.1, ySock, [
    { key: 'scl', label: 'SCL', kind: 'i2c_scl' },
    { key: 'sda', label: 'SDA', kind: 'i2c_sda' },
    { key: 'aref', label: 'AREF', kind: 'power3v3' },
    { key: 'gnd_d', label: 'GND (Digital)', kind: 'gnd' },
    { key: 'd13', label: 'D13 (SCK/LED)', kind: 'gpio', defaultGpio: 'D2' },
    { key: 'd12', label: 'D12 (MISO)', kind: 'gpio' },
    { key: 'd11', label: 'D11 (~PWM/MOSI)', kind: 'gpio' },
    { key: 'd10', label: 'D10 (~PWM/SS)', kind: 'gpio' },
    { key: 'd9', label: 'D9 (~PWM)', kind: 'gpio', defaultGpio: 'D13' },
    { key: 'd8', label: 'D8', kind: 'gpio' },
  ]);
  const topRight8 = buildHorizontalFemaleBank(22.8, -24.1, ySock, [
    { key: 'd7', label: 'D7', kind: 'gpio' },
    { key: 'd6', label: 'D6 (~PWM)', kind: 'gpio' },
    { key: 'd5', label: 'D5 (~PWM)', kind: 'gpio' },
    { key: 'd4', label: 'D4', kind: 'gpio' },
    { key: 'd3', label: 'D3 (~PWM/INT1)', kind: 'gpio' },
    { key: 'd2', label: 'D2 (INT0)', kind: 'gpio' },
    { key: 'tx1', label: 'D1 (TX)', kind: 'gpio' },
    { key: 'rx0', label: 'D0 (RX)', kind: 'gpio' },
  ]);
  const botLeft8 = buildHorizontalFemaleBank(-1.5, 24.1, ySock, [
    { key: 'nc', label: 'NC', kind: 'gpio' },
    { key: 'ioref', label: 'IOREF (5V)', kind: 'power5v' },
    { key: 'reset', label: 'RESET', kind: 'gpio' },
    { key: '3v3', label: '3.3V', kind: 'power3v3', defaultGpio: '3V3' },
    { key: '5v', label: '5V', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'gnd_2', label: 'GND (Power 2)', kind: 'gnd' },
    { key: 'vin', label: 'VIN (7–12V)', kind: 'power5v' },
  ]);
  const botRight6 = buildHorizontalFemaleBank(21.0, 24.1, ySock, [
    { key: 'a0', label: 'A0 (ADC)', kind: 'gpio', defaultGpio: 'D34' },
    { key: 'a1', label: 'A1 (ADC)', kind: 'gpio' },
    { key: 'a2', label: 'A2 (ADC)', kind: 'gpio' },
    { key: 'a3', label: 'A3 (ADC)', kind: 'gpio' },
    { key: 'a4', label: 'A4 (SDA)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'a5', label: 'A5 (SCL)', kind: 'i2c_scl', defaultGpio: 'D22' },
  ]);

  // 2x3 Male ICSP (ATmega328P) & 2x3 Male ICSP1 (16U2) seated on 2.5mm plastic base
  const yMale = PCB_T + 2.5;
  const icspMain: BoardPinSpec[] = [
    { key: 'icsp_miso', label: 'ICSP MISO', kind: 'gpio', xMm: 29.53, yMm: yMale, zMm: -2.04 },
    { key: 'icsp_vcc', label: 'ICSP 5V', kind: 'power5v', xMm: 32.07, yMm: yMale, zMm: -2.04 },
    { key: 'icsp_sck', label: 'ICSP SCK', kind: 'gpio', xMm: 29.53, yMm: yMale, zMm: 0.5 },
    { key: 'icsp_mosi', label: 'ICSP MOSI', kind: 'gpio', xMm: 32.07, yMm: yMale, zMm: 0.5 },
    { key: 'icsp_rst', label: 'ICSP RESET', kind: 'gpio', xMm: 29.53, yMm: yMale, zMm: 3.04 },
    { key: 'icsp_gnd', label: 'ICSP GND', kind: 'gnd', xMm: 32.07, yMm: yMale, zMm: 3.04 },
  ];
  const icspUsb: BoardPinSpec[] = [
    { key: 'icsp1_miso', label: 'ICSP1 MISO (16U2)', kind: 'gpio', xMm: -21.04, yMm: yMale, zMm: -17.23 },
    { key: 'icsp1_vcc', label: 'ICSP1 5V (16U2)', kind: 'power5v', xMm: -21.04, yMm: yMale, zMm: -19.77 },
    { key: 'icsp1_sck', label: 'ICSP1 SCK (16U2)', kind: 'gpio', xMm: -18.5, yMm: yMale, zMm: -17.23 },
    { key: 'icsp1_mosi', label: 'ICSP1 MOSI (16U2)', kind: 'gpio', xMm: -18.5, yMm: yMale, zMm: -19.77 },
    { key: 'icsp1_rst', label: 'ICSP1 RESET (16U2)', kind: 'gpio', xMm: -15.96, yMm: yMale, zMm: -17.23 },
    { key: 'icsp1_gnd', label: 'ICSP1 GND (16U2)', kind: 'gnd', xMm: -15.96, yMm: yMale, zMm: -19.77 },
  ];

  return [...topLeft10, ...topRight8, ...botLeft8, ...botRight6, ...icspMain, ...icspUsb];
}

function buildArduinoMegaPins(): BoardPinSpec[] {
  const ySock = PCB_T + 8.2;
  // 6 horizontal female banks (10 + 8 + 8 + 8 + 8 + 8 = 50) + 1 rear 2x18 bank (36) = 86 sockets
  const topLeft10 = buildHorizontalFemaleBank(-18.5, -24.1, ySock, [
    { key: 'scl_top', label: 'SCL (Dup)', kind: 'i2c_scl' },
    { key: 'sda_top', label: 'SDA (Dup)', kind: 'i2c_sda' },
    { key: 'aref', label: 'AREF', kind: 'power3v3' },
    { key: 'gnd_d', label: 'GND (Digital)', kind: 'gnd' },
    { key: 'd13', label: 'D13 (~PWM/LED)', kind: 'gpio', defaultGpio: 'D13' },
    { key: 'd12', label: 'D12 (~PWM)', kind: 'gpio' },
    { key: 'd11', label: 'D11 (~PWM)', kind: 'gpio' },
    { key: 'd10', label: 'D10 (~PWM)', kind: 'gpio' },
    { key: 'd9', label: 'D9 (~PWM)', kind: 'gpio' },
    { key: 'd8', label: 'D8 (~PWM)', kind: 'gpio' },
  ]);
  const topMid8 = buildHorizontalFemaleBank(7.5, -24.1, ySock, [
    { key: 'd7', label: 'D7 (~PWM)', kind: 'gpio' },
    { key: 'd6', label: 'D6 (~PWM)', kind: 'gpio' },
    { key: 'd5', label: 'D5 (~PWM)', kind: 'gpio' },
    { key: 'd4', label: 'D4 (~PWM)', kind: 'gpio' },
    { key: 'd3', label: 'D3 (~PWM)', kind: 'gpio' },
    { key: 'd2', label: 'D2 (~PWM)', kind: 'gpio' },
    { key: 'tx0', label: 'D1 (TX0)', kind: 'gpio' },
    { key: 'rx0', label: 'D0 (RX0)', kind: 'gpio' },
  ]);
  const topRight8 = buildHorizontalFemaleBank(30.5, -24.1, ySock, [
    { key: 'tx3', label: 'D14 (TX3)', kind: 'gpio' },
    { key: 'rx3', label: 'D15 (RX3)', kind: 'gpio' },
    { key: 'tx2', label: 'D16 (TX2)', kind: 'gpio' },
    { key: 'rx2', label: 'D17 (RX2)', kind: 'gpio' },
    { key: 'tx1', label: 'D18 (TX1)', kind: 'gpio', defaultGpio: 'TX2' },
    { key: 'rx1', label: 'D19 (RX1)', kind: 'gpio', defaultGpio: 'RX2' },
    { key: 'sda', label: 'D20 (SDA)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'scl', label: 'D21 (SCL)', kind: 'i2c_scl', defaultGpio: 'D22' },
  ]);
  const botLeft8 = buildHorizontalFemaleBank(-18.0, 24.1, ySock, [
    { key: 'nc', label: 'NC', kind: 'gpio' },
    { key: 'ioref', label: 'IOREF (5V)', kind: 'power5v' },
    { key: 'reset', label: 'RESET', kind: 'gpio' },
    { key: '3v3', label: '3.3V', kind: 'power3v3', defaultGpio: '3V3' },
    { key: '5v', label: '5V', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'gnd_2', label: 'GND (Power 2)', kind: 'gnd' },
    { key: 'vin', label: 'VIN (7–12V)', kind: 'power5v' },
  ]);
  const botMid8 = buildHorizontalFemaleBank(5.5, 24.1, ySock, [
    { key: 'a0', label: 'A0 (ADC)', kind: 'gpio' },
    { key: 'a1', label: 'A1 (ADC)', kind: 'gpio' },
    { key: 'a2', label: 'A2 (ADC)', kind: 'gpio' },
    { key: 'a3', label: 'A3 (ADC)', kind: 'gpio' },
    { key: 'a4', label: 'A4 (ADC)', kind: 'gpio' },
    { key: 'a5', label: 'A5 (ADC)', kind: 'gpio' },
    { key: 'a6', label: 'A6 (ADC)', kind: 'gpio' },
    { key: 'a7', label: 'A7 (ADC)', kind: 'gpio' },
  ]);
  const botRight8 = buildHorizontalFemaleBank(28.5, 24.1, ySock, [
    { key: 'a8', label: 'A8 (ADC)', kind: 'gpio' },
    { key: 'a9', label: 'A9 (ADC)', kind: 'gpio' },
    { key: 'a10', label: 'A10 (ADC)', kind: 'gpio' },
    { key: 'a11', label: 'A11 (ADC)', kind: 'gpio' },
    { key: 'a12', label: 'A12 (ADC)', kind: 'gpio' },
    { key: 'a13', label: 'A13 (ADC)', kind: 'gpio' },
    { key: 'a14', label: 'A14 (ADC)', kind: 'gpio' },
    { key: 'a15', label: 'A15 (ADC)', kind: 'gpio' },
  ]);

  // Rear 2x18 Digital Expansion Header (x = 46.8 ± 1.27, 18 rows centered at z = 0)
  const rear36: BoardPinSpec[] = [];
  const rearPairs: Array<
    [{ key: string; label: string; kind: ComponentPinDef['kind'] }, { key: string; label: string; kind: ComponentPinDef['kind'] }]
  > = [
    [{ key: '5v_exp1', label: '5V (Exp L)', kind: 'power5v' }, { key: '5v_exp2', label: '5V (Exp R)', kind: 'power5v' }],
  ];
  for (let d = 22; d <= 52; d += 2) {
    const lblL = d === 50 ? 'D50 (MISO)' : d === 52 ? 'D52 (SCK)' : `D${d}`;
    const lblR = d + 1 === 51 ? 'D51 (MOSI)' : d + 1 === 53 ? 'D53 (SS)' : `D${d + 1}`;
    rearPairs.push([
      { key: `d${d}`, label: lblL, kind: 'gpio' },
      { key: `d${d + 1}`, label: lblR, kind: 'gpio' },
    ]);
  }
  rearPairs.push([
    { key: 'gnd_exp1', label: 'GND (Exp L)', kind: 'gnd' },
    { key: 'gnd_exp2', label: 'GND (Exp R)', kind: 'gnd' },
  ]);

  rearPairs.forEach(([leftP, rightP], rowIdx) => {
    const rz = Number((-((18 - 1) * 2.54) / 2 + rowIdx * 2.54).toFixed(3));
    rear36.push({ ...leftP, xMm: Number((46.8 - 1.27).toFixed(3)), yMm: ySock, zMm: rz });
    rear36.push({ ...rightP, xMm: Number((46.8 + 1.27).toFixed(3)), yMm: ySock, zMm: rz });
  });

  // 2x3 Male ICSP (ATmega2560) & 2x3 Male ICSP1 (16U2) seated on 2.5mm plastic base
  const yMale = PCB_T + 2.5;
  const icspMain: BoardPinSpec[] = [
    { key: 'icsp_miso', label: 'ICSP MISO', kind: 'gpio', xMm: 23.73, yMm: yMale, zMm: -2.04 },
    { key: 'icsp_vcc', label: 'ICSP 5V', kind: 'power5v', xMm: 26.27, yMm: yMale, zMm: -2.04 },
    { key: 'icsp_sck', label: 'ICSP SCK', kind: 'gpio', xMm: 23.73, yMm: yMale, zMm: 0.5 },
    { key: 'icsp_mosi', label: 'ICSP MOSI', kind: 'gpio', xMm: 26.27, yMm: yMale, zMm: 0.5 },
    { key: 'icsp_rst', label: 'ICSP RESET', kind: 'gpio', xMm: 23.73, yMm: yMale, zMm: 3.04 },
    { key: 'icsp_gnd', label: 'ICSP GND', kind: 'gnd', xMm: 26.27, yMm: yMale, zMm: 3.04 },
  ];
  const icspUsb: BoardPinSpec[] = [
    { key: 'icsp1_miso', label: 'ICSP1 MISO (16U2)', kind: 'gpio', xMm: -37.04, yMm: yMale, zMm: -17.23 },
    { key: 'icsp1_vcc', label: 'ICSP1 5V (16U2)', kind: 'power5v', xMm: -37.04, yMm: yMale, zMm: -19.77 },
    { key: 'icsp1_sck', label: 'ICSP1 SCK (16U2)', kind: 'gpio', xMm: -34.5, yMm: yMale, zMm: -17.23 },
    { key: 'icsp1_mosi', label: 'ICSP1 MOSI (16U2)', kind: 'gpio', xMm: -34.5, yMm: yMale, zMm: -19.77 },
    { key: 'icsp1_rst', label: 'ICSP1 RESET (16U2)', kind: 'gpio', xMm: -31.96, yMm: yMale, zMm: -17.23 },
    { key: 'icsp1_gnd', label: 'ICSP1 GND (16U2)', kind: 'gnd', xMm: -31.96, yMm: yMale, zMm: -19.77 },
  ];

  return [...topLeft10, ...topMid8, ...topRight8, ...botLeft8, ...botMid8, ...botRight8, ...rear36, ...icspMain, ...icspUsb];
}

function buildArduinoNanoPins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  // Matches exact silkscreen arrays in boardModels.ts:
  // leftNano = ['D13','3V3','REF','A0','A1','A2','A3','A4','A5','A6','A7','5V','RST','GND','VIN']
  // rightNano = ['D12','D11','D10','D9','D8','D7','D6','D5','D4','D3','D2','GND','RST','RX0','TX1']
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'd13', label: 'D13 (SCK/LED)', kind: 'gpio', defaultGpio: 'D2' },
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'aref', label: 'AREF', kind: 'power3v3' },
    { key: 'a0', label: 'A0 (ADC)', kind: 'gpio' },
    { key: 'a1', label: 'A1 (ADC)', kind: 'gpio' },
    { key: 'a2', label: 'A2 (ADC)', kind: 'gpio' },
    { key: 'a3', label: 'A3 (ADC)', kind: 'gpio' },
    { key: 'a4', label: 'A4 (SDA)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'a5', label: 'A5 (SCL)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'a6', label: 'A6 (ADC)', kind: 'gpio' },
    { key: 'a7', label: 'A7 (ADC)', kind: 'gpio' },
    { key: '5v', label: '5V', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'rst_l', label: 'RST (Left)', kind: 'gpio' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'vin', label: 'VIN (7–12V)', kind: 'power5v' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'd12', label: 'D12 (MISO)', kind: 'gpio' },
    { key: 'd11', label: 'D11 (~PWM/MOSI)', kind: 'gpio' },
    { key: 'd10', label: 'D10 (~PWM/SS)', kind: 'gpio' },
    { key: 'd9', label: 'D9 (~PWM)', kind: 'gpio' },
    { key: 'd8', label: 'D8', kind: 'gpio' },
    { key: 'd7', label: 'D7', kind: 'gpio' },
    { key: 'd6', label: 'D6 (~PWM)', kind: 'gpio' },
    { key: 'd5', label: 'D5 (~PWM)', kind: 'gpio' },
    { key: 'd4', label: 'D4', kind: 'gpio' },
    { key: 'd3', label: 'D3 (~PWM/INT1)', kind: 'gpio' },
    { key: 'd2', label: 'D2 (INT0)', kind: 'gpio', defaultGpio: 'D4' },
    { key: 'gnd_r', label: 'GND (Right)', kind: 'gnd' },
    { key: 'rst_r', label: 'RST (Right)', kind: 'gpio' },
    { key: 'rx0', label: 'RX0 (D0)', kind: 'gpio' },
    { key: 'tx1', label: 'TX1 (D1)', kind: 'gpio' },
  ];

  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => {
    out.push({ ...p, xMm: -7.62, yMm: yTip, zMm: Number((-17.78 + i * 2.54).toFixed(3)) });
  });
  rightDefs.forEach((p, i) => {
    out.push({ ...p, xMm: 7.62, yMm: yTip, zMm: Number((-17.78 + i * 2.54).toFixed(3)) });
  });
  // 2x3 Male ICSP Header seated on 2.5mm plastic base
  const yIcsp = PCB_T + 2.5;
  out.push(
    { key: 'icsp_miso', label: 'ICSP MISO', kind: 'gpio', xMm: -2.54, yMm: yIcsp, zMm: 20.47 },
    { key: 'icsp_vcc', label: 'ICSP 5V', kind: 'power5v', xMm: -2.54, yMm: yIcsp, zMm: 17.93 },
    { key: 'icsp_sck', label: 'ICSP SCK', kind: 'gpio', xMm: 0, yMm: yIcsp, zMm: 20.47 },
    { key: 'icsp_mosi', label: 'ICSP MOSI', kind: 'gpio', xMm: 0, yMm: yIcsp, zMm: 17.93 },
    { key: 'icsp_rst', label: 'ICSP RESET', kind: 'gpio', xMm: 2.54, yMm: yIcsp, zMm: 20.47 },
    { key: 'icsp_gnd', label: 'ICSP GND', kind: 'gnd', xMm: 2.54, yMm: yIcsp, zMm: 17.93 },
  );
  return out;
}

function buildEsp32S3Pins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  // Matches exact silkscreen arrays in boardModels.ts (22 left + 22 right = 44 pins)
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: '3v3', label: '3V3 (1)', kind: 'power3v3', defaultGpio: '3V3' },
    { key: '3v3_2', label: '3V3 (2)', kind: 'power3v3' },
    { key: 'rst', label: 'RST (EN)', kind: 'gpio' },
    { key: 'io4', label: 'IO4 (ADC1)', kind: 'gpio', defaultGpio: 'D4' },
    { key: 'io5', label: 'IO5 (ADC1)', kind: 'gpio' },
    { key: 'io6', label: 'IO6 (ADC1)', kind: 'gpio' },
    { key: 'io7', label: 'IO7 (ADC1)', kind: 'gpio' },
    { key: 'io15', label: 'IO15 (ADC2)', kind: 'gpio' },
    { key: 'io16', label: 'IO16 (ADC2)', kind: 'gpio' },
    { key: 'io17', label: 'IO17 (TX1)', kind: 'gpio' },
    { key: 'io18', label: 'IO18 (RX1)', kind: 'gpio' },
    { key: 'io8', label: 'IO8 (SDA)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'io3', label: 'IO3 (Strap)', kind: 'gpio' },
    { key: 'io46', label: 'IO46 (Strap)', kind: 'gpio' },
    { key: 'io9', label: 'IO9 (SCL)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'io10', label: 'IO10 (CS)', kind: 'gpio' },
    { key: 'io11', label: 'IO11 (MOSI)', kind: 'gpio' },
    { key: 'io12', label: 'IO12 (SCK)', kind: 'gpio' },
    { key: 'io13', label: 'IO13 (MISO)', kind: 'gpio' },
    { key: 'io14', label: 'IO14', kind: 'gpio' },
    { key: '5v', label: '5V (VBUS)', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd_l', label: 'GND (Left)', kind: 'gnd' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'gnd_r1', label: 'GND (Top R)', kind: 'gnd' },
    { key: 'tx', label: 'TX (IO43)', kind: 'gpio' },
    { key: 'rx', label: 'RX (IO44)', kind: 'gpio' },
    { key: 'io1', label: 'IO1 (ADC1)', kind: 'gpio' },
    { key: 'io2', label: 'IO2 (ADC1)', kind: 'gpio' },
    { key: 'io42', label: 'IO42 (MTMS)', kind: 'gpio' },
    { key: 'io41', label: 'IO41 (MTDI)', kind: 'gpio' },
    { key: 'io40', label: 'IO40 (MTDO)', kind: 'gpio' },
    { key: 'io39', label: 'IO39 (MTCK)', kind: 'gpio' },
    { key: 'io38', label: 'IO38', kind: 'gpio' },
    { key: 'io37', label: 'IO37', kind: 'gpio' },
    { key: 'io36', label: 'IO36', kind: 'gpio' },
    { key: 'io35', label: 'IO35', kind: 'gpio' },
    { key: 'io0', label: 'IO0 (BOOT)', kind: 'gpio' },
    { key: 'io45', label: 'IO45 (Strap)', kind: 'gpio' },
    { key: 'io48', label: 'IO48 (RGB LED)', kind: 'gpio', defaultGpio: 'D26' },
    { key: 'io47', label: 'IO47', kind: 'gpio' },
    { key: 'io21', label: 'IO21', kind: 'gpio' },
    { key: 'io20', label: 'IO20 (USB D+)', kind: 'gpio' },
    { key: 'io19', label: 'IO19 (USB D-)', kind: 'gpio' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'gnd_r3', label: 'GND (Bot R)', kind: 'gnd' },
  ];

  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => {
    out.push({ ...p, xMm: -12.7, yMm: yTip, zMm: Number((-26.67 + i * 2.54).toFixed(3)) });
  });
  rightDefs.forEach((p, i) => {
    out.push({ ...p, xMm: 12.7, yMm: yTip, zMm: Number((-26.67 + i * 2.54).toFixed(3)) });
  });
  return out;
}

function buildEsp32C3Pins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  // Matches exact silkscreen arrays in boardModels.ts (8 left + 8 right = 16 pins)
  // c3L = ['5', '6', '7', '8', '9', '10', '20', '21']
  // c3R = ['5V', 'G', '3V3', '4', '3', '2', '1', '0']
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'io5', label: 'IO5 (MISO)', kind: 'gpio' },
    { key: 'io6', label: 'IO6 (MOSI)', kind: 'gpio' },
    { key: 'io7', label: 'IO7 (SS)', kind: 'gpio' },
    { key: 'io8', label: 'IO8 (SDA/LED)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'io9', label: 'IO9 (SCL/BOOT)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'io10', label: 'IO10', kind: 'gpio' },
    { key: 'io20', label: 'IO20 (RX)', kind: 'gpio' },
    { key: 'io21', label: 'IO21 (TX)', kind: 'gpio' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: '5v', label: '5V (VBUS)', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'io4', label: 'IO4 (SCK/ADC)', kind: 'gpio', defaultGpio: 'D4' },
    { key: 'io3', label: 'IO3 (ADC)', kind: 'gpio' },
    { key: 'io2', label: 'IO2 (ADC)', kind: 'gpio' },
    { key: 'io1', label: 'IO1 (ADC)', kind: 'gpio' },
    { key: 'io0', label: 'IO0 (ADC)', kind: 'gpio' },
  ];

  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => {
    out.push({ ...p, xMm: -7.62, yMm: yTip, zMm: Number((-8.89 + i * 2.54).toFixed(3)) });
  });
  rightDefs.forEach((p, i) => {
    out.push({ ...p, xMm: 7.62, yMm: yTip, zMm: Number((-8.89 + i * 2.54).toFixed(3)) });
  });
  return out;
}

function buildStm32BluePillPins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  // Matches exact silkscreen arrays in boardModels.ts (20 left + 20 right = 40 pins)
  // bpL = ['VB','C13','C14','C15','A0','A1','A2','A3','A4','A5','A6','A7','B0','B1','B10','B11','R','3V3','G','G']
  // bpR = ['B12','B13','B14','B15','A8','A9','A10','A11','A12','A15','B3','B4','B5','B6','B7','B8','B9','5V','G','3V3']
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'vbat', label: 'VBAT', kind: 'power3v3' },
    { key: 'pc13', label: 'PC13 (LED)', kind: 'gpio', defaultGpio: 'D2' },
    { key: 'pc14', label: 'PC14 (OSC32)', kind: 'gpio' },
    { key: 'pc15', label: 'PC15 (OSC32)', kind: 'gpio' },
    { key: 'pa0', label: 'PA0 (ADC0)', kind: 'gpio' },
    { key: 'pa1', label: 'PA1 (ADC1)', kind: 'gpio' },
    { key: 'pa2', label: 'PA2 (TX2)', kind: 'gpio' },
    { key: 'pa3', label: 'PA3 (RX2)', kind: 'gpio' },
    { key: 'pa4', label: 'PA4 (NSS1)', kind: 'gpio' },
    { key: 'pa5', label: 'PA5 (SCK1)', kind: 'gpio' },
    { key: 'pa6', label: 'PA6 (MISO1)', kind: 'gpio' },
    { key: 'pa7', label: 'PA7 (MOSI1)', kind: 'gpio' },
    { key: 'pb0', label: 'PB0 (ADC8)', kind: 'gpio' },
    { key: 'pb1', label: 'PB1 (ADC9)', kind: 'gpio' },
    { key: 'pb10', label: 'PB10 (SCL2/TX3)', kind: 'i2c_scl' },
    { key: 'pb11', label: 'PB11 (SDA2/RX3)', kind: 'i2c_sda' },
    { key: 'nrst', label: 'NRST (Reset)', kind: 'gpio' },
    { key: '3v3_l', label: '3.3V (Left)', kind: 'power3v3' },
    { key: 'gnd_l1', label: 'GND (Left 1)', kind: 'gnd' },
    { key: 'gnd_l2', label: 'GND (Left 2)', kind: 'gnd' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'pb12', label: 'PB12 (NSS2)', kind: 'gpio' },
    { key: 'pb13', label: 'PB13 (SCK2)', kind: 'gpio' },
    { key: 'pb14', label: 'PB14 (MISO2)', kind: 'gpio' },
    { key: 'pb15', label: 'PB15 (MOSI2)', kind: 'gpio' },
    { key: 'pa8', label: 'PA8 (PWM)', kind: 'gpio' },
    { key: 'pa9', label: 'PA9 (TX1)', kind: 'gpio', defaultGpio: 'TX2' },
    { key: 'pa10', label: 'PA10 (RX1)', kind: 'gpio' },
    { key: 'pa11', label: 'PA11 (USB-)', kind: 'gpio' },
    { key: 'pa12', label: 'PA12 (USB+)', kind: 'gpio' },
    { key: 'pa15', label: 'PA15 (JTDI)', kind: 'gpio' },
    { key: 'pb3', label: 'PB3 (JTDO)', kind: 'gpio' },
    { key: 'pb4', label: 'PB4', kind: 'gpio' },
    { key: 'pb5', label: 'PB5', kind: 'gpio' },
    { key: 'pb6', label: 'PB6 (SCL1)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'pb7', label: 'PB7 (SDA1)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'pb8', label: 'PB8 (CAN RX)', kind: 'gpio' },
    { key: 'pb9', label: 'PB9 (CAN TX)', kind: 'gpio' },
    { key: '5v', label: '5V', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: '3v3', label: '3.3V', kind: 'power3v3', defaultGpio: '3V3' },
  ];

  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => {
    out.push({ ...p, xMm: -10.16, yMm: yTip, zMm: Number((-24.13 + i * 2.54).toFixed(3)) });
  });
  rightDefs.forEach((p, i) => {
    out.push({ ...p, xMm: 10.16, yMm: yTip, zMm: Number((-24.13 + i * 2.54).toFixed(3)) });
  });
  // 4-pin Male SWD Header seated on 2.5mm plastic base
  const ySwd = PCB_T + 2.5;
  out.push(
    { key: 'swd_3v3', label: 'SWD 3.3V', kind: 'power3v3', xMm: -3.81, yMm: ySwd, zMm: 24.4 },
    { key: 'swdio', label: 'SWDIO', kind: 'gpio', xMm: -1.27, yMm: ySwd, zMm: 24.4 },
    { key: 'swdclk', label: 'SWCLK', kind: 'gpio', xMm: 1.27, yMm: ySwd, zMm: 24.4 },
    { key: 'swd_gnd', label: 'SWD GND', kind: 'gnd', xMm: 3.81, yMm: ySwd, zMm: 24.4 },
  );
  return out;
}

function buildMicrobitV2Pins(): BoardPinSpec[] {
  // 5 Large Alligator Clip Rings + 16 Gold Edge Connector Fingers = 21 pins!
  const yRing = PCB_T + 0.36;
  const rings: BoardPinSpec[] = [
    { key: 'p0', label: 'Ring 0 (P0)', kind: 'gpio', defaultGpio: 'D4', xMm: -19.5, yMm: yRing, zMm: 17.2 },
    { key: 'p1', label: 'Ring 1 (P1)', kind: 'gpio', defaultGpio: 'D5', xMm: -9.8, yMm: yRing, zMm: 17.2 },
    { key: 'p2', label: 'Ring 2 (P2)', kind: 'gpio', defaultGpio: 'D18', xMm: 0, yMm: yRing, zMm: 17.2 },
    { key: '3v', label: 'Ring 3V', kind: 'power3v3', defaultGpio: '3V3', xMm: 9.8, yMm: yRing, zMm: 17.2 },
    { key: 'gnd', label: 'Ring GND', kind: 'gnd', defaultGpio: 'GND', xMm: 19.5, yMm: yRing, zMm: 17.2 },
  ];

  // 16 fine gold edge pins positioned cleanly in the 6 bays between & outside the 5 large rings along z = 19.6
  const edgeSmall: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; xMm: number }> = [
    { key: 'p3', label: 'P3 (ADC/LED)', kind: 'gpio', xMm: -24.7 },
    { key: 'p4', label: 'P4 (ADC/LED)', kind: 'gpio', xMm: -23.3 },
    { key: 'p5', label: 'P5 (Btn A)', kind: 'gpio', xMm: -15.85 },
    { key: 'p6', label: 'P6 (LED)', kind: 'gpio', xMm: -14.65 },
    { key: 'p7', label: 'P7 (LED)', kind: 'gpio', xMm: -13.45 },
    { key: 'p8', label: 'P8 (GPIO)', kind: 'gpio', xMm: -6.1 },
    { key: 'p9', label: 'P9 (LED)', kind: 'gpio', xMm: -4.9 },
    { key: 'p10', label: 'P10 (ADC)', kind: 'gpio', xMm: -3.7 },
    { key: 'p11', label: 'P11 (Btn B)', kind: 'gpio', xMm: 3.7 },
    { key: 'p12', label: 'P12 (GPIO)', kind: 'gpio', xMm: 4.9 },
    { key: 'p13', label: 'P13 (SCK)', kind: 'gpio', xMm: 6.1 },
    { key: 'p14', label: 'P14 (MISO)', kind: 'gpio', xMm: 13.45 },
    { key: 'p15', label: 'P15 (MOSI)', kind: 'gpio', xMm: 14.65 },
    { key: 'p16', label: 'P16 (GPIO)', kind: 'gpio', xMm: 15.85 },
    { key: 'p19', label: 'P19 (SCL)', kind: 'i2c_scl', xMm: 23.3 },
    { key: 'p20', label: 'P20 (SDA)', kind: 'i2c_sda', xMm: 24.7 },
  ];

  const edgePins: BoardPinSpec[] = edgeSmall.map((e) => ({
    ...e,
    yMm: PCB_T + 0.28,
    zMm: 19.6,
  }));

  return [...rings, ...edgePins];
}

function buildRpi4bPins(): BoardPinSpec[] {
  const yPoe = PCB_T + 2.5;
  const base40 = buildRpi40Pins(-10, -24.5);
  // 2x2 PoE HAT male header at (20.5, -24.5)
  return [
    ...base40,
    { key: 'poe_tr1', label: 'PoE TR1 (Pair 1+)', kind: 'gpio', xMm: 19.23, yMm: yPoe, zMm: -25.77 },
    { key: 'poe_tr2', label: 'PoE TR2 (Pair 1-)', kind: 'gpio', xMm: 21.77, yMm: yPoe, zMm: -25.77 },
    { key: 'poe_tr3', label: 'PoE TR3 (Pair 2+)', kind: 'gpio', xMm: 19.23, yMm: yPoe, zMm: -23.23 },
    { key: 'poe_tr4', label: 'PoE TR4 (Pair 2-)', kind: 'gpio', xMm: 21.77, yMm: yPoe, zMm: -23.23 },
  ];
}

function buildNodeMcuPins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'a0', label: 'A0 (ADC0)', kind: 'gpio', defaultGpio: 'D34' },
    { key: 'rsv1', label: 'RSV', kind: 'gpio' },
    { key: 'rsv2', label: 'RSV', kind: 'gpio' },
    { key: 'sd3', label: 'SD3 (GPIO10)', kind: 'gpio' },
    { key: 'sd2', label: 'SD2 (GPIO9)', kind: 'gpio' },
    { key: 'sd1', label: 'SD1 (MOSI)', kind: 'gpio' },
    { key: 'cmd', label: 'CMD (CS)', kind: 'gpio' },
    { key: 'sd0', label: 'SD0 (MISO)', kind: 'gpio' },
    { key: 'clk', label: 'CLK (SCLK)', kind: 'gpio' },
    { key: 'gnd_l1', label: 'GND (Left 1)', kind: 'gnd' },
    { key: '3v3_l1', label: '3V3 (Left 1)', kind: 'power3v3' },
    { key: 'en', label: 'EN (CH_PD)', kind: 'gpio' },
    { key: 'rst', label: 'RST', kind: 'gpio' },
    { key: 'gnd_l2', label: 'GND (Left 2)', kind: 'gnd' },
    { key: 'vin', label: 'VIN (5V)', kind: 'power5v', defaultGpio: 'VIN' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'd0', label: 'D0 (GPIO16)', kind: 'gpio' },
    { key: 'd1', label: 'D1 (GPIO5/SCL)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'd2', label: 'D2 (GPIO4/SDA)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'd3', label: 'D3 (GPIO0)', kind: 'gpio' },
    { key: 'd4', label: 'D4 (GPIO2/LED)', kind: 'gpio', defaultGpio: 'D2' },
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'd5', label: 'D5 (GPIO14/SCK)', kind: 'gpio' },
    { key: 'd6', label: 'D6 (GPIO12/MISO)', kind: 'gpio' },
    { key: 'd7', label: 'D7 (GPIO13/MOSI)', kind: 'gpio' },
    { key: 'd8', label: 'D8 (GPIO15/CS)', kind: 'gpio' },
    { key: 'rx', label: 'RX (GPIO3)', kind: 'gpio' },
    { key: 'tx', label: 'TX (GPIO1)', kind: 'gpio' },
    { key: 'gnd_r2', label: 'GND (Right 2)', kind: 'gnd' },
    { key: '3v3_r2', label: '3V3 (Right 2)', kind: 'power3v3' },
  ];
  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => out.push({ ...p, xMm: -11.43, yMm: yTip, zMm: Number((-17.78 + i * 2.54).toFixed(3)) }));
  rightDefs.forEach((p, i) => out.push({ ...p, xMm: 11.43, yMm: yTip, zMm: Number((-17.78 + i * 2.54).toFixed(3)) }));
  return out;
}

function buildEsp32CamPins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: '5v', label: '5V IN', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'io12', label: 'IO12 (HS2_D2)', kind: 'gpio' },
    { key: 'io13', label: 'IO13 (HS2_D3)', kind: 'gpio' },
    { key: 'io15', label: 'IO15 (HS2_CMD)', kind: 'gpio' },
    { key: 'io14', label: 'IO14 (HS2_CLK)', kind: 'gpio' },
    { key: 'io2', label: 'IO2 (HS2_D0)', kind: 'gpio' },
    { key: 'io4', label: 'IO4 (Flash LED)', kind: 'gpio', defaultGpio: 'D4' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'io16', label: 'IO16 (U2RXD)', kind: 'gpio' },
    { key: 'io0', label: 'IO0 (Flash Mode)', kind: 'gpio' },
    { key: 'gnd_r1', label: 'GND (R1)', kind: 'gnd' },
    { key: 'vcc_out', label: 'VCC (3V3/5V)', kind: 'power3v3' },
    { key: 'u0r', label: 'U0R (RX0)', kind: 'gpio', defaultGpio: 'RX2' },
    { key: 'u0t', label: 'U0T (TX0)', kind: 'gpio', defaultGpio: 'TX2' },
    { key: 'gnd_r2', label: 'GND (R2)', kind: 'gnd' },
  ];
  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => out.push({ ...p, xMm: -11.43, yMm: yTip, zMm: Number((-8.89 + i * 2.54).toFixed(3)) }));
  rightDefs.forEach((p, i) => out.push({ ...p, xMm: 11.43, yMm: yTip, zMm: Number((-8.89 + i * 2.54).toFixed(3)) }));
  return out;
}

function buildWemosD1MiniPins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'rst', label: 'RST', kind: 'gpio' },
    { key: 'a0', label: 'A0 (ADC)', kind: 'gpio', defaultGpio: 'D34' },
    { key: 'd0', label: 'D0 (GPIO16)', kind: 'gpio' },
    { key: 'd5', label: 'D5 (SCK)', kind: 'gpio' },
    { key: 'd6', label: 'D6 (MISO)', kind: 'gpio' },
    { key: 'd7', label: 'D7 (MOSI)', kind: 'gpio' },
    { key: 'd8', label: 'D8 (CS)', kind: 'gpio' },
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'tx', label: 'TX (GPIO1)', kind: 'gpio' },
    { key: 'rx', label: 'RX (GPIO3)', kind: 'gpio' },
    { key: 'd1', label: 'D1 (SCL)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'd2', label: 'D2 (SDA)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'd3', label: 'D3 (GPIO0)', kind: 'gpio' },
    { key: 'd4', label: 'D4 (LED)', kind: 'gpio', defaultGpio: 'D2' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: '5v', label: '5V', kind: 'power5v', defaultGpio: 'VIN' },
  ];
  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => out.push({ ...p, xMm: -10.16, yMm: yTip, zMm: Number((-8.89 + i * 2.54).toFixed(3)) }));
  rightDefs.forEach((p, i) => out.push({ ...p, xMm: 10.16, yMm: yTip, zMm: Number((-8.89 + i * 2.54).toFixed(3)) }));
  return out;
}

function buildXiaoEsp32C3Pins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'd0', label: 'D0 (A0/GPIO2)', kind: 'gpio' },
    { key: 'd1', label: 'D1 (A1/GPIO3)', kind: 'gpio' },
    { key: 'd2', label: 'D2 (A2/GPIO4)', kind: 'gpio', defaultGpio: 'D4' },
    { key: 'd3', label: 'D3 (GPIO5)', kind: 'gpio' },
    { key: 'd4', label: 'D4 (SDA/GPIO6)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'd5', label: 'D5 (SCL/GPIO7)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'd6', label: 'D6 (TX/GPIO21)', kind: 'gpio' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: '5v', label: '5V (VBUS)', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'd10', label: 'D10 (MOSI)', kind: 'gpio' },
    { key: 'd9', label: 'D9 (MISO)', kind: 'gpio' },
    { key: 'd8', label: 'D8 (SCK)', kind: 'gpio' },
    { key: 'd7', label: 'D7 (RX/GPIO20)', kind: 'gpio' },
  ];
  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => out.push({ ...p, xMm: -7.62, yMm: yTip, zMm: Number((-7.62 + i * 2.54).toFixed(3)) }));
  rightDefs.forEach((p, i) => out.push({ ...p, xMm: 7.62, yMm: yTip, zMm: Number((-7.62 + i * 2.54).toFixed(3)) }));
  return out;
}

function buildTeensy41Pins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'd0', label: '0 (RX1)', kind: 'gpio' },
    { key: 'd1', label: '1 (TX1)', kind: 'gpio' },
    { key: 'd2', label: '2 (PWM)', kind: 'gpio' },
    { key: 'd3', label: '3 (PWM)', kind: 'gpio' },
    { key: 'd4', label: '4 (PWM)', kind: 'gpio' },
    { key: 'd5', label: '5 (PWM)', kind: 'gpio' },
    { key: 'd6', label: '6 (PWM)', kind: 'gpio' },
    { key: 'd7', label: '7 (RX2)', kind: 'gpio' },
    { key: 'd8', label: '8 (TX2)', kind: 'gpio' },
    { key: 'd9', label: '9 (PWM)', kind: 'gpio' },
    { key: 'd10', label: '10 (CS)', kind: 'gpio' },
    { key: 'd11', label: '11 (MOSI)', kind: 'gpio' },
    { key: 'd12', label: '12 (MISO)', kind: 'gpio' },
    { key: '3v3_l', label: '3V3 (Left)', kind: 'power3v3' },
    { key: 'd24', label: '24 (A10/TX6)', kind: 'gpio' },
    { key: 'd25', label: '25 (A11/RX6)', kind: 'gpio' },
    { key: 'd26', label: '26 (A12)', kind: 'gpio' },
    { key: 'd27', label: '27 (A13)', kind: 'gpio' },
    { key: 'd28', label: '28 (RX7)', kind: 'gpio' },
    { key: 'd29', label: '29 (TX7)', kind: 'gpio' },
    { key: 'd30', label: '30 (CRX3)', kind: 'gpio' },
    { key: 'd31', label: '31 (CTX3)', kind: 'gpio' },
    { key: 'd32', label: '32', kind: 'gpio' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'vin', label: 'VIN (5V)', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd_r', label: 'GND (Right)', kind: 'gnd' },
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'd23', label: '23 (A9/PWM)', kind: 'gpio' },
    { key: 'd22', label: '22 (A8/PWM)', kind: 'gpio' },
    { key: 'd21', label: '21 (A7/RX5)', kind: 'gpio' },
    { key: 'd20', label: '20 (A6/TX5)', kind: 'gpio' },
    { key: 'd19', label: '19 (A5/SCL0)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'd18', label: '18 (A4/SDA0)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'd17', label: '17 (A3/TX4)', kind: 'gpio' },
    { key: 'd16', label: '16 (A2/RX4)', kind: 'gpio' },
    { key: 'd15', label: '15 (A1)', kind: 'gpio' },
    { key: 'd14', label: '14 (A0)', kind: 'gpio' },
    { key: 'd13', label: '13 (SCK/LED)', kind: 'gpio', defaultGpio: 'D2' },
    { key: 'gnd_r2', label: 'GND (Mid R)', kind: 'gnd' },
    { key: 'd41', label: '41 (A17)', kind: 'gpio' },
    { key: 'd40', label: '40 (A16)', kind: 'gpio' },
    { key: 'd39', label: '39 (A15)', kind: 'gpio' },
    { key: 'd38', label: '38 (A14)', kind: 'gpio' },
    { key: 'd37', label: '37 (PWM)', kind: 'gpio' },
    { key: 'd36', label: '36 (PWM)', kind: 'gpio' },
    { key: 'd35', label: '35 (TX8)', kind: 'gpio' },
    { key: 'd34', label: '34 (RX8)', kind: 'gpio' },
    { key: 'd33', label: '33 (PWM)', kind: 'gpio' },
  ];
  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => out.push({ ...p, xMm: -7.62, yMm: yTip, zMm: Number((-29.21 + i * 2.54).toFixed(3)) }));
  rightDefs.forEach((p, i) => out.push({ ...p, xMm: 7.62, yMm: yTip, zMm: Number((-29.21 + i * 2.54).toFixed(3)) }));
  return out;
}

function buildEsp32C6Pins(): BoardPinSpec[] {
  const yTip = PCB_T + 2.5;
  const leftDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: '3v3', label: '3V3', kind: 'power3v3', defaultGpio: '3V3' },
    { key: 'rst', label: 'RST', kind: 'gpio' },
    { key: 'io0', label: 'IO0 (ADC0)', kind: 'gpio' },
    { key: 'io1', label: 'IO1 (ADC1)', kind: 'gpio' },
    { key: 'io2', label: 'IO2 (ADC2)', kind: 'gpio' },
    { key: 'io3', label: 'IO3 (ADC3)', kind: 'gpio' },
    { key: 'io4', label: 'IO4 (MTMS)', kind: 'gpio', defaultGpio: 'D4' },
    { key: 'io5', label: 'IO5 (MTDI)', kind: 'gpio' },
    { key: 'io6', label: 'IO6 (SDA)', kind: 'i2c_sda', defaultGpio: 'D21' },
    { key: 'io7', label: 'IO7 (SCL)', kind: 'i2c_scl', defaultGpio: 'D22' },
    { key: 'io8', label: 'IO8 (RGB LED)', kind: 'gpio', defaultGpio: 'D26' },
    { key: 'io9', label: 'IO9 (BOOT)', kind: 'gpio' },
    { key: '5v', label: '5V (VBUS)', kind: 'power5v', defaultGpio: 'VIN' },
    { key: 'gnd_l', label: 'GND (Left)', kind: 'gnd' },
  ];
  const rightDefs: Array<{ key: string; label: string; kind: ComponentPinDef['kind']; defaultGpio?: string }> = [
    { key: 'gnd_r1', label: 'GND (Top R)', kind: 'gnd' },
    { key: 'tx', label: 'TX (IO16)', kind: 'gpio' },
    { key: 'rx', label: 'RX (IO17)', kind: 'gpio' },
    { key: 'io15', label: 'IO15', kind: 'gpio' },
    { key: 'io18', label: 'IO18 (SDIO)', kind: 'gpio' },
    { key: 'io19', label: 'IO19 (SDIO)', kind: 'gpio' },
    { key: 'io20', label: 'IO20 (SDIO)', kind: 'gpio' },
    { key: 'io21', label: 'IO21 (SDIO)', kind: 'gpio' },
    { key: 'io22', label: 'IO22 (SDIO)', kind: 'gpio' },
    { key: 'io23', label: 'IO23 (SDIO)', kind: 'gpio' },
    { key: 'io10', label: 'IO10 (SPI)', kind: 'gpio' },
    { key: 'io11', label: 'IO11 (SPI)', kind: 'gpio' },
    { key: 'gnd', label: 'GND', kind: 'gnd', defaultGpio: 'GND' },
    { key: 'gnd_r3', label: 'GND (Bot R)', kind: 'gnd' },
  ];
  const out: BoardPinSpec[] = [];
  leftDefs.forEach((p, i) => out.push({ ...p, xMm: -11.43, yMm: yTip, zMm: Number((-16.51 + i * 2.54).toFixed(3)) }));
  rightDefs.forEach((p, i) => out.push({ ...p, xMm: 11.43, yMm: yTip, zMm: Number((-16.51 + i * 2.54).toFixed(3)) }));
  return out;
}

export const MCU_BOARD_PINOUTS: Record<McuBoardType, BoardPinSpec[]> = {
  rpi_5: buildRpi40Pins(-10, -24.5),
  rpi_4b: buildRpi4bPins(),
  rpi_zero2w: buildRpi40Pins(0, -11.5),
  rpi_pico_w: buildPicoWPins(),
  arduino_uno: buildArduinoUnoPins(),
  arduino_mega: buildArduinoMegaPins(),
  arduino_nano: buildArduinoNanoPins(),
  esp32_s3: buildEsp32S3Pins(),
  esp32_c3: buildEsp32C3Pins(),
  esp32_c6: buildEsp32C6Pins(),
  esp32_cam: buildEsp32CamPins(),
  esp8266_nodemcu: buildNodeMcuPins(),
  wemos_d1_mini: buildWemosD1MiniPins(),
  xiao_esp32c3: buildXiaoEsp32C3Pins(),
  teensy_41: buildTeensy41Pins(),
  stm32_bluepill: buildStm32BluePillPins(),
  microbit_v2: buildMicrobitV2Pins(),
};

export function getMcuBoardPinout(type: ComponentType): BoardPinSpec[] | null {
  if (type in MCU_BOARD_PINOUTS) {
    return MCU_BOARD_PINOUTS[type as McuBoardType];
  }
  return null;
}

export function toCatalogPins(specs: BoardPinSpec[]): ComponentPinDef[] {
  return specs.map(({ key, label, kind, defaultGpio }) => ({
    key,
    label,
    kind,
    ...(defaultGpio ? { defaultGpio } : {}),
  }));
}
