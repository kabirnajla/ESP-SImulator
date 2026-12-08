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
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  Download,
  Cpu,
  Wifi,
  Radio,
} from 'lucide-react';
import { COMPONENT_CATALOG } from '@/lib/esp32Pinout';
import type { UiCopy } from '@/lib/i18n/index';
import { buildComponentQuickSnippet } from '@/lib/hardwareSnippets';
import {
  auditCircuitWiring,
  buildCircuitNetlist,
  exportWokwiDiagramJson,
  getComponentSimulationSupport,
} from '@/lib/circuitNetlist';
import { isPropComponent, SpatialSensorReading } from '@/lib/layoutPhysics';
import { verifySketchInBrowser } from '@/lib/clientCompileCheck';
import {
  CompileServerProbeResult,
  resolveCompileServerEndpoints,
} from '@/lib/compileServerContract';
import { DEFAULT_MICROPYTHON_CODE } from '@/lib/micropythonRuntime';
import { DEFAULT_RISCV_C3_ASM } from '@/lib/riscvC3Emulator';
import ArduinoCodeEditor from '@/components/ArduinoCodeEditor';
import LabTelemetryTabs from '@/components/LabTelemetryTabs';
import {
  CompileBoardId,
  CompileResult,
  EnvironmentInputs,
  Language,
  PlacedComponent,
  SimEngineMode,
  SimulationState,
  WireConnection,
} from '@/lib/types';

const COMPILE_BOARD_OPTIONS: Array<{ id: CompileBoardId; label: string }> = [
  { id: 'esp32_devkit_v1', label: 'ESP32 DevKit V1' },
  { id: 'esp32_s3', label: 'ESP32-S3' },
  { id: 'esp32_c3', label: 'ESP32-C3' },
  { id: 'arduino_uno', label: 'Arduino Uno' },
  { id: 'arduino_mega', label: 'Arduino Mega' },
  { id: 'arduino_nano', label: 'Arduino Nano' },
  { id: 'rpi_pico_w', label: 'RPi Pico W' },
  { id: 'stm32_bluepill', label: 'STM32 Blue Pill' },
];

interface CodeSimulatorPanelProps {
  lang: Language;
  t: UiCopy;
  boardPresent?: boolean;
  code: string;
  onChangeCode: (next: string) => void;
  boardCodes?: Record<string, string>;
  onChangeBoardCode?: (boardId: string, nextCode: string) => void;
  sdPersist?: boolean;
  onToggleSdPersist?: () => void;
  onClearSdFiles?: () => void;
  isRunning: boolean;
  isCompilingRun?: boolean;
  engineMode?: SimEngineMode;
  onChangeEngineMode?: (mode: SimEngineMode) => void;
  compileServerProbe?: CompileServerProbeResult | null;
  onRefreshCompileServer?: () => Promise<CompileServerProbeResult> | void;
  onRun: () => void;
  onStop: () => void;
  onReset: () => void;
  simState: SimulationState;
  onClearSerial: () => void;
  onSendSerial?: (text: string) => void;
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
  focusedBoardTrigger?: { boardId: string; seq: number } | null;
  linkedBoardIds?: string[];
}

