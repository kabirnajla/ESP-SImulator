'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Gauge, Send, Terminal, Trash2 } from 'lucide-react';
import {
  computeGpioPinVoltage,
  extractSerialPlotSeries,
} from '@/lib/serialPlotter';
import type { Language, PlacedComponent, SerialLogEntry, SimulationState } from '@/lib/types';

const CHANNEL_COLORS = [
  '#EA580C',
  '#0284C7',
  '#16A34A',
  '#9333EA',
  '#D97706',
  '#DC2626',
];

type InstrumentTab = 'serial' | 'plotter' | 'multimeter';
type LineEnding = '\n' | '\r\n' | '';

interface LabTelemetryTabsProps {
  lang: Language;
  serialTitle: string;
  clearLabel: string;
  simState: SimulationState;
  displayedSerialLogs: SerialLogEntry[];
  serialBoards: Array<[string, { boardLabel: string; serialLogs: SerialLogEntry[] }]>;
  activeSerialBoardId: string;
  onChangeActiveSerialBoardId: (id: string) => void;
  onClearSerial: () => void;
  onSendSerial?: (text: string) => void;
  isRunning: boolean;
  components: PlacedComponent[];
}

export default function LabTelemetryTabs({
  lang,
  serialTitle,
  clearLabel,
  simState,
  displayedSerialLogs,
  serialBoards,
  activeSerialBoardId,
  onChangeActiveSerialBoardId,
  onClearSerial,
  onSendSerial,
  isRunning,
  components,
}: LabTelemetryTabsProps) {
  const [activeTab, setActiveTab] = useState<InstrumentTab>('serial');
  const [txText, setTxText] = useState('');
  const [lineEnding, setLineEnding] = useState<LineEnding>('\n');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const plotData = useMemo(
    () => extractSerialPlotSeries(displayedSerialLogs, 60),
    [displayedSerialLogs],
  );

  // Draw live waveform on canvas when Plotter tab is active
  useEffect(() => {
    if (activeTab !== 'plotter') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Warm cream drafting grid background
    ctx.fillStyle = '#F2E8DA';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#D6C6AF';
    ctx.lineWidth = 1;
    for (let gy = 1; gy <= 3; gy++) {
      const y = (h / 4) * gy;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    if (plotData.points.length < 1 || plotData.channels.length === 0) return;

    const padX = 8;
    const padY = 12;
    const span = Math.max(0.001, plotData.maxVal - plotData.minVal);
    const n = plotData.points.length;

    plotData.channels.forEach((ch, chIdx) => {
      ctx.strokeStyle = CHANNEL_COLORS[chIdx % CHANNEL_COLORS.length];
      ctx.lineWidth = 2;
      ctx.beginPath();
      let started = false;
      plotData.points.forEach((pt, idx) => {
        const val = pt.values[ch];
        if (typeof val !== 'number') return;
        const x = n === 1 ? w / 2 : padX + (idx / (n - 1)) * (w - padX * 2);
        const norm = (val - plotData.minVal) / span;
        const y = h - padY - norm * (h - padY * 2);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      });
      ctx.stroke();
    });
  }, [activeTab, plotData]);

  const activeGpioEntries = useMemo(() => {
    return Object.entries(simState.pins)
      .map(([gpioStr, state]) => ({
        gpio: Number(gpioStr),
        mode: state.mode,
        digital: state.digital,
        pwmDuty: state.pwmDuty,
        voltageV: computeGpioPinVoltage(state),
      }))
      .sort((a, b) => a.gpio - b.gpio);
  }, [simState.pins]);

  const overcurrentCount = useMemo(() => {
    const comps = simState.electrical?.components;
    if (!comps) return 0;
    return Object.values(comps).filter((c) => c.overcurrent || c.burned).length;
  }, [simState.electrical]);

  const componentLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of components) map.set(c.id, c.label);
    return map;
  }, [components]);

  const handleTxSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!txText && lineEnding === '') return;
    onSendSerial?.(`${txText}${lineEnding}`);
    setTxText('');
  };

  return (
    <div
      data-testid="lab-telemetry-panel"
      className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] overflow-hidden shrink-0"
    >
      {/* Instrument Mode Tabs */}
      <div className="flex items-center justify-between px-2.5 py-1.5 bg-[#EAE0D0] border-b border-[#D6C6AF] gap-1.5">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            data-testid="tab-serial-monitor"
            onClick={() => setActiveTab('serial')}
            title={serialTitle}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'serial'
                ? 'bg-stone-900 text-white'
                : 'text-stone-700 hover:text-stone-900 hover:bg-[#FAF3E6]/80'
            }`}
          >
            <Terminal className="w-3 h-3 shrink-0" />
            <span>Serial</span>
          </button>
          <button
            type="button"
            data-testid="tab-serial-plotter"
            onClick={() => setActiveTab('plotter')}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'plotter'
                ? 'bg-stone-900 text-white'
                : 'text-stone-700 hover:text-stone-900 hover:bg-[#FAF3E6]/80'
            }`}
          >
            <Activity className="w-3 h-3 shrink-0" />
            <span>{lang === 'th' ? 'Plotter' : 'Plotter'}</span>
            {plotData.channels.length > 0 && (
              <span className="text-[9.5px] font-mono opacity-80">
                ({plotData.channels.length})
              </span>
            )}
          </button>
          <button
            type="button"
            data-testid="tab-multimeter"
            onClick={() => setActiveTab('multimeter')}
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
              activeTab === 'multimeter'
                ? 'bg-stone-900 text-white'
                : 'text-stone-700 hover:text-stone-900 hover:bg-[#FAF3E6]/80'
            }`}
          >
            <Gauge className="w-3 h-3 shrink-0" />
            <span>{lang === 'th' ? 'มิเตอร์ / ขาไฟ' : 'Multimeter'}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeTab === 'serial' && serialBoards.length > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onChangeActiveSerialBoardId('main')}
                className={`px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer whitespace-nowrap ${
                  activeSerialBoardId === 'main'
                    ? 'bg-stone-800 text-white'
                    : 'bg-[#FAF3E6] border border-[#CDBEAA] text-stone-700'
                }`}
              >
                Main ({simState.serialLogs.length})
              </button>
              {serialBoards.map(([id, bState]) => (
                <button
                  key={id}
                  type="button"
                  data-testid={`serial-tab-${id}`}
                  onClick={() => onChangeActiveSerialBoardId(id)}
                  className={`px-1.5 py-0.5 rounded text-[10px] font-mono cursor-pointer whitespace-nowrap ${
                    activeSerialBoardId === id
                      ? 'bg-stone-800 text-white'
                      : 'bg-[#FAF3E6] border border-[#CDBEAA] text-stone-700'
                  }`}
                >
                  {bState.boardLabel.split(' ')[0]} ({bState.serialLogs.length})
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={onClearSerial}
            aria-label={clearLabel}
            title={clearLabel}
            className="inline-flex items-center gap-1 text-[11px] text-stone-500 hover:text-stone-900 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3 h-3 shrink-0" />
            <span>{lang === 'th' ? 'ล้าง' : 'Clear'}</span>
          </button>
        </div>
      </div>

      {/* Tab 1: Two-Way Serial Monitor */}
      {activeTab === 'serial' && (
        <div>
          <div
            data-testid="serial-monitor-output"
            className="h-24 overflow-y-auto p-2.5 font-mono text-[11.5px] bg-[#F2E8DA] space-y-1"
          >
            {displayedSerialLogs.length === 0 ? (
              <div className="text-stone-500 italic">Waiting for Serial.println()...</div>
            ) : (
              displayedSerialLogs.map((log) => (
                <div
                  key={log.id}
                  className={`flex gap-2 ${
                    log.text.startsWith('>') ? 'text-[#C2410C] font-semibold' : 'text-stone-800'
                  }`}
                >
                  <span className="text-stone-500 tabular-nums shrink-0">
                    [{(log.timeMs / 1000).toFixed(2)}s]
                  </span>
                  <span className="break-all">{log.text}</span>
                </div>
              ))
            )}
          </div>

          {onSendSerial && (
            <form
              onSubmit={handleTxSubmit}
              className="flex items-center gap-1.5 px-2 py-1.5 border-t border-[#D6C6AF] bg-[#FAF3E6]"
            >
              <input
                type="text"
                data-testid="serial-tx-input"
                aria-label={lang === 'th' ? 'ส่งคำสั่งเข้า Serial RX' : 'Send Serial TX command'}
                value={txText}
                onChange={(e) => setTxText(e.target.value)}
                disabled={!isRunning}
                placeholder={
                  isRunning
                    ? lang === 'th'
                      ? 'พิมพ์ส่งเข้า Serial.read() เช่น ON, 120...'
                      : 'Send to Serial.read() e.g. ON, 120...'
                    : lang === 'th'
                      ? 'กดเริ่มรันเพื่อส่งคำสั่ง Serial...'
                      : 'Start simulation to send Serial input...'
                }
                className="flex-1 min-w-0 px-2 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] disabled:opacity-60 font-mono text-[11px] text-stone-900 focus:outline-none focus:border-[#EA580C]"
              />
              <select
                aria-label="Line ending"
                value={lineEnding}
                onChange={(e) => setLineEnding(e.target.value as LineEnding)}
                disabled={!isRunning}
                className="px-1.5 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] text-[10.5px] font-mono text-stone-700 disabled:opacity-60"
              >
                <option value={'\n'}>NL</option>
                <option value={'\r\n'}>CRLF</option>
                <option value={''}>None</option>
              </select>
              <button
                type="submit"
                data-testid="serial-tx-send"
                disabled={!isRunning}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#EA580C] hover:bg-[#C2410C] disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer shrink-0"
              >
                <Send className="w-3 h-3" />
                <span>{lang === 'th' ? 'ส่ง' : 'Send'}</span>
              </button>
            </form>
          )}
        </div>
      )}

      {/* Tab 2: Live Serial Plotter */}
      {activeTab === 'plotter' && (
        <div data-testid="serial-plotter-view" className="p-2.5 bg-[#F2E8DA] space-y-1.5">
          {plotData.channels.length === 0 ? (
            <div className="h-24 flex items-center justify-center text-center text-[11px] text-stone-600 px-4">
              {lang === 'th'
                ? 'พิมพ์ค่าตัวเลขผ่าน Serial.println("temp:27.5, hum:62") เพื่อดูกราฟสัญญาณสดแบบ Arduino Plotter'
                : 'Print numeric values via Serial.println("temp:27.5, hum:62") to plot live waveforms.'}
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 flex-wrap text-[10.5px] font-mono">
                <div className="flex items-center gap-2 flex-wrap">
                  {plotData.channels.map((ch, idx) => {
                    const lastPt = plotData.points[plotData.points.length - 1];
                    const latest = lastPt?.values[ch];
                    return (
                      <span key={ch} className="inline-flex items-center gap-1 text-stone-800">
                        <span
                          className="w-2 h-2 rounded-full inline-block"
                          style={{ backgroundColor: CHANNEL_COLORS[idx % CHANNEL_COLORS.length] }}
                        />
                        <span>{ch}:</span>
                        <span className="font-bold">
                          {typeof latest === 'number' ? latest.toFixed(1) : '-'}
                        </span>
                      </span>
                    );
                  })}
                </div>
                <span className="text-stone-500">
                  [{plotData.minVal.toFixed(1)} .. {plotData.maxVal.toFixed(1)}]
                </span>
              </div>
              <canvas
                ref={canvasRef}
                width={380}
                height={96}
                className="w-full h-24 rounded-lg border border-[#D6C6AF] block"
              />
            </>
          )}
        </div>
      )}

      {/* Tab 3: Live Multimeter & GPIO Voltage Inspector */}
      {activeTab === 'multimeter' && (
        <div
          data-testid="multimeter-view"
          className="h-32 overflow-y-auto p-2.5 bg-[#F2E8DA] space-y-2 text-[11px]"
        >
          <div className="grid grid-cols-3 gap-1.5 font-mono">
            <div className="rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] px-2 py-1">
              <div className="text-[9.5px] text-stone-500">5V / 3.3V BUS</div>
              <div className="font-bold text-stone-900">
                {(simState.electrical?.totalCurrentMa ?? 0).toFixed(1)} mA
              </div>
            </div>
            <div className="rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] px-2 py-1">
              <div className="text-[9.5px] text-stone-500">LOGIC RAIL</div>
              <div className="font-bold text-emerald-700">
                {(simState.electrical?.rail3v3V ?? 3.3).toFixed(2)} V
              </div>
            </div>
            <div className="rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] px-2 py-1">
              <div className="text-[9.5px] text-stone-500">SHORT / BURN</div>
              <div
                className={`font-bold ${
                  simState.electrical?.shortCircuit || overcurrentCount > 0
                    ? 'text-red-600'
                    : 'text-stone-700'
                }`}
              >
                {simState.electrical?.shortCircuit
                  ? 'SHORT!'
                  : `${overcurrentCount} warn`}
              </div>
            </div>
          </div>

          {activeGpioEntries.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-semibold text-stone-600 uppercase tracking-wide">
                {lang === 'th' ? 'แรงดันขา GPIO ที่ใช้งาน' : 'Active GPIO Voltages'}
              </div>
              <div className="grid grid-cols-2 gap-1 font-mono text-[10.5px]">
                {activeGpioEntries.map((pin) => (
                  <div
                    key={pin.gpio}
                    className="flex items-center justify-between px-2 py-0.5 rounded bg-[#FAF3E6] border border-[#D6C6AF]"
                  >
                    <span className="font-semibold text-stone-700">GPIO{pin.gpio}</span>
                    <span
                      className={
                        pin.voltageV > 0.1 ? 'text-[#EA580C] font-bold' : 'text-stone-500'
                      }
                    >
                      {pin.voltageV.toFixed(2)}V{' '}
                      {pin.pwmDuty > 0 && pin.pwmDuty < 255
                        ? `PWM ${Math.round((pin.pwmDuty / 255) * 100)}%`
                        : pin.digital
                          ? 'HI'
                          : 'LO'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {simState.electrical && Object.keys(simState.electrical.components).length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-semibold text-stone-600 uppercase tracking-wide">
                {lang === 'th' ? 'กระแสและแรงดันอุปกรณ์ (MNA)' : 'Component Probes (MNA)'}
              </div>
              <div className="space-y-1 font-mono text-[10.5px]">
                {Object.entries(simState.electrical.components).map(([compId, el]) => (
                  <div
                    key={compId}
                    className="flex items-center justify-between px-2 py-0.5 rounded bg-[#FAF3E6] border border-[#D6C6AF]"
                  >
                    <span className="truncate text-stone-700">
                      {componentLabelMap.get(compId) || compId}
                    </span>
                    <span
                      className={`shrink-0 ${
                        el.burned || el.overcurrent ? 'text-red-600 font-bold' : 'text-stone-700'
                      }`}
                    >
                      {el.voltageV.toFixed(2)}V · {el.currentMa.toFixed(1)}mA
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
