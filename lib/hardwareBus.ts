import { solveCircuitMna } from './circuitMna';
import {
  auditCircuitWiring,
  buildCircuitNetlist,
  checkComponentPower,
  CircuitNetlist,
  getBoardGpioProfile,
  getConnectedEsp32Gpio,
  getPrimaryStandaloneMcu,
  WiringAuditWarning,
} from './circuitNetlist';
import type { HalSimConfigInput } from './cppHalCompiler';
import type {
  BoardPose,
  ElectricalTelemetry,
  EnvironmentInputs,
  PinRuntimeState,
  PlacedComponent,
  WireConnection,
} from './types';

export interface HardwareBusSnapshot {
  netlist: CircuitNetlist;
  wiringAudit: WiringAuditWarning[];
  hardwareWarnings: string[];
  electrical: ElectricalTelemetry;
  i2cAckAddrs: number[];
}

export interface EvaluateHardwareBusInput {
  boardPresent?: boolean;
  boardPose?: BoardPose;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  pins: Record<number, PinRuntimeState>;
  envInputs: EnvironmentInputs;
  wireSdaPin?: number;
  wireSclPin?: number;
  prevBurnedIds?: Set<string>;
  netlist?: CircuitNetlist;
}

/**
 * Shared Circuit Netlist & Hardware Bus evaluated identically across all 4 simulation engines:
 *   1. Arduino Fast TS (simulatorEngine.ts)
 *   2. C++ Real g++ HAL (cppTraceRuntime.ts + /compile-cpp)
 *   3. MicroPython (micropythonRuntime.ts)
 *   4. RISC-V ESP32-C3 (riscvC3Emulator.ts)
 */
export function evaluateHardwareBus(input: EvaluateHardwareBusInput): HardwareBusSnapshot {
  const boardPresent = input.boardPresent ?? true;
  const primaryStandaloneMcu = getPrimaryStandaloneMcu(boardPresent, input.components);
  const defaultProfile = getBoardGpioProfile(primaryStandaloneMcu?.type ?? 'esp32_devkit_v1');
  const wireSdaPin = input.wireSdaPin ?? defaultProfile.defaultSda;
  const wireSclPin = input.wireSclPin ?? defaultProfile.defaultScl;

  const netlist =
    input.netlist ?? buildCircuitNetlist(boardPresent, input.components, input.extraWires, input.boardPose);
  const wiringAudit = auditCircuitWiring(netlist);

  const electrical = solveCircuitMna({
    boardPresent,
    boardPose: input.boardPose,
    components: input.components,
    extraWires: input.extraWires,
    pins: input.pins,
    envInputs: input.envInputs,
    wireSdaPin,
    wireSclPin,
    prevBurnedIds: input.prevBurnedIds,
  });

  // Harmonize MNA component power status with netlist power rails (breadboard, DC-DC converters, relays)
  for (const comp of input.components) {
    const netPower = checkComponentPower(netlist, comp.id);
    const mnaComp = electrical.components[comp.id];
    if (mnaComp && netPower.powered && mnaComp.unpowered && !electrical.shortCircuit) {
      mnaComp.unpowered = false;
      mnaComp.missingGnd = !netPower.hasGnd;
    }
  }

  // Merge I2C ACK addresses from both MNA bus checks and netlist wiring
  const ackSet = new Set<number>();
  for (const dev of electrical.i2cDevices) {
    if (dev.ack) ackSet.add(dev.addr);
  }
  for (const comp of input.components) {
    if (comp.type !== 'lcd1602' && comp.type !== 'oled' && comp.type !== 'ina219') continue;
    const pwr = checkComponentPower(netlist, comp.id);
    if (!pwr.powered) continue;
    const sdaGpio = getConnectedEsp32Gpio(netlist, comp.id, 'sda');
    const sclGpio = getConnectedEsp32Gpio(netlist, comp.id, 'scl');
    if (sdaGpio === wireSdaPin && sclGpio === wireSclPin) {
      const addr = comp.type === 'lcd1602' ? 0x27 : comp.type === 'oled' ? 0x3c : 0x40;
      ackSet.add(addr);
      const existing = electrical.i2cDevices.find((d) => d.compId === comp.id);
      if (existing && !existing.ack) {
        existing.ack = true;
        existing.reason = undefined;
      }
    }
  }

  const warningSet = new Set<string>();
  const hardwareWarnings: string[] = [];
  for (const w of wiringAudit) {
    if (!warningSet.has(w.messageEn)) {
      warningSet.add(w.messageEn);
      hardwareWarnings.push(w.messageEn);
    }
  }
  if (electrical.faultMessage && !warningSet.has(electrical.faultMessage)) {
    warningSet.add(electrical.faultMessage);
    hardwareWarnings.push(electrical.faultMessage);
  }
  for (const st of Object.values(electrical.components)) {
    if (st.warning && !warningSet.has(st.warning)) {
      warningSet.add(st.warning);
      hardwareWarnings.push(st.warning);
    }
  }

  return {
    netlist,
    wiringAudit,
    hardwareWarnings,
    electrical,
    i2cAckAddrs: Array.from(ackSet).sort((a, b) => a - b),
  };
}

