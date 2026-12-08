'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  Box,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FlaskConical,
  Layers,
  Play,
  Plug,
  Power,
  RotateCcw,
  Terminal,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  MCP_TOOL_DEFINITIONS,
  type StudioCommandResult,
} from '@/lib/studioCommandBus';
import { Language } from '@/lib/types';

export interface McpActionLogEntry {
  id: string;
  timestamp: number;
  source: 'external_mcp' | 'studio_bench';
  toolName: string;
  ok: boolean;
  mutated: boolean;
  summary: string;
  hasUndoCheckpoint: boolean;
}

export interface McpBridgeClientState {
  connected: boolean;
  connecting: boolean;
  sessionId: string | null;
  sessionToken: string | null;
  error: string | null;
  staticModeOnly: boolean;
}

export interface McpStudioDrawerProps {
  open: boolean;
  onClose: () => void;
  lang: Language;
  bridgeState: McpBridgeClientState;
  onStartBridge: () => Promise<void>;
  onStopBridge: () => Promise<void>;
  onRunTool: (
    toolName: string,
    args: Record<string, unknown>,
    source?: 'external_mcp' | 'studio_bench',
  ) => Promise<StudioCommandResult>;
  actionLogs: McpActionLogEntry[];
  canUndo: boolean;
  undoCount: number;
  onUndoLastAiStep: () => void;
}

type DrawerTab = 'bridge' | 'tools' | 'logs';

const DEFAULT_TOOL_ARGS: Record<string, string> = {
  get_workspace_state: '{}',
  list_catalog_and_pinouts: '{"category":"sensor"}',
  capture_3d_viewport: '{"cameraPreset":"iso"}',
  upsert_components: JSON.stringify(
    {
      items: [
        { type: 'dht22', label: 'DHT22 Sensor', autoWire: true },
        { type: 'oled', label: 'SSD1306 OLED', autoWire: true },
        { type: 'dc_fan', label: 'Cooling Fan', autoWire: true },
      ],
    },
    null,
    2,
  ),
  remove_components: '{"ids":[]}',
  set_wiring: JSON.stringify(
    {
      connect: [
        { from: { kind: 'esp32', pinLabel: 'D2' }, to: { kind: 'esp32', pinLabel: 'D4' } },
      ],
    },
    null,
    2,
  ),
  validate_circuit_and_layout: '{}',
  update_firmware: JSON.stringify(
    {
      boardId: 'main',
      code: 'void setup() {\n  Serial.begin(115200);\n  pinMode(2, OUTPUT);\n  digitalWrite(2, HIGH);\n  Serial.println("MCP_BOOT_OK");\n}\nvoid loop() {\n  delay(200);\n}',
    },
    null,
    2,
  ),
  compile_firmware: '{"board":"esp32_devkit_v1"}',
  control_simulation: '{"action":"start"}',
  set_environment_inputs: '{"temperatureC":34.5,"humidityPct":72,"distanceCm":22}',
  read_debug_telemetry: '{}',
  run_test_scenario: JSON.stringify(
    {
      durationMs: 1200,
      envOverrides: { temperatureC: 35, humidityPct: 70 },
      assertions: [
        { kind: 'no_electrical_fault' },
        { kind: 'pin_high', gpio: 2 },
        { kind: 'serial_contains', value: 'MCP_BOOT_OK' },
      ],
    },
    null,
    2,
  ),
  design_enclosure: JSON.stringify(
    {
      autoFit: true,
      showInSimulator: true,
      patch: {
        style: 'screw_lid',
        lidStyle: 'recessed_bezel',
        pcbScrewSize: 'M2_5',
        wallThicknessMm: 2.4,
        includeVentSlots: true,
        translucentLid: true,
      },
    },
    null,
    2,
  ),
  link_hardware_board: JSON.stringify(
    {
      sceneBoardId: 'main',
      probeHandshakeBanner: '@@ESPSTUDIO_ID:{"model":"esp32_devkit_v1"}',
      includeTwinShim: true,
    },
    null,
    2,
  ),
};

