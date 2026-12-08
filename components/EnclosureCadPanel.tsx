'use client';

import React, { useState } from 'react';
import {
  Download,
  Plus,
  Trash2,
  Box,
  Layers,
  AlertTriangle,
  CheckCircle2,
  Maximize2,
  Wrench,
} from 'lucide-react';
import { computeAutoFitEnclosurePatch } from '@/lib/enclosureBuilder';
import type { UiCopy } from '@/lib/i18n/index';
import {
  computeRequiredInnerHeightMm,
  getRequiredHardwareEnvelope,
} from '@/lib/layoutPhysics';
import {
  BoardPose,
  CableExitSide,
  ComponentBracketStyle,
  CustomCutout,
  EnclosureConfig,
  EnclosureMetrics,
  EnclosureShapeProfile,
  EnclosureStyle,
  Language,
  LidStyle,
  MountAccessoryType,
  PcbMountType,
  PcbScrewSize,
  PlacedComponent,
  WireClearanceReport,
  WireClipAnchor,
  WireConnection,
  WireRouteSpec,
} from '@/lib/types';

interface EnclosureCadPanelProps {
  lang: Language;
  t: UiCopy;
  config: EnclosureConfig;
  metrics: EnclosureMetrics | null;
  boardPresent: boolean;
  boardPose: BoardPose;
  components: PlacedComponent[];
  extraWires?: WireConnection[];
  wireRoutes?: Record<string, WireRouteSpec>;
  wireClips?: WireClipAnchor[];
  wireFitReport?: WireClearanceReport | null;
  onAutoDressWires?: (strategy: 'low_profile' | 'perimeter_bus') => void;
  onExpandHeightForWires?: (targetHeightMm: number) => void;
  onChangeConfig: (patch: Partial<EnclosureConfig>) => void;
  onExportStl: (part: 'base' | 'lid' | 'mounts' | 'plate') => void;
  lastExportMessage: string | null;
  onOpenBuildPack?: () => void;
}

const CASE_STYLES: Array<{ id: EnclosureStyle; labelTh: string; labelEn: string }> = [
  { id: 'snap_fit', labelTh: 'ฝาล็อก Snap-Fit', labelEn: 'Snap-Fit Lip' },
  { id: 'screw_lid', labelTh: 'ขันสกรู M3 มุมกล่อง', labelEn: 'M3 Screw Bosses' },
  { id: 'flanged_mount', labelTh: 'มีหูยึดผนัง Flange', labelEn: 'Flanged Mount' },
  { id: 'sloped_console', labelTh: 'คอนโซลหน้าเอียง', labelEn: 'Sloped Console' },
  { id: 'split_ribbed', labelTh: 'กล่องเสริมครีบแข็งแรง', labelEn: 'Ribbed Heavy-Duty' },
  { id: 'desk_stand', labelTh: 'ขาตั้งโต๊ะ Desk Stand', labelEn: 'Desk Kickstand' },
  { id: 'open_frame', labelTh: 'ถาดเฟรมเปิด Open-Tray', labelEn: 'Open-Frame Tray' },
];

const SHAPE_PROFILES: Array<{
  id: EnclosureShapeProfile;
  labelTh: string;
  labelEn: string;
}> = [
  { id: 'rounded_rect', labelTh: 'มุมโค้งมน', labelEn: 'Rounded' },
  { id: 'chamfered_oct', labelTh: 'มุมตัด 45°', labelEn: 'Chamfer 45°' },
  { id: 'pill_stadium', labelTh: 'ทรงแคปซูล', labelEn: 'Pill / Stadium' },
];

const LID_STYLES: Array<{ id: LidStyle; labelTh: string; labelEn: string }> = [
  { id: 'solid', labelTh: 'ฝาเรียบมาตรฐาน', labelEn: 'Solid Flush' },
  { id: 'recessed_bezel', labelTh: 'กรอบขอบนูน Bezel', labelEn: 'Recessed Bezel' },
  { id: 'perforated_grille', labelTh: 'ตะแกรงระบายลม', labelEn: 'Perforated Grille' },
  { id: 'none', labelTh: 'ไม่สร้างฝา (เปิดบน)', labelEn: 'No Top Lid' },
];

const PCB_MOUNTS: Array<{ id: PcbMountType; labelTh: string; labelEn: string }> = [
  { id: 'snap_rails', labelTh: 'รางคลิป Snap Rails', labelEn: 'Snap-In Rails' },
  { id: 'standoff_m25', labelTh: 'เสาน็อตตามรู PCB', labelEn: 'PCB Screw Holes' },
  { id: 'slide_cradle', labelTh: 'รางสไลด์ Slide Cradle', labelEn: 'Slide Cradle' },
  { id: 'screw_clamps', labelTh: 'เสาน็อต + แคลมป์ล็อก', labelEn: 'Screw + Clamps' },
];

const SCREW_SIZES: Array<{ id: PcbScrewSize; label: string }> = [
  { id: 'M2', label: 'M2 (Ø1.9mm)' },
  { id: 'M2_5', label: 'M2.5 (Ø2.3mm)' },
  { id: 'M3', label: 'M3 (Ø2.9mm)' },
];

