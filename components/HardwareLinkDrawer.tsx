'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cable,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  Download,
  Lock,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlink,
  Usb,
  X,
  Zap,
} from 'lucide-react';
import {
  BOARD_HARDWARE_PROFILES,
  BoardLinkRecord,
  CanonicalBoardModelId,
  DetectedHardwareBoard,
  evaluateBoardLinkCompatibility,
  generateTwinShimSnippet,
  getSceneMcuBoards,
  identifyHardwareFromHandshake,
  parseTwinFrameLine,
  type HardwareTwinFrame,
} from '@/lib/hardwareLink';
import {
  isWebSerialSupported,
  openWebSerialPort,
  requestFirmwareBinaryBuild,
  type BinaryCompileResponse,
  type LiveSerialSession,
} from '@/lib/webSerialLink';
import { auditCircuitWiring, buildCircuitNetlist } from '@/lib/circuitNetlist';
import { Language, PlacedComponent, SimulationState, WireConnection } from '@/lib/types';

export interface HardwareLinkDrawerProps {
  open: boolean;
  onClose: () => void;
  lang: Language;
  boardPresent: boolean;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  code: string;
  boardCodes: Record<string, string>;
  simState: SimulationState;
  hardwareLinks: BoardLinkRecord[];
  onLinkBoard: (link: BoardLinkRecord, serialSession: LiveSerialSession | null) => void;
  onUnlinkBoard: (sceneBoardId: string) => void;
  onUpdateLinkSettings: (
    sceneBoardId: string,
    patch: Partial<Pick<BoardLinkRecord, 'syncBoardTo3d' | 'sync3dSensorsToBoard'>>,
  ) => void;
  onIncomingTwinFrame: (sceneBoardId: string, boardLabel: string, frame: HardwareTwinFrame) => void;
  onFocusBoardCode: (sceneBoardId: string) => void;
  onInsertTwinShim: (sceneBoardId: string, shimCode: string) => void;
}

const VERIFY_MODEL_SAMPLES: CanonicalBoardModelId[] = [
  'esp32_devkit_v1',
  'esp32_s3',
  'esp32_c3',
  'arduino_uno',
  'arduino_mega',
  'rpi_pico_w',
  'stm32_bluepill',
];