export default function McpStudioDrawer({
  open,
  onClose,
  lang,
  bridgeState,
  onStartBridge,
  onStopBridge,
  onRunTool,
  actionLogs,
  canUndo,
  undoCount,
  onUndoLastAiStep,
}: McpStudioDrawerProps) {
  const [tab, setTab] = useState<DrawerTab>('bridge');
  const [showToken, setShowToken] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [selectedTool, setSelectedTool] = useState<string>('upsert_components');
  const [argsText, setArgsText] = useState<string>(DEFAULT_TOOL_ARGS.upsert_components);
  const [runningTool, setRunningTool] = useState(false);
  const [lastResult, setLastResult] = useState<StudioCommandResult | null>(null);
  const [argsError, setArgsError] = useState<string | null>(null);
  const [recipeStatus, setRecipeStatus] = useState<string | null>(null);

  const [oauthRedirectInput, setOauthRedirectInput] = useState('');
  const [oauthRegistering, setOauthRegistering] = useState(false);
  const [oauthCreds, setOauthCreds] = useState<{
    clientId: string;
    clientSecret: string;
    redirectUri: string;
  } | null>(null);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [showOauthSecret, setShowOauthSecret] = useState(false);

  const originUrl =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const isAiStudioPreviewProxy = /^https?:\/\/ais-(?:dev|pre)-/i.test(originUrl);
  const mcpEndpointUrl = `${originUrl}/api/mcp`;
  const geminiWebMcpUrl = `${originUrl}/api/mcp/gemini`;
  const geminiAttachPrompt = bridgeState.sessionToken
    ? `เชื่อมต่อกับ ESP32 Studio ผ่านเครื่องมือ attach_studio_session โดยใช้ sessionToken: ${bridgeState.sessionToken}`
    : '';

  const handleRegisterGeminiOAuthClient = async () => {
    const trimmed = oauthRedirectInput.trim();
    if (!trimmed) {
      setOauthError(
        lang === 'th'
          ? 'กรุณาวาง URL การเปลี่ยนเส้นทางจาก Gemini Web (https://oauth-redirect.googleusercontent.com/r/...)'
          : 'Please paste the Redirect URL copied from Gemini Web.',
      );
      return;
    }
    setOauthRegistering(true);
    setOauthError(null);
    try {
      const res = await fetch('/api/mcp/oauth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Gemini Web Custom MCP',
          redirect_uris: [trimmed],
          token_endpoint_auth_method: 'client_secret_post',
        }),
      });
      const data = (await res.json()) as {
        client_id?: string;
        client_secret?: string;
        redirect_uris?: string[];
        error_description?: string;
      };
      if (!res.ok || !data.client_id || !data.client_secret) {
        setOauthError(
          data.error_description ||
            (lang === 'th'
              ? 'URL การเปลี่ยนเส้นทางไม่ถูกต้อง (ต้องเป็น https://oauth-redirect.googleusercontent.com/r/...)'
              : 'Invalid redirect URL.'),
        );
        return;
      }
      setOauthCreds({
        clientId: data.client_id,
        clientSecret: data.client_secret,
        redirectUri: data.redirect_uris?.[0] ?? trimmed,
      });
    } catch {
      setOauthError(
        lang === 'th' ? 'เชื่อมต่อ /api/mcp/oauth/register ไม่สำเร็จ' : 'Failed to register OAuth client',
      );
    } finally {
      setOauthRegistering(false);
    }
  };

  const httpConfigSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            'esp32-studio': {
              url: mcpEndpointUrl,
              headers: {
                Authorization: `Bearer ${bridgeState.sessionToken || '<START_SESSION_IN_STUDIO>'}`,
              },
            },
          },
        },
        null,
        2,
      ),
    [mcpEndpointUrl, bridgeState.sessionToken],
  );

  const stdioConfigSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            'esp32-studio': {
              command: 'node',
              args: ['scripts/mcp-server.mjs'],
              env: {
                ESP32_STUDIO_MCP_URL: mcpEndpointUrl,
                ESP32_STUDIO_MCP_TOKEN: bridgeState.sessionToken || '<START_SESSION_IN_STUDIO>',
              },
            },
          },
        },
        null,
        2,
      ),
    [mcpEndpointUrl, bridgeState.sessionToken],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSelectTool = (name: string) => {
    setSelectedTool(name);
    setArgsText(DEFAULT_TOOL_ARGS[name] ?? '{}');
    setArgsError(null);
  };

  const handleExecuteTool = async () => {
    setArgsError(null);
    let parsed: Record<string, unknown> = {};
    try {
      const raw = JSON.parse(argsText.trim() || '{}');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        setArgsError(lang === 'th' ? 'Arguments ต้องเป็น JSON Object' : 'Arguments must be a JSON object');
        return;
      }
      parsed = raw as Record<string, unknown>;
    } catch {
      setArgsError(lang === 'th' ? 'รูปแบบ JSON ไม่ถูกต้อง' : 'Invalid JSON syntax');
      return;
    }

    setRunningTool(true);
    try {
      const res = await onRunTool(selectedTool, parsed, 'studio_bench');
      setLastResult(res);
    } finally {
      setRunningTool(false);
    }
  };

  const handleRunSmartStationRecipe = async () => {
    setRunningTool(true);
    setRecipeStatus(null);
    try {
      await onRunTool(
        'upsert_components',
        {
          items: [
            { type: 'dht22', label: 'DHT22 Env', autoWire: true },
            { type: 'oled', label: 'OLED Display', autoWire: true },
            { type: 'dc_fan', label: 'PWM Fan', autoWire: true },
          ],
        },
        'studio_bench',
      );
      await onRunTool(
        'update_firmware',
        {
          boardId: 'main',
          code: `#include <Wire.h>
#include <Adafruit_SSD1306.h>
#include <DHT.h>

#define LED_PIN 2
void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, HIGH);
  Serial.println("SMART_STATION_READY");
}
void loop() {
  Serial.println("TEMP_MONITOR_TICK");
  delay(300);
}`,
        },
        'studio_bench',
      );
      await onRunTool(
        'design_enclosure',
        {
          autoFit: true,
          showInSimulator: true,
          patch: {
            style: 'screw_lid',
            lidStyle: 'recessed_bezel',
            includeVentSlots: true,
            translucentLid: true,
          },
        },
        'studio_bench',
      );
      const testRes = await onRunTool(
        'run_test_scenario',
        {
          durationMs: 1200,
          envOverrides: { temperatureC: 35.5, humidityPct: 68 },
          assertions: [
            { kind: 'no_electrical_fault' },
            { kind: 'pin_high', gpio: 2 },
            { kind: 'serial_contains', value: 'SMART_STATION_READY' },
          ],
        },
        'studio_bench',
      );
      setLastResult(testRes);
      setRecipeStatus(
        lang === 'th'
          ? `รัน MCP Full Pipeline เสร็จแล้ว: วาง 3D + เขียนโค้ด + ปั้นกล่อง CAD + ${testRes.summary}`
          : `Completed full MCP pipeline: 3D build + firmware + CAD enclosure + ${testRes.summary}`,
      );
    } finally {
      setRunningTool(false);
    }
  };

  const activeToolDef = MCP_TOOL_DEFINITIONS.find((t) => t.name === selectedTool);
  const capturedImage =
    lastResult?.toolName === 'capture_3d_viewport' &&
    typeof lastResult.data.imageDataUrl === 'string'
      ? lastResult.data.imageDataUrl
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-stone-950/45"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="mcp-drawer-title"
        data-testid="mcp-studio-drawer"
        className="w-full max-w-[580px] h-full bg-[#F2E8DA] border-l border-[#D6C6AF] text-stone-900 shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-[#FAF3E6] border-b border-[#D6C6AF] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#FCEBD9] border border-[#F5CBA7] flex items-center justify-center shrink-0">
              <Plug className="w-4 h-4 text-[#EA580C]" />
            </div>
            <div className="min-w-0">
              <h2
                id="mcp-drawer-title"
                className="font-display text-base font-bold text-stone-950 truncate"
              >
                {lang === 'th' ? 'MCP AI Studio Bridge' : 'MCP AI Studio Bridge'}
              </h2>
              <p className="text-[11px] text-stone-500 truncate">
                {lang === 'th'
                  ? `15 เครื่องมือออกแบบ 3D · เขียนโค้ด/ทดสอบอัตโนมัติ · ออกแบบกล่อง CAD`
                  : `15 MCP Tools · 3D Layout, Firmware Debug/Test & Enclosure CAD`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {canUndo && (
              <button
                type="button"
                data-testid="mcp-undo-btn"
                onClick={onUndoLastAiStep}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#EA580C]/45 bg-[#FFF6EE] hover:bg-[#FCEBD9] text-[11px] font-semibold text-[#C2410C] cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>
                  {lang === 'th' ? `ย้อนกลับ AI (${undoCount})` : `Undo AI (${undoCount})`}
                </span>
              </button>
            )}
            <button
              type="button"
              data-testid="mcp-drawer-close-btn"
              aria-label={lang === 'th' ? 'ปิดหน้าต่าง MCP' : 'Close MCP drawer'}
              onClick={onClose}
              className="p-1.5 rounded-lg text-stone-500 hover:text-stone-950 hover:bg-[#EAE0D0] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Segmented Navigation Tabs */}
        <div className="px-5 pt-3 pb-2 bg-[#F2E8DA] border-b border-[#D6C6AF] shrink-0">
          <div
            role="tablist"
            aria-label="MCP Drawer Sections"
            className="grid grid-cols-3 p-1 rounded-xl bg-[#E6D9C5] border border-[#D6C6AF]"
          >
            {(
              [
                { id: 'bridge', label: lang === 'th' ? 'เชื่อมต่อ AI' : 'Bridge Setup', icon: Plug },
                { id: 'tools', label: lang === 'th' ? 'เครื่องมือ (15)' : 'Tools & Tests', icon: Wrench },
                {
                  id: 'logs',
                  label:
                    lang === 'th'
                      ? `ประวัติ (${actionLogs.length})`
                      : `Action Log (${actionLogs.length})`,
                  icon: Activity,
                },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`mcp-tab-${item.id}`}
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#FAF3E6] text-stone-950 shadow-xs'
                      : 'text-stone-700 hover:text-stone-950'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === 'bridge' && (
            <>
              {/* Live Bridge Control */}
              <section className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-4 space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-stone-950">
                      {lang === 'th'
                        ? 'สถานะ MCP Live Browser Bridge'
                        : 'Live MCP Browser Bridge'}
                    </div>
                    <div className="text-[11px] text-stone-600 mt-0.5">
                      {bridgeState.connected
                        ? lang === 'th'
                          ? `เปิดรับคำสั่งอัตโนมัติและคงสถานะข้ามการรีเฟรช (Session ${bridgeState.sessionId})`
                          : `Auto-listening & persisted across reloads (${bridgeState.sessionId})`
                        : lang === 'th'
                          ? 'ปิดอยู่ชั่วคราว — กดเปิดเพื่อให้ AI เชื่อมต่อและคงสถานะไว้อัตโนมัติหลังรีเฟรช'
                          : 'Stopped — start to resume live AI connection and persist across reloads'}
                    </div>
                  </div>
                  {bridgeState.connected ? (
                    <button
                      type="button"
                      data-testid="mcp-stop-bridge-btn"
                      onClick={() => void onStopBridge()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-300 bg-red-50 hover:bg-red-100 text-xs font-semibold text-red-700 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Power className="w-3.5 h-3.5" />
                      <span>{lang === 'th' ? 'หยุด Bridge' : 'Stop Bridge'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid="mcp-start-bridge-btn"
                      disabled={bridgeState.connecting || bridgeState.staticModeOnly}
                      onClick={() => void onStartBridge()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                    >
                      <Play className="w-3.5 h-3.5" />
                      <span>
                        {bridgeState.connecting
                          ? lang === 'th'
                            ? 'กำลังเปิด...'
                            : 'Starting...'
                          : lang === 'th'
                            ? 'เปิด MCP Bridge'
                            : 'Start MCP Bridge'}
                      </span>
                    </button>
                  )}
                </div>

                {bridgeState.staticModeOnly && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                    {lang === 'th'
                      ? 'ไม่พบเส้นทาง /api/mcp/bridge บนโฮสต์นี้ (โหมด Static ล้วน) — หากดีพลอยบน Cloudflare Workers ให้ตรวจว่าใช้ wrangler.jsonc ล่าสุดแล้ว หรือใช้งานแท็บ "เครื่องมือ (15)" ในเบราว์เซอร์ได้ทันที'
                      : 'No /api/mcp/bridge backend detected on this static host. Deploy with wrangler.jsonc on Cloudflare Workers for live MCP, or use all 15 tools locally in "Tools & Tests".'}
                  </div>
                )}

                {bridgeState.error && (
                  <div
                    role="alert"
                    className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700"
                  >
                    {bridgeState.error}
                  </div>
                )}

                {bridgeState.connected && bridgeState.sessionToken && (
                  <div
                    data-testid="mcp-session-credentials"
                    className="space-y-2 pt-2 border-t border-[#D6C6AF]"
                  >
                    <div className="flex items-center justify-between text-[11px] text-stone-600">
                      <span className="font-semibold text-stone-800">Endpoint URL</span>
                      <span className="font-mono text-stone-900 truncate max-w-[320px]">
                        {mcpEndpointUrl}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-stone-800 shrink-0">Session Token</span>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <code className="font-mono text-stone-900 bg-[#F2E8DA] border border-[#D6C6AF] px-2 py-0.5 rounded truncate max-w-[230px]">
                          {showToken
                            ? bridgeState.sessionToken
                            : `${bridgeState.sessionToken.slice(0, 10)}••••••••••••`}
                        </code>
                        <button
                          type="button"
                          aria-label={showToken ? 'Hide token' : 'Reveal token'}
                          onClick={() => setShowToken((v) => !v)}
                          className="p-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] text-stone-700 hover:text-stone-950 cursor-pointer"
                        >
                          {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void copyText('token', bridgeState.sessionToken || '')}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] text-stone-800 hover:bg-[#EAE0D0] cursor-pointer"
                        >
                          {copiedKey === 'token' ? (
                            <Check className="w-3 h-3 text-emerald-700" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedKey === 'token' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </section>

              {/* Client Config Snippets */}
              <section className="space-y-3">
                {/* Gemini Web (gemini.google.com) Direct Streamable HTTP Card */}
                <div
                  data-testid="mcp-gemini-web-card"
                  className="rounded-xl border border-[#F5CBA7] bg-[#FFF6EE] p-3.5 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-stone-950">
                      {lang === 'th'
                        ? '1. เชื่อมต่อ Gemini Web (gemini.google.com)'
                        : '1. Connect from Gemini Web (gemini.google.com)'}
                    </span>
                    <button
                      type="button"
                      data-testid="mcp-copy-gemini-url-btn"
                      onClick={() => void copyText('gemini-url', geminiWebMcpUrl)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#E6B88A] bg-[#FAF3E6] hover:bg-[#F2E8DA] text-[11px] font-semibold text-stone-900 cursor-pointer shrink-0"
                    >
                      {copiedKey === 'gemini-url' ? (
                        <Check className="w-3 h-3 text-emerald-700" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      <span>{copiedKey === 'gemini-url' ? 'Copied' : 'Copy URL'}</span>
                    </button>
                  </div>

                  <div className="rounded-lg bg-[#141413] text-emerald-300 px-3 py-2 text-[11px] font-mono break-all select-all">
                    {geminiWebMcpUrl}
                  </div>

                  {isAiStudioPreviewProxy && (
                    <div
                      data-testid="mcp-aistudio-deploy-notice"
                      className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-950 leading-relaxed space-y-1"
                    >
                      <div className="font-bold">
                        {lang === 'th'
                          ? 'ต้องใช้ลิงก์ดีพลอยสาธารณะ (Cloudflare Workers หรือ Cloud Run) เพื่อเชื่อม Gemini Web'
                          : 'Use your public deployed URL (Cloudflare Workers or Cloud Run) for Gemini Web'}
                      </div>
                      <div>
                        {lang === 'th'
                          ? 'ลิงก์ ais-dev-* และ ais-pre-* ใน AI Studio ติดหน้าตรวจสอบคุกกี้ทำให้เซิร์ฟเวอร์ Gemini Web เข้ามาตรวจ URL ไม่ได้ กรุณาเปิดเว็บจากลิงก์ที่ Deploy แล้ว (เช่น *.workers.dev หรือ *.run.app) แล้วคัดลอก URL /api/mcp/gemini จากหน้านั้นครับ'
                          : 'AI Studio preview URLs (ais-dev-* / ais-pre-*) sit behind an auth cookie gate that blocks external Gemini Web probes. Open your deployed public URL (*.workers.dev or *.run.app) and copy /api/mcp/gemini from there.'}
                      </div>
                    </div>
                  )}

                  <ol className="list-decimal list-inside text-[11px] text-stone-700 space-y-1 leading-relaxed">
                    <li>
                      {lang === 'th'
                        ? 'นำ URL ด้านบน (/api/mcp/gemini) ไปวางในช่อง "URL ของเซิร์ฟเวอร์ MCP" บน Gemini Web แล้วกดอนุญาตบนเบราว์เซอร์เดียวกัน — ระบบจะผูกกับหน้า 3D Studio นี้ให้อัตโนมัติโดยไม่ต้องวาง Token ซ้ำ และรองรับสั่งแคปภาพ 3D (capture_3d_viewport) แสดงในแชทได้ทันที'
                        : 'Paste /api/mcp/gemini into "MCP Server URL" on Gemini Web and approve OAuth in this browser — it auto-binds to this live 3D Studio tab across reloads and returns hosted 3D screenshot links for chat.'}
                    </li>
                    <li>
                      {lang === 'th'
                        ? 'หากเคยเชื่อม Gemini Web ไว้ก่อนหน้านี้หรือเชื่อมจากเบราว์เซอร์อื่น ให้กด "คัดลอกคำสั่งเชื่อมแชท" ด้านล่างแล้วส่งในแชท Gemini 1 ครั้ง (หรือเชื่อมใหม่ในเบราว์เซอร์นี้เพื่อผูกอัตโนมัติ)'
                        : 'If you connected Gemini Web earlier or from another browser profile, copy and send the one-time chat pair command below (or reconnect once to auto-bind).'}
                    </li>
                    <li>
                      {lang === 'th'
                        ? 'หากต้องการใส่รหัสในช่อง "การตั้งค่าเพิ่มเติม" ของ Gemini Web ให้วาง URL การเปลี่ยนเส้นทางด้านล่างแล้วกดสร้าง Client ID & Secret'
                        : 'Optional: If filling "Advanced settings" on Gemini Web, paste its Redirect URL below to generate a Client ID & Secret.'}
                    </li>
                  </ol>

                  {/* Optional Manual OAuth Client ID & Secret Generator for Gemini Web Advanced Settings */}
                  <div className="rounded-lg border border-[#E6C9AC] bg-[#FAF3E6] p-2.5 space-y-2">
                    <div className="text-[11px] font-semibold text-stone-900">
                      {lang === 'th'
                        ? 'สร้างรหัสไคลเอ็นต์ OAuth (สำหรับช่อง การตั้งค่าเพิ่มเติม บน Gemini Web)'
                        : 'Generate OAuth Client ID & Secret (Gemini Web Advanced Settings)'}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="url"
                        data-testid="mcp-oauth-redirect-input"
                        value={oauthRedirectInput}
                        onChange={(e) => setOauthRedirectInput(e.target.value)}
                        placeholder="https://oauth-redirect.googleusercontent.com/r/..."
                        className="flex-1 min-w-0 rounded-md border border-[#CDBEAA] bg-white px-2.5 py-1.5 text-[11px] font-mono text-stone-900 focus:outline-none focus:ring-2 focus:ring-[#EA580C]/30"
                      />
                      <button
                        type="button"
                        data-testid="mcp-oauth-register-btn"
                        disabled={oauthRegistering}
                        onClick={() => void handleRegisterGeminiOAuthClient()}
                        className="px-2.5 py-1.5 rounded-md bg-stone-900 hover:bg-stone-800 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        {oauthRegistering
                          ? lang === 'th'
                            ? 'กำลังสร้าง...'
                            : 'Creating...'
                          : lang === 'th'
                            ? 'สร้างรหัส OAuth'
                            : 'Generate'}
                      </button>
                    </div>

                    {oauthError && (
                      <div className="text-[11px] text-red-700 font-medium">{oauthError}</div>
                    )}

                    {oauthCreds && (
                      <div
                        data-testid="mcp-oauth-creds-box"
                        className="space-y-1.5 pt-1 border-t border-[#E6D9C5] text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-700 shrink-0">Client ID</span>
                          <div className="flex items-center gap-1 min-w-0">
                            <code className="font-mono text-stone-900 bg-[#F2E8DA] px-1.5 py-0.5 rounded truncate max-w-[200px]">
                              {oauthCreds.clientId}
                            </code>
                            <button
                              type="button"
                              onClick={() => void copyText('oauth-cid', oauthCreds.clientId)}
                              className="px-1.5 py-0.5 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#E6D9C5] text-[10px] font-semibold cursor-pointer"
                            >
                              {copiedKey === 'oauth-cid' ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-700 shrink-0">Client Secret</span>
                          <div className="flex items-center gap-1 min-w-0">
                            <code className="font-mono text-stone-900 bg-[#F2E8DA] px-1.5 py-0.5 rounded truncate max-w-[170px]">
                              {showOauthSecret
                                ? oauthCreds.clientSecret
                                : `${oauthCreds.clientSecret.slice(0, 10)}••••••••••••`}
                            </code>
                            <button
                              type="button"
                              aria-label={showOauthSecret ? 'Hide secret' : 'Reveal secret'}
                              onClick={() => setShowOauthSecret((v) => !v)}
                              className="p-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] text-stone-700 cursor-pointer"
                            >
                              {showOauthSecret ? (
                                <EyeOff className="w-3 h-3" />
                              ) : (
                                <Eye className="w-3 h-3" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => void copyText('oauth-csec', oauthCreds.clientSecret)}
                              className="px-1.5 py-0.5 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#E6D9C5] text-[10px] font-semibold cursor-pointer"
                            >
                              {copiedKey === 'oauth-csec' ? 'Copied' : 'Copy'}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {bridgeState.connected && bridgeState.sessionToken && (
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#F0D5BA]">
                      <code className="text-[10px] font-mono text-stone-700 truncate">
                        {showToken
                          ? geminiAttachPrompt
                          : `attach_studio_session(${bridgeState.sessionToken.slice(0, 10)}••••••••••••)`}
                      </code>
                      <button
                        type="button"
                        data-testid="mcp-copy-gemini-pair-btn"
                        onClick={() => void copyText('gemini-pair', geminiAttachPrompt)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#EA580C] hover:bg-[#C2410C] text-white text-[11px] font-semibold cursor-pointer shrink-0"
                      >
                        {copiedKey === 'gemini-pair' ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>
                          {copiedKey === 'gemini-pair'
                            ? lang === 'th'
                              ? 'คัดลอกแล้ว'
                              : 'Copied'
                            : lang === 'th'
                              ? 'คัดลอกคำสั่งเชื่อมแชท'
                              : 'Copy Chat Pair'}
                        </span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-stone-900">
                      {lang === 'th'
                        ? '2. เชื่อมแบบ Streamable HTTP (Cursor / Windsurf / Remote MCP)'
                        : '2. Streamable HTTP MCP Config (Cursor / Windsurf)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText('http', httpConfigSnippet)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-800 cursor-pointer"
                    >
                      {copiedKey === 'http' ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'http' ? 'Copied' : 'Copy JSON'}</span>
                    </button>
                  </div>
                  <pre className="rounded-lg bg-[#141413] text-stone-200 p-3 text-[11px] font-mono overflow-x-auto leading-relaxed">
                    {!showToken && bridgeState.sessionToken
                      ? httpConfigSnippet.replaceAll(
                          bridgeState.sessionToken,
                          `${bridgeState.sessionToken.slice(0, 10)}••••••••••••`,
                        )
                      : httpConfigSnippet}
                  </pre>
                </div>

                <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-stone-900">
                      {lang === 'th'
                        ? '3. เชื่อมแบบ Local Stdio (Claude Desktop / Gemini CLI)'
                        : '3. Local Stdio Bridge Config (Claude Desktop / Gemini CLI)'}
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText('stdio', stdioConfigSnippet)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-800 cursor-pointer"
                    >
                      {copiedKey === 'stdio' ? <Check className="w-3 h-3 text-emerald-700" /> : <Copy className="w-3 h-3" />}
                      <span>{copiedKey === 'stdio' ? 'Copied' : 'Copy JSON'}</span>
                    </button>
                  </div>
                  <pre className="rounded-lg bg-[#141413] text-stone-200 p-3 text-[11px] font-mono overflow-x-auto leading-relaxed">
                    {!showToken && bridgeState.sessionToken
                      ? stdioConfigSnippet.replaceAll(
                          bridgeState.sessionToken,
                          `${bridgeState.sessionToken.slice(0, 10)}••••••••••••`,
                        )
                      : stdioConfigSnippet}
                  </pre>
                </div>
              </section>
            </>
          )}

          {tab === 'tools' && (
            <>
              {/* One-Click Full Pipeline AI Recipe */}
              <section className="rounded-xl border border-[#F5CBA7] bg-[#FFF6EE] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-stone-950">
                      {lang === 'th'
                        ? 'ทดสอบ AI MCP Pipeline ครบวงจรใน 1 คลิก'
                        : 'Run End-to-End MCP Pipeline Recipe'}
                    </div>
                    <div className="text-[11px] text-stone-600 mt-0.5">
                      {lang === 'th'
                        ? 'วาง DHT22 + OLED + Fan ใน 3D · เขียนโค้ด · ปั้นกล่อง Auto-Fit · รันเทสอัตโนมัติ'
                        : 'Place 3D parts · Write firmware · Auto-fit CAD enclosure · Run assertions'}
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="mcp-run-recipe-btn"
                    disabled={runningTool}
                    onClick={() => void handleRunSmartStationRecipe()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    <span>{lang === 'th' ? 'รันชุดออกแบบ+เทส' : 'Run Full Recipe'}</span>
                  </button>
                </div>
                {recipeStatus && (
                  <div
                    data-testid="mcp-recipe-status"
                    className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-medium text-emerald-900"
                  >
                    {recipeStatus}
                  </div>
                )}
              </section>

              {/* Tool Selector & Interactive Runner */}
              <section className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-4 space-y-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-stone-900">
                    {lang === 'th' ? 'เลือก MCP Tool (15 คำสั่ง)' : 'Select MCP Tool (15 Tools)'}
                  </label>
                  <select
                    aria-label="Select MCP tool"
                    data-testid="mcp-tool-select"
                    value={selectedTool}
                    onChange={(e) => handleSelectTool(e.target.value)}
                    className="w-full rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] px-3 py-2 text-xs font-mono text-stone-950"
                  >
                    {MCP_TOOL_DEFINITIONS.map((tool) => (
                      <option key={tool.name} value={tool.name}>
                        [{tool.category}] {tool.name}
                      </option>
                    ))}
                  </select>
                  {activeToolDef && (
                    <p className="text-[11px] text-stone-600 leading-relaxed">
                      {activeToolDef.description}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-semibold text-stone-800">
                    {lang === 'th' ? 'Arguments (JSON)' : 'Arguments (JSON)'}
                  </label>
                  <textarea
                    data-testid="mcp-tool-args"
                    rows={6}
                    value={argsText}
                    onChange={(e) => setArgsText(e.target.value)}
                    spellCheck={false}
                    className="w-full rounded-lg border border-[#CDBEAA] bg-[#141413] text-stone-100 p-3 text-xs font-mono leading-relaxed focus:outline-none focus:border-[#EA580C]"
                  />
                </div>

                {argsError && (
                  <div className="text-xs text-red-700 font-medium">{argsError}</div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] text-stone-500">
                    {activeToolDef?.mutatesWorkspace
                      ? lang === 'th'
                        ? 'คำสั่งนี้แก้โปรเจกต์และบันทึกจุดย้อนกลับ (Undo Checkpoint) อัตโนมัติ'
                        : 'Mutates workspace with an automatic Undo checkpoint'
                      : lang === 'th'
                        ? 'คำสั่งอ่านข้อมูล / ตรวจสอบ (ไม่แก้ไขวงจร)'
                        : 'Read-only inspection / verification tool'}
                  </div>
                  <button
                    type="button"
                    data-testid="mcp-execute-tool-btn"
                    disabled={runningTool}
                    onClick={() => void handleExecuteTool()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    <Terminal className="w-3.5 h-3.5" />
                    <span>{runningTool ? 'Running...' : lang === 'th' ? 'รันคำสั่ง MCP' : 'Execute Tool'}</span>
                  </button>
                </div>
              </section>

              {/* Tool Execution Output */}
              {lastResult && (
                <section
                  data-testid="mcp-tool-output"
                  className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold flex items-center gap-1.5 text-stone-950">
                      {lastResult.ok ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                      ) : (
                        <XCircle className="w-4 h-4 text-red-700" />
                      )}
                      <span>{lastResult.toolName}</span>
                    </span>
                    <span className="text-[11px] text-stone-600 truncate">{lastResult.summary}</span>
                  </div>

                  {capturedImage && (
                    <div className="rounded-lg overflow-hidden border border-[#D6C6AF] bg-[#141413]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={capturedImage}
                        alt="Captured 3D Studio Viewport"
                        className="w-full h-auto max-h-56 object-contain"
                      />
                    </div>
                  )}

                  <pre className="rounded-lg bg-[#141413] text-stone-200 p-3 text-[11px] font-mono max-h-60 overflow-auto leading-relaxed">
                    {JSON.stringify(
                      capturedImage
                        ? { ...lastResult.data, imageDataUrl: `[PNG ${Math.round(capturedImage.length / 1024)} KB]` }
                        : lastResult.data,
                      null,
                      2,
                    )}
                  </pre>
                </section>
              )}
            </>
          )}

          {tab === 'logs' && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-stone-900">
                  {lang === 'th' ? 'บันทึกคำสั่ง AI / MCP ล่าสุด' : 'Recent AI / MCP Commands'}
                </span>
                {canUndo && (
                  <button
                    type="button"
                    onClick={onUndoLastAiStep}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#C2410C] hover:underline cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{lang === 'th' ? 'ย้อนกลับขั้นตอนล่าสุด' : 'Revert Last Change'}</span>
                  </button>
                )}
              </div>

              {actionLogs.length === 0 ? (
                <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-6 text-center space-y-2">
                  <Layers className="w-6 h-6 text-stone-400 mx-auto" />
                  <div className="text-xs font-semibold text-stone-800">
                    {lang === 'th' ? 'ยังไม่มีคำสั่ง MCP ที่รันในเซสชันนี้' : 'No MCP commands executed yet'}
                  </div>
                  <p className="text-[11px] text-stone-500">
                    {lang === 'th'
                      ? 'เมื่อ AI ภายนอกหรือคุณสั่งรันคำสั่ง MCP ประวัติและจุดย้อนกลับ (Undo) จะแสดงที่นี่'
                      : 'Every external AI or bench tool execution is logged here with automatic Undo checkpoints.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-2" data-testid="mcp-action-log-list">
                  {actionLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] px-3.5 py-2.5 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-mono font-bold text-stone-950">
                          {log.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-red-700 shrink-0" />
                          )}
                          <span>{log.toolName}</span>
                        </div>
                        <span className="text-[10.5px] font-mono tabular-nums text-stone-500">
                          {new Date(log.timestamp).toLocaleTimeString()} ·{' '}
                          {log.source === 'external_mcp' ? 'External AI' : 'Bench'}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-stone-700">{log.summary}</div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Footer Summary */}
        <div className="px-5 py-3 bg-[#FAF3E6] border-t border-[#D6C6AF] flex items-center justify-between text-[11px] text-stone-600 shrink-0">
          <div className="inline-flex items-center gap-1.5">
            <Box className="w-3.5 h-3.5 text-[#EA580C]" />
            <span>MCP 2025-03-26 · JSON-RPC 2.0</span>
          </div>
          <span className="font-mono tabular-nums">
            {bridgeState.connected ? 'Bridge Active' : 'Bridge Idle'}
          </span>
        </div>
      </div>
    </div>
  );
}
