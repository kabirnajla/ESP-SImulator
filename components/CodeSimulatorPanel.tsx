'use client';

import React, { useMemo, useRef, useState } from 'react';
import {
  Play,
  Square,
  RotateCcw,
  Terminal,
  Sliders,
  Trash2,
  AlertTriangle,
  Copy,
  Check,
  Code2,
  HardDrive,
  Volume2,
  Sparkles,
  Droplets,
  Radar,
} from 'lucide-react';
import type { UiCopy } from '@/lib/i18n/index';
import { buildComponentQuickSnippet } from '@/lib/hardwareSnippets';
import { isPropComponent, SpatialSensorReading } from '@/lib/layoutPhysics';
import {
  EnvironmentInputs,
  Language,
  PlacedComponent,
  SimulationState,
  WireConnection,
} from '@/lib/types';

interface CodeSimulatorPanelProps {
  lang: Language;
  t: UiCopy;
  code: string;
  onChangeCode: (next: string) => void;
  isRunning: boolean;
  onRun: () => void;
  onStop: () => void;
  onReset: () => void;
  simState: SimulationState;
  onClearSerial: () => void;
  components: PlacedComponent[];
  extraWires?: WireConnection[];
  envInputs: EnvironmentInputs;
  onUpdateEnvInputs: (updater: (prev: EnvironmentInputs) => EnvironmentInputs) => void;
  onAutoGenerateSketch?: () => void;
  onSmartInsertComponent?: (comp: PlacedComponent) => void;
  onHoverComponent?: (compId: string | null) => void;
  onCursorChange?: (start: number, end: number) => void;
  codeFeedback?: string | null;
  spatialSensorInfo?: SpatialSensorReading;
}

