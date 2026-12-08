import {
  COMPONENT_CATALOG,
  ESP32_PINS,
  findBreadboardSocket,
  findPinByLabel,
  getComponentPinDefs,
} from './esp32Pinout';
import {
  buildCircuitNetlist,
  extractBoardPinGpio,
  getConnectedAnyMcuPin,
} from './circuitNetlist';
import { getGlbAssetById } from './glbCatalog';
import { resolveEffectiveGpio } from './layoutPhysics';
import {
  ComponentType,
  Language,
  PlacedComponent,
  WireConnection,
  WireEndpointRef,
} from './types';

export interface HoverCalloutInfo {
  /** Short category / hardware badge */
  badge: string;
  /** Primary bold title */
  title: string;
  /** Secondary live wiring / electrical detail */
  subtitle: string;
  /** Exact Arduino / ESP32 C++ variable or call ready to use in code */
  codeHint: string;
  /** Accent hex color for the SVG leader line & anchor dot */
  accentColor: string;
}

function toConstName(label: string, fallback: string): string {
  const cleaned = label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned || /^[0-9]/.test(cleaned)) return fallback;
  return cleaned;
}

function describeEffectivePin(
  compId: string,
  pinKey: string,
  components: PlacedComponent[],
  extraWires: WireConnection[],
  boardPresent = true,
): { gpio: number | null; directRef: string | null; mcuPinLabel: string | null; mcuBoardLabel: string | null } {
  const comp = components.find((c) => c.id === compId);
  const keyLower = pinKey.toLowerCase();
  const directEntry = comp
    ? Object.entries(comp.pinMap).find(([k, v]) => Boolean(v) && k.toLowerCase() === keyLower)
    : undefined;
  const directRef = directEntry?.[1] ?? null;
  const netlist = buildCircuitNetlist(boardPresent, components, extraWires);
  const anyMcu = getConnectedAnyMcuPin(netlist, compId, pinKey);
  const gpio = anyMcu?.gpio ?? resolveEffectiveGpio(compId, pinKey, components, extraWires, boardPresent);
  return {
    gpio,
    directRef,
    mcuPinLabel: anyMcu?.pinLabel ?? null,
    mcuBoardLabel: anyMcu?.boardLabel ?? null,
  };
}

export function describeEsp32BoardCallout(lang: Language): HoverCalloutInfo {
  return {
    badge: 'MCU · DUAL-CORE 240MHz',
    title: 'ESP32 DevKit V1 (30-Pin)',
    subtitle:
      lang === 'th'
        ? 'บอร์ดหลัก · LED บนบอร์ดขา D2 (GPIO 2) · I2C D21/D22 · SPI D5/18/19/23'
        : 'Main MCU · Onboard LED D2 (GPIO 2) · I2C D21/D22 · SPI D5/18/19/23',
    codeHint: 'pinMode(LED_BUILTIN, OUTPUT); // GPIO 2',
    accentColor: '#EA580C',
  };
}

export type Esp32SubpartId =
  | 'wroom_module'
  | 'usb_c'
  | 'cp2102'
  | 'ams1117'
  | 'btn_en'
  | 'btn_boot'
  | 'led_pwr'
  | 'led_gpio2'
  | 'diode_d1'
  | 'q1_transistor'
  | 'q2_transistor'
  | 'smd_cap_1'
  | 'smd_cap_2'
  | 'smd_cap_3'
  | 'smd_cap_4'
  | 'smd_cap_5'
  | 'smd_cap_6'
  | 'smd_cap_7'
  | 'smd_res_1'
  | 'smd_res_2'
  | 'smd_res_3'
  | 'smd_res_4'
  | 'smd_res_5'
  | 'smd_res_6'
  | 'smd_res_7';

export const ALL_ESP32_SUBPART_IDS: Esp32SubpartId[] = [
  'wroom_module',
  'usb_c',
  'cp2102',
  'ams1117',
  'btn_en',
  'btn_boot',
  'led_pwr',
  'led_gpio2',
  'diode_d1',
  'q1_transistor',
  'q2_transistor',
  'smd_cap_1',
  'smd_cap_2',
  'smd_cap_3',
  'smd_cap_4',
  'smd_cap_5',
  'smd_cap_6',
  'smd_cap_7',
  'smd_res_1',
  'smd_res_2',
  'smd_res_3',
  'smd_res_4',
  'smd_res_5',
  'smd_res_6',
  'smd_res_7',
];

