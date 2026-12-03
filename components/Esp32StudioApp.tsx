'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  FolderOpen,
  Move,
  Cable,
  MousePointer2,
  X,
  Crosshair,
  Trash2,
} from 'lucide-react';
import type { CameraPreset, InteractionTool, WireEndpoint } from './Workbench3D';
import CodeSimulatorPanel from './CodeSimulatorPanel';
import ComponentBuilderPanel from './ComponentBuilderPanel';
import EnclosureCadPanel from './EnclosureCadPanel';
import PinoutPanel from './PinoutPanel';
import { COMPONENT_CATALOG, ESP32_BOARD_DIMS } from '@/lib/esp32Pinout';
import {
  BuiltEnclosureGeometries,
  DEFAULT_ENCLOSURE_CONFIG,
} from '@/lib/enclosureBuilder';
import { DEFAULT_LOCALE_DICT, loadLocaleDict, type UiCopy } from '@/lib/i18n/index';
import type { JumperWireMeta } from '@/lib/esp32Model';
import {
  areWireEndpointsEqual,
  clampEnclosureConfigToHardware,
  connectAnyWire,
  disconnectComponentWire,
  disconnectExtraWire,
  findNonOverlappingSpawn,
  getRotatedHalfExtents,
  reconnectExtraWireEndpoint,
  reconnectWireEndpoint,
  resolveNonOverlappingPose,
} from '@/lib/layoutPhysics';
import { piezoSynth } from '@/lib/audioBuzzer';
import {
  createInitialSimulationState,
  createSimulatorRuntime,
  SimulatorRuntime,
  stepSimulation,
} from '@/lib/simulatorEngine';
import { exportPartsToBinaryStl, triggerStlDownload } from '@/lib/stlExporter';
import { DEFAULT_FREEFORM_CODE, STARTER_PRESETS } from '@/lib/templates';
import {
  BoardPose,
  ComponentType,
  EnclosureConfig,
  EnclosureMetrics,
  EnvironmentInputs,
  Language,
  PlacedComponent,
  SelectionTarget,
  SimulationState,
  ViewPresentation,
  WireConnection,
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

type ActiveSection = 'simulator' | 'components' | 'enclosure' | 'pinout';

const STORAGE_KEY = 'esp32_studio_workspace_v3';

export default function Esp32StudioApp() {
  const [lang, setLang] = useState<Language>('th');
  const [t, setT] = useState<UiCopy>(DEFAULT_LOCALE_DICT);
  const [activeSection, setActiveSection] = useState<ActiveSection>('simulator');
  const [projectName, setProjectName] = useState<string>(STARTER_PRESETS[0].titleTh);
  const [boardPresent, setBoardPresent] = useState<boolean>(true);
  const [boardPose, setBoardPose] = useState<BoardPose>(STARTER_PRESETS[0].boardPose);
  const [code, setCode] = useState<string>(STARTER_PRESETS[0].code);
  const [components, setComponents] = useState<PlacedComponent[]>(
    STARTER_PRESETS[0].components,
  );
  const [extraWires, setExtraWires] = useState<WireConnection[]>(
    STARTER_PRESETS[0].extraWires ?? [],
  );
  const [selection, setSelection] = useState<SelectionTarget>(null);
  const [interactionTool, setInteractionTool] = useState<InteractionTool>('move');
  const [pendingWireFrom, setPendingWireFrom] = useState<WireEndpoint | null>(null);
  const [presetsOpen, setPresetsOpen] = useState<boolean>(false);

  const [enclosureConfig, setEnclosureConfig] = useState<EnclosureConfig>(() =>
    clampEnclosureConfigToHardware(
      {
        ...DEFAULT_ENCLOSURE_CONFIG,
        ...STARTER_PRESETS[0].enclosureOverrides,
      },
      STARTER_PRESETS[0].boardPose,
      true,
      STARTER_PRESETS[0].components,
    ),
  );
  const [showEnclosureInSim, setShowEnclosureInSim] = useState<boolean>(false);
  const [viewPresentation, setViewPresentation] = useState<ViewPresentation>('assembled');
  const [explodeAmount, setExplodeAmount] = useState<number>(0);
  const [enclosureMetrics, setEnclosureMetrics] = useState<EnclosureMetrics | null>(null);
  const [lastExportMessage, setLastExportMessage] = useState<string | null>(null);

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(false);
  const [simState, setSimState] = useState<SimulationState>(() =>
    createInitialSimulationState(),
  );
  const [envInputs, setEnvInputs] = useState<EnvironmentInputs>({
    temperatureC: 27.5,
    humidityPct: 62,
    distanceCm: 35,
    lightLux: 450,
    motionDetected: false,
    potValues: {},
    buttonStates: {},
  });

  const [cameraPresetTrigger, setCameraPresetTrigger] = useState<{
    preset: CameraPreset;
    seq: number;
  } | null>(null);

  const [focusTargetTrigger, setFocusTargetTrigger] = useState<{
    target: SelectionTarget;
    seq: number;
  } | null>(null);

  const runtimeRef = useRef<SimulatorRuntime | null>(null);
  const envInputsRef = useRef(envInputs);
  useEffect(() => {
    envInputsRef.current = envInputs;
  }, [envInputs]);

  const builtEnclosureRef = useRef<BuiltEnclosureGeometries | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.code === 'string' && Array.isArray(parsed.components)) {
          const nextPresent = parsed.boardPresent !== false;
          const nextPose = parsed.boardPose ?? STARTER_PRESETS[0].boardPose;
          setBoardPresent(nextPresent);
          setCode(parsed.code);
          setComponents(parsed.components);
          setExtraWires(Array.isArray(parsed.extraWires) ? parsed.extraWires : []);
          setBoardPose(nextPose);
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
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          projectName,
          boardPresent,
          boardPose,
          code,
          components,
          extraWires,
          enclosureConfig,
        }),
      );
    } catch {
      // Ignore quota errors
    }
  }, [projectName, boardPresent, boardPose, code, components, extraWires, enclosureConfig]);

  useEffect(() => {
    if (!isRunning) {
      piezoSynth.stop();
      return;
    }

    let lastTick = performance.now();
    const timer = window.setInterval(() => {
      const rt = runtimeRef.current;
      if (!rt) return;
      const now = performance.now();
      const dt = Math.min(100, now - lastTick);
      lastTick = now;

      const next = stepSimulation(rt, dt, envInputsRef.current);
      setSimState(next);
      piezoSynth.updateFrequency(next.buzzerFreq);
      if (next.error) {
        setIsRunning(false);
        piezoSynth.stop();
      }
    }, 45);

    return () => {
      window.clearInterval(timer);
      piezoSynth.stop();
    };
  }, [isRunning]);

  useEffect(() => {
    piezoSynth.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    return () => piezoSynth.dispose();
  }, []);

  const triggerFocus = useCallback((target: SelectionTarget) => {
    setFocusTargetTrigger((prev) => ({ target, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleSelect = useCallback(
    (target: SelectionTarget, focusCamera = false) => {
      setSelection(target);
      if (target && activeSection === 'simulator') {
        setActiveSection('components');
      }
      if (focusCamera) {
        triggerFocus(target);
      }
    },
    [activeSection, triggerFocus],
  );

  const handleDeleteSelected = useCallback(() => {
    if (!selection) return;
    if (selection.kind === 'wire') {
      setComponents((prev) =>
        disconnectComponentWire(prev, selection.compId, selection.pinKey),
      );
      setSelection(null);
    } else if (selection.kind === 'extra_wire') {
      setExtraWires((prev) => disconnectExtraWire(prev, selection.id));
      setSelection(null);
    } else if (selection.kind === 'comp') {
      const removedId = selection.id;
      setComponents((prev) => prev.filter((c) => c.id !== removedId));
      setExtraWires((prev) =>
        prev.filter(
          (w) =>
            !(w.from.kind === 'comp' && w.from.compId === removedId) &&
            !(w.to.kind === 'comp' && w.to.compId === removedId),
        ),
      );
      setPendingWireFrom(null);
      setSelection(null);
    } else if (selection.kind === 'esp32') {
      setBoardPresent(false);
      setExtraWires((prev) =>
        prev.filter((w) => w.from.kind !== 'esp32' && w.to.kind !== 'esp32'),
      );
      setPendingWireFrom(null);
      setSelection(null);
    } else if (selection.kind === 'enclosure') {
      setShowEnclosureInSim(false);
      setSelection(null);
    }
  }, [selection]);

  // Delete / Backspace keyboard shortcut outside editable controls
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return;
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
      if (selection) {
        e.preventDefault();
        handleDeleteSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, handleDeleteSelected]);

  const handleRunSimulation = useCallback(() => {
    try {
      const rt = createSimulatorRuntime(code, components, envInputsRef.current, extraWires);
      runtimeRef.current = rt;
      const initialStep = stepSimulation(rt, 16, envInputsRef.current);
      setSimState(initialStep);
      if (!initialStep.error) {
        setIsRunning(true);
      }
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Failed to parse ESP32 sketch';
      setSimState({
        ...createInitialSimulationState(),
        error: message,
      });
      setIsRunning(false);
    }
  }, [code, components, extraWires]);

  const handleStopSimulation = useCallback(() => {
    setIsRunning(false);
    piezoSynth.stop();
  }, []);

  const handleResetSimulation = useCallback(() => {
    setIsRunning(false);
    piezoSynth.stop();
    runtimeRef.current = null;
    setSimState(createInitialSimulationState());
  }, []);

  const handleLoadPreset = (presetId: string) => {
    setIsRunning(false);
    piezoSynth.stop();
    runtimeRef.current = null;
    setSimState(createInitialSimulationState());
    setPendingWireFrom(null);
    setLastExportMessage(null);
    setBoardPresent(true);

    if (presetId === '__blank__') {
      const pose = { xMm: 0, zMm: 0, rotationDeg: 0 };
      setProjectName(lang === 'th' ? 'โปรเจกต์อิสระใหม่' : 'Blank ESP32 Project');
      setBoardPose(pose);
      setCode(DEFAULT_FREEFORM_CODE);
      setComponents([]);
      setExtraWires([]);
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
      setPresetsOpen(false);
      return;
    }

    const preset = STARTER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setProjectName(lang === 'th' ? preset.titleTh : preset.titleEn);
    setBoardPose(preset.boardPose);
    setCode(preset.code);
    setComponents(preset.components);
    setExtraWires(preset.extraWires ?? []);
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
    setPresetsOpen(false);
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

    const pinMap: Record<string, string> = {};
    for (const p of spec.pins) {
      pinMap[p.key] = String(p.defaultGpio ?? 'D4');
    }

    const newComp: PlacedComponent = {
      id: `${type}-${Date.now()}`,
      type,
      label: `${spec.nameEn.split(' ')[0]} ${components.filter((c) => c.type === type).length + 1}`,
      xMm: spawn.xMm,
      zMm: spawn.zMm,
      yMm: 0,
      rotationDeg: 0,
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

  const handleUpdateBoardPose = useCallback(
    (nextPose: BoardPose) => {
      const { halfW, halfL } = getRotatedHalfExtents(
        ESP32_BOARD_DIMS.widthMm,
        ESP32_BOARD_DIMS.lengthMm,
        nextPose.rotationDeg,
      );
      const resolved = resolveNonOverlappingPose({
        movingId: '__esp32__',
        targetX: nextPose.xMm,
        targetZ: nextPose.zMm,
        prevX: boardPose.xMm,
        prevZ: boardPose.zMm,
        halfW,
        halfL,
        boardPose,
        boardPresent,
        components,
        enclosureConfig: enclosureActive ? enclosureConfig : null,
      });
      const finalPose = { ...nextPose, xMm: resolved.xMm, zMm: resolved.zMm };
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
        const nextRot = patch.rotationDeg ?? current.rotationDeg;

        if (
          patch.xMm !== undefined ||
          patch.zMm !== undefined ||
          patch.rotationDeg !== undefined
        ) {
          const spec = COMPONENT_CATALOG[current.type];
          const { halfW, halfL } = getRotatedHalfExtents(
            spec.footprintMm.width,
            spec.footprintMm.length,
            nextRot,
          );
          const resolved = resolveNonOverlappingPose({
            movingId: id,
            targetX: nextX,
            targetZ: nextZ,
            prevX: current.xMm,
            prevZ: current.zMm,
            halfW,
            halfL,
            boardPose,
            boardPresent,
            components: prev,
            enclosureConfig: enclosureActive ? enclosureConfig : null,
          });
          nextX = resolved.xMm;
          nextZ = resolved.zMm;
        }

        const nextList = prev.map((c) =>
          c.id === id ? { ...c, ...patch, xMm: nextX, zMm: nextZ, rotationDeg: nextRot } : c,
        );
        setEnclosureConfig((cfg) =>
          clampEnclosureConfigToHardware(cfg, boardPose, boardPresent, nextList),
        );
        return nextList;
      });
    },
    [boardPose, boardPresent, enclosureActive, enclosureConfig],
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
      setComponents((prev) => disconnectComponentWire(prev, compId, pinKey));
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
      setExtraWires((prev) => disconnectExtraWire(prev, wireId));
      if (selection?.kind === 'extra_wire' && selection.id === wireId) {
        setSelection(null);
      }
    },
    [selection],
  );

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
      { projectName, boardPresent, boardPose, code, components, extraWires, enclosureConfig },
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
          const nextPresent = parsed.boardPresent !== false;
          const nextPose = parsed.boardPose ?? boardPose;
          setBoardPresent(nextPresent);
          if (parsed.projectName) setProjectName(parsed.projectName);
          if (parsed.boardPose) setBoardPose(parsed.boardPose);
          setCode(parsed.code);
          setComponents(parsed.components);
          setExtraWires(Array.isArray(parsed.extraWires) ? parsed.extraWires : []);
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

  const triggerCamera = (preset: CameraPreset) => {
    setCameraPresetTrigger((prev) => ({ preset, seq: (prev?.seq ?? 0) + 1 }));
  };

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-[#FAF8F3] text-[#1C1917] overflow-x-hidden">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex items-center justify-between gap-8 px-5 lg:px-7 py-3.5 border-b border-[#E5E0D5] bg-[#FAF8F3] shrink-0">
        {/* Zone 1: Brand Wordmark */}
        <a
          href="#"
          onClick={(e) => {
            e.preventDefault();
            setActiveSection('simulator');
          }}
          className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-stone-900 whitespace-nowrap shrink-0"
        >
          <Cpu className="w-5 h-5 text-[#EA580C]" />
          <span className="font-display">ESP32 Studio</span>
        </a>

        {/* Zone 2: 4 Single-line Workspace Tabs */}
        <nav aria-label="Workspace Sections" className="hidden md:flex items-center gap-6">
          {(
            [
              { id: 'simulator', label: t.navSimulator },
              { id: 'components', label: t.navComponents },
              { id: 'enclosure', label: t.navEnclosure },
              { id: 'pinout', label: t.navPinout },
            ] as const
          ).map((item) => {
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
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
      <div className="flex md:hidden items-center gap-1 px-3 py-2 border-b border-[#E5E0D5] bg-[#F5F2EA] overflow-x-auto shrink-0">
        {(
          [
            { id: 'simulator', label: t.navSimulator },
            { id: 'components', label: t.navComponents },
            { id: 'enclosure', label: t.navEnclosure },
            { id: 'pinout', label: t.navPinout },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveSection(item.id)}
            className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
              activeSection === item.id
                ? 'bg-white text-stone-900 font-semibold shadow-sm'
                : 'text-stone-600'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Main Open Freeform Creative Workbench */}
      <main className="flex-1 flex flex-col lg:flex-row min-h-0">
        {/* Left/Center 3D CAD & Hardware Stage */}
        <section
          aria-label="3D Hardware and Enclosure Viewport"
          className="relative flex-1 min-h-[380px] lg:min-h-0 drafting-grid border-b lg:border-b-0 lg:border-r border-[#E5E0D5] overflow-hidden"
        >
          {/* Floating Top Bar Inside Stage */}
          <div className="pointer-events-none absolute top-4 left-4 right-4 flex items-start justify-between gap-4 z-10">
            <div className="max-w-md pointer-events-auto">
              <input
                type="text"
                aria-label="Project Name"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                className="bg-transparent text-base sm:text-lg font-bold text-stone-900 leading-tight focus:outline-none focus:border-b focus:border-[#EA580C] w-full"
              />
              <p className="text-xs text-stone-600 mt-0.5">
                {boardPresent ? 'ESP32 DevKit V1' : 'No MCU'} · {components.length} Parts
                {enclosureMetrics
                  ? ` · Case ${enclosureMetrics.outerWidthMm}×${enclosureMetrics.outerLengthMm}×${enclosureMetrics.outerHeightMm} mm`
                  : ''}
              </p>
            </div>

            <div className="pointer-events-auto flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPresetsOpen((o) => !o)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#D6D0C4] bg-[#FAF8F3] hover:bg-white text-xs font-semibold text-stone-800 cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#EA580C]" />
                <span className="hidden sm:inline">{t.presetsBtn}</span>
              </button>
              <button
                type="button"
                onClick={handleSaveJson}
                aria-label={t.saveJson}
                title={t.saveJson}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#D6D0C4] bg-[#FAF8F3] hover:bg-white text-xs font-medium text-stone-700 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">{t.saveJson}</span>
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                aria-label={t.loadJson}
                title={t.loadJson}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#D6D0C4] bg-[#FAF8F3] hover:bg-white text-xs font-medium text-stone-700 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">{t.loadJson}</span>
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
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#D6D0C4] bg-[#FAF8F3] hover:bg-white text-xs font-semibold text-stone-800 cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5 text-[#EA580C]" />
                <span>{lang.toUpperCase()}</span>
              </button>
            </div>
          </div>

          {/* Starter Presets Drawer/Popover */}
          {presetsOpen && (
            <div className="absolute top-16 right-4 z-20 w-80 max-w-[90vw] rounded-xl border border-[#D6D0C4] bg-[#FAF8F3] shadow-lg p-3 space-y-2">
              <div className="flex items-center justify-between pb-1 border-b border-[#E5E0D5]">
                <span className="text-xs font-bold text-stone-900">{t.presetsBtn}</span>
                <button
                  type="button"
                  onClick={() => setPresetsOpen(false)}
                  aria-label="Close presets"
                  className="p-1 text-stone-500 hover:text-stone-900 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <button
                type="button"
                onClick={() => handleLoadPreset('__blank__')}
                className="w-full text-left p-2 rounded-lg border border-dashed border-[#D6D0C4] bg-white hover:border-[#EA580C] text-xs font-semibold text-stone-900 cursor-pointer"
              >
                + {lang === 'th' ? 'เริ่มโต๊ะงานเปล่า (เฉพาะ ESP32)' : 'Blank Workbench (ESP32 Only)'}
              </button>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {STARTER_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleLoadPreset(p.id)}
                    className="w-full text-left p-2 rounded-lg border border-[#E5E0D5] bg-white hover:border-[#EA580C] cursor-pointer"
                  >
                    <div className="text-xs font-semibold text-stone-900">
                      {lang === 'th' ? p.titleTh : p.titleEn}
                    </div>
                    <div className="text-[11px] text-stone-500 line-clamp-2 mt-0.5">
                      {lang === 'th' ? p.descTh : p.descEn}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Lazy-Loaded 3D Canvas */}
          <Workbench3D
            mode={workspaceMode}
            interactionTool={interactionTool}
            boardPresent={boardPresent}
            boardPose={boardPose}
            components={components}
            extraWires={extraWires}
            selection={selection}
            pendingWireFrom={pendingWireFrom}
            onSelect={(target) => handleSelect(target, false)}
            onMoveBoard={handleUpdateBoardPose}
            onMoveComponent={handleMoveComponent}
            onWirePinPick={handleWirePinPick}
            onConnectWire={handleConnectWire}
            onReconnectWire={handleReconnectWire}
            onToggleButton3D={handleToggleButton3D}
            simState={simState}
            envInputs={envInputs}
            enclosureConfig={enclosureConfig}
            showEnclosureInSim={showEnclosureInSim}
            viewPresentation={viewPresentation}
            explodeAmount={explodeAmount}
            cameraPresetTrigger={cameraPresetTrigger}
            focusTargetTrigger={focusTargetTrigger}
            onEnclosureBuilt={handleEnclosureBuilt}
          />

          {/* Bottom-Center Viewport Control Dock */}
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-10 flex flex-wrap lg:flex-nowrap items-center justify-center gap-2 px-3 py-2 rounded-xl border border-[#D6D0C4] bg-[#FAF8F3] shadow-sm max-w-[96%]">
            <div className="flex items-center gap-1 pr-2 border-r border-[#E5E0D5]">
              {(['iso', 'top', 'front', 'side'] as CameraPreset[]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => triggerCamera(preset)}
                  className="px-2 py-1 rounded text-[11px] font-medium text-stone-700 hover:bg-stone-200/70 uppercase cursor-pointer whitespace-nowrap"
                >
                  {preset}
                </button>
              ))}
            </div>

            {workspaceMode === 'simulator' ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[#EFECE3]">
                  {(
                    [
                      { id: 'orbit', icon: MousePointer2, label: 'Orbit' },
                      { id: 'move', icon: Move, label: 'Drag' },
                      { id: 'wire', icon: Cable, label: 'Wire' },
                    ] as const
                  ).map((tl) => {
                    const Icon = tl.icon;
                    return (
                      <button
                        key={tl.id}
                        type="button"
                        onClick={() => {
                          setInteractionTool(tl.id);
                          setPendingWireFrom(null);
                        }}
                        className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold cursor-pointer ${
                          interactionTool === tl.id
                            ? 'bg-white text-[#EA580C] shadow-sm'
                            : 'text-stone-600 hover:text-stone-900'
                        }`}
                      >
                        <Icon className="w-3 h-3" />
                        <span>{tl.label}</span>
                      </button>
                    );
                  })}
                </div>

                {selection && (
                  <>
                    <button
                      type="button"
                      onClick={() => triggerFocus(selection)}
                      title={t.focusSelected}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#D6D0C4] bg-white hover:bg-stone-50 text-[11px] font-semibold text-stone-800 cursor-pointer whitespace-nowrap"
                    >
                      <Crosshair className="w-3 h-3 text-[#EA580C]" />
                      <span className="hidden sm:inline">{t.focusSelected}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteSelected}
                      title={t.deleteSelected}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-red-200 bg-red-50 hover:bg-red-100 text-[11px] font-semibold text-red-700 cursor-pointer whitespace-nowrap"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span className="hidden sm:inline">{t.deleteSelected}</span>
                    </button>
                  </>
                )}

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
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    showEnclosureInSim
                      ? 'bg-[#EA580C] text-white'
                      : 'bg-white border border-[#D6D0C4] text-stone-700 hover:bg-stone-50'
                  }`}
                >
                  <Box className="w-3.5 h-3.5" />
                  <span>{t.showCaseOverlay}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMuted((m) => !m)}
                  aria-label={muted ? t.unmuteBuzzer : t.muteBuzzer}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#D6D0C4] bg-white hover:bg-stone-50 text-xs font-medium text-stone-700 cursor-pointer whitespace-nowrap"
                >
                  {muted ? (
                    <VolumeX className="w-3.5 h-3.5 text-stone-400" />
                  ) : (
                    <Volume2 className="w-3.5 h-3.5 text-[#EA580C]" />
                  )}
                  <span className="hidden sm:inline">{muted ? 'Muted' : 'Audio'}</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#EFECE3]">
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
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                        viewPresentation === vp.id
                          ? 'bg-white text-stone-900 shadow-sm'
                          : 'text-stone-600 hover:text-stone-900'
                      }`}
                    >
                      {vp.label}
                    </button>
                  ))}
                </div>

                {viewPresentation !== 'print_bed' && (
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-stone-700">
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
          </div>
        </section>

        {/* Right Inspector & Creation Panel */}
        <aside
          aria-label="Workbench Controls"
          className="w-full lg:w-[445px] xl:w-[475px] bg-[#FAF8F3] p-4 flex flex-col min-h-0 overflow-hidden shrink-0"
        >
          {activeSection === 'simulator' && (
            <CodeSimulatorPanel
              lang={lang}
              t={t}
              code={code}
              onChangeCode={setCode}
              isRunning={isRunning}
              onRun={handleRunSimulation}
              onStop={handleStopSimulation}
              onReset={handleResetSimulation}
              simState={simState}
              onClearSerial={() =>
                setSimState((prev) => ({ ...prev, serialLogs: [] }))
              }
              components={components}
              envInputs={envInputs}
              onUpdateEnvInputs={setEnvInputs}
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
              selection={selection}
              onSelect={handleSelect}
              onFocusSelected={() => triggerFocus(selection)}
              onDeleteSelected={handleDeleteSelected}
              onAddComponent={handleAddComponent}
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
              onChangeConfig={handleUpdateEnclosureConfig}
              onExportStl={handleExportStl}
              lastExportMessage={lastExportMessage}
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
            />
          )}
        </aside>
      </main>
    </div>
  );
}
