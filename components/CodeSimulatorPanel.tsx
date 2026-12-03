'use client';

import React from 'react';
import { Play, Square, RotateCcw, Terminal, Sliders, Trash2, AlertTriangle } from 'lucide-react';
import type { UiCopy } from '@/lib/i18n/index';
import { EnvironmentInputs, Language, PlacedComponent, SimulationState } from '@/lib/types';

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
  envInputs: EnvironmentInputs;
  onUpdateEnvInputs: (updater: (prev: EnvironmentInputs) => EnvironmentInputs) => void;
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
  envInputs,
  onUpdateEnvInputs,
}: CodeSimulatorPanelProps) {

  const hasDht = components.some((c) => c.type === 'dht22');
  const hasUltrasonic = components.some((c) => c.type === 'hcsr04');
  const hasLdr = components.some((c) => c.type === 'ldr');
  const hasPir = components.some((c) => c.type === 'pir');
  const hasLcd = components.some((c) => c.type === 'lcd1602');
  const pots = components.filter((c) => c.type === 'potentiometer');
  const buttons = components.filter((c) => c.type === 'button');
  const hasInteractiveInputs =
    hasDht || hasUltrasonic || hasLdr || hasPir || pots.length > 0 || buttons.length > 0;

  return (
    <div className="flex flex-col h-full gap-3.5">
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

      {/* Syntax / Runtime Error Banner */}
      {simState.error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs"
        >
          <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <div className="font-mono break-words">{simState.error}</div>
        </div>
      )}

      {/* Arduino / ESP32 C++ Editor */}
      <div className="flex flex-col flex-1 min-h-[200px] rounded-xl border border-[#DED8CA] bg-[#1E1E1E] overflow-hidden">
        <div className="flex items-center justify-between px-3 py-2 bg-[#252526] border-b border-[#333333] text-xs text-stone-300">
          <span className="font-mono">sketch_esp32.ino</span>
          <span className="text-stone-400">ESP32 Arduino C++</span>
        </div>
        <textarea
          aria-label="ESP32 Arduino C++ Code Editor"
          value={code}
          onChange={(e) => onChangeCode(e.target.value)}
          spellCheck={false}
          className="flex-1 w-full p-3.5 bg-[#1E1E1E] text-[#E2E8F0] font-mono text-[12.5px] leading-relaxed resize-none focus:outline-none"
        />
      </div>

      {/* Live LCD 16x2 Text Readout */}
      {hasLcd && (
        <div className="rounded-lg border border-[#0369A1] bg-[#075985] px-3 py-2 font-mono text-xs text-sky-100">
          <div className="text-[10px] text-sky-300 mb-0.5">LCD 16×2 I2C Output</div>
          <div className="leading-tight tracking-wider">{simState.lcdLines[0] || '\u00A0'}</div>
          <div className="leading-tight tracking-wider">{simState.lcdLines[1] || '\u00A0'}</div>
        </div>
      )}

      {/* Interactive Virtual Sensor & Input Sliders */}
      {hasInteractiveInputs && (
        <div className="rounded-xl border border-[#E5E0D5] bg-white p-3 space-y-2.5 max-h-48 overflow-y-auto">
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
              <div className="flex justify-between text-xs">
                <span className="text-stone-600">{t.distance}</span>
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

          {hasLdr && (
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
        <div className="flex items-center justify-between px-3 py-2 bg-[#F5F2EA] border-b border-[#E5E0D5]">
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