export function describeEsp32SubpartCallout(
  subpartId: Esp32SubpartId,
  lang: Language,
): HoverCalloutInfo {
  switch (subpartId) {
    case 'wroom_module':
      return {
        badge: 'RF MODULE · ESP-WROOM-32',
        title: lang === 'th' ? 'ชิปหลัก ESP-WROOM-32 (Wi-Fi/BT)' : 'ESP-WROOM-32 Core + PCB Antenna',
        subtitle:
          lang === 'th'
            ? 'Dual-Core Xtensa LX6 240MHz · RAM 520KB · Flash 4MB · Wi-Fi 2.4GHz & BLE'
            : 'Dual-Core Xtensa LX6 240MHz · 520KB SRAM · 4MB Flash · Wi-Fi 2.4GHz & BLE',
        codeHint: 'Serial.println(millis()); // 240MHz MCU Core',
        accentColor: '#EA580C',
      };
    case 'usb_c':
      return {
        badge: 'CONNECTOR · USB-C 5V',
        title: lang === 'th' ? 'พอร์ต USB-C (ไฟ 5V & อัปโหลด)' : 'USB-C Power (5V) & Programming Port',
        subtitle:
          lang === 'th'
            ? 'รับไฟ 5V เข้าบอร์ดและส่งข้อมูลอนุกรมผ่านชิป CP2102 ไปยัง Serial Monitor'
            : 'Supplies 5V power and carries USB serial data via CP2102 to Serial Monitor',
        codeHint: 'Serial.begin(115200); // USB UART0',
        accentColor: '#0284C7',
      };
    case 'cp2102':
      return {
        badge: 'BRIDGE IC · CP2102 QFN-28',
        title: lang === 'th' ? 'ชิปแปลงสัญญาณ USB-to-UART (CP2102)' : 'CP2102 USB-to-UART Bridge IC',
        subtitle:
          lang === 'th'
            ? 'แปลงสัญญาณ USB เป็น TX/RX (GPIO 1 / GPIO 3) เพื่อแฟลชโปรแกรมและดีบัก'
            : 'Converts USB to UART TX/RX (GPIO 1 / GPIO 3) for flashing & Serial Monitor',
        codeHint: 'Serial.println("Hello from CP2102");',
        accentColor: '#2563EB',
      };
    case 'ams1117':
      return {
        badge: 'REGULATOR · AMS1117-3.3',
        title: lang === 'th' ? 'ตัวแปลงไฟแรงดันคงที่ 5V → 3.3V (AMS1117)' : 'AMS1117-3.3 Voltage Regulator (SOT-223)',
        subtitle:
          lang === 'th'
            ? 'ลดแรงดันจาก USB/VIN 5V ลงเป็น 3.3V (สูงสุด ~800mA) เลี้ยงชิป ESP32 และขา 3V3'
            : 'Steps down 5V USB/VIN to regulated 3.3V (~800mA max) for ESP32 & 3V3 rail',
        codeHint: '// Regulated 3.3V Logic — never apply 5V directly to GPIOs!',
        accentColor: '#D97706',
      };
    case 'btn_en':
      return {
        badge: 'SWITCH · HARDWARE RESET',
        title: lang === 'th' ? 'ปุ่ม EN (รีเซ็ตบอร์ด)' : 'EN Button (Hardware Reset)',
        subtitle:
          lang === 'th'
            ? 'กดเพื่อดึงขา EN ลง GND สั่งรีสตาร์ตการทำงานของ ESP32 ใหม่ตั้งแต่ต้น'
            : 'Pulls CHIP_PU (EN) low to reset and reboot the ESP32 immediately',
        codeHint: '// Hardware reset -> re-runs void setup()',
        accentColor: '#DC2626',
      };
    case 'btn_boot':
      return {
        badge: 'SWITCH · GPIO 0',
        title: lang === 'th' ? 'ปุ่ม BOOT / โหมดแฟลช (GPIO 0)' : 'BOOT / Flash Mode Button (GPIO 0)',
        subtitle:
          lang === 'th'
            ? 'กดค้างตอนเปิดเครื่องเพื่อเข้า Bootloader หรือใช้อ่านเป็นปุ่มอินพุต GPIO 0 ในโค้ดได้'
            : 'Hold on reset to enter flash mode, or read as INPUT_PULLUP on GPIO 0',
        codeHint: 'pinMode(0, INPUT_PULLUP); // digitalRead(0) == LOW',
        accentColor: '#7C3AED',
      };
    case 'led_pwr':
      return {
        badge: 'INDICATOR · 3.3V POWER',
        title: lang === 'th' ? 'ไฟ LED แสดงสถานะไฟเลี้ยงสีแดง (PWR)' : 'Red Power Indicator LED (PWR)',
        subtitle:
          lang === 'th'
            ? 'ติดสว่างตลอดเวลาเมื่อบอร์ดได้รับไฟเลี้ยง 3.3V จาก USB หรือขา VIN'
            : 'Illuminates continuously whenever the 3.3V rail is powered',
        codeHint: '// Hardware power indicator (non-programmable)',
        accentColor: '#EF4444',
      };
    case 'led_gpio2':
      return {
        badge: 'LED · GPIO 2 (LED_BUILTIN)',
        title: lang === 'th' ? 'ไฟ LED สีน้ำเงินบนบอร์ด (GPIO 2)' : 'Onboard User Blue LED (GPIO 2)',
        subtitle:
          lang === 'th'
            ? 'ควบคุมเปิด-ปิดได้จากโค้ดโดยตรงผ่านขา D2 (GPIO 2) หรือ LED_BUILTIN'
            : 'Directly controllable in code via D2 (GPIO 2) or LED_BUILTIN',
        codeHint: 'pinMode(2, OUTPUT); digitalWrite(2, HIGH);',
        accentColor: '#2563EB',
      };
    case 'diode_d1':
      return {
        badge: 'PROTECTION · SCHOTTKY D1',
        title: lang === 'th' ? 'ไดโอดป้องกันไฟย้อน (Schottky D1)' : 'Schottky Reverse-Current Diode (D1)',
        subtitle:
          lang === 'th'
            ? 'ป้องกันกระแสไฟจากขา VIN ไหลย้อนกลับเข้าไปทำอันตรายพอร์ต USB ของคอมพิวเตอร์'
            : 'Prevents 5V external VIN power from back-feeding into your host USB port',
        codeHint: '// Protects host USB port when powered via VIN',
        accentColor: '#0F766E',
      };
    case 'q1_transistor':
      return {
        badge: 'TRANSISTOR · S8050 NPN (Q1)',
        title: lang === 'th' ? 'ทรานซิสเตอร์ Auto-Reset Q1 (SOT-23)' : 'Auto-Reset NPN Transistor Q1 (SOT-23)',
        subtitle:
          lang === 'th'
            ? 'ทำงานคู่กับ Q2 รับสัญญาณ DTR/RTS จาก CP2102 เพื่อดึงขา EN อัตโนมัติตอนอัปโหลดโค้ด'
            : 'Works with Q2 on CP2102 DTR/RTS lines to pulse EN automatically during upload',
        codeHint: '// Auto-program circuit: DTR/RTS -> Q1 -> EN pin',
        accentColor: '#4F46E5',
      };
    case 'q2_transistor':
      return {
        badge: 'TRANSISTOR · S8050 NPN (Q2)',
        title: lang === 'th' ? 'ทรานซิสเตอร์ Auto-Boot Q2 (SOT-23)' : 'Auto-Bootloader NPN Transistor Q2 (SOT-23)',
        subtitle:
          lang === 'th'
            ? 'ดึงขา GPIO 0 (BOOT) ลง LOW อัตโนมัติตอนแฟลชโปรแกรมโดยไม่ต้องกดปุ่ม BOOT เอง'
            : 'Pulls GPIO 0 (BOOT) LOW automatically during flashing without holding BOOT',
        codeHint: '// Auto-program circuit: DTR/RTS -> Q2 -> GPIO 0',
        accentColor: '#4F46E5',
      };
    case 'smd_cap_1':
    case 'smd_cap_2':
    case 'smd_cap_3':
    case 'smd_cap_4':
    case 'smd_cap_5':
    case 'smd_cap_6':
    case 'smd_cap_7': {
      const capMeta: Record<string, { ref: string; val: string; th: string; en: string }> = {
        smd_cap_1: {
          ref: 'C1',
          val: '10µF 0603',
          th: 'ตัวเก็บประจุกรองไฟขาเข้า 5V (Input Filter) ให้ AMS1117-3.3 ทำงานเรียบนิ่ง',
          en: '5V input decoupling capacitor stabilizing the AMS1117-3.3 regulator input',
        },
        smd_cap_2: {
          ref: 'C2',
          val: '22µF 0603',
          th: 'ตัวเก็บประจุกรองไฟขาออก 3.3V ลดแรงดันกระเพื่อม (Ripple) ที่เลี้ยง ESP32',
          en: '3.3V output bulk capacitor filtering voltage ripple for the ESP32 rail',
        },
        smd_cap_3: {
          ref: 'C3',
          val: '0.1µF 0603',
          th: 'ตัวเก็บประจุบายพาส (Bypass) ตัดสัญญาณรบกวนความถี่สูงบริเวณชิป CP2102',
          en: 'High-frequency bypass capacitor filtering noise near the CP2102 USB bridge',
        },
        smd_cap_4: {
          ref: 'C4',
          val: '1µF 0603',
          th: 'ตัวเก็บประจุหน่วงเวลารีเซ็ต (EN RC Delay) ช่วยให้ ESP32 บูตเครื่องเสถียรทุกครั้ง',
          en: 'EN reset-delay capacitor ensuring reliable power-on boot timing for ESP32',
        },
        smd_cap_5: {
          ref: 'C5',
          val: '0.1µF 0603',
          th: 'ตัวเก็บประจุกรองไฟ VDD ของชิป USB-UART ป้องกันการสื่อสาร Serial หลุด',
          en: 'CP2102 VDD decoupling capacitor keeping USB Serial communication noise-free',
        },
        smd_cap_6: {
          ref: 'C6',
          val: '10µF 0603',
          th: 'ตัวเก็บประจุสำรองกระแสไฟ 3.3V ใกล้โมดูล WROOM รองรับช่วงส่งสัญญาณ Wi-Fi พีค',
          en: '3.3V local reservoir capacitor supporting Wi-Fi TX current spikes on WROOM',
        },
        smd_cap_7: {
          ref: 'C7',
          val: '0.1µF 0603',
          th: 'ตัวเก็บประจุกรองสัญญาณรบกวน RF ใกล้ขาไฟเลี้ยงของโมดูล ESP-WROOM-32',
          en: 'RF decoupling capacitor filtering switching noise next to ESP-WROOM-32 power',
        },
      };
      const info = capMeta[subpartId];
      return {
        badge: `CAPACITOR · ${info.ref} (${info.val})`,
        title:
          lang === 'th'
            ? `ตัวเก็บประจุ SMD ${info.ref} (${info.val})`
            : `SMD Ceramic Capacitor ${info.ref} (${info.val})`,
        subtitle: lang === 'th' ? info.th : info.en,
        codeHint: `// Hardware decoupling ${info.ref} (${info.val}) — stabilizes 3.3V/5V rails`,
        accentColor: '#B45309',
      };
    }
    case 'smd_res_1':
    case 'smd_res_2':
    case 'smd_res_3':
    case 'smd_res_4':
    case 'smd_res_5':
    case 'smd_res_6':
    case 'smd_res_7': {
      const resMeta: Record<string, { ref: string; val: string; th: string; en: string }> = {
        smd_res_1: {
          ref: 'R1',
          val: '10kΩ 0603',
          th: 'ตัวต้านทาน Pull-Up ขา EN ดึงไฟ 3.3V ให้ชิป ESP32 เปิดทำงานปกติเมื่อไม่ได้กดปุ่มรีเซ็ต',
          en: '10kΩ pull-up resistor keeping CHIP_PU (EN) HIGH during normal operation',
        },
        smd_res_2: {
          ref: 'R2',
          val: '10kΩ 0603',
          th: 'ตัวต้านทานจำกัดกระแสขา Base ของทรานซิสเตอร์ Q1 ในวงจร Auto-Reset',
          en: '10kΩ base-current resistor driving auto-reset transistor Q1 from CP2102',
        },
        smd_res_3: {
          ref: 'R3',
          val: '10kΩ 0603',
          th: 'ตัวต้านทานจำกัดกระแสขา Base ของทรานซิสเตอร์ Q2 ในวงจร Auto-Bootloader',
          en: '10kΩ base-current resistor driving auto-bootloader transistor Q2',
        },
        smd_res_4: {
          ref: 'R4',
          val: '10kΩ 0603',
          th: 'ตัวต้านทาน Pull-Up ขา GPIO 0 (BOOT) ให้บูตเข้าโปรแกรมปกติแทนโหมดแฟลช',
          en: '10kΩ pull-up on GPIO 0 (BOOT) so ESP32 boots user sketch normally',
        },
        smd_res_5: {
          ref: 'R5',
          val: '1kΩ 0603',
          th: 'ตัวต้านทานจำกัดกระแสไฟ (Current Limiter) สำหรับหลอด LED สีแดง PWR',
          en: '1kΩ current-limiting resistor protecting the red PWR status LED',
        },
        smd_res_6: {
          ref: 'R6',
          val: '1kΩ 0603',
          th: 'ตัวต้านทานจำกัดกระแสไฟ (Current Limiter) สำหรับหลอด LED สีน้ำเงิน GPIO 2',
          en: '1kΩ current-limiting resistor protecting the onboard blue GPIO 2 LED',
        },
        smd_res_7: {
          ref: 'R7',
          val: '5.1kΩ 0603',
          th: 'ตัวต้านทาน USB-C CC Pull-Down (5.1kΩ) บอกหัวชาร์จ USB-C ให้จ่ายไฟ 5V เข้าบอร์ด',
          en: '5.1kΩ USB-C CC pull-down resistor requesting 5V VBUS from USB-C hosts',
        },
      };
      const info = resMeta[subpartId];
      return {
        badge: `RESISTOR · ${info.ref} (${info.val})`,
        title:
          lang === 'th'
            ? `ตัวต้านทาน SMD ${info.ref} (${info.val})`
            : `SMD Chip Resistor ${info.ref} (${info.val})`,
        subtitle: lang === 'th' ? info.th : info.en,
        codeHint: `// Hardware resistor ${info.ref} (${info.val}) — passive board bias/limit`,
        accentColor: '#334155',
      };
    }
  }
}

