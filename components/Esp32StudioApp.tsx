'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import * as THREE from 'three';
import {
  Cpu,
  Download,
  Volume2,
  VolumeX,
  Box,
  Save,
  Upload,
  Globe,
  Move,
  Rotate3d,
  Cable,
  MousePointer2,
  X,
  Crosshair,
  Trash2,
  PanelRightClose,
  PanelRightOpen,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Eye,
  EyeOff,
  Gauge,
  Info,
  Cloud,
  GitFork,
  Package,
  Usb,
  Plug,
  Waypoints,
  Paperclip,
} from 'lucide-react';
import type {
  CameraPreset,
  InteractionTool,
  WireEndpoint,
  WireOpacityMode,
  WorkbenchQualityMode,
} from './Workbench3D';
import BuildPackModal from './BuildPackModal';
import CloudProjectsDrawer from './CloudProjectsDrawer';
import HardwareLinkDrawer from './HardwareLinkDrawer';
import McpStudioDrawer, {
  type McpActionLogEntry,
  type McpBridgeClientState,
  type StudioKeyClientState,
} from './McpStudioDrawer';
import { useFirebaseAuth } from './FirebaseProvider';
import CodeSimulatorPanel from './CodeSimulatorPanel';
import ComponentBuilderPanel from './ComponentBuilderPanel';
import EnclosureCadPanel from './EnclosureCadPanel';
import {
  applyTwinFrameToSimulationState,
  encodeEnvToHardwareCommand,
  type BoardLinkRecord,
  type HardwareTwinFrame,
} from '@/lib/hardwareLink';
import type { LiveSerialSession } from '@/lib/webSerialLink';
import {
  executeStudioCommand,
  type StudioCommandResult,
  type StudioWorkspaceSnapshot,
} from '@/lib/studioCommandBus';
import PinoutPanel from './PinoutPanel';
import TemplateLibraryView from './TemplateLibraryView';
import WorkLibraryView from './WorkLibraryView';
import { getCloudProjectById } from '@/lib/cloudProjects';
import type { CloudProjectRecord, CloudSnapshotRecord } from '@/lib/firebaseSchemas';
import { mergeWorkIntoWorkspace, type WorkItem } from '@/lib/workProjects';
import { autoAssignComponentPinMap, COMPONENT_CATALOG } from '@/lib/esp32Pinout';
import { getGlbAssetById } from '@/lib/glbCatalog';
import {
  BuiltEnclosureGeometries,
  DEFAULT_ENCLOSURE_CONFIG,
} from '@/lib/enclosureBuilder';
import {
  evaluateWireEnclosureFit,
  makeExtraWireId,
  makePinMapWireId,
  organizeCircuitWires,
  resolveCircuitWirePaths,
  type WireOrganizeStrategy,
} from '@/lib/wireOrganizer';
import { DEFAULT_LOCALE_DICT, loadLocaleDict, type UiCopy } from '@/lib/i18n/index';
import type { JumperWireMeta } from '@/lib/esp32Model';
import {
  areWireEndpointsEqual,
  clampEnclosureConfigToHardware,
  compute3DSpatialSensorReadings,
  connectAnyWire,
  disconnectComponentWire,
  disconnectExtraWire,
  findNonOverlappingSpawn,
  getComponentFootprint,
  getEsp32Footprint,
  isPropComponent,
  reconnectExtraWireEndpoint,
  reconnectWireEndpoint,
  resolveNonOverlappingPose,
} from '@/lib/layoutPhysics';
import {
  buildHardwareItemPoseFromBoard,
  buildHardwareItemPoseFromComponent,
  evaluatePinMatingForItem,
  findBestPlugInPose,
} from '@/lib/pinMatingPhysics';
import { piezoSynth } from '@/lib/audioBuzzer';
import {
  createInitialSimulationState,
} from '@/lib/simulatorEngine';
import {
  CompileServerProbeResult,
  probeCompileServerHealth,
  resolveCompileServerEndpoints,
} from '@/lib/compileServerContract';
import { buildHalSimConfigFromBus } from '@/lib/hardwareBus';
import type { HalTraceEvent } from '@/lib/cppTraceRuntime';
import { createSimLiveStore } from '@/lib/simLiveStore';
import { WorkerSimClient } from '@/lib/workerSimClient';
import { exportPartsToBinaryStl, triggerStlDownload } from '@/lib/stlExporter';
import {
  buildSmartInsertForComponent,
  generateCircuitStarterSketch,
  insertAtCursor,
  smartInsertIntoSketch,
  SmartInsertSpec,
} from '@/lib/codeGenerator';
import {
  DEFAULT_FREEFORM_CODE,
  mergeTemplateIntoWorkspace,
  STARTER_PRESETS,
} from '@/lib/templates';
import {
  BoardPose,
  ComponentType,
  EnclosureConfig,
  EnclosureMetrics,
  EnvironmentInputs,
  Language,
  PlacedComponent,
  SelectionTarget,
  SimEngineMode,
  SimulationState,
  ViewPresentation,
  WireClipAnchor,
  WireConnection,
  WireRouteSpec,
  WorkspaceMode,
} from '@/lib/types';

const Workbench3D = dynamic(() => import('./Workbench3D'), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex items-center justify-center text-xs font-mono text-stone-500">
      Initializing 3D CAD Stage...
    </div>
  ),
});

type ActiveSection = 'simulator' | 'components' | 'enclosure' | 'pinout' | 'templates' | 'work';

const STORAGE_KEY = 'esp32_studio_workspace_v3';
const SD_PERSIST_KEY = 'esp32_studio_sd_persist_v1';
const SD_FILES_KEY = 'esp32_studio_sd_files_v1';

const INITIAL_BOARD_POSE: BoardPose = { xMm: 0, zMm: 0, rotationDeg: 0 };

export interface Esp32StudioAppProps {
  initialLang?: Language;
  initialPresetId?: string | null;
  onBackToHome?: () => void;
}

