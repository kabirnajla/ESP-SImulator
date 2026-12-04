'use client';

import React from 'react';
import {
  Box,
  Cable,
  Cpu,
  Layers,
  Play,
  Plus,
  Sparkles,
} from 'lucide-react';
import { COMPONENT_CATALOG } from '@/lib/esp32Pinout';
import { STARTER_PRESETS } from '@/lib/templates';
import type { UiCopy } from '@/lib/i18n/types';
import type { Language } from '@/lib/types';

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
  return (
    <section
      aria-label={t.templatesTitle}
      className="flex-1 overflow-y-auto bg-[#FAF8F3] px-5 lg:px-8 py-6"
    >
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header Bar */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#E5E0D5] pb-5">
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
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-dashed border-[#D6D0C4] bg-white hover:border-[#EA580C] text-xs font-semibold text-stone-900 cursor-pointer transition-colors"
            >
              <Cpu className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>{t.blankWorkbenchBtn}</span>
            </button>
            <button
              type="button"
              onClick={onBackToSimulator}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#D6D0C4] bg-[#F5F2EA] hover:bg-white text-xs font-semibold text-stone-800 cursor-pointer transition-colors"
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
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {STARTER_PRESETS.map((preset) => {
            const wireCount = preset.components.reduce(
              (acc, c) => acc + Object.keys(c.pinMap).length,
              preset.extraWires?.length ?? 0,
            );
            const uniqueTypes = Array.from(new Set(preset.components.map((c) => c.type)));
            const caseLabel =
              preset.enclosureOverrides?.style === 'sloped_console'
                ? 'Sloped Console'
                : preset.enclosureOverrides?.style === 'screw_lid'
                  ? 'Screw Lid'
                  : preset.enclosureOverrides?.style === 'open_frame'
                    ? 'Open Frame'
                    : 'Snap-Fit Case';

            return (
              <article
                key={preset.id}
                data-testid={`template-card-${preset.id}`}
                className="flex flex-col justify-between rounded-xl border border-[#D6D0C4] bg-white p-4 shadow-sm hover:border-[#EA580C]/70 transition-colors"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="font-display text-base font-bold text-stone-900 leading-snug">
                      {lang === 'th' ? preset.titleTh : preset.titleEn}
                    </h2>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F5F2EA] border border-[#E5E0D5] text-[10.5px] font-mono font-semibold text-stone-700 shrink-0">
                      <Box className="w-3 h-3 text-[#EA580C]" />
                      {caseLabel}
                    </span>
                  </div>

                  <p className="text-xs text-stone-600 leading-relaxed min-h-[2.4rem]">
                    {lang === 'th' ? preset.descTh : preset.descEn}
                  </p>

                  {/* Hardware & Wiring Inventory */}
                  <div className="flex flex-wrap gap-1.5">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-orange-50 border border-orange-200/80 text-[10.5px] font-mono font-semibold text-orange-900">
                      <Cpu className="w-3 h-3" />
                      ESP32 + {preset.components.length} {lang === 'th' ? 'ชิ้น' : 'parts'}
                    </span>
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-50 border border-sky-200/80 text-[10.5px] font-mono font-semibold text-sky-900">
                      <Cable className="w-3 h-3" />
                      {wireCount} {lang === 'th' ? 'สาย' : 'wires'}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {uniqueTypes.map((type) => {
                      const item = COMPONENT_CATALOG[type];
                      if (!item) return null;
                      return (
                        <span
                          key={type}
                          className="px-2 py-0.5 rounded bg-[#FAF8F3] border border-[#E5E0D5] text-[11px] font-medium text-stone-700"
                        >
                          {lang === 'th' ? item.nameTh : item.nameEn}
                        </span>
                      );
                    })}
                  </div>
                </div>

                {/* Two Explicit Actions: Replace/Create vs Merge/Add */}
                <div className="mt-4 pt-3 border-t border-[#EFECE3] flex flex-col gap-2">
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
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#D6D0C4] bg-[#FAF8F3] hover:bg-[#F5F2EA] hover:border-[#EA580C] text-stone-800 text-xs font-semibold cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>{t.addToCurrentSim}</span>
                    <Sparkles className="w-3 h-3 text-stone-400" />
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