export function describeEsp32PinCallout(
  pinLabel: string,
  components: PlacedComponent[],
  extraWires: WireConnection[],
  lang: Language,
): HoverCalloutInfo {
  const pin = findPinByLabel(pinLabel);
  const gpio = pin?.gpio ?? null;

  // Find connected component labels for quick wiring visibility (case-insensitive + GND aliases)
  const normLabel = pinLabel.trim().toUpperCase();
  const matchesEspPin = (target: string): boolean => {
    const t = target.trim().toUpperCase();
    if (t === normLabel) return true;
    if ((normLabel === 'GND' || normLabel === 'GND_L' || normLabel === 'GND_R') && t === normLabel) {
      return true;
    }
    return false;
  };
  const connected: string[] = [];
  for (const c of components) {
    for (const [pKey, target] of Object.entries(c.pinMap)) {
      if (target && matchesEspPin(target)) {
        connected.push(`${c.label}.${pKey.toUpperCase()}`);
      }
    }
  }
  for (const w of extraWires) {
    const matchFrom = w.from.kind === 'esp32' && matchesEspPin(w.from.pinLabel);
    const matchTo = w.to.kind === 'esp32' && matchesEspPin(w.to.pinLabel);
    if (matchFrom || matchTo) {
      const other = matchFrom ? w.to : w.from;
      if (other.kind === 'comp') {
        const comp = components.find((c) => c.id === other.compId);
        if (comp) connected.push(`${comp.label}.${other.pinKey}`);
      } else if (other.kind === 'esp32') {
        connected.push(`ESP32.${other.pinLabel}`);
      }
    }
  }

  const caps: string[] = [];
  if (pin?.adc) caps.push(pin.adc);
  if (pin?.touch) caps.push(`Touch ${pin.touch}`);
  if (pin?.notes) caps.push(pin.notes);

  const wireNote =
    connected.length > 0
      ? (lang === 'th' ? `ต่อกับ: ` : `Wired: `) + connected.slice(0, 2).join(', ')
      : caps.join(' · ') || (lang === 'th' ? 'พร้อมต่อสายสัญญาณ' : 'Available pin');

  if (gpio !== null) {
    const isInputOnly = pin?.role === 'input_only';
    const isI2c = gpio === 21 || gpio === 22;
    const isSpi = gpio === 5 || gpio === 18 || gpio === 19 || gpio === 23;
    const codeHint = isInputOnly
      ? `int val = analogRead(${gpio}); // ${pinLabel} Input-only`
      : isI2c
        ? `Wire.begin(21, 22); // ${gpio === 21 ? 'SDA' : 'SCL'} = GPIO ${gpio}`
        : isSpi
          ? `const int SPI_PIN = ${gpio}; // ${pin?.notes ?? pinLabel}`
          : `const int PIN_${pinLabel} = ${gpio}; // GPIO ${gpio}`;

    return {
      badge: `ESP32 PIN · GPIO ${gpio}`,
      title: `${pinLabel} (GPIO ${gpio})`,
      subtitle: wireNote,
      codeHint,
      accentColor: pin?.defaultColor ?? '#0284C7',
    };
  }

  const powerHint =
    pinLabel === '3V3'
      ? '// 3.3V Regulated Power Rail (VCC)'
      : pinLabel === 'VIN'
        ? '// 5V USB / External Power Input'
        : pinLabel === 'EN'
          ? '// Chip Enable / Hardware Reset'
          : '// Common Ground Reference (GND)';

  return {
    badge: pin?.role === 'gnd' ? 'GROUND RAIL' : pin?.role === 'enable' ? 'RESET' : 'POWER RAIL',
    title: `ESP32 · ${pinLabel.replace('_L', ' (L)').replace('_R', ' (R)')}`,
    subtitle: wireNote,
    codeHint: powerHint,
    accentColor: pin?.role === 'gnd' ? '#334155' : '#DC2626',
  };
}

