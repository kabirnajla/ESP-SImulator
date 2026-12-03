'use client';

import React, { useEffect, useState } from 'react';
import {
  Plus,
  Trash2,
  RotateCw,
  Cpu,
  Move,
  Cable,
  MousePointer2,
  Compass,
  Crosshair,
  RectangleVertical,
  Info,
} from 'lucide-react';
import { COMPONENT_CATALOG, SELECTABLE_GPIO_PINS } from '@/lib/esp32Pinout';
import type { UiCopy } from '@/lib/i18n/index';
import { renderCatalogThumbnails } from '@/lib/thumbnailRenderer';
import {
  BoardPose,
  ComponentType,
  Language,
  PlacedComponent,
  SelectionTarget,
  WireConnection,
  WireEndpointRef,
} from '@/lib/types';
import type { InteractionTool, WireEndpoint } from './Workbench3D';

interface ComponentBuilderPanelProps {
  lang: Language;
  t: UiCopy;
  boardPresent: boolean;
  boardPose: BoardPose;
  onUpdateBoardPose: (pose: BoardPose) => void;
  onRestoreBoard: () => void;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  selection: SelectionTarget;
  onSelect: (target: SelectionTarget, focusCamera?: boolean) => void;
  onFocusSelected: () => void;
  onDeleteSelected: () => void;
  onAddComponent: (type: ComponentType) => void;
  onUpdateComponent: (id: string, patch: Partial<PlacedComponent>) => void;
  onRemoveComponent: (id: string) => void;
  onDisconnectWire: (compId: string, pinKey: string) => void;
  onDisconnectExtraWire: (wireId: string) => void;
  interactionTool: InteractionTool;
  onChangeTool: (tool: InteractionTool) => void;
  pendingWireFrom: WireEndpoint | null;
}

const LED_COLORS = ['#EF4444', '#10B981', '#3B82F6', '#F59E0B', '#F8FAFC'];

const CATEGORIES = [
  { id: 'all', th: 'ทั้งหมด', en: 'All' },
  { id: 'board', th: 'บอร์ด/SD', en: 'Boards' },
  { id: 'display', th: 'จอภาพ', en: 'Displays' },
  { id: 'sensor', th: 'เซนเซอร์', en: 'Sensors' },
  { id: 'output', th: 'ไฟ/เสียง', en: 'Output' },
  { id: 'input', th: 'ปุ่ม/วอลุ่ม', en: 'Input' },
  { id: 'actuator', th: 'มอเตอร์/แขนกล', en: 'Actuators' },
  { id: 'prop', th: 'วัตถุจำลอง', en: 'Test Props' },
  { id: 'power', th: 'พลังงาน', en: 'Power' },
] as const;

function formatWireEndpoint(ep: WireEndpointRef, components: PlacedComponent[]): string {
  if (ep.kind === 'esp32') {
    return `ESP32.${ep.pinLabel}`;
  }
  const comp = components.find((c) => c.id === ep.compId);
  return `${comp?.label ?? ep.compId}.${ep.pinKey}`;
}