const BRACKET_STYLES: Array<{ id: ComponentBracketStyle; labelTh: string; labelEn: string }> = [
  { id: 'auto_cradle', labelTh: 'แท่นจับเฉพาะรุ่น', labelEn: 'Auto Cradles' },
  { id: 'pcb_screw_holes', labelTh: 'เสาน็อตตามรู PCB', labelEn: 'PCB Screw Holes' },
  { id: 'clip_pillars', labelTh: 'เสาคลิปล็อก 4 มุม', labelEn: 'Snap Pillars' },
  { id: 'cable_channels', labelTh: 'แท่น + รางเก็บสาย', labelEn: 'Cradle + Channels' },
];

const MOUNT_ACCESSORIES: Array<{
  id: MountAccessoryType;
  labelTh: string;
  labelEn: string;
}> = [
  { id: 'none', labelTh: 'ไม่มี', labelEn: 'None' },
  { id: 'wall_tabs', labelTh: 'หูยึดผนัง', labelEn: 'Wall Tabs' },
  { id: 'din_rail_clip', labelTh: 'คลิป DIN 35mm', labelEn: 'DIN Rail' },
  { id: 'cable_tie_anchors', labelTh: 'ห่วงรัดสายไฟ', labelEn: 'Zip-Tie Anchors' },
  { id: 'vesa_75', labelTh: 'จานยึด VESA 75', labelEn: 'VESA 75×75' },
  { id: 'desk_feet', labelTh: 'ขาตั้งเอียง 4 มุม', labelEn: 'Angled Desk Feet' },
];

const CABLE_EXITS: Array<{ id: CableExitSide; labelTh: string; labelEn: string }> = [
  { id: 'none', labelTh: 'ปิด', labelEn: 'None' },
  { id: 'back', labelTh: 'ด้านหลัง', labelEn: 'Back' },
  { id: 'left', labelTh: 'ซ้าย', labelEn: 'Left' },
  { id: 'right', labelTh: 'ขวา', labelEn: 'Right' },
];

const CASE_COLORS = ['#334155', '#18181B', '#E2E8F0', '#EA580C', '#0F766E', '#2563EB'];