export function describeComponentCallout(
  comp: PlacedComponent,
  components: PlacedComponent[],
  extraWires: WireConnection[],
  lang: Language,
  boardPresent = true,
): HoverCalloutInfo {
  const spec = COMPONENT_CATALOG[comp.type];
  const title = comp.label || (lang === 'th' ? spec.nameTh : spec.nameEn);
  const constPrefix = toConstName(comp.label, comp.type.toUpperCase());

  const g = (pinKey: string) =>
    describeEffectivePin(comp.id, pinKey, components, extraWires, boardPresent).gpio;
  const fmtGpio = (pinKey: string, fallback: string) => {
    const val = g(pinKey);
    return val !== null ? `D${val} (GPIO ${val})` : fallback;
  };
  const notWired = lang === 'th' ? 'ยังไม่ต่อขา GPIO' : 'Not wired to GPIO';

  switch (comp.type) {
    case 'led': {
      const pin = g('anode');
      return {
        badge: 'OUTPUT · LED',
        title,
        subtitle: pin !== null ? `Anode -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `const int ${constPrefix}_PIN = ${pin}; // digitalWrite(${pin}, HIGH);`
            : `// Wire Anode (+) to any GPIO (e.g. D4)`,
        accentColor: comp.color || '#EF4444',
      };
    }
    case 'button': {
      const pin = g('sig');
      return {
        badge: 'INPUT · SWITCH',
        title,
        subtitle: pin !== null ? `Signal -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `const int ${constPrefix}_PIN = ${pin}; // digitalRead(${pin}) == LOW`
            : `// Wire Signal to GPIO + pinMode(pin, INPUT_PULLUP)`,
        accentColor: '#2563EB',
      };
    }
    case 'potentiometer': {
      const pin = g('sig');
      return {
        badge: 'ANALOG · ADC',
        title,
        subtitle: pin !== null ? `Wiper -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `int val = analogRead(${pin}); // 0..4095`
            : `// Wire Wiper to ADC pin (D34, D35, D32, D33)`,
        accentColor: '#D97706',
      };
    }
    case 'dht22': {
      const pin = g('data');
      return {
        badge: 'SENSOR · TEMP/HUM',
        title,
        subtitle: pin !== null ? `DATA -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `DHT dht(${pin}, DHT22); // dht.readTemperature()`
            : `// Wire DATA to GPIO (e.g. D14)`,
        accentColor: '#0EA5E9',
      };
    }
    case 'hcsr04': {
      const trig = g('trig');
      const echo = g('echo');
      return {
        badge: 'SENSOR · ULTRASONIC',
        title,
        subtitle: `TRIG -> ${fmtGpio('trig', '—')} · ECHO -> ${fmtGpio('echo', '—')}`,
        codeHint:
          trig !== null && echo !== null
            ? `const int TRIG = ${trig}, ECHO = ${echo}; // pulseIn(${echo}, HIGH)`
            : `// Wire TRIG (e.g. D5) & ECHO (e.g. D18)`,
        accentColor: '#0284C7',
      };
    }
    case 'servo': {
      const pin = g('sig');
      return {
        badge: 'ACTUATOR · PWM',
        title,
        subtitle: pin !== null ? `Signal -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `Servo myServo; myServo.attach(${pin}); myServo.write(90);`
            : `// Wire Signal to PWM GPIO (e.g. D13)`,
        accentColor: '#EA580C',
      };
    }
    case 'oled': {
      const sda = g('sda');
      const scl = g('scl');
      const ok = sda === 21 && scl === 22;
      return {
        badge: 'DISPLAY · I2C 0x3C',
        title,
        subtitle: ok
          ? 'I2C Ready · SDA->D21 · SCL->D22'
          : `SDA -> ${fmtGpio('sda', '—')} · SCL -> ${fmtGpio('scl', '—')}`,
        codeHint: 'Adafruit_SSD1306 display(128, 64, &Wire, -1);',
        accentColor: '#06B6D4',
      };
    }
    case 'lcd1602': {
      const sda = g('sda');
      const scl = g('scl');
      const ok = sda === 21 && scl === 22;
      return {
        badge: 'DISPLAY · I2C 0x27',
        title,
        subtitle: ok
          ? 'I2C Ready · SDA->D21 · SCL->D22'
          : `SDA -> ${fmtGpio('sda', '—')} · SCL -> ${fmtGpio('scl', '—')}`,
        codeHint: 'LiquidCrystal_I2C lcd(0x27, 16, 2); // lcd.print(...);',
        accentColor: '#16A34A',
      };
    }
    case 'buzzer': {
      const pin = g('sig');
      return {
        badge: 'OUTPUT · AUDIO',
        title,
        subtitle: pin !== null ? `Signal -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `tone(${pin}, 1000, 200); // or digitalWrite(${pin}, HIGH)`
            : `// Wire Signal to GPIO (e.g. D25)`,
        accentColor: '#EA580C',
      };
    }
    case 'neopixel': {
      const pin = g('din');
      return {
        badge: 'OUTPUT · WS2812B',
        title,
        subtitle: pin !== null ? `DIN -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `Adafruit_NeoPixel strip(8, ${pin}, NEO_GRB + NEO_KHZ800);`
            : `// Wire DIN to GPIO (e.g. D26)`,
        accentColor: '#9333EA',
      };
    }
    case 'relay': {
      const pin = g('in');
      return {
        badge: 'ACTUATOR · RELAY',
        title,
        subtitle: pin !== null ? `IN -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `const int RELAY_PIN = ${pin}; // digitalWrite(${pin}, HIGH);`
            : `// Wire IN to GPIO (e.g. D27)`,
        accentColor: '#2563EB',
      };
    }
    case 'ldr': {
      const pin = g('ao');
      return {
        badge: 'SENSOR · LIGHT',
        title,
        subtitle: pin !== null ? `AO -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `int luxRaw = analogRead(${pin}); // 0..4095`
            : `// Wire AO to ADC GPIO (e.g. D35)`,
        accentColor: '#CA8A04',
      };
    }
    case 'pir': {
      const pin = g('out');
      return {
        badge: 'SENSOR · MOTION',
        title,
        subtitle: pin !== null ? `OUT -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `bool motion = digitalRead(${pin}); // HIGH when active`
            : `// Wire OUT to GPIO (e.g. D19)`,
        accentColor: '#DC2626',
      };
    }
    case 'microsd': {
      const cs = g('cs');
      const sck = g('sck');
      const mosi = g('mosi');
      const miso = g('miso');
      return {
        badge: 'STORAGE · SPI',
        title,
        subtitle: `CS->${fmtGpio('cs', '—')} · SCK->${sck ?? '—'} · MOSI->${mosi ?? '—'} · MISO->${miso ?? '—'}`,
        codeHint:
          cs !== null
            ? `SD.begin(${cs}); File f = SD.open("/log.txt", FILE_WRITE);`
            : `// Wire CS (D5), SCK (D18), MOSI (D23), MISO (D19)`,
        accentColor: '#1D4ED8',
      };
    }
    case 'breadboard': {
      const wireCount = extraWires.filter(
        (w) =>
          (w.from.kind === 'comp' && w.from.compId === comp.id) ||
          (w.to.kind === 'comp' && w.to.compId === comp.id),
      ).length;
      return {
        badge: 'PROTOTYPE · 400-PT',
        title,
        subtitle:
          lang === 'th'
            ? `400 จุดเชื่อมต่อจริง · สายที่เสียบอยู่ ${wireCount} เส้น · ชี้ที่รูเพื่อดูแถว/GPIO`
            : `400 live tie-points · ${wireCount} wire(s) plugged · Hover any hole to inspect net`,
        codeHint: '// Rows a-e & f-j bridge signals directly to ESP32 GPIOs',
        accentColor: '#0F766E',
      };
    }
    case 'battery18650': {
      return {
        badge: 'POWER · 3.7V LI-ION',
        title,
        subtitle: lang === 'th' ? 'แหล่งจ่ายไฟ 3.7V (VCC / GND) · จ่ายไฟเข้าบอร์ด' : '3.7V Li-Ion Power Supply (VCC / GND)',
        codeHint: '// Hardware power rail (no code pin required)',
        accentColor: '#059669',
      };
    }
    case 'radar': {
      const pin = g('out');
      return {
        badge: 'SENSOR · 24GHz RADAR',
        title,
        subtitle: pin !== null ? `OUT -> D${pin} (GPIO ${pin})` : notWired,
        codeHint:
          pin !== null
            ? `bool target = digitalRead(${pin}) == HIGH; // mmWave Radar`
            : `// Wire OUT to GPIO (e.g. D32) and stand upright toward props`,
        accentColor: '#D97706',
      };
    }
    case 'water_pump': {
      const directPin = g('in');
      const relayPin = directPin === null ? g('vcc') : null;
      const pin = directPin ?? relayPin;
      return {
        badge: 'ACTUATOR · 5V PUMP',
        title,
        subtitle:
          directPin !== null
            ? `CTRL -> D${directPin} (GPIO ${directPin})`
            : relayPin !== null
              ? `Relay/Driver -> D${relayPin} (GPIO ${relayPin})`
              : notWired,
        codeHint:
          pin !== null
            ? `digitalWrite(${pin}, HIGH); // Start 5V water pump`
            : `// Wire CTRL (IN) to GPIO (e.g. D26) or via Relay NO`,
        accentColor: '#0284C7',
      };
    }
    case 'robot_arm': {
      const base = g('base');
      const grip = g('grip');
      return {
        badge: 'ACTUATOR · 2-DOF ARM',
        title,
        subtitle: `BASE -> ${fmtGpio('base', '—')} · GRIP -> ${fmtGpio('grip', '—')}`,
        codeHint:
          base !== null || grip !== null
            ? `armBase.attach(${base ?? 13}); armGrip.attach(${grip ?? 12});`
            : `// Wire BASE (D13) & GRIP (D12) to PWM GPIOs`,
        accentColor: '#EA580C',
      };
    }
    case 'prop_box': {
      return {
        badge: lang === 'th' ? 'วัตถุจำลอง · TEST CUBE' : 'TEST PROP · CUBE',
        title,
        subtitle:
          lang === 'th'
            ? 'ลากไปวางหน้า Ultrasonic / Radar แนวตั้งเพื่อวัดระยะจริงแบบเรียลไทม์'
            : 'Drag in front of upright Ultrasonic / Radar sensors for live 3D readings',
        codeHint: '// 3D Test Obstacle — interacts with HC-SR04, Radar & PIR',
        accentColor: '#EA580C',
      };
    }
    case 'prop_car': {
      return {
        badge: lang === 'th' ? 'วัตถุจำลอง · TEST ROVER' : 'TEST PROP · ROVER',
        title,
        subtitle:
          lang === 'th'
            ? 'รถจำลอง 4 ล้อ — ลากเข้าใกล้เซนเซอร์เรดาร์หรืออัลตราโซนิกเพื่อจำลองรถวิ่งผ่าน'
            : '4-wheel rover prop — drag past Radar or Ultrasonic sensors to trigger detection',
        codeHint: '// 3D Test Rover — triggers HC-SR04, Radar & PIR live',
        accentColor: '#2563EB',
      };
    }
    case 'prop_water_tank': {
      return {
        badge: lang === 'th' ? 'วัตถุจำลอง · WATER TANK' : 'TEST PROP · TANK',
        title,
        subtitle:
          lang === 'th'
            ? 'ถังน้ำอะคริลิกใส — ระดับน้ำจะเพิ่มขึ้นจริงเมื่อสั่งเปิดปั๊มน้ำ 5V'
            : 'Transparent acrylic tank — water level fills visibly when 5V Water Pump runs',
        codeHint: '// Fills automatically when a wired Water Pump is HIGH',
        accentColor: '#0284C7',
      };
    }
    case 'rpi_5':
    case 'rpi_4b':
    case 'rpi_zero2w': {
      return {
        badge: 'LINUX SBC · RASPBERRY PI',
        title,
        subtitle:
          lang === 'th'
            ? '40-Pin GPIO · รองรับ I2C (GPIO2/3) & UART (GPIO14/15) ต่อสื่อสารกับ ESP32 ได้'
            : '40-Pin GPIO · I2C (GPIO2/3) & UART (GPIO14/15) bridgeable to ESP32',
        codeHint: 'from gpiozero import LED; led = LED(17); led.on()',
        accentColor: '#C2185B',
      };
    }
    case 'rpi_pico_w': {
      return {
        badge: 'MCU · RP2040 WI-FI',
        title,
        subtitle:
          lang === 'th'
            ? 'Dual-Core ARM Cortex-M0+ · MicroPython / C++ · 3.3V Logic'
            : 'Dual-Core ARM Cortex-M0+ · MicroPython / C++ · 3.3V Logic',
        codeHint: 'from machine import Pin; Pin("LED", Pin.OUT).value(1)',
        accentColor: '#059669',
      };
    }
    case 'arduino_uno':
    case 'arduino_mega':
    case 'arduino_nano': {
      return {
        badge: 'MCU · ARDUINO AVR 5V',
        title,
        subtitle:
          lang === 'th'
            ? 'บอร์ด Arduino ตระกูล AVR · ต่อ I2C/UART/GPIO ร่วมกับโมดูลและบอร์ดอื่นได้'
            : 'Classic AVR 5V Arduino board · Wire I2C, UART, or digital pins freely',
        codeHint: 'pinMode(LED_BUILTIN, OUTPUT); digitalWrite(LED_BUILTIN, HIGH);',
        accentColor: '#0F766E',
      };
    }
    case 'esp32_s3':
    case 'esp32_c3':
    case 'esp32_c6':
    case 'esp32_cam':
    case 'esp8266_nodemcu':
    case 'wemos_d1_mini':
    case 'xiao_esp32c3':
    case 'teensy_41': {
      const spec = COMPONENT_CATALOG[comp.type];
      return {
        badge: `MCU · ${(spec.specTag ?? comp.type).toUpperCase()}`,
        title,
        subtitle: lang === 'th' ? spec.descTh : spec.descEn,
        codeHint:
          comp.type === 'esp32_cam'
            ? '#include "esp_camera.h" // OV2640 2MP Wi-Fi Stream'
            : comp.type === 'teensy_41'
              ? 'Serial.println("Teensy 4.1 600MHz Ready");'
              : 'Wire.begin(); Serial.begin(115200);',
        accentColor: '#EA580C',
      };
    }
    case 'cad_glb': {
      const asset = getGlbAssetById(comp.cadAssetId);
      const dims = asset
        ? `${asset.footprintMm.width}×${asset.footprintMm.length}×${asset.footprintMm.height}mm`
        : 'CAD 3D';
      return {
        badge: asset ? `KICAD 3D · ${asset.category.toUpperCase()} · ${dims}` : 'KICAD 3D CAD',
        title: asset ? (lang === 'th' ? asset.nameTh : asset.nameEn) : title,
        subtitle: asset
          ? lang === 'th'
            ? `${asset.descTh}`
            : `${asset.descEn}`
          : lang === 'th'
            ? 'โมเดล 3D CAD ขนาดจริงจากคลัง KiCad GLB'
            : 'Real-scale KiCad 3D CAD model',
        codeHint: asset
          ? `// KiCad CAD: ${asset.label} (${asset.meshNodeCount} nodes · ${asset.license})`
          : '// KiCad 3D CAD Component',
        accentColor: asset?.isBoard ? '#15803D' : '#0284C7',
      };
    }
    case 'stm32_bluepill': {
      return {
        badge: 'MCU · STM32 ARM 72MHz',
        title,
        subtitle:
          lang === 'th'
            ? 'STM32F103C8T6 Cortex-M3 · ไฟบนบอร์ด PC13 · I2C PB7/PB6 · UART PA9/PA10'
            : 'STM32F103C8T6 Cortex-M3 · Onboard LED PC13 · I2C PB7/PB6',
        codeHint: 'pinMode(PC13, OUTPUT); digitalWrite(PC13, LOW);',
        accentColor: '#2563EB',
      };
    }
    case 'microbit_v2': {
      return {
        badge: 'STEM MCU · BBC MICRO:BIT V2',
        title,
        subtitle:
          lang === 'th'
            ? 'จอ LED 5×5 + ปุ่ม A/B + ขั้วปากจระเข้ 0/1/2/3V/GND'
            : '5×5 LED matrix + A/B buttons + gold alligator edge rings 0/1/2/3V/GND',
        codeHint: 'from microbit import *; display.show(Image.HEART)',
        accentColor: '#7C3AED',
      };
    }
    case 'mosfet_driver': {
      const sig = g('sig');
      return {
        badge: 'DRIVER · IRLZ44N MOSFET',
        title,
        subtitle:
          sig !== null
            ? `SIG (Gate) -> D${sig} (GPIO ${sig}) · เชื่อม LOAD ไปยังปั๊ม/มอเตอร์`
            : notWired,
        codeHint:
          sig !== null
            ? `digitalWrite(${sig}, HIGH); // เปิด Gate MOSFET ขับปั๊ม/มอเตอร์`
            : `// ต่อ SIG เข้า GPIO และต่อ LOAD เข้าขั้วควบคุมโหลด`,
        accentColor: '#EA580C',
      };
    }
    case 'npn_transistor': {
      const base = g('base');
      return {
        badge: 'SWITCH · 2N2222 NPN BJT',
        title,
        subtitle:
          base !== null
            ? `BASE -> D${base} (GPIO ${base}) · Collector ขับโหลดกระแสต่ำ-กลาง`
            : notWired,
        codeHint:
          base !== null
            ? `digitalWrite(${base}, HIGH); // อิ่มตัวขา Base ขับโหลด`
            : `// ต่อ BASE เข้า GPIO และ Collector เข้าโหลด`,
        accentColor: '#2563EB',
      };
    }
    case 'motor_driver': {
      const ena = g('ena');
      const in1 = g('in1');
      const in2 = g('in2');
      return {
        badge: 'DRIVER · L298N H-BRIDGE',
        title,
        subtitle: `ENA->${fmtGpio('ena', '—')} · IN1->${fmtGpio('in1', '—')} · IN2->${fmtGpio('in2', '—')}`,
        codeHint:
          in1 !== null || ena !== null
            ? `digitalWrite(${in1 ?? 26}, HIGH); analogWrite(${ena ?? 25}, 220);`
            : `// ต่อ ENA (D25), IN1 (D26), IN2 (D27) และต่อ OUT A เข้ามอเตอร์/ปั๊ม`,
        accentColor: '#DC2626',
      };
    }
    case 'water_level_sensor': {
      const ao = g('ao');
      const d = g('do');
      return {
        badge: 'SENSOR · WATER LEVEL LM393',
        title,
        subtitle: `AO->${fmtGpio('ao', '—')} · DO->${fmtGpio('do', '—')}`,
        codeHint:
          ao !== null
            ? `int lvlPct = map(analogRead(${ao}), 0, 4095, 0, 100);`
            : d !== null
              ? `bool highWater = digitalRead(${d}) == HIGH;`
              : `// ต่อ AO เข้า D34 (ADC) เพื่ออ่านระดับน้ำในถังแบบเรียลไทม์`,
        accentColor: '#0284C7',
      };
    }
    case 'soil_moisture': {
      const ao = g('ao');
      return {
        badge: 'SENSOR · CAPACITIVE SOIL',
        title,
        subtitle: ao !== null ? `AOUT -> D${ao} (GPIO ${ao})` : notWired,
        codeHint:
          ao !== null
            ? `int raw = analogRead(${ao}); // ค่าต่ำ = ดินชื้น`
            : `// ต่อ AOUT เข้าขา ADC เช่น D34`,
        accentColor: '#16A34A',
      };
    }
    case 'ina219': {
      const sda = g('sda');
      const scl = g('scl');
      return {
        badge: 'SENSOR · INA219 I2C POWER',
        title,
        subtitle: `SDA->${sda ?? '—'} · SCL->${scl ?? '—'} (I2C 0x40)`,
        codeHint: `float busV = ina219.getBusVoltage_V(); float mA = ina219.getCurrent_mA();`,
        accentColor: '#0284C7',
      };
    }
    case 'solar_panel': {
      const sense = g('sense');
      return {
        badge: 'SOLAR · 6V PV CELL',
        title,
        subtitle:
          sense !== null
            ? `VSENSE -> D${sense} (GPIO ${sense}) · V+ จ่ายไฟ 6V`
            : lang === 'th'
              ? 'แผงโซลาร์เซลล์ 6V · ต่อ V+ เข้า TP4056 IN+ และ VSENSE เข้า ADC'
              : '6V PV cell · wire V+ to TP4056 IN+ and VSENSE to ADC',
        codeHint:
          sense !== null
            ? `int sunAdc = analogRead(${sense}); // แรงดันแสงแดดโซลาร์เซลล์`
            : `// ต่อ VSENSE (D35) เพื่ออ่านความเข้มแสงแดดจริง`,
        accentColor: '#0F766E',
      };
    }
    case 'tp4056_charger': {
      return {
        badge: 'POWER · TP4056 CHARGER',
        title,
        subtitle:
          lang === 'th'
            ? 'โมดูลชาร์จ Li-Ion 1A (DW01A) · รับไฟ 5V/Solar -> แบต 18650 -> ESP32'
            : '1A Li-Ion charger + protection · Solar/USB IN+ -> Battery B+ -> OUT+',
        codeHint: '// Hardware charger & battery protection (no GPIO required)',
        accentColor: '#0284C7',
      };
    }
    case 'buck_converter': {
      return {
        badge: 'POWER · LM2596 5V BUCK',
        title,
        subtitle:
          lang === 'th'
            ? 'โมดูลลดแรงดัน DC-DC 3A จ่าย 5V เสถียรให้เซอร์โวและมอเตอร์'
            : '3A Step-Down DC-DC regulator supplying clean 5V to motors/servos',
        codeHint: '// Hardware 5V step-down power regulator (no GPIO required)',
        accentColor: '#2563EB',
      };
    }
    case 'boost_converter': {
      return {
        badge: 'POWER · MT3608 5V BOOST',
        title,
        subtitle:
          lang === 'th'
            ? 'โมดูลเพิ่มแรงดัน 3.7V → 5V 2A จาก TP4056/18650 เพื่อเลี้ยง ESP32 VIN และเซอร์โว'
            : '2A Step-Up DC-DC boost converter (3.7V Li-Ion → regulated 5V rail)',
        codeHint: '// Hardware 3.7V -> 5V step-up power stage (no GPIO required)',
        accentColor: '#1D4ED8',
      };
    }
    case 'dc_power_12v': {
      return {
        badge: 'POWER · 12V 2A DC PSU',
        title,
        subtitle:
          lang === 'th'
            ? 'แหล่งจ่ายไฟหลัก 12V DC ต่อเข้า Buck Converter LM2596 หรือบอร์ดขับมอเตอร์ L298N'
            : '12V 2A regulated DC power source feeding Buck regulators & motor drivers',
        codeHint: '// 12V DC supply brick (wire +12V to LM2596 IN+ or L298N 12V)',
        accentColor: '#D97706',
      };
    }
    case 'level_shifter': {
      const lv1 = g('lv1');
      return {
        badge: 'LOGIC · BSS138 3.3V↔5V',
        title,
        subtitle:
          lv1 !== null
            ? `แปลงสัญญาณ 5V ↔ 3.3V ช่อง 1 เชื่อมกับ D${lv1} (ป้องกันขา ESP32)`
            : lang === 'th'
              ? 'แปลงระดับสัญญาณสองทิศทาง 5V ↔ 3.3V ป้องกันขา GPIO จากเซนเซอร์ 5V'
              : 'Bi-directional 5V <-> 3.3V MOSFET level shifter protecting ESP32 GPIOs',
        codeHint:
          lv1 !== null
            ? `// 5V sensor signal safely level-shifted to 3.3V GPIO ${lv1}`
            : '// Wire 5V signal -> HV1, LV1 -> ESP32 GPIO, HV->VIN, LV->3V3',
        accentColor: '#B91C1C',
      };
    }
    case 'capacitor_module': {
      return {
        badge: 'PROTECT · 470µF + 1N5819',
        title,
        subtitle:
          lang === 'th'
            ? 'คาปาซิเตอร์กรองไฟกระชาก 470µF และไดโอดกันไฟย้อน ป้องกัน ESP32 รีเซ็ตขณะปั๊ม/มอเตอร์ทำงาน'
            : '470µF decoupling capacitor + 1N5819 Schottky flyback diode for inductive loads',
        codeHint: '// Hardware brownout & back-EMF suppression stage (no GPIO required)',
        accentColor: '#0F766E',
      };
    }
    case 'dc_fan': {
      const directPin = g('in');
      const relayPin = directPin === null ? g('vcc') : null;
      const pin = directPin ?? relayPin;
      return {
        badge: 'ACTUATOR · 40MM DC FAN',
        title,
        subtitle:
          directPin !== null
            ? `DRIVE -> D${directPin} (GPIO ${directPin}) · สั่งเปิด/ปิดหรือควบคุมความเร็วรอบ PWM`
            : relayPin !== null
              ? `Relay/Driver -> D${relayPin} (GPIO ${relayPin}) · สวิตช์ไฟเลี้ยงพัดลม 5V`
              : lang === 'th'
                ? 'พัดลม Brushless 5V · ต่อผ่านรีเลย์ ทรานซิสเตอร์ 2N2222 หรือ MOSFET'
                : '5V 40mm cooling fan · drive via Relay, 2N2222 NPN, or IRLZ44N MOSFET',
        codeHint:
          pin !== null
            ? `digitalWrite(${pin}, HIGH); // เปิดพัดลมระบายความร้อน`
            : '// Wire DRIVE to Relay NO, NPN/MOSFET OUT, or PWM pin',
        accentColor: '#EA580C',
      };
    }
    case 'mq2_gas': {
      const ao = g('ao');
      const doPin = g('do');
      return {
        badge: 'SENSOR · MQ-2 GAS/SMOKE',
        title,
        subtitle:
          ao !== null
            ? `AO -> D${ao} (ADC)${doPin !== null ? ` · DO -> D${doPin}` : ''}`
            : lang === 'th'
              ? 'เซนเซอร์ตรวจจับแก๊สไวไฟ/ควัน · ต่อ AO เข้าขา ADC (เช่น D32)'
              : 'Combustible gas & smoke detector · wire AO to ADC pin (e.g. D32)',
        codeHint:
          ao !== null
            ? `int gasVal = analogRead(${ao}); // อ่านค่าความเข้มข้นแก๊ส/ควัน`
            : '// Wire AO to ESP32 ADC pin (D32-D39) to read smoke/LPG level',
        accentColor: '#1D4ED8',
      };
    }
  }
}

