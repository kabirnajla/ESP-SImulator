import { COMPONENT_CATALOG, extractGpioNumber, getComponentPinDefs } from './esp32Pinout';
import { extractBoardPinGpio, getPrimaryStandaloneMcu } from './circuitNetlist';
import { resolveAllDirectMatedConnections } from './pinMatingPhysics';
import {
  BoardPose,
  ComponentElectricalState,
  ElectricalTelemetry,
  EnvironmentInputs,
  I2cDeviceStatus,
  PinRuntimeState,
  PlacedComponent,
  WireConnection,
  WireEndpointRef,
} from './types';

// ---------------------------------------------------------------------------
// Modified Nodal Analysis (MNA) DC Electrical Solver for ESP32 + Workbench
// Solves nodal voltages (V) and branch currents (mA) via G*x = z (Gaussian
// elimination with partial pivoting), plus short-circuit / 5V->GPIO protection,
// common-GND verification, LED >25mA overcurrent/burn physics, Ohm's-law
// voltage dividers (LDR / Potentiometer / Resistors), and I2C bus topology.
// ---------------------------------------------------------------------------

class UnionFind {
  private parent = new Map<string, string>();

  find(x: string): string {
    const initial = this.parent.get(x);
    if (initial === undefined) {
      this.parent.set(x, x);
      return x;
    }
    let cur: string = initial;
    while (true) {
      const p = this.parent.get(cur);
      if (p === undefined || cur === p) break;
      this.parent.set(cur, this.parent.get(p) ?? p);
      cur = p;
    }
    this.parent.set(x, cur);
    return cur;
  }

  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    // Prefer canonical ESP rails as root for stable readable net IDs
    const rank = (k: string) => {
      if (k === 'ESP:GND') return 0;
      if (k === 'ESP:3V3') return 1;
      if (k === 'ESP:VIN') return 2;
      if (k.startsWith('ESP:GPIO')) return 3;
      if (k.startsWith('PSU:')) return 4;
      return 5;
    };
    if (rank(ra) <= rank(rb)) {
      this.parent.set(rb, ra);
    } else {
      this.parent.set(ra, rb);
    }
  }
}

export function normalizeEspPinKey(pinLabel: string): string | null {
  if (!pinLabel) return null;
  const upper = pinLabel.trim().toUpperCase();
  if (upper === 'GND' || upper === 'GND_L' || upper === 'GND_R' || upper === 'AGND') {
    return 'ESP:GND';
  }
  if (upper === '3V3' || upper === '3.3V' || upper === 'VCC_3V3') {
    return 'ESP:3V3';
  }
  if (upper === 'VIN' || upper === '5V' || upper === 'VBUS') {
    return 'ESP:VIN';
  }
  if (upper === 'EN') return 'ESP:EN';
  const gpio = extractGpioNumber(pinLabel);
  if (gpio !== null) return `ESP:GPIO${gpio}`;
  return null;
}

export function endpointToNodeKey(ep: WireEndpointRef): string {
  if (ep.kind === 'esp32') {
    return normalizeEspPinKey(ep.pinLabel) ?? `ESP:RAW:${ep.pinLabel}`;
  }
  return `COMP:${ep.compId}:${ep.pinKey}`;
}

export function parseResistanceFromLabel(comp: PlacedComponent): number | null {
  if (typeof comp.resistanceOhm === 'number' && Number.isFinite(comp.resistanceOhm) && comp.resistanceOhm > 0) {
    return comp.resistanceOhm;
  }
  const text = `${comp.label} ${comp.cadAssetId ?? ''}`;
  const m = /(\d+(?:\.\d+)?)\s*(k|K|M|m)?\s*(?:Ω|ohm|OHM)/i.exec(text);
  if (m) {
    const base = parseFloat(m[1]);
    const mult = m[2]?.toLowerCase() === 'k' ? 1000 : m[2] === 'M' ? 1_000_000 : 1;
    if (Number.isFinite(base) && base > 0) return base * mult;
  }
  if (comp.type === 'cad_glb' && comp.cadAssetId?.startsWith('r-')) {
    return 220;
  }
  return null;
}

export function isResistorPart(comp: PlacedComponent): boolean {
  return comp.type === 'cad_glb' && Boolean(comp.cadAssetId?.startsWith('r-'));
}

