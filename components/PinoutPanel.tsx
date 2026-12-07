'use client';

import React, { useMemo } from 'react';
import { ShieldAlert } from 'lucide-react';
import { ESP32_PINS, findPinByLabel } from '@/lib/esp32Pinout';
import {
  auditCircuitWiring,
  buildCircuitNetlist,
  ESP32_INPUT_ONLY_GPIOS,
} from '@/lib/circuitNetlist';
import {
  Language,
  PlacedComponent,
  SelectionTarget,
  SimulationState,
  WireConnection,
  WireEndpointRef,
} from '@/lib/types';

interface PinoutPanelProps {
  lang: Language;
  boardPresent: boolean;
  simState: SimulationState;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  selection: SelectionTarget;
  onSelect: (target: SelectionTarget, focusCamera?: boolean) => void;
  onHoverPin?: (pinLabel: string | null) => void;
  onHoverComponent?: (compId: string | null) => void;
}

function resolveEspPinKey(pinLabel: string): string {
  const found = findPinByLabel(pinLabel);
  if (found) return `${found.side}:${found.label}`;
  return `right:${pinLabel}`;
}

function formatEndpointShort(ep: WireEndpointRef, components: PlacedComponent[]): string {
  if (ep.kind === 'esp32') return `ESP32.${ep.pinLabel}`;
  const comp = components.find((c) => c.id === ep.compId);
  return `${comp?.label ?? ep.compId}.${ep.pinKey}`;
}