export function describeComponentPinCallout(
  comp: PlacedComponent,
  pinKey: string,
  components: PlacedComponent[],
  extraWires: WireConnection[],
  lang: Language,
  boardPresent = true,
): HoverCalloutInfo {
  const spec = COMPONENT_CATALOG[comp.type];
  const keyLower = pinKey.toLowerCase();
  const netlist = buildCircuitNetlist(boardPresent, components, extraWires);
  const anyMcu = getConnectedAnyMcuPin(netlist, comp.id, pinKey);
  const resolvedGpio =
    anyMcu?.gpio ?? resolveEffectiveGpio(comp.id, pinKey, components, extraWires, boardPresent);

  if (comp.type === 'breadboard') {
    const socket = findBreadboardSocket(pinKey);
    const label = socket?.label ?? pinKey;
    const bus = socket?.busGroup ?? 'tie-strip';
    const isRail = bus.startsWith('rail_');
    const netId = socket ? netlist.nodeToNetId.get(`comp:${comp.id}:${socket.key}`) : undefined;
    const net = netId !== undefined ? netlist.nets[netId] : undefined;
    const busPeers: string[] = [];
    if (net) {
      for (const node of net.nodes) {
        if (node.startsWith('esp:')) {
          busPeers.push(`ESP32.${node.slice(4)}`);
        } else if (node.startsWith('comp:')) {
          const parts = node.split(':');
          const cId = parts[1];
          const pk = parts.slice(2).join(':');
          if (cId === comp.id) continue;
          const peerComp = components.find((c) => c.id === cId);
          if (peerComp) busPeers.push(`${peerComp.label}.${pk}`);
        }
      }
    }
    const netText =
      resolvedGpio !== null
        ? lang === 'th'
          ? `เชื่อมต่อกับ ${anyMcu?.boardLabel ?? 'MCU'} ${anyMcu?.pinLabel ?? `D${resolvedGpio}`} (GPIO ${resolvedGpio}) ผ่านแถว ${bus}`
          : `Connected to ${anyMcu?.boardLabel ?? 'MCU'} ${anyMcu?.pinLabel ?? `D${resolvedGpio}`} (GPIO ${resolvedGpio}) via ${bus}`
        : busPeers.length > 0
          ? lang === 'th'
            ? `เชื่อมต่อกับ ${busPeers.slice(0, 3).join(', ')} (${bus})`
            : `Connected to ${busPeers.slice(0, 3).join(', ')} (${bus})`
          : isRail
            ? lang === 'th'
              ? `รางจ่ายไฟ ${bus.includes('pos') ? '(+)' : '(-)'} เชื่อมถึงกันทั้งแถบ`
              : `Power rail ${bus.includes('pos') ? '(+)' : '(-)'} — continuous bus`
            : lang === 'th'
              ? `แถวเชื่อมต่อ 5 รู (${bus}) · ยังไม่ต่อสาย`
              : `5-hole tie strip (${bus}) · Unconnected`;

    const codeHint =
      resolvedGpio !== null
        ? `// Net GPIO ${resolvedGpio} -> digitalWrite(${resolvedGpio}, HIGH);`
        : busPeers.length > 0
          ? `// Shared net (${busPeers.slice(0, 2).join(' <-> ')})`
          : isRail
            ? bus.includes('pos')
              ? '// + Power Rail (3V3 / 5V)'
              : '// - Ground Rail (GND)'
            : `// Plug wire from MCU GPIO to ${label} to bridge signal`;

    return {
      badge: `BREADBOARD · ${pinKey.toUpperCase()}`,
      title: `${comp.label} · ${label}`,
      subtitle: netText,
      codeHint,
      accentColor:
        resolvedGpio !== null || busPeers.length > 0
          ? '#EA580C'
          : isRail
            ? bus.includes('pos')
              ? '#DC2626'
              : '#2563EB'
            : '#0F766E',
    };
  }

  const pinDefs = getComponentPinDefs(comp);
  const pinDef = pinDefs.find((p) => p.key.toLowerCase() === keyLower);
  const directEntry = Object.entries(comp.pinMap).find(
    ([k, v]) => Boolean(v) && k.toLowerCase() === keyLower,
  );
  const directTarget = boardPresent ? directEntry?.[1] : undefined;
  const pinLabel = pinDef?.label ?? pinKey.toUpperCase();
  const extraPeers = extraWires
    .filter(
      (w) =>
        (w.from.kind === 'comp' &&
          w.from.compId === comp.id &&
          w.from.pinKey.toLowerCase() === keyLower) ||
        (w.to.kind === 'comp' &&
          w.to.compId === comp.id &&
          w.to.pinKey.toLowerCase() === keyLower),
    )
    .map((w) => {
      const peer =
        w.from.kind === 'comp' &&
        w.from.compId === comp.id &&
        w.from.pinKey.toLowerCase() === keyLower
          ? w.to
          : w.from;
      if (peer.kind === 'esp32') return `ESP32 · ${peer.pinLabel}`;
      const pc = components.find((c) => c.id === peer.compId);
      return `${pc?.label ?? peer.compId} · ${peer.pinKey}`;
    });

  // Also check if this pin shares an electrical net via breadboard/pass-through with other components
  const ownMcuGpio = spec.category === 'mcu' ? extractBoardPinGpio(comp.type, pinDef?.key ?? pinKey) : null;

  let subtitle: string;
  let codeHint: string;
  if (extraPeers.length > 0 || directTarget) {
    const targets = [directTarget ? `ESP32 · ${directTarget}` : null, ...extraPeers]
      .filter(Boolean)
      .slice(0, 3)
      .join(', ');
    if (resolvedGpio !== null && spec.category !== 'mcu') {
      subtitle =
        lang === 'th'
          ? `ต่อกับ ${targets} (GPIO ${resolvedGpio})`
          : `Wired to ${targets} (GPIO ${resolvedGpio})`;
      codeHint = `const int ${toConstName(comp.label, comp.type.toUpperCase())}_${pinKey.toUpperCase()} = ${resolvedGpio};`;
    } else if (ownMcuGpio !== null) {
      subtitle =
        lang === 'th'
          ? `GPIO ${ownMcuGpio} · ต่อกับ ${targets}`
          : `GPIO ${ownMcuGpio} · Wired to ${targets}`;
      codeHint = `const int PIN_${pinLabel.replace(/[^A-Za-z0-9_]/g, '')} = ${ownMcuGpio};`;
    } else {
      subtitle = lang === 'th' ? `เชื่อมต่อกับ ${targets}` : `Wired to ${targets}`;
      codeHint = `// Connected (${targets})`;
    }
  } else if (resolvedGpio !== null) {
    const mcuName = anyMcu?.boardLabel ?? 'ESP32';
    const mcuPin = anyMcu?.pinLabel ?? `D${resolvedGpio}`;
    subtitle =
      lang === 'th'
        ? `ต่อถึง ${mcuName} ${mcuPin} (GPIO ${resolvedGpio})`
        : `Wired to ${mcuName} ${mcuPin} (GPIO ${resolvedGpio})`;
    codeHint = `const int ${toConstName(comp.label, comp.type.toUpperCase())}_${pinKey.toUpperCase()} = ${resolvedGpio};`;
  } else if (anyMcu) {
    subtitle =
      lang === 'th'
        ? `ต่อถึง ${anyMcu.boardLabel} · ${anyMcu.pinLabel}`
        : `Wired to ${anyMcu.boardLabel} · ${anyMcu.pinLabel}`;
    codeHint = `// Connected to ${anyMcu.boardLabel} ${anyMcu.pinLabel}`;
  } else if (ownMcuGpio !== null) {
    subtitle =
      lang === 'th'
        ? `ขา GPIO ${ownMcuGpio} · พร้อมต่อสายสัญญาณ`
        : `GPIO ${ownMcuGpio} · Available pin`;
    codeHint = `const int PIN_${pinLabel.replace(/[^A-Za-z0-9_]/g, '')} = ${ownMcuGpio};`;
  } else {
    subtitle =
      lang === 'th'
        ? `ยังไม่ต่อสาย (แนะนำ: ${pinDef?.defaultGpio ?? 'GPIO'})`
        : `Unwired (suggested: ${pinDef?.defaultGpio ?? 'GPIO'})`;
    codeHint =
      pinDef?.kind === 'gnd'
        ? '// Connect to MCU GND'
        : pinDef?.kind === 'power3v3' || pinDef?.kind === 'power5v'
          ? `// Connect to MCU ${pinDef.kind === 'power5v' ? '5V / VIN' : '3V3'}`
          : `// Connect ${pinLabel} to an MCU GPIO pin`;
  }

  return {
    badge: `${comp.label.toUpperCase()} · PIN`,
    title: `${comp.label} · ${pinLabel}`,
    subtitle,
    codeHint,
    accentColor:
      resolvedGpio !== null || anyMcu !== null || Boolean(directTarget) || extraPeers.length > 0
        ? '#EA580C'
        : '#0284C7',
  };
}