export function isLedPart(comp: PlacedComponent): boolean {
  return (
    comp.type === 'led' ||
    (comp.type === 'cad_glb' && Boolean(comp.cadAssetId?.startsWith('led-')))
  );
}

/**
 * Dense Gaussian elimination with partial pivoting for MNA system A * x = b.
 * Returns solution vector x, or zeros if singular.
 */
export function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  if (n === 0) return [];
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-12) continue;
    if (pivotRow !== col) {
      const tmp = M[col];
      M[col] = M[pivotRow];
      M[pivotRow] = tmp;
    }
    const pivot = M[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / pivot;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r][n];
    for (let c = r + 1; c < n; c++) {
      sum -= M[r][c] * x[c];
    }
    const diag = M[r][r];
    x[r] = Math.abs(diag) > 1e-12 ? sum / diag : 0;
  }
  return x;
}

interface TwoTerminalBranch {
  kind: 'resistor' | 'diode_led' | 'load' | 'wire_switch';
  compId?: string;
  netA: string;
  netB: string;
  resistanceOhm: number;
  forwardDropV?: number;
}

interface VoltageSource {
  id: string;
  netPos: string;
  netNeg: string;
  voltageV: number;
  seriesResistanceOhm: number;
}

export interface SolveCircuitInput {
  boardPresent?: boolean;
  boardPose?: BoardPose;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  pins: Record<number, PinRuntimeState>;
  envInputs: EnvironmentInputs;
  wireSdaPin?: number;
  wireSclPin?: number;
  prevBurnedIds?: Set<string>;
}

const DEFAULT_I2C_ADDR: Record<string, number> = {
  lcd1602: 0x27,
  oled: 0x3c,
  ina219: 0x40,
  'adafruit-ssd1306': 0x3c,
  'lcd1602-visual': 0x27,
};

export function getComponentI2cAddress(comp: PlacedComponent): number | null {
  if (comp.type === 'lcd1602') return 0x27;
  if (comp.type === 'oled') return 0x3c;
  if (comp.type === 'ina219') return 0x40;
  if (comp.type === 'cad_glb' && comp.cadAssetId && comp.cadAssetId in DEFAULT_I2C_ADDR) {
    return DEFAULT_I2C_ADDR[comp.cadAssetId];
  }
  return null;
}

