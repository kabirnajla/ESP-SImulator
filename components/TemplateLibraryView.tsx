'use client';

import React, { useEffect, useState } from 'react';
import {
  Cpu,
  Layers,
  Play,
  Plus,
} from 'lucide-react';
import { COMPONENT_CATALOG, ESP32_BOARD_DIMS } from '@/lib/esp32Pinout';
import { getComponentFootprint, getEsp32Footprint } from '@/lib/layoutPhysics';
import { STARTER_PRESETS } from '@/lib/templates';
import { renderTemplateThumbnails } from '@/lib/thumbnailRenderer';
import type { UiCopy } from '@/lib/i18n/types';
import type { ComponentCatalogItem, Language, StarterPreset } from '@/lib/types';

interface TemplateLibraryViewProps {
  lang: Language;
  t: UiCopy;
  currentPartCount: number;
  onCreateFromTemplate: (presetId: string) => void;
  onAddToSimulator: (presetId: string) => void;
  onBackToSimulator: () => void;
}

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

function TemplateSchematicFallback({ preset }: { preset: StarterPreset }) {
  const espFp = getEsp32Footprint(preset.boardPose);
  const compFps = preset.components.map((c) => ({
    comp: c,
    fp: getComponentFootprint(c),
    spec: COMPONENT_CATALOG[c.type],
  }));

  let minX = espFp.xMm - espFp.halfW;
  let maxX = espFp.xMm + espFp.halfW;
  let minZ = espFp.zMm - espFp.halfL;
  let maxZ = espFp.zMm + espFp.halfL;
  for (const { fp } of compFps) {
    minX = Math.min(minX, fp.xMm - fp.halfW);
    maxX = Math.max(maxX, fp.xMm + fp.halfW);
    minZ = Math.min(minZ, fp.zMm - fp.halfL);
    maxZ = Math.max(maxZ, fp.zMm + fp.halfL);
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
      {/* Jumper wire connections */}
      {compFps.map(({ comp }) => {
        const keys = Object.keys(comp.pinMap);
        if (keys.length === 0) return null;
        const dx = comp.xMm - preset.boardPose.xMm;
        const dz = comp.zMm - preset.boardPose.zMm;
        const cx = (comp.xMm + preset.boardPose.xMm) / 2 - dz * 0.18;
        const cz = (comp.zMm + preset.boardPose.zMm) / 2 + dx * 0.14;
        return (
          <path
            key={`w-${comp.id}`}
            d={`M ${preset.boardPose.xMm} ${preset.boardPose.zMm} Q ${cx} ${cz} ${comp.xMm} ${comp.zMm}`}
            fill="none"
            stroke="#EA580C"
            strokeWidth={1.6}
            strokeOpacity={0.75}
            strokeDasharray={keys.length > 2 ? undefined : '3 2'}
          />
        );
      })}
      {(preset.extraWires ?? []).map((ew) => {
        const fromId = ew.from.kind === 'comp' ? ew.from.compId : null;
        const toId = ew.to.kind === 'comp' ? ew.to.compId : null;
        const fromComp = fromId ? preset.components.find((c) => c.id === fromId) : null;
        const toComp = toId ? preset.components.find((c) => c.id === toId) : null;
        if (!fromComp || !toComp) return null;
        return (
          <line
            key={ew.id}
            x1={fromComp.xMm}
            y1={fromComp.zMm}
            x2={toComp.xMm}
            y2={toComp.zMm}
            stroke={ew.color || '#0284C7'}
            strokeWidth={1.8}
          />
        );
      })}

      {/* ESP32 PCB */}
      <g transform={`translate(${preset.boardPose.xMm}, ${preset.boardPose.zMm}) rotate(${preset.boardPose.rotationDeg})`}>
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

export default function TemplateLibraryView({
  lang,
  t,
  currentPartCount,
  onCreateFromTemplate,
  onAddToSimulator,
  onBackToSimulator,
}: TemplateLibraryViewProps) {
  const [previews, setPreviews] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    void renderTemplateThumbnails(STARTER_PRESETS, (id, url) => {
      if (active) {
        setPreviews((prev) => (prev[id] === url ? prev : { ...prev, [id]: url }));
      }
    }).then((urls) => {
      if (active && Object.keys(urls).length > 0) {
        setPreviews((prev) => ({ ...prev, ...urls }));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section
      aria-label={t.templatesTitle}
      className="flex-1 overflow-y-auto bg-[#F2E8DA] px-5 lg:px-8 py-6"
    >
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header Bar */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#D6C6AF] pb-5">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#EA580C]">
              <Layers className="w-4 h-4" />
              <span>{t.navTemplates}</span>
            </div>
            <h1 className="font-display text-2xl font-bold text-stone-900 tracking-tight">
              {t.templatesTitle}
            </h1>
            <p className="text-sm text-stone-600 max-w-2xl">
              {t.templatesSubtitle}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              data-testid="template-blank-btn"
              onClick={() => onCreateFromTemplate('__blank__')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-dashed border-[#CDBEAA] bg-[#FAF3E6] hover:border-[#EA580C] text-xs font-semibold text-stone-900 cursor-pointer transition-colors"
            >
              <Cpu className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>{t.blankWorkbenchBtn}</span>
            </button>
            <button
              type="button"
              onClick={onBackToSimulator}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#CDBEAA] bg-[#EAE0D0] hover:bg-[#FAF3E6] text-xs font-semibold text-stone-800 cursor-pointer transition-colors"
            >
              <span>
                {lang === 'th'
                  ? `กลับหน้า Simulator (${currentPartCount} อุปกรณ์)`
                  : `Back to Simulator (${currentPartCount} parts)`}
              </span>
            </button>
          </div>
        </div>

        {/* Starter Templates Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {STARTER_PRESETS.map((preset) => {
            const wireCount = preset.components.reduce(
              (acc, c) => acc + Object.keys(c.pinMap).length,
              preset.extraWires?.length ?? 0,
            );
            const partNames = Array.from(new Set(preset.components.map((c) => c.type)))
              .map((type) => {
                const item = COMPONENT_CATALOG[type];
                return item ? (lang === 'th' ? item.nameTh : item.nameEn) : null;
              })
              .filter(Boolean)
              .join(' · ');

            const caseLabel =
              preset.enclosureOverrides?.style === 'sloped_console'
                ? 'Sloped Console'
                : preset.enclosureOverrides?.style === 'screw_lid'
                  ? 'Screw Lid'
                  : preset.enclosureOverrides?.style === 'open_frame'
                    ? 'Open Frame'
                    : 'Snap-Fit Case';

            const previewUrl = previews[preset.id];

            return (
              <article
                key={preset.id}
                data-testid={`template-card-${preset.id}`}
                className="flex flex-col justify-between rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] overflow-hidden shadow-sm hover:border-[#EA580C]/70 transition-colors"
              >
                <div>
                  {/* Visual 3D Circuit Preview / Scaled CAD Schematic */}
                  <div className="relative h-52 w-full bg-[#EAE0D0] border-b border-[#D6C6AF] drafting-grid flex items-center justify-center p-1.5 overflow-hidden">
                    {previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={previewUrl}
                        data-testid={`template-3d-img-${preset.id}`}
                        alt={lang === 'th' ? preset.titleTh : preset.titleEn}
                        className="w-full h-full object-contain drop-shadow-sm"
                      />
                    ) : (
                      <TemplateSchematicFallback preset={preset} />
                    )}
                    <span className="absolute bottom-2 right-2 text-[10px] font-mono font-semibold text-stone-800 bg-[#FAF3E6]/95 px-1.5 py-0.5 border border-[#CDBEAA]">
                      {caseLabel}
                    </span>
                  </div>

                  {/* Card Body — zero-pill typographic hierarchy */}
                  <div className="p-4 space-y-2.5">
                    <h2 className="font-display text-base font-bold text-stone-900 leading-snug">
                      {lang === 'th' ? preset.titleTh : preset.titleEn}
                    </h2>

                    <p className="text-xs font-mono text-stone-600 tabular-nums">
                      ESP32 + {preset.components.length} {lang === 'th' ? 'ชิ้น' : 'parts'} · {wireCount} {lang === 'th' ? 'สายไฟ' : 'wires'}
                    </p>

                    <p className="text-xs text-stone-600 leading-relaxed">
                      {lang === 'th' ? preset.descTh : preset.descEn}
                    </p>

                    <p className="text-[11px] text-stone-500 leading-snug border-t border-[#E2D4C0] pt-2">
                      {partNames}
                    </p>
                  </div>
                </div>

                {/* Two Explicit Actions: Replace/Create vs Merge/Add */}
                <div className="px-4 pb-4 pt-2 border-t border-[#E2D4C0] flex flex-col gap-2">
                  <button
                    type="button"
                    data-testid={`create-template-${preset.id}`}
                    onClick={() => onCreateFromTemplate(preset.id)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{t.createFromTemplate}</span>
                  </button>
                  <button
                    type="button"
                    data-testid={`add-template-${preset.id}`}
                    onClick={() => onAddToSimulator(preset.id)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] hover:border-[#EA580C] text-stone-800 text-xs font-semibold cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>{t.addToCurrentSim}</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