export function describeWireCallout(
  from: WireEndpointRef,
  to: WireEndpointRef,
  components: PlacedComponent[],
  extraWires: WireConnection[],
  lang: Language,
  boardPresent = true,
): HoverCalloutInfo {
  const fmtEndpoint = (ep: WireEndpointRef): string => {
    if (ep.kind === 'esp32') return `ESP32.${ep.pinLabel}`;
    const c = components.find((item) => item.id === ep.compId);
    return `${c?.label ?? ep.compId}.${ep.pinKey}`;
  };

  let gpio: number | null = null;
  if (from.kind === 'esp32') {
    gpio = findPinByLabel(from.pinLabel)?.gpio ?? null;
  } else if (to.kind === 'esp32') {
    gpio = findPinByLabel(to.pinLabel)?.gpio ?? null;
  } else {
    const cFrom = components.find((c) => c.id === from.compId);
    const cTo = components.find((c) => c.id === to.compId);
    if (cFrom && COMPONENT_CATALOG[cFrom.type]?.category === 'mcu') {
      gpio = extractBoardPinGpio(cFrom.type, from.pinKey);
    }
    if (gpio === null && cTo && COMPONENT_CATALOG[cTo.type]?.category === 'mcu') {
      gpio = extractBoardPinGpio(cTo.type, to.pinKey);
    }
    if (gpio === null) {
      const netlist = buildCircuitNetlist(boardPresent, components, extraWires);
      gpio =
        getConnectedAnyMcuPin(netlist, from.compId, from.pinKey)?.gpio ??
        getConnectedAnyMcuPin(netlist, to.compId, to.pinKey)?.gpio ??
        null;
    }
  }

  const netLabel = (() => {
    const netlist = buildCircuitNetlist(boardPresent, components, extraWires);
    const nid =
      from.kind === 'comp'
        ? netlist.nodeToNetId.get(`comp:${from.compId}:${from.pinKey}`)
        : netlist.nodeToNetId.get(`esp:${from.pinLabel}`);
    const net = nid !== undefined ? netlist.nets[nid] : undefined;
    if (net?.isGround) return 'GND (0V)';
    if (net?.isPowered) return net.voltageHint === '3.3V' ? '3.3V Power' : '5V / Power';
    return null;
  })();

  return {
    badge: lang === 'th' ? 'สายไฟ JUMPER' : 'JUMPER WIRE',
    title: `${fmtEndpoint(from)} ↔ ${fmtEndpoint(to)}`,
    subtitle:
      gpio !== null
        ? lang === 'th'
          ? `เชื่อมต่อสัญญาณ · GPIO ${gpio}`
          : `Connected Signal Net · GPIO ${gpio}`
        : netLabel
          ? lang === 'th'
            ? `เชื่อมต่อรางไฟ · ${netLabel}`
            : `Connected Power Rail · ${netLabel}`
          : lang === 'th'
            ? 'เชื่อมต่อแล้ว (คลิกเลือกหรือกด Delete เพื่อลบ)'
            : 'Connected jumper (click to select or Delete)',
    codeHint:
      gpio !== null
        ? `// GPIO ${gpio} signal path`
        : netLabel
          ? `// ${netLabel} bus`
          : '// Signal / Power / Tie-strip bridge',
    accentColor: '#EA580C',
  };
}

