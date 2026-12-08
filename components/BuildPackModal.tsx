'use client';

import React, { useEffect, useMemo, useState } from 'react';
import * as THREE from 'three';
import {
  Box,
  Cable,
  Download,
  FileCode2,
  Package,
  X,
} from 'lucide-react';
import { buildEnclosureGeometries } from '@/lib/enclosureBuilder';
import { exportPartsToBinaryStl, triggerStlDownload } from '@/lib/stlExporter';
import {
  formatBuildGuideMarkdown,
  generateProjectBuildPack,
  normalizeEnclosureConfig,
  slugifyFilename,
} from '@/lib/workProjects';
import type {
  BoardPose,
  EnclosureConfig,
  Language,
  PlacedComponent,
  WireConnection,
} from '@/lib/types';

export interface BuildPackSubject {
  title: string;
  authorName?: string;
  description?: string;
  labNote?: string;
  boardPresent: boolean;
  boardPose: BoardPose;
  code: string;
  boardCodes?: Record<string, string>;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  enclosureConfig?: Partial<EnclosureConfig> | null;
}

interface BuildPackModalProps {
  open: boolean;
  onClose: () => void;
  lang: Language;
  subject: BuildPackSubject | null;
}

export default function BuildPackModal({
  open,
  onClose,
  lang,
  subject,
}: BuildPackModalProps) {
  const [tab, setTab] = useState<'bom' | 'wiring'>('bom');
  const [exportNotice, setExportNotice] = useState<string | null>(null);

  const report = useMemo(() => {
    if (!subject) return null;
    return generateProjectBuildPack(subject, lang);
  }, [subject, lang]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !subject || !report) return null;

  const isTh = lang === 'th';
  const slug = slugifyFilename(subject.title, 'esp32-build');

  const handleDownloadGuide = () => {
    const md = formatBuildGuideMarkdown(
      report,
      {
        title: subject.title,
        authorName: subject.authorName,
        description: subject.description,
        labNote: subject.labNote,
      },
      lang,
    );
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-bom-wiring.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportNotice(
      isTh ? `ดาวน์โหลด ${slug}-bom-wiring.md แล้ว` : `Downloaded ${slug}-bom-wiring.md`,
    );
  };

  const handleDownloadJson = () => {
    const payload = JSON.stringify(
      {
        projectName: subject.title,
        boardPresent: subject.boardPresent,
        boardPose: subject.boardPose,
        code: subject.code,
        boardCodes: subject.boardCodes ?? {},
        components: subject.components,
        extraWires: subject.extraWires,
        enclosureConfig: normalizeEnclosureConfig(subject.enclosureConfig),
      },
      null,
      2,
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setExportNotice(isTh ? `ดาวน์โหลด ${slug}.json แล้ว` : `Downloaded ${slug}.json`);
  };

  const handleDownloadPrintPlateStl = () => {
    const cfg = normalizeEnclosureConfig(subject.enclosureConfig);
    const built = buildEnclosureGeometries(
      cfg,
      subject.components,
      subject.boardPose,
      subject.boardPresent,
    );
    try {
      const hasMounts = (built.mountsGeometry.getAttribute('position')?.count ?? 0) > 0;
      const hasLid =
        cfg.style !== 'open_frame' &&
        cfg.lidStyle !== 'none' &&
        (built.lidGeometry.getAttribute('position')?.count ?? 0) > 0;

      const gap = 14;
      const shiftX = hasLid ? built.bounds.outerWidthMm / 2 + gap / 2 : 0;
      const baseMatrix = new THREE.Matrix4().makeTranslation(-shiftX, 0, 0);
      const plateParts = [{ geometry: built.baseGeometry, matrix: baseMatrix }];
      if (hasMounts) {
        plateParts.push({ geometry: built.mountsGeometry, matrix: baseMatrix });
      }
      if (hasLid) {
        const lidMatrix = new THREE.Matrix4()
          .makeTranslation(shiftX, cfg.lidThicknessMm, 0)
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI));
        plateParts.push({ geometry: built.lidGeometry, matrix: lidMatrix });
      }
      const bytes = exportPartsToBinaryStl(plateParts);
      triggerStlDownload(bytes, `${slug}-print-plate.stl`);
      setExportNotice(
        `${slug}-print-plate.stl (${Math.round(bytes.byteLength / 1024)} KB)`,
      );
    } finally {
      built.baseGeometry.dispose();
      built.lidGeometry.dispose();
      built.mountsGeometry.dispose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isTh ? 'ชุดข้อมูลสร้างจริง Build Pack' : 'Project Build Pack'}
      data-testid="build-pack-modal"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-stone-950/45 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-xl border border-[#CDBEAA] bg-[#F2E8DA] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 px-5 py-3.5 border-b border-[#D6C6AF] bg-[#FAF3E6] shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#EA580C]">
              <Package className="w-4 h-4 shrink-0" />
              <span>{isTh ? 'Build Pack สำหรับประกอบจริง' : 'Hardware & 3D Case Build Pack'}</span>
            </div>
            <h2 className="font-display text-base font-bold text-stone-900 truncate mt-0.5">
              {subject.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={isTh ? 'ปิดหน้าต่าง Build Pack' : 'Close Build Pack'}
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-[#EAE0D0] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Summary Strip */}
        <div className="px-5 py-2.5 bg-[#EAE0D0]/70 border-b border-[#D6C6AF] flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-700 font-mono tabular-nums shrink-0">
          <span>{report.summary.primaryBoardName}</span>
          <span aria-hidden="true">·</span>
          <span>
            {report.summary.partCount} {isTh ? 'อุปกรณ์' : 'parts'} / {report.summary.wireCount}{' '}
            {isTh ? 'สายไฟ' : 'wires'}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {isTh ? report.summary.caseStyleTh : report.summary.caseStyleEn} (
            {report.summary.outerWidthMm}×{report.summary.outerLengthMm}×
            {report.summary.outerHeightMm} mm)
          </span>
          <span aria-hidden="true">·</span>
          <span>
            ~{report.summary.estFilamentGrams} g PLA
          </span>
        </div>

        {/* Tabs */}
        <div className="px-5 pt-3 shrink-0">
          <div className="inline-flex p-1 rounded-lg bg-[#E6D9C5] gap-1">
            <button
              type="button"
              onClick={() => setTab('bom')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                tab === 'bom'
                  ? 'bg-[#FAF3E6] text-stone-900 shadow-xs'
                  : 'text-stone-700 hover:text-stone-900'
              }`}
            >
              <Box className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>
                {isTh
                  ? `รายการอุปกรณ์และน็อต (${report.bom.length})`
                  : `Bill of Materials (${report.bom.length})`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTab('wiring')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                tab === 'wiring'
                  ? 'bg-[#FAF3E6] text-stone-900 shadow-xs'
                  : 'text-stone-700 hover:text-stone-900'
              }`}
            >
              <Cable className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>
                {isTh
                  ? `ตารางต่อสาย Pin-to-Pin (${report.wiring.length})`
                  : `Pin-to-Pin Wiring (${report.wiring.length})`}
              </span>
            </button>
          </div>
        </div>

        {/* Table Body */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {tab === 'bom' ? (
            <div className="rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] overflow-hidden">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#D6C6AF] bg-[#EAE0D0]/60 text-stone-600">
                    <th className="py-2 px-3 font-semibold">{isTh ? 'รายการ' : 'Item'}</th>
                    <th className="py-2 px-3 font-semibold">{isTh ? 'สเปก' : 'Spec'}</th>
                    <th className="py-2 px-3 font-semibold text-right">
                      {isTh ? 'จำนวน' : 'Qty'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2D4C0]">
                  {report.bom.map((row, idx) => (
                    <tr key={`${row.category}-${idx}`} className="hover:bg-[#F2E8DA]/60">
                      <td className="py-2 px-3 font-medium text-stone-900">
                        {isTh ? row.nameTh : row.nameEn}
                      </td>
                      <td className="py-2 px-3 text-stone-600 font-mono text-[11px]">
                        {row.spec || '-'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-stone-900 whitespace-nowrap">
                        {row.qty} {isTh ? row.unitTh : row.unitEn}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : report.wiring.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#CDBEAA] bg-[#FAF3E6] p-8 text-center text-xs text-stone-500">
              {isTh ? 'โปรเจกต์นี้ยังไม่ได้เชื่อมต่อสายไฟ' : 'No jumper wires connected in this project.'}
            </div>
          ) : (
            <div className="rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] overflow-hidden">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-[#D6C6AF] bg-[#EAE0D0]/60 text-stone-600">
                    <th className="py-2 px-3 font-semibold w-10">#</th>
                    <th className="py-2 px-3 font-semibold">{isTh ? 'ต้นทาง' : 'From Pin'}</th>
                    <th className="py-2 px-3 font-semibold">{isTh ? 'ปลายทาง' : 'To Pin'}</th>
                    <th className="py-2 px-3 font-semibold">{isTh ? 'สาย / หน้าที่' : 'Wire / Role'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2D4C0]">
                  {report.wiring.map((w) => (
                    <tr key={w.index} className="hover:bg-[#F2E8DA]/60">
                      <td className="py-2 px-3 font-mono tabular-nums text-stone-500">
                        {w.index}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] font-semibold text-stone-900">
                        {w.fromLabel}
                      </td>
                      <td className="py-2 px-3 font-mono text-[11px] font-semibold text-[#C2410C]">
                        {w.toLabel}
                      </td>
                      <td className="py-2 px-3 text-[11px] text-stone-600">{w.color}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer Export Actions */}
        <div className="px-5 py-3.5 border-t border-[#D6C6AF] bg-[#FAF3E6] space-y-2 shrink-0">
          {exportNotice && (
            <div className="text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
              {exportNotice}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={handleDownloadJson}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>{isTh ? 'ไฟล์โปรเจกต์ (.json)' : 'Project (.json)'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadGuide}
              data-testid="buildpack-download-bom"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isTh ? 'คู่มือ BOM & ต่อสาย (.md)' : 'BOM & Wiring (.md)'}</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadPrintPlateStl}
              data-testid="buildpack-download-stl"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{isTh ? 'ดาวน์โหลดไฟล์พิมพ์กล่อง 3D (.stl)' : 'Export 3D Print Plate (.stl)'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