export default function CodeSimulatorPanel({
  lang,
  t,
  code,
  onChangeCode,
  isRunning,
  onRun,
  onStop,
  onReset,
  simState,
  onClearSerial,
  components,
  extraWires = [],
  envInputs,
  onUpdateEnvInputs,
  onAutoGenerateSketch,
  onSmartInsertComponent,
  onHoverComponent,
  onCursorChange,
  codeFeedback = null,
  spatialSensorInfo,
}: CodeSimulatorPanelProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [insertedId, setInsertedId] = useState<string | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const lineCount = useMemo(() => Math.max(1, code.split('\n').length), [code]);

  const quickSnippets = useMemo(
    () =>
      components
        .filter(
          (c) =>
            c.type !== 'breadboard' &&
            c.type !== 'battery18650' &&
            c.type !== 'tp4056_charger' &&
            c.type !== 'buck_converter' &&
            !isPropComponent(c.type),
        )
        .map((c) => buildComponentQuickSnippet(c, components, extraWires)),
    [components, extraWires],
  );

  const hasDht = components.some((c) => c.type === 'dht22');
  const hasSoilMoisture = components.some((c) => c.type === 'soil_moisture');
  const hasUltrasonic = components.some((c) => c.type === 'hcsr04');
  const hasLdr = components.some((c) => c.type === 'ldr');
  const hasSolarPanel = components.some((c) => c.type === 'solar_panel');
  const hasPir = components.some((c) => c.type === 'pir');
  const hasRadar = components.some((c) => c.type === 'radar');
  const hasWaterTank = components.some((c) => c.type === 'prop_water_tank');
  const hasWaterPump = components.some((c) => c.type === 'water_pump');
  const hasWaterLevel = components.some((c) => c.type === 'water_level_sensor');
  const hasLcd = components.some((c) => c.type === 'lcd1602');
  const hasMicroSd = components.some((c) => c.type === 'microsd');
  const hasBuzzer = components.some((c) => c.type === 'buzzer');
  const pots = components.filter((c) => c.type === 'potentiometer');
  const buttons = components.filter((c) => c.type === 'button');
  const hasInteractiveInputs =
    hasDht ||
    hasSoilMoisture ||
    hasUltrasonic ||
    hasLdr ||
    hasSolarPanel ||
    hasPir ||
    hasRadar ||
    hasWaterTank ||
    hasWaterPump ||
    hasWaterLevel ||
    pots.length > 0 ||
    buttons.length > 0;

  const liveWaterPct = Math.round(
    Math.max(0, Math.min(100, simState.waterLevelPct ?? envInputs.waterLevelPct ?? 25)),
  );

  const sdEntries = Object.entries(simState.sdFiles ?? {});

  const handleCopyCode = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code);
    }
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1500);
  };

  const handleInsertSnippet = (compId: string, snippet: string) => {
    const comp = components.find((c) => c.id === compId);
    if (comp && onSmartInsertComponent) {
      onSmartInsertComponent(comp);
    } else {
      const nextCode = code.trim().length > 0 ? `${snippet}\n\n${code}` : snippet;
      onChangeCode(nextCode);
    }
    setInsertedId(compId);
    window.setTimeout(() => setInsertedId((cur) => (cur === compId ? null : cur)), 1400);
  };

  const syncCursorPosition = () => {
    const el = textareaRef.current;
    if (el && onCursorChange) {
      onCursorChange(el.selectionStart ?? 0, el.selectionEnd ?? 0);
    }
  };

  const handleEditorScroll = () => {
    if (gutterRef.current && textareaRef.current) {
      gutterRef.current.scrollTop = textareaRef.current.scrollTop;
    }
  };

  return (
    <div className="flex flex-col h-full gap-3">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#E5E0D5]">
        <div className="flex items-center gap-2">
          {!isRunning ? (
            <button
              type="button"
              onClick={onRun}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>{t.runSim}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-stone-900 hover:bg-stone-800 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>{t.stopSim}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onReset}
            aria-label={t.resetSim}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#D6D0C4] bg-white hover:bg-stone-50 text-stone-700 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>{t.resetSim}</span>
          </button>
        </div>

        <div className="text-xs font-mono tabular-nums text-stone-500">
          {isRunning ? `RUN · ${(simState.elapsedMs / 1000).toFixed(1)}s` : 'IDLE · 0.0s'}
        </div>
      </div>

      {/* Compact Auto-Sketch + Connected Hardware Quick-Snippet Bar */}
      <div className="flex flex-col gap-1.5 shrink-0">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {onAutoGenerateSketch && (
            <button
              type="button"
              data-testid="auto-sketch-btn"
              onClick={onAutoGenerateSketch}
              title={
                lang === 'th'
                  ? 'สร้างโค้ดเริ่มต้นอัตโนมัติให้ตรงกับขา GPIO ของอุปกรณ์ทั้งหมดบนโต๊ะงาน'
                  : 'Generate a ready-to-run starter sketch for all wired components'
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#EA580C]/45 bg-[#FFF5EE] hover:bg-[#FDECE3] text-[#C2410C] text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#EA580C]" />
              <span>{lang === 'th' ? 'สร้างโค้ดจากวงจร' : 'Auto Sketch'}</span>
            </button>
          )}
          {quickSnippets.length > 0 && (
            <>
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-stone-500 shrink-0 pl-0.5">
                <Code2 className="w-3.5 h-3.5 text-stone-400" />
              </span>
              {quickSnippets.map((item) => {
                const justInserted = insertedId === item.compId;
                return (
                  <button
                    key={item.compId}
                    type="button"
                    onClick={() => handleInsertSnippet(item.compId, item.snippet)}
                    onMouseEnter={() => onHoverComponent?.(item.compId)}
                    onMouseLeave={() => onHoverComponent?.(null)}
                    title={`${item.varDecl} — ${lang === 'th' ? 'คลิกเพื่อแทรกโค้ดครบชุดเข้า setup/loop' : 'Click to smart-insert into setup/loop'}`}
                    className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      justInserted
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-[#D6D0C4] bg-white hover:border-[#EA580C] text-stone-800'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span
                      className={`font-mono text-[10px] ${
                        justInserted
                          ? 'text-emerald-700'
                          : item.isWired
                            ? 'text-[#EA580C]'
                            : 'text-stone-400'
                      }`}
                    >
                      {justInserted ? '✓' : item.wiredSummary}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
        <p className="text-[11px] text-stone-500 leading-tight">
          {lang === 'th'
            ? 'เคล็ดลับ: ชี้ที่ชิ้นส่วน ขาไฟ หรือรู Breadboard ใน 3D เพื่อดูคำอธิบาย · คลิกขวาเพื่อแทรกโค้ดทันที'
            : 'Tip: Hover any 3D part, pin, or Breadboard hole to inspect · Right-click to insert code.'}
        </p>
      </div>

      {/* Syntax / Runtime Error Banner */}
      {simState.error && (
        <div
          role="alert"
          data-testid="sim-error-banner"
          className="flex items-start gap-2.5 p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs shrink-0"
        >
          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <div className="font-mono break-words">{simState.error}</div>
        </div>
      )}

      {/* Arduino / ESP32 C++ Editor with Synced Line Numbers */}
      <div className="flex flex-col flex-1 min-h-[190px] rounded-xl border border-[#DED8CA] bg-[#1E1E1E] overflow-hidden">
        <div className="flex items-center justify-between px-3 py-1.5 bg-[#252526] border-b border-[#333333] text-xs text-stone-300 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-mono text-[11.5px] shrink-0">sketch_esp32.ino</span>
            {codeFeedback && (
              <span
                data-testid="code-feedback-badge"
                className="text-[10.5px] text-emerald-300 bg-emerald-950/80 border border-emerald-700/60 px-2 py-0.5 rounded truncate"
              >
                {codeFeedback}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <span className="text-[11px] text-stone-400 hidden sm:inline">ESP32 Arduino C++</span>
            <button
              type="button"
              onClick={handleCopyCode}
              aria-label={lang === 'th' ? 'คัดลอกโค้ด' : 'Copy code'}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#333333] hover:bg-[#444444] text-[11px] text-stone-200 cursor-pointer transition-colors"
            >
              {copiedCode ? (
                <>
                  <Check className="w-3 h-3 text-emerald-400" />
                  <span>{lang === 'th' ? 'คัดลอกแล้ว' : 'Copied'}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>{lang === 'th' ? 'คัดลอก' : 'Copy'}</span>
                </>
              )}
            </button>
          </div>
        </div>
        <div className="relative flex flex-1 min-h-0 overflow-hidden">
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="w-10 py-3 pr-2 bg-[#1A1A1A] border-r border-[#2D2D2D] text-right font-mono text-[12px] leading-[1.6] text-stone-500 select-none overflow-hidden shrink-0 tabular-nums"
          >
            {Array.from({ length: lineCount }, (_, i) => (
              <div key={i}>{i + 1}</div>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            aria-label="ESP32 Arduino C++ Code Editor"
            value={code}
            onChange={(e) => {
              onChangeCode(e.target.value);
              syncCursorPosition();
            }}
            onSelect={syncCursorPosition}
            onKeyUp={syncCursorPosition}
            onClick={syncCursorPosition}
            onScroll={handleEditorScroll}
            spellCheck={false}
            wrap="off"
            className="flex-1 w-full py-3 px-3 bg-[#1E1E1E] text-[#E2E8F0] font-mono text-[12px] leading-[1.6] resize-none focus:outline-none overflow-auto"
          />
        </div>
      </div>

      {/* Live Hardware Output Strip (LCD 16x2 / MicroSD / Buzzer) */}
      {(hasLcd || hasMicroSd || (hasBuzzer && simState.buzzerFreq > 0)) && (
        <div className="space-y-1.5 shrink-0">
          {hasLcd && (
            <div className="rounded-lg border border-[#0369A1] bg-[#075985] px-3 py-1.5 font-mono text-xs text-sky-100">
              <div className="text-[10px] text-sky-300 mb-0.5">LCD 16×2 I2C Output</div>
              <div className="leading-tight tracking-wider">{simState.lcdLines[0] || '\u00A0'}</div>
              <div className="leading-tight tracking-wider">{simState.lcdLines[1] || '\u00A0'}</div>
            </div>
          )}

          {hasMicroSd && (
            <div className="rounded-lg border border-[#D6D0C4] bg-white px-3 py-1.5 text-xs">
              <div className="flex items-center justify-between text-[11px] font-semibold text-stone-700 mb-1">
                <span className="inline-flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5 text-blue-600" />
                  <span>MicroSD Virtual Files ({sdEntries.length})</span>
                </span>
                <span className="font-mono text-[10px] text-stone-400">
                  {simState.sdActive ? 'SPI R/W' : 'IDLE'}
                </span>
              </div>
              {sdEntries.length === 0 ? (
                <div className="font-mono text-[11px] text-stone-400">
                  {lang === 'th' ? 'ยังไม่มีไฟล์ — ใช้ SD.begin(5) & SD.open(...)' : 'No files yet — call SD.begin(5) & SD.open(...)'}
                </div>
              ) : (
                <div className="space-y-1 max-h-16 overflow-y-auto font-mono text-[11px]">
                  {sdEntries.map(([path, content]) => (
                    <div key={path} className="truncate text-stone-700">
                      <span className="font-semibold text-blue-700">{path}</span>:{' '}
                      <span className="text-stone-500">{content.trim().slice(0, 60) || '(empty)'}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {hasBuzzer && simState.buzzerFreq > 0 && (
            <div className="flex items-center justify-between rounded-lg border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs text-orange-900">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <Volume2 className="w-3.5 h-3.5 text-[#EA580C]" />
                <span>Piezo Buzzer Active</span>
              </span>
              <span className="font-mono tabular-nums font-bold">{simState.buzzerFreq} Hz</span>
            </div>
          )}
        </div>
      )}

      {/* Interactive Virtual Sensor & Input Sliders */}
      {hasInteractiveInputs && (
        <div className="rounded-xl border border-[#E5E0D5] bg-white p-2.5 space-y-2 max-h-44 overflow-y-auto shrink-0">
          <div className="flex items-center gap-2 text-xs font-semibold text-stone-700">
            <Sliders className="w-3.5 h-3.5 text-[#EA580C]" />
            <span>{t.envControls}</span>
          </div>

          {buttons.map((btn) => {
            const pressed = Boolean(envInputs.buttonStates[btn.id]);
            return (
              <div key={btn.id} className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-stone-700 truncate">{btn.label}</span>
                <button
                  type="button"
                  onPointerDown={() =>
                    onUpdateEnvInputs((p) => ({
                      ...p,
                      buttonStates: { ...p.buttonStates, [btn.id]: true },
                    }))
                  }
                  onPointerUp={() =>
                    onUpdateEnvInputs((p) => ({
                      ...p,
                      buttonStates: { ...p.buttonStates, [btn.id]: false },
                    }))
                  }
                  onClick={() =>
                    onUpdateEnvInputs((p) => ({
                      ...p,
                      buttonStates: { ...p.buttonStates, [btn.id]: !p.buttonStates[btn.id] },
                    }))
                  }
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    pressed
                      ? 'bg-[#EA580C] text-white'
                      : 'bg-stone-100 text-stone-800 border border-stone-300 hover:bg-stone-200'
                  }`}
                >
                  {pressed ? 'PRESSED (LOW)' : 'Toggle / Hold'}
                </button>
              </div>
            );
          })}

          {hasPir && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-stone-700">{t.pirMotion}</span>
              <button
                type="button"
                onClick={() =>
                  onUpdateEnvInputs((p) => ({ ...p, motionDetected: !p.motionDetected }))
                }
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  envInputs.motionDetected
                    ? 'bg-[#EA580C] text-white'
                    : 'bg-stone-100 text-stone-800 border border-stone-300 hover:bg-stone-200'
                }`}
              >
                {envInputs.motionDetected ? 'MOTION: HIGH' : 'NO MOTION (LOW)'}
              </button>
            </div>
          )}

          {hasRadar && (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-700">
                  <Radar className="w-3.5 h-3.5 text-[#0284C7]" />
                  <span>{lang === 'th' ? 'เรดาร์ 24GHz' : '24GHz Radar'}</span>
                </div>
                {spatialSensorInfo?.radarDetected && spatialSensorInfo.radarTargetLabel && (
                  <div
                    data-testid="radar-3d-target"
                    className="text-[10px] font-mono text-[#0369A1] truncate"
                  >
                    3D: {spatialSensorInfo.radarTargetLabel}
                  </div>
                )}
              </div>
              <button
                type="button"
                data-testid="radar-toggle-btn"
                onClick={() =>
                  onUpdateEnvInputs((p) => ({ ...p, radarDetected: !p.radarDetected }))
                }
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  envInputs.radarDetected
                    ? 'bg-[#0284C7] text-white'
                    : 'bg-stone-100 text-stone-800 border border-stone-300 hover:bg-stone-200'
                }`}
              >
                {envInputs.radarDetected ? 'TARGET: HIGH' : 'CLEAR (LOW)'}
              </button>
            </div>
          )}

          {(hasWaterTank || hasWaterPump || hasWaterLevel) && (
            <div className="space-y-1.5 rounded-lg border border-sky-200/80 bg-sky-50/50 p-2">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-sky-900">
                  <Droplets className="w-3.5 h-3.5 text-sky-600" />
                  <span>{lang === 'th' ? 'ระดับน้ำในถัง' : 'Tank Water Level'}</span>
                </span>
                <div className="flex items-center gap-1.5">
                  {simState.tankOverflow && (
                    <span
                      data-testid="tank-overflow-badge"
                      className="px-1.5 py-0.5 rounded bg-amber-600 text-white text-[10px] font-mono font-bold"
                    >
                      {lang === 'th' ? 'น้ำล้น!' : 'OVERFLOW'}
                    </span>
                  )}
                  {simState.pumpActive && (
                    <span className="px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px] font-mono font-bold">
                      PUMP ON{typeof simState.pumpFlowLph === 'number' && simState.pumpFlowLph > 0 ? ` · ${simState.pumpFlowLph} L/h` : ''}
                    </span>
                  )}
                  <span
                    data-testid="water-level-pct"
                    className="font-mono tabular-nums font-bold text-sky-900"
                  >
                    {liveWaterPct}%
                  </span>
                </div>
              </div>
              <div className="h-2 w-full rounded-full bg-sky-100 overflow-hidden border border-sky-200">
                <div
                  className="h-full bg-sky-500 transition-all duration-150"
                  style={{ width: `${liveWaterPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-1.5 flex-wrap">
                {hasWaterTank ? (
                  <button
                    type="button"
                    data-testid="drain-valve-toggle"
                    onClick={() =>
                      onUpdateEnvInputs((p) => ({ ...p, drainValveOpen: !p.drainValveOpen }))
                    }
                    className={`px-2 py-0.5 rounded border text-[10px] font-semibold cursor-pointer transition-colors ${
                      envInputs.drainValveOpen
                        ? 'border-amber-500 bg-amber-100 text-amber-900'
                        : 'border-sky-200 bg-white hover:bg-sky-100 text-sky-800'
                    }`}
                  >
                    {envInputs.drainValveOpen
                      ? lang === 'th'
                        ? 'วาล์วระบายน้ำ: เปิด'
                        : 'Drain Valve: OPEN'
                      : lang === 'th'
                        ? 'วาล์วระบายน้ำ: ปิด'
                        : 'Drain Valve: CLOSED'}
                  </button>
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-1">
                  {[0, 25, 100].map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() =>
                        onUpdateEnvInputs((p) => ({ ...p, waterLevelPct: lvl }))
                      }
                      className="px-2 py-0.5 rounded border border-sky-200 bg-white hover:bg-sky-100 text-[10px] font-mono font-semibold text-sky-800 cursor-pointer"
                    >
                      {lvl === 0
                        ? lang === 'th'
                          ? 'ระบาย 0%'
                          : 'Empty 0%'
                        : `${lvl}%`}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {pots.map((pot) => {
            const val = envInputs.potValues[pot.id] ?? 2048;
            return (
              <label key={pot.id} className="block space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="font-medium text-stone-700">{pot.label} (ADC)</span>
                  <span className="font-mono tabular-nums text-stone-600">{val} / 4095</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={4095}
                  value={val}
                  onChange={(e) =>
                    onUpdateEnvInputs((p) => ({
                      ...p,
                      potValues: { ...p.potValues, [pot.id]: Number(e.target.value) },
                    }))
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>
            );
          })}

          {hasDht && (
            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-stone-600">{t.temperature}</span>
                  <span className="font-mono tabular-nums font-semibold">
                    {envInputs.temperatureC.toFixed(1)}°C
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={50}
                  step={0.5}
                  value={envInputs.temperatureC}
                  onChange={(e) =>
                    onUpdateEnvInputs((p) => ({ ...p, temperatureC: Number(e.target.value) }))
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>
              <label className="block space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-stone-600">{t.humidity}</span>
                  <span className="font-mono tabular-nums font-semibold">
                    {envInputs.humidityPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={99}
                  step={1}
                  value={envInputs.humidityPct}
                  onChange={(e) =>
                    onUpdateEnvInputs((p) => ({ ...p, humidityPct: Number(e.target.value) }))
                  }
                  className="w-full accent-[#EA580C]"
                />
              </label>
            </div>
          )}

          {hasUltrasonic && (
            <label className="block space-y-1">
              <div className="flex justify-between items-center gap-2 text-xs">
                <span className="text-stone-600">
                  {t.distance}
                  {spatialSensorInfo?.ultrasonicTargetLabel && (
                    <span className="ml-1.5 text-[10px] font-mono text-[#EA580C]">
                      (3D: {spatialSensorInfo.ultrasonicTargetLabel})
                    </span>
                  )}
                </span>
                <span className="font-mono tabular-nums font-semibold">
                  {envInputs.distanceCm} cm
                </span>
              </div>
              <input
                type="range"
                min={2}
                max={200}
                value={envInputs.distanceCm}
                onChange={(e) =>
                  onUpdateEnvInputs((p) => ({ ...p, distanceCm: Number(e.target.value) }))
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
          )}

          {hasSoilMoisture && !hasDht && (
            <label className="block space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-stone-600">{lang === 'th' ? 'ความชื้นในดิน' : 'Soil Moisture'}</span>
                <span className="font-mono tabular-nums font-semibold">
                  {envInputs.humidityPct}%
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={99}
                step={1}
                value={envInputs.humidityPct}
                onChange={(e) =>
                  onUpdateEnvInputs((p) => ({ ...p, humidityPct: Number(e.target.value) }))
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
          )}

          {(hasLdr || hasSolarPanel) && (
            <label className="block space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-stone-600">{t.lightLux}</span>
                <span className="font-mono tabular-nums font-semibold">
                  {envInputs.lightLux} lux
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1000}
                step={10}
                value={envInputs.lightLux}
                onChange={(e) =>
                  onUpdateEnvInputs((p) => ({ ...p, lightLux: Number(e.target.value) }))
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
          )}
        </div>
      )}

      {/* Serial Monitor */}
      <div className="rounded-xl border border-[#E5E0D5] bg-white overflow-hidden shrink-0">
        <div className="flex items-center justify-between px-3 py-1.5 bg-[#F5F2EA] border-b border-[#E5E0D5]">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-stone-700">
            <Terminal className="w-3.5 h-3.5 text-stone-500" />
            <span>{t.serialMonitor}</span>
          </div>
          <button
            type="button"
            onClick={onClearSerial}
            aria-label={t.clearLogs}
            className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-stone-900 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
            <span>{t.clearLogs}</span>
          </button>
        </div>
        <div
          data-testid="serial-monitor-output"
          className="h-24 overflow-y-auto p-2.5 font-mono text-[11.5px] bg-[#FAF8F3] space-y-1"
        >
          {simState.serialLogs.length === 0 ? (
            <div className="text-stone-400 italic">Waiting for Serial.println()...</div>
          ) : (
            simState.serialLogs.map((log) => (
              <div key={log.id} className="flex gap-2 text-stone-800">
                <span className="text-stone-400 tabular-nums shrink-0">
                  [{(log.timeMs / 1000).toFixed(2)}s]
                </span>
                <span className="break-all">{log.text}</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
