'use client';

import React from 'react';
import { COMPONENT_CATALOG, ESP32_BOARD_DIMS } from '@/lib/esp32Pinout';
import { getComponentFootprint, getEsp32Footprint } from '@/lib/layoutPhysics';
import { DEFAULT_ENCLOSURE_CONFIG } from '@/lib/enclosureBuilder';
import type {
  BoardPose,
  ComponentCatalogItem,
  EnclosureConfig,
  PlacedComponent,
  WireConnection,
} from '@/lib/types';

const CATEGORY_COLOR: Record<
  ComponentCatalogItem['category'],
  { fill: string; stroke: string; text: string }
> = {
  mcu: { fill: '#1E293B', stroke: '#475569', text: '#F8FAFC' },
  display: { fill: '#0F172A', stroke: '#38BDF8', text: '#BAE6FD' },
  sensor: { fill: '#065F46', stroke: '#34D399', text: '#D1FAE5' },
  actuator: { fill: '#9A3412', stroke: '#FB923C', text: '#FFEDD5' },
  output: { fill: '#92400E', stroke: '#FBBF24', text: '#FEF3C7' },
  input: { fill: '#334155', stroke: '#94A3B8', text: '#F1F5F9' },
  power: { fill: '#7F1D1D', stroke: '#F87171', text: '#FEE2E2' },
  board: { fill: '#F8FAFC', stroke: '#CBD5E1', text: '#334155' },
  prop: { fill: '#0E7490', stroke: '#22D3EE', text: '#CFFAFE' },
};

export interface CircuitSchematicPreviewProps {
  boardPresent?: boolean;
  boardPose: BoardPose;
  components: PlacedComponent[];
  extraWires?: WireConnection[];
  enclosureConfig?: Partial<EnclosureConfig> | null;
  showCaseOutline?: boolean;
}