export default function PinoutPanel({
  lang,
  boardPresent,
  simState,
  components,
  extraWires,
  selection,
  onSelect,
  onHoverPin,
  onHoverComponent,
}: PinoutPanelProps) {
  const leftPins = ESP32_PINS.filter((p) => p.side === 'left');
  const rightPins = ESP32_PINS.filter((p) => p.side === 'right');

  const wiredTo = new Map<string, string[]>();
  const pushWired = (espPinLabel: string, text: string) => {
    const key = resolveEspPinKey(espPinLabel);
    const list = wiredTo.get(key) ?? [];
    list.push(text);
    wiredTo.set(key, list);
  };

  for (const c of components) {
    for (const [key, pinLabel] of Object.entries(c.pinMap)) {
      if (!pinLabel) continue;
      pushWired(pinLabel, `${c.label} (${key})`);
    }
  }
  for (const ew of extraWires) {
    if (ew.from.kind === 'esp32') {
      pushWired(ew.from.pinLabel, formatEndpointShort(ew.to, components));
    }
    if (ew.to.kind === 'esp32') {
      pushWired(ew.to.pinLabel, formatEndpointShort(ew.from, components));
    }
  }

  // Vector SVG Schematic layout coordinates
  const svgW = 400;
  const svgH = Math.max(220, 44 + components.length * 44);
  const mcuX = 20;
  const mcuY = 24;
  const mcuW = 102;
  const mcuH = svgH - 48;
  const boxX = 248;
  const boxW = 122;
  const boxH = 32;

  const compIndexMap = new Map<string, number>();
  components.forEach((c, idx) => compIndexMap.set(c.id, idx));

  const getCompBoxY = (idx: number) => 26 + idx * 42;

  const getEspSvgPos = (pinLabel: string, fallbackIdx: number) => {
    const pinMeta = findPinByLabel(pinLabel);
    const y = Math.min(
      mcuY + mcuH - 16,
      mcuY + 24 + ((pinMeta?.index ?? fallbackIdx) * Math.max(40, mcuH - 44)) / 14,
    );
    return { x: mcuX + mcuW, y, color: pinMeta?.defaultColor || '#EA580C' };
  };

  const netlist = useMemo(
    () => buildCircuitNetlist(boardPresent, components, extraWires),
    [boardPresent, components, extraWires],
  );
  const wiringWarnings = useMemo(() => auditCircuitWiring(netlist), [netlist]);

  return (
    <div className="flex flex-col h-full gap-4 overflow-y-auto pr-0.5">
      <div className="text-xs text-stone-600 leading-relaxed">
        {lang === 'th'
          ? 'ผังวงจรเวกเตอร์ SVG อ่านจาก Netlist ชุดเดียวกับภาพ 3D และตัวจำลอง — ESP32 ใช้ลอจิก 3.3V และขา VP/VN/D34/D35 เป็น Input-Only (ขับ OUTPUT ไม่ได้)'
          : 'Vector SVG schematic backed by the same canonical netlist as 3D & simulator — ESP32 uses 3.3V logic and VP/VN/D34/D35 are Input-Only.'}
      </div>

      {wiringWarnings.length > 0 && (
        <div
          data-testid="pinout-audit-warnings"
          className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950 space-y-1"
        >
          <div className="flex items-center gap-1.5 font-semibold text-amber-900 text-[11px]">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>
              {lang === 'th'
                ? `ตรวจพบปัญหาการต่อสายใน Netlist (${wiringWarnings.length})`
                : `Netlist Wiring Issues (${wiringWarnings.length})`}
            </span>
          </div>
          <ul className="list-disc pl-4 space-y-0.5 font-mono text-[10.5px] text-amber-900">
            {wiringWarnings.map((w) => (
              <li key={w.id}>{lang === 'th' ? w.messageTh : w.messageEn}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Crisp Vector SVG Circuit Schematic & Leader Lines */}
      <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-2.5">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-semibold text-stone-800">
            {lang === 'th' ? 'ผังการเชื่อมต่อสายสัญญาณ (Vector SVG)' : 'Vector SVG Schematic & Leader Lines'}
          </span>
          <span className="text-[10px] font-mono text-stone-400">
            {boardPresent ? 'ESP32 DevKit V1' : 'No MCU'}
          </span>
        </div>

        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="w-full h-auto rounded-lg bg-[#F2E8DA] border border-[#D6C6AF]"
          role="img"
          aria-label="Circuit Schematic Diagram"
        >
          <defs>
            <pattern id="schemGrid" width="16" height="16" patternUnits="userSpaceOnUse">
              <path d="M 16 0 L 0 0 0 16" fill="none" stroke="#DFD1BC" strokeWidth="0.6" />
            </pattern>
          </defs>
          <rect width={svgW} height={svgH} fill="url(#schemGrid)" />

          {/* ESP32 Vector Outline */}
          {boardPresent && (
            <g
              onClick={() => onSelect({ kind: 'esp32' }, true)}
              className="cursor-pointer"
            >
              <rect
                x={mcuX}
                y={mcuY}
                width={mcuW}
                height={mcuH}
                rx={6}
                fill="#24262e"
                stroke={selection?.kind === 'esp32' ? '#EA580C' : '#475569'}
                strokeWidth={selection?.kind === 'esp32' ? 2.2 : 1.2}
              />
              <rect
                x={mcuX + 18}
                y={mcuY + 12}
                width={mcuW - 36}
                height={42}
                rx={3}
                fill="#d3d2cc"
                stroke="#64748B"
                strokeWidth={0.8}
              />
              <text
                x={mcuX + mcuW / 2}
                y={mcuY + 37}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill="#1e293b"
                fontFamily="monospace"
              >
                ESP32
              </text>
              <text
                x={mcuX + mcuW / 2}
                y={mcuY + mcuH - 12}
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="600"
                fill="#94a3b8"
                fontFamily="monospace"
              >
                WROOM-32
              </text>
            </g>
          )}

          {/* Direct pinMap Leader Wires + Component Blocks */}
          {components.map((comp, idx) => {
            const boxY = getCompBoxY(idx);
            const isCompSel = selection?.kind === 'comp' && selection.id === comp.id;
            const pins = Object.entries(comp.pinMap).filter(([, v]) => Boolean(v));
            const extraCount = extraWires.filter(
              (ew) =>
                (ew.from.kind === 'comp' && ew.from.compId === comp.id) ||
                (ew.to.kind === 'comp' && ew.to.compId === comp.id),
            ).length;

            return (
              <g key={comp.id}>
                {boardPresent &&
                  pins.map(([pinKey, espPin], pIdx) => {
                    const espPos = getEspSvgPos(espPin, pIdx);
                    const strokeCol =
                      pinKey === 'gnd' || pinKey === 'cathode'
                        ? '#1e293b'
                        : pinKey === 'vcc'
                          ? '#dc2626'
                          : espPos.color;
                    const endX = boxX;
                    const endY = boxY + 9 + pIdx * Math.min(8, 18 / Math.max(1, pins.length));
                    const isWireSel =
                      selection?.kind === 'wire' &&
                      selection.compId === comp.id &&
                      selection.pinKey === pinKey;
                    const midX = (espPos.x + endX) / 2 + (pIdx - 1) * 7;

                    return (
                      <g
                        key={`${comp.id}-${pinKey}`}
                        onClick={() =>
                          onSelect({ kind: 'wire', compId: comp.id, pinKey }, true)
                        }
                        className="cursor-pointer"
                      >
                        <path
                          d={`M ${espPos.x} ${espPos.y} C ${midX} ${espPos.y}, ${midX} ${endY}, ${endX} ${endY}`}
                          fill="none"
                          stroke={isWireSel ? '#EA580C' : strokeCol}
                          strokeWidth={isWireSel ? 2.6 : 1.5}
                          strokeOpacity={isWireSel ? 1 : 0.85}
                        />
                        <circle cx={espPos.x} cy={espPos.y} r={2.4} fill={strokeCol} />
                        <circle cx={endX} cy={endY} r={2.4} fill={strokeCol} />
                        <text
                          x={espPos.x + 4}
                          y={espPos.y - 3}
                          fontSize="7.5"
                          fontWeight="700"
                          fill="#334155"
                          fontFamily="monospace"
                        >
                          {espPin}
                        </text>
                      </g>
                    );
                  })}

                <g
                  onClick={() => onSelect({ kind: 'comp', id: comp.id }, true)}
                  onMouseEnter={() => onHoverComponent?.(comp.id)}
                  onMouseLeave={() => onHoverComponent?.(null)}
                  className="cursor-pointer"
                >
                  <rect
                    x={boxX}
                    y={boxY}
                    width={boxW}
                    height={boxH}
                    rx={5}
                    fill="#FAF3E6"
                    stroke={isCompSel ? '#EA580C' : '#CDBEAA'}
                    strokeWidth={isCompSel ? 2 : 1.1}
                  />
                  <text
                    x={boxX + 8}
                    y={boxY + 13}
                    fontSize="9.5"
                    fontWeight="700"
                    fill="#1c1917"
                  >
                    {comp.label.slice(0, 18)}
                  </text>
                  <text
                    x={boxX + 8}
                    y={boxY + 25}
                    fontSize="8"
                    fill="#64748b"
                    fontFamily="monospace"
                  >
                    {pins.length > 0
                      ? pins.map(([k, v]) => `${k}:${v}`).join(' ').slice(0, 22)
                      : extraCount > 0
                        ? `${extraCount} wire(s)`
                        : comp.type}
                  </text>
                </g>
              </g>
            );
          })}

          {/* Arbitrary Point-to-Point & Breadboard Wires */}
          {extraWires.map((ew, wIdx) => {
            const isSel = selection?.kind === 'extra_wire' && selection.id === ew.id;
            const col = ew.color || '#0284c7';

            if (ew.from.kind === 'esp32' && ew.to.kind === 'comp') {
              if (!boardPresent) return null;
              const cIdx = compIndexMap.get(ew.to.compId);
              if (cIdx === undefined) return null;
              const espPos = getEspSvgPos(ew.from.pinLabel, wIdx);
              const endX = boxX;
              const endY = getCompBoxY(cIdx) + 16 + ((wIdx % 3) - 1) * 5;
              const midX = (espPos.x + endX) / 2 + ((wIdx % 4) - 1.5) * 6;
              return (
                <g
                  key={ew.id}
                  onClick={() => onSelect({ kind: 'extra_wire', id: ew.id }, true)}
                  className="cursor-pointer"
                >
                  <path
                    d={`M ${espPos.x} ${espPos.y} C ${midX} ${espPos.y}, ${midX} ${endY}, ${endX} ${endY}`}
                    fill="none"
                    stroke={isSel ? '#EA580C' : col}
                    strokeWidth={isSel ? 2.6 : 1.5}
                    strokeDasharray={isSel ? undefined : '4 2'}
                  />
                  <circle cx={espPos.x} cy={espPos.y} r={2.4} fill={col} />
                  <circle cx={endX} cy={endY} r={2.4} fill={col} />
                </g>
              );
            }

            if (ew.to.kind === 'esp32' && ew.from.kind === 'comp') {
              if (!boardPresent) return null;
              const cIdx = compIndexMap.get(ew.from.compId);
              if (cIdx === undefined) return null;
              const espPos = getEspSvgPos(ew.to.pinLabel, wIdx);
              const endX = boxX;
              const endY = getCompBoxY(cIdx) + 16 + ((wIdx % 3) - 1) * 5;
              const midX = (espPos.x + endX) / 2 + ((wIdx % 4) - 1.5) * 6;
              return (
                <g
                  key={ew.id}
                  onClick={() => onSelect({ kind: 'extra_wire', id: ew.id }, true)}
                  className="cursor-pointer"
                >
                  <path
                    d={`M ${espPos.x} ${espPos.y} C ${midX} ${espPos.y}, ${midX} ${endY}, ${endX} ${endY}`}
                    fill="none"
                    stroke={isSel ? '#EA580C' : col}
                    strokeWidth={isSel ? 2.6 : 1.5}
                    strokeDasharray={isSel ? undefined : '4 2'}
                  />
                  <circle cx={espPos.x} cy={espPos.y} r={2.4} fill={col} />
                  <circle cx={endX} cy={endY} r={2.4} fill={col} />
                </g>
              );
            }

            if (ew.from.kind === 'comp' && ew.to.kind === 'comp') {
              const iA = compIndexMap.get(ew.from.compId);
              const iB = compIndexMap.get(ew.to.compId);
              if (iA === undefined || iB === undefined) return null;
              const xEdge = boxX + boxW;
              const yA = getCompBoxY(iA) + boxH / 2 + ((wIdx % 3) - 1) * 4;
              const yB = getCompBoxY(iB) + boxH / 2 + ((wIdx % 3) - 1) * 4;
              const ctrlX = Math.min(svgW - 6, xEdge + 16 + (wIdx % 4) * 5);
              return (
                <g
                  key={ew.id}
                  onClick={() => onSelect({ kind: 'extra_wire', id: ew.id }, true)}
                  className="cursor-pointer"
                >
                  <path
                    d={`M ${xEdge} ${yA} C ${ctrlX} ${yA}, ${ctrlX} ${yB}, ${xEdge} ${yB}`}
                    fill="none"
                    stroke={isSel ? '#EA580C' : col}
                    strokeWidth={isSel ? 2.6 : 1.5}
                  />
                  <circle cx={xEdge} cy={yA} r={2.4} fill={col} />
                  <circle cx={xEdge} cy={yB} r={2.4} fill={col} />
                </g>
              );
            }

            return null;
          })}
        </svg>
      </div>

      {/* Live Pinout Matrix */}
      <div className="grid grid-cols-2 gap-2">
        {[
          { title: lang === 'th' ? 'แถวซ้าย (15 ขา)' : 'Left Header', pins: leftPins },
          { title: lang === 'th' ? 'แถวขวา (15 ขา)' : 'Right Header', pins: rightPins },
        ].map((col) => (
          <div key={col.title} className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] overflow-hidden">
            <div className="px-2.5 py-1.5 bg-[#EAE0D0] border-b border-[#D6C6AF] text-[11px] font-semibold text-stone-700">
              {col.title}
            </div>
            <div className="divide-y divide-[#E5D8C5]">
              {col.pins.map((pin) => {
                const live = pin.gpio !== null ? simState.pins[pin.gpio] : undefined;
                const isHigh = live?.digital === 1;
                const conn = wiredTo.get(`${pin.side}:${pin.label}`);
                const exactPinLabel =
                  pin.label === 'GND'
                    ? pin.side === 'left'
                      ? 'GND_L'
                      : 'GND_R'
                    : pin.label;
                return (
                  <div
                    key={`${pin.side}-${pin.index}`}
                    onMouseEnter={() => onHoverPin?.(exactPinLabel)}
                    onMouseLeave={() => onHoverPin?.(null)}
                    className="flex items-center justify-between px-2.5 py-1.5 text-[11px] gap-1 hover:bg-[#F2E8DA] transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-semibold text-stone-900">{pin.label}</span>
                        {pin.gpio !== null && ESP32_INPUT_ONLY_GPIOS.has(pin.gpio) ? (
                          <span className="text-[9px] font-mono font-bold px-1 py-0.2 rounded bg-amber-100 text-amber-800 border border-amber-200">
                            IN-ONLY
                          </span>
                        ) : pin.gpio !== null ? (
                          <span className="text-[10px] text-stone-400 font-mono">
                            {pin.adc || pin.notes || `IO${pin.gpio}`}
                          </span>
                        ) : null}
                      </div>
                      {conn && (
                        <div className="text-[10px] text-[#EA580C] truncate">{conn.join(', ')}</div>
                      )}
                    </div>
                    {pin.gpio !== null ? (
                      <span
                        className={`font-mono text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                          isHigh
                            ? 'bg-emerald-100 text-emerald-800 font-semibold'
                            : 'bg-stone-100 text-stone-500'
                        }`}
                      >
                        {isHigh ? 'HIGH' : 'LOW'}
                      </span>
                    ) : (
                      <span className="font-mono text-[10px] text-stone-400 shrink-0">
                        {pin.role === 'power'
                          ? pin.label === '3V3'
                            ? '3.3V OUT'
                            : '5V IN/OUT'
                          : pin.role.toUpperCase()}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