export default function HardwareLinkDrawer({
  open,
  onClose,
  lang,
  boardPresent,
  components,
  extraWires,
  code,
  boardCodes,
  simState,
  hardwareLinks,
  onLinkBoard,
  onUnlinkBoard,
  onUpdateLinkSettings,
  onIncomingTwinFrame,
  onFocusBoardCode,
  onInsertTwinShim,
}: HardwareLinkDrawerProps) {
  const sceneBoards = useMemo(
    () => getSceneMcuBoards(boardPresent, components),
    [boardPresent, components],
  );

  const [selectedBoardId, setSelectedBoardId] = useState<string>('main');
  const [baudRate, setBaudRate] = useState<number>(115200);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [pendingSession, setPendingSession] = useState<LiveSerialSession | null>(null);
  const [detectedBoard, setDetectedBoard] = useState<DetectedHardwareBoard | null>(null);
  const [manualProbeModel, setManualProbeModel] = useState<CanonicalBoardModelId>('esp32_devkit_v1');
  const [copiedShim, setCopiedShim] = useState(false);
  const [buildingBin, setBuildingBin] = useState(false);
  const [binResult, setBinResult] = useState<BinaryCompileResponse | null>(null);
  const [lastTwinPreview, setLastTwinPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const webSerialAvailable = isWebSerialSupported();

  const activeBoard = useMemo(() => {
    return sceneBoards.find((b) => b.boardId === selectedBoardId) ?? sceneBoards[0] ?? null;
  }, [sceneBoards, selectedBoardId]);

  const activeLink = useMemo(
    () => (activeBoard ? hardwareLinks.find((l) => l.sceneBoardId === activeBoard.boardId) ?? null : null),
    [activeBoard, hardwareLinks],
  );

  const compatibility = useMemo(() => {
    if (!activeBoard || !detectedBoard) return null;
    return evaluateBoardLinkCompatibility(activeBoard, detectedBoard, hardwareLinks);
  }, [activeBoard, detectedBoard, hardwareLinks]);

  const electricalSafety = useMemo(() => {
    const netlist = buildCircuitNetlist(boardPresent, components, extraWires);
    const audit = auditCircuitWiring(netlist);
    const errors = audit.filter((w) => w.severity === 'error');
    const shortCircuit = Boolean(simState.electrical?.shortCircuit);
    return {
      safe: !shortCircuit && errors.length === 0,
      shortCircuit,
      errorCount: errors.length,
      firstMessage:
        simState.electrical?.faultMessage ||
        (errors[0] ? (lang === 'th' ? errors[0].messageTh : errors[0].messageEn) : null),
    };
  }, [boardPresent, components, extraWires, simState.electrical, lang]);

  if (!open) return null;

  const activeBoardCode = activeBoard
    ? activeBoard.boardId === 'main'
      ? code
      : (boardCodes[activeBoard.boardId] ?? '')
    : '';

  const handleConnectUsbPort = async () => {
    if (!activeBoard) return;
    setConnecting(true);
    setConnectError(null);
    setBinResult(null);
    try {
      const session = await openWebSerialPort({
        baudRate,
        onLine: (line) => {
          const frame = parseTwinFrameLine(line);
          if (frame) {
            onIncomingTwinFrame(activeBoard.boardId, activeBoard.label, frame);
          }
        },
        onDetectedUpdate: (nextDetected) => {
          setDetectedBoard(nextDetected);
        },
        onDisconnect: (reason) => {
          setPendingSession(null);
          onUnlinkBoard(activeBoard.boardId);
          if (reason) setConnectError(reason);
        },
      });
      setPendingSession(session);
      setDetectedBoard(session.detected);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to open Web Serial port';
      if (!msg.includes('No port selected')) {
        setConnectError(msg);
      }
    } finally {
      setConnecting(false);
    }
  };

  const handleSimulateHandshakeProbe = (modelToProbe: CanonicalBoardModelId) => {
    setConnectError(null);
    const probed = identifyHardwareFromHandshake({
      portKey: `usb_probe_${modelToProbe}`,
      usbInfo: { usbVendorId: 0x10c4, usbProductId: 0xea60 },
      rawHandshakeText: `@@ESPSTUDIO_ID:{"model":"${modelToProbe}"}`,
    });
    setPendingSession(null);
    setDetectedBoard(probed);
  };

  const handleConfirmLink = () => {
    if (!activeBoard || !detectedBoard || !compatibility?.allowed || !detectedBoard.detectedModelId) {
      return;
    }
    const newLink: BoardLinkRecord = {
      sceneBoardId: activeBoard.boardId,
      sceneModelId: activeBoard.modelId,
      portKey: detectedBoard.portKey,
      portLabel: detectedBoard.portLabel,
      detectedModelId: detectedBoard.detectedModelId,
      confidence: detectedBoard.confidence,
      baudRate,
      syncBoardTo3d: true,
      sync3dSensorsToBoard: true,
      linkedAt: Date.now(),
      frameCount: 0,
      mode: pendingSession ? 'web_serial' : 'loopback_verify',
    };
    onLinkBoard(newLink, pendingSession);
    onFocusBoardCode(activeBoard.boardId);
    setPendingSession(null);
  };

  const handleSendTestTwinFrame = () => {
    if (!activeBoard || !activeLink) return;
    const rawLine = `@@SIM_TWIN{"model":"${activeBoard.modelId}","pins":{"2":{"d":1,"pwm":255}},"servos":{"13":120},"oled":[{"type":"text","x":4,"y":12,"size":1,"text":"HW TWIN OK"},{"type":"text","x":4,"y":28,"size":1,"text":"${activeBoard.modelId}"}],"serial":"Live hardware heartbeat (GPIO2=HIGH, Servo=120deg)"}`;
    const frame = parseTwinFrameLine(rawLine);
    if (frame) {
      onIncomingTwinFrame(activeBoard.boardId, activeBoard.label, frame);
      setLastTwinPreview(rawLine);
    }
  };

  const handleCopyShim = async () => {
    if (!activeBoard) return;
    const shim = generateTwinShimSnippet(activeBoard.modelId);
    try {
      await navigator.clipboard.writeText(shim);
      setCopiedShim(true);
      setTimeout(() => setCopiedShim(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownloadSketchWithShim = () => {
    if (!activeBoard) return;
    const shim = generateTwinShimSnippet(activeBoard.modelId);
    const combined = `${shim}\n\n${activeBoardCode}`;
    const blob = new Blob([combined], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeBoard.modelId}_studio_twin.ino`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleBuildBinary = async () => {
    if (!activeBoard || !activeLink || !electricalSafety.safe) return;
    setBuildingBin(true);
    setBinResult(null);
    const res = await requestFirmwareBinaryBuild({
      code: activeBoardCode,
      modelId: activeBoard.modelId,
    });
    setBinResult(res);
    setBuildingBin(false);
  };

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
        aria-labelledby="hardware-link-drawer-title"
        data-testid="hardware-link-drawer"
        className="w-full max-w-[540px] h-full bg-[#F2E8DA] border-l border-[#D6C6AF] text-stone-900 shadow-2xl flex flex-col"
      >
        {/* Header */}
        <div className="px-5 py-4 bg-[#FAF3E6] border-b border-[#D6C6AF] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#FCEBD9] border border-[#F5CBA7] flex items-center justify-center shrink-0">
              <Usb className="w-4 h-4 text-[#EA580C]" />
            </div>
            <div className="min-w-0">
              <h2
                id="hardware-link-drawer-title"
                className="font-display text-base font-bold text-stone-950 truncate"
              >
                {lang === 'th' ? 'เชื่อมต่อบอร์ดจริง (Hardware Twin Link)' : 'Real Hardware Board Link'}
              </h2>
              <p className="text-[11px] text-stone-500 truncate">
                {lang === 'th'
                  ? 'ลิงก์ USB Serial กับ Code Editor และ 3D Simulator · เฉพาะรุ่นเดียวกันเท่านั้น'
                  : 'Link USB board with Code Editor & 3D Twin · Exact same model only'}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="hardware-link-close-btn"
            aria-label={lang === 'th' ? 'ปิดหน้าต่างเชื่อมต่อบอร์ดจริง' : 'Close Hardware Link drawer'}
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-950 hover:bg-[#EAE0D0] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Strict Same-Model Rule Notice */}
          <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] px-4 py-3 text-xs text-stone-700 space-y-1">
            <div className="font-semibold text-stone-950 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#EA580C] shrink-0" />
              <span>
                {lang === 'th'
                  ? 'กฎความปลอดภัย: ลิงก์ได้เฉพาะบอร์ดรุ่นเดียวกันเท่านั้น (Strict Same-Model Guard)'
                  : 'Safety Rule: Strict Same-Model Verification Required'}
              </span>
            </div>
            <p className="text-[11.5px] leading-relaxed text-stone-600">
              {lang === 'th'
                ? 'ระบบตรวจสอบ Chip Signature และ USB VID/PID สองชั้น หากบอร์ดที่เสียบไม่ตรงกับรุ่นที่เลือกใน 3D จะล็อกการลิงก์และ Flash ทันทีเพื่อป้องกันพินไม่ตรงหรือเฟิร์มแวร์พัง'
                : 'Two-stage USB + Chip Handshake verification locks linking and flashing whenever the physical board does not exactly match the selected 3D scene board.'}
            </p>
          </div>

          {/* Step 1: Select Scene MCU Board */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-stone-900">
                {lang === 'th'
                  ? `1. เลือกบอร์ดในซีน 3D (${sceneBoards.length} บอร์ด)`
                  : `1. Select Scene MCU Board (${sceneBoards.length})`}
              </h3>
              <span className="text-[11px] font-mono tabular-nums text-stone-500">
                {hardwareLinks.length} linked
              </span>
            </div>

            {sceneBoards.length === 0 ? (
              <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-4 text-xs text-stone-600">
                {lang === 'th'
                  ? 'ยังไม่มีบอร์ด MCU ในซีน 3D กรุณาเพิ่มบอร์ด ESP32 หรือ Arduino ก่อนเชื่อมต่อ'
                  : 'No MCU board is currently in the 3D scene. Add an ESP32 or Arduino board first.'}
              </div>
            ) : (
              <div className="space-y-2">
                {sceneBoards.map((board) => {
                  const isSelected = activeBoard?.boardId === board.boardId;
                  const linkedRec = hardwareLinks.find((l) => l.sceneBoardId === board.boardId);
                  return (
                    <button
                      key={board.boardId}
                      type="button"
                      data-testid={`hw-scene-board-${board.boardId}`}
                      onClick={() => {
                        setSelectedBoardId(board.boardId);
                        setBaudRate(board.profile.defaultBaudRate);
                        setBinResult(null);
                      }}
                      className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition-colors cursor-pointer flex items-center justify-between gap-3 ${
                        isSelected
                          ? 'border-[#EA580C] bg-[#FFF6EE]'
                          : 'border-[#D6C6AF] bg-[#FAF3E6] hover:bg-[#EFE5D5]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Cpu className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                          <span className="text-xs font-bold text-stone-950 truncate">
                            {board.label}
                          </span>
                        </div>
                        <div className="text-[11px] text-stone-500 mt-0.5 font-mono truncate">
                          {board.modelId} · {board.profile.chipFamily}
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        {linkedRec ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{lang === 'th' ? 'ลิงก์แล้ว' : 'Linked'}</span>
                          </span>
                        ) : (
                          <span className="text-[11px] text-stone-500">
                            {lang === 'th' ? 'ยังไม่ลิงก์' : 'Not linked'}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Step 2: USB Port Connect & Two-Stage Model Verification */}
          {activeBoard && (
            <section className="space-y-3 border-t border-[#D6C6AF] pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-stone-900">
                  {lang === 'th' ? '2. ตรวจจับพอร์ต USB และยืนยันรุ่นตรงกัน' : '2. Detect USB Hardware & Verify Exact Model'}
                </h3>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-stone-600">
                  <span>Baud</span>
                  <select
                    aria-label="Serial baud rate"
                    value={baudRate}
                    onChange={(e) => setBaudRate(Number(e.target.value))}
                    className="rounded-md border border-[#CDBEAA] bg-[#FAF3E6] px-1.5 py-0.5 text-[11px] font-mono text-stone-900"
                  >
                    <option value={9600}>9600</option>
                    <option value={115200}>115200</option>
                    <option value={230400}>230400</option>
                  </select>
                </label>
              </div>

              <p className="text-[11.5px] text-stone-600 leading-relaxed">
                {lang === 'th' ? activeBoard.profile.connectHintTh : activeBoard.profile.connectHintEn}
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="hw-connect-usb-btn"
                  disabled={connecting || !webSerialAvailable}
                  onClick={() => void handleConnectUsbPort()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Usb className="w-3.5 h-3.5" />
                  <span>
                    {connecting
                      ? lang === 'th'
                        ? 'กำลังเชื่อมต่อพอร์ต...'
                        : 'Connecting Port...'
                      : lang === 'th'
                        ? 'เลือกพอร์ต USB จริง (Web Serial)'
                        : 'Select USB Board (Web Serial)'}
                  </span>
                </button>

                {pendingSession && (
                  <button
                    type="button"
                    onClick={() => void pendingSession.probeHandshake()}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{lang === 'th' ? 'ส่ง Handshake อีกครั้ง' : 'Re-Probe Chip'}</span>
                  </button>
                )}
              </div>

              {!webSerialAvailable && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                  {lang === 'th'
                    ? 'เบราว์เซอร์นี้ไม่รองรับ Web Serial API (รองรับบน Chrome / Edge Desktop) — คุณยังสามารถทดสอบการตรวจสอบรุ่นและโปรโตคอล Twin ด้านล่างได้'
                    : 'Web Serial API requires Desktop Chrome or Edge. You can still test strict model verification and Twin frames below.'}
                </div>
              )}

              {connectError && (
                <div
                  role="alert"
                  className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700"
                >
                  {connectError}
                </div>
              )}

              {/* Handshake Verification Tester (Works with or without USB plugged in) */}
              <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3.5 space-y-2.5">
                <div className="text-[11px] font-semibold text-stone-800">
                  {lang === 'th'
                    ? 'ทดสอบตรวจรุ่นบอร์ดและลิงก์ Loopback (กรณีทดสอบก่อนเสียบสายจริง)'
                    : 'Handshake & Strict Model Guard Verification'}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label={lang === 'th' ? 'เลือกรุ่นบอร์ดสำหรับทดสอบ Handshake' : 'Select physical board model to probe'}
                    data-testid="hw-probe-model-select"
                    value={manualProbeModel}
                    onChange={(e) => setManualProbeModel(e.target.value as CanonicalBoardModelId)}
                    className="flex-1 min-w-[180px] rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] px-2.5 py-1.5 text-xs font-mono text-stone-900"
                  >
                    {VERIFY_MODEL_SAMPLES.map((mId) => (
                      <option key={mId} value={mId}>
                        {BOARD_HARDWARE_PROFILES[mId].displayName} ({mId})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    data-testid="hw-run-probe-btn"
                    onClick={() => handleSimulateHandshakeProbe(manualProbeModel)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#EAE0D0] hover:bg-[#DFD2BE] text-xs font-semibold text-stone-900 cursor-pointer whitespace-nowrap"
                  >
                    <Cable className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>{lang === 'th' ? 'ตรวจจับรุ่นบอร์ดนี้' : 'Probe Model'}</span>
                  </button>
                </div>
              </div>

              {/* Side-by-Side Match / Mismatch Verdict */}
              {detectedBoard && compatibility && (
                <div
                  data-testid="hw-compatibility-verdict"
                  data-allowed={compatibility.allowed ? 'true' : 'false'}
                  className={`rounded-xl border p-3.5 space-y-2.5 ${
                    compatibility.allowed
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                      : 'border-red-300 bg-red-50 text-red-950'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    {compatibility.allowed ? (
                      <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    ) : (
                      <Lock className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
                    )}
                    <div className="space-y-1 text-xs">
                      <div className="font-bold">
                        {compatibility.allowed
                          ? lang === 'th'
                            ? 'รุ่นบอร์ดตรงกัน 100% — ปลดล็อกการลิงก์แล้ว'
                            : 'Exact Model Match — Link Unlocked'
                          : lang === 'th'
                            ? 'ล็อกการลิงก์และ Flash (รุ่นไม่ตรงหรือยังไม่ยืนยันชิป)'
                            : 'Link & Flash Locked'}
                      </div>
                      <p className="text-[11.5px] leading-relaxed">
                        {lang === 'th' ? compatibility.messageTh : compatibility.messageEn}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] font-mono border-t border-black/10">
                    <div>
                      <div className="text-[10px] opacity-70">
                        {lang === 'th' ? 'บอร์ดในซีน 3D' : 'Scene 3D Board'}
                      </div>
                      <div className="font-semibold truncate">{activeBoard.modelId}</div>
                    </div>
                    <div>
                      <div className="text-[10px] opacity-70">
                        {lang === 'th' ? 'บอร์ดที่ตรวจพบ' : 'Detected Hardware'}
                      </div>
                      <div className="font-semibold truncate">
                        {detectedBoard.detectedModelId ?? 'UNVERIFIED'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      data-testid="hw-confirm-link-btn"
                      disabled={!compatibility.allowed}
                      onClick={handleConfirmLink}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>
                        {lang === 'th'
                          ? 'ยืนยันลิงก์เข้า Code Editor & 3D'
                          : 'Link to Code Editor & 3D Twin'}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Step 3: Active Linked Board Controls (Bi-directional Digital Twin + Flash) */}
          {activeBoard && activeLink && (
            <section
              data-testid="hw-active-link-panel"
              className="space-y-3 border-t border-[#D6C6AF] pt-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-stone-900 flex items-center gap-1.5">
                  <Radio className="w-3.5 h-3.5 text-emerald-700" />
                  <span>
                    {lang === 'th' ? '3. สถานะลิงก์ Digital Twin (กำลังทำงาน)' : '3. Active Digital Twin Link'}
                  </span>
                </h3>
                <button
                  type="button"
                  data-testid="hw-unlink-btn"
                  onClick={() => onUnlinkBoard(activeBoard.boardId)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-300 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-700 cursor-pointer whitespace-nowrap"
                >
                  <Unlink className="w-3 h-3" />
                  <span>{lang === 'th' ? 'ยกเลิกการลิงก์' : 'Unlink'}</span>
                </button>
              </div>

              <div className="rounded-xl border border-emerald-300 bg-[#FAF3E6] p-3.5 space-y-3 text-xs">
                <div className="flex items-center justify-between text-[11px] text-stone-600 font-mono tabular-nums">
                  <span>{activeLink.portLabel}</span>
                  <span>
                    {activeLink.baudRate} bps · {activeLink.frameCount} frames
                  </span>
                </div>

                <div className="space-y-2">
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-stone-800 font-medium">
                      {lang === 'th'
                        ? 'ซิงก์บอร์ดจริง -> 3D Simulator (LED, Servo, OLED, Serial)'
                        : 'Sync Real Board -> 3D Simulator (LED, Servo, OLED, Serial)'}
                    </span>
                    <input
                      type="checkbox"
                      checked={activeLink.syncBoardTo3d}
                      onChange={(e) =>
                        onUpdateLinkSettings(activeBoard.boardId, {
                          syncBoardTo3d: e.target.checked,
                        })
                      }
                      className="accent-[#EA580C]"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-stone-800 font-medium">
                      {lang === 'th'
                        ? 'ซิงก์เซ็นเซอร์ 3D -> บอร์ดจริง (DHT22, ระยะ, ปุ่มกด)'
                        : 'Sync 3D Virtual Sensors -> Real Board (DHT22, Ultrasonic, Buttons)'}
                    </span>
                    <input
                      type="checkbox"
                      checked={activeLink.sync3dSensorsToBoard}
                      onChange={(e) =>
                        onUpdateLinkSettings(activeBoard.boardId, {
                          sync3dSensorsToBoard: e.target.checked,
                        })
                      }
                      className="accent-[#EA580C]"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#D6C6AF]">
                  <button
                    type="button"
                    data-testid="hw-send-test-twin-btn"
                    onClick={handleSendTestTwinFrame}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#EAE0D0] hover:bg-[#DFD2BE] text-[11.5px] font-semibold text-stone-900 cursor-pointer whitespace-nowrap"
                  >
                    <Zap className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>
                      {lang === 'th' ? 'ส่งสัญญาณ Twin ทดสอบเข้า 3D' : 'Test Twin Frame -> 3D'}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="hw-focus-code-btn"
                    onClick={() => {
                      onFocusBoardCode(activeBoard.boardId);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11.5px] font-semibold text-stone-900 cursor-pointer whitespace-nowrap"
                  >
                    <Code2 className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>{lang === 'th' ? 'เปิดโค้ดของบอร์ดนี้' : 'Open Board Code'}</span>
                  </button>
                </div>

                {lastTwinPreview && (
                  <div
                    data-testid="hw-last-twin-preview"
                    className="rounded-lg bg-[#141413] text-emerald-300 p-2 font-mono text-[10.5px] break-all"
                  >
                    {lastTwinPreview}
                  </div>
                )}
              </div>

              {/* Pre-Flash Safety & Firmware Export / Binary Build */}
              <div className="rounded-xl border border-[#D6C6AF] bg-[#FAF3E6] p-3.5 space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-stone-900">
                    {lang === 'th'
                      ? 'อัปโหลดโค้ด & Twin Telemetry Shim'
                      : 'Firmware Flash & Twin Telemetry Shim'}
                  </span>
                  <span
                    className={`text-[11px] font-semibold inline-flex items-center gap-1 ${
                      electricalSafety.safe ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {electricalSafety.safe ? (
                      <>
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>{lang === 'th' ? 'วงจรปลอดภัย' : 'Circuit Safe'}</span>
                      </>
                    ) : (
                      <>
                        <ShieldAlert className="w-3.5 h-3.5" />
                        <span>{lang === 'th' ? 'พบจุดเสี่ยงไฟฟ้า' : 'Electrical Fault'}</span>
                      </>
                    )}
                  </span>
                </div>

                {!electricalSafety.safe && electricalSafety.firstMessage && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{electricalSafety.firstMessage}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="hw-insert-shim-btn"
                    onClick={() =>
                      onInsertTwinShim(activeBoard.boardId, generateTwinShimSnippet(activeBoard.modelId))
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-[11.5px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <Code2 className="w-3.5 h-3.5" />
                    <span>{lang === 'th' ? 'แทรก Twin Shim ในโค้ด' : 'Insert Twin Shim'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadSketchWithShim}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11.5px] font-semibold text-stone-900 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{lang === 'th' ? 'โหลด .ino + Shim' : 'Download .ino'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCopyShim()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#F2E8DA] hover:bg-[#EAE0D0] text-[11.5px] font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
                  >
                    {copiedShim ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedShim ? 'Copied' : 'Copy Shim'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={buildingBin || !electricalSafety.safe}
                    onClick={() => void handleBuildBinary()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11.5px] font-semibold text-stone-900 cursor-pointer disabled:opacity-45 whitespace-nowrap"
                  >
                    <Zap className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span>
                      {buildingBin
                        ? lang === 'th'
                          ? 'กำลังบิลด์ .bin...'
                          : 'Building...'
                        : lang === 'th'
                          ? 'บิลด์ Binary (.bin/.hex)'
                          : 'Build Binary'}
                    </span>
                  </button>
                </div>

                {binResult && (
                  <div
                    className={`rounded-lg border px-3 py-2 text-[11px] leading-relaxed ${
                      binResult.ok
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                        : 'border-amber-200 bg-amber-50 text-amber-900'
                    }`}
                  >
                    {binResult.message}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