export default function EnclosureCadPanel({
  lang,
  t,
  config,
  metrics,
  boardPresent,
  boardPose,
  components,
  extraWires,
  wireRoutes,
  wireClips,
  wireFitReport,
  onAutoDressWires,
  onExpandHeightForWires,
  onChangeConfig,
  onExportStl,
  lastExportMessage,
  onOpenBuildPack,
}: EnclosureCadPanelProps) {
  const [tab, setTab] = useState<'shell' | 'mounts' | 'cutouts'>('shell');

  const cornerClearance = config.style === 'screw_lid' ? 5.2 : 2.5;
  const env = getRequiredHardwareEnvelope(boardPose, boardPresent, components, cornerClearance);
  const minW = Math.max(36, env.empty ? 36 : env.minInnerWidthMm);
  const minL = Math.max(52, env.empty ? 52 : env.minInnerLengthMm);
  const minH = computeRequiredInnerHeightMm(config, env);

  const minOffX = env.empty ? -80 : Math.ceil(env.maxX - config.innerWidthMm / 2);
  const maxOffX = env.empty ? 80 : Math.floor(env.minX + config.innerWidthMm / 2);
  const minOffZ = env.empty ? -80 : Math.ceil(env.maxZ - config.innerLengthMm / 2);
  const maxOffZ = env.empty ? 80 : Math.floor(env.minZ + config.innerLengthMm / 2);

  const handleAutoFitOnce = () => {
    const patch = computeAutoFitEnclosurePatch(boardPose, components, config, boardPresent, {
      extraWires,
      wireRoutes,
      wireClips,
    });
    onChangeConfig(patch);
  };

  const addCustomCutout = () => {
    const newCutout: CustomCutout = {
      id: `cut-${Date.now()}`,
      label: `Cutout ${config.customCutouts.length + 1}`,
      surface: 'lid',
      shape: 'rect',
      offsetXMm: 0,
      offsetYMm: 0,
      widthMm: 16,
      heightMm: 10,
      diameterMm: 8,
    };
    onChangeConfig({ customCutouts: [...config.customCutouts, newCutout] });
  };

  const updateCutout = (id: string, patch: Partial<CustomCutout>) => {
    onChangeConfig({
      customCutouts: config.customCutouts.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  const removeCutout = (id: string) => {
    onChangeConfig({
      customCutouts: config.customCutouts.filter((c) => c.id !== id),
    });
  };

  return (
    <div className="flex flex-col h-full gap-3 overflow-y-auto pr-0.5">
      {/* Sub-tabs */}
      <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#E6D9C5] shrink-0">
        <button
          type="button"
          onClick={() => setTab('shell')}
          className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'shell'
              ? 'bg-[#FAF3E6] text-stone-900 shadow-sm'
              : 'text-stone-700 hover:text-stone-900'
          }`}
        >
          <Box className="w-3.5 h-3.5" />
          <span>{lang === 'th' ? 'ตัวกล่อง & ขนาด' : 'Shell & Size'}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('mounts')}
          className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'mounts'
              ? 'bg-[#FAF3E6] text-stone-900 shadow-sm'
              : 'text-stone-700 hover:text-stone-900'
          }`}
        >
          <Wrench className="w-3.5 h-3.5" />
          <span>{lang === 'th' ? 'ตัวยึด & ขาจับ' : 'Mounts & Clips'}</span>
        </button>
        <button
          type="button"
          onClick={() => setTab('cutouts')}
          className={`inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
            tab === 'cutouts'
              ? 'bg-[#FAF3E6] text-stone-900 shadow-sm'
              : 'text-stone-700 hover:text-stone-900'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>{lang === 'th' ? 'ช่องเจาะ & STL' : 'Cutouts'}</span>
        </button>
      </div>

      {wireFitReport && wireFitReport.wireCount > 0 && (
        <div
          data-testid="wire-enclosure-fit-card"
          className={`rounded-xl border p-3 space-y-2 shrink-0 ${
            wireFitReport.fitsInsideEnclosure
              ? 'border-emerald-300 bg-emerald-50/80 text-emerald-950'
              : 'border-red-300 bg-red-50/85 text-red-950'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              {wireFitReport.fitsInsideEnclosure ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0">
                <div className="text-xs font-bold leading-tight">
                  {wireFitReport.fitsInsideEnclosure
                    ? lang === 'th'
                      ? 'เช็คระยะสายไฟกับฝาปิด: ปิดฝาได้พอดี'
                      : 'Wire & Lid Clearance: Fits Cleanly'
                    : lang === 'th'
                      ? `พบสาย/ปลั๊กชนกล่อง ${wireFitReport.collidingSegments.length} จุด — ปิดฝาไม่ได้`
                      : `Lid Interference (${wireFitReport.collidingSegments.length} conflict${wireFitReport.collidingSegments.length > 1 ? 's' : ''})`}
                </div>
                <div className="text-[11px] font-mono tabular-nums opacity-85 mt-0.5">
                  {wireFitReport.enclosureRoofClearanceMm < 900
                    ? lang === 'th'
                      ? `ยอดสาย ${wireFitReport.peakWireYmm}mm · ช่องว่างใต้ฝา ${wireFitReport.enclosureRoofClearanceMm >= 0 ? '+' : ''}${wireFitReport.enclosureRoofClearanceMm}mm`
                      : `Peak wire ${wireFitReport.peakWireYmm}mm · Roof margin ${wireFitReport.enclosureRoofClearanceMm >= 0 ? '+' : ''}${wireFitReport.enclosureRoofClearanceMm}mm`
                    : lang === 'th'
                      ? `ยอดสายสูงสุด ${wireFitReport.peakWireYmm}mm (กล่องแบบเปิดบน)`
                      : `Peak wire ${wireFitReport.peakWireYmm}mm (open top)`}
                </div>
              </div>
            </div>
          </div>

          {!wireFitReport.fitsInsideEnclosure && wireFitReport.collidingSegments.length > 0 && (
            <div className="space-y-1.5 pt-1 border-t border-red-200/80">
              {wireFitReport.collidingSegments.slice(0, 3).map((issue, idx) => (
                <div key={`${issue.wireId}-${idx}`} className="text-[11px] leading-snug">
                  <span className="font-mono font-semibold">{issue.wireLabel}</span>:{' '}
                  <span>{lang === 'th' ? issue.causeTh : issue.causeEn}</span>
                </div>
              ))}
              {wireFitReport.collidingSegments.length > 3 && (
                <div className="text-[10.5px] opacity-75">
                  {lang === 'th'
                    ? `...และอีก ${wireFitReport.collidingSegments.length - 3} จุด`
                    : `...+${wireFitReport.collidingSegments.length - 3} more`}
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {wireFitReport.collidingSegments.some((c) => c.physicallyFixableByReroute) &&
                  onAutoDressWires && (
                    <button
                      type="button"
                      data-testid="fit-card-low-profile-btn"
                      onClick={() => onAutoDressWires('low_profile')}
                      className="px-2.5 py-1 rounded-md bg-stone-900 hover:bg-stone-800 text-white text-[11px] font-semibold cursor-pointer"
                    >
                      {lang === 'th' ? 'ดัดสาย Low-Profile' : 'Low-Profile Dress'}
                    </button>
                  )}
                {onExpandHeightForWires &&
                  wireFitReport.requiredInnerHeightForWiresMm > config.innerHeightMm && (
                    <button
                      type="button"
                      data-testid="fit-card-expand-height-btn"
                      onClick={() =>
                        onExpandHeightForWires(wireFitReport.requiredInnerHeightForWiresMm)
                      }
                      className="px-2.5 py-1 rounded-md bg-[#EA580C] hover:bg-[#C2410C] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      {lang === 'th'
                        ? `เพิ่มความสูงเป็น ${wireFitReport.requiredInnerHeightForWiresMm}mm`
                        : `Expand Height to ${wireFitReport.requiredInnerHeightForWiresMm}mm`}
                    </button>
                  )}
              </div>
            </div>
          )}

          {wireFitReport.bendRadiusWarnings.length > 0 && (
            <div className="text-[11px] text-amber-900 bg-amber-100/80 border border-amber-300 rounded-md px-2 py-1">
              {lang === 'th'
                ? `คำเตือนการดัดสาย: ${wireFitReport.bendRadiusWarnings.length} เส้นโค้งแคบกว่า 2.8mm`
                : `Bend radius warning: ${wireFitReport.bendRadiusWarnings.length} wire(s) tighter than 2.8mm`}
            </div>
          )}
        </div>
      )}

      {tab === 'shell' && (
        <div className="space-y-3.5">
          {/* Style & Profile Selectors */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-stone-700">{t.caseStyle}</div>
            <div className="grid grid-cols-2 gap-1.5">
              {CASE_STYLES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onChangeConfig({ style: s.id })}
                  className={`px-2.5 py-2 rounded-lg border text-xs font-medium text-left transition-colors cursor-pointer ${
                    config.style === s.id
                      ? 'border-[#EA580C] bg-orange-50 text-[#C2410C] font-semibold'
                      : 'border-[#D6C6AF] bg-[#FAF3E6] text-stone-700 hover:border-[#CDBEAA] hover:bg-[#FDF8EE]'
                  }`}
                >
                  {lang === 'th' ? s.labelTh : s.labelEn}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-1.5 pt-1">
              {SHAPE_PROFILES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onChangeConfig({ shapeProfile: p.id })}
                  className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium text-center transition-colors cursor-pointer ${
                    config.shapeProfile === p.id
                      ? 'border-stone-900 bg-stone-900 text-white font-semibold'
                      : 'border-[#D6C6AF] bg-[#FAF3E6] text-stone-700 hover:border-[#CDBEAA] hover:bg-[#FDF8EE]'
                  }`}
                >
                  {lang === 'th' ? p.labelTh : p.labelEn}
                </button>
              ))}
            </div>

            {config.style !== 'open_frame' && (
              <div className="pt-1 space-y-1.5">
                <div className="text-xs font-semibold text-stone-700">{t.lidStyleLabel}</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {LID_STYLES.map((ls) => (
                    <button
                      key={ls.id}
                      type="button"
                      onClick={() => onChangeConfig({ lidStyle: ls.id })}
                      className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium text-center transition-colors cursor-pointer ${
                        (config.lidStyle ?? 'solid') === ls.id
                          ? 'border-[#EA580C] bg-orange-50 text-[#C2410C] font-semibold'
                          : 'border-[#D6C6AF] bg-[#FAF3E6] text-stone-700 hover:border-[#CDBEAA] hover:bg-[#FDF8EE]'
                      }`}
                    >
                      {lang === 'th' ? ls.labelTh : ls.labelEn}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Hardware-Clamped Inner Dimensions + Box Center Offset */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-stone-800">{t.innerDims}</div>
                <div className="text-[10px] text-stone-500 font-mono">
                  Min: {minW}×{minL}×{minH}mm
                </div>
              </div>
              <button
                type="button"
                onClick={handleAutoFitOnce}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-800 cursor-pointer shrink-0"
              >
                <Maximize2 className="w-3 h-3 text-[#EA580C]" />
                <span>{t.autoFitOnce}</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="block space-y-1">
                <span className="text-[11px] text-stone-500">Width X (≥{minW})</span>
                <input
                  type="number"
                  min={minW}
                  max={300}
                  value={config.innerWidthMm}
                  onChange={(e) => onChangeConfig({ innerWidthMm: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs font-mono tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-stone-500">Length Z (≥{minL})</span>
                <input
                  type="number"
                  min={minL}
                  max={300}
                  value={config.innerLengthMm}
                  onChange={(e) => onChangeConfig({ innerLengthMm: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs font-mono tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] text-stone-500">Height Y (≥{minH})</span>
                <input
                  type="number"
                  min={minH}
                  max={160}
                  value={config.innerHeightMm}
                  onChange={(e) => onChangeConfig({ innerHeightMm: Number(e.target.value) })}
                  className="w-full px-2 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] text-xs font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-1 border-t border-[#E2D4C0]">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>Offset X</span>
                  <span className="font-mono tabular-nums">{config.offsetXMm}mm</span>
                </div>
                <input
                  type="range"
                  min={Math.min(minOffX, maxOffX)}
                  max={Math.max(minOffX, maxOffX)}
                  step={1}
                  value={config.offsetXMm}
                  onChange={(e) => onChangeConfig({ offsetXMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>Offset Z</span>
                  <span className="font-mono tabular-nums">{config.offsetZMm}mm</span>
                </div>
                <input
                  type="range"
                  min={Math.min(minOffZ, maxOffZ)}
                  max={Math.max(minOffZ, maxOffZ)}
                  step={1}
                  value={config.offsetZMm}
                  onChange={(e) => onChangeConfig({ offsetZMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>
            </div>

            {config.style === 'sloped_console' && (
              <label className="block space-y-1 pt-1 border-t border-[#E2D4C0]">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.slopeDrop}</span>
                  <span className="font-mono tabular-nums">{config.slopeDropMm}mm</span>
                </div>
                <input
                  type="range"
                  min={2}
                  max={Math.max(4, config.innerHeightMm - 12)}
                  step={1}
                  value={config.slopeDropMm}
                  onChange={(e) => onChangeConfig({ slopeDropMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>
            )}

            <div className="grid grid-cols-2 gap-3 pt-1 border-t border-[#E2D4C0]">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.wallThickness}</span>
                  <span className="font-mono tabular-nums">{config.wallThicknessMm.toFixed(1)}mm</span>
                </div>
                <input
                  type="range"
                  min={1.4}
                  max={5.0}
                  step={0.2}
                  value={config.wallThicknessMm}
                  onChange={(e) => onChangeConfig({ wallThicknessMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.floorThickness}</span>
                  <span className="font-mono tabular-nums">{config.floorThicknessMm.toFixed(1)}mm</span>
                </div>
                <input
                  type="range"
                  min={1.4}
                  max={5.0}
                  step={0.2}
                  value={config.floorThicknessMm}
                  onChange={(e) => onChangeConfig({ floorThicknessMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.lidThickness}</span>
                  <span className="font-mono tabular-nums">{config.lidThicknessMm.toFixed(1)}mm</span>
                </div>
                <input
                  type="range"
                  min={1.4}
                  max={5.0}
                  step={0.2}
                  value={config.lidThicknessMm}
                  onChange={(e) => onChangeConfig({ lidThicknessMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.cornerRadius}</span>
                  <span className="font-mono tabular-nums">{config.cornerRadiusMm.toFixed(1)}mm</span>
                </div>
                <input
                  type="range"
                  min={2.5}
                  max={14.0}
                  step={0.5}
                  value={config.cornerRadiusMm}
                  onChange={(e) => onChangeConfig({ cornerRadiusMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.lidTolerance}</span>
                  <span className="font-mono tabular-nums">{config.toleranceMm.toFixed(2)}mm</span>
                </div>
                <input
                  type="range"
                  min={0.1}
                  max={0.6}
                  step={0.05}
                  value={config.toleranceMm}
                  onChange={(e) => onChangeConfig({ toleranceMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{t.lipHeight}</span>
                  <span className="font-mono tabular-nums">{config.lipHeightMm.toFixed(1)}mm</span>
                </div>
                <input
                  type="range"
                  min={1.0}
                  max={6.0}
                  step={0.2}
                  value={config.lipHeightMm}
                  onChange={(e) => onChangeConfig({ lipHeightMm: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>
            </div>
          </div>

          {/* Filament Color Swatches */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-700">Base PLA Color</span>
              <div className="flex items-center gap-1.5">
                {CASE_COLORS.map((c) => (
                  <button
                    key={`base-${c}`}
                    type="button"
                    aria-label={`Base filament color ${c}`}
                    onClick={() => onChangeConfig({ caseColorHex: c })}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full border cursor-pointer ${
                      config.caseColorHex === c
                        ? 'ring-2 ring-[#EA580C] ring-offset-1 border-stone-900'
                        : 'border-stone-300'
                    }`}
                  />
                ))}
              </div>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-stone-700">Lid PLA Color</span>
              <div className="flex items-center gap-1.5">
                {CASE_COLORS.map((c) => (
                  <button
                    key={`lid-${c}`}
                    type="button"
                    aria-label={`Lid filament color ${c}`}
                    onClick={() => onChangeConfig({ lidColorHex: c })}
                    style={{ backgroundColor: c }}
                    className={`w-5 h-5 rounded-full border cursor-pointer ${
                      config.lidColorHex === c
                        ? 'ring-2 ring-[#EA580C] ring-offset-1 border-stone-900'
                        : 'border-stone-300'
                    }`}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'mounts' && (
        <div className="space-y-3">
          {/* ESP32 PCB Mount Architecture */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-800">{t.pcbMountLabel}</span>
              <input
                type="checkbox"
                checked={config.includePcbStandoffs}
                onChange={(e) => onChangeConfig({ includePcbStandoffs: e.target.checked })}
                className="w-4 h-4 accent-[#EA580C]"
              />
            </div>

            {config.includePcbStandoffs && (
              <>
                <div className="grid grid-cols-2 gap-1.5">
                  {PCB_MOUNTS.map((pm) => (
                    <button
                      key={pm.id}
                      type="button"
                      onClick={() => onChangeConfig({ pcbMountType: pm.id })}
                      className={`px-2 py-2 rounded-lg border text-[11px] font-medium text-center transition-colors cursor-pointer ${
                        config.pcbMountType === pm.id
                          ? 'border-[#0F766E] bg-teal-50 text-[#0F766E] font-semibold'
                          : 'border-[#D6C6AF] bg-[#F2E8DA] text-stone-700 hover:border-[#CDBEAA]'
                      }`}
                    >
                      {lang === 'th' ? pm.labelTh : pm.labelEn}
                    </button>
                  ))}
                </div>
                <label className="block space-y-1 pt-1">
                  <div className="flex justify-between text-[11px] text-stone-600">
                    <span>{t.standoffHeight}</span>
                    <span className="font-mono tabular-nums">{config.standoffHeightMm.toFixed(1)}mm</span>
                  </div>
                  <input
                    type="range"
                    min={1.0}
                    max={12.0}
                    step={0.5}
                    value={config.standoffHeightMm}
                    onChange={(e) => onChangeConfig({ standoffHeightMm: Number(e.target.value) })}
                    className="w-full accent-[#EA580C]"
                  />
                </label>
              </>
            )}
          </div>

          {/* Per-Component Printable Brackets */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3 space-y-2.5">
            <label className="flex items-center justify-between gap-2 text-xs font-semibold text-stone-800 cursor-pointer">
              <span>{t.compBracketsLabel}</span>
              <input
                type="checkbox"
                checked={config.includeComponentBrackets}
                onChange={(e) => onChangeConfig({ includeComponentBrackets: e.target.checked })}
                className="w-4 h-4 accent-[#EA580C]"
              />
            </label>
            {config.includeComponentBrackets && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-stone-600">
                  {t.compBracketStyleLabel}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {BRACKET_STYLES.map((bs) => (
                    <button
                      key={bs.id}
                      type="button"
                      onClick={() => onChangeConfig({ componentBracketStyle: bs.id })}
                      className={`px-2 py-1.5 rounded-lg border text-[10px] font-medium text-center transition-colors cursor-pointer ${
                        (config.componentBracketStyle ?? 'auto_cradle') === bs.id
                          ? 'border-[#0F766E] bg-teal-50 text-[#0F766E] font-semibold'
                          : 'border-[#D6C6AF] bg-[#F2E8DA] text-stone-700 hover:border-[#CDBEAA]'
                      }`}
                    >
                      {lang === 'th' ? bs.labelTh : bs.labelEn}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {(config.pcbMountType === 'standoff_m25' ||
              config.pcbMountType === 'screw_clamps' ||
              (config.componentBracketStyle ?? 'auto_cradle') === 'pcb_screw_holes') && (
              <div className="space-y-1.5 pt-1 border-t border-[#E2D4C0]">
                <div className="text-[11px] font-medium text-stone-600">
                  {t.pcbScrewSizeLabel}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {SCREW_SIZES.map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => onChangeConfig({ pcbScrewSize: sc.id })}
                      className={`px-1.5 py-1.5 rounded-lg border text-[10px] font-mono font-medium text-center transition-colors cursor-pointer ${
                        (config.pcbScrewSize ?? 'M2_5') === sc.id
                          ? 'border-[#EA580C] bg-orange-50 text-[#C2410C] font-semibold'
                          : 'border-[#D6C6AF] bg-[#F2E8DA] text-stone-700 hover:border-[#CDBEAA]'
                      }`}
                    >
                      {sc.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <p className="text-[11px] text-stone-500 leading-relaxed">
              {lang === 'th'
                ? 'เลือกยึดด้วยเสาน็อตตรงตามรู PCB จริง (M2 / M2.5 / M3), แท่นจับเฉพาะรุ่น, เสาคลิปล็อก 4 มุม หรือรางเก็บสายไฟ'
                : 'Mount modules via true PCB screw-hole standoffs (M2/M2.5/M3), custom cradles, snap pillars, or wire channels.'}
            </p>
          </div>

          {/* External / Cable Mounting Accessories */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3 space-y-2">
            <div className="text-xs font-semibold text-stone-800">{t.mountAccessoryLabel}</div>
            <div className="grid grid-cols-2 gap-1.5">
              {MOUNT_ACCESSORIES.map((acc) => (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => onChangeConfig({ mountAccessory: acc.id })}
                  className={`px-2.5 py-2 rounded-lg border text-[11px] font-medium text-center transition-colors cursor-pointer ${
                    config.mountAccessory === acc.id
                      ? 'border-[#0F766E] bg-teal-50 text-[#0F766E] font-semibold'
                      : 'border-[#D6C6AF] bg-[#F2E8DA] text-stone-700 hover:border-[#CDBEAA]'
                  }`}
                >
                  {lang === 'th' ? acc.labelTh : acc.labelEn}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {tab === 'cutouts' && (
        <div className="space-y-3">
          {/* Feature & USB Cutout Tuning */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3 space-y-2.5">
            <div className="text-xs font-semibold text-stone-700">{t.features}</div>
            {[
              { key: 'includeUsbCutout', label: t.usbCutout },
              { key: 'autoComponentCutouts', label: t.autoCutouts },
              { key: 'includeVentSlots', label: t.ventSlots },
              { key: 'translucentLid', label: t.translucentLid },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center justify-between text-xs text-stone-700 cursor-pointer"
              >
                <span>{item.label}</span>
                <input
                  type="checkbox"
                  checked={Boolean(config[item.key as keyof EnclosureConfig])}
                  onChange={(e) => onChangeConfig({ [item.key]: e.target.checked })}
                  className="w-4 h-4 accent-[#EA580C]"
                />
              </label>
            ))}

            {config.includeUsbCutout && (
              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-[#E2D4C0] text-[11px]">
                <label className="block">
                  <span className="text-stone-500">USB Offset X</span>
                  <input
                    type="number"
                    value={config.usbCutoutOffsetXMm}
                    onChange={(e) =>
                      onChangeConfig({ usbCutoutOffsetXMm: Number(e.target.value) })
                    }
                    className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-stone-500">USB W (mm)</span>
                  <input
                    type="number"
                    min={6}
                    max={30}
                    step={0.5}
                    value={config.usbCutoutWidthMm}
                    onChange={(e) =>
                      onChangeConfig({ usbCutoutWidthMm: Number(e.target.value) })
                    }
                    className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] font-mono"
                  />
                </label>
                <label className="block">
                  <span className="text-stone-500">USB H (mm)</span>
                  <input
                    type="number"
                    min={3}
                    max={20}
                    step={0.5}
                    value={config.usbCutoutHeightMm}
                    onChange={(e) =>
                      onChangeConfig({ usbCutoutHeightMm: Number(e.target.value) })
                    }
                    className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] font-mono"
                  />
                </label>
              </div>
            )}

            {config.includeVentSlots && (
              <label className="block space-y-1 pt-1 border-t border-[#E2D4C0]">
                <div className="flex justify-between text-[11px] text-stone-600">
                  <span>{lang === 'th' ? 'จำนวนช่องระบายอากาศ' : 'Vent Slot Count'}</span>
                  <span className="font-mono tabular-nums">{config.ventCount}</span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={8}
                  step={1}
                  value={config.ventCount}
                  onChange={(e) => onChangeConfig({ ventCount: Number(e.target.value) })}
                  className="w-full accent-[#EA580C]"
                />
              </label>
            )}

            {/* Side Cable Pass-Through Slot */}
            <div className="pt-2 border-t border-[#E2D4C0] space-y-1.5">
              <div className="text-[11px] font-semibold text-stone-700">{t.cableExitLabel}</div>
              <div className="grid grid-cols-4 gap-1">
                {CABLE_EXITS.map((ce) => (
                  <button
                    key={ce.id}
                    type="button"
                    onClick={() => onChangeConfig({ cableExitSide: ce.id })}
                    className={`py-1 px-1.5 rounded border text-[10px] font-medium cursor-pointer ${
                      (config.cableExitSide ?? 'none') === ce.id
                        ? 'border-[#EA580C] bg-orange-50 text-[#C2410C] font-semibold'
                        : 'border-[#D6C6AF] bg-[#F2E8DA] text-stone-700'
                    }`}
                  >
                    {lang === 'th' ? ce.labelTh : ce.labelEn}
                  </button>
                ))}
              </div>
              {(config.cableExitSide ?? 'none') !== 'none' && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-stone-600">
                    <span>{lang === 'th' ? 'ความกว้างช่องสาย' : 'Slot Width'}</span>
                    <span className="font-mono tabular-nums">{config.cableExitWidthMm ?? 10}mm</span>
                  </div>
                  <input
                    type="range"
                    min={6}
                    max={28}
                    step={1}
                    value={config.cableExitWidthMm ?? 10}
                    onChange={(e) => onChangeConfig({ cableExitWidthMm: Number(e.target.value) })}
                    className="w-full accent-[#EA580C]"
                  />
                </label>
              )}
            </div>
          </div>

          {/* Custom Cutouts on All 6 Surfaces */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-700">
                {t.customCutouts} ({config.customCutouts.length})
              </span>
              <button
                type="button"
                onClick={addCustomCutout}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-xs font-medium text-stone-800 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t.addCutout}</span>
              </button>
            </div>

            {config.customCutouts.map((cc) => (
              <div
                key={cc.id}
                className="p-2.5 rounded-lg border border-[#D6C6AF] bg-[#F2E8DA] space-y-2"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <select
                    value={cc.surface}
                    onChange={(e) =>
                      updateCutout(cc.id, {
                        surface: e.target.value as CustomCutout['surface'],
                      })
                    }
                    className="px-2 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] text-xs"
                  >
                    <option value="lid">Top Lid</option>
                    <option value="front">Front (+Z)</option>
                    <option value="back">Back (-Z)</option>
                    <option value="left">Left (-X)</option>
                    <option value="right">Right (+X)</option>
                    <option value="floor">Floor (Bottom)</option>
                  </select>
                  <select
                    value={cc.shape}
                    onChange={(e) =>
                      updateCutout(cc.id, {
                        shape: e.target.value as CustomCutout['shape'],
                      })
                    }
                    className="px-2 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] text-xs"
                  >
                    <option value="circle">Circle</option>
                    <option value="rect">Rectangle</option>
                    <option value="slot">Rounded Slot</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => removeCutout(cc.id)}
                    aria-label={`Remove ${cc.label}`}
                    className="p-1 text-stone-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-4 gap-1.5 text-[11px]">
                  <label className="block">
                    <span className="text-stone-500">X (mm)</span>
                    <input
                      type="number"
                      value={cc.offsetXMm}
                      onChange={(e) =>
                        updateCutout(cc.id, { offsetXMm: Number(e.target.value) })
                      }
                      className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] font-mono"
                    />
                  </label>
                  <label className="block">
                    <span className="text-stone-500">Y/Z (mm)</span>
                    <input
                      type="number"
                      value={cc.offsetYMm}
                      onChange={(e) =>
                        updateCutout(cc.id, { offsetYMm: Number(e.target.value) })
                      }
                      className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] font-mono"
                    />
                  </label>
                  {cc.shape === 'circle' ? (
                    <label className="block col-span-2">
                      <span className="text-stone-500">Ø Dia (mm)</span>
                      <input
                        type="number"
                        min={2}
                        max={60}
                        value={cc.diameterMm}
                        onChange={(e) =>
                          updateCutout(cc.id, { diameterMm: Number(e.target.value) })
                        }
                        className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] font-mono"
                      />
                    </label>
                  ) : (
                    <>
                      <label className="block">
                        <span className="text-stone-500">W (mm)</span>
                        <input
                          type="number"
                          min={2}
                          max={90}
                          value={cc.widthMm}
                          onChange={(e) =>
                            updateCutout(cc.id, { widthMm: Number(e.target.value) })
                          }
                          className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] font-mono"
                        />
                      </label>
                      <label className="block">
                        <span className="text-stone-500">H (mm)</span>
                        <input
                          type="number"
                          min={2}
                          max={90}
                          value={cc.heightMm}
                          onChange={(e) =>
                            updateCutout(cc.id, { heightMm: Number(e.target.value) })
                          }
                          className="w-full px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#FAF3E6] font-mono"
                        />
                      </label>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Printability Metrics & STL Export */}
      {metrics && (
        <div className="mt-auto rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] p-3 space-y-2.5 shrink-0">
          <div className="text-xs font-semibold text-stone-800">{t.printMetrics}</div>
          <div className="grid grid-cols-2 gap-y-1 gap-x-3 text-xs">
            <div className="text-stone-500">{t.outerSize}</div>
            <div className="font-mono tabular-nums text-right font-semibold text-stone-900">
              {metrics.outerWidthMm} × {metrics.outerLengthMm} × {metrics.outerHeightMm} mm
            </div>
            <div className="text-stone-500">{t.estWeight}</div>
            <div className="font-mono tabular-nums text-right text-stone-800">
              {metrics.totalFilamentGrams} g (
              {(metrics.baseVolumeCm3 + metrics.lidVolumeCm3 + metrics.mountsVolumeCm3).toFixed(1)} cm³)
            </div>
            <div className="text-stone-500">{t.estTime}</div>
            <div className="font-mono tabular-nums text-right text-stone-800">
              ~{metrics.estimatedPrintMinutes} min
            </div>
            <div className="text-stone-500">{t.triangles}</div>
            <div className="font-mono tabular-nums text-right text-stone-800">
              {(
                metrics.baseTriangleCount +
                metrics.lidTriangleCount +
                metrics.mountsTriangleCount
              ).toLocaleString()}
            </div>
          </div>

          {metrics.warnings.length > 0 && (
            <div className="p-2 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-1">
              {metrics.warnings.map((w, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {lastExportMessage && (
            <div className="flex items-center gap-1.5 p-2 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>{lastExportMessage}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => onExportStl('plate')}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>{t.exportPlateStl}</span>
            </button>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => onExportStl('base')}
                className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-stone-800 text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3 h-3 shrink-0" />
                <span>{t.exportBaseStl}</span>
              </button>
              <button
                type="button"
                disabled={config.style === 'open_frame' || config.lidStyle === 'none'}
                onClick={() => onExportStl('lid')}
                className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] disabled:opacity-40 text-stone-800 text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3 h-3 shrink-0" />
                <span>{t.exportLidStl}</span>
              </button>
              <button
                type="button"
                disabled={(metrics.mountsTriangleCount ?? 0) === 0}
                onClick={() => onExportStl('mounts')}
                className="inline-flex items-center justify-center gap-1 px-2 py-2 rounded-lg border border-[#0F766E]/40 bg-teal-50 hover:bg-teal-100 disabled:opacity-40 text-[#0F766E] text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3 h-3 shrink-0" />
                <span>{t.exportMountsStl}</span>
              </button>
            </div>
            {onOpenBuildPack && (
              <button
                type="button"
                onClick={onOpenBuildPack}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-stone-800 text-[11px] font-semibold transition-colors cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-[#EA580C]" />
                <span>
                  {lang === 'th'
                    ? 'เปิด Build Pack (BOM น็อต M2/M3 + ผังสาย + STL)'
                    : 'Open Build Pack (BOM + Wiring + STL)'}
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
