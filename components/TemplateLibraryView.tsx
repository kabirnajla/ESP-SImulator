'use client';

import React, { useEffect, useState } from 'react';
import {
  Cpu,
  Layers,
  Play,
  Plus,
} from 'lucide-react';
import { COMPONENT_CATALOG } from '@/lib/esp32Pinout';
import { STARTER_PRESETS } from '@/lib/templates';
import { renderTemplateThumbnails } from '@/lib/thumbnailRenderer';
import type { UiCopy } from '@/lib/i18n/types';
import type { Language } from '@/lib/types';
import CircuitSchematicPreview from './CircuitSchematicPreview';

interface TemplateLibraryViewProps {
  lang: Language;
  t: UiCopy;
  currentPartCount: number;
  onCreateFromTemplate: (presetId: string) => void;
  onAddToSimulator: (presetId: string) => void;
  onBackToSimulator: () => void;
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
                      <CircuitSchematicPreview
                        boardPresent
                        boardPose={preset.boardPose}
                        components={preset.components}
                        extraWires={preset.extraWires ?? []}
                      />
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