export default function CircuitSchematicPreview({
  boardPresent = true,
  boardPose,
  components,
  extraWires = [],
  enclosureConfig,
  showCaseOutline = false,
}: CircuitSchematicPreviewProps) {
  const espFp = getEsp32Footprint(boardPose);
  const compFps = components.map((c) => ({
    comp: c,
    fp: getComponentFootprint(c),
    spec: COMPONENT_CATALOG[c.type],
  }));

  let minX = boardPresent ? espFp.xMm - espFp.halfW : -20;
  let maxX = boardPresent ? espFp.xMm + espFp.halfW : 20;
  let minZ = boardPresent ? espFp.zMm - espFp.halfL : -20;
  let maxZ = boardPresent ? espFp.zMm + espFp.halfL : 20;
  for (const { fp } of compFps) {
    minX = Math.min(minX, fp.xMm - fp.halfW);
    maxX = Math.max(maxX, fp.xMm + fp.halfW);
    minZ = Math.min(minZ, fp.zMm - fp.halfL);
    maxZ = Math.max(maxZ, fp.zMm + fp.halfL);
  }

  const cfg = { ...DEFAULT_ENCLOSURE_CONFIG, ...(enclosureConfig ?? {}) };
  const outerW = Math.max(34, cfg.innerWidthMm) + Math.max(1.2, cfg.wallThicknessMm) * 2;
  const outerL = Math.max(50, cfg.innerLengthMm) + Math.max(1.2, cfg.wallThicknessMm) * 2;
  const caseX = cfg.offsetXMm ?? 0;
  const caseZ = cfg.offsetZMm ?? 0;

  if (showCaseOutline && enclosureConfig) {
    minX = Math.min(minX, caseX - outerW / 2);
    maxX = Math.max(maxX, caseX + outerW / 2);
    minZ = Math.min(minZ, caseZ - outerL / 2);
    maxZ = Math.max(maxZ, caseZ + outerL / 2);
  }

  const pad = 16;
  const vw = Math.max(80, maxX - minX + pad * 2);
  const vh = Math.max(60, maxZ - minZ + pad * 2);
  const vbX = minX - pad;
  const vbY = minZ - pad;

  return (
    <svg
      viewBox={`${vbX} ${vbY} ${vw} ${vh}`}
      className="w-full h-full select-none"
      aria-hidden="true"
    >
      {showCaseOutline && enclosureConfig && (
        <rect
          x={caseX - outerW / 2}
          y={caseZ - outerL / 2}
          width={outerW}
          height={outerL}
          rx={Math.min(cfg.cornerRadiusMm ?? 4, 14)}
          fill="#334155"
          fillOpacity={0.08}
          stroke={cfg.lidColorHex || '#EA580C'}
          strokeWidth={1.6}
          strokeDasharray="4 2.5"
        />
      )}

      {/* Jumper wire connections */}
      {boardPresent &&
        compFps.map(({ comp }) => {
          const keys = Object.keys(comp.pinMap ?? {});
          if (keys.length === 0) return null;
          const dx = comp.xMm - boardPose.xMm;
          const dz = comp.zMm - boardPose.zMm;
          const cx = (comp.xMm + boardPose.xMm) / 2 - dz * 0.18;
          const cz = (comp.zMm + boardPose.zMm) / 2 + dx * 0.14;
          return (
            <path
              key={`w-${comp.id}`}
              d={`M ${boardPose.xMm} ${boardPose.zMm} Q ${cx} ${cz} ${comp.xMm} ${comp.zMm}`}
              fill="none"
              stroke="#EA580C"
              strokeWidth={1.6}
              strokeOpacity={0.75}
              strokeDasharray={keys.length > 2 ? undefined : '3 2'}
            />
          );
        })}

      {extraWires.map((ew) => {
        const fromId = ew.from.kind === 'comp' ? ew.from.compId : null;
        const toId = ew.to.kind === 'comp' ? ew.to.compId : null;
        const fromComp = fromId ? components.find((c) => c.id === fromId) : null;
        const toComp = toId ? components.find((c) => c.id === toId) : null;
        const x1 = fromComp ? fromComp.xMm : boardPose.xMm;
        const y1 = fromComp ? fromComp.zMm : boardPose.zMm;
        const x2 = toComp ? toComp.xMm : boardPose.xMm;
        const y2 = toComp ? toComp.zMm : boardPose.zMm;
        if (!fromComp && !toComp) return null;
        return (
          <line
            key={ew.id}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={ew.color || '#0284C7'}
            strokeWidth={1.8}
          />
        );
      })}

      {/* ESP32 PCB */}
      {boardPresent && (
        <g
          transform={`translate(${boardPose.xMm}, ${boardPose.zMm}) rotate(${boardPose.rotationDeg})`}
        >
          <rect
            x={-ESP32_BOARD_DIMS.widthMm / 2}
            y={-ESP32_BOARD_DIMS.lengthMm / 2}
            width={ESP32_BOARD_DIMS.widthMm}
            height={ESP32_BOARD_DIMS.lengthMm}
            rx={2.5}
            fill="#1E293B"
            stroke="#F97316"
            strokeWidth={1.4}
          />
          <text
            x={0}
            y={2}
            textAnchor="middle"
            fill="#F8FAFC"
            fontSize={5.8}
            fontFamily="monospace"
            fontWeight={700}
          >
            ESP32
          </text>
        </g>
      )}

      {/* Placed Components */}
      {compFps.map(({ comp, fp, spec }) => {
        const pal = CATEGORY_COLOR[spec?.category ?? 'board'];
        const w = fp.halfW * 2;
        const h = fp.halfL * 2;
        return (
          <g key={comp.id} transform={`translate(${comp.xMm}, ${comp.zMm})`}>
            <rect
              x={-fp.halfW}
              y={-fp.halfL}
              width={w}
              height={h}
              rx={2.2}
              fill={pal.fill}
              stroke={pal.stroke}
              strokeWidth={1.2}
              fillOpacity={spec?.category === 'prop' ? 0.45 : 0.92}
            />
            <text
              x={0}
              y={1.8}
              textAnchor="middle"
              fill={pal.text}
              fontSize={Math.max(4.4, Math.min(6.4, w * 0.22))}
              fontFamily="monospace"
              fontWeight={600}
            >
              {comp.label.slice(0, 12)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