export default function CodeSimulatorPanel({
  lang,
  t,
  boardPresent = true,
  code,
  onChangeCode,
  boardCodes = {},
  onChangeBoardCode,
  sdPersist = true,
  onToggleSdPersist,
  onClearSdFiles,
  isRunning,
  isCompilingRun = false,
  engineMode = 'cpp_interpret',
  onChangeEngineMode,
  compileServerProbe = null,
  onRefreshCompileServer,
  onRun,
  onStop,
  onReset,
  simState,
  onClearSerial,
  onSendSerial,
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
  focusedBoardTrigger = null,
  linkedBoardIds = [],
}: CodeSimulatorPanelProps) {
  const [copiedCode, setCopiedCode] = useState(false);
  const [insertedId, setInsertedId] = useState<string | null>(null);
  const [activeEditorBoardId, setActiveEditorBoardId] = useState<string>('main');
  const [activeSerialBoardId, setActiveSerialBoardId] = useState<string>('main');
  const [handledFocusSeq, setHandledFocusSeq] = useState<number>(0);

  if (focusedBoardTrigger && focusedBoardTrigger.seq !== handledFocusSeq) {
    setHandledFocusSeq(focusedBoardTrigger.seq);
    setActiveEditorBoardId(focusedBoardTrigger.boardId);
    setActiveSerialBoardId(focusedBoardTrigger.boardId);
  }
  const [compileBoard, setCompileBoard] = useState<CompileBoardId>('esp32_devkit_v1');
  const [isCompiling, setIsCompiling] = useState(false);
  const [compileResult, setCompileResult] = useState<CompileResult | null>(null);
  const [compileFetchError, setCompileFetchError] = useState<string | null>(null);
  const [showRawCompileLog, setShowRawCompileLog] = useState(false);
  const [showSupportMatrix, setShowSupportMatrix] = useState(false);
  const [exportedWokwi, setExportedWokwi] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const mcuBoards = useMemo(
    () =>
      components
        .filter((c) => COMPONENT_CATALOG[c.type]?.category === 'mcu')
        .map((c, idx) => ({
          comp: c,
          mac: `24:0A:C4:00:00:${(idx + 2).toString(16).toUpperCase().padStart(2, '0')}`,
          runnable: getComponentSimulationSupport(c).tier === 'live_sim',
        })),
    [components],
  );
  const runnableMcuBoards = useMemo(() => mcuBoards.filter((b) => b.runnable), [mcuBoards]);
  const effectiveEditorBoardId =
    activeEditorBoardId === 'main' || runnableMcuBoards.some((b) => b.comp.id === activeEditorBoardId)
      ? activeEditorBoardId
      : 'main';
  const activeCode =
    effectiveEditorBoardId === 'main' ? code : (boardCodes[effectiveEditorBoardId] ?? '');
  const activeExecutingLine =
    effectiveEditorBoardId === 'main'
      ? (simState.currentLine ?? null)
      : (simState.boardStates?.[effectiveEditorBoardId]?.currentLine ?? null);
  const handleActiveCodeChange = (nextVal: string) => {
    if (effectiveEditorBoardId === 'main') {
      onChangeCode(nextVal);
    } else {
      onChangeBoardCode?.(effectiveEditorBoardId, nextVal);
    }
  };

  const netlist = useMemo(
    () => buildCircuitNetlist(boardPresent, components, extraWires),
    [boardPresent, components, extraWires],
  );
  const wiringAudit = useMemo(() => auditCircuitWiring(netlist), [netlist]);

  const combinedHardwareWarnings = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const w of wiringAudit) {
      const msg = lang === 'th' ? w.messageTh : w.messageEn;
      if (!seen.has(msg)) {
        seen.add(msg);
        list.push(msg);
      }
    }
    for (const rw of simState.hardwareWarnings ?? []) {
      if (!seen.has(rw)) {
        seen.add(rw);
        list.push(rw);
      }
    }
    return list;
  }, [wiringAudit, simState.hardwareWarnings, lang]);

  const supportRows = useMemo(
    () =>
      components.map((c) => ({
        comp: c,
        support: getComponentSimulationSupport(c),
      })),
    [components],
  );

  const handleVerifyCompile = async () => {
    setIsCompiling(true);
    setCompileFetchError(null);
    setShowRawCompileLog(false);

    const runBrowserFallback = () => {
      const localResult = verifySketchInBrowser(activeCode, compileBoard);
      setCompileResult(localResult);
      setCompileFetchError(null);
    };

    const endpoints = resolveCompileServerEndpoints();
    if (!endpoints.syntaxCheckUrl) {
      runBrowserFallback();
      setIsCompiling(false);
      return;
    }

    try {
      const res = await fetch(endpoints.syntaxCheckUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ code: activeCode, board: compileBoard }),
      });
      if (!res.ok) {
        // Unavailable backend returns 404/405/5xx -> fall back cleanly to browser checker
        runBrowserFallback();
        return;
      }
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        runBrowserFallback();
        return;
      }
      const data = await res.json();
      if (!data || typeof data.ok !== 'boolean') {
        runBrowserFallback();
        return;
      }
      setCompileResult(data as CompileResult);
    } catch {
      runBrowserFallback();
    } finally {
      setIsCompiling(false);
    }
  };

  const jumpToEditorLine = (lineNumber: number) => {
    const el = textareaRef.current;
    if (!el) return;
    const lines = activeCode.split('\n');
    const clampedLine = Math.max(1, Math.min(lines.length, lineNumber));
    let offset = 0;
    for (let i = 0; i < clampedLine - 1; i++) {
      offset += lines[i].length + 1;
    }
    el.focus();
    el.setSelectionRange(offset, offset + (lines[clampedLine - 1]?.length ?? 0));
    const approxLineHeight = 19.2;
    el.scrollTop = Math.max(0, (clampedLine - 3) * approxLineHeight);
  };

  const handleExportWokwi = () => {
    const json = exportWokwiDiagramJson(boardPresent, components, extraWires);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'diagram.json';
    a.click();
    URL.revokeObjectURL(url);
    setExportedWokwi(true);
    window.setTimeout(() => setExportedWokwi(false), 1800);
  };

  const quickSnippets = useMemo(
    () =>
      components
        .filter((c) => {
          if (
            c.type === 'breadboard' ||
            c.type === 'battery18650' ||
            c.type === 'tp4056_charger' ||
            c.type === 'buck_converter' ||
            c.type === 'boost_converter' ||
            c.type === 'dc_power_12v' ||
            c.type === 'capacitor_module' ||
            c.type === 'cad_glb' ||
            COMPONENT_CATALOG[c.type]?.category === 'mcu' ||
            isPropComponent(c.type)
          ) {
            return false;
          }
          const sup = getComponentSimulationSupport(c);
          return sup.tier !== 'visual_cad_only';
        })
        .map((c) => buildComponentQuickSnippet(c, components, extraWires)),
    [components, extraWires],
  );

  const hasDht = components.some((c) => c.type === 'dht22');
  const hasSoilMoisture = components.some((c) => c.type === 'soil_moisture');
  const hasMq2 = components.some((c) => c.type === 'mq2_gas');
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
  const usesWifiOrEspNow =
    /\b(WiFi|esp_now_)\b/.test(activeCode) ||
    /\b(WiFi|esp_now_)\b/.test(code) ||
    runnableMcuBoards.length > 0;
  const pots = components.filter((c) => c.type === 'potentiometer');
  const buttons = components.filter((c) => c.type === 'button');
  const hasInteractiveInputs =
    hasDht ||
    hasSoilMoisture ||
    hasMq2 ||
    hasUltrasonic ||
    hasLdr ||
    hasSolarPanel ||
    hasPir ||
    hasRadar ||
    hasWaterTank ||
    hasWaterPump ||
    hasWaterLevel ||
    usesWifiOrEspNow ||
    pots.length > 0 ||
    buttons.length > 0;

  const liveWaterPct = Math.round(
    Math.max(0, Math.min(100, simState.waterLevelPct ?? envInputs.waterLevelPct ?? 25)),
  );

  const sdEntries = Object.entries(simState.sdFiles ?? {});
  const serialBoards = Object.entries(simState.boardStates ?? {});
  const displayedSerialLogs =
    activeSerialBoardId === 'main' || !simState.boardStates?.[activeSerialBoardId]
      ? simState.serialLogs
      : simState.boardStates[activeSerialBoardId].serialLogs;

  const handleCopyCode = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(activeCode);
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

  return (
    <div className="flex flex-col h-full gap-3">
      {/* Separated Toolbar: (1) Syntax Check vs (2) Run Simulation */}
      <div className="flex flex-col gap-2 pb-2.5 border-b border-[#D6C6AF] shrink-0">
        <div className="flex items-center justify-between gap-1.5 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              data-testid="verify-compile-btn"
              disabled={isCompiling}
              onClick={() => void handleVerifyCompile()}
              title={
                lang === 'th'
                  ? 'ตรวจไวยากรณ์ C++ และข้อจำกัดขาของบอร์ดที่เลือก (ยังไม่ link เป็น .bin)'
                  : 'Check C++ syntax & board GPIO constraints (does not link .bin firmware)'
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-stone-800 bg-stone-900 hover:bg-stone-800 disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isCompiling ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              )}
              <span>{lang === 'th' ? 'ตรวจไวยากรณ์' : 'Check Syntax'}</span>
            </button>

            {!isRunning ? (
              <button
                type="button"
                data-testid="run-sim-btn"
                disabled={isCompilingRun}
                onClick={onRun}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] disabled:opacity-60 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isCompilingRun ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5 fill-current" />
                )}
                <span>
                  {isCompilingRun
                    ? lang === 'th'
                      ? 'กำลังคอมไพล์ C++...'
                      : 'Compiling C++...'
                    : t.runSim}
                </span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="stop-sim-btn"
                onClick={onStop}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>{t.stopSim}</span>
              </button>
            )}

            <button
              type="button"
              onClick={onReset}
              aria-label={t.resetSim}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-700 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t.resetSim}</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              aria-label={lang === 'th' ? 'รุ่นบอร์ดเป้าหมายสำหรับตรวจคอมไพล์' : 'Compile Target Board'}
              data-testid="compile-board-select"
              value={compileBoard}
              onChange={(e) => setCompileBoard(e.target.value as CompileBoardId)}
              className="px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] text-[11px] font-mono text-stone-700 focus:outline-none focus:border-[#EA580C] cursor-pointer"
            >
              {COMPILE_BOARD_OPTIONS.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
            <span className="text-[11px] font-mono tabular-nums text-stone-500">
              {isRunning ? `RUN ${(simState.elapsedMs / 1000).toFixed(1)}s` : 'IDLE'}
            </span>
          </div>
        </div>

        {/* Simulation Engine Selector + Auto-Detected Compile Server Readiness */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <select
              aria-label={lang === 'th' ? 'เลือกโหมด Engine จำลองการทำงาน' : 'Simulation Runtime Engine'}
              data-testid="sim-engine-select"
              value={engineMode}
              onChange={(e) => onChangeEngineMode?.(e.target.value as SimEngineMode)}
              className="px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] text-[11px] font-medium text-stone-700 focus:outline-none focus:border-[#EA580C] cursor-pointer"
            >
              <option value="cpp_interpret">
                {lang === 'th' ? 'Arduino Fast TS (ในเบราว์เซอร์)' : 'Arduino Fast TS (Browser)'}
              </option>
              <option value="cpp_gcc_hal">
                {compileServerProbe?.cppHalAvailable
                  ? lang === 'th'
                    ? 'C++ g++ HAL จริง (พร้อมใช้งาน)'
                    : 'C++ Real g++ HAL (Ready)'
                  : lang === 'th'
                    ? 'C++ g++ HAL จริง (ต้องต่อ Server)'
                    : 'C++ Real g++ HAL (Server Required)'}
              </option>
              <option value="micropython">MicroPython (ESP32)</option>
              <option value="riscv_c3">RISC-V ESP32-C3 (RV32I)</option>
            </select>

            {engineMode === 'micropython' && (
              <button
                type="button"
                onClick={() => onChangeCode(DEFAULT_MICROPYTHON_CODE)}
                className="px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-medium text-stone-700 cursor-pointer whitespace-nowrap"
              >
                {lang === 'th' ? 'โหลดตัวอย่าง MicroPython' : 'Load MicroPython Demo'}
              </button>
            )}
            {engineMode === 'riscv_c3' && (
              <button
                type="button"
                onClick={() => onChangeCode(DEFAULT_RISCV_C3_ASM)}
                className="px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-medium text-stone-700 cursor-pointer whitespace-nowrap"
              >
                {lang === 'th' ? 'โหลดตัวอย่าง RISC-V' : 'Load RISC-V Demo'}
              </button>
            )}
          </div>

          <button
            type="button"
            data-testid="compile-server-status"
            onClick={() => void onRefreshCompileServer?.()}
            title={
              compileServerProbe?.status === 'online'
                ? compileServerProbe.source === 'external'
                  ? `External Compile Server: ${compileServerProbe.baseUrl}`
                  : lang === 'th'
                    ? 'เชื่อมต่อ Compile Server ใน Studio สำเร็จ (คลิกเพื่อตรวจสอบใหม่)'
                    : 'Connected to Studio g++ Compile Server (click to re-check)'
                : lang === 'th'
                  ? 'คลิกเพื่อตรวจสอบสถานะ Compile Server (/health)'
                  : 'Click to probe Compile Server (/health)'
            }
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[10px] font-mono transition-colors cursor-pointer whitespace-nowrap ${
              compileServerProbe?.status === 'online'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                : compileServerProbe?.status === 'browser-only'
                  ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                  : 'border-[#CDBEAA] bg-[#EAE0D0] text-stone-700 hover:bg-[#DFD1BC]'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                compileServerProbe?.status === 'online'
                  ? 'bg-emerald-500'
                  : compileServerProbe?.status === 'browser-only'
                    ? 'bg-amber-500'
                    : 'bg-stone-400'
              }`}
            />
            <span>
              {compileServerProbe?.status === 'online'
                ? compileServerProbe.source === 'external'
                  ? 'External g++'
                  : 'Studio g++'
                : compileServerProbe?.status === 'browser-only'
                  ? 'Browser Only'
                  : compileServerProbe === null
                    ? 'Checking...'
                    : 'Server Offline'}
            </span>
          </button>
        </div>

        {/* Real C++ Compiler Diagnostics Banner */}
        {(compileResult || compileFetchError) && (
          <div
            data-testid="compile-result-panel"
            className={`rounded-lg border px-2.5 py-2 text-xs space-y-1.5 ${
              compileFetchError || (compileResult && !compileResult.ok)
                ? 'border-red-200 bg-red-50 text-red-900'
                : 'border-emerald-200 bg-emerald-50 text-emerald-900'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold min-w-0">
                {compileFetchError || (compileResult && !compileResult.ok) ? (
                  <XCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                )}
                <span className="truncate">
                  {compileFetchError
                    ? compileFetchError
                    : compileResult?.ok
                      ? compileResult.compilerEngine === 'browser-checker'
                        ? lang === 'th'
                          ? `ตรวจไวยากรณ์ผ่าน (เบราว์เซอร์ · ยังไม่ build · ${compileResult.boardLabel})`
                          : `Syntax OK (Browser only · Not built · ${compileResult.boardLabel})`
                        : lang === 'th'
                          ? `ตรวจไวยากรณ์ C++ ผ่าน (g++ -fsyntax-only · ยังไม่ link .bin · ${compileResult.boardLabel})`
                          : `C++ Syntax OK (g++ -fsyntax-only · Not linked · ${compileResult.boardLabel})`
                      : compileResult?.compilerEngine === 'browser-checker'
                        ? lang === 'th'
                          ? `ไม่ผ่านตรวจไวยากรณ์/บอร์ด (${compileResult?.diagnostics.filter((d) => d.severity === 'error').length ?? 1} จุด · ยังไม่ build)`
                          : `Syntax / Target Check Failed (${compileResult?.diagnostics.filter((d) => d.severity === 'error').length ?? 1} error(s) · Not built)`
                        : lang === 'th'
                          ? `ไม่ผ่านตรวจโค้ด/บอร์ด (${compileResult?.diagnostics.filter((d) => d.severity === 'error').length ?? 1} ข้อผิดพลาด · g++ syntax check)`
                          : `Check Failed (${compileResult?.diagnostics.filter((d) => d.severity === 'error').length ?? 1} error(s) · g++ syntax check)`}
                </span>
              </div>
              {compileResult && (
                <div className="flex items-center gap-1.5 shrink-0 font-mono text-[10px] opacity-80">
                  <span>{compileResult.durationMs}ms</span>
                  {compileResult.rawLog && (
                    <button
                      type="button"
                      onClick={() => setShowRawCompileLog((v) => !v)}
                      className="underline cursor-pointer"
                    >
                      {showRawCompileLog ? 'Hide log' : 'Raw log'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCompileResult(null);
                      setCompileFetchError(null);
                    }}
                    className="hover:opacity-100 cursor-pointer"
                    aria-label="Close compile diagnostics"
                  >
                    ×
                  </button>
                </div>
              )}
            </div>

            {compileResult && compileResult.diagnostics.length > 0 && (
              <div className="space-y-1 max-h-24 overflow-y-auto">
                {compileResult.diagnostics.map((d, idx) => (
                  <button
                    key={`${d.line ?? 0}-${d.col ?? 0}-${idx}`}
                    type="button"
                    onClick={() => jumpToEditorLine(d.line ?? 1)}
                    className={`w-full text-left font-mono text-[10.5px] px-1.5 py-1 rounded flex items-start gap-1.5 cursor-pointer transition-colors ${
                      d.severity === 'error'
                        ? 'bg-red-100/80 hover:bg-red-100 text-red-900'
                        : 'bg-amber-100/80 hover:bg-amber-100 text-amber-950'
                    }`}
                  >
                    <span className="font-bold shrink-0">
                      L{d.line ?? 1}:{d.col ?? 1}
                    </span>
                    <span className="break-words">
                      [{d.source === 'board_check' ? 'HW' : d.severity.toUpperCase()}] {d.message}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {showRawCompileLog && compileResult?.rawLog && (
              <pre className="p-2 rounded bg-stone-900 text-stone-200 font-mono text-[10px] overflow-x-auto max-h-24">
                {compileResult.rawLog}
              </pre>
            )}
          </div>
        )}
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
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[#EA580C]/45 bg-[#FCEBD9] hover:bg-[#F7DEC4] text-[#C2410C] text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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
                        : 'border-[#CDBEAA] bg-[#FAF3E6] hover:border-[#EA580C] text-stone-800'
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

      {/* Canonical Netlist & ESP32 Hardware Electrical Warnings */}
      {combinedHardwareWarnings.length > 0 && (
        <div
          data-testid="hardware-warnings-panel"
          className="rounded-lg border border-amber-300 bg-amber-50/90 px-2.5 py-2 text-xs text-amber-950 space-y-1 shrink-0"
        >
          <div className="flex items-center gap-1.5 font-semibold text-[11px] text-amber-900">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span>
              {lang === 'th'
                ? `แจ้งเตือนสายไฟ / ข้อจำกัดขาฮาร์ดแวร์ (${combinedHardwareWarnings.length})`
                : `Wiring & Hardware Constraints (${combinedHardwareWarnings.length})`}
            </span>
          </div>
          <ul className="space-y-0.5 max-h-20 overflow-y-auto font-mono text-[10.5px] text-amber-900 list-disc pl-4">
            {combinedHardwareWarnings.map((msg, i) => (
              <li key={i} className="break-words">
                {msg}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Arduino / ESP32 C++ Editor with Multi-Board Switcher & Synced Line Numbers */}
      <div className="flex flex-col flex-1 min-h-[190px] rounded-xl border border-[#CDBEAA] bg-[#1E1E1E] overflow-hidden">
        {runnableMcuBoards.length > 0 && (
          <div
            data-testid="multi-board-editor-tabs"
            className="flex items-center gap-1 px-2.5 py-1.5 bg-[#19191A] border-b border-[#2E2E30] overflow-x-auto"
          >
            <button
              type="button"
              onClick={() => setActiveEditorBoardId('main')}
              className={`px-2 py-0.5 rounded text-[10.5px] font-mono whitespace-nowrap cursor-pointer ${
                effectiveEditorBoardId === 'main'
                  ? 'bg-[#EA580C] text-white font-semibold'
                  : 'bg-[#2A2A2D] text-stone-300 hover:bg-[#353538]'
              }`}
            >
              ESP32 Main (24:0A:C4:00:00:01)
            </button>
            {runnableMcuBoards.map((b) => (
              <button
                key={b.comp.id}
                type="button"
                data-testid={`board-editor-tab-${b.comp.id}`}
                onClick={() => {
                  setActiveEditorBoardId(b.comp.id);
                  if (!boardCodes[b.comp.id]) {
                    onChangeBoardCode?.(
                      b.comp.id,
                      `#include <esp_now.h>\n#include <WiFi.h>\n\nvoid OnDataRecv(const uint8_t *mac, const uint8_t *incomingData, int len) {\n  Serial.println("RX [" + String(mac) + "]: " + String(incomingData));\n  esp_now_send(mac, "ACK:" + String(incomingData));\n}\n\nvoid setup() {\n  Serial.begin(115200);\n  WiFi.mode(WIFI_STA);\n  esp_now_init();\n  esp_now_register_recv_cb(OnDataRecv);\n  Serial.println("${b.comp.label} MAC=${b.mac} Ready");\n}\n\nvoid loop() {\n  delay(400);\n}\n`,
                    );
                  }
                }}
                className={`px-2 py-0.5 rounded text-[10.5px] font-mono whitespace-nowrap cursor-pointer ${
                  effectiveEditorBoardId === b.comp.id
                    ? 'bg-[#EA580C] text-white font-semibold'
                    : 'bg-[#2A2A2D] text-stone-300 hover:bg-[#353538]'
                }`}
              >
                {b.comp.label} ({b.mac})
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between px-3 py-1.5 bg-[#252526] border-b border-[#333333] text-xs text-stone-300 gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="font-mono text-[11.5px] shrink-0">
              {effectiveEditorBoardId === 'main'
                ? 'sketch_esp32.ino'
                : `${effectiveEditorBoardId.slice(0, 14)}.ino`}
            </span>
            {linkedBoardIds.includes(effectiveEditorBoardId) && (
              <span
                data-testid="editor-hw-linked-badge"
                className="px-1.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/40 text-emerald-300 font-mono text-[10px] whitespace-nowrap shrink-0"
              >
                {lang === 'th' ? 'บอร์ดจริง' : 'USB Twin'}
              </span>
            )}
            {codeFeedback && (
              <span
                data-testid="code-feedback-badge"
                className="text-[10.5px] text-emerald-300 bg-emerald-950/80 border border-emerald-700/60 px-2 py-0.5 rounded truncate min-w-0"
              >
                {codeFeedback}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {!codeFeedback && (
              <span className="text-[11px] text-stone-400 hidden sm:inline">ESP32 Arduino C++</span>
            )}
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
        <ArduinoCodeEditor
          value={activeCode}
          onChange={handleActiveCodeChange}
          activeLine={activeExecutingLine}
          isRunning={isRunning}
          textareaRef={textareaRef}
          onCursorSync={syncCursorPosition}
        />
      </div>

      {/* Live Hardware Output Strip (LCD 16x2 / MicroSD / Buzzer) */}
      {(hasLcd || hasMicroSd || (hasBuzzer && simState.buzzerFreq > 0)) && (
        <div className="space-y-1.5 shrink-0">
          {hasLcd && (
            <div
              data-testid="lcd-output-panel"
              className={`rounded-lg border px-3 py-1.5 font-mono text-xs transition-colors ${
                simState.lcdDisplayOn === false
                  ? 'border-slate-700 bg-[#0B2A3C] text-sky-400/50'
                  : 'border-[#0369A1] bg-[#075985] text-sky-100'
              }`}
            >
              <div className="text-[10px] text-sky-300 mb-0.5">
                {simState.lcdDisplayOn === false
                  ? 'LCD 16×2 I2C (Display OFF)'
                  : 'LCD 16×2 I2C Output'}
              </div>
              <div className="leading-tight tracking-wider">
                {simState.lcdDisplayOn === false ? '\u00A0' : (simState.lcdLines[0] || '\u00A0')}
              </div>
              <div className="leading-tight tracking-wider">
                {simState.lcdDisplayOn === false ? '\u00A0' : (simState.lcdLines[1] || '\u00A0')}
              </div>
            </div>
          )}

          {hasMicroSd && (
            <div className="rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] px-3 py-1.5 text-xs">
              <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-stone-700 mb-1 flex-wrap">
                <span className="inline-flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5 text-blue-600" />
                  <span>MicroSD Virtual Files ({sdEntries.length})</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="sd-persist-toggle"
                    onClick={onToggleSdPersist}
                    title={
                      lang === 'th'
                        ? 'สลับโหมดเก็บไฟล์บน MicroSD ข้ามการหยุด/เริ่มรัน หรือล้างทุกครั้งที่เริ่มใหม่'
                        : 'Toggle persistent MicroSD card across runs vs temporary per-run session'
                    }
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold cursor-pointer transition-colors ${
                      sdPersist
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                        : 'border-amber-300 bg-amber-50 text-amber-800'
                    }`}
                  >
                    {sdPersist
                      ? lang === 'th'
                        ? 'การ์ดถาวร (จำไฟล์ข้ามรอบ)'
                        : 'Persist Card'
                      : lang === 'th'
                        ? 'ไฟล์ชั่วคราว (ล้างเมื่อเริ่มรัน)'
                        : 'Temp (Reset on Run)'}
                  </button>
                  {sdEntries.length > 0 && onClearSdFiles && (
                    <button
                      type="button"
                      data-testid="sd-clear-btn"
                      onClick={onClearSdFiles}
                      className="px-1.5 py-0.5 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-red-50 hover:text-red-700 text-[10px] font-semibold text-stone-700 cursor-pointer"
                    >
                      {lang === 'th' ? 'ล้างการ์ด' : 'Format'}
                    </button>
                  )}
                  <span className="font-mono text-[10px] text-stone-400">
                    {simState.sdActive ? 'SPI R/W' : 'IDLE'}
                  </span>
                </div>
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
        <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-2.5 space-y-2 max-h-44 overflow-y-auto shrink-0">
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
                  data-testid={`sim-button-toggle-${btn.id}`}
                  aria-pressed={pressed}
                  onClick={() =>
                    onUpdateEnvInputs((p) => ({
                      ...p,
                      buttonStates: { ...p.buttonStates, [btn.id]: !p.buttonStates[btn.id] },
                    }))
                  }
                  className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    pressed
                      ? 'bg-[#EA580C] text-white'
                      : 'bg-[#F2E8DA] text-stone-800 border border-[#CDBEAA] hover:bg-[#EAE0D0]'
                  }`}
                >
                  {pressed ? 'PRESSED (LOW)' : 'Released (HIGH)'}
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
                    : 'bg-[#F2E8DA] text-stone-800 border border-[#CDBEAA] hover:bg-[#EAE0D0]'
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
                    : 'bg-[#F2E8DA] text-stone-800 border border-[#CDBEAA] hover:bg-[#EAE0D0]'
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
                        : 'border-sky-200 bg-[#FAF3E6] hover:bg-sky-100 text-sky-800'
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
                      className="px-2 py-0.5 rounded border border-sky-200 bg-[#FAF3E6] hover:bg-sky-100 text-[10px] font-mono font-semibold text-sky-800 cursor-pointer"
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
                  {t.distance} (2–400 cm)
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
                data-testid="hcsr04-distance-slider"
                min={2}
                max={400}
                value={envInputs.distanceCm}
                onChange={(e) =>
                  onUpdateEnvInputs((p) => ({ ...p, distanceCm: Number(e.target.value) }))
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
          )}

          {hasSoilMoisture && (
            <label className="block space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-stone-600">
                  {lang === 'th' ? 'ความชื้นในดิน (Capacitive Probe)' : 'Soil Moisture (Capacitive)'}
                </span>
                <span className="font-mono tabular-nums font-semibold">
                  {envInputs.soilMoisturePct ?? 42}%
                </span>
              </div>
              <input
                type="range"
                data-testid="soil-moisture-slider"
                min={0}
                max={100}
                step={1}
                value={envInputs.soilMoisturePct ?? 42}
                onChange={(e) =>
                  onUpdateEnvInputs((p) => ({ ...p, soilMoisturePct: Number(e.target.value) }))
                }
                className="w-full accent-[#EA580C]"
              />
            </label>
          )}

          {hasMq2 && (
            <label className="block space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-stone-600">
                  {lang === 'th' ? 'ระดับแก๊ส/ควัน MQ-2 (ppm)' : 'MQ-2 Gas / Smoke (ppm)'}
                </span>
                <span className="font-mono tabular-nums font-semibold">
                  {envInputs.gasPpm ?? 180} ppm
                </span>
              </div>
              <input
                type="range"
                data-testid="mq2-gas-slider"
                min={0}
                max={1000}
                step={10}
                value={envInputs.gasPpm ?? 180}
                onChange={(e) =>
                  onUpdateEnvInputs((p) => ({ ...p, gasPpm: Number(e.target.value) }))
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

          {usesWifiOrEspNow && (
            <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/50 p-2 space-y-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-950">
                  <Wifi className="w-3.5 h-3.5 text-indigo-600" />
                  <span>{lang === 'th' ? 'เครือข่ายจำลอง Wi-Fi / ESP-NOW' : 'Virtual Wi-Fi / ESP-NOW'}</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <span
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-bold ${
                      simState.wifiConnected
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-stone-200 text-stone-700'
                    }`}
                  >
                    {simState.wifiConnected ? simState.wifiIp || 'CONNECTED' : 'DISCONNECTED'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateEnvInputs((p) => ({ ...p, wifiApOnline: !(p.wifiApOnline !== false) }))
                    }
                    className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold cursor-pointer ${
                      envInputs.wifiApOnline !== false
                        ? 'border-indigo-300 bg-[#FAF3E6] text-indigo-800'
                        : 'border-red-300 bg-red-50 text-red-700'
                    }`}
                  >
                    {envInputs.wifiApOnline !== false ? 'AP: ON' : 'AP: OFF'}
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  aria-label="Virtual Wi-Fi SSID"
                  value={envInputs.wifiSsid ?? 'ESP32_Lab_WiFi'}
                  onChange={(e) =>
                    onUpdateEnvInputs((p) => ({ ...p, wifiSsid: e.target.value }))
                  }
                  placeholder="AP SSID"
                  className="px-2 py-1 rounded border border-indigo-200 bg-[#FAF3E6] font-mono text-[10.5px] text-stone-800"
                />
                <input
                  type="text"
                  aria-label="Virtual Wi-Fi Password"
                  value={envInputs.wifiPass ?? '12345678'}
                  onChange={(e) =>
                    onUpdateEnvInputs((p) => ({ ...p, wifiPass: e.target.value }))
                  }
                  placeholder="AP Pass"
                  className="px-2 py-1 rounded border border-indigo-200 bg-[#FAF3E6] font-mono text-[10.5px] text-stone-800"
                />
              </div>
              {(simState.espNowPackets?.length ?? 0) > 0 && (
                <div className="flex items-center gap-1.5 font-mono text-[10px] text-indigo-900">
                  <Radio className="w-3 h-3 text-indigo-600 shrink-0" />
                  <span className="truncate">
                    ESP-NOW Packets: {simState.espNowPackets?.length} (last:{' '}
                    {simState.espNowPackets![simState.espNowPackets!.length - 1].payload})
                  </span>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Wokwi-Grade Lab Telemetry: Two-Way Serial Monitor, Live Plotter & MNA Multimeter */}
      <LabTelemetryTabs
        lang={lang}
        serialTitle={t.serialMonitor}
        clearLabel={t.clearLogs}
        simState={simState}
        displayedSerialLogs={displayedSerialLogs}
        serialBoards={serialBoards}
        activeSerialBoardId={activeSerialBoardId}
        onChangeActiveSerialBoardId={setActiveSerialBoardId}
        onClearSerial={onClearSerial}
        onSendSerial={onSendSerial}
        isRunning={isRunning}
        components={components}
      />

      {/* Honest Peripheral Simulation Matrix + Wokwi diagram.json Export */}
      <div
        data-testid="support-matrix-panel"
        className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] overflow-hidden shrink-0"
      >
        <div className="flex items-center justify-between px-3 py-1.5 bg-[#EAE0D0] gap-2">
          <button
            type="button"
            onClick={() => setShowSupportMatrix((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-stone-700 hover:text-stone-900 cursor-pointer min-w-0"
          >
            <Cpu className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
            <span className="truncate">
              {lang === 'th'
                ? `ขอบเขตการจำลอง (${supportRows.length} ชิ้น)`
                : `Simulation Scope (${supportRows.length} parts)`}
            </span>
            {showSupportMatrix ? (
              <ChevronUp className="w-3.5 h-3.5 text-stone-400 shrink-0" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-stone-400 shrink-0" />
            )}
          </button>
          <button
            type="button"
            data-testid="export-wokwi-btn"
            onClick={handleExportWokwi}
            title={
              lang === 'th'
                ? 'ส่งออกไฟล์ diagram.json สำหรับทดสอบเทียบใน Wokwi'
                : 'Export diagram.json to verify this circuit in Wokwi'
            }
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#CDBEAA] bg-[#FAF3E6] hover:border-[#EA580C] text-[10.5px] font-semibold text-stone-700 hover:text-[#C2410C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {exportedWokwi ? (
              <Check className="w-3 h-3 text-emerald-600" />
            ) : (
              <Download className="w-3 h-3" />
            )}
            <span>{exportedWokwi ? 'diagram.json ✓' : 'Wokwi JSON'}</span>
          </button>
        </div>

        {showSupportMatrix && (
          <div className="p-2.5 border-t border-[#D6C6AF] space-y-1.5 max-h-36 overflow-y-auto text-[11px]">
            <div className="text-[10.5px] text-stone-600 leading-snug">
              {lang === 'th'
                ? 'ตัวรันจำลองใช้ Netlist สายไฟชุดเดียวกับ 3D และผังวงจร · ตรวจไวยากรณ์ C++ ผ่านปุ่ม "ตรวจไวยากรณ์" หรือส่งออก Wokwi diagram.json เพื่อเทียบเฟิร์มแวร์จริง'
                : 'Live simulator shares the exact netlist with 3D & schematic · Use "Check Syntax" or export Wokwi diagram.json to verify real firmware.'}
            </div>
            {supportRows.length === 0 ? (
              <div className="text-[10.5px] text-stone-400 italic">
                {lang === 'th'
                  ? 'ยังไม่ได้วางอุปกรณ์เสริม (ESP32 DevKit V1 พร้อมจำลองขา GPIO)'
                  : 'No external components placed yet (ESP32 DevKit V1 GPIOs active).'}
              </div>
            ) : (
              supportRows.map(({ comp, support }) => (
                <div
                  key={comp.id}
                  className="flex items-center justify-between gap-2 py-0.5 border-b border-[#E2D4C0] last:border-0"
                >
                  <span className="font-medium text-stone-800 truncate">{comp.label}</span>
                  <span
                    title={lang === 'th' ? support.reasonTh : support.reasonEn}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap shrink-0 ${
                      support.tier === 'live_sim'
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : support.tier === 'power_passive'
                          ? 'bg-amber-50 text-amber-800 border border-amber-200'
                          : 'bg-stone-100 text-stone-600 border border-stone-200'
                    }`}
                  >
                    {lang === 'th' ? support.badgeTh : support.badgeEn}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