export default function Esp32StudioApp({
  initialLang = 'th',
  initialPresetId = null,
  onBackToHome,
}: Esp32StudioAppProps) {
  const [lang, setLang] = useState<Language>(initialLang);
  const [t, setT] = useState<UiCopy>(DEFAULT_LOCALE_DICT);
  const [activeSection, setActiveSection] = useState<ActiveSection>('simulator');
  const [projectName, setProjectName] = useState<string>('โปรเจกต์ใหม่');
  const [boardPresent, setBoardPresent] = useState<boolean>(true);
  const [boardPose, setBoardPose] = useState<BoardPose>(INITIAL_BOARD_POSE);
  const [code, setCode] = useState<string>(DEFAULT_FREEFORM_CODE);
  const [components, setComponents] = useState<PlacedComponent[]>([]);
  const [extraWires, setExtraWires] = useState<WireConnection[]>([]);
  const [wireRoutes, setWireRoutes] = useState<Record<string, WireRouteSpec>>({});
  const [wireClips, setWireClips] = useState<WireClipAnchor[]>([]);
  const [clipPlaceMode, setClipPlaceMode] = useState<boolean>(false);
  const [wireOrganizerOpen, setWireOrganizerOpen] = useState<boolean>(false);
  const [selection, setSelection] = useState<SelectionTarget>(null);
  const [interactionTool, setInteractionTool] = useState<InteractionTool>('move');
  const [pendingWireFrom, setPendingWireFrom] = useState<WireEndpoint | null>(null);
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState<boolean>(false);
  const [rightPanelWidth, setRightPanelWidth] = useState<number>(460);
  const [bottomDockCollapsed, setBottomDockCollapsed] = useState<boolean>(false);
  const [inspectSubparts, setInspectSubparts] = useState<boolean>(false);
  const [highlightedPinLabel, setHighlightedPinLabel] = useState<string | null>(null);
  const [highlightedCompId, setHighlightedCompId] = useState<string | null>(null);
  const [codeFeedback, setCodeFeedback] = useState<string | null>(null);
  const [boardInfoOpen, setBoardInfoOpen] = useState<boolean>(false);
  const [cloudDrawerOpen, setCloudDrawerOpen] = useState<boolean>(false);
  const [activeCloudProjectId, setActiveCloudProjectId] = useState<string | null>(null);
  const [activeLocalWorkId, setActiveLocalWorkId] = useState<string | null>(null);
  const [remixProvenance, setRemixProvenance] = useState<{
    remixedFromId: string;
    remixedFromTitle: string;
  } | null>(null);
  const [viewedPublicProject, setViewedPublicProject] = useState<{
    id: string;
    title: string;
    ownerName: string;
  } | null>(null);
  const [studioBuildPackOpen, setStudioBuildPackOpen] = useState<boolean>(false);
  const { user: cloudUser } = useFirebaseAuth();

  const [enclosureConfig, setEnclosureConfig] = useState<EnclosureConfig>(() =>
    clampEnclosureConfigToHardware(
      {
        ...DEFAULT_ENCLOSURE_CONFIG,
        innerWidthMm: 52,
        innerLengthMm: 74,
        offsetXMm: 0,
        offsetZMm: 0,
      },
      INITIAL_BOARD_POSE,
      true,
      [],
    ),
  );
  const [showEnclosureInSim, setShowEnclosureInSim] = useState<boolean>(false);
  const [viewPresentation, setViewPresentation] = useState<ViewPresentation>('assembled');
  const [explodeAmount, setExplodeAmount] = useState<number>(0);
  const [qualityMode, setQualityMode] = useState<WorkbenchQualityMode>('auto');
  const [wireOpacityMode, setWireOpacityMode] = useState<WireOpacityMode>('solid');
  const [enclosureMetrics, setEnclosureMetrics] = useState<EnclosureMetrics | null>(null);
  const [lastExportMessage, setLastExportMessage] = useState<string | null>(null);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isCompilingRun, setIsCompilingRun] = useState<boolean>(false);
  const [engineMode, setEngineMode] = useState<SimEngineMode>('cpp_interpret');
  const [compileServerProbe, setCompileServerProbe] = useState<CompileServerProbeResult | null>(
    null,
  );
  const [muted, setMuted] = useState<boolean>(false);
  const [simState, setSimState] = useState<SimulationState>(() =>
    createInitialSimulationState(),
  );
  const [boardCodes, setBoardCodes] = useState<Record<string, string>>({});
  const [sdPersist, setSdPersist] = useState<boolean>(true);
  const [persistedSdFiles, setPersistedSdFiles] = useState<Record<string, string>>({});
  const [envInputs, setEnvInputs] = useState<EnvironmentInputs>({
    temperatureC: 27.5,
    humidityPct: 62,
    distanceCm: 35,
    lightLux: 450,
    motionDetected: false,
    radarDetected: false,
    waterLevelPct: 25,
    gasPpm: 180,
    soilMoisturePct: 42,
    wifiSsid: 'ESP32_Lab_WiFi',
    wifiPass: '12345678',
    wifiApOnline: true,
    potValues: {},
    buttonStates: {},
  });

  const liveWaterPct = simState.waterLevelPct ?? envInputs.waterLevelPct ?? 25;

  const spatialSensorInfo = useMemo(
    () => compute3DSpatialSensorReadings(components, liveWaterPct),
    [components, liveWaterPct],
  );

  const effectiveEnvInputs = useMemo<EnvironmentInputs>(() => {
    if (!spatialSensorInfo.hasProps) return envInputs;
    return {
      ...envInputs,
      distanceCm:
        spatialSensorInfo.ultrasonicCm !== null
          ? spatialSensorInfo.ultrasonicCm
          : envInputs.distanceCm,
      radarDetected: spatialSensorInfo.radarDetected || Boolean(envInputs.radarDetected),
      motionDetected: spatialSensorInfo.pirDetected || envInputs.motionDetected,
    };
  }, [envInputs, spatialSensorInfo]);

  const [cameraPresetTrigger, setCameraPresetTrigger] = useState<{
    preset: CameraPreset;
    seq: number;
  } | null>(null);

  const [focusTargetTrigger, setFocusTargetTrigger] = useState<{
    target: SelectionTarget;
    seq: number;
  } | null>(null);

  const [simLiveStore] = useState(() => createSimLiveStore());
  const workerClientRef = useRef<WorkerSimClient | null>(null);
  const lastSavedSdJsonRef = useRef<string>('{}');
  const sdPersistRef = useRef<boolean>(sdPersist);
  useEffect(() => {
    sdPersistRef.current = sdPersist;
  }, [sdPersist]);
  const envInputsRef = useRef(effectiveEnvInputs);
  useEffect(() => {
    envInputsRef.current = effectiveEnvInputs;
    if (isRunning) {
      workerClientRef.current?.updateEnv(effectiveEnvInputs);
    }
  }, [effectiveEnvInputs, isRunning]);

  useEffect(() => {
    if (isRunning) {
      workerClientRef.current?.updateTopology(components, extraWires, boardPresent, boardPose);
    }
  }, [components, extraWires, boardPresent, boardPose, isRunning]);

  const builtEnclosureRef = useRef<BuiltEnclosureGeometries | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editorCursorRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const feedbackTimerRef = useRef<number | null>(null);
  const captureViewportRef = useRef<((cameraPreset?: string) => string | null) | null>(null);

  // Real Hardware Board Link (Web Serial + Strict Same-Model Guard + 3D Twin)
  const [hardwareLinkOpen, setHardwareLinkOpen] = useState(false);
  const [hardwareLinks, setHardwareLinks] = useState<BoardLinkRecord[]>([]);
  const serialSessionsRef = useRef<Map<string, LiveSerialSession>>(new Map());
  const [focusedBoardTrigger, setFocusedBoardTrigger] = useState<{
    boardId: string;
    seq: number;
  } | null>(null);

  // MCP AI Studio Bridge + Permanent Studio Key + Action Log + 1-Click Undo Checkpoints
  const [mcpDrawerOpen, setMcpDrawerOpen] = useState(false);
  const [mcpBridgeState, setMcpBridgeState] = useState<McpBridgeClientState>(() => ({
    connected: false,
    connecting: false,
    sessionId: null,
    sessionToken: null,
    error: null,
    staticModeOnly: false,
  }));
  const [studioKeyState, setStudioKeyState] = useState<StudioKeyClientState>(() => ({
    key: null,
    keyEpoch: null,
    loading: false,
    rotating: false,
    error: null,
  }));
  const [mcpActionLogs, setMcpActionLogs] = useState<McpActionLogEntry[]>([]);
  const [mcpUndoStack, setMcpUndoStack] = useState<StudioWorkspaceSnapshot[]>([]);
  const mcpTokenRef = useRef<string | null>(null);
  const cloudUserRef = useRef(cloudUser);
  useEffect(() => {
    cloudUserRef.current = cloudUser;
  }, [cloudUser]);

  const workspaceMode: WorkspaceMode =
    activeSection === 'enclosure' ? 'enclosure' : 'simulator';
  const enclosureActive = workspaceMode === 'enclosure' || showEnclosureInSim;

  // Lazy-load secondary language pack on toggle
  useEffect(() => {
    let active = true;
    void loadLocaleDict(lang).then((dict) => {
      if (active) setT(dict);
    });
    return () => {
      active = false;
    };
  }, [lang]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const savedSdPersist = localStorage.getItem(SD_PERSIST_KEY);
        const persistEnabled = savedSdPersist !== 'false';
        setSdPersist(persistEnabled);
        const savedSdRaw = localStorage.getItem(SD_FILES_KEY);
        if (savedSdRaw) {
          const parsedSd = JSON.parse(savedSdRaw);
          if (parsedSd && typeof parsedSd === 'object') {
            setPersistedSdFiles(parsedSd);
            lastSavedSdJsonRef.current = JSON.stringify(parsedSd);
            if (persistEnabled) {
              setSimState((prev) => ({ ...prev, sdFiles: parsedSd }));
            }
          }
        }

        if (initialPresetId) {
          const preset = STARTER_PRESETS.find((p) => p.id === initialPresetId);
          if (preset) {
            setProjectName(initialLang === 'th' ? preset.titleTh : preset.titleEn);
            setBoardPresent(true);
            setBoardPose(preset.boardPose);
            setCode(preset.code);
            setComponents(preset.components);
            setExtraWires(preset.extraWires ?? []);
            setWireRoutes(preset.wireRoutes ?? {});
            setWireClips(preset.wireClips ?? []);
            setEnclosureConfig((prev) =>
              clampEnclosureConfigToHardware(
                { ...prev, ...preset.enclosureOverrides, customCutouts: [] },
                preset.boardPose,
                true,
                preset.components,
              ),
            );
            return;
          }
        }

        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.code === 'string' && Array.isArray(parsed.components)) {
          const nextPresent = parsed.boardPresent !== false;
          const nextPose = parsed.boardPose ?? INITIAL_BOARD_POSE;
          setBoardPresent(nextPresent);
          setCode(parsed.code);
          setComponents(parsed.components);
          setExtraWires(Array.isArray(parsed.extraWires) ? parsed.extraWires : []);
          setWireRoutes(
            parsed.wireRoutes && typeof parsed.wireRoutes === 'object' ? parsed.wireRoutes : {},
          );
          setWireClips(Array.isArray(parsed.wireClips) ? parsed.wireClips : []);
          setBoardPose(nextPose);
          if (parsed.boardCodes && typeof parsed.boardCodes === 'object') {
            setBoardCodes(parsed.boardCodes);
          }
          if (parsed.projectName) setProjectName(parsed.projectName);
          if (parsed.enclosureConfig) {
            setEnclosureConfig((prev) =>
              clampEnclosureConfigToHardware(
                { ...prev, ...parsed.enclosureConfig },
                nextPose,
                nextPresent,
                parsed.components,
              ),
            );
          }
        }
      } catch {
        // Ignore corrupt storage
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [initialPresetId, initialLang]);

  useEffect(() => {
    const payload = {
      projectName,
      boardPresent,
      boardPose,
      code,
      boardCodes,
      components,
      extraWires,
      wireRoutes,
      wireClips,
      enclosureConfig,
    };
    let flushed = false;
    const flushNow = () => {
      if (flushed) return;
      flushed = true;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      } catch {
        // Ignore quota errors
      }
    };
    const timer = window.setTimeout(flushNow, 450);
    window.addEventListener('pagehide', flushNow);
    window.addEventListener('beforeunload', flushNow);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pagehide', flushNow);
      window.removeEventListener('beforeunload', flushNow);
    };
  }, [
    projectName,
    boardPresent,
    boardPose,
    code,
    boardCodes,
    components,
    extraWires,
    wireRoutes,
    wireClips,
    enclosureConfig,
  ]);

  const syncPersistedSdFiles = useCallback((files?: Record<string, string>) => {
    if (!sdPersistRef.current || !files) return;
    const serialized = JSON.stringify(files);
    if (serialized === lastSavedSdJsonRef.current) return;
    lastSavedSdJsonRef.current = serialized;
    setPersistedSdFiles({ ...files });
    try {
      localStorage.setItem(SD_FILES_KEY, serialized);
    } catch {
      // Ignore quota errors
    }
  }, []);

  // Probe /health on mount to auto-detect Studio vs External Compile Server vs Browser-Only Static
  const handleRefreshCompileServer = useCallback(async () => {
    const res = await probeCompileServerHealth();
    setCompileServerProbe(res);
    return res;
  }, []);

  useEffect(() => {
    let active = true;
    void probeCompileServerHealth().then((res) => {
      if (active) setCompileServerProbe(res);
    });
    return () => {
      active = false;
    };
  }, []);

  // Initialize off-main-thread Simulation Worker client (shared across all 4 engines)
  useEffect(() => {
    const client = new WorkerSimClient({
      liveStore: simLiveStore,
      onState: (next) => {
        syncPersistedSdFiles(next.sdFiles);
        setSimState(next);
        piezoSynth.updateFrequency(next.buzzerFreq);
        if (next.error) {
          setIsRunning(false);
          piezoSynth.stop();
        }
      },
      onError: (errMsg) => {
        setSimState((prev) => ({
          ...prev,
          running: false,
          error: errMsg,
        }));
        setIsRunning(false);
        piezoSynth.stop();
      },
    });
    workerClientRef.current = client;
    client.warmUp();
    return () => {
      client.dispose();
      workerClientRef.current = null;
      piezoSynth.stop();
    };
  }, [syncPersistedSdFiles, simLiveStore]);

  useEffect(() => {
    piezoSynth.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    return () => {
      piezoSynth.dispose();
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const showCodeFeedback = useCallback((message: string) => {
    setCodeFeedback(message);
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setCodeFeedback(null);
    }, 2400);
  }, []);

  const triggerFocus = useCallback((target: SelectionTarget) => {
    setFocusTargetTrigger((prev) => ({ target, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleSelect = useCallback(
    (target: SelectionTarget, focusCamera = false) => {
      setSelection(target);
      if (focusCamera) {
        triggerFocus(target);
      }
    },
    [triggerFocus],
  );

  const handleStartResizeRightPanel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = rightPanelWidth;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev: PointerEvent) => {
        const delta = startX - ev.clientX;
        const maxW = Math.min(720, Math.max(420, window.innerWidth - 360));
        setRightPanelWidth(Math.max(320, Math.min(maxW, Math.round(startW + delta))));
      };
      const onUp = () => {
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    },
    [rightPanelWidth],
  );

  const handleDeleteTarget = useCallback((target: SelectionTarget) => {
    if (!target) return;
    if (target.kind === 'wire') {
      const wid = makePinMapWireId(target.compId, target.pinKey);
      setComponents((prev) =>
        disconnectComponentWire(prev, target.compId, target.pinKey),
      );
      setWireRoutes((prev) => {
        if (!(wid in prev)) return prev;
        const next = { ...prev };
        delete next[wid];
        return next;
      });
      setSelection(null);
    } else if (target.kind === 'extra_wire') {
      const wid = makeExtraWireId(target.id);
      setExtraWires((prev) => disconnectExtraWire(prev, target.id));
      setWireRoutes((prev) => {
        if (!(wid in prev)) return prev;
        const next = { ...prev };
        delete next[wid];
        return next;
      });
      setSelection(null);
    } else if (target.kind === 'comp') {
      const removedId = target.id;
      setComponents((prev) => prev.filter((c) => c.id !== removedId));
      setBoardCodes((prev) => {
        if (!(removedId in prev)) return prev;
        const next = { ...prev };
        delete next[removedId];
        return next;
      });
      setExtraWires((prev) => {
        const droppedIds = new Set(
          prev
            .filter(
              (w) =>
                (w.from.kind === 'comp' && w.from.compId === removedId) ||
                (w.to.kind === 'comp' && w.to.compId === removedId),
            )
            .map((w) => makeExtraWireId(w.id)),
        );
        setWireRoutes((routes) => {
          const next = { ...routes };
          let changed = false;
          for (const k of Object.keys(next)) {
            if (k.startsWith(`pinMap:${removedId}:`) || droppedIds.has(k)) {
              delete next[k];
              changed = true;
            }
          }
          return changed ? next : routes;
        });
        return prev.filter(
          (w) =>
            !(w.from.kind === 'comp' && w.from.compId === removedId) &&
            !(w.to.kind === 'comp' && w.to.compId === removedId),
        );
      });
      setPendingWireFrom(null);
      setSelection(null);
    } else if (target.kind === 'esp32') {
      setBoardPresent(false);
      setExtraWires((prev) =>
        prev.filter((w) => w.from.kind !== 'esp32' && w.to.kind !== 'esp32'),
      );
      setPendingWireFrom(null);
      setSelection(null);
    } else if (target.kind === 'enclosure') {
      setShowEnclosureInSim(false);
      setSelection(null);
    }
  }, []);

  const handleDeleteSelected = useCallback(() => {
    handleDeleteTarget(selection);
  }, [selection, handleDeleteTarget]);

  const handleSmartInsertCode = useCallback(
    (spec: SmartInsertSpec) => {
      setCode((prev) => smartInsertIntoSketch(prev, spec));
      setRightPanelCollapsed(false);
      setActiveSection('simulator');
      showCodeFeedback(
        lang === 'th' ? `แทรกโค้ด: ${spec.summaryTh}` : `Inserted: ${spec.summaryEn}`,
      );
    },
    [lang, showCodeFeedback],
  );

  const handleCursorInsertCode = useCallback(
    (snippet: string, label: string) => {
      setCode((prev) => {
        const cur = editorCursorRef.current;
        const pos =
          cur.start === 0 && cur.end === 0
            ? { start: prev.length, end: prev.length }
            : cur;
        const res = insertAtCursor(prev, snippet, pos.start, pos.end);
        editorCursorRef.current = { start: res.cursor, end: res.cursor };
        return res.code;
      });
      setRightPanelCollapsed(false);
      setActiveSection('simulator');
      showCodeFeedback(
        lang === 'th' ? `แทรกตรงเคอร์เซอร์: ${label}` : `Inserted at cursor: ${label}`,
      );
    },
    [lang, showCodeFeedback],
  );

  const handleSmartInsertComponent = useCallback(
    (comp: PlacedComponent) => {
      const spec = buildSmartInsertForComponent(comp, components, extraWires);
      handleSmartInsertCode(spec);
    },
    [components, extraWires, handleSmartInsertCode],
  );

  const handleAutoGenerateSketch = useCallback(() => {
    setIsRunning(false);
    piezoSynth.stop();
    workerClientRef.current?.stop();
    setSimState(createInitialSimulationState());
    const generated = generateCircuitStarterSketch(components, extraWires, lang);
    setCode(generated);
    showCodeFeedback(
      lang === 'th'
        ? 'สร้างโค้ดอัตโนมัติจากวงจรปัจจุบันแล้ว'
        : 'Generated starter sketch from current circuit',
    );
  }, [components, extraWires, lang, showCodeFeedback]);

  // Delete / Backspace + H (toggle bottom dock) keyboard shortcuts outside editable controls
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable)
      ) {
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.code === 'KeyH') {
        e.preventDefault();
        setBottomDockCollapsed((prev) => !prev);
        return;
      }
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
      if (selection) {
        e.preventDefault();
        handleDeleteSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, handleDeleteSelected]);

  const handleChangeEngineMode = useCallback(
    (nextMode: SimEngineMode) => {
      setIsRunning(false);
      piezoSynth.stop();
      workerClientRef.current?.stop();
      setEngineMode(nextMode);
      setSimState((prev) => ({
        ...createInitialSimulationState(),
        engineMode: nextMode,
        sdFiles: prev.sdFiles,
      }));
    },
    [],
  );

  const handleRunSimulation = useCallback(async () => {
    const client = workerClientRef.current;
    if (!client) return;

    const startWorkerWithMode = (mode: SimEngineMode, traceEvents?: HalTraceEvent[]) => {
      setIsRunning(true);
      client.start({
        mode,
        code,
        traceEvents,
        components,
        extraWires,
        envInputs: envInputsRef.current,
        boardPresent,
        boardPose,
        initialSdFiles: sdPersist ? persistedSdFiles : {},
        boardCodes,
      });
    };

    if (engineMode === 'cpp_gcc_hal') {
      const endpoints = resolveCompileServerEndpoints();
      if (!endpoints.cppRunUrl) {
        showCodeFeedback(
          lang === 'th'
            ? 'ยังไม่ตั้งค่า Compile Server — สลับไปใช้ Arduino Fast TS อัตโนมัติ'
            : 'No Compile Server configured — switched to Arduino Fast TS',
        );
        setEngineMode('cpp_interpret');
        startWorkerWithMode('cpp_interpret');
        return;
      }

      setIsCompilingRun(true);
      try {
        const simConfig = buildHalSimConfigFromBus({
          boardPresent,
          boardPose,
          components,
          extraWires,
          envInputs: envInputsRef.current,
        });
        const res = await fetch(endpoints.cppRunUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ code, simConfig }),
        });

        const contentType = res.headers.get('content-type') || '';
        const data = contentType.includes('application/json') ? await res.json().catch(() => null) : null;

        if (res.status === 422 && data && data.ok === false) {
          const diagMsg =
            Array.isArray(data.diagnostics) && data.diagnostics.length > 0
              ? data.diagnostics.join('\n')
              : data.error || 'C++ compilation failed';
          setSimState({
            ...createInitialSimulationState(),
            engineMode: 'cpp_gcc_hal',
            error: diagMsg,
          });
          setIsRunning(false);
          return;
        }

        if (!res.ok || !data || data.ok !== true || !Array.isArray(data.events)) {
          throw new Error(data?.error || `Compile server returned HTTP ${res.status}`);
        }

        startWorkerWithMode('cpp_gcc_hal', data.events as HalTraceEvent[]);
      } catch (err: unknown) {
        void handleRefreshCompileServer();
        const reason = err instanceof Error ? err.message : 'Compile server unreachable';
        showCodeFeedback(
          lang === 'th'
            ? `เชื่อมต่อ Compile Server ไม่ได้ (${reason}) — สลับไปรัน Fast TS แทน`
            : `Compile Server unreachable (${reason}) — falling back to Fast TS`,
        );
        startWorkerWithMode('cpp_interpret');
      } finally {
        setIsCompilingRun(false);
      }
      return;
    }

    try {
      startWorkerWithMode(engineMode);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to start ESP32 simulation';
      setSimState({
        ...createInitialSimulationState(),
        engineMode,
        error: message,
      });
      setIsRunning(false);
    }
  }, [
    engineMode,
    code,
    components,
    extraWires,
    boardPresent,
    boardPose,
    sdPersist,
    persistedSdFiles,
    boardCodes,
    lang,
    showCodeFeedback,
    handleRefreshCompileServer,
  ]);

  const handleStopSimulation = useCallback(() => {
    setIsRunning(false);
    workerClientRef.current?.stop();
    piezoSynth.stop();
  }, []);

  const handleResetSimulation = useCallback(() => {
    setIsRunning(false);
    piezoSynth.stop();
    workerClientRef.current?.reset();
    setSimState({
      ...createInitialSimulationState(),
      engineMode,
      sdFiles: sdPersist ? { ...persistedSdFiles } : {},
    });
  }, [engineMode, sdPersist, persistedSdFiles]);

  const handleToggleSdPersist = useCallback(() => {
    setSdPersist((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SD_PERSIST_KEY, String(next));
      } catch {
        // Ignore storage error
      }
      if (!isRunning) {
        setSimState((st) => ({
          ...st,
          sdFiles: next ? { ...persistedSdFiles } : {},
        }));
      }
      return next;
    });
  }, [isRunning, persistedSdFiles]);

  const handleClearSdFiles = useCallback(() => {
    setPersistedSdFiles({});
    lastSavedSdJsonRef.current = '{}';
    try {
      localStorage.removeItem(SD_FILES_KEY);
    } catch {
      // Ignore storage error
    }
    setSimState((st) => ({ ...st, sdFiles: {} }));
  }, []);

  const handleLoadPreset = (presetId: string) => {
    setIsRunning(false);
    piezoSynth.stop();
    workerClientRef.current?.stop();
    setBoardCodes({});
    setSimState({
      ...createInitialSimulationState(),
      sdFiles: sdPersist ? { ...persistedSdFiles } : {},
    });
    setPendingWireFrom(null);
    setLastExportMessage(null);
    setBoardPresent(true);
    setActiveSection('simulator');

    if (presetId === '__blank__') {
      const pose = { xMm: 0, zMm: 0, rotationDeg: 0 };
      setProjectName(lang === 'th' ? 'โปรเจกต์อิสระใหม่' : 'Blank ESP32 Project');
      setBoardPose(pose);
      setCode(DEFAULT_FREEFORM_CODE);
      setComponents([]);
      setExtraWires([]);
      setWireRoutes({});
      setWireClips([]);
      setSelection({ kind: 'esp32' });
      setEnclosureConfig(
        clampEnclosureConfigToHardware(
          {
            ...DEFAULT_ENCLOSURE_CONFIG,
            innerWidthMm: 52,
            innerLengthMm: 74,
            offsetXMm: 0,
            offsetZMm: 0,
          },
          pose,
          true,
          [],
        ),
      );
      triggerCamera('iso');
      return;
    }

    const preset = STARTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setProjectName(lang === 'th' ? preset.titleTh : preset.titleEn);
    setBoardPose(preset.boardPose);
    setCode(preset.code);
    setComponents(preset.components);
    setExtraWires(preset.extraWires ?? []);
    setWireRoutes(preset.wireRoutes ?? {});
    setWireClips(preset.wireClips ?? []);
    setSelection(preset.components[0] ? { kind: 'comp', id: preset.components[0].id } : { kind: 'esp32' });
    setEnclosureConfig(
      clampEnclosureConfigToHardware(
        {
          ...DEFAULT_ENCLOSURE_CONFIG,
          ...preset.enclosureOverrides,
          customCutouts: [],
        },
        preset.boardPose,
        true,
        preset.components,
      ),
    );
    triggerCamera('iso');
  };

  const handleMergePreset = (presetId: string) => {
    const preset = STARTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setIsRunning(false);
    piezoSynth.stop();
    workerClientRef.current?.stop();
    setSimState(createInitialSimulationState());
    setPendingWireFrom(null);
    setLastExportMessage(null);

    const merged = mergeTemplateIntoWorkspace({
      preset,
      existingBoardPose: boardPose,
      existingBoardPresent: boardPresent,
      existingComponents: components,
      existingExtraWires: extraWires,
      existingCode: code,
    });

    setBoardPresent(true);
    setComponents(merged.components);
    setExtraWires(merged.extraWires);
    setCode(merged.code);
    setEnclosureConfig((prev) =>
      clampEnclosureConfigToHardware(prev, boardPose, true, merged.components),
    );
    setActiveSection('simulator');

    const focusId = merged.addedComponentIds[0];
    if (focusId) {
      const target: SelectionTarget = { kind: 'comp', id: focusId };
      setSelection(target);
      triggerFocus(target);
    }
    showCodeFeedback(
      lang === 'th'
        ? `เพิ่มอุปกรณ์จาก "${preset.titleTh}" เข้า Simulator หลักแล้ว`
        : `Added "${preset.titleEn}" into main Simulator`,
    );
  };

  const handleAddComponent = (type: ComponentType) => {
    const spec = COMPONENT_CATALOG[type];
    const spawn = findNonOverlappingSpawn(
      type,
      boardPose,
      boardPresent,
      components,
      enclosureActive ? enclosureConfig : null,
    );

    // Keep standalone MCU/SBC boards & breadboards cleanly unwired on spawn; assign collision-free GPIOs for active modules
    const pinMap: Record<string, string> =
      spec.category === 'mcu' || type === 'breadboard'
        ? {}
        : autoAssignComponentPinMap(type, components, extraWires);

    const newComp: PlacedComponent = {
      id: `${type}-${Date.now()}`,
      type,
      label:
        spec.category === 'mcu'
          ? `${spec.nameEn} #${components.filter((c) => c.type === type).length + 1}`
          : `${spec.nameEn.split(' ')[0]} ${components.filter((c) => c.type === type).length + 1}`,
      xMm: spawn.xMm,
      zMm: spawn.zMm,
      yMm: 0,
      rotationDeg: 0,
      rotXDeg: 0,
      rotZDeg: 0,
      pinMap,
      color: type === 'led' ? '#EF4444' : undefined,
    };

    const nextComps = [...components, newComp];
    setComponents(nextComps);
    setEnclosureConfig((prev) =>
      clampEnclosureConfigToHardware(prev, boardPose, boardPresent, nextComps),
    );
    setSelection({ kind: 'comp', id: newComp.id });
    triggerFocus({ kind: 'comp', id: newComp.id });
  };

  const handleAddCadAsset = (assetId: string) => {
    const asset = getGlbAssetById(assetId);
    if (!asset) return;
    const spawn = findNonOverlappingSpawn(
      'cad_glb',
      boardPose,
      boardPresent,
      components,
      enclosureActive ? enclosureConfig : null,
      asset.id,
    );

    const sameCount = components.filter(
      (c) => c.type === 'cad_glb' && c.cadAssetId === asset.id,
    ).length;

    const newComp: PlacedComponent = {
      id: `glb-${asset.id}-${Date.now()}`,
      type: 'cad_glb',
      cadAssetId: asset.id,
      label: `${asset.nameEn} #${sameCount + 1}`,
      xMm: spawn.xMm,
      zMm: spawn.zMm,
      yMm: 0,
      rotationDeg: 0,
      rotXDeg: 0,
      rotZDeg: 0,
      pinMap: {},
    };

    const nextComps = [...components, newComp];
    setComponents(nextComps);
    setEnclosureConfig((prev) =>
      clampEnclosureConfigToHardware(prev, boardPose, boardPresent, nextComps),
    );
    setSelection({ kind: 'comp', id: newComp.id });
    triggerFocus({ kind: 'comp', id: newComp.id });
  };

  const handleUpdateBoardPose = useCallback(
    (nextPose: BoardPose) => {
      const { halfW, halfL } = getEsp32Footprint(nextPose);
      const nextY = Math.max(0, nextPose.yMm ?? 0);
      const resolved = resolveNonOverlappingPose({
        movingId: '__esp32__',
        targetX: nextPose.xMm,
        targetZ: nextPose.zMm,
        prevX: boardPose.xMm,
        prevZ: boardPose.zMm,
        halfW,
        halfL,
        movingYMm: nextY,
        boardPose: { ...nextPose, yMm: nextY },
        boardPresent,
        components,
        enclosureConfig: enclosureActive ? enclosureConfig : null,
      });
      let clampedY = nextY;
      const otherPoses = components.map((c) => buildHardwareItemPoseFromComponent(c));
      const candidatePose: BoardPose = {
        ...nextPose,
        xMm: resolved.xMm,
        zMm: resolved.zMm,
        yMm: clampedY,
      };
      const mating = evaluatePinMatingForItem(
        buildHardwareItemPoseFromBoard(candidatePose),
        otherPoses,
      );
      if (clampedY < mating.minAllowedYMm) {
        clampedY = Number(mating.minAllowedYMm.toFixed(2));
      }
      const finalPose = { ...candidatePose, yMm: clampedY };
      setBoardPose(finalPose);
      setEnclosureConfig((prev) =>
        clampEnclosureConfigToHardware(prev, finalPose, boardPresent, components),
      );
    },
    [boardPose, boardPresent, components, enclosureActive, enclosureConfig],
  );

  const handleUpdateComponent = useCallback(
    (id: string, patch: Partial<PlacedComponent>) => {
      setComponents((prev) => {
        const current = prev.find((c) => c.id === id);
        if (!current) return prev;
        let nextX = patch.xMm ?? current.xMm;
        let nextZ = patch.zMm ?? current.zMm;
        let nextY = Math.max(0, patch.yMm !== undefined ? patch.yMm : (current.yMm ?? 0));
        const nextRot = patch.rotationDeg ?? current.rotationDeg;
        const nextRotX = patch.rotXDeg !== undefined ? patch.rotXDeg : current.rotXDeg;
        const nextRotZ = patch.rotZDeg !== undefined ? patch.rotZDeg : current.rotZDeg;
        const nextVertical =
          patch.standVertical !== undefined ? patch.standVertical : current.standVertical;

        const candidateComp: PlacedComponent = {
          ...current,
          ...patch,
          xMm: nextX,
          zMm: nextZ,
          yMm: nextY,
          rotationDeg: nextRot,
          rotXDeg: nextRotX,
          rotZDeg: nextRotZ,
          standVertical: nextVertical,
        };

        if (
          patch.xMm !== undefined ||
          patch.zMm !== undefined ||
          patch.yMm !== undefined ||
          patch.rotationDeg !== undefined ||
          patch.rotXDeg !== undefined ||
          patch.rotZDeg !== undefined ||
          patch.standVertical !== undefined
        ) {
          const { halfW, halfL } = getComponentFootprint(candidateComp);
          const resolved = resolveNonOverlappingPose({
            movingId: id,
            targetX: nextX,
            targetZ: nextZ,
            prevX: current.xMm,
            prevZ: current.zMm,
            halfW,
            halfL,
            movingYMm: nextY,
            movingComp: candidateComp,
            boardPose,
            boardPresent,
            components: prev,
            enclosureConfig:
              enclosureActive && !isPropComponent(current.type) ? enclosureConfig : null,
          });
          nextX = resolved.xMm;
          nextZ = resolved.zMm;

          if (!isPropComponent(current.type)) {
            const otherPoses = [
              ...(boardPresent ? [buildHardwareItemPoseFromBoard(boardPose)] : []),
              ...prev.filter((c) => c.id !== id).map((c) => buildHardwareItemPoseFromComponent(c)),
            ];
            const mating = evaluatePinMatingForItem(
              buildHardwareItemPoseFromComponent({
                ...candidateComp,
                xMm: nextX,
                zMm: nextZ,
                yMm: nextY,
              }),
              otherPoses,
            );
            if (nextY < mating.minAllowedYMm) {
              nextY = Number(mating.minAllowedYMm.toFixed(2));
            }
          }
        }

        const nextList = prev.map((c) =>
          c.id === id
            ? {
                ...c,
                ...patch,
                xMm: nextX,
                zMm: nextZ,
                yMm: nextY,
                rotationDeg: nextRot,
                rotXDeg: nextRotX,
                rotZDeg: nextRotZ,
                standVertical: nextVertical,
              }
            : c,
        );
        setEnclosureConfig((cfg) =>
          clampEnclosureConfigToHardware(cfg, boardPose, boardPresent, nextList),
        );
        return nextList;
      });
    },
    [boardPose, boardPresent, enclosureActive, enclosureConfig],
  );

  const handleAutoSeatHardware = useCallback(
    (movingId: string) => {
      const result = findBestPlugInPose({
        movingId,
        boardPose,
        boardPresent,
        components,
      });
      if (!result.found || !result.pose) {
        showCodeFeedback(lang === 'th' ? result.reasonTh : result.reasonEn);
        return;
      }
      if (movingId === '__esp32__') {
        const finalPose: BoardPose = {
          ...boardPose,
          xMm: result.pose.xMm,
          yMm: result.pose.yMm,
          zMm: result.pose.zMm,
          rotXDeg: result.pose.rotXDeg,
          rotationDeg: result.pose.rotationDeg,
          rotZDeg: result.pose.rotZDeg,
          standVertical: result.pose.standVertical,
        };
        setBoardPose(finalPose);
        setEnclosureConfig((prev) =>
          clampEnclosureConfigToHardware(prev, finalPose, boardPresent, components),
        );
        triggerFocus({ kind: 'esp32' });
      } else {
        setComponents((prev) => {
          const nextList = prev.map((c) =>
            c.id === movingId
              ? {
                  ...c,
                  xMm: result.pose!.xMm,
                  yMm: result.pose!.yMm,
                  zMm: result.pose!.zMm,
                  rotXDeg: result.pose!.rotXDeg,
                  rotationDeg: result.pose!.rotationDeg,
                  rotZDeg: result.pose!.rotZDeg,
                  standVertical: result.pose!.standVertical,
                }
              : c,
          );
          setEnclosureConfig((cfg) =>
            clampEnclosureConfigToHardware(cfg, boardPose, boardPresent, nextList),
          );
          return nextList;
        });
        triggerFocus({ kind: 'comp', id: movingId });
      }
      showCodeFeedback(lang === 'th' ? result.reasonTh : result.reasonEn);
    },
    [boardPose, boardPresent, components, lang, showCodeFeedback, triggerFocus],
  );

  const handleMoveComponent = useCallback(
    (id: string, xMm: number, zMm: number) => {
      handleUpdateComponent(id, { xMm, zMm });
    },
    [handleUpdateComponent],
  );

  const handleRemoveComponent = (id: string) => {
    const next = components.filter((c) => c.id !== id);
    setComponents(next);
    setBoardCodes((prev) => {
      if (!(id in prev)) return prev;
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
    const droppedIds = new Set(
      extraWires
        .filter(
          (w) =>
            (w.from.kind === 'comp' && w.from.compId === id) ||
            (w.to.kind === 'comp' && w.to.compId === id),
        )
        .map((w) => makeExtraWireId(w.id)),
    );
    setWireRoutes((prev) => {
      const copy = { ...prev };
      let changed = false;
      for (const k of Object.keys(copy)) {
        if (k.startsWith(`pinMap:${id}:`) || droppedIds.has(k)) {
          delete copy[k];
          changed = true;
        }
      }
      return changed ? copy : prev;
    });
    setExtraWires((prev) =>
      prev.filter(
        (w) =>
          !(w.from.kind === 'comp' && w.from.compId === id) &&
          !(w.to.kind === 'comp' && w.to.compId === id),
      ),
    );
    if (
      (selection?.kind === 'comp' && selection.id === id) ||
      (selection?.kind === 'wire' && selection.compId === id)
    ) {
      setSelection(null);
    }
  };

  const handleDisconnectWire = useCallback(
    (compId: string, pinKey: string) => {
      const wid = makePinMapWireId(compId, pinKey);
      setComponents((prev) => disconnectComponentWire(prev, compId, pinKey));
      setWireRoutes((prev) => {
        if (!(wid in prev)) return prev;
        const copy = { ...prev };
        delete copy[wid];
        return copy;
      });
      if (
        selection?.kind === 'wire' &&
        selection.compId === compId &&
        selection.pinKey === pinKey
      ) {
        setSelection(null);
      }
    },
    [selection],
  );

  const handleDisconnectExtraWire = useCallback(
    (wireId: string) => {
      const wid = makeExtraWireId(wireId);
      setExtraWires((prev) => disconnectExtraWire(prev, wireId));
      setWireRoutes((prev) => {
        if (!(wid in prev)) return prev;
        const copy = { ...prev };
        delete copy[wid];
        return copy;
      });
      if (selection?.kind === 'extra_wire' && selection.id === wireId) {
        setSelection(null);
      }
    },
    [selection],
  );

  const handleUpdateWireRoute = useCallback((wireId: string, spec: WireRouteSpec | null) => {
    setWireRoutes((prev) => {
      const next = { ...prev };
      if (
        !spec ||
        (spec.mode === 'auto' &&
          (!spec.waypoints || spec.waypoints.length === 0) &&
          !spec.bundleGroup &&
          spec.maxHeightMm === undefined)
      ) {
        delete next[wireId];
      } else {
        next[wireId] = spec;
      }
      return next;
    });
  }, []);

  const handleAddWireClip = useCallback(
    (xMm: number, zMm: number) => {
      const id = `clip-${Date.now().toString(36)}`;
      setWireClips((prev) => [
        ...prev,
        {
          id,
          xMm: Number(xMm.toFixed(1)),
          yMm: 0,
          zMm: Number(zMm.toFixed(1)),
          rotationDeg: 0,
          widthMm: 9,
        },
      ]);
      setClipPlaceMode(false);
      showCodeFeedback(
        lang === 'th'
          ? `วางคลิปรัดสายที่ (${xMm.toFixed(0)}, ${zMm.toFixed(0)}) แล้ว`
          : `Placed cable clip at (${xMm.toFixed(0)}, ${zMm.toFixed(0)})`,
      );
    },
    [lang, showCodeFeedback],
  );

  const handleMoveWireClip = useCallback((id: string, xMm: number, zMm: number) => {
    setWireClips((prev) =>
      prev.map((c) =>
        c.id === id ? { ...c, xMm: Number(xMm.toFixed(1)), zMm: Number(zMm.toFixed(1)) } : c,
      ),
    );
  }, []);

  const handleDeleteWireClip = useCallback((id: string) => {
    setWireClips((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const handleOrganizeWires = useCallback(
    (strategy: WireOrganizeStrategy, opts?: { addClips?: boolean; preserveCustom?: boolean }) => {
      const res = organizeCircuitWires({
        strategy,
        preserveCustom: opts?.preserveCustom ?? true,
        bundleBy: 'power_signal',
        addClips: opts?.addClips ?? false,
        boardPose,
        boardPresent,
        components,
        extraWires,
        wireRoutes,
        wireClips,
        enclosureConfig,
      });
      setWireRoutes(res.wireRoutes);
      setWireClips(res.wireClips);
      setWireOrganizerOpen(false);
      if (res.physicallySkipped.length > 0) {
        const first = res.physicallySkipped[0];
        showCodeFeedback(lang === 'th' ? first.reasonTh : first.reasonEn);
      } else {
        showCodeFeedback(
          lang === 'th'
            ? `จัดระเบียบสาย ${res.organizedCount} เส้น (${strategy}) · สูงสุด ${res.report.peakWireYmm}mm`
            : `Organized ${res.organizedCount} wire(s) [${strategy}] · peak ${res.report.peakWireYmm}mm`,
        );
      }
    },
    [
      boardPose,
      boardPresent,
      components,
      extraWires,
      wireRoutes,
      wireClips,
      enclosureConfig,
      lang,
      showCodeFeedback,
    ],
  );

  const wireFitReport = useMemo(() => {
    const resolved = resolveCircuitWirePaths({
      boardPose,
      boardPresent,
      components,
      extraWires,
      wireRoutes,
      wireClips,
      enclosureConfig,
    });
    return evaluateWireEnclosureFit(
      resolved.wires,
      enclosureConfig,
      boardPose,
      boardPresent,
      components,
    );
  }, [boardPose, boardPresent, components, extraWires, wireRoutes, wireClips, enclosureConfig]);

  const handleConnectWire = useCallback(
    (from: WireEndpoint, to: WireEndpoint) => {
      if (areWireEndpointsEqual(from, to)) {
        setPendingWireFrom(null);
        return;
      }
      const res = connectAnyWire(components, extraWires, from, to);
      setComponents(res.components);
      setExtraWires(res.extraWires);
      if (res.createdExtraWireId) {
        setSelection({ kind: 'extra_wire', id: res.createdExtraWireId });
      } else if (from.kind === 'comp') {
        setSelection({ kind: 'wire', compId: from.compId, pinKey: from.pinKey });
      } else if (to.kind === 'comp') {
        setSelection({ kind: 'wire', compId: to.compId, pinKey: to.pinKey });
      }
      setPendingWireFrom(null);
    },
    [components, extraWires],
  );

  const handleReconnectWire = useCallback(
    (
      wire: JumperWireMeta,
      draggedEnd: 'from' | 'to',
      target: WireEndpoint,
    ) => {
      if (wire.kind === 'extra') {
        setExtraWires((prev) => reconnectExtraWireEndpoint(prev, wire.wireId, draggedEnd, target));
        setSelection({ kind: 'extra_wire', id: wire.wireId });
        return;
      }

      // Direct pinMap wire
      const anchorEp: WireEndpoint =
        draggedEnd === 'from'
          ? { kind: 'comp', compId: wire.compId, pinKey: wire.pinKey }
          : { kind: 'esp32', pinLabel: wire.esp32PinLabel };
      if (areWireEndpointsEqual(anchorEp, target)) return;

      const targetComp =
        target.kind === 'comp' ? components.find((c) => c.id === target.compId) : undefined;
      const staysInPinMap =
        (draggedEnd === 'from' && target.kind === 'esp32') ||
        (draggedEnd === 'to' && target.kind === 'comp' && targetComp?.type !== 'breadboard');

      if (staysInPinMap) {
        const legacyEnd = draggedEnd === 'from' ? 'esp32' : 'comp';
        setComponents((prev) =>
          reconnectWireEndpoint(
            prev,
            { compId: wire.compId, pinKey: wire.pinKey },
            legacyEnd,
            target,
          ),
        );
        if (legacyEnd === 'esp32') {
          setSelection({ kind: 'wire', compId: wire.compId, pinKey: wire.pinKey });
        } else if (target.kind === 'comp') {
          setSelection({ kind: 'wire', compId: target.compId, pinKey: target.pinKey });
        }
      } else {
        // Convert seamlessly into a point-to-point extraWire (e.g. plugged into Breadboard or another component)
        const detached = disconnectComponentWire(components, wire.compId, wire.pinKey);
        const res = connectAnyWire(detached, extraWires, anchorEp, target);
        setComponents(res.components);
        setExtraWires(res.extraWires);
        if (res.createdExtraWireId) {
          setSelection({ kind: 'extra_wire', id: res.createdExtraWireId });
        }
      }
    },
    [components, extraWires],
  );

  const handleWirePinPick = useCallback(
    (endpoint: WireEndpoint) => {
      if (!pendingWireFrom) {
        setPendingWireFrom(endpoint);
        return;
      }
      if (areWireEndpointsEqual(pendingWireFrom, endpoint)) {
        setPendingWireFrom(null);
        return;
      }
      handleConnectWire(pendingWireFrom, endpoint);
    },
    [pendingWireFrom, handleConnectWire],
  );

  const handleToggleButton3D = useCallback((componentId: string, pressed: boolean) => {
    setEnvInputs((prev) => ({
      ...prev,
      buttonStates: { ...prev.buttonStates, [componentId]: pressed },
    }));
  }, []);

  const handleEnclosureBuilt = useCallback(
    (built: BuiltEnclosureGeometries, metrics: EnclosureMetrics) => {
      builtEnclosureRef.current = built;
      setEnclosureMetrics(metrics);
    },
    [],
  );

  const handleUpdateEnclosureConfig = useCallback(
    (patch: Partial<EnclosureConfig>) => {
      setEnclosureConfig((prev) =>
        clampEnclosureConfigToHardware({ ...prev, ...patch }, boardPose, boardPresent, components),
      );
    },
    [boardPose, boardPresent, components],
  );

  const handleExportStl = (part: 'base' | 'lid' | 'mounts' | 'plate') => {
    const built = builtEnclosureRef.current;
    if (!built) return;

    const slug = 'esp32-custom-case';
    const lidFlipMatrix = new THREE.Matrix4()
      .makeTranslation(0, enclosureConfig.lidThicknessMm, 0)
      .multiply(new THREE.Matrix4().makeRotationX(Math.PI));

    const hasMounts = (built.mountsGeometry.getAttribute('position')?.count ?? 0) > 0;
    const hasLid =
      enclosureConfig.style !== 'open_frame' &&
      enclosureConfig.lidStyle !== 'none' &&
      (built.lidGeometry.getAttribute('position')?.count ?? 0) > 0;

    if (part === 'base') {
      const parts = hasMounts
        ? [{ geometry: built.baseGeometry }, { geometry: built.mountsGeometry }]
        : [{ geometry: built.baseGeometry }];
      const bytes = exportPartsToBinaryStl(parts);
      triggerStlDownload(bytes, `${slug}-base-with-mounts.stl`);
      setLastExportMessage(
        `${slug}-base-with-mounts.stl (${Math.round(bytes.byteLength / 1024)} KB)`,
      );
    } else if (part === 'mounts') {
      if (!hasMounts) return;
      const bytes = exportPartsToBinaryStl([{ geometry: built.mountsGeometry }]);
      triggerStlDownload(bytes, `${slug}-mounts-brackets.stl`);
      setLastExportMessage(
        `${slug}-mounts-brackets.stl (${Math.round(bytes.byteLength / 1024)} KB)`,
      );
    } else if (part === 'lid') {
      if (!hasLid) return;
      const bytes = exportPartsToBinaryStl([
        { geometry: built.lidGeometry, matrix: lidFlipMatrix },
      ]);
      triggerStlDownload(bytes, `${slug}-lid.stl`);
      setLastExportMessage(`${slug}-lid.stl (${Math.round(bytes.byteLength / 1024)} KB)`);
    } else {
      const gap = 14;
      const shiftX = hasLid ? built.bounds.outerWidthMm / 2 + gap / 2 : 0;
      const baseMatrix = new THREE.Matrix4().makeTranslation(-shiftX, 0, 0);
      const plateParts = [{ geometry: built.baseGeometry, matrix: baseMatrix }];
      if (hasMounts) {
        plateParts.push({ geometry: built.mountsGeometry, matrix: baseMatrix });
      }
      if (hasLid) {
        const plateLidMatrix = new THREE.Matrix4()
          .makeTranslation(shiftX, enclosureConfig.lidThicknessMm, 0)
          .multiply(new THREE.Matrix4().makeRotationX(Math.PI));
        plateParts.push({ geometry: built.lidGeometry, matrix: plateLidMatrix });
      }
      const bytes = exportPartsToBinaryStl(plateParts);
      triggerStlDownload(bytes, `${slug}-print-plate.stl`);
      setLastExportMessage(
        `${slug}-print-plate.stl (${Math.round(bytes.byteLength / 1024)} KB)`,
      );
    }
  };

  const handleSaveJson = () => {
    const payload = JSON.stringify(
      {
        projectName,
        boardPresent,
        boardPose,
        code,
        boardCodes,
        components,
        extraWires,
        wireRoutes,
        wireClips,
        enclosureConfig,
        envInputs,
      },
      null,
      2,
    );
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `esp32-studio-project.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleLoadJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (parsed.code && Array.isArray(parsed.components)) {
          setIsRunning(false);
          piezoSynth.stop();
          workerClientRef.current?.stop();
          setSimState({
            ...createInitialSimulationState(),
            sdFiles: sdPersist ? { ...persistedSdFiles } : {},
          });
          const nextPresent = parsed.boardPresent !== false;
          const nextPose = parsed.boardPose ?? boardPose;
          setBoardPresent(nextPresent);
          if (parsed.projectName) setProjectName(parsed.projectName);
          if (parsed.boardPose) setBoardPose(parsed.boardPose);
          setCode(parsed.code);
          setBoardCodes(parsed.boardCodes && typeof parsed.boardCodes === 'object' ? parsed.boardCodes : {});
          setComponents(parsed.components);
          setExtraWires(Array.isArray(parsed.extraWires) ? parsed.extraWires : []);
          setWireRoutes(
            parsed.wireRoutes && typeof parsed.wireRoutes === 'object' ? parsed.wireRoutes : {},
          );
          setWireClips(Array.isArray(parsed.wireClips) ? parsed.wireClips : []);
          if (parsed.envInputs && typeof parsed.envInputs === 'object') {
            setEnvInputs((prev) => ({ ...prev, ...parsed.envInputs }));
          }
          if (parsed.enclosureConfig) {
            setEnclosureConfig((prev) =>
              clampEnclosureConfigToHardware(
                { ...prev, ...parsed.enclosureConfig },
                nextPose,
                nextPresent,
                parsed.components,
              ),
            );
          }
        }
      } catch {
        // Ignore invalid JSON
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const applyLoadedProjectData = useCallback(
    (proj: {
      title: string;
      boardPresent: boolean;
      boardPose: BoardPose;
      code: string;
      boardCodes?: Record<string, string>;
      components: PlacedComponent[];
      extraWires?: WireConnection[];
      wireRoutes?: Record<string, WireRouteSpec>;
      wireClips?: WireClipAnchor[];
      enclosureConfig?: Partial<EnclosureConfig>;
    }) => {
      setIsRunning(false);
      piezoSynth.stop();
      workerClientRef.current?.stop();
      setSimState({
        ...createInitialSimulationState(),
        sdFiles: sdPersistRef.current ? { ...persistedSdFiles } : {},
      });
      setPendingWireFrom(null);
      setLastExportMessage(null);
      setProjectName(proj.title);
      setBoardPresent(proj.boardPresent);
      setBoardPose(proj.boardPose);
      setCode(proj.code);
      setBoardCodes(proj.boardCodes ?? {});
      setComponents(proj.components);
      setExtraWires(proj.extraWires ?? []);
      setWireRoutes(proj.wireRoutes ?? {});
      setWireClips(proj.wireClips ?? []);
      setSelection(
        proj.components[0]
          ? { kind: 'comp', id: proj.components[0].id }
          : { kind: 'esp32' },
      );
      if (proj.enclosureConfig && typeof proj.enclosureConfig === 'object') {
        setEnclosureConfig((prev) =>
          clampEnclosureConfigToHardware(
            { ...prev, ...proj.enclosureConfig },
            proj.boardPose,
            proj.boardPresent,
            proj.components,
          ),
        );
      }
      setActiveSection('simulator');
      setCameraPresetTrigger((prev) => ({ preset: 'iso', seq: (prev?.seq ?? 0) + 1 }));
    },
    [persistedSdFiles],
  );

  const handleLoadCloudProject = useCallback(
    (proj: CloudProjectRecord) => {
      const isMine = Boolean(cloudUser && proj.ownerId === cloudUser.uid);
      setActiveLocalWorkId(null);
      setActiveCloudProjectId(isMine ? proj.id : null);
      setViewedPublicProject(
        isMine ? null : { id: proj.id, title: proj.title, ownerName: proj.ownerName },
      );
      setRemixProvenance(
        isMine && proj.remixedFromId && proj.remixedFromTitle
          ? { remixedFromId: proj.remixedFromId, remixedFromTitle: proj.remixedFromTitle }
          : null,
      );
      applyLoadedProjectData(proj);
    },
    [cloudUser, applyLoadedProjectData],
  );

  const handleOpenWork = useCallback(
    (work: WorkItem) => {
      if (work.source === 'local') {
        setActiveCloudProjectId(null);
        setActiveLocalWorkId(work.id);
        setViewedPublicProject(null);
        setRemixProvenance(
          work.remixedFromId && work.remixedFromTitle
            ? { remixedFromId: work.remixedFromId, remixedFromTitle: work.remixedFromTitle }
            : null,
        );
        applyLoadedProjectData(work);
      } else {
        handleLoadCloudProject(work);
      }
    },
    [applyLoadedProjectData, handleLoadCloudProject],
  );

  const handleRemixWork = useCallback(
    (work: WorkItem) => {
      const remixTitle = /\(Remix\)$/i.test(work.title.trim())
        ? work.title.trim()
        : `${work.title.trim()} (Remix)`;
      setActiveCloudProjectId(null);
      setActiveLocalWorkId(null);
      setViewedPublicProject(null);
      setRemixProvenance({ remixedFromId: work.id, remixedFromTitle: work.title });
      applyLoadedProjectData({
        ...work,
        title: remixTitle,
      });
      showCodeFeedback(
        lang === 'th'
          ? `Remix จาก "${work.title}" เรียบร้อย — แก้ไขแล้วบันทึกเป็นงานของคุณได้ทันที`
          : `Remixed "${work.title}" — customize and save to your Work`,
      );
    },
    [applyLoadedProjectData, lang, showCodeFeedback],
  );

  const handleAddWorkToSimulator = useCallback(
    (work: WorkItem) => {
      setIsRunning(false);
      piezoSynth.stop();
      workerClientRef.current?.stop();
      setSimState(createInitialSimulationState());
      setPendingWireFrom(null);
      setLastExportMessage(null);

      const merged = mergeWorkIntoWorkspace({
        work,
        existingBoardPose: boardPose,
        existingBoardPresent: boardPresent,
        existingComponents: components,
        existingExtraWires: extraWires,
        existingCode: code,
      });

      setBoardPresent(true);
      setComponents(merged.components);
      setExtraWires(merged.extraWires);
      setCode(merged.code);
      setEnclosureConfig((prev) =>
        clampEnclosureConfigToHardware(prev, boardPose, true, merged.components),
      );
      setActiveSection('simulator');

      const focusId = merged.addedComponentIds[0];
      if (focusId) {
        const target: SelectionTarget = { kind: 'comp', id: focusId };
        setSelection(target);
        triggerFocus(target);
      }
      showCodeFeedback(
        lang === 'th'
          ? `รวมวงจรจาก "${work.title}" เข้า Simulator หลักแล้ว`
          : `Merged "${work.title}" into main Simulator`,
      );
    },
    [boardPose, boardPresent, components, extraWires, code, lang, triggerFocus, showCodeFeedback],
  );

  const handleRemixCurrentPublic = useCallback(() => {
    if (!viewedPublicProject) return;
    setProjectName((prev) =>
      /\(Remix\)$/i.test(prev.trim()) ? prev.trim() : `${prev.trim()} (Remix)`,
    );
    setActiveCloudProjectId(null);
    setActiveLocalWorkId(null);
    setRemixProvenance({
      remixedFromId: viewedPublicProject.id,
      remixedFromTitle: viewedPublicProject.title,
    });
    setViewedPublicProject(null);
    showCodeFeedback(
      lang === 'th'
        ? 'สร้างเป็น Remix ของคุณแล้ว กดบันทึกในหน้า Work ได้เลย'
        : 'Converted to your Remix — save in Work tab when ready',
    );
  }, [viewedPublicProject, lang, showCodeFeedback]);

  const handleRestoreCloudSnapshot = useCallback(
    (snap: CloudSnapshotRecord) => {
      setIsRunning(false);
      piezoSynth.stop();
      workerClientRef.current?.stop();
      setSimState({
        ...createInitialSimulationState(),
        sdFiles: sdPersistRef.current ? { ...persistedSdFiles } : {},
      });
      const nextPresent = snap.boardPresent !== undefined ? snap.boardPresent : boardPresent;
      const nextPose = snap.boardPose ?? boardPose;
      setBoardPresent(nextPresent);
      if (snap.boardPose) setBoardPose(snap.boardPose);
      setCode(snap.code);
      if (snap.boardCodes && typeof snap.boardCodes === 'object') {
        setBoardCodes(snap.boardCodes);
      }
      setComponents(snap.components);
      setExtraWires(snap.extraWires ?? []);
      setWireRoutes({});
      setWireClips([]);
      if (snap.enclosureConfig && typeof snap.enclosureConfig === 'object') {
        setEnclosureConfig((prev) =>
          clampEnclosureConfigToHardware(
            { ...prev, ...snap.enclosureConfig },
            nextPose,
            nextPresent,
            snap.components,
          ),
        );
      }
      setActiveSection('simulator');
    },
    [persistedSdFiles, boardPresent, boardPose],
  );

  const handleSendSerial = useCallback((text: string) => {
    workerClientRef.current?.sendSerial(text);
    for (const session of serialSessionsRef.current.values()) {
      void session.sendLine(text);
    }
  }, []);

  // Forward 3D virtual environment sensor changes to physically linked boards (throttled)
  useEffect(() => {
    if (hardwareLinks.length === 0) return;
    const activeSensorTargets = hardwareLinks.filter((l) => l.sync3dSensorsToBoard);
    if (activeSensorTargets.length === 0) return;
    const timer = window.setTimeout(() => {
      const cmd = encodeEnvToHardwareCommand(effectiveEnvInputs);
      for (const link of activeSensorTargets) {
        const session = serialSessionsRef.current.get(link.sceneBoardId);
        if (session) {
          void session.sendLine(cmd);
        }
      }
    }, 180);
    return () => window.clearTimeout(timer);
  }, [effectiveEnvInputs, hardwareLinks]);

  // Clean up any open physical Web Serial ports on unmount
  useEffect(() => {
    const sessions = serialSessionsRef.current;
    return () => {
      for (const session of sessions.values()) {
        void session.close();
      }
      sessions.clear();
    };
  }, []);

  const handleLinkHardwareBoard = useCallback(
    (link: BoardLinkRecord, serialSession: LiveSerialSession | null) => {
      const prevSession = serialSessionsRef.current.get(link.sceneBoardId);
      if (prevSession && prevSession !== serialSession) {
        void prevSession.close();
      }
      if (serialSession) {
        serialSessionsRef.current.set(link.sceneBoardId, serialSession);
      }
      setHardwareLinks((prev) => [
        ...prev.filter((item) => item.sceneBoardId !== link.sceneBoardId),
        link,
      ]);
      // Hardware Conflict Guard: stop software emulation on main board when physical twin takes over
      if (link.sceneBoardId === 'main' && isRunning) {
        setIsRunning(false);
        workerClientRef.current?.stop();
        piezoSynth.stop();
      }
      setFocusedBoardTrigger((prev) => ({
        boardId: link.sceneBoardId,
        seq: (prev?.seq ?? 0) + 1,
      }));
      showCodeFeedback(
        lang === 'th'
          ? `เชื่อมบอร์ดจริง ${link.sceneBoardId} (${link.sceneModelId}) สำเร็จ`
          : `Linked real board ${link.sceneBoardId} (${link.sceneModelId})`,
      );
    },
    [isRunning, lang, showCodeFeedback],
  );

  const handleUnlinkHardwareBoard = useCallback(
    (sceneBoardId: string) => {
      const session = serialSessionsRef.current.get(sceneBoardId);
      if (session) {
        void session.close();
        serialSessionsRef.current.delete(sceneBoardId);
      }
      setHardwareLinks((prev) => prev.filter((item) => item.sceneBoardId !== sceneBoardId));
      showCodeFeedback(
        lang === 'th' ? 'ยกเลิกการเชื่อมบอร์ดจริงแล้ว' : 'Unlinked physical hardware board',
      );
    },
    [lang, showCodeFeedback],
  );

  const handleUpdateHardwareLinkSettings = useCallback(
    (
      sceneBoardId: string,
      patch: Partial<Pick<BoardLinkRecord, 'syncBoardTo3d' | 'sync3dSensorsToBoard'>>,
    ) => {
      setHardwareLinks((prev) =>
        prev.map((item) => (item.sceneBoardId === sceneBoardId ? { ...item, ...patch } : item)),
      );
    },
    [],
  );

  const hardwareLinksRef = useRef<BoardLinkRecord[]>(hardwareLinks);
  useEffect(() => {
    hardwareLinksRef.current = hardwareLinks;
  }, [hardwareLinks]);

  const handleIncomingTwinFrame = useCallback(
    (sceneBoardId: string, boardLabel: string, frame: HardwareTwinFrame) => {
      const link = hardwareLinksRef.current.find((l) => l.sceneBoardId === sceneBoardId);
      setHardwareLinks((prev) =>
        prev.map((item) =>
          item.sceneBoardId === sceneBoardId
            ? { ...item, frameCount: item.frameCount + 1, lastFrameAt: Date.now() }
            : item,
        ),
      );
      if (link && !link.syncBoardTo3d) return;
      setSimState((prev) => {
        const next = applyTwinFrameToSimulationState(prev, frame, sceneBoardId, boardLabel);
        simLiveStore.pushState(next, true);
        return next;
      });
    },
    [simLiveStore],
  );

  const handleFocusBoardCode = useCallback((sceneBoardId: string) => {
    setActiveSection('simulator');
    setFocusedBoardTrigger((prev) => ({
      boardId: sceneBoardId,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, []);

  const handleInsertTwinShim = useCallback(
    (sceneBoardId: string, shimCode: string) => {
      const mergeShim = (existing: string) => {
        if (existing.includes('studioTwinBegin')) return existing;
        return `${shimCode.trim()}\n\n${existing}`;
      };
      if (sceneBoardId === 'main') {
        setCode((prev) => mergeShim(prev));
      } else {
        setBoardCodes((prev) => ({
          ...prev,
          [sceneBoardId]: mergeShim(prev[sceneBoardId] ?? ''),
        }));
      }
      setActiveSection('simulator');
      setFocusedBoardTrigger((prev) => ({
        boardId: sceneBoardId,
        seq: (prev?.seq ?? 0) + 1,
      }));
      showCodeFeedback(
        lang === 'th'
          ? 'แทรกโค้ด 3D Digital Twin Shim ลงในบอร์ดที่เลือกแล้ว'
          : 'Inserted 3D Digital Twin Shim into selected board sketch',
      );
    },
    [lang, showCodeFeedback],
  );

  // Latest workspace snapshot ref so MCP tools & long-poll worker never read stale closures
  const latestWorkspaceRef = useRef<StudioWorkspaceSnapshot>({
    projectName,
    boardPresent,
    boardPose,
    code,
    boardCodes,
    components,
    extraWires,
    wireRoutes,
    wireClips,
    enclosureConfig,
    showEnclosureInSim,
    enclosureMetrics,
    engineMode,
    envInputs: effectiveEnvInputs,
    simState,
    hardwareLinks,
  });
  useEffect(() => {
    latestWorkspaceRef.current = {
      projectName,
      boardPresent,
      boardPose,
      code,
      boardCodes,
      components,
      extraWires,
      wireRoutes,
      wireClips,
      enclosureConfig,
      showEnclosureInSim,
      enclosureMetrics,
      engineMode,
      envInputs: effectiveEnvInputs,
      simState,
      hardwareLinks,
    };
  }, [
    projectName,
    boardPresent,
    boardPose,
    code,
    boardCodes,
    components,
    extraWires,
    wireRoutes,
    wireClips,
    enclosureConfig,
    showEnclosureInSim,
    enclosureMetrics,
    engineMode,
    effectiveEnvInputs,
    simState,
    hardwareLinks,
  ]);

  const applyStudioSnapshot = useCallback((snap: StudioWorkspaceSnapshot) => {
    setProjectName(snap.projectName);
    setBoardPresent(snap.boardPresent);
    setBoardPose(snap.boardPose);
    setCode(snap.code);
    setBoardCodes(snap.boardCodes);
    setComponents(snap.components);
    setExtraWires(snap.extraWires);
    setWireRoutes(snap.wireRoutes ?? {});
    setWireClips(snap.wireClips ?? []);
    setEnclosureConfig(snap.enclosureConfig);
    setShowEnclosureInSim(snap.showEnclosureInSim);
    setEngineMode(snap.engineMode);
    setEnvInputs(snap.envInputs);
    latestWorkspaceRef.current = snap;
  }, []);

  const triggerCamera = useCallback((preset: CameraPreset) => {
    setCameraPresetTrigger((prev) => ({ preset, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleRunMcpTool = useCallback(
    async (
      toolName: string,
      args: Record<string, unknown>,
      source: 'external_mcp' | 'studio_bench' = 'studio_bench',
    ): Promise<StudioCommandResult> => {
      const beforeSnap = latestWorkspaceRef.current;
      const result = await executeStudioCommand(beforeSnap, toolName, args, {
        syncWorkspaceSnapshot: async (snap) => {
          applyStudioSnapshot(snap);
          await new Promise((r) => window.setTimeout(r, 35));
        },
        captureViewport: async (cameraPreset?: string) => {
          if (!captureViewportRef.current) {
            setActiveSection('simulator');
            for (let attempt = 0; attempt < 20; attempt += 1) {
              await new Promise((r) => window.setTimeout(r, 80));
              if (captureViewportRef.current) break;
            }
          }
          const validPreset =
            cameraPreset &&
            ['iso', 'top', 'front', 'side', 'enclosure', 'print_bed'].includes(cameraPreset)
              ? (cameraPreset as CameraPreset)
              : undefined;
          await new Promise((r) => window.setTimeout(r, 40));
          return captureViewportRef.current?.(validPreset) ?? null;
        },
        controlSimulation: async (action, snap) => {
          if (action === 'start') {
            if (snap) {
              applyStudioSnapshot(snap);
              const client = workerClientRef.current;
              if (client && snap.engineMode !== 'cpp_gcc_hal') {
                setIsRunning(true);
                const optimisticRunning: SimulationState = {
                  ...simLiveStore.getState(),
                  engineMode: snap.engineMode,
                  running: true,
                  error: null,
                };
                simLiveStore.pushState(optimisticRunning, true);
                setSimState(optimisticRunning);
                client.start({
                  mode: snap.engineMode,
                  code: snap.code,
                  components: snap.components,
                  extraWires: snap.extraWires,
                  envInputs: snap.envInputs,
                  boardPresent: snap.boardPresent,
                  boardPose: snap.boardPose,
                  initialSdFiles: sdPersist ? persistedSdFiles : {},
                  boardCodes: snap.boardCodes,
                });
                return simLiveStore.getState();
              }
            }
            await handleRunSimulation();
            const curLive = simLiveStore.getState();
            return { ...curLive, running: true };
          }
          if (action === 'stop') {
            handleStopSimulation();
            const stopped: SimulationState = { ...simLiveStore.getState(), running: false };
            simLiveStore.pushState(stopped, true);
            setSimState(stopped);
            return stopped;
          }
          handleResetSimulation();
          const resetState: SimulationState = {
            ...createInitialSimulationState(),
            engineMode: snap?.engineMode ?? engineMode,
            running: false,
            sdFiles: sdPersist ? { ...persistedSdFiles } : {},
          };
          simLiveStore.pushState(resetState, true);
          setSimState(resetState);
          return resetState;
        },
        readLiveSimState: () => simLiveStore.getState(),
      });

      const hasUndoCheckpoint = Boolean(result.mutated && result.nextSnapshot);
      if (hasUndoCheckpoint && result.nextSnapshot) {
        setMcpUndoStack((prev) => [...prev.slice(-14), beforeSnap]);
        applyStudioSnapshot(result.nextSnapshot);
      }

      setMcpActionLogs((prev) => [
        ...prev.slice(-49),
        {
          id: `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          source,
          toolName,
          ok: result.ok,
          mutated: result.mutated,
          summary: result.summary,
          hasUndoCheckpoint,
        },
      ]);

      return result;
    },
    [
      applyStudioSnapshot,
      engineMode,
      handleResetSimulation,
      handleRunSimulation,
      handleStopSimulation,
      persistedSdFiles,
      sdPersist,
      simLiveStore,
    ],
  );

  const handleUndoLastAiStep = useCallback(() => {
    setMcpUndoStack((prev) => {
      if (prev.length === 0) return prev;
      const target = prev[prev.length - 1];
      applyStudioSnapshot(target);
      showCodeFeedback(
        lang === 'th'
          ? 'ย้อนกลับ Checkpoint ก่อนการเปลี่ยนแปลงของ AI แล้ว'
          : 'Restored workspace checkpoint before last AI mutation',
      );
      return prev.slice(0, -1);
    });
  }, [applyStudioSnapshot, lang, showCodeFeedback]);

  const MCP_BRIDGE_DISABLED_KEY = 'esp32_mcp_bridge_disabled';

  const handleStartMcpBridge = useCallback(async () => {
    try {
      window.localStorage.removeItem(MCP_BRIDGE_DISABLED_KEY);
    } catch {
      // Ignore storage restrictions
    }
    setMcpBridgeState((prev) => ({ ...prev, connecting: true, error: null, staticModeOnly: false }));
    try {
      const currentUser = cloudUserRef.current;
      const firebaseIdToken = currentUser ? await currentUser.getIdToken().catch(() => null) : null;
      const res = await fetch('/api/mcp/bridge', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'start',
          projectName: latestWorkspaceRef.current.projectName || 'ESP32 Studio',
          ...(firebaseIdToken ? { firebaseIdToken } : {}),
        }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(
          res.status === 404
            ? 'MCP bridge API unavailable (404 static-only deployment).'
            : `Bridge start failed (${res.status}): ${text.slice(0, 120)}`,
        );
      }
      const data = (await res.json()) as {
        ok?: boolean;
        sessionId?: string;
        sessionToken?: string;
        token?: string;
        error?: string;
      };
      const issuedToken = data.sessionToken ?? data.token;
      if (!data.ok || !issuedToken || !data.sessionId) {
        throw new Error(data.error || 'Invalid MCP bridge response');
      }
      mcpTokenRef.current = issuedToken;
      setMcpBridgeState({
        connected: true,
        connecting: false,
        sessionId: data.sessionId,
        sessionToken: issuedToken,
        error: null,
        staticModeOnly: false,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setMcpBridgeState((prev) => ({
        ...prev,
        connected: false,
        connecting: false,
        sessionId: null,
        sessionToken: null,
        error: msg,
        staticModeOnly: msg.includes('404') || msg.includes('static'),
      }));
    }
  }, []);

  const fetchPermanentStudioKey = useCallback(async () => {
    const currentUser = cloudUserRef.current;
    if (!currentUser) {
      setStudioKeyState({ key: null, keyEpoch: null, loading: false, rotating: false, error: null });
      return;
    }
    setStudioKeyState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch('/api/mcp/studio-key', {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (!res.ok) {
        if (res.status === 404) {
          setStudioKeyState({ key: null, keyEpoch: null, loading: false, rotating: false, error: null });
          return;
        }
        const errData = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errData?.error || `Failed to load Permanent Studio Key (${res.status})`);
      }
      const data = (await res.json()) as { key?: string; keyEpoch?: number };
      setStudioKeyState({
        key: data.key ?? null,
        keyEpoch: typeof data.keyEpoch === 'number' ? data.keyEpoch : 1,
        loading: false,
        rotating: false,
        error: null,
      });
    } catch (err) {
      setStudioKeyState((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, []);

  const handleRotateStudioKey = useCallback(async () => {
    const currentUser = cloudUserRef.current;
    if (!currentUser) return;
    setStudioKeyState((prev) => ({ ...prev, rotating: true, error: null }));
    try {
      const idToken = await currentUser.getIdToken();
      const res = await fetch('/api/mcp/studio-key', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ action: 'rotate' }),
      });
      if (!res.ok) {
        const errData = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(errData?.error || `Failed to rotate Permanent Studio Key (${res.status})`);
      }
      const data = (await res.json()) as { key?: string; keyEpoch?: number };
      setStudioKeyState({
        key: data.key ?? null,
        keyEpoch: typeof data.keyEpoch === 'number' ? data.keyEpoch : 1,
        loading: false,
        rotating: false,
        error: null,
      });
    } catch (err) {
      setStudioKeyState((prev) => ({
        ...prev,
        rotating: false,
        error: err instanceof Error ? err.message : String(err),
      }));
    }
  }, []);

  const handleStopMcpBridge = useCallback(async () => {
    try {
      window.localStorage.setItem(MCP_BRIDGE_DISABLED_KEY, '1');
    } catch {
      // Ignore storage restrictions
    }
    const token = mcpTokenRef.current;
    mcpTokenRef.current = null;
    setMcpBridgeState((prev) => ({
      ...prev,
      connected: false,
      connecting: false,
      sessionId: null,
      sessionToken: null,
      error: null,
    }));
    try {
      await fetch('/api/mcp/bridge', {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    } catch {
      // Ignore network errors on close
    }
  }, []);

  // Auto-start / auto-register latest active tab on page load and whenever Firebase sign-in changes.
  // Signed-in users bind the active tab to their uid (Permanent Studio Key); guests use the HttpOnly cookie.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    void fetchPermanentStudioKey();
    let disabledByUser = false;
    try {
      disabledByUser = window.localStorage.getItem(MCP_BRIDGE_DISABLED_KEY) === '1';
    } catch {
      disabledByUser = false;
    }
    if (disabledByUser) return;
    let cancelled = false;
    const timerId = window.setTimeout(() => {
      if (!cancelled) {
        void handleStartMcpBridge();
      }
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
    };
  }, [cloudUser?.uid, fetchPermanentStudioKey, handleStartMcpBridge]);

  // Background long-poll worker receiving external MCP tool calls while bridge is active
  const runMcpToolRef = useRef(handleRunMcpTool);
  useEffect(() => {
    runMcpToolRef.current = handleRunMcpTool;
  }, [handleRunMcpTool]);

  useEffect(() => {
    if (!mcpBridgeState.connected || !mcpBridgeState.sessionToken) return;
    const activeToken = mcpBridgeState.sessionToken;
    const abortCtrl = new AbortController();
    let cancelled = false;

    const pollLoop = async () => {
      while (!cancelled && mcpTokenRef.current === activeToken) {
        try {
          const res = await fetch('/api/mcp/bridge?waitMs=12000', {
            method: 'GET',
            credentials: 'same-origin',
            headers: { Authorization: `Bearer ${activeToken}` },
            signal: abortCtrl.signal,
          });
          if (res.status === 401) {
            if (!cancelled) {
              mcpTokenRef.current = null;
              let disabledByUser = false;
              try {
                disabledByUser = window.localStorage.getItem(MCP_BRIDGE_DISABLED_KEY) === '1';
              } catch {
                disabledByUser = false;
              }
              if (!disabledByUser) {
                await new Promise((r) => window.setTimeout(r, 800));
                if (!cancelled) {
                  void handleStartMcpBridge();
                }
              } else {
                setMcpBridgeState((prev) => ({
                  ...prev,
                  connected: false,
                  sessionId: null,
                  sessionToken: null,
                  error: 'MCP bridge session expired.',
                }));
              }
            }
            break;
          }
          if (!res.ok) {
            await new Promise((r) => window.setTimeout(r, 1500));
            continue;
          }
          const payload = (await res.json()) as {
            command?: {
              commandId: string;
              toolName: string;
              args: Record<string, unknown>;
            } | null;
          };
          if (payload.command && !cancelled) {
            const cmdResult = await runMcpToolRef.current(
              payload.command.toolName,
              payload.command.args ?? {},
              'external_mcp',
            );
            await fetch('/api/mcp/bridge', {
              method: 'POST',
              credentials: 'same-origin',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${activeToken}`,
              },
              body: JSON.stringify({
                action: 'result',
                commandId: payload.command.commandId,
                result: {
                  ok: cmdResult.ok,
                  toolName: cmdResult.toolName,
                  mutated: cmdResult.mutated,
                  summary: cmdResult.summary,
                  data: cmdResult.data,
                  error: cmdResult.error,
                },
              }),
              signal: abortCtrl.signal,
            });
          }
        } catch (err) {
          if (cancelled || (err instanceof Error && err.name === 'AbortError')) break;
          await new Promise((r) => window.setTimeout(r, 1200));
        }
      }
    };

    void pollLoop();
    return () => {
      cancelled = true;
      abortCtrl.abort();
    };
  }, [handleStartMcpBridge, mcpBridgeState.connected, mcpBridgeState.sessionToken]);

  // Load shared public/owned cloud project when URL includes ?project=<id>
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const sharedId = params.get('project');
    if (!sharedId) return;
    let active = true;
    void getCloudProjectById(sharedId)
      .then((proj) => {
        if (active && proj) {
          handleLoadCloudProject(proj);
        }
      })
      .catch(() => {
        // Ignore private/missing shared link errors gracefully
      });
    return () => {
      active = false;
    };
  }, [handleLoadCloudProject]);

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#F2E8DA] text-[#1C1917] overflow-x-hidden">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-8 px-5 lg:px-7 py-3.5 border-b border-[#D6C6AF] bg-[#F2E8DA] shrink-0">
        {/* Zone 1: Brand Wordmark */}
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            if (onBackToHome) {
              onBackToHome();
            } else {
              setActiveSection('simulator');
            }
          }}
          title={onBackToHome ? (lang === 'th' ? 'กลับไปหน้าแรก' : 'Back to Home') : 'ESP32 Studio'}
          className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-stone-900 whitespace-nowrap shrink-0"
        >
          <Cpu className="w-5 h-5 text-[#EA580C]" />
          <span className="font-display">ESP32 Studio</span>
        </a>

        {/* Zone 2: Single-line Workspace Tabs */}
        <nav aria-label="Workspace Sections" className="hidden md:flex items-center gap-4 lg:gap-6">
          {(
            [
              { id: 'work', label: t.navWork },
              { id: 'simulator', label: t.navSimulator },
              { id: 'components', label: t.navComponents },
              { id: 'enclosure', label: t.navEnclosure },
              { id: 'pinout', label: t.navPinout },
              { id: 'templates', label: t.navTemplates },
            ] as const
          ).map((item) => {
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-tab-${item.id}`}
                onClick={() => setActiveSection(item.id)}
                className={`py-1 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'border-[#EA580C] text-stone-900 font-semibold'
                    : 'border-transparent text-stone-600 hover:text-stone-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: 1 Primary CTA Action */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => {
              if (activeSection !== 'enclosure') {
                setActiveSection('enclosure');
              } else {
                handleExportStl('plate');
              }
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#EA580C] hover:bg-[#C2410C] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{t.exportStlCta}</span>
          </button>
        </div>
      </header>

      {/* Mobile Navigation Tabs */}
      <div className="flex md:hidden items-center gap-1 px-3 py-2 border-b border-[#D6C6AF] bg-[#EAE0D0] overflow-x-auto shrink-0">
        {(
          [
            { id: 'work', label: t.navWork },
            { id: 'simulator', label: t.navSimulator },
            { id: 'components', label: t.navComponents },
            { id: 'enclosure', label: t.navEnclosure },
            { id: 'pinout', label: t.navPinout },
            { id: 'templates', label: t.navTemplates },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            data-testid={`mobile-nav-tab-${item.id}`}
            onClick={() => setActiveSection(item.id)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
              activeSection === item.id
                ? 'bg-[#FAF3E6] text-stone-900 font-semibold shadow-sm'
                : 'text-stone-700'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Main Open Freeform Creative Workbench OR Dedicated Templates / Work Gallery */}
      <main className="flex-1 flex flex-col lg:flex-row min-h-0">
        {activeSection === 'templates' ? (
          <TemplateLibraryView
            lang={lang}
            t={t}
            currentPartCount={components.length}
            onCreateFromTemplate={handleLoadPreset}
            onAddToSimulator={handleMergePreset}
            onBackToSimulator={() => setActiveSection('simulator')}
          />
        ) : activeSection === 'work' ? (
          <WorkLibraryView
            lang={lang}
            t={t}
            projectName={projectName}
            boardPresent={boardPresent}
            boardPose={boardPose}
            code={code}
            boardCodes={boardCodes}
            components={components}
            extraWires={extraWires}
            enclosureConfig={enclosureConfig}
            activeCloudProjectId={activeCloudProjectId}
            activeLocalWorkId={activeLocalWorkId}
            remixProvenance={remixProvenance}
            onChangeActiveCloudProjectId={setActiveCloudProjectId}
            onChangeActiveLocalWorkId={setActiveLocalWorkId}
            onOpenWork={handleOpenWork}
            onRemixWork={handleRemixWork}
            onAddWorkToSimulator={handleAddWorkToSimulator}
            onRestoreSnapshot={handleRestoreCloudSnapshot}
            onBackToSimulator={() => setActiveSection('simulator')}
          />
        ) : (
          <>
        {/* Left/Center 3D CAD & Hardware Stage */}
        <section
          aria-label="3D Hardware and Enclosure Viewport"
          className="relative flex-1 min-h-[380px] lg:min-h-0 drafting-grid border-b lg:border-b-0 lg:border-r border-[#D6C6AF] overflow-hidden"
        >
          {/* Floating Top Bar Inside Stage */}
          <div className="pointer-events-none absolute top-4 left-4 right-4 flex items-start justify-between gap-4 z-10">
            <div className="max-w-md pointer-events-auto relative">
              <input
                type="text"
                aria-label="Project Name"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                className="bg-transparent text-base sm:text-lg font-bold text-stone-900 leading-tight focus:outline-none focus:border-b focus:border-[#EA580C] w-full"
              />
              <div className="flex items-center flex-wrap gap-2 mt-0.5">
                <p className="text-xs text-stone-600">
                  {boardPresent ? 'ESP32 DevKit V1' : 'No MCU'} · {components.length} Parts
                  {enclosureMetrics
                    ? ` · Case ${enclosureMetrics.outerWidthMm}×${enclosureMetrics.outerLengthMm}×${enclosureMetrics.outerHeightMm} mm`
                    : ''}
                </p>
                {boardPresent && (
                  <button
                    type="button"
                    data-testid="board-info-btn"
                    onClick={() => setBoardInfoOpen((o) => !o)}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10.5px] font-semibold cursor-pointer transition-colors ${
                      boardInfoOpen
                        ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                        : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-700'
                    }`}
                  >
                    <Info className="w-3 h-3 text-[#EA580C]" />
                    <span>{lang === 'th' ? 'ข้อมูลบอร์ด' : 'Board Specs'}</span>
                  </button>
                )}
              </div>

              {viewedPublicProject && (
                <div
                  data-testid="studio-public-attribution"
                  className="mt-1.5 inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6]/95 text-[11px] text-stone-700"
                >
                  <span>
                    {lang === 'th'
                      ? `ผลงานสาธารณะโดย ${viewedPublicProject.ownerName}`
                      : `Public work by ${viewedPublicProject.ownerName}`}
                  </span>
                  <button
                    type="button"
                    data-testid="studio-remix-public-btn"
                    onClick={handleRemixCurrentPublic}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#EA580C] hover:bg-[#C2410C] text-white text-[10.5px] font-semibold cursor-pointer whitespace-nowrap"
                  >
                    <GitFork className="w-3 h-3" />
                    <span>{lang === 'th' ? 'Remix เป็นงานฉัน' : 'Remix to My Work'}</span>
                  </button>
                </div>
              )}

              {!viewedPublicProject && remixProvenance && (
                <div className="mt-1 text-[11px] font-medium text-[#C2410C]">
                  Remixed from {remixProvenance.remixedFromTitle}
                </div>
              )}

              {boardInfoOpen && boardPresent && (
                <div
                  data-testid="board-info-popover"
                  className="mt-2 w-72 sm:w-80 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] shadow-lg p-3 space-y-2 text-xs"
                >
                  <div className="flex items-center justify-between border-b border-[#D6C6AF] pb-1.5">
                    <div className="flex items-center gap-1.5 font-bold text-stone-900">
                      <Cpu className="w-3.5 h-3.5 text-[#EA580C]" />
                      <span>ESP32 DevKit V1 (30-Pin)</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setBoardInfoOpen(false)}
                      aria-label="Close board info"
                      className="p-0.5 text-stone-500 hover:text-stone-900 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-stone-700">
                    <div>
                      <span className="font-semibold text-stone-900">CPU:</span> Xtensa Dual 240MHz
                    </div>
                    <div>
                      <span className="font-semibold text-stone-900">Wireless:</span> Wi-Fi + BLE
                    </div>
                    <div>
                      <span className="font-semibold text-stone-900">Logic / VIN:</span> 3.3V / 5V USB
                    </div>
                    <div>
                      <span className="font-semibold text-stone-900">LED Builtin:</span> GPIO 2 (D2)
                    </div>
                    <div>
                      <span className="font-semibold text-stone-900">I2C:</span> D21 (SDA), D22 (SCL)
                    </div>
                    <div>
                      <span className="font-semibold text-stone-900">SPI:</span> D5, D18, D19, D23
                    </div>
                    <div className="col-span-2 text-stone-500 pt-1 border-t border-[#D6C6AF]">
                      {lang === 'th'
                        ? 'เอาเมาส์ชี้ชิ้นส่วน SMD บนบอร์ด (ชิป, ทรานซิสเตอร์, R, C, ปุ่ม) เพื่อยกดูคำอธิบายทีละชิ้นได้โดยตรง'
                        : 'Hover individual SMD components on the PCB (ICs, transistors, R, C, buttons) to lift & inspect each part.'}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="pointer-events-auto flex items-center gap-1.5">
              <button
                type="button"
                data-testid="hardware-link-btn"
                onClick={() => setHardwareLinkOpen(true)}
                aria-label={lang === 'th' ? 'เชื่อมบอร์ดจริงผ่าน USB' : 'Link Physical USB Board'}
                title={
                  lang === 'th'
                    ? 'เชื่อมบอร์ดจริงผ่าน Web Serial + ล็อกรุ่นให้ตรงกัน 100% + ซิงก์ 3D Digital Twin'
                    : 'Link Real USB Board via Web Serial with Strict Same-Model Guard & 3D Twin'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  hardwareLinks.length > 0
                    ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900'
                    : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800'
                }`}
              >
                <Usb className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                <span className="hidden lg:inline">
                  {hardwareLinks.length > 0
                    ? lang === 'th'
                      ? `บอร์ดจริง (${hardwareLinks.length})`
                      : `HW (${hardwareLinks.length})`
                    : lang === 'th'
                      ? 'เชื่อมบอร์ดจริง'
                      : 'Link Board'}
                </span>
              </button>
              <button
                type="button"
                data-testid="mcp-studio-btn"
                onClick={() => setMcpDrawerOpen(true)}
                aria-label={lang === 'th' ? 'เชื่อมต่อ AI ผ่าน MCP' : 'MCP AI Bridge'}
                title={
                  lang === 'th'
                    ? 'เชื่อมต่อ AI ภายนอก (Cursor / Claude / Gemini) ผ่าน MCP เพื่อออกแบบ 3D, เขียนโค้ด, ทดสอบ และทำกล่อง'
                    : 'Connect External AI Clients via MCP to Design 3D Circuits, Firmware, Tests & Enclosures'
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  mcpBridgeState.connected
                    ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900'
                    : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800'
                }`}
              >
                <Plug className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                <span className="hidden lg:inline">
                  {mcpBridgeState.connected ? 'MCP Live' : 'MCP AI'}
                </span>
              </button>
              <button
                type="button"
                data-testid="studio-buildpack-btn"
                onClick={() => setStudioBuildPackOpen(true)}
                aria-label="Build Pack (BOM & Wiring & STL)"
                title={lang === 'th' ? 'ดู BOM น็อต ตารางต่อสาย และพิมพ์กล่อง STL' : 'Open Build Pack (BOM, Wiring, STL)'}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
              >
                <Package className="w-3.5 h-3.5 text-[#EA580C]" />
                <span className="hidden xl:inline">Build Pack</span>
              </button>
              <button
                type="button"
                data-testid="cloud-projects-btn"
                onClick={() => setCloudDrawerOpen(true)}
                aria-label={lang === 'th' ? 'บัญชีสมาชิกและคลังโปรเจกต์ Cloud' : 'Cloud Account & Projects'}
                title={lang === 'th' ? 'บันทึก/เปิดโปรเจกต์บน Cloud (Firebase)' : 'Cloud Projects & Labs (Firebase)'}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  cloudUser
                    ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900'
                    : 'border-[#EA580C]/50 bg-[#FCEBD9] hover:bg-orange-100 text-[#C2410C]'
                }`}
              >
                <Cloud className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">
                  {cloudUser
                    ? (cloudUser.displayName?.split(' ')[0] || 'Cloud')
                    : lang === 'th'
                      ? 'Cloud / สมาชิก'
                      : 'Cloud'}
                </span>
              </button>
              <button
                type="button"
                onClick={handleSaveJson}
                aria-label={t.saveJson}
                title={t.saveJson}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-medium text-stone-800 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Save className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden 2xl:inline">{t.saveJson}</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={t.loadJson}
                title={t.loadJson}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-medium text-stone-800 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden 2xl:inline">{t.loadJson}</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleLoadJson}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => setLang((prev) => (prev === 'th' ? 'en' : 'th'))}
                aria-label="Toggle Language"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
              >
                <Globe className="w-3.5 h-3.5 text-[#EA580C]" />
                <span>{lang.toUpperCase()}</span>
              </button>
              <button
                type="button"
                onClick={() => setRightPanelCollapsed((c) => !c)}
                aria-label={
                  rightPanelCollapsed
                    ? lang === 'th'
                      ? 'ขยายเมนูขวา'
                      : 'Expand right panel'
                    : lang === 'th'
                      ? 'หุบเมนูขวา'
                      : 'Collapse right panel'
                }
                title={
                  rightPanelCollapsed
                    ? lang === 'th'
                      ? 'ขยายเมนูขวา'
                      : 'Expand right panel'
                    : lang === 'th'
                      ? 'หุบเมนูขวา'
                      : 'Collapse right panel'
                }
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                  rightPanelCollapsed
                    ? 'border-[#EA580C] bg-[#EA580C] text-white hover:bg-[#C2410C]'
                    : 'border-[#CDBEAA] bg-[#FAF3E6] text-stone-800 hover:bg-[#EAE0D0]'
                }`}
              >
                {rightPanelCollapsed ? (
                  <>
                    <PanelRightOpen className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">
                      {lang === 'th' ? 'เปิดเมนูขวา' : 'Panel'}
                    </span>
                  </>
                ) : (
                  <PanelRightClose className="w-3.5 h-3.5 text-stone-600" />
                )}
              </button>
            </div>
          </div>

          {/* Lazy-Loaded 3D Canvas */}
          <Workbench3D
            lang={lang}
            mode={workspaceMode}
            interactionTool={interactionTool}
            boardPresent={boardPresent}
            boardPose={boardPose}
            components={components}
            extraWires={extraWires}
            wireRoutes={wireRoutes}
            wireClips={wireClips}
            wireFitReport={wireFitReport}
            clipPlaceMode={clipPlaceMode}
            onUpdateWireRoute={handleUpdateWireRoute}
            onAddWireClip={handleAddWireClip}
            onMoveWireClip={handleMoveWireClip}
            onDeleteWireClip={handleDeleteWireClip}
            selection={selection}
            pendingWireFrom={pendingWireFrom}
            onSelect={(target) => handleSelect(target, false)}
            onMoveBoard={handleUpdateBoardPose}
            onMoveComponent={handleMoveComponent}
            onTransformComponent={handleUpdateComponent}
            onWirePinPick={handleWirePinPick}
            onConnectWire={handleConnectWire}
            onReconnectWire={handleReconnectWire}
            onToggleButton3D={handleToggleButton3D}
            simState={simState}
            simLiveStore={simLiveStore}
            envInputs={effectiveEnvInputs}
            enclosureConfig={enclosureConfig}
            showEnclosureInSim={showEnclosureInSim}
            viewPresentation={viewPresentation}
            explodeAmount={explodeAmount}
            qualityMode={qualityMode}
            wireOpacityMode={wireOpacityMode}
            cameraPresetTrigger={cameraPresetTrigger}
            focusTargetTrigger={focusTargetTrigger}
            inspectSubparts={inspectSubparts}
            highlightedPinLabel={highlightedPinLabel}
            highlightedCompId={highlightedCompId}
            onSmartInsertCode={handleSmartInsertCode}
            onCursorInsertCode={handleCursorInsertCode}
            onDeleteTarget={handleDeleteTarget}
            onEnclosureBuilt={handleEnclosureBuilt}
            captureViewportRef={captureViewportRef}
          />

          {/* Stage Feedback Toast + Wire Organizer Popover (above bottom dock so never clipped) */}
          {codeFeedback && (
            <div
              data-testid="stage-feedback-banner"
              className="pointer-events-none absolute bottom-16 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-lg border border-[#CDBEAA] bg-[#FAF3E6]/95 shadow-md text-xs font-medium text-stone-900 max-w-md text-center"
            >
              {codeFeedback}
            </div>
          )}

          {wireOrganizerOpen && !bottomDockCollapsed && workspaceMode === 'simulator' && (
            <div
              data-testid="wire-organizer-popover"
              className="absolute bottom-16 left-1/2 -translate-x-1/2 z-20 w-[330px] rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] shadow-xl p-3 space-y-2 text-xs"
            >
              <div className="flex items-center justify-between border-b border-[#E2D4C0] pb-1.5">
                <span className="font-bold text-stone-900 flex items-center gap-1.5">
                  <Waypoints className="w-3.5 h-3.5 text-[#EA580C]" />
                  <span>{lang === 'th' ? 'จัดระเบียบสายไฟ 3D อัตโนมัติ' : 'Auto Wire Dressing'}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setWireOrganizerOpen(false)}
                  aria-label="Close wire organizer"
                  className="p-0.5 text-stone-500 hover:text-stone-900 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                <button
                  type="button"
                  data-testid="organize-perimeter-btn"
                  onClick={() => handleOrganizeWires('perimeter_bus', { addClips: true })}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-[#D6C6AF] bg-[#F2E8DA] hover:border-[#EA580C] hover:bg-[#FCEBD9]/60 cursor-pointer"
                >
                  <div className="font-semibold text-stone-900">
                    {lang === 'th' ? 'เดินสายอ้อมขอบกล่อง (Perimeter Bus + คลิป)' : 'Perimeter Bus + Clips'}
                  </div>
                  <div className="text-[10.5px] text-stone-600">
                    {lang === 'th'
                      ? 'รวบสายเดินเลียบรางด้านนอก ไม่บังหน้าจอ OLED/บอร์ด'
                      : 'Routes cables neatly around outer channels, keeping displays clear.'}
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="organize-low-profile-btn"
                  onClick={() => handleOrganizeWires('low_profile')}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-[#D6C6AF] bg-[#F2E8DA] hover:border-[#EA580C] hover:bg-[#FCEBD9]/60 cursor-pointer"
                >
                  <div className="font-semibold text-stone-900">
                    {lang === 'th' ? 'แนบต่ำพิเศษเพื่อปิดฝา (Low-Profile)' : 'Low-Profile (Lid Clearance)'}
                  </div>
                  <div className="text-[10.5px] text-stone-600">
                    {lang === 'th'
                      ? 'กดส่วนโค้งสายให้ต่ำที่สุดเท่าที่ปลั๊ก DuPont แข็งและรัศมีโค้งรับได้'
                      : 'Flattens mid-span arcs while preserving rigid plug tails & R≥4.5mm bends.'}
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="organize-clear-displays-btn"
                  onClick={() => handleOrganizeWires('clear_displays')}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-[#D6C6AF] bg-[#F2E8DA] hover:border-[#EA580C] hover:bg-[#FCEBD9]/60 cursor-pointer"
                >
                  <div className="font-semibold text-stone-900">
                    {lang === 'th' ? 'หลบหน้าจอ & บอร์ดหลัก (Clear Displays)' : 'Unblock Displays & MCUs'}
                  </div>
                  <div className="text-[10.5px] text-stone-600">
                    {lang === 'th'
                      ? 'ย้ายเฉพาะสายที่พาดทับ OLED / LCD / บอร์ด MCU ให้เลี่ยงด้านข้าง'
                      : 'Reroutes only wires crossing over screens or main boards.'}
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="organize-under-pcb-btn"
                  onClick={() => handleOrganizeWires('under_pcb')}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-[#D6C6AF] bg-[#F2E8DA] hover:border-[#EA580C] hover:bg-[#FCEBD9]/60 cursor-pointer"
                >
                  <div className="font-semibold text-stone-900">
                    {lang === 'th' ? 'ลอดใต้บอร์ด PCB (ต้องการเสา ≥ 4mm)' : 'Under-PCB Routing (Standoff ≥ 4mm)'}
                  </div>
                  <div className="text-[10.5px] text-stone-600">
                    {lang === 'th'
                      ? 'หากช่องว่างใต้ PCB ไม่พอจริง ระบบจะแจ้งและเดินอ้อมขอบให้อัตโนมัติ'
                      : 'Refuses if physical standoff gap < 4mm and falls back cleanly.'}
                  </div>
                </button>
                <button
                  type="button"
                  data-testid="organize-reset-auto-btn"
                  onClick={() => handleOrganizeWires('reset_auto', { preserveCustom: false })}
                  className="w-full text-left px-2.5 py-1.5 rounded-lg border border-[#D6C6AF] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-700 font-semibold cursor-pointer"
                >
                  {lang === 'th' ? 'รีเซ็ตสายทั้งหมดกลับเป็นอัตโนมัติ' : 'Reset All Wires to Auto'}
                </button>
              </div>
            </div>
          )}

          {/* Bottom-Center Viewport Control Dock (Collapsible via button or H key) */}
          {bottomDockCollapsed ? (
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10">
              <button
                type="button"
                onClick={() => setBottomDockCollapsed(false)}
                aria-label={lang === 'th' ? 'ขยายเมนูด้านล่าง' : 'Expand bottom toolbar'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] shadow-sm text-xs font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
              >
                <ChevronUp className="w-3.5 h-3.5 text-[#EA580C]" />
                <span>{lang === 'th' ? 'แสดงแถบเครื่องมือ' : 'Show Toolbar'}</span>
              </button>
            </div>
          ) : (
            <div
              data-testid="bottom-viewport-dock"
              className="absolute bottom-3.5 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 px-2 py-1 rounded-xl border border-[#CDBEAA] bg-[#F2E8DA] shadow-sm max-w-[96%] overflow-x-auto"
            >
              <div className="flex items-center gap-0.5 pr-1 border-r border-[#D6C6AF] shrink-0">
                {(['iso', 'top', 'front', 'side'] as CameraPreset[]).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => triggerCamera(preset)}
                    className="px-1.5 py-1 rounded text-[11px] font-medium text-stone-700 hover:bg-[#E4D7C3] uppercase cursor-pointer whitespace-nowrap"
                  >
                    {preset}
                  </button>
                ))}
              </div>

              {workspaceMode === 'simulator' ? (
                <div className="flex items-center gap-1 shrink-0">
                  <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[#E6D9C5] shrink-0">
                    {(
                      [
                        { id: 'orbit', icon: MousePointer2, label: 'Orbit' },
                        { id: 'move', icon: Move, label: 'Drag' },
                        { id: 'rotate', icon: Rotate3d, label: 'Rotate' },
                        { id: 'wire', icon: Cable, label: 'Wire' },
                      ] as const
                    ).map((tl) => {
                      const Icon = tl.icon;
                      return (
                        <button
                          key={tl.id}
                          type="button"
                          data-testid={`dock-tool-${tl.id}`}
                          onClick={() => {
                            setInteractionTool(tl.id);
                            setPendingWireFrom(null);
                          }}
                          className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                            interactionTool === tl.id
                              ? 'bg-[#FAF3E6] text-[#EA580C] shadow-sm'
                              : 'text-stone-700 hover:text-stone-900'
                          }`}
                        >
                          <Icon className="w-3 h-3" />
                          <span>{tl.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <button
                    type="button"
                    data-testid="inspect-subparts-toggle"
                    onClick={() => setInspectSubparts((v) => !v)}
                    aria-label={lang === 'th' ? 'โหมดสำรวจชิ้นส่วนบนบอร์ด' : 'Inspect ESP32 sub-parts'}
                    title={
                      lang === 'th'
                        ? 'เปิดการยกและอธิบายชิ้นส่วนย่อยบนบอร์ด ESP32 ในทุกเครื่องมือ (เปิดอัตโนมัติในโหมด Orbit)'
                        : 'Enable lifting & explaining ESP32 sub-parts in all modes (auto-on in Orbit)'
                    }
                    className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md border text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      inspectSubparts || interactionTool === 'orbit'
                        ? 'border-[#0284C7] bg-[#E0F2FE] text-[#0369A1]'
                        : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800'
                    }`}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span className="hidden 2xl:inline">
                      {lang === 'th' ? 'ส่องชิ้นส่วน' : 'Inspect'}
                    </span>
                  </button>

                  {selection && (
                    <>
                      <button
                        type="button"
                        onClick={() => triggerFocus(selection)}
                        aria-label={t.focusSelected}
                        title={t.focusSelected}
                        className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-semibold text-stone-800 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Crosshair className="w-3.5 h-3.5 text-[#EA580C]" />
                        <span className="hidden 2xl:inline">{t.focusSelected}</span>
                      </button>
                      <button
                        type="button"
                        onClick={handleDeleteSelected}
                        aria-label={t.deleteSelected}
                        title={t.deleteSelected}
                        className="inline-flex items-center gap-1 px-1.5 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-700 cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden 2xl:inline">{t.deleteSelected}</span>
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    data-testid="wire-organizer-btn"
                    onClick={() => {
                      setWireOrganizerOpen((o) => !o);
                      setClipPlaceMode(false);
                    }}
                    aria-label={lang === 'th' ? 'จัดระเบียบสายไฟ 3D' : 'Wire Organizer'}
                    title={lang === 'th' ? 'จัดระเบียบสายไฟ 3D อัตโนมัติ' : 'Auto-Dress 3D Jumper Wires'}
                    className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md border text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      wireOrganizerOpen
                        ? 'border-[#EA580C] bg-[#FCEBD9] text-[#C2410C]'
                        : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800'
                    }`}
                  >
                    <Waypoints className="w-3.5 h-3.5 text-[#EA580C]" />
                    <span className="hidden xl:inline">
                      {lang === 'th' ? 'จัดสาย' : 'Dress Wires'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="toggle-clip-place-btn"
                    onClick={() => {
                      setClipPlaceMode((v) => !v);
                      setWireOrganizerOpen(false);
                    }}
                    aria-label={lang === 'th' ? 'วางคลิปรัดสายบนบอร์ด' : 'Place Cable Clip'}
                    title={
                      lang === 'th'
                        ? 'คลิกบนพื้นโต๊ะ 3D เพื่อวางคลิปรัด/นำทางสายไฟ'
                        : 'Click workbench in 3D to place a wire routing clip'
                    }
                    className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md border text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      clipPlaceMode
                        ? 'border-[#EA580C] bg-[#EA580C] text-white'
                        : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800'
                    }`}
                  >
                    <Paperclip className="w-3.5 h-3.5" />
                    <span className="hidden 2xl:inline">
                      {lang === 'th' ? 'วางคลิป' : 'Clip'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const next = !showEnclosureInSim;
                      if (next) {
                        setEnclosureConfig((prev) =>
                          clampEnclosureConfigToHardware(prev, boardPose, boardPresent, components),
                        );
                      }
                      setShowEnclosureInSim(next);
                    }}
                    className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      showEnclosureInSim
                        ? 'bg-[#EA580C] text-white'
                        : 'bg-[#FAF3E6] border border-[#CDBEAA] text-stone-800 hover:bg-[#EAE0D0]'
                    }`}
                  >
                    <Box className="w-3.5 h-3.5" />
                    <span>{t.showCaseOverlay}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="wire-dim-toggle"
                    onClick={() =>
                      setWireOpacityMode((prev) => (prev === 'solid' ? 'dim' : 'solid'))
                    }
                    aria-label={
                      lang === 'th'
                        ? 'หรี่ความทึบสายไฟเพื่อดูขาและบอร์ดชัดขึ้น'
                        : 'Dim wires for board clarity'
                    }
                    title={
                      lang === 'th'
                        ? 'หรี่ความทึบสายไฟเพื่อดูขาและบอร์ดชัดขึ้น'
                        : 'Dim unselected wires for board clarity'
                    }
                    className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-md border text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      wireOpacityMode === 'dim'
                        ? 'border-[#0284C7] bg-[#E0F2FE] text-[#0369A1]'
                        : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800'
                    }`}
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                    <span className="hidden 2xl:inline">
                      {lang === 'th' ? 'หรี่สายไฟ' : 'Dim Wires'}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="quality-mode-toggle"
                    onClick={() =>
                      setQualityMode((prev) =>
                        prev === 'auto' ? 'perf' : prev === 'perf' ? 'high' : 'auto',
                      )
                    }
                    aria-label={
                      lang === 'th'
                        ? 'สลับโหมดประสิทธิภาพ 3D (Auto / Fast / CAD)'
                        : 'Switch 3D render quality (Auto / Fast / CAD)'
                    }
                    title={
                      lang === 'th'
                        ? 'Auto: ลดเอฟเฟกต์ชั่วคราวขณะหมุนฉากใหญ่ · Fast: ลื่นสุดสำหรับ 20–30 บอร์ด · CAD: คมชัดเต็มรูปแบบ'
                        : 'Auto: adaptive outline · Fast: max FPS for 20-30 boards · CAD: full quality'
                    }
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0 transition-colors ${
                      qualityMode === 'perf'
                        ? 'border-[#059669] bg-[#DCFCE7] text-[#047857]'
                        : qualityMode === 'high'
                          ? 'border-[#7C3AED] bg-[#EDE9FE] text-[#6D28D9]'
                          : 'border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-stone-800'
                    }`}
                  >
                    <Gauge className="w-3.5 h-3.5" />
                    <span>
                      {qualityMode === 'perf' ? 'Fast' : qualityMode === 'high' ? 'CAD' : 'Auto'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMuted((m) => !m)}
                    aria-label={muted ? t.unmuteBuzzer : t.muteBuzzer}
                    title={muted ? t.unmuteBuzzer : t.muteBuzzer}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#CDBEAA] bg-[#FAF3E6] hover:bg-[#EAE0D0] text-[11px] font-medium text-stone-800 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {muted ? (
                      <VolumeX className="w-3.5 h-3.5 text-stone-400" />
                    ) : (
                      <Volume2 className="w-3.5 h-3.5 text-[#EA580C]" />
                    )}
                    <span className="hidden 2xl:inline">{muted ? 'Muted' : 'Audio'}</span>
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#E6D9C5]">
                    {(
                      [
                        { id: 'assembled', label: t.assembled },
                        { id: 'exploded', label: t.exploded },
                        { id: 'print_bed', label: t.printBed },
                      ] as const
                    ).map((vp) => (
                      <button
                        key={vp.id}
                        type="button"
                        onClick={() => {
                          setViewPresentation(vp.id);
                          if (vp.id === 'exploded' && explodeAmount < 0.4) setExplodeAmount(0.75);
                          if (vp.id === 'assembled') setExplodeAmount(0);
                        }}
                        className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                          viewPresentation === vp.id
                            ? 'bg-[#FAF3E6] text-stone-900 shadow-sm'
                            : 'text-stone-700 hover:text-stone-900'
                        }`}
                      >
                        {vp.label}
                      </button>
                    ))}
                  </div>

                  {viewPresentation !== 'print_bed' && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-stone-700 whitespace-nowrap">
                      <span>Explode</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={explodeAmount}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setExplodeAmount(v);
                          setViewPresentation(v > 0.05 ? 'exploded' : 'assembled');
                        }}
                        className="w-20 accent-[#EA580C]"
                      />
                    </label>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => setBottomDockCollapsed(true)}
                aria-label={lang === 'th' ? 'ย่อเมนูด้านล่าง' : 'Collapse bottom toolbar'}
                title={lang === 'th' ? 'ย่อเมนูด้านล่าง (H)' : 'Collapse toolbar (H)'}
                className="pl-1.5 border-l border-[#D6C6AF] inline-flex items-center justify-center p-1 text-stone-600 hover:text-stone-900 cursor-pointer shrink-0"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </section>

        {/* Draggable Desktop Resize Divider + Collapsible Right Inspector Panel */}
        {!rightPanelCollapsed && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={lang === 'th' ? 'ปรับขนาดเมนูขวา' : 'Resize right panel'}
              onPointerDown={handleStartResizeRightPanel}
              title={lang === 'th' ? 'ลากเพื่อปรับขนาดเมนูขวา' : 'Drag to resize right panel'}
              className="hidden lg:flex w-2 shrink-0 cursor-col-resize items-center justify-center bg-[#E6D9C5] hover:bg-[#EA580C]/25 active:bg-[#EA580C]/40 border-r border-[#D6C6AF] transition-colors group"
            >
              <GripVertical className="w-3 h-3 text-stone-500 group-hover:text-[#EA580C]" />
            </div>

            <aside
              aria-label="Workbench Controls"
              style={{ ['--right-panel-w' as string]: `${rightPanelWidth}px` }}
              className="w-full lg:w-[var(--right-panel-w)] bg-[#F2E8DA] p-4 flex flex-col min-h-0 overflow-hidden shrink-0"
            >
              {activeSection === 'simulator' && (
                <CodeSimulatorPanel
                  lang={lang}
                  t={t}
                  boardPresent={boardPresent}
                  code={code}
                  onChangeCode={setCode}
                  boardCodes={boardCodes}
                  onChangeBoardCode={(boardId, nextCode) =>
                    setBoardCodes((prev) => ({ ...prev, [boardId]: nextCode }))
                  }
                  sdPersist={sdPersist}
                  onToggleSdPersist={handleToggleSdPersist}
                  onClearSdFiles={handleClearSdFiles}
                  isRunning={isRunning}
                  isCompilingRun={isCompilingRun}
                  engineMode={engineMode}
                  onChangeEngineMode={handleChangeEngineMode}
                  compileServerProbe={compileServerProbe}
                  onRefreshCompileServer={handleRefreshCompileServer}
                  onRun={() => void handleRunSimulation()}
                  onStop={handleStopSimulation}
                  onReset={handleResetSimulation}
                  simState={simState}
                  onClearSerial={() =>
                    setSimState((prev) => ({ ...prev, serialLogs: [] }))
                  }
                  onSendSerial={handleSendSerial}
                  components={components}
                  extraWires={extraWires}
                  envInputs={effectiveEnvInputs}
                  onUpdateEnvInputs={setEnvInputs}
                  onAutoGenerateSketch={handleAutoGenerateSketch}
                  onSmartInsertComponent={handleSmartInsertComponent}
                  onHoverComponent={setHighlightedCompId}
                  onCursorChange={(start, end) => {
                    editorCursorRef.current = { start, end };
                  }}
                  codeFeedback={codeFeedback}
                  spatialSensorInfo={spatialSensorInfo}
                  focusedBoardTrigger={focusedBoardTrigger}
                  linkedBoardIds={hardwareLinks.map((l) => l.sceneBoardId)}
                />
              )}

              {activeSection === 'components' && (
                <ComponentBuilderPanel
                  lang={lang}
                  t={t}
                  boardPresent={boardPresent}
                  boardPose={boardPose}
                  onUpdateBoardPose={handleUpdateBoardPose}
                  onRestoreBoard={() => {
                    setBoardPresent(true);
                    setSelection({ kind: 'esp32' });
                    triggerFocus({ kind: 'esp32' });
                  }}
                  components={components}
                  extraWires={extraWires}
                  wireRoutes={wireRoutes}
                  wireClips={wireClips}
                  wireFitReport={wireFitReport}
                  onUpdateWireRoute={handleUpdateWireRoute}
                  onDeleteWireClip={handleDeleteWireClip}
                  selection={selection}
                  onSelect={handleSelect}
                  onFocusSelected={() => triggerFocus(selection)}
                  onDeleteSelected={handleDeleteSelected}
                  onAddComponent={handleAddComponent}
                  onAddCadAsset={handleAddCadAsset}
                  onUpdateComponent={handleUpdateComponent}
                  onRemoveComponent={handleRemoveComponent}
                  onDisconnectWire={handleDisconnectWire}
                  onDisconnectExtraWire={handleDisconnectExtraWire}
                  interactionTool={interactionTool}
                  onChangeTool={(tool) => {
                    setInteractionTool(tool);
                    setPendingWireFrom(null);
                  }}
                  pendingWireFrom={pendingWireFrom}
                  onAutoSeat={handleAutoSeatHardware}
                />
              )}

              {activeSection === 'enclosure' && (
                <EnclosureCadPanel
                  lang={lang}
                  t={t}
                  config={enclosureConfig}
                  metrics={enclosureMetrics}
                  boardPresent={boardPresent}
                  boardPose={boardPose}
                  components={components}
                  extraWires={extraWires}
                  wireRoutes={wireRoutes}
                  wireClips={wireClips}
                  wireFitReport={wireFitReport}
                  onAutoDressWires={(strategy) => handleOrganizeWires(strategy)}
                  onExpandHeightForWires={(targetH) =>
                    handleUpdateEnclosureConfig({ innerHeightMm: targetH })
                  }
                  onChangeConfig={handleUpdateEnclosureConfig}
                  onExportStl={handleExportStl}
                  lastExportMessage={lastExportMessage}
                  onOpenBuildPack={() => setStudioBuildPackOpen(true)}
                />
              )}

              {activeSection === 'pinout' && (
                <PinoutPanel
                  lang={lang}
                  boardPresent={boardPresent}
                  simState={simState}
                  components={components}
                  extraWires={extraWires}
                  selection={selection}
                  onSelect={handleSelect}
                  onHoverPin={setHighlightedPinLabel}
                  onHoverComponent={setHighlightedCompId}
                />
              )}
            </aside>
          </>
        )}
          </>
        )}
      </main>

      <CloudProjectsDrawer
        open={cloudDrawerOpen}
        onClose={() => setCloudDrawerOpen(false)}
        lang={lang}
        activeCloudProjectId={activeCloudProjectId}
        onChangeActiveCloudProjectId={setActiveCloudProjectId}
        projectName={projectName}
        boardPresent={boardPresent}
        boardPose={boardPose}
        code={code}
        boardCodes={boardCodes}
        components={components}
        extraWires={extraWires}
        enclosureConfig={enclosureConfig}
        onLoadProject={handleLoadCloudProject}
        onRestoreSnapshot={handleRestoreCloudSnapshot}
        onOpenWorkHub={() => setActiveSection('work')}
      />

      <HardwareLinkDrawer
        open={hardwareLinkOpen}
        onClose={() => setHardwareLinkOpen(false)}
        lang={lang}
        boardPresent={boardPresent}
        components={components}
        extraWires={extraWires}
        code={code}
        boardCodes={boardCodes}
        simState={simState}
        hardwareLinks={hardwareLinks}
        onLinkBoard={handleLinkHardwareBoard}
        onUnlinkBoard={handleUnlinkHardwareBoard}
        onUpdateLinkSettings={handleUpdateHardwareLinkSettings}
        onIncomingTwinFrame={handleIncomingTwinFrame}
        onFocusBoardCode={handleFocusBoardCode}
        onInsertTwinShim={handleInsertTwinShim}
      />

      <McpStudioDrawer
        open={mcpDrawerOpen}
        onClose={() => setMcpDrawerOpen(false)}
        lang={lang}
        bridgeState={mcpBridgeState}
        onStartBridge={handleStartMcpBridge}
        onStopBridge={handleStopMcpBridge}
        onRunTool={handleRunMcpTool}
        actionLogs={mcpActionLogs}
        canUndo={mcpUndoStack.length > 0}
        undoCount={mcpUndoStack.length}
        onUndoLastAiStep={handleUndoLastAiStep}
        isSignedIn={Boolean(cloudUser)}
        userLabel={cloudUser?.email || cloudUser?.displayName || null}
        studioKeyState={studioKeyState}
        onRotateStudioKey={handleRotateStudioKey}
        onOpenSignIn={() => {
          setMcpDrawerOpen(false);
          setCloudDrawerOpen(true);
        }}
      />

      <BuildPackModal
        open={studioBuildPackOpen}
        onClose={() => setStudioBuildPackOpen(false)}
        lang={lang}
        subject={{
          title: projectName,
          authorName:
            viewedPublicProject?.ownerName ??
            cloudUser?.displayName ??
            'Local Maker',
          boardPresent,
          boardPose,
          code,
          boardCodes,
          components,
          extraWires,
          enclosureConfig,
        }}
      />
    </div>
  );
}