export interface ComponentQuickSnippet {
  compId: string;
  label: string;
  type: ComponentType;
  wiredSummary: string;
  isWired: boolean;
  varDecl: string;
  snippet: string;
}

export function buildComponentQuickSnippet(
  comp: PlacedComponent,
  components: PlacedComponent[],
  extraWires: WireConnection[],
): ComponentQuickSnippet {
  const g = (k: string) => resolveEffectiveGpio(comp.id, k, components, extraWires);
  const idVar = toConstName(comp.label, comp.type.toUpperCase());

  switch (comp.type) {
    case 'led': {
      const p = g('anode');
      const pin = p ?? 4;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int ${idVar}_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin})\nconst int ${idVar}_PIN = ${pin};\n// In setup(): pinMode(${idVar}_PIN, OUTPUT);\n// In loop():  digitalWrite(${idVar}_PIN, HIGH); delay(500); digitalWrite(${idVar}_PIN, LOW);`,
      };
    }
    case 'button': {
      const p = g('sig');
      const pin = p ?? 15;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int ${idVar}_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin})\nconst int ${idVar}_PIN = ${pin};\n// In setup(): pinMode(${idVar}_PIN, INPUT_PULLUP);\n// In loop():  if (digitalRead(${idVar}_PIN) == LOW) { Serial.println("Pressed!"); }`,
      };
    }
    case 'potentiometer': {
      const p = g('sig');
      const pin = p ?? 34;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int ${idVar}_PIN = ${pin};`,
        snippet: `// ${comp.label} (ADC GPIO ${pin})\nconst int ${idVar}_PIN = ${pin};\n// In loop(): int pot = analogRead(${idVar}_PIN); Serial.println(pot);`,
      };
    }
    case 'dht22': {
      const p = g('data');
      const pin = p ?? 14;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `DHT dht(${pin}, DHT22);`,
        snippet: `// ${comp.label} (GPIO ${pin})\nDHT dht(${pin}, DHT22);\n// In setup(): dht.begin();\n// In loop():  float t = dht.readTemperature(); float h = dht.readHumidity();`,
      };
    }
    case 'hcsr04': {
      const trig = g('trig');
      const echo = g('echo');
      const tPin = trig ?? 5;
      const ePin = echo ?? 18;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: trig !== null && echo !== null ? `D${trig}/D${echo}` : 'unwired',
        isWired: trig !== null && echo !== null,
        varDecl: `const int TRIG_PIN = ${tPin}, ECHO_PIN = ${ePin};`,
        snippet: `// ${comp.label} (TRIG D${tPin}, ECHO D${ePin})\nconst int TRIG_PIN = ${tPin};\nconst int ECHO_PIN = ${ePin};\n// In loop(): long dur = pulseIn(ECHO_PIN, HIGH); float cm = dur / 58.2;`,
      };
    }
    case 'servo': {
      const p = g('sig');
      const pin = p ?? 13;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `Servo myServo; // pin ${pin}`,
        snippet: `// ${comp.label} (GPIO ${pin})\nServo myServo;\n// In setup(): myServo.attach(${pin});\n// In loop():  myServo.write(90);`,
      };
    }
    case 'oled': {
      const ok = g('sda') === 21 && g('scl') === 22;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: ok ? 'I2C D21/22' : 'check I2C',
        isWired: ok,
        varDecl: 'Adafruit_SSD1306 display(128, 64, &Wire, -1);',
        snippet: `// ${comp.label} (I2C SDA=21, SCL=22)\nAdafruit_SSD1306 display(128, 64, &Wire, -1);\n// In loop(): display.clearDisplay(); display.setCursor(0, 0); display.println("ESP32 OK"); display.display();`,
      };
    }
    case 'lcd1602': {
      const ok = g('sda') === 21 && g('scl') === 22;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: ok ? 'I2C D21/22' : 'check I2C',
        isWired: ok,
        varDecl: 'LiquidCrystal_I2C lcd(0x27, 16, 2);',
        snippet: `// ${comp.label} (I2C SDA=21, SCL=22)\nLiquidCrystal_I2C lcd(0x27, 16, 2);\n// In setup(): lcd.init(); lcd.backlight();\n// In loop():  lcd.setCursor(0, 0); lcd.print("Hello ESP32!");`,
      };
    }
    case 'buzzer': {
      const p = g('sig');
      const pin = p ?? 25;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int BUZZER_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin})\nconst int BUZZER_PIN = ${pin};\n// In loop(): tone(BUZZER_PIN, 1000, 200); delay(500);`,
      };
    }
    case 'neopixel': {
      const p = g('din');
      const pin = p ?? 26;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `Adafruit_NeoPixel strip(8, ${pin}, NEO_GRB + NEO_KHZ800);`,
        snippet: `// ${comp.label} (GPIO ${pin})\nAdafruit_NeoPixel strip(8, ${pin}, NEO_GRB + NEO_KHZ800);\n// In loop(): strip.setPixelColor(0, strip.Color(255, 80, 0)); strip.show();`,
      };
    }
    case 'relay': {
      const p = g('in');
      const pin = p ?? 27;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int RELAY_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin})\nconst int RELAY_PIN = ${pin};\n// In setup(): pinMode(RELAY_PIN, OUTPUT);\n// In loop():  digitalWrite(RELAY_PIN, HIGH);`,
      };
    }
    case 'ldr': {
      const p = g('ao');
      const pin = p ?? 35;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int LDR_PIN = ${pin};`,
        snippet: `// ${comp.label} (ADC GPIO ${pin})\nconst int LDR_PIN = ${pin};\n// In loop(): int light = analogRead(LDR_PIN); Serial.println(light);`,
      };
    }
    case 'pir': {
      const p = g('out');
      const pin = p ?? 19;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int PIR_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin})\nconst int PIR_PIN = ${pin};\n// In setup(): pinMode(PIR_PIN, INPUT);\n// In loop():  if (digitalRead(PIR_PIN) == HIGH) { Serial.println("Motion!"); }`,
      };
    }
    case 'microsd': {
      const cs = g('cs');
      const csPin = cs ?? 5;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: cs !== null ? `CS D${cs}` : 'unwired',
        isWired: cs !== null,
        varDecl: `SD.begin(${csPin});`,
        snippet: `// ${comp.label} (SPI CS=D${csPin})\n// In setup(): if (SD.begin(${csPin})) { File f = SD.open("/log.txt", FILE_WRITE); f.println("Boot OK"); f.close(); }`,
      };
    }
    case 'breadboard': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: '400-pt',
        isWired: true,
        varDecl: '// Breadboard 400pt tie-strip bridge',
        snippet: '// Breadboard 400pt bridges ESP32 GPIOs to any plugged component on the same row (a-e or f-j).',
      };
    }
    case 'battery18650': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: '3.7V',
        isWired: true,
        varDecl: '// 18650 3.7V Power Supply',
        snippet: '// 18650 Li-Ion Battery supplies 3.7V power via VCC/GND.',
      };
    }
    case 'radar': {
      const p = g('out');
      const pin = p ?? 32;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int RADAR_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin})\nconst int RADAR_PIN = ${pin};\n// In setup(): pinMode(RADAR_PIN, INPUT);\n// In loop():  if (digitalRead(RADAR_PIN) == HIGH) { Serial.println("Radar Target!"); }`,
      };
    }
    case 'water_pump': {
      const p = g('in');
      const rp = p === null ? g('vcc') : null;
      const resolved = p ?? rp;
      const pin = resolved ?? 26;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : rp !== null ? `Relay D${rp}` : 'unwired',
        isWired: resolved !== null,
        varDecl: `const int PUMP_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin}${rp !== null ? ' via Relay' : ''})\nconst int PUMP_PIN = ${pin};\n// In setup(): pinMode(PUMP_PIN, OUTPUT);\n// In loop():  digitalWrite(PUMP_PIN, HIGH);`,
      };
    }
    case 'robot_arm': {
      const b = g('base');
      const gr = g('grip');
      const bPin = b ?? 13;
      const gPin = gr ?? 12;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: b !== null || gr !== null ? `D${b ?? '—'}/D${gr ?? '—'}` : 'unwired',
        isWired: b !== null || gr !== null,
        varDecl: `Servo armBase, armGrip; // D${bPin}, D${gPin}`,
        snippet: `// ${comp.label} (BASE D${bPin}, GRIP D${gPin})\nServo armBase;\nServo armGrip;\n// In setup(): armBase.attach(${bPin}); armGrip.attach(${gPin});\n// In loop():  armBase.write(120); armGrip.write(30);`,
      };
    }
    case 'prop_box':
    case 'prop_car':
    case 'prop_water_tank': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: '3D Prop',
        isWired: true,
        varDecl: `// 3D Test Prop: ${comp.label}`,
        snippet: `// ${comp.label} interacts physically with 3D Ultrasonic, Radar, and Water Pump modules.`,
      };
    }
    case 'rpi_5':
    case 'rpi_4b':
    case 'rpi_zero2w':
    case 'rpi_pico_w':
    case 'arduino_uno':
    case 'arduino_mega':
    case 'arduino_nano':
    case 'esp32_s3':
    case 'esp32_c3':
    case 'esp32_c6':
    case 'esp32_cam':
    case 'esp8266_nodemcu':
    case 'wemos_d1_mini':
    case 'xiao_esp32c3':
    case 'teensy_41':
    case 'stm32_bluepill':
    case 'microbit_v2': {
      const wiredCount = Object.values(comp.pinMap).filter(Boolean).length;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: wiredCount > 0 ? `${wiredCount} pins` : 'MCU Board',
        isWired: wiredCount > 0,
        varDecl: `// Board: ${comp.label} (${COMPONENT_CATALOG[comp.type].specTag ?? 'MCU'})`,
        snippet: `// ${comp.label} — connect UART (TX/RX) or I2C (SDA/SCL) to exchange data with ESP32.\nSerial2.begin(115200, SERIAL_8N1, 16, 17);`,
      };
    }
    case 'cad_glb': {
      const asset = getGlbAssetById(comp.cadAssetId);
      const wiredCount = Object.values(comp.pinMap).filter(Boolean).length;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: wiredCount > 0 ? `${wiredCount} pins` : asset?.category.toUpperCase() ?? 'CAD 3D',
        isWired: wiredCount > 0,
        varDecl: `// KiCad 3D CAD: ${asset?.label ?? comp.label}`,
        snippet: `// ${asset?.label ?? comp.label} (${asset ? `${asset.footprintMm.width}×${asset.footprintMm.length}×${asset.footprintMm.height}mm` : '3D CAD'})`,
      };
    }
    case 'mosfet_driver': {
      const p = g('sig');
      const pin = p ?? 26;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int MOSFET_GATE_PIN = ${pin};`,
        snippet: `// ${comp.label} (Gate D${pin})\nconst int MOSFET_GATE_PIN = ${pin};\n// In setup(): pinMode(MOSFET_GATE_PIN, OUTPUT);\n// In loop():  digitalWrite(MOSFET_GATE_PIN, HIGH); // Drive load`,
      };
    }
    case 'npn_transistor': {
      const p = g('base');
      const pin = p ?? 25;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int NPN_BASE_PIN = ${pin};`,
        snippet: `// ${comp.label} (Base D${pin})\nconst int NPN_BASE_PIN = ${pin};\n// In setup(): pinMode(NPN_BASE_PIN, OUTPUT);\n// In loop():  digitalWrite(NPN_BASE_PIN, HIGH);`,
      };
    }
    case 'motor_driver': {
      const ena = g('ena');
      const in1 = g('in1');
      const ePin = ena ?? 25;
      const i1Pin = in1 ?? 26;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: in1 !== null ? `D${in1}` : 'unwired',
        isWired: in1 !== null || ena !== null,
        varDecl: `const int L298N_ENA = ${ePin}, L298N_IN1 = ${i1Pin};`,
        snippet: `// ${comp.label} (ENA D${ePin}, IN1 D${i1Pin})\nconst int L298N_ENA = ${ePin};\nconst int L298N_IN1 = ${i1Pin};\n// In loop(): digitalWrite(L298N_IN1, HIGH); analogWrite(L298N_ENA, 220);`,
      };
    }
    case 'water_level_sensor': {
      const p = g('ao');
      const pin = p ?? 34;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int WATER_LVL_PIN = ${pin};`,
        snippet: `// ${comp.label} (AO D${pin})\nconst int WATER_LVL_PIN = ${pin};\n// In loop(): int lvlPct = map(analogRead(WATER_LVL_PIN), 0, 4095, 0, 100);`,
      };
    }
    case 'soil_moisture': {
      const p = g('ao');
      const pin = p ?? 34;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : 'unwired',
        isWired: p !== null,
        varDecl: `const int SOIL_PIN = ${pin};`,
        snippet: `// ${comp.label} (AOUT D${pin})\nconst int SOIL_PIN = ${pin};\n// In loop(): int soilAdc = analogRead(SOIL_PIN);`,
      };
    }
    case 'ina219': {
      const ok = g('sda') === 21 && g('scl') === 22;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: ok ? 'I2C D21/22' : 'check I2C',
        isWired: ok,
        varDecl: 'Adafruit_INA219 ina219;',
        snippet: `// ${comp.label} (I2C SDA=21, SCL=22)\nAdafruit_INA219 ina219;\n// In setup(): ina219.begin();\n// In loop():  float v = ina219.getBusVoltage_V(); float ma = ina219.getCurrent_mA();`,
      };
    }
    case 'solar_panel': {
      const p = g('sense');
      const pin = p ?? 35;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : '6V PV',
        isWired: p !== null,
        varDecl: `const int SOLAR_SENSE_PIN = ${pin};`,
        snippet: `// ${comp.label} (VSENSE D${pin})\nconst int SOLAR_SENSE_PIN = ${pin};\n// In loop(): int solarAdc = analogRead(SOLAR_SENSE_PIN);`,
      };
    }
    case 'tp4056_charger': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: 'Charger',
        isWired: true,
        varDecl: '// TP4056 1A Li-Ion Charger + DW01A Protection',
        snippet: '// TP4056 handles solar/USB battery charging in hardware.',
      };
    }
    case 'buck_converter': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: '5V Reg',
        isWired: true,
        varDecl: '// LM2596 5V 3A Step-Down Buck Converter',
        snippet: '// LM2596 supplies regulated 5V in hardware.',
      };
    }
    case 'boost_converter': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: '3.7→5V',
        isWired: true,
        varDecl: '// MT3608 5V 2A Step-Up Boost Converter',
        snippet: '// MT3608 boosts 3.7V Li-Ion output to regulated 5V in hardware.',
      };
    }
    case 'dc_power_12v': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: '12V PSU',
        isWired: true,
        varDecl: '// 12V 2A Regulated DC Power Supply',
        snippet: '// 12V DC supply powers Buck converter & motor driver rails in hardware.',
      };
    }
    case 'level_shifter': {
      const lv1 = g('lv1');
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: lv1 !== null ? `3.3V↔5V D${lv1}` : '3.3V↔5V',
        isWired: lv1 !== null,
        varDecl: '// BSS138 4-Ch Bi-Directional 3.3V <-> 5V Level Shifter',
        snippet: '// Hardware BSS138 MOSFETs shift 5V sensor logic safely to 3.3V ESP32 GPIOs.',
      };
    }
    case 'capacitor_module': {
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: '470µF+Diode',
        isWired: true,
        varDecl: '// 470uF Bulk Decoupling Cap + 1N5819 Flyback Diode',
        snippet: '// Hardware power-rail decoupling & flyback surge suppression.',
      };
    }
    case 'dc_fan': {
      const p = g('in');
      const rp = p === null ? g('vcc') : null;
      const resolved = p ?? rp;
      const pin = resolved ?? 26;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: p !== null ? `D${p}` : rp !== null ? `Relay D${rp}` : 'unwired',
        isWired: resolved !== null,
        varDecl: `const int FAN_PIN = ${pin};`,
        snippet: `// ${comp.label} (GPIO ${pin}${rp !== null ? ' via Relay' : ''})\nconst int FAN_PIN = ${pin};\n// In setup(): pinMode(FAN_PIN, OUTPUT);\n// In loop():  digitalWrite(FAN_PIN, HIGH); // or analogWrite(FAN_PIN, 180);`,
      };
    }
    case 'mq2_gas': {
      const ao = g('ao');
      const pin = ao ?? 32;
      return {
        compId: comp.id,
        label: comp.label,
        type: comp.type,
        wiredSummary: ao !== null ? `D${ao}` : 'unwired',
        isWired: ao !== null,
        varDecl: `const int MQ2_AO_PIN = ${pin};`,
        snippet: `// ${comp.label} (ADC D${pin})\nconst int MQ2_AO_PIN = ${pin};\n// In loop(): int gasAdc = analogRead(MQ2_AO_PIN);`,
      };
    }
  }
}

export { ESP32_PINS };