export function solveCircuitMna(input: SolveCircuitInput): ElectricalTelemetry {
  const {
    boardPresent = true,
    boardPose,
    components,
    extraWires,
    pins,
    envInputs,
    wireSdaPin = 21,
    wireSclPin = 22,
    prevBurnedIds,
  } = input;

  const uf = new UnionFind();
  uf.find('ESP:GND');
  uf.find('ESP:3V3');
  uf.find('ESP:VIN');

  const primaryStandaloneMcu = getPrimaryStandaloneMcu(boardPresent, components);

  // 1. Breadboard internal conductive tie-strips (rows a..e, f..j, +/- rails) & MCU internal planes
  for (const c of components) {
    if (c.type === 'breadboard') {
      const busRep = new Map<string, string>();
      for (const p of COMPONENT_CATALOG.breadboard.pins) {
        const k = `COMP:${c.id}:${p.key}`;
        uf.find(k);
        if (!p.busGroup) continue;
        const first = busRep.get(p.busGroup);
        if (!first) busRep.set(p.busGroup, k);
        else uf.union(first, k);
      }
      continue;
    }

    if (COMPONENT_CATALOG[c.type]?.category === 'mcu') {
      const pinDefs = getComponentPinDefs(c);
      const isPrimary = primaryStandaloneMcu?.id === c.id;
      const gndKeys: string[] = [];
      const v33Keys: string[] = [];
      const v5Keys: string[] = [];
      for (const p of pinDefs) {
        const k = `COMP:${c.id}:${p.key}`;
        uf.find(k);
        if (p.kind === 'gnd') {
          gndKeys.push(k);
          if (isPrimary) uf.union('ESP:GND', k);
        } else if (p.kind === 'power3v3') {
          v33Keys.push(k);
          if (isPrimary) uf.union('ESP:3V3', k);
        } else if (p.kind === 'power5v') {
          v5Keys.push(k);
          if (isPrimary) uf.union('ESP:VIN', k);
        }
        if (isPrimary) {
          const g = extractBoardPinGpio(c.type, p.key);
          if (g !== null) {
            uf.union(`ESP:GPIO${g}`, k);
          }
        }
      }
      for (let i = 1; i < gndKeys.length; i++) uf.union(gndKeys[0], gndKeys[i]);
      for (let i = 1; i < v33Keys.length; i++) uf.union(v33Keys[0], v33Keys[i]);
      for (let i = 1; i < v5Keys.length; i++) uf.union(v5Keys[0], v5Keys[i]);
    }
  }

  // 2. Wire connections from comp.pinMap & extraWires
  if (boardPresent) {
    for (const c of components) {
      for (const [pinKey, targetLabel] of Object.entries(c.pinMap)) {
        if (!targetLabel) continue;
        const espKey = normalizeEspPinKey(targetLabel);
        if (espKey) {
          uf.union(`COMP:${c.id}:${pinKey}`, espKey);
        }
      }
    }
  }
  for (const w of extraWires) {
    if (!boardPresent && (w.from.kind === 'esp32' || w.to.kind === 'esp32')) continue;
    uf.union(endpointToNodeKey(w.from), endpointToNodeKey(w.to));
  }

  // 2b. Physically seated direct pin-to-socket matings (male pins inserted >= 2.8mm into female sockets)
  const directMating = resolveAllDirectMatedConnections(boardPose, boardPresent, components);
  for (const conn of directMating.connections) {
    if (!boardPresent && (conn.from.kind === 'esp32' || conn.to.kind === 'esp32')) continue;
    uf.union(endpointToNodeKey(conn.from), endpointToNodeKey(conn.to));
  }

  const gndNet = uf.find('ESP:GND');
  const v33Net = uf.find('ESP:3V3');
  const v5Net = uf.find('ESP:VIN');

  // 3. Detect hard short-circuits and 5V/12V overvoltage into 3.3V GPIOs
  let shortCircuit = v33Net === gndNet || v5Net === gndNet;
  let faultMessage: string | null = null;
  if (shortCircuit) {
    faultMessage = 'SHORT CIRCUIT: Power rail (5V/3V3) shorted directly to GND — board power cut!';
  }

  // External power rails (12V PSU)
  const v12Nets = new Set<string>();
  for (const c of components) {
    if (c.type === 'dc_power_12v') {
      const posNet = uf.find(`COMP:${c.id}:vcc`);
      const negNet = uf.find(`COMP:${c.id}:gnd`);
      v12Nets.add(posNet);
      if (posNet === negNet || posNet === gndNet) {
        shortCircuit = true;
        faultMessage = 'SHORT CIRCUIT: 12V PSU shorted directly to GND — board power cut!';
      }
    }
  }

  const candidateGpios = new Set<number>();
  for (const gpioStr of Object.keys(pins)) {
    const n = Number(gpioStr);
    if (Number.isFinite(n)) candidateGpios.add(n);
  }
  for (const c of components) {
    for (const target of Object.values(c.pinMap)) {
      const n = extractGpioNumber(target);
      if (n !== null) candidateGpios.add(n);
    }
  }
  for (const w of extraWires) {
    if (w.from.kind === 'esp32') {
      const n = extractGpioNumber(w.from.pinLabel);
      if (n !== null) candidateGpios.add(n);
    } else if (primaryStandaloneMcu && w.from.compId === primaryStandaloneMcu.id) {
      const n = extractBoardPinGpio(primaryStandaloneMcu.type, w.from.pinKey);
      if (n !== null) candidateGpios.add(n);
    }
    if (w.to.kind === 'esp32') {
      const n = extractGpioNumber(w.to.pinLabel);
      if (n !== null) candidateGpios.add(n);
    } else if (primaryStandaloneMcu && w.to.compId === primaryStandaloneMcu.id) {
      const n = extractBoardPinGpio(primaryStandaloneMcu.type, w.to.pinKey);
      if (n !== null) candidateGpios.add(n);
    }
  }
  for (const conn of directMating.connections) {
    if (conn.from.kind === 'esp32') {
      const n = extractGpioNumber(conn.from.pinLabel);
      if (n !== null) candidateGpios.add(n);
    } else if (primaryStandaloneMcu && conn.from.compId === primaryStandaloneMcu.id) {
      const n = extractBoardPinGpio(primaryStandaloneMcu.type, conn.from.pinKey);
      if (n !== null) candidateGpios.add(n);
    }
    if (conn.to.kind === 'esp32') {
      const n = extractGpioNumber(conn.to.pinLabel);
      if (n !== null) candidateGpios.add(n);
    } else if (primaryStandaloneMcu && conn.to.compId === primaryStandaloneMcu.id) {
      const n = extractBoardPinGpio(primaryStandaloneMcu.type, conn.to.pinKey);
      if (n !== null) candidateGpios.add(n);
    }
  }

  const overvoltageGpio: number[] = [];
  for (const gpio of candidateGpios) {
    const gNet = uf.find(`ESP:GPIO${gpio}`);
    if (gNet === v5Net || v12Nets.has(gNet)) {
      overvoltageGpio.push(gpio);
    }
  }
  if (overvoltageGpio.length > 0 && !faultMessage) {
    shortCircuit = true;
    faultMessage = `OVERVOLTAGE FAULT: 5V/12V fed directly into 3.3V GPIO${overvoltageGpio[0]} — use BSS138 level shifter!`;
  }

  // Check if any placed resistor creates a <10 Ohm direct dead short across 5V/3V3->GND
  const branches: TwoTerminalBranch[] = [];
  const resistors = components.filter(isResistorPart);
  for (const r of resistors) {
    const ohm = Math.max(0.5, parseResistanceFromLabel(r) ?? 220);
    const netA = uf.find(`COMP:${r.id}:p1`);
    const netB = uf.find(`COMP:${r.id}:p2`);
    if (
      ohm < 10 &&
      ((netA === v5Net && netB === gndNet) ||
        (netB === v5Net && netA === gndNet) ||
        (netA === v33Net && netB === gndNet) ||
        (netB === v33Net && netA === gndNet))
    ) {
      shortCircuit = true;
      faultMessage = `SHORT CIRCUIT: Low-resistance path (${ohm}Ω) across power rail to GND!`;
    }
    branches.push({
      kind: 'resistor',
      compId: r.id,
      netA,
      netB,
      resistanceOhm: ohm,
    });
  }

  const boardPowered = !shortCircuit;

  // 4. Build MNA Voltage Sources (3V3, VIN 5V, active GPIO OUTPUT/PWM, Potentiometer & LDR Ohm's-law dividers)
  const sources: VoltageSource[] = [];
  if (boardPowered) {
    sources.push({ id: 'src_3v3', netPos: v33Net, netNeg: gndNet, voltageV: 3.3, seriesResistanceOhm: 0.08 });
    sources.push({ id: 'src_5v', netPos: v5Net, netNeg: gndNet, voltageV: 5.0, seriesResistanceOhm: 0.1 });

    for (const p of Object.values(pins)) {
      if (p.mode === 'OUTPUT' || p.mode === 'PWM') {
        const gNet = uf.find(`ESP:GPIO${p.gpio}`);
        if (gNet === gndNet) {
          // GPIO output driven HIGH directly into GND shorts the GPIO driver (~100mA+ overload)
          if (p.digital === 1 || p.pwmDuty > 0) {
            shortCircuit = true;
            faultMessage = `SHORT CIRCUIT: GPIO${p.gpio} output driven HIGH directly into GND!`;
          }
          continue;
        }
        const vOut =
          p.mode === 'PWM' ? (p.pwmDuty / 255) * 3.3 : p.digital ? 3.3 : 0.0;
        sources.push({
          id: `gpio_${p.gpio}`,
          netPos: gNet,
          netNeg: gndNet,
          voltageV: vOut,
          seriesResistanceOhm: 22, // ESP32 CMOS driver ~22 Ohm internal Rds(on)
        });
      }
    }
  }

  // Potentiometers & LDRs as real Ohm's-law resistive dividers
  for (const c of components) {
    if (c.type === 'potentiometer') {
      const vccNet = uf.find(`COMP:${c.id}:vcc`);
      const sigNet = uf.find(`COMP:${c.id}:sig`);
      const gNet = uf.find(`COMP:${c.id}:gnd`);
      const frac = Math.max(0.0001, Math.min(0.9999, (envInputs.potValues[c.id] ?? 2048) / 4095));
      const rTotal = 100_000;
      if (vccNet !== sigNet) {
        branches.push({
          kind: 'resistor',
          netA: vccNet,
          netB: sigNet,
          resistanceOhm: Math.max(10, (1 - frac) * rTotal),
        });
      }
      if (sigNet !== gNet) {
        branches.push({
          kind: 'resistor',
          netA: sigNet,
          netB: gNet,
          resistanceOhm: Math.max(10, frac * rTotal),
        });
      }
    } else if (c.type === 'ldr') {
      const vccNet = uf.find(`COMP:${c.id}:vcc`);
      const aoNet = uf.find(`COMP:${c.id}:ao`);
      const gNet = uf.find(`COMP:${c.id}:gnd`);
      // GL5528 LDR curve: higher lux -> lower top resistance -> higher AO divider voltage
      const luxNorm = Math.max(0.01, Math.min(1, envInputs.lightLux / 1000));
      const rLdrTop = Math.max(250, (1 - luxNorm) * 20_000 + 250);
      const rPullDown = 10_000;
      if (vccNet !== aoNet) {
        branches.push({ kind: 'resistor', netA: vccNet, netB: aoNet, resistanceOhm: rLdrTop });
      }
      if (aoNet !== gNet) {
        branches.push({ kind: 'resistor', netA: aoNet, netB: gNet, resistanceOhm: rPullDown });
      }
    }
  }

  // LEDs (diode model Vf = 2.0V, R_on = 12 Ohm)
  const ledInfos: Array<{
    comp: PlacedComponent;
    netAnode: string;
    netCathode: string;
    hasGnd: boolean;
    seriesResist: number;
  }> = [];

  for (const c of components) {
    if (!isLedPart(c)) continue;
    const isGlb = c.type === 'cad_glb';
    const anodeKey = isGlb ? 'p1' : 'anode';
    const cathodeKey = isGlb ? 'p2' : 'cathode';
    const netAnode = uf.find(`COMP:${c.id}:${anodeKey}`);
    const netCathode = uf.find(`COMP:${c.id}:${cathodeKey}`);
    const hasGnd = netCathode === gndNet || Boolean(c.pinMap[cathodeKey]);
    const seriesResist =
      typeof c.resistanceOhm === 'number'
        ? c.resistanceOhm
        : c.type === 'led'
          ? 220
          : 0;
    ledInfos.push({ comp: c, netAnode, netCathode, hasGnd, seriesResist });
  }

  // Collect all distinct nets participating in MNA solve
  const netSet = new Set<string>([gndNet, v33Net, v5Net]);
  for (const s of sources) {
    netSet.add(s.netPos);
    netSet.add(s.netNeg);
  }
  for (const b of branches) {
    netSet.add(b.netA);
    netSet.add(b.netB);
  }
  for (const l of ledInfos) {
    netSet.add(l.netAnode);
    netSet.add(l.netCathode);
  }
  for (const gpioStr of Object.keys(pins)) {
    netSet.add(uf.find(`ESP:GPIO${gpioStr}`));
  }

  const nonGndNets = [...netSet].filter((n) => n !== gndNet);
  const netIdx = new Map<string, number>();
  nonGndNets.forEach((n, idx) => netIdx.set(n, idx));

  const solveWithLedConductance = (ledActive: boolean[]): number[] => {
    const N = nonGndNets.length;
    if (N === 0) return [];
    const G: number[][] = Array.from({ length: N }, () => new Array<number>(N).fill(0));
    const I = new Array<number>(N).fill(0);

    const stampG = (nA: string, nB: string, g: number) => {
      const ia = netIdx.get(nA);
      const ib = netIdx.get(nB);
      if (ia !== undefined) G[ia][ia] += g;
      if (ib !== undefined) G[ib][ib] += g;
      if (ia !== undefined && ib !== undefined) {
        G[ia][ib] -= g;
        G[ib][ia] -= g;
      }
    };

    const stampNorton = (nPos: string, nNeg: string, v: number, rOhm: number) => {
      const g = 1 / Math.max(0.05, rOhm);
      stampG(nPos, nNeg, g);
      const ip = netIdx.get(nPos);
      const ineg = netIdx.get(nNeg);
      if (ip !== undefined) I[ip] += v * g;
      if (ineg !== undefined) I[ineg] -= v * g;
    };

    // Ultra-tiny leakage to reference GND (100 GΩ) so floating nodes remain non-singular with zero divider loading
    for (let i = 0; i < N; i++) {
      G[i][i] += 1e-11;
    }

    for (const s of sources) {
      stampNorton(s.netPos, s.netNeg, s.voltageV, s.seriesResistanceOhm);
    }

    for (const b of branches) {
      stampG(b.netA, b.netB, 1 / Math.max(0.1, b.resistanceOhm));
    }

    ledInfos.forEach((l, idx) => {
      if (!ledActive[idx]) return;
      const rLed = 12 + l.seriesResist;
      const vf = 2.0;
      const g = 1 / rLed;
      // Diode forward drop Norton equivalent: KCL leaving anode = g*(Va - Vc - Vf) => RHS += +g*Vf at anode, -g*Vf at cathode
      stampG(l.netAnode, l.netCathode, g);
      const ia = netIdx.get(l.netAnode);
      const ic = netIdx.get(l.netCathode);
      if (ia !== undefined) I[ia] += vf * g;
      if (ic !== undefined) I[ic] -= vf * g;
    });

    return solveLinearSystem(G, I);
  };

  // Iterative diode clamping (2 passes: first determine which LEDs are forward biased > Vf)
  const ledActive = ledInfos.map(() => false);
  let vSol = solveWithLedConductance(ledActive);
  const getV = (sol: number[], net: string): number => {
    if (net === gndNet) return 0;
    const idx = netIdx.get(net);
    return idx !== undefined ? (sol[idx] ?? 0) : 0;
  };

  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    ledInfos.forEach((l, idx) => {
      if (!l.hasGnd || shortCircuit) {
        if (ledActive[idx]) {
          ledActive[idx] = false;
          changed = true;
        }
        return;
      }
      const va = getV(vSol, l.netAnode);
      const vc = getV(vSol, l.netCathode);
      const shouldConduct = va - vc > 1.85;
      if (shouldConduct !== ledActive[idx]) {
        ledActive[idx] = shouldConduct;
        changed = true;
      }
    });
    if (!changed) break;
    vSol = solveWithLedConductance(ledActive);
  }

  const nodeVoltages: Record<string, number> = { [gndNet]: 0 };
  nonGndNets.forEach((n, idx) => {
    nodeVoltages[n] = Number((vSol[idx] ?? 0).toFixed(5));
  });
  for (const gpioStr of Object.keys(pins)) {
    const gNet = uf.find(`ESP:GPIO${gpioStr}`);
    nodeVoltages[`GPIO${gpioStr}`] = Number(getV(vSol, gNet).toFixed(5));
  }

  // 5. Evaluate per-component electrical telemetry
  const compElectrical: Record<string, ComponentElectricalState> = {};
  let totalCurrentMa = shortCircuit ? 0 : 48; // ESP32-WROOM idle WiFi/MCU baseline ~48mA

  ledInfos.forEach((l, idx) => {
    const va = getV(vSol, l.netAnode);
    const vc = getV(vSol, l.netCathode);
    const dv = va - vc;
    const missingGnd = l.netCathode !== gndNet;
    let currentMa = 0;
    if (!shortCircuit && !missingGnd && ledActive[idx] && dv > 1.85) {
      currentMa = ((dv - 2.0) / (12 + l.seriesResist)) * 1000;
    }
    const overcurrent = currentMa > 25.0;
    const burned = overcurrent || Boolean(prevBurnedIds?.has(l.comp.id));
    totalCurrentMa += Math.max(0, currentMa);
    compElectrical[l.comp.id] = {
      voltageV: Number(Math.max(0, dv).toFixed(2)),
      currentMa: Number(Math.max(0, currentMa).toFixed(1)),
      powerMw: Number(Math.max(0, dv * currentMa).toFixed(1)),
      overcurrent,
      burned,
      missingGnd,
      unpowered: shortCircuit || missingGnd,
    };
  });

  for (const c of components) {
    if (compElectrical[c.id]) continue;
    if (
      c.type === 'breadboard' ||
      c.type.startsWith('prop_') ||
      COMPONENT_CATALOG[c.type]?.category === 'mcu'
    ) {
      continue;
    }

    const pinDefs = getComponentPinDefs(c);
    const gndDef = pinDefs.find((p) => p.kind === 'gnd');
    const pwrDef = pinDefs.find((p) => p.kind === 'power5v' || p.kind === 'power3v3');

    const gndNetComp = gndDef ? uf.find(`COMP:${c.id}:${gndDef.key}`) : gndNet;
    const pwrNetComp = pwrDef ? uf.find(`COMP:${c.id}:${pwrDef.key}`) : v33Net;

    const hasGroundReturn = !gndDef || gndNetComp === gndNet;
    const vSupply = pwrDef ? getV(vSol, pwrNetComp) : 3.3;
    const hasSupply = !pwrDef || vSupply >= 2.2;

    const missingGnd = !hasGroundReturn;
    const unpowered = shortCircuit || missingGnd || !hasSupply;

    let currentMa = 0;
    if (!unpowered) {
      if (c.type === 'oled') currentMa = 22;
      else if (c.type === 'lcd1602') currentMa = 38;
      else if (c.type === 'servo' || c.type === 'robot_arm') currentMa = 85;
      else if (c.type === 'water_pump') {
        const inNet = uf.find(`COMP:${c.id}:in`);
        currentMa = getV(vSol, inNet) > 1.8 ? 320 : 0;
      } else if (c.type === 'dc_fan') {
        const inNet = uf.find(`COMP:${c.id}:in`);
        currentMa = getV(vSol, inNet) > 1.8 ? 180 : 0;
      } else if (c.type === 'cad_glb' && isResistorPart(c)) {
        const r = Math.max(1, parseResistanceFromLabel(c) ?? 220);
        const dv = Math.abs(getV(vSol, uf.find(`COMP:${c.id}:p1`)) - getV(vSol, uf.find(`COMP:${c.id}:p2`)));
        currentMa = (dv / r) * 1000;
      } else {
        currentMa = 4.5;
      }
    }
    totalCurrentMa += currentMa;

    let adcVolts: number | undefined;
    const aoDef = pinDefs.find((p) => p.key === 'ao' || p.key === 'sig' || p.key === 'sense');
    if (aoDef) {
      adcVolts = Number(Math.max(0, Math.min(3.3, getV(vSol, uf.find(`COMP:${c.id}:${aoDef.key}`)))).toFixed(5));
    }

    compElectrical[c.id] = {
      voltageV: Number(Math.max(0, vSupply - getV(vSol, gndNetComp)).toFixed(2)),
      currentMa: Number(currentMa.toFixed(1)),
      powerMw: Number((vSupply * currentMa).toFixed(1)),
      overcurrent: false,
      burned: false,
      missingGnd,
      unpowered,
      adcVolts,
    };
  }

  // 6. Protocol-level I2C bus topology check (SDA/SCL pin match + VCC + common GND)
  const expectedSdaNet = uf.find(`ESP:GPIO${wireSdaPin}`);
  const expectedSclNet = uf.find(`ESP:GPIO${wireSclPin}`);
  const i2cDevices: I2cDeviceStatus[] = [];

  for (const c of components) {
    const addr = getComponentI2cAddress(c);
    if (addr === null) continue;
    const sdaNet = uf.find(`COMP:${c.id}:sda`);
    const sclNet = uf.find(`COMP:${c.id}:scl`);
    const ce = compElectrical[c.id];
    const powered = Boolean(ce && !ce.unpowered && !ce.missingGnd);
    const sdaMatched = sdaNet === expectedSdaNet;
    const sclMatched = sclNet === expectedSclNet;
    const ack = boardPowered && powered && sdaMatched && sclMatched;

    // Resolve human GPIO numbers if wired to ESP pins
    const findGpioForNet = (targetNet: string): number | null => {
      for (const gpioStr of Object.keys(pins)) {
        const g = Number(gpioStr);
        if (uf.find(`ESP:GPIO${g}`) === targetNet) return g;
      }
      return null;
    };

    i2cDevices.push({
      addr,
      compId: c.id,
      type: c.type === 'cad_glb' ? c.cadAssetId ?? c.type : c.type,
      label: c.label,
      ack,
      sdaPin: findGpioForNet(sdaNet),
      sclPin: findGpioForNet(sclNet),
    });
  }

  return {
    boardPowered: !shortCircuit,
    shortCircuit,
    overvoltageGpio,
    faultMessage,
    totalCurrentMa: Number(totalCurrentMa.toFixed(1)),
    rail3v3V: shortCircuit ? 0 : 3.3,
    rail5vV: shortCircuit ? 0 : 5.0,
    nodeVoltages,
    components: compElectrical,
    i2cDevices,
    wireSdaPin,
    wireSclPin,
  };
}