export default function ComponentBuilderPanel({
  lang,
  t,
  boardPresent,
  boardPose,
  onUpdateBoardPose,
  onRestoreBoard,
  components,
  extraWires,
  selection,
  onSelect,
  onFocusSelected,
  onDeleteSelected,
  onAddComponent,
  onUpdateComponent,
  onRemoveComponent,
  onDisconnectWire,
  onDisconnectExtraWire,
  interactionTool,
  onChangeTool,
  pendingWireFrom,
}: ComponentBuilderPanelProps) {
  const [catFilter, setCatFilter] = useState<string>('all');
  const [thumbnails, setThumbnails] = useState<Partial<Record<ComponentType, string>>>({});

  useEffect(() => {
    let active = true;
    const types = Object.keys(COMPONENT_CATALOG) as ComponentType[];
    void renderCatalogThumbnails(types).then((urls) => {
      if (active && urls) setThumbnails(urls);
    });
    return () => {
      active = false;
    };
  }, []);

  const isBoardSelected = selection?.kind === 'esp32';
  const isWireSelected = selection?.kind === 'wire';
  const isExtraWireSelected = selection?.kind === 'extra_wire';
  const selectedWireComp = isWireSelected
    ? components.find((c) => c.id === selection.compId) ?? null
    : null;
  const selectedExtraWire = isExtraWireSelected
    ? extraWires.find((w) => w.id === selection.id) ?? null
    : null;
  const selectedComp =
    selection?.kind === 'comp'
      ? components.find((c) => c.id === selection.id) ?? null
      : null;

  const filteredCatalog = (Object.keys(COMPONENT_CATALOG) as ComponentType[]).filter(
    (type) => catFilter === 'all' || COMPONENT_CATALOG[type].category === catFilter,
  );

  // Build flat wire list for inspection & deletion
  const wireList: Array<{ compId: string; compLabel: string; pinKey: string; espPin: string }> = [];
  if (boardPresent) {
    for (const c of components) {
      for (const [pinKey, espPin] of Object.entries(c.pinMap)) {
        if (!espPin) continue;
        wireList.push({
          compId: c.id,
          compLabel: c.label,
          pinKey,
          espPin,
        });
      }
    }
  }

  return (
    <div className="flex flex-col h-full gap-3.5 overflow-y-auto pr-0.5">
      {/* 3D Workbench Tool Switcher */}
      <div className="rounded-xl border border-[#E5E0D5] bg-white p-2.5 space-y-2">
        <div className="grid grid-cols-3 gap-1.5">
          {(
            [
              { id: 'orbit', label: t.orbitTool, icon: MousePointer2 },
              { id: 'move', label: t.moveTool, icon: Move },
              { id: 'wire', label: t.wireTool, icon: Cable },
            ] as const
          ).map((tool) => {
            const Icon = tool.icon;
            const active = interactionTool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onChangeTool(tool.id)}
                className={`inline-flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#EA580C] text-white'
                    : 'bg-[#FAF8F3] text-stone-700 border border-[#E5E0D5] hover:bg-stone-100'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tool.label}</span>
              </button>
            );
          })}
        </div>
        <div className="text-[11px] text-stone-600 px-1 leading-snug">
          {interactionTool === 'wire'
            ? pendingWireFrom
              ? lang === 'th'
                ? `เลือกต้นทาง ${formatWireEndpoint(pendingWireFrom, components)} แล้ว — คลิกขาใดก็ได้บน ESP32, Breadboard หรืออุปกรณ์เพื่อเชื่อมสาย`
                : `Picked ${formatWireEndpoint(pendingWireFrom, components)} — click any pin on ESP32, Breadboard, or modules to connect.`
              : lang === 'th'
                ? 'คลิก หรือ กดลากระหว่างขาใดก็ได้ (ESP32, Breadboard, อุปกรณ์) และลากปลั๊กสายเดิมเพื่อเปลี่ยนขาได้ทันที'
                : 'Click or drag between any pins (ESP32, Breadboard, or modules), or drag an existing DuPont plug to rewire.'
            : lang === 'th'
              ? 'คลิกวัตถุ กล่อง หรือสายไฟเพื่อโฟกัสกล้อง · กด Delete เพื่อลบที่เลือก · ลากปลั๊กสายไฟเพื่อย้ายขาได้ทันที'
              : 'Click any part, case, or wire to focus camera · Press Delete to remove selected · Drag plugs to rewire.'}
        </div>
      </div>

      {/* Add Component Grid with Cached Single-Context 3D Thumbnails */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-semibold text-stone-700">{t.addComponent}</h3>
        </div>
        <div className="flex items-center gap-1 overflow-x-auto pb-1.5 mb-1.5">
          {CATEGORIES.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setCatFilter(c.id)}
              className={`px-2 py-1 rounded-md text-[10px] font-semibold whitespace-nowrap shrink-0 cursor-pointer ${
                catFilter === c.id
                  ? 'bg-stone-900 text-white'
                  : 'bg-[#EFECE3] text-stone-600 hover:text-stone-900'
              }`}
            >
              {lang === 'th' ? c.th : c.en}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {filteredCatalog.map((type) => {
            const spec = COMPONENT_CATALOG[type];
            const thumb = thumbnails[type];
            return (
              <button
                key={type}
                type="button"
                onClick={() => onAddComponent(type)}
                className="flex items-center gap-2 p-2 rounded-lg border border-[#E5E0D5] bg-white hover:border-[#EA580C] hover:bg-orange-50/40 text-left transition-colors cursor-pointer"
              >
                {thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={thumb}
                    alt={spec.nameEn}
                    className="w-9 h-9 object-contain rounded bg-[#FAF8F3] border border-[#EFECE3] shrink-0"
                  />
                ) : (
                  <div className="w-9 h-9 rounded bg-[#FAF8F3] border border-[#EFECE3] flex items-center justify-center shrink-0">
                    <Plus className="w-3.5 h-3.5 text-[#EA580C]" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-semibold text-stone-900 truncate">
                    {lang === 'th' ? spec.nameTh : spec.nameEn}
                  </div>
                  <div className="text-[10px] text-stone-500 font-mono">
                    {spec.footprintMm.width}×{spec.footprintMm.length}mm
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Placed Hardware & Wires List */}
      <div className="border-t border-[#E5E0D5] pt-3 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-stone-700">
            {t.placedComponents} ({components.length + (boardPresent ? 1 : 0)})
          </h3>
          {selection && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onFocusSelected}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#D6D0C4] bg-white hover:bg-stone-50 text-[10px] font-semibold text-stone-700 cursor-pointer"
              >
                <Crosshair className="w-3 h-3 text-[#EA580C]" />
                <span>{t.focusSelected}</span>
              </button>
              <button
                type="button"
                onClick={onDeleteSelected}
                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-200 bg-red-50 hover:bg-red-100 text-[10px] font-semibold text-red-700 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>{t.deleteSelected}</span>
              </button>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          {/* ESP32 Board Entry or Restore */}
          {boardPresent ? (
            <div
              className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border transition-colors ${
                isBoardSelected
                  ? 'border-[#EA580C] bg-orange-50/50'
                  : 'border-[#E5E0D5] bg-white hover:border-stone-300'
              }`}
            >
              <button
                type="button"
                onClick={() => onSelect({ kind: 'esp32' }, true)}
                className="flex-1 text-left min-w-0 cursor-pointer"
              >
                <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-900">
                  <Cpu className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>ESP32 DevKit V1 (Main MCU)</span>
                </div>
                <div className="text-[10px] font-mono text-stone-500">
                  X:{boardPose.xMm}mm · Z:{boardPose.zMm}mm · {boardPose.rotationDeg}°
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  onSelect({ kind: 'esp32' }, false);
                  onDeleteSelected();
                }}
                aria-label="Remove ESP32 Board"
                className="p-1.5 rounded-md text-stone-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onRestoreBoard}
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-[#EA580C] bg-orange-50/50 hover:bg-orange-50 text-xs font-semibold text-[#C2410C] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t.restoreEsp32}</span>
            </button>
          )}

          {components.length === 0 ? (
            <div className="p-3 rounded-lg border border-dashed border-[#D6D0C4] bg-[#FAF8F3] text-xs text-stone-500 text-center">
              {t.noComponents}
            </div>
          ) : (
            components.map((comp) => {
              const active = selectedComp?.id === comp.id;
              const pinSummary = Object.entries(comp.pinMap)
                .map(([k, v]) => `${k}:${v}`)
                .join(' · ');
              return (
                <div
                  key={comp.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border transition-colors ${
                    active
                      ? 'border-[#EA580C] bg-orange-50/50'
                      : 'border-[#E5E0D5] bg-white hover:border-stone-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: 'comp', id: comp.id }, true)}
                    className="flex-1 text-left min-w-0 cursor-pointer"
                  >
                    <div className="text-xs font-semibold text-stone-900 truncate">
                      {comp.label}
                    </div>
                    <div className="text-[10px] font-mono text-stone-500 truncate">
                      {pinSummary || `${comp.xMm}mm, ${comp.zMm}mm`}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveComponent(comp.id)}
                    aria-label={`${t.deleteComp} ${comp.label}`}
                    className="p-1.5 rounded-md text-stone-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Connected Wires List (Direct pinMap + Breadboard / Component-to-Component extraWires) */}
      {(wireList.length > 0 || extraWires.length > 0) && (
        <div className="border-t border-[#E5E0D5] pt-3 space-y-1.5">
          <div className="text-xs font-semibold text-stone-700">
            {lang === 'th'
              ? `สายไฟที่เชื่อมอยู่ (${wireList.length + extraWires.length} เส้น)`
              : `Active Jumper Wires (${wireList.length + extraWires.length})`}
          </div>
          <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
            {wireList.map((w) => {
              const active =
                selection?.kind === 'wire' &&
                selection.compId === w.compId &&
                selection.pinKey === w.pinKey;
              return (
                <div
                  key={`${w.compId}-${w.pinKey}`}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                    active
                      ? 'border-[#EA580C] bg-orange-50/70'
                      : 'border-[#E5E0D5] bg-white hover:border-stone-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() =>
                      onSelect({ kind: 'wire', compId: w.compId, pinKey: w.pinKey }, true)
                    }
                    className="flex-1 text-left font-mono truncate cursor-pointer text-stone-800"
                  >
                    {w.compLabel}.{w.pinKey} <span className="text-[#EA580C]">↔</span> {w.espPin}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDisconnectWire(w.compId, w.pinKey)}
                    aria-label={`Delete wire ${w.compLabel} ${w.pinKey}`}
                    className="p-1 text-stone-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
            {extraWires.map((ew) => {
              const active = selection?.kind === 'extra_wire' && selection.id === ew.id;
              const fromLabel = formatWireEndpoint(ew.from, components);
              const toLabel = formatWireEndpoint(ew.to, components);
              return (
                <div
                  key={ew.id}
                  className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] ${
                    active
                      ? 'border-[#EA580C] bg-orange-50/70'
                      : 'border-[#E5E0D5] bg-white hover:border-stone-300'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelect({ kind: 'extra_wire', id: ew.id }, true)}
                    className="flex-1 text-left font-mono truncate cursor-pointer text-stone-800"
                  >
                    {fromLabel} <span className="text-[#EA580C]">↔</span> {toLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDisconnectExtraWire(ew.id)}
                    aria-label={`Delete wire ${fromLabel} to ${toLabel}`}
                    className="p-1 text-stone-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Selected Wire Inspector */}
      {isWireSelected && selectedWireComp && (
        <div className="border-t border-[#E5E0D5] pt-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-stone-800">
              {lang === 'th' ? 'สายไฟที่เลือก' : 'Selected Wire'}:{' '}
              <span className="font-mono text-[#EA580C]">
                {selectedWireComp.label}.{selection.pinKey}
              </span>
            </div>
            <button
              type="button"
              onClick={() => onDisconnectWire(selection.compId, selection.pinKey)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>{t.deleteSelected}</span>
            </button>
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] text-stone-500">
              {lang === 'th' ? 'ปลายทางบนบอร์ด ESP32' : 'Connected ESP32 Pin'}
            </span>
            <select
              value={selectedWireComp.pinMap[selection.pinKey] ?? ''}
              onChange={(e) => {
                const val = e.target.value;
                if (!val) {
                  onDisconnectWire(selection.compId, selection.pinKey);
                } else {
                  onUpdateComponent(selection.compId, {
                    pinMap: { ...selectedWireComp.pinMap, [selection.pinKey]: val },
                  });
                }
              }}
              className="w-full px-2 py-1.5 rounded-lg border border-[#D6D0C4] bg-white text-xs font-mono text-stone-800"
            >
              <option value="">-- {lang === 'th' ? 'ถอดสาย' : 'Disconnected'} --</option>
              <option value="GND">GND</option>
              <option value="GND_L">GND_L (Left)</option>
              <option value="GND_R">GND_R (Right)</option>
              <option value="3V3">3V3 (3.3V)</option>
              <option value="VIN">VIN (5V)</option>
              {SELECTABLE_GPIO_PINS.map((gp) => (
                <option key={`wire-${gp.side}-${gp.label}`} value={gp.label}>
                  {gp.label} (GPIO{gp.gpio})
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {/* Selected Extra Point-to-Point Wire Inspector */}
      {isExtraWireSelected && selectedExtraWire && (
        <div className="border-t border-[#E5E0D5] pt-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-stone-800 truncate">
              {lang === 'th' ? 'สายเชื่อมอิสระที่เลือก' : 'Selected Point-to-Point Wire'}
            </div>
            <button
              type="button"
              onClick={() => onDisconnectExtraWire(selectedExtraWire.id)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 cursor-pointer shrink-0"
            >
              <Trash2 className="w-3 h-3" />
              <span>{t.deleteSelected}</span>
            </button>
          </div>
          <div className="px-2.5 py-2 rounded-lg border border-[#E5E0D5] bg-white font-mono text-xs text-stone-800">
            {formatWireEndpoint(selectedExtraWire.from, components)}{' '}
            <span className="text-[#EA580C]">↔</span>{' '}
            {formatWireEndpoint(selectedExtraWire.to, components)}
          </div>
          <p className="text-[11px] text-stone-500">
            {lang === 'th'
              ? 'สามารถลากหัวปลั๊กสายสีส้ม/ดำในมุมมอง 3D เพื่อย้ายขาต่อได้ทันที'
              : 'Drag either DuPont plug in the 3D viewport to move this wire to another pin or breadboard socket.'}
          </p>
        </div>
      )}

      {/* Inspector: ESP32 Board Pose OR Selected Component */}
      {isBoardSelected && boardPresent ? (
        <div className="border-t border-[#E5E0D5] pt-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-800">
              <Compass className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>{t.boardPose}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="toggle-board-vertical"
                onClick={() =>
                  onUpdateBoardPose({
                    ...boardPose,
                    standVertical: !boardPose.standVertical,
                  })
                }
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  boardPose.standVertical
                    ? 'border-[#EA580C] bg-[#FFF5EE] text-[#C2410C]'
                    : 'border-[#D6D0C4] bg-white hover:bg-stone-50 text-stone-700'
                }`}
              >
                <RectangleVertical className="w-3 h-3" />
                <span>
                  {boardPose.standVertical
                    ? lang === 'th'
                      ? 'แนวตั้ง'
                      : 'Vertical'
                    : lang === 'th'
                      ? 'นอนราบ'
                      : 'Flat'}
                </span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateBoardPose({
                    ...boardPose,
                    rotationDeg: (boardPose.rotationDeg + 90) % 360,
                  })
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#D6D0C4] bg-white hover:bg-stone-50 text-xs font-medium text-stone-700 cursor-pointer"
              >
                <RotateCw className="w-3 h-3" />
                <span>{boardPose.rotationDeg}°</span>
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-stone-600">
                <span>{t.positionX}</span>
                <span className="font-mono tabular-nums">{boardPose.xMm} mm</span>
              </div>
              <input
                type="range"
                min={-95}
                max={95}
                step={1}
                value={boardPose.xMm}
                onChange={(e) =>
                  onUpdateBoardPose({ ...boardPose, xMm: Number(e.target.value) })
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
            <label className="block space-y-1">
              <div className="flex justify-between text-[11px] text-stone-600">
                <span>{t.positionZ}</span>
                <span className="font-mono tabular-nums">{boardPose.zMm} mm</span>
              </div>
              <input
                type="range"
                min={-95}
                max={95}
                step={1}
                value={boardPose.zMm}
                onChange={(e) =>
                  onUpdateBoardPose({ ...boardPose, zMm: Number(e.target.value) })
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
          </div>

          {/* Static ESP32 DevKit V1 Technical Summary (replaces intrusive PCB hover popup) */}
          <div className="rounded-lg border border-[#E5E0D5] bg-[#FAF8F3] p-2.5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-bold text-stone-800">
              <Info className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>
                {lang === 'th' ? 'สเปกบอร์ด ESP32 DevKit V1 (30 ขา)' : 'ESP32 DevKit V1 Specs (30-Pin)'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[10.5px] text-stone-600">
              <div>
                <span className="font-semibold text-stone-800">MCU:</span> Xtensa Dual 240MHz
              </div>
              <div>
                <span className="font-semibold text-stone-800">Logic:</span> 3.3V (VIN 5V)
              </div>
              <div>
                <span className="font-semibold text-stone-800">I2C:</span> D21 (SDA) / D22 (SCL)
              </div>
              <div>
                <span className="font-semibold text-stone-800">SPI:</span> D5/18/19/23
              </div>
              <div className="col-span-2 text-stone-500">
                {lang === 'th'
                  ? 'ชี้เมาส์บนชิ้นส่วนย่อย (ชิป, ตัวต้านทาน, C, LED) ใน 3D เพื่อยกดูคำอธิบายทีละชิ้น'
                  : 'Hover individual SMD parts (ICs, resistors, caps, LEDs) in 3D to lift & inspect.'}
              </div>
            </div>
          </div>
        </div>
      ) : (
        selectedComp && (
          <div className="border-t border-[#E5E0D5] pt-3 space-y-3">
            <div className="flex items-center justify-between gap-1.5">
              <input
                type="text"
                aria-label="Component Label"
                value={selectedComp.label}
                onChange={(e) =>
                  onUpdateComponent(selectedComp.id, { label: e.target.value })
                }
                className="flex-1 min-w-0 px-2 py-1 rounded-md border border-[#D6D0C4] bg-white text-xs font-semibold text-stone-900"
              />
              <button
                type="button"
                data-testid="toggle-comp-vertical"
                onClick={() =>
                  onUpdateComponent(selectedComp.id, {
                    standVertical: !selectedComp.standVertical,
                  })
                }
                title={
                  lang === 'th'
                    ? 'พลิกตั้งแนวตั้ง 90° (เหมาะสำหรับเซนเซอร์ เรดาร์ และหน้าจอ)'
                    : 'Flip upright 90° (ideal for sensors, radar, and displays)'
                }
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-xs font-medium cursor-pointer shrink-0 transition-colors ${
                  selectedComp.standVertical
                    ? 'border-[#EA580C] bg-[#FFF5EE] text-[#C2410C]'
                    : 'border-[#D6D0C4] bg-white hover:bg-stone-50 text-stone-700'
                }`}
              >
                <RectangleVertical className="w-3 h-3" />
                <span>
                  {selectedComp.standVertical
                    ? lang === 'th'
                      ? 'แนวตั้ง'
                      : 'Vertical'
                    : lang === 'th'
                      ? 'นอนราบ'
                      : 'Flat'}
                </span>
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateComponent(selectedComp.id, {
                    rotationDeg: (selectedComp.rotationDeg + 90) % 360,
                  })
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#D6D0C4] bg-white hover:bg-stone-50 text-xs font-medium text-stone-700 cursor-pointer shrink-0"
              >
                <RotateCw className="w-3 h-3" />
                <span>{selectedComp.rotationDeg}°</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <label className="block space-y-1">
                <div className="flex justify-between text-[10px] text-stone-600">
                  <span>X</span>
                  <span className="font-mono tabular-nums">{selectedComp.xMm}</span>
                </div>
                <input
                  type="range"
                  min={-95}
                  max={95}
                  step={1}
                  value={selectedComp.xMm}
                  onChange={(e) =>
                    onUpdateComponent(selectedComp.id, { xMm: Number(e.target.value) })
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[10px] text-stone-600">
                  <span>Z</span>
                  <span className="font-mono tabular-nums">{selectedComp.zMm}</span>
                </div>
                <input
                  type="range"
                  min={-95}
                  max={95}
                  step={1}
                  value={selectedComp.zMm}
                  onChange={(e) =>
                    onUpdateComponent(selectedComp.id, { zMm: Number(e.target.value) })
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[10px] text-stone-600">
                  <span>Y (Lift)</span>
                  <span className="font-mono tabular-nums">{selectedComp.yMm}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={25}
                  step={0.5}
                  value={selectedComp.yMm}
                  onChange={(e) =>
                    onUpdateComponent(selectedComp.id, { yMm: Number(e.target.value) })
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>
            </div>

            {selectedComp.type === 'led' && (
              <div className="flex items-center justify-between">
                <span className="text-xs text-stone-600">LED Color</span>
                <div className="flex items-center gap-1.5">
                  {LED_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={`Set LED color ${hex}`}
                      onClick={() => onUpdateComponent(selectedComp.id, { color: hex })}
                      style={{ backgroundColor: hex }}
                      className={`w-5 h-5 rounded-full border cursor-pointer ${
                        selectedComp.color === hex
                          ? 'ring-2 ring-[#EA580C] ring-offset-1 border-stone-800'
                          : 'border-stone-300'
                      }`}
                    />
                  ))}
                </div>
              </div>
            )}

            {selectedComp.type === 'breadboard' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-stone-700">
                    {lang === 'th' ? 'ช่องเสียบบน Breadboard (36 จุดต่อ)' : 'Breadboard Sockets (36 Tie Points)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => onChangeTool('wire')}
                    className="text-[10px] font-semibold text-[#EA580C] hover:underline cursor-pointer"
                  >
                    {lang === 'th' ? 'เปิดโหมดต่อสาย →' : 'Open Wire Tool →'}
                  </button>
                </div>
                <p className="text-[11px] text-stone-500 leading-snug">
                  {lang === 'th'
                    ? 'แถว a–e และ f–j เชื่อมไฟฟ้าถึงกันตามแนวนอน ส่วนราง +/- เชื่อมตลอดแนวตั้ง คลิกที่รูทองเหลืองบน 3D เพื่อต่อสายได้ทันที'
                    : 'Rows a–e and f–j share internal tie strips; +/- rails run vertically. Click any brass socket in 3D Wire mode to connect.'}
                </p>
                {(() => {
                  const bbWires = extraWires.filter(
                    (w) =>
                      (w.from.kind === 'comp' && w.from.compId === selectedComp.id) ||
                      (w.to.kind === 'comp' && w.to.compId === selectedComp.id),
                  );
                  if (bbWires.length === 0) {
                    return (
                      <div className="p-2.5 rounded-lg border border-dashed border-[#D6D0C4] bg-[#FAF8F3] text-[11px] text-stone-500 text-center">
                        {lang === 'th' ? 'ยังไม่มีสายเสียบบน Breadboard นี้' : 'No wires plugged into this breadboard yet.'}
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-1 max-h-32 overflow-y-auto">
                      {bbWires.map((w) => (
                        <div
                          key={w.id}
                          className="flex items-center justify-between gap-2 px-2 py-1 rounded border border-[#E5E0D5] bg-white text-[11px] font-mono"
                        >
                          <button
                            type="button"
                            onClick={() => onSelect({ kind: 'extra_wire', id: w.id }, true)}
                            className="flex-1 text-left truncate cursor-pointer text-stone-800"
                          >
                            {formatWireEndpoint(w.from, components)} ↔ {formatWireEndpoint(w.to, components)}
                          </button>
                          <button
                            type="button"
                            onClick={() => onDisconnectExtraWire(w.id)}
                            aria-label="Remove breadboard wire"
                            className="p-0.5 text-stone-400 hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </div>
            ) : (
              COMPONENT_CATALOG[selectedComp.type].pins.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-stone-700">{t.pinWiring}</div>
                  <div className="grid grid-cols-2 gap-2">
                    {COMPONENT_CATALOG[selectedComp.type].pins.map((p) => {
                      const currentPin = selectedComp.pinMap[p.key] ?? '';
                      return (
                        <label key={p.key} className="block space-y-1">
                          <span className="text-[11px] text-stone-500">{p.label}</span>
                          <select
                            value={String(currentPin)}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (!val) {
                                onDisconnectWire(selectedComp.id, p.key);
                              } else {
                                onUpdateComponent(selectedComp.id, {
                                  pinMap: { ...selectedComp.pinMap, [p.key]: val },
                                });
                              }
                            }}
                            className="w-full px-2 py-1.5 rounded-lg border border-[#D6D0C4] bg-white text-xs font-mono text-stone-800 focus:outline-none focus:border-[#EA580C]"
                          >
                            <option value="">-- {lang === 'th' ? 'ไม่ต่อสาย' : 'Unconnected'} --</option>
                            <option value="GND">GND</option>
                            <option value="GND_L">GND_L (Left)</option>
                            <option value="GND_R">GND_R (Right)</option>
                            <option value="3V3">3V3 (3.3V)</option>
                            <option value="VIN">VIN (5V)</option>
                            {SELECTABLE_GPIO_PINS.map((gp) => (
                              <option key={`${gp.side}-${gp.label}`} value={gp.label}>
                                {gp.label} (GPIO{gp.gpio})
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )
            )}
          </div>
        )
      )}
    </div>
  );
}