/**
 * Projects the live shared Hardware Bus & Environment Inputs into the exact HalSimConfigInput
 * JSON payload consumed by both Studio `/api/compile-cpp` and External Docker `/compile-cpp`.
 */
export function buildHalSimConfigFromBus(input: {
  boardPresent?: boolean;
  boardPose?: BoardPose;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  envInputs: EnvironmentInputs;
  pins?: Record<number, PinRuntimeState>;
  wireSdaPin?: number;
  wireSclPin?: number;
}): HalSimConfigInput {
  const pins = input.pins ?? {};
  const bus = evaluateHardwareBus({
    boardPresent: input.boardPresent ?? true,
    boardPose: input.boardPose,
    components: input.components,
    extraWires: input.extraWires,
    pins,
    envInputs: input.envInputs,
    wireSdaPin: input.wireSdaPin ?? 21,
    wireSclPin: input.wireSclPin ?? 22,
  });

  const analogValues = new Array<number>(48).fill(0);
  const digitalValues = new Array<number>(48).fill(0);

  // Seed analog readings from MNA nodal voltages first
  for (let g = 0; g < 48; g++) {
    const v = bus.electrical.nodeVoltages[`GPIO${g}`];
    if (typeof v === 'number' && Number.isFinite(v)) {
      analogValues[g] = Math.max(0, Math.min(4095, Math.round((v / 3.3) * 4095)));
      digitalValues[g] = v >= 1.65 ? 1 : 0;
    }
  }

  // Project wired interactive sensors & inputs via the shared Circuit Netlist
  for (const comp of input.components) {
    if (comp.type === 'button') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'a');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        const pressed = Boolean(input.envInputs.buttonStates[comp.id]);
        // Standard ESP32 INPUT_PULLUP button pulls LOW (0) when pressed, HIGH (1) when released
        digitalValues[gpio] = pressed ? 0 : 1;
        analogValues[gpio] = pressed ? 0 : 4095;
      }
    } else if (comp.type === 'potentiometer') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'wiper');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        const raw = input.envInputs.potValues[comp.id] ?? 2048;
        analogValues[gpio] = Math.max(0, Math.min(4095, Math.round(raw)));
        digitalValues[gpio] = analogValues[gpio] >= 2048 ? 1 : 0;
      }
    } else if (comp.type === 'ldr') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'ao') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        const lux = Math.max(0, Math.min(1000, input.envInputs.lightLux));
        analogValues[gpio] = Math.round((lux / 1000) * 4095);
        digitalValues[gpio] = lux >= 500 ? 1 : 0;
      }
    } else if (comp.type === 'soil_moisture') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'ao') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        const pct = Math.max(0, Math.min(100, input.envInputs.soilMoisturePct ?? 42));
        analogValues[gpio] = Math.round(((100 - pct) / 100) * 4095);
      }
    } else if (comp.type === 'mq2_gas') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'ao') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        const ppm = Math.max(0, Math.min(2000, input.envInputs.gasPpm ?? 180));
        analogValues[gpio] = Math.round((ppm / 2000) * 4095);
      }
    } else if (comp.type === 'water_level_sensor') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'ao');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        const pct = Math.max(0, Math.min(100, input.envInputs.waterLevelPct ?? 25));
        analogValues[gpio] = Math.round((pct / 100) * 4095);
      }
    } else if (comp.type === 'pir') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'out') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        digitalValues[gpio] = input.envInputs.motionDetected ? 1 : 0;
      }
    } else if (comp.type === 'radar') {
      const gpio = getConnectedEsp32Gpio(bus.netlist, comp.id, 'out') ?? getConnectedEsp32Gpio(bus.netlist, comp.id, 'sig');
      if (gpio !== null && gpio >= 0 && gpio < 48) {
        digitalValues[gpio] = input.envInputs.radarDetected ? 1 : 0;
      }
    }
  }

  return {
    temperatureC: input.envInputs.temperatureC,
    humidityPct: input.envInputs.humidityPct,
    distanceCm: input.envInputs.distanceCm,
    lightLux: input.envInputs.lightLux,
    i2cAckAddrs: bus.i2cAckAddrs,
    analogValues,
    digitalValues,
  };
}
