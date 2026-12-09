'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildCircuitWireObstacles,
  buildComponentVisual,
  buildEsp32BoardGroup,
  buildJumperWireMesh,
  buildPinSplitterAdapterMesh,
  buildWireClipMesh,
  buildWireCurve,
  ComponentVisualHandle,
  computeSharedPinPorts,
  ensureHardwareFontsReady,
  Esp32BoardHandles,
  getEsp32PinWorldLocalPos,
  getPlugTailLength,
  JumperWireHandle,
  JumperWireMeta,
  PinSplitterVisualHandle,
  setModelMaxAnisotropy,
  setQuaternionFromUnitVectorsSafe,
  type EndpointPortRequest,
  type WireEndPinKind,
  type WireObstacleBox,
  type WirePolylineSample,
  type WireRouteBuildOptions,
} from '@/lib/esp32Model';
import {
  buildClipGuidedWaypoints,
  buildOccupiedPinStemObstacles,
  comparePendingWireOrder,
  computeWireEnclosureBounds,
  makeExtraWireId,
  makePinMapWireId,
  resolveWireRouteSpec,
  selectionTargetToWireId,
} from '@/lib/wireOrganizer';
import { isMcuBoardType } from '@/lib/boardModels';
import {
  buildSmartInsertForBoardSubpart,
  describeBoardSubpartCallout,
} from '@/lib/boardSubpartCatalog';
import { CadOutlinePass } from '@/lib/cadOutlinePass';
import {
  buildEnclosureGeometries,
  BuiltEnclosureGeometries,
} from '@/lib/enclosureBuilder';
import {
  COMPONENT_CATALOG,
  ESP32_BOARD_DIMS,
  findNearestBreadboardSocket,
  findPinByLabel,
  getComponentFootprintMm,
} from '@/lib/esp32Pinout';
import {
  checkComponentPower,
  createNetlistCache,
  evaluateRelaySwitchedPower,
  getBoardGpioProfile,
  getConnectedEsp32Gpio,
  getPrimaryStandaloneMcu,
  isButtonSubpart,
  shouldHoverLiftComponent,
} from '@/lib/circuitNetlist';
import type { SimLiveStore } from '@/lib/simLiveStore';
import {
  areWireEndpointsEqual,
  get3DRotatedBoxMetrics,
  getComponentFootprint,
  getEffectiveRotXDeg,
  getEffectiveRotZDeg,
  getEsp32Footprint,
  getRotatedUpNormal,
  isPropComponent,
  resolveNonOverlappingPose,
} from '@/lib/layoutPhysics';
import {
  buildHardwareItemPoseFromBoard,
  buildHardwareItemPoseFromComponent,
  evaluatePinMatingForItem,
  snapHorizontalDragToTargetSockets,
  type PinMatingReport,
} from '@/lib/pinMatingPhysics';
import {
  BoardPose,
  EnclosureConfig,
  EnclosureMetrics,
  EnvironmentInputs,
  Language,
  PlacedComponent,
  SelectionTarget,
  SimulationState,
  ViewPresentation,
  WireClearanceReport,
  WireClipAnchor,
  WireConnection,
  WireEndpointRef,
  WireRouteSpec,
  WireWaypoint,
  WorkspaceMode,
} from '@/lib/types';
import { Code2, Crosshair, GitBranch, Paperclip, PlusCircle, RotateCcw, Trash2, Waypoints } from 'lucide-react';
import {
  describeComponentCallout,
  describeComponentPinCallout,
  describeEsp32BoardCallout,
  describeEsp32PinCallout,
  describeEsp32SubpartCallout,
  describeWireCallout,
  Esp32SubpartId,
  HoverCalloutInfo,
} from '@/lib/hardwareSnippets';
import {
  buildSmartInsertForComponent,
  buildSmartInsertForComponentPin,
  buildSmartInsertForEsp32Pin,
  buildSmartInsertForSubpart,
  SmartInsertSpec,
} from '@/lib/codeGenerator';
import { computeEnclosureMetrics } from '@/lib/stlExporter';

export type CameraPreset = 'iso' | 'top' | 'front' | 'side' | 'enclosure' | 'print_bed';
export type InteractionTool = 'orbit' | 'move' | 'rotate' | 'wire';
export type WorkbenchQualityMode = 'auto' | 'high' | 'perf';
export type WireOpacityMode = 'solid' | 'dim';

export type WireEndpoint = WireEndpointRef;

export interface Workbench3DProps {
  lang?: Language;
  mode: WorkspaceMode;
  interactionTool: InteractionTool;
  boardPresent: boolean;
  boardPose: BoardPose;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  selection: SelectionTarget;
  pendingWireFrom: WireEndpoint | null;
  onSelect: (target: SelectionTarget) => void;
  onMoveBoard: (nextPose: BoardPose) => void;
  onMoveComponent: (id: string, xMm: number, zMm: number) => void;
  onTransformComponent?: (id: string, patch: Partial<PlacedComponent>) => void;
  onWirePinPick: (endpoint: WireEndpoint) => void;
  onConnectWire: (from: WireEndpoint, to: WireEndpoint) => void;
  onReconnectWire: (
    wire: JumperWireMeta,
    draggedEnd: 'from' | 'to',
    target: WireEndpoint,
  ) => void;
  onToggleButton3D: (componentId: string, pressed: boolean) => void;
  simState: SimulationState;
  simLiveStore?: SimLiveStore;
  envInputs: EnvironmentInputs;
  enclosureConfig: EnclosureConfig;
  showEnclosureInSim: boolean;
  viewPresentation: ViewPresentation;
  explodeAmount: number;
  qualityMode?: WorkbenchQualityMode;
  wireOpacityMode?: WireOpacityMode;
  cameraPresetTrigger: { preset: CameraPreset; seq: number } | null;
  focusTargetTrigger: { target: SelectionTarget; seq: number } | null;
  inspectSubparts?: boolean;
  highlightedPinLabel?: string | null;
  highlightedCompId?: string | null;
  onSmartInsertCode?: (spec: SmartInsertSpec) => void;
  onCursorInsertCode?: (snippet: string, summary: string) => void;
  onDeleteTarget?: (target: SelectionTarget) => void;
  onEnclosureBuilt?: (built: BuiltEnclosureGeometries, metrics: EnclosureMetrics) => void;
  captureViewportRef?: React.MutableRefObject<((cameraPreset?: string) => string | null) | null>;
  wireRoutes?: Record<string, WireRouteSpec>;
  wireClips?: WireClipAnchor[];
  wireFitReport?: WireClearanceReport | null;
  clipPlaceMode?: boolean;
  onUpdateWireRoute?: (wireId: string, spec: WireRouteSpec | null) => void;
  onAddWireClip?: (xMm: number, zMm: number) => void;
  onMoveWireClip?: (id: string, xMm: number, zMm: number) => void;
  onDeleteWireClip?: (id: string) => void;
}

interface ProjectedCallout {
  key: string;
  info: HoverCalloutInfo;
  anchorX: number;
  anchorY: number;
  cardX: number;
  cardY: number;
  cardSide: 'left' | 'right';
  viewportW: number;
  viewportH: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  badge: string;
  title: string;
  subtitle: string;
  accentColor: string;
  smartSpec?: SmartInsertSpec;
  cursorSnippet?: string;
  selectionTarget?: SelectionTarget;
  canDelete: boolean;
  wireContext?: {
    wireId: string;
    hitPointLocal?: { xMm: number; yMm: number; zMm: number };
  };
  clipId?: string;
  groundPoint?: { xMm: number; zMm: number };
}

const CAMERA_PRESETS: Record<
  CameraPreset,
  { pos: [number, number, number]; target: [number, number, number] }
> = {
  iso: { pos: [82, 88, 108], target: [0, 8, 0] },
  top: { pos: [0, 148, 2], target: [0, 4, 0] },
  front: { pos: [0, 38, 134], target: [0, 12, 0] },
  side: { pos: [132, 42, 0], target: [0, 12, 0] },
  enclosure: { pos: [128, 132, 156], target: [0, 18, -8] },
  print_bed: { pos: [0, 240, 228], target: [0, 4, 0] },
};

export default function Workbench3D({
  lang = 'th',
  mode,
  interactionTool,
  boardPresent,
  boardPose,
  components,
  extraWires,
  selection,
  pendingWireFrom,
  onSelect,
  onMoveBoard,
  onMoveComponent,
  onTransformComponent,
  onWirePinPick,
  onConnectWire,
  onReconnectWire,
  onToggleButton3D,
  simState,
  simLiveStore,
  envInputs,
  enclosureConfig,
  showEnclosureInSim,
  viewPresentation,
  explodeAmount,
  qualityMode = 'auto',
  wireOpacityMode = 'solid',
  cameraPresetTrigger,
  focusTargetTrigger,
  inspectSubparts = false,
  highlightedPinLabel = null,
  highlightedCompId = null,
  onSmartInsertCode,
  onCursorInsertCode,
  onDeleteTarget,
  onEnclosureBuilt,
  captureViewportRef,
  wireRoutes = {},
  wireClips = [],
  wireFitReport = null,
  clipPlaceMode = false,
  onUpdateWireRoute,
  onAddWireClip,
  onMoveWireClip,
  onDeleteWireClip,
}: Workbench3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const captureViewportRefHolder = useRef(captureViewportRef);
  useEffect(() => {
    captureViewportRefHolder.current = captureViewportRef;
  }, [captureViewportRef]);
  const calloutSvgRef = useRef<SVGSVGElement | null>(null);
  const calloutPolyRef = useRef<SVGPolylineElement | null>(null);
  const calloutRingOuterRef = useRef<SVGCircleElement | null>(null);
  const calloutRingInnerRef = useRef<SVGCircleElement | null>(null);
  const calloutCardRef = useRef<HTMLDivElement | null>(null);
  const hoverLabelRef = useRef<HTMLDivElement | null>(null);

  const [calloutData, setCalloutData] = useState<{ key: string; info: HoverCalloutInfo } | null>(
    null,
  );
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const viewportMetricsRef = useRef({ left: 0, top: 0, w: 900, h: 640 });
  const cardSizeRef = useRef({ w: 272, h: 108 });
  const hoverLabelSizeRef = useRef({ w: 120, h: 24 });
  const hoverStateRef = useRef<{
    text: string | null;
    labelVisible: boolean;
    cursor: string | null;
    calloutKey: string | null;
    calloutVisible: boolean;
    lastViewportKey: string;
  }>({
    text: null,
    labelVisible: false,
    cursor: null,
    calloutKey: null,
    calloutVisible: false,
    lastViewportKey: '',
  });

  const callbacksRef = useRef({
    onSelect,
    onMoveBoard,
    onMoveComponent,
    onTransformComponent,
    onWirePinPick,
    onConnectWire,
    onReconnectWire,
    onToggleButton3D,
    onSmartInsertCode,
    onCursorInsertCode,
    onDeleteTarget,
    onEnclosureBuilt,
    onUpdateWireRoute,
    onAddWireClip,
    onMoveWireClip,
    onDeleteWireClip,
  });

  const liveStateRef = useRef({
    lang,
    mode,
    interactionTool,
    boardPresent,
    boardPose,
    components,
    extraWires,
    selection,
    pendingWireFrom,
    simState: simLiveStore ? simLiveStore.getState() : simState,
    envInputs,
    enclosureConfig,
    showEnclosureInSim,
    viewPresentation,
    explodeAmount,
    qualityMode,
    wireOpacityMode,
    inspectSubparts,
    highlightedPinLabel,
    highlightedCompId,
    wireRoutes,
    wireClips,
    wireFitReport,
    clipPlaceMode,
  });

  useEffect(() => {
    callbacksRef.current = {
      onSelect,
      onMoveBoard,
      onMoveComponent,
      onTransformComponent,
      onWirePinPick,
      onConnectWire,
      onReconnectWire,
      onToggleButton3D,
      onSmartInsertCode,
      onCursorInsertCode,
      onDeleteTarget,
      onEnclosureBuilt,
      onUpdateWireRoute,
      onAddWireClip,
      onMoveWireClip,
      onDeleteWireClip,
    };
  }, [
    onSelect,
    onMoveBoard,
    onMoveComponent,
    onTransformComponent,
    onWirePinPick,
    onConnectWire,
    onReconnectWire,
    onToggleButton3D,
    onSmartInsertCode,
    onCursorInsertCode,
    onDeleteTarget,
    onEnclosureBuilt,
    onUpdateWireRoute,
    onAddWireClip,
    onMoveWireClip,
    onDeleteWireClip,
  ]);

  useEffect(() => {
    liveStateRef.current = {
      lang,
      mode,
      interactionTool,
      boardPresent,
      boardPose,
      components,
      extraWires,
      selection,
      pendingWireFrom,
      simState: simLiveStore ? simLiveStore.getState() : simState,
      envInputs,
      enclosureConfig,
      showEnclosureInSim,
      viewPresentation,
      explodeAmount,
      qualityMode,
      wireOpacityMode,
      inspectSubparts,
      highlightedPinLabel,
      highlightedCompId,
      wireRoutes,
      wireClips,
      wireFitReport,
      clipPlaceMode,
    };
  }, [
    lang,
    mode,
    interactionTool,
    boardPresent,
    boardPose,
    components,
    extraWires,
    selection,
    pendingWireFrom,
    simState,
    simLiveStore,
    envInputs,
    enclosureConfig,
    showEnclosureInSim,
    viewPresentation,
    explodeAmount,
    qualityMode,
    wireOpacityMode,
    inspectSubparts,
    highlightedPinLabel,
    highlightedCompId,
    wireRoutes,
    wireClips,
    wireFitReport,
    clipPlaceMode,
  ]);

  const sceneCtrlRef = useRef<{
    rebuildCircuit: () => void;
    rebuildEnclosure: () => void;
    updateSimulationVisuals: () => void;
    updateSelectionVisuals: () => void;
    syncRenderQuality: () => void;
    applyCameraPreset: (preset: CameraPreset) => void;
    focusOnTarget: (target: SelectionTarget) => void;
    requestRender: () => void;
  } | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    const computePixelRatio = () => {
      if (isSoftwareGl || liveStateRef.current.qualityMode === 'perf') return 1;
      const rect = container.getBoundingClientRect();
      const viewportScale =
        container.clientWidth > 0
          ? Math.max(1, container.clientWidth / Math.max(1, rect.width))
          : 1;
      return Math.min(2, Math.max(1.5, window.devicePixelRatio * viewportScale));
    };

    const width = container.clientWidth || 900;
    const height = container.clientHeight || 640;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    const pixelRatio = computePixelRatio();
    let lastQualityPixelRatio = pixelRatio;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl && liveStateRef.current.qualityMode !== 'perf';
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    setModelMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());

    const outlinePass = new CadOutlinePass(renderer, isSoftwareGl, {
      lineColor: '#151a2c',
      thickness: 1.05,
      opacity: 0.9,
    });
    outlinePass.setSize(width, height, pixelRatio);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf2e8da);
    scene.fog = new THREE.Fog(0xf2e8da, 240, 480);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.5, 850);
    camera.position.set(...CAMERA_PRESETS.iso.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS.iso.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 24;
    controls.maxDistance = 310;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;

    // captureViewportRefHolder.current is wired below once applyTransforms & renderViewport are ready.

    const hemi = new THREE.HemisphereLight(0xf1f5f9, 0xd6d0c4, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e6, 1.55);
    keyLight.position.set(75, 130, 85);
    keyLight.castShadow = !isSoftwareGl && liveStateRef.current.qualityMode !== 'perf';
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -120;
    keyLight.shadow.camera.right = 120;
    keyLight.shadow.camera.top = 120;
    keyLight.shadow.camera.bottom = -120;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xe0f2fe, 0.55);
    rimLight.position.set(-85, 65, -75);
    scene.add(rimLight);

    let currentGridHalf = 130;
    let currentShadowHalf = 120;
    let deskGeo = new THREE.PlaneGeometry(520, 520);
    const deskMat = new THREE.ShadowMaterial({
      color: 0x3b2f20,
      opacity: 0.14,
    });
    const deskMesh = new THREE.Mesh(deskGeo, deskMat);
    deskMesh.rotation.x = -Math.PI / 2;
    deskMesh.position.y = -0.04;
    deskMesh.receiveShadow = true;
    deskMesh.layers.set(1);
    scene.add(deskMesh);

    let gridHelper = new THREE.GridHelper(260, 26, 0xd6c6af, 0xd6c6af);
    gridHelper.position.y = 0.01;
    gridHelper.layers.set(1);
    scene.add(gridHelper);

    const disposeGridHelper = (gh: THREE.GridHelper) => {
      gh.geometry.dispose();
      if (Array.isArray(gh.material)) {
        gh.material.forEach((m) => m.dispose());
      } else {
        gh.material.dispose();
      }
    };

    const syncWorkspaceExtent = () => {
      const st = liveStateRef.current;
      let maxExtent = 80;
      if (st.boardPresent) {
        const bp = st.boardPose;
        const { halfW, halfL } = getEsp32Footprint(bp);
        maxExtent = Math.max(maxExtent, Math.abs(bp.xMm) + halfW, Math.abs(bp.zMm) + halfL);
      }
      for (const comp of st.components) {
        const { halfW, halfL } = getComponentFootprint(comp);
        maxExtent = Math.max(
          maxExtent,
          Math.abs(comp.xMm) + halfW,
          Math.abs(comp.zMm) + halfL,
        );
      }
      if (currentBuilt?.bounds) {
        const b = currentBuilt.bounds;
        maxExtent = Math.max(
          maxExtent,
          Math.abs(b.centerXMm) + b.outerWidthMm * 0.5,
          Math.abs(b.centerZMm) + b.outerLengthMm * 0.5,
        );
      }

      const nextShadowHalf = Math.min(340, Math.max(95, Math.round(maxExtent * 1.15)));
      if (Math.abs(nextShadowHalf - currentShadowHalf) >= 8) {
        currentShadowHalf = nextShadowHalf;
        keyLight.shadow.camera.left = -nextShadowHalf;
        keyLight.shadow.camera.right = nextShadowHalf;
        keyLight.shadow.camera.top = nextShadowHalf;
        keyLight.shadow.camera.bottom = -nextShadowHalf;
        keyLight.shadow.camera.updateProjectionMatrix();
      }

      // Snap half-size in 40mm steps starting at 130mm so size = reqHalf * 2 stays cleanly divisible by 10mm
      const reqHalf = Math.min(
        1300,
        130 + Math.ceil(Math.max(0, maxExtent - 80) / 40) * 40,
      );
      if (reqHalf === currentGridHalf) return;
      currentGridHalf = reqHalf;

      scene.remove(gridHelper);
      disposeGridHelper(gridHelper);
      gridHelper = new THREE.GridHelper(reqHalf * 2, (reqHalf * 2) / 10, 0xd6c6af, 0xd6c6af);
      gridHelper.position.y = 0.01;
      gridHelper.layers.set(1);
      scene.add(gridHelper);

      deskGeo.dispose();
      deskGeo = new THREE.PlaneGeometry(reqHalf * 4, reqHalf * 4);
      deskMesh.geometry = deskGeo;

      if (scene.fog instanceof THREE.Fog) {
        scene.fog.near = Math.max(240, reqHalf * 1.9);
        scene.fog.far = Math.max(480, reqHalf * 3.8);
      }
      controls.maxDistance = Math.max(310, reqHalf * 2.5);
      camera.far = Math.max(850, reqHalf * 5);
      camera.updateProjectionMatrix();
    };

    const bedOutlineGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(220, 0.2, 220));
    const bedOutlineMat = new THREE.LineBasicMaterial({
      color: 0xea580c,
      transparent: true,
      opacity: 0.45,
    });
    const bedOutline = new THREE.LineSegments(bedOutlineGeo, bedOutlineMat);
    bedOutline.position.y = 0.1;
    bedOutline.visible = false;
    bedOutline.layers.set(1);
    scene.add(bedOutline);

    const circuitRoot = new THREE.Group();
    const enclosureRoot = new THREE.Group();
    scene.add(circuitRoot, enclosureRoot);

    interface CompHandleEntry {
      handle: ComponentVisualHandle;
      comp: PlacedComponent;
      topoKey: string;
      localBox: THREE.Box3;
    }

    let esp32Handles: Esp32BoardHandles | null = null;
    const esp32LocalBox = new THREE.Box3();
    const compHandlesMap = new Map<string, CompHandleEntry>();
    let wireHandles: JumperWireHandle[] = [];
    let splitterHandles: PinSplitterVisualHandle[] = [];
    let clipHandles: Array<{ id: string; mesh: THREE.Group; dispose: () => void }> = [];
    const wiresGroup = new THREE.Group();
    circuitRoot.add(wiresGroup);
    const wireClipsGroup = new THREE.Group();
    circuitRoot.add(wireClipsGroup);
    const waypointHandlesGroup = new THREE.Group();
    circuitRoot.add(waypointHandlesGroup);
    const hazardMarkersGroup = new THREE.Group();
    circuitRoot.add(hazardMarkersGroup);
    const netlistCache = createNetlistCache();

    // Shared sculpting gizmo geometries & materials for selected-wire waypoints & hazard markers
    const wpSphereGeo = new THREE.SphereGeometry(1.65, 16, 12);
    const wpPickGeo = new THREE.SphereGeometry(2.85, 10, 8);
    const wpConeGeo = new THREE.ConeGeometry(1.2, 2.7, 12);
    const wpStemGeo = new THREE.CylinderGeometry(0.16, 0.16, 1.0, 6);
    const wpSphereMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
    const wpSeedMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.85 });
    const wpLiftMat = new THREE.MeshBasicMaterial({ color: 0xea580c });
    const wpStemMat = new THREE.MeshBasicMaterial({ color: 0xd97706, transparent: true, opacity: 0.55 });
    const wpPickMat = new THREE.MeshBasicMaterial({ visible: false });
    const hazardBeaconGeo = new THREE.SphereGeometry(1.85, 14, 10);
    const hazardBeaconMat = new THREE.MeshBasicMaterial({
      color: 0xef4444,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });

    const getWireMetaWireId = (meta?: JumperWireMeta): string | null => {
      if (!meta) return null;
      return meta.kind === 'pinMap'
        ? makePinMapWireId(meta.compId, meta.pinKey)
        : makeExtraWireId(meta.wireId);
    };

    let activeDragBoardPose: BoardPose | null = null;
    let activeDragComp: PlacedComponent | null = null;
    const compTopologyKey = (c: PlacedComponent) =>
      `${c.id}|${c.type}|${c.cadAssetId ?? ''}|${c.color ?? ''}`;
    const getEffectiveBoardPose = (): BoardPose =>
      activeDragBoardPose ?? liveStateRef.current.boardPose;
    const getEffectiveComponents = (): PlacedComponent[] => {
      const base = liveStateRef.current.components;
      if (!activeDragComp) return base;
      const moved = activeDragComp;
      return base.map((c) => (c.id === moved.id ? moved : c));
    };

    // Selection ring (unit radius 1.0, scaled dynamically to match object footprint)
    const selRingGeo = new THREE.RingGeometry(0.92, 1.04, 40);
    const selRingMat = new THREE.MeshBasicMaterial({
      color: 0xea580c,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
    });
    const selRing = new THREE.Mesh(selRingGeo, selRingMat);
    selRing.rotation.x = -Math.PI / 2;
    selRing.position.y = 0.25;
    selRing.visible = false;
    selRing.layers.set(1);
    circuitRoot.add(selRing);

    // Pin markers (selected start pin + hovered pin highlight)
    const wireMarkerGeo = new THREE.TorusGeometry(1.7, 0.35, 10, 24);
    const wireMarkerMat = new THREE.MeshBasicMaterial({ color: 0xea580c });
    const wireMarker = new THREE.Mesh(wireMarkerGeo, wireMarkerMat);
    wireMarker.rotation.x = Math.PI / 2;
    wireMarker.visible = false;
    wireMarker.layers.set(1);
    circuitRoot.add(wireMarker);

    const hoverRingGeo = new THREE.TorusGeometry(1.55, 0.3, 10, 24);
    const hoverRingMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9 });
    const hoverRing = new THREE.Mesh(hoverRingGeo, hoverRingMat);
    hoverRing.rotation.x = Math.PI / 2;
    hoverRing.visible = false;
    hoverRing.layers.set(1);
    circuitRoot.add(hoverRing);

    // Subtle floor highlight ring for hovered component (Learn-ESP32 selective lift highlight)
    const hoverCompRingGeo = new THREE.RingGeometry(0.93, 1.03, 40);
    const hoverCompRingMat = new THREE.MeshBasicMaterial({
      color: 0x0284c7,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.65,
    });
    const hoverCompRing = new THREE.Mesh(hoverCompRingGeo, hoverCompRingMat);
    hoverCompRing.rotation.x = -Math.PI / 2;
    hoverCompRing.position.y = 0.22;
    hoverCompRing.visible = false;
    hoverCompRing.layers.set(1);
    circuitRoot.add(hoverCompRing);

    // Pooled 3D pin-mating status ring (emerald=seated, amber=partial/obstructed, red=short-circuit risk)
    const matingRingGeo = new THREE.RingGeometry(0.982, 1.0, 64);
    const matingRingMat = new THREE.MeshBasicMaterial({
      color: 0x10b981,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.75,
    });
    const matingRing = new THREE.Mesh(matingRingGeo, matingRingMat);
    matingRing.rotation.x = -Math.PI / 2;
    matingRing.position.y = 8.32;
    matingRing.visible = false;
    matingRing.layers.set(1);
    circuitRoot.add(matingRing);

    // UI-to-3D highlight beacons (lit when user hovers a Pinout row or Code Snippet chip)
    const uiBeaconPinGeo = new THREE.TorusGeometry(2.15, 0.44, 12, 28);
    const uiBeaconPinMat = new THREE.MeshBasicMaterial({ color: 0xea580c });
    const uiBeaconPin = new THREE.Mesh(uiBeaconPinGeo, uiBeaconPinMat);
    uiBeaconPin.rotation.x = Math.PI / 2;
    uiBeaconPin.visible = false;
    uiBeaconPin.layers.set(1);
    circuitRoot.add(uiBeaconPin);

    const uiBeaconCompGeo = new THREE.RingGeometry(0.91, 1.08, 40);
    const uiBeaconCompMat = new THREE.MeshBasicMaterial({
      color: 0xea580c,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    });
    const uiBeaconComp = new THREE.Mesh(uiBeaconCompGeo, uiBeaconCompMat);
    uiBeaconComp.rotation.x = -Math.PI / 2;
    uiBeaconComp.position.y = 0.28;
    uiBeaconComp.visible = false;
    uiBeaconComp.layers.set(1);
    circuitRoot.add(uiBeaconComp);

    // Preallocated 2D Wireless Signal Waves (Wi-Fi STA, SoftAP & ESP-NOW concentric floor rings + TX->RX pulses)
    const wirelessWavesGroup = new THREE.Group();
    circuitRoot.add(wirelessWavesGroup);
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const MAX_WIRELESS_EMITTERS = 8;
    const RINGS_PER_EMITTER = 3;
    const MAX_WIRELESS_PULSES = 6;
    const wirelessRingGeo = new THREE.RingGeometry(0.86, 1.0, 64);
    const wirelessPulseGeo = new THREE.RingGeometry(0.45, 1.0, 32);
    const wirelessEmitterRings: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
    for (let i = 0; i < MAX_WIRELESS_EMITTERS * RINGS_PER_EMITTER; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x059669,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(wirelessRingGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.24;
      mesh.renderOrder = 10;
      mesh.visible = false;
      mesh.layers.set(1);
      wirelessWavesGroup.add(mesh);
      wirelessEmitterRings.push({ mesh, mat });
    }
    const wirelessPacketPulses: Array<{ mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial }> = [];
    for (let i = 0; i < MAX_WIRELESS_PULSES; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xea580c,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(wirelessPulseGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.y = 0.28;
      mesh.renderOrder = 11;
      mesh.visible = false;
      mesh.layers.set(1);
      wirelessWavesGroup.add(mesh);
      wirelessPacketPulses.push({ mesh, mat });
    }

    // Interactive 3-Axis 360° Rotation + Vertical Y-Lift CAD Gizmo (shown in 'rotate' tool mode)
    const rotGizmoGroup = new THREE.Group();
    rotGizmoGroup.visible = false;
    const gizmoRingGeo = new THREE.TorusGeometry(1.0, 0.014, 14, 72);
    const gizmoPickRingGeo = new THREE.TorusGeometry(1.0, 0.095, 8, 40);
    const gizmoPickMat = new THREE.MeshBasicMaterial({ visible: false });
    const gizmoMatX = new THREE.MeshBasicMaterial({ color: 0xef4444, transparent: true, opacity: 0.82, depthTest: false });
    const gizmoMatY = new THREE.MeshBasicMaterial({ color: 0x16a34a, transparent: true, opacity: 0.82, depthTest: false });
    const gizmoMatZ = new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.82, depthTest: false });
    const gizmoMatLift = new THREE.MeshBasicMaterial({ color: 0xea580c, transparent: true, opacity: 0.92, depthTest: false });

    const makeGizmoRing = (
      axis: 'x' | 'y' | 'z',
      mat: THREE.MeshBasicMaterial,
      rotX: number,
      rotY: number,
    ) => {
      const vis = new THREE.Mesh(gizmoRingGeo, mat);
      vis.rotation.set(rotX, rotY, 0);
      vis.layers.set(1);
      vis.renderOrder = 22;
      vis.userData.gizmoAxis = axis;
      const pick = new THREE.Mesh(gizmoPickRingGeo, gizmoPickMat);
      pick.rotation.set(rotX, rotY, 0);
      pick.layers.set(1);
      pick.userData.gizmoAxis = axis;
      rotGizmoGroup.add(vis, pick);
      return vis;
    };
    const gizmoRingX = makeGizmoRing('x', gizmoMatX, 0, Math.PI / 2);
    const gizmoRingY = makeGizmoRing('y', gizmoMatY, Math.PI / 2, 0);
    const gizmoRingZ = makeGizmoRing('z', gizmoMatZ, 0, 0);

    // Vertical Y-Lift stem + arrow cone on top of the sphere
    const gizmoLiftStemGeo = new THREE.CylinderGeometry(0.015, 0.015, 0.34, 10);
    const gizmoLiftConeGeo = new THREE.ConeGeometry(0.072, 0.17, 14);
    const gizmoLiftPickGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.62, 10);
    const gizmoLiftStem = new THREE.Mesh(gizmoLiftStemGeo, gizmoMatLift);
    gizmoLiftStem.position.y = 1.15;
    gizmoLiftStem.layers.set(1);
    gizmoLiftStem.renderOrder = 23;
    gizmoLiftStem.userData.gizmoAxis = 'lift';
    const gizmoLiftCone = new THREE.Mesh(gizmoLiftConeGeo, gizmoMatLift);
    gizmoLiftCone.position.y = 1.38;
    gizmoLiftCone.layers.set(1);
    gizmoLiftCone.renderOrder = 23;
    gizmoLiftCone.userData.gizmoAxis = 'lift';
    const gizmoLiftPick = new THREE.Mesh(gizmoLiftPickGeo, gizmoPickMat);
    gizmoLiftPick.position.y = 1.26;
    gizmoLiftPick.layers.set(1);
    gizmoLiftPick.userData.gizmoAxis = 'lift';
    rotGizmoGroup.add(gizmoLiftStem, gizmoLiftCone, gizmoLiftPick);
    circuitRoot.add(rotGizmoGroup);

    let hoveredGizmoAxis: 'x' | 'y' | 'z' | 'lift' | null = null;
    const syncGizmoHighlight = (axis: 'x' | 'y' | 'z' | 'lift' | null) => {
      hoveredGizmoAxis = axis;
      gizmoMatX.color.setHex(axis === 'x' ? 0xfca5a5 : 0xef4444);
      gizmoMatY.color.setHex(axis === 'y' ? 0x86efac : 0x16a34a);
      gizmoMatZ.color.setHex(axis === 'z' ? 0x93c5fd : 0x2563eb);
      gizmoMatLift.color.setHex(axis === 'lift' ? 0xfdba74 : 0xea580c);
      gizmoMatX.opacity = axis === 'x' ? 1 : 0.82;
      gizmoMatY.opacity = axis === 'y' ? 1 : 0.82;
      gizmoMatZ.opacity = axis === 'z' ? 1 : 0.82;
      gizmoMatLift.opacity = axis === 'lift' ? 1 : 0.92;
      gizmoRingX.scale.setScalar(axis === 'x' ? 1.04 : 1);
      gizmoRingY.scale.setScalar(axis === 'y' ? 1.04 : 1);
      gizmoRingZ.scale.setScalar(axis === 'z' ? 1.04 : 1);
    };

    // Live rubber-band 3D preview wire during click-drag wiring
    const previewWireMat = new THREE.MeshStandardMaterial({
      color: 0xea580c,
      emissive: 0xea580c,
      emissiveIntensity: 0.5,
      roughness: 0.35,
    });
    let previewWireMesh: THREE.Mesh | null = null;

    let baseMesh: THREE.Mesh | null = null;
    let lidMesh: THREE.Mesh | null = null;
    let mountsMesh: THREE.Mesh | null = null;
    let currentBuilt: BuiltEnclosureGeometries | null = null;

    const baseMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(liveStateRef.current.enclosureConfig.caseColorHex),
      roughness: 0.58,
      metalness: 0.08,
    });
    const lidMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(liveStateRef.current.enclosureConfig.lidColorHex),
      roughness: 0.42,
      metalness: 0.06,
      transparent: false,
      opacity: 1,
    });
    const mountsMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0F766E'),
      roughness: 0.5,
      metalness: 0.12,
    });

    let curExplode = liveStateRef.current.explodeAmount;
    let camTransition: { targetPos: THREE.Vector3; targetLook: THREE.Vector3 } | null = null;
    let followTarget: SelectionTarget = null;
    let lastFollowPos: THREE.Vector3 | null = null;
    let hoveredCompId: string | null = null;
    let hoveredIsEsp32 = false;
    let hoveredSubpartId: Esp32SubpartId | null = null;
    let hoveredCompSubpart: { compId: string; subpartKey: string } | null = null;
    const hoverLifts = new Map<string, number>();
    const subpartLifts = new Map<string, number>();
    const compSubpartLifts = new Map<string, number>();
    const pressedKeys = new Set<string>();

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      let polls = 0;
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        polls++;
        if (sync) gl.flush();
        const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (state === gl.UNSIGNALED && polls < 16) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function updatePreviewWire(
      startLocal: THREE.Vector3 | null,
      endLocal: THREE.Vector3 | null,
      startNormal?: THREE.Vector3,
      endNormal?: THREE.Vector3,
      obstacles?: WireObstacleBox[],
    ) {
      if (previewWireMesh) {
        circuitRoot.remove(previewWireMesh);
        previewWireMesh.geometry.dispose();
        previewWireMesh = null;
      }
      if (!startLocal || !endLocal) return;
      if (startLocal.distanceTo(endLocal) < 0.5) return;
      const curve = buildWireCurve(startLocal, endLocal, startNormal, endNormal, obstacles);
      const geo = new THREE.TubeGeometry(curve, 32, 0.52, 8, false);
      previewWireMesh = new THREE.Mesh(geo, previewWireMat);
      previewWireMesh.layers.set(1);
      circuitRoot.add(previewWireMesh);
    }

    // Pre-allocated scratch math objects (zero allocations during drag / hover / focus)
    const _tmpVecA = new THREE.Vector3();
    const _tmpVecB = new THREE.Vector3();
    const _tmpVecC = new THREE.Vector3();
    const _tmpBox = new THREE.Box3();
    const _rayBox = new THREE.Box3();
    const _localBoxMat = new THREE.Matrix4();
    const _tmpCenter = new THREE.Vector3();
    const _tmpSize = new THREE.Vector3();
    const _tmpDir = new THREE.Vector3();
    const _tmpUpVec = new THREE.Vector3(0, 1, 0);
    const _tmpZVec = new THREE.Vector3(0, 0, 1);
    const _tmpMatInv = new THREE.Matrix4();

    function computeGroupLocalBox(grp: THREE.Object3D, out: THREE.Box3) {
      const px = grp.position.x;
      const py = grp.position.y;
      const pz = grp.position.z;
      const qx = grp.quaternion.x;
      const qy = grp.quaternion.y;
      const qz = grp.quaternion.z;
      const qw = grp.quaternion.w;
      const sx = grp.scale.x;
      const sy = grp.scale.y;
      const sz = grp.scale.z;
      grp.position.set(0, 0, 0);
      grp.quaternion.identity();
      grp.scale.set(1, 1, 1);
      if (grp.parent) {
        grp.parent.updateWorldMatrix(true, false);
        grp.updateMatrixWorld(true);
        out.setFromObject(grp);
        if (!out.isEmpty()) {
          _localBoxMat.copy(grp.parent.matrixWorld).invert();
          out.applyMatrix4(_localBoxMat);
        }
      } else {
        grp.updateMatrixWorld(true);
        out.setFromObject(grp);
      }
      if (!out.isEmpty()) out.expandByScalar(3.5);
      grp.position.set(px, py, pz);
      grp.quaternion.set(qx, qy, qz, qw);
      grp.scale.set(sx, sy, sz);
      grp.updateMatrixWorld(true);
    }

    function resolveEndpointLocalPose(
      ep: WireEndpoint,
      fallbackSide: 'left' | 'right' = 'right',
    ): { pos: THREE.Vector3; normal: THREE.Vector3 } | null {
      if (ep.kind === 'esp32') {
        if (!esp32Handles || !liveStateRef.current.boardPresent) return null;
        esp32Handles.group.updateMatrix();
        return {
          pos: getEsp32PinWorldLocalPos(ep.pinLabel, fallbackSide).applyMatrix4(esp32Handles.group.matrix),
          normal: _tmpUpVec.clone().applyQuaternion(esp32Handles.group.quaternion).normalize(),
        };
      }
      const entry = compHandlesMap.get(ep.compId);
      const off = entry?.handle.pinOffsets[ep.pinKey];
      if (!entry || !off) return null;
      entry.handle.group.updateMatrix();
      const localNormal = entry.handle.pinNormals?.[ep.pinKey] ?? _tmpUpVec;
      return {
        pos: off.clone().applyMatrix4(entry.handle.group.matrix),
        normal: localNormal.clone().applyQuaternion(entry.handle.group.quaternion).normalize(),
      };
    }

    function resolveEndpointPinKind(ep: WireEndpoint): WireEndPinKind {
      if (ep.kind === 'esp32') return 'male';
      const entry = compHandlesMap.get(ep.compId);
      if (!entry) return 'male';
      const ct = entry.comp.type;
      if (ct === 'breadboard') return 'female';
      if (ct === 'cad_glb' && entry.comp.cadAssetId === 'breadboard-400-style-visual') {
        return 'female';
      }
      if (ct === 'microbit_v2') {
        return ep.pinKey === 'p0' ||
          ep.pinKey === 'p1' ||
          ep.pinKey === 'p2' ||
          ep.pinKey === '3v' ||
          ep.pinKey === 'gnd'
          ? 'alligator'
          : 'edge_pad';
      }
      if (ct === 'arduino_uno' || ct === 'arduino_mega') {
        return ep.pinKey.startsWith('icsp') ? 'male' : 'female';
      }
      if (
        (ct === 'relay' && (ep.pinKey === 'com' || ep.pinKey === 'no' || ep.pinKey === 'nc')) ||
        (ct === 'motor_driver' &&
          (ep.pinKey === 'out_a' || ep.pinKey === 'out_b' || ep.pinKey === 'vcc' || ep.pinKey === 'gnd')) ||
        (ct === 'ina219' && (ep.pinKey === 'vin_p' || ep.pinKey === 'vin_m')) ||
        (ct === 'dc_power_12v' && (ep.pinKey === 'vcc' || ep.pinKey === 'gnd')) ||
        (ct === 'mosfet_driver' && ep.pinKey === 'out')
      ) {
        return 'screw_ferrule';
      }
      return 'male';
    }

    function placeTorusAtPose(
      mesh: THREE.Mesh,
      pos: THREE.Vector3,
      normal: THREE.Vector3,
      offsetMm = 2.2,
    ) {
      mesh.position.copy(pos).addScaledVector(normal, offsetMm);
      setQuaternionFromUnitVectorsSafe(mesh.quaternion, _tmpZVec, normal);
    }

    function syncPumpTankTargets(waterPct: number): Set<string> {
      const fedTankIds = new Set<string>();
      const tanks: Array<{ id: string; comp: PlacedComponent; handle: ComponentVisualHandle }> = [];
      for (const [id, { handle, comp }] of compHandlesMap.entries()) {
        if (comp.type === 'prop_water_tank') {
          tanks.push({ id, comp, handle });
        }
      }
      const waterSurfaceWorldY = 2.9 + (Math.max(0, Math.min(100, waterPct)) / 100) * 28.5;

      for (const { handle, comp } of compHandlesMap.values()) {
        if (comp.type !== 'water_pump' || !handle.setPumpTarget) continue;
        handle.group.updateMatrix();
        const pumpUp = getRotatedUpNormal(
          getEffectiveRotXDeg(comp),
          comp.rotationDeg,
          getEffectiveRotZDeg(comp),
        );
        if (pumpUp.y < 0.65) {
          handle.setPumpTarget(null);
          continue;
        }
        let nearest: (typeof tanks)[number] | null = null;
        let nearestDist = Infinity;
        for (const tk of tanks) {
          const tankUp = getRotatedUpNormal(
            getEffectiveRotXDeg(tk.comp),
            tk.comp.rotationDeg,
            getEffectiveRotZDeg(tk.comp),
          );
          if (tankUp.y < 0.7) continue;
          const d = Math.hypot(tk.comp.xMm - comp.xMm, tk.comp.zMm - comp.zMm);
          if (d <= 95 && d < nearestDist) {
            nearest = tk;
            nearestDist = d;
          }
        }
        if (nearest) {
          fedTankIds.add(nearest.id);
          nearest.handle.group.updateMatrix();
          _tmpMatInv.copy(handle.group.matrix).invert();
          const tankRimCenterInCircuit = new THREE.Vector3(0, 32.0, 0).applyMatrix4(
            nearest.handle.group.matrix,
          );
          const tankRimTopInCircuit = new THREE.Vector3(0, 33.4, 0).applyMatrix4(
            nearest.handle.group.matrix,
          );
          const tankWaterInCircuit = new THREE.Vector3(0, waterSurfaceWorldY, 0).applyMatrix4(
            nearest.handle.group.matrix,
          );
          const targetInPump = tankRimCenterInCircuit.applyMatrix4(_tmpMatInv);
          const tankRimTopLocalY = tankRimTopInCircuit.applyMatrix4(_tmpMatInv).y;
          const waterYInPump = tankWaterInCircuit.applyMatrix4(_tmpMatInv).y;
          handle.setPumpTarget(targetInPump, waterYInPump, tankRimTopLocalY);
        } else {
          handle.setPumpTarget(null);
        }
      }
      return fedTankIds;
    }

    function applyBoardTransform(group: THREE.Object3D, bp: BoardPose) {
      const rotX = getEffectiveRotXDeg(bp);
      const rotZ = getEffectiveRotZDeg(bp);
      const metrics = get3DRotatedBoxMetrics(
        ESP32_BOARD_DIMS.widthMm,
        ESP32_BOARD_DIMS.totalHeightMm,
        ESP32_BOARD_DIMS.lengthMm,
        rotX,
        bp.rotationDeg,
        rotZ,
      );
      group.rotation.order = 'YXZ';
      group.position.set(bp.xMm, metrics.groundLiftY + Math.max(0, bp.yMm ?? 0), bp.zMm);
      group.rotation.set(
        (rotX * Math.PI) / 180,
        (bp.rotationDeg * Math.PI) / 180,
        (rotZ * Math.PI) / 180,
      );
    }

    function applyCompTransform(group: THREE.Object3D, comp: PlacedComponent, liftY = 0) {
      const fp = getComponentFootprintMm(comp);
      const rotX = getEffectiveRotXDeg(comp);
      const rotZ = getEffectiveRotZDeg(comp);
      const metrics = get3DRotatedBoxMetrics(
        fp.width,
        fp.height,
        fp.length,
        rotX,
        comp.rotationDeg,
        rotZ,
      );
      group.rotation.order = 'YXZ';
      group.position.set(
        comp.xMm,
        metrics.groundLiftY + Math.max(0, comp.yMm ?? 0) + liftY,
        comp.zMm,
      );
      group.rotation.set(
        (rotX * Math.PI) / 180,
        (comp.rotationDeg * Math.PI) / 180,
        (rotZ * Math.PI) / 180,
      );
    }

    function rebuildWaypointAndHazardVisuals() {
      waypointHandlesGroup.clear();
      hazardMarkersGroup.clear();
      const st = liveStateRef.current;
      const isPrintBed = st.mode === 'enclosure' && st.viewPresentation === 'print_bed';
      if (isPrintBed) return;

      // Hazard beacons at actual 3D collision points when enclosure check is visible
      const showEnc = st.mode === 'enclosure' || st.showEnclosureInSim;
      if (showEnc && st.wireFitReport && st.wireFitReport.collidingSegments.length > 0) {
        for (const col of st.wireFitReport.collidingSegments) {
          const beacon = new THREE.Mesh(hazardBeaconGeo, hazardBeaconMat);
          beacon.position.set(col.xMm, col.yMm, col.zMm);
          beacon.layers.set(1);
          hazardMarkersGroup.add(beacon);
        }
      }

      const selWireId = selectionTargetToWireId(st.selection);
      if (!selWireId) return;
      const wh = wireHandles.find((w) => getWireMetaWireId(w.meta) === selWireId);
      if (!wh) return;

      const extraWire =
        wh.meta?.kind === 'extra'
          ? st.extraWires.find((ew) => ew.id === (wh.meta as { wireId: string }).wireId)
          : undefined;
      const spec = resolveWireRouteSpec(selWireId, st.wireRoutes, extraWire);
      const hasExplicit = Array.isArray(spec.waypoints) && spec.waypoints.length > 0;
      const displayPts: Array<{ wp: WireWaypoint; isSeed: boolean; idx: number }> = hasExplicit
        ? spec.waypoints!.map((wp, idx) => ({ wp, isSeed: false, idx }))
        : (() => {
            const pts = wh.curvePolyline.points;
            if (pts.length < 3) return [];
            const mid = pts[Math.floor(pts.length / 2)];
            return [
              {
                wp: {
                  xMm: Number(mid.x.toFixed(2)),
                  yMm: Number(mid.y.toFixed(2)),
                  zMm: Number(mid.z.toFixed(2)),
                },
                isSeed: true,
                idx: 0,
              },
            ];
          })();

      for (const item of displayPts) {
        const node = new THREE.Group();
        node.position.set(item.wp.xMm, item.wp.yMm, item.wp.zMm);

        const sphere = new THREE.Mesh(wpSphereGeo, item.isSeed ? wpSeedMat : wpSphereMat);
        sphere.layers.set(1);
        sphere.userData.waypointDrag = {
          wireId: selWireId,
          wpIndex: item.idx,
          isSeed: item.isSeed,
          axis: 'xz',
        };
        const pick = new THREE.Mesh(wpPickGeo, wpPickMat);
        pick.layers.set(1);
        pick.userData.waypointDrag = sphere.userData.waypointDrag;

        // Vertical Y-lift cone arrow sitting 4.2mm directly above waypoint sphere
        const liftCone = new THREE.Mesh(wpConeGeo, wpLiftMat);
        liftCone.position.set(0, 4.2, 0);
        liftCone.layers.set(1);
        liftCone.userData.waypointDrag = {
          wireId: selWireId,
          wpIndex: item.idx,
          isSeed: item.isSeed,
          axis: 'y',
        };

        // Ground drop stem hairline down to y = 0
        const dropH = Math.max(0.5, Math.abs(item.wp.yMm));
        const stem = new THREE.Mesh(wpStemGeo, wpStemMat);
        stem.scale.set(1, dropH, 1);
        stem.position.set(0, item.wp.yMm >= 0 ? -dropH / 2 : dropH / 2, 0);
        stem.layers.set(1);

        node.add(sphere, pick, liftCone, stem);
        waypointHandlesGroup.add(node);
      }
    }

    function updateSelectionVisuals() {
      const st = liveStateRef.current;
      const isPrintBed = st.mode === 'enclosure' && st.viewPresentation === 'print_bed';
      const showEnc = st.mode === 'enclosure' || st.showEnclosureInSim;
      const collidingIds = new Set(
        showEnc && st.wireFitReport
          ? st.wireFitReport.collidingSegments.map((c) => c.wireId)
          : [],
      );
      const bendWarnIds = new Set(
        st.wireFitReport ? st.wireFitReport.bendRadiusWarnings.map((b) => b.wireId) : [],
      );

      // Wire highlight, hazard alert & clarity dimming (supports both pinMap and extraWires)
      const wireBaseOpacity = st.wireOpacityMode === 'dim' ? 0.24 : 1;
      for (const wh of wireHandles) {
        let isWireSel = false;
        if (st.selection?.kind === 'wire' && wh.meta?.kind === 'pinMap') {
          isWireSel =
            wh.meta.compId === st.selection.compId &&
            wh.meta.pinKey === st.selection.pinKey;
        } else if (st.selection?.kind === 'extra_wire' && wh.meta?.kind === 'extra') {
          isWireSel = wh.meta.wireId === st.selection.id;
        }
        const wid = getWireMetaWireId(wh.meta);
        const hazard: 'none' | 'bend' | 'collision' =
          wid && collidingIds.has(wid)
            ? 'collision'
            : wid && bendWarnIds.has(wid)
              ? 'bend'
              : 'none';
        wh.setHighlighted(isWireSel);
        wh.setHazardState?.(hazard);
        wh.setOpacity?.(isWireSel ? 1 : wireBaseOpacity);
      }

      rebuildWaypointAndHazardVisuals();

      if (isPrintBed) {
        selRing.visible = false;
        wireMarker.visible = false;
        matingRing.visible = false;
        return;
      }

      const activeBp = getEffectiveBoardPose();
      const activeCompsForSel = getEffectiveComponents();
      let activeMatingReport: PinMatingReport | null = null;
      let activeMatingCenter: { x: number; z: number; r: number } | null = null;

      if (st.selection?.kind === 'esp32' && st.boardPresent) {
        const { halfW, halfL } = getEsp32Footprint(activeBp);
        const r = Math.hypot(halfW, halfL) + 3.5;
        selRing.visible = true;
        selRing.scale.set(r, r, 1);
        selRing.position.set(activeBp.xMm, 0.25, activeBp.zMm);
        const otherPoses = activeCompsForSel.map((c) => buildHardwareItemPoseFromComponent(c));
        activeMatingReport = evaluatePinMatingForItem(
          buildHardwareItemPoseFromBoard(activeBp),
          otherPoses,
        );
        activeMatingCenter = { x: activeBp.xMm, z: activeBp.zMm, r: Math.max(halfW, halfL) + 1.8 };
      } else if (st.selection?.kind === 'comp') {
        const entry = compHandlesMap.get(st.selection.id);
        if (entry) {
          const { halfW, halfL } = getComponentFootprint(entry.comp);
          const r = Math.max(8, Math.hypot(halfW, halfL) + 3.0);
          selRing.visible = true;
          selRing.scale.set(r, r, 1);
          selRing.position.set(entry.comp.xMm, 0.25, entry.comp.zMm);
          const otherPoses = [
            ...(st.boardPresent ? [buildHardwareItemPoseFromBoard(activeBp)] : []),
            ...activeCompsForSel
              .filter((c) => c.id !== entry.comp.id)
              .map((c) => buildHardwareItemPoseFromComponent(c)),
          ];
          activeMatingReport = evaluatePinMatingForItem(
            buildHardwareItemPoseFromComponent(entry.comp),
            otherPoses,
          );
          activeMatingCenter = {
            x: entry.comp.xMm,
            z: entry.comp.zMm,
            r: Math.max(6, Math.max(halfW, halfL) + 1.6),
          };
        } else {
          selRing.visible = false;
        }
      } else if (st.selection?.kind === 'enclosure' && currentBuilt) {
        const b = currentBuilt.bounds;
        const r = Math.hypot(b.outerWidthMm / 2, b.outerLengthMm / 2) + 3.0;
        selRing.visible = true;
        selRing.scale.set(r, r, 1);
        selRing.position.set(b.centerXMm, 0.25 - circuitRoot.position.y, b.centerZMm);
      } else {
        selRing.visible = false;
      }

      if (
        activeMatingReport &&
        activeMatingCenter &&
        (activeMatingReport.status === 'seated' ||
          activeMatingReport.status === 'partial_obstructed' ||
          activeMatingReport.status === 'short_circuit_risk')
      ) {
        matingRingMat.color.setHex(
          activeMatingReport.status === 'seated'
            ? 0x10b981
            : activeMatingReport.status === 'short_circuit_risk'
              ? 0xef4444
              : 0xf59e0b,
        );
        matingRing.visible = true;
        matingRing.scale.set(activeMatingCenter.r, activeMatingCenter.r, 1);
        matingRing.position.set(activeMatingCenter.x, 8.5, activeMatingCenter.z);
      } else {
        matingRing.visible = false;
      }

      if (st.pendingWireFrom) {
        const p = resolveEndpointLocalPose(st.pendingWireFrom);
        if (p) {
          placeTorusAtPose(wireMarker, p.pos, p.normal, 2.2);
          wireMarker.visible = true;
        } else {
          wireMarker.visible = false;
        }
      } else {
        wireMarker.visible = false;
      }

      // UI-to-3D highlight beacons (from Pinout table or Code Snippet chips)
      if (!isPrintBed && st.highlightedPinLabel && st.boardPresent && esp32Handles) {
        const pinPose = resolveEndpointLocalPose({ kind: 'esp32', pinLabel: st.highlightedPinLabel });
        if (pinPose) {
          placeTorusAtPose(uiBeaconPin, pinPose.pos, pinPose.normal, 2.6);
          uiBeaconPin.visible = true;
        } else {
          uiBeaconPin.visible = false;
        }
      } else {
        uiBeaconPin.visible = false;
      }

      if (!isPrintBed && st.highlightedCompId) {
        const entry = compHandlesMap.get(st.highlightedCompId);
        if (entry) {
          const { halfW, halfL } = getComponentFootprint(entry.comp);
          const r = Math.max(9, Math.hypot(halfW, halfL) + 3.6);
          uiBeaconComp.scale.set(r, r, 1);
          uiBeaconComp.position.set(entry.comp.xMm, 0.28, entry.comp.zMm);
          uiBeaconComp.visible = true;
        } else {
          uiBeaconComp.visible = false;
        }
      } else {
        uiBeaconComp.visible = false;
      }

      // Position and scale 3-axis 360° Rotation + Lift CAD Gizmo when Rotate tool is active
      if (!isPrintBed && st.interactionTool === 'rotate') {
        if (st.selection?.kind === 'esp32' && st.boardPresent) {
          const fp = getEsp32Footprint(activeBp);
          const r = Math.max(20, Math.min(48, Math.hypot(fp.halfW, fp.halfL) * 1.08));
          rotGizmoGroup.position.set(
            activeBp.xMm,
            Math.max(6, fp.heightMm * 0.55) + Math.max(0, activeBp.yMm ?? 0),
            activeBp.zMm,
          );
          rotGizmoGroup.scale.setScalar(r);
          rotGizmoGroup.visible = true;
          selRing.visible = false;
        } else if (st.selection?.kind === 'comp') {
          const entry = compHandlesMap.get(st.selection.id);
          if (entry) {
            const fp = getComponentFootprint(entry.comp);
            const r = Math.max(15, Math.min(54, Math.hypot(fp.halfW, fp.halfL) * 1.12));
            rotGizmoGroup.position.set(
              entry.comp.xMm,
              Math.max(6, fp.heightMm * 0.55) + Math.max(0, entry.comp.yMm ?? 0),
              entry.comp.zMm,
            );
            rotGizmoGroup.scale.setScalar(r);
            rotGizmoGroup.visible = true;
            selRing.visible = false;
          } else {
            rotGizmoGroup.visible = false;
          }
        } else {
          rotGizmoGroup.visible = false;
        }
      } else {
        rotGizmoGroup.visible = false;
      }
    }

    function applyTransforms(dt: number) {
      const st = liveStateRef.current;
      const showEnc = st.mode === 'enclosure' || st.showEnclosureInSim;
      const isPrintBed = st.mode === 'enclosure' && st.viewPresentation === 'print_bed';

      bedOutline.visible = isPrintBed;

      const targetExplode = isPrintBed
        ? 0
        : st.mode === 'enclosure' && st.viewPresentation === 'exploded'
          ? Math.max(0.45, st.explodeAmount)
          : st.explodeAmount;
      curExplode = isSoftwareGl
        ? targetExplode
        : THREE.MathUtils.damp(curExplode, targetExplode, 8, dt);

      const bounds = currentBuilt?.bounds;
      const floorT = st.enclosureConfig.floorThicknessMm;
      const standoff = st.enclosureConfig.includePcbStandoffs
        ? st.enclosureConfig.standoffHeightMm
        : 0.5;

      circuitRoot.visible = !isPrintBed;
      const boardElevateY = showEnc ? floorT + standoff + curExplode * 16 : 3.5;
      circuitRoot.position.y = boardElevateY;

      if (esp32Handles) {
        esp32Handles.group.visible = st.boardPresent;
        applyBoardTransform(esp32Handles.group, getEffectiveBoardPose());
      }

      // Smooth selective hover lift for external hardware components (MCU boards & 400pt breadboards stay grounded so pins/subparts inspect cleanly)
      let liftAnimating = false;
      const boardSubpartsAllowed =
        !isPrintBed &&
        (st.interactionTool !== 'wire' || st.inspectSubparts) &&
        !dragSession &&
        !rotateSession &&
        !wireDragSession;

      const simRunning = st.simState.running || Boolean(st.simState.pumpActive);
      const elapsedSec = lastTime / 1000;

      for (const [id, { handle, comp }] of compHandlesMap.entries()) {
        const canLift = shouldHoverLiftComponent(comp);
        const shouldLift =
          !isPrintBed &&
          canLift &&
          (hoveredCompId === id || st.highlightedCompId === id) &&
          !dragSession &&
          !wireDragSession;
        const targetLift = shouldLift ? 2.6 : 0;
        const curLift = hoverLifts.get(id) ?? 0;
        const nextLift = isSoftwareGl
          ? targetLift
          : THREE.MathUtils.damp(curLift, targetLift, 13, dt);
        hoverLifts.set(id, nextLift);
        applyCompTransform(handle.group, comp, nextLift);
        if (Math.abs(nextLift - targetLift) > 0.025) {
          liftAnimating = true;
        }

        // Tactile pushbuttons and locally pressed controls animate even when simulation is paused;
        // selected directional sensors also gently pulse their radar/sonar wave arcs.
        const buttonAnimating =
          comp.type === 'button' &&
          (Boolean(st.envInputs.buttonStates[id]) || Boolean(localPressedButtons.get(id)) || buttonReleaseAnimating.has(id));
        const sensorWaveAnimating =
          (comp.type === 'hcsr04' || comp.type === 'pir' || comp.type === 'radar') &&
          st.selectionTarget?.kind === 'comp' &&
          st.selectionTarget.id === id;
        if ((simRunning || buttonAnimating || sensorWaveAnimating) && handle.tickVisual) {
          handle.tickVisual(dt, elapsedSec);
          if (buttonAnimating) {
            if (!localPressedButtons.get(id) && !st.envInputs.buttonStates[id]) {
              const rem = (buttonReleaseAnimating.get(id) ?? 0) - dt;
              if (rem <= 0) buttonReleaseAnimating.delete(id);
              else buttonReleaseAnimating.set(id, rem);
            }
            liftAnimating = true;
          } else if (sensorWaveAnimating && !isSoftwareGl) {
            liftAnimating = true;
          }
        }

        // Smooth tactile depression for physical buttons mounted on MCU/SBC boards
        if (handle.buttonPlungers) {
          for (const bp of handle.buttonPlungers) {
            const targetPress = localPressedButtons.get(bp.id) ? 1 : 0;
            const curPress = boardBtnPressLevels.get(bp.id) ?? 0;
            const nextPress = isSoftwareGl
              ? targetPress
              : THREE.MathUtils.damp(curPress, targetPress, 28, Math.max(0.004, dt));
            boardBtnPressLevels.set(bp.id, nextPress);
            bp.mesh.position.y = bp.restY - nextPress * bp.travel;
            if (Math.abs(nextPress - targetPress) > 0.004) {
              liftAnimating = true;
            }
          }
        }

        // Smooth selective micro-lift for individual sub-parts on MCU / Raspberry Pi boards (buttons never lift)
        if (handle.subparts) {
          for (const sub of Object.values(handle.subparts)) {
            const liftKey = `${id}:${sub.key}`;
            const isHoveredSub =
              boardSubpartsAllowed &&
              hoveredCompSubpart?.compId === id &&
              hoveredCompSubpart?.subpartKey === sub.key;
            const targetSubLift = isHoveredSub && !isButtonSubpart(sub.key) ? 2.8 : 0;
            const curSubLift = compSubpartLifts.get(liftKey) ?? 0;
            const nextSubLift = isSoftwareGl
              ? targetSubLift
              : THREE.MathUtils.damp(curSubLift, targetSubLift, 14, dt);
            compSubpartLifts.set(liftKey, nextSubLift);
            sub.group.position.y = sub.baseY + nextSubLift;
            if (Math.abs(nextSubLift - targetSubLift) > 0.025) {
              liftAnimating = true;
            }
          }
        }
      }

      // Smooth selective micro-lift for ESP32 DevKit V1 sub-parts (EN / BOOT buttons animate depression instead of lifting)
      if (esp32Handles) {
        const subpartsAllowed =
          !isPrintBed &&
          st.boardPresent &&
          (st.interactionTool !== 'wire' || st.inspectSubparts) &&
          !dragSession &&
          !wireDragSession;
        for (const sub of Object.values(esp32Handles.subparts)) {
          if (!sub) continue;
          const targetLift =
            subpartsAllowed && hoveredSubpartId === sub.id && !isButtonSubpart(sub.id) ? 3.2 : 0;
          const curLift = subpartLifts.get(sub.id) ?? 0;
          const nextLift = isSoftwareGl
            ? targetLift
            : THREE.MathUtils.damp(curLift, targetLift, 14, dt);
          subpartLifts.set(sub.id, nextLift);
          sub.group.position.y = sub.baseY + nextLift;
          if (Math.abs(nextLift - targetLift) > 0.025) {
            liftAnimating = true;
          }
        }
        for (const btnId of ['__esp32_en__', '__esp32_boot__'] as const) {
          const plunger = esp32Handles.buttonPlungers[btnId];
          if (!plunger) continue;
          const targetPress = localPressedButtons.get(btnId) ? 1 : 0;
          const curPress = boardBtnPressLevels.get(btnId) ?? 0;
          const nextPress = isSoftwareGl
            ? targetPress
            : THREE.MathUtils.damp(curPress, targetPress, 28, Math.max(0.004, dt));
          boardBtnPressLevels.set(btnId, nextPress);
          plunger.mesh.position.y = plunger.restY - nextPress * 0.34;
          if (Math.abs(nextPress - targetPress) > 0.004) {
            liftAnimating = true;
          }
        }
      }

      if (!isPrintBed && hoveredCompId && !dragSession && !wireDragSession) {
        const entry = compHandlesMap.get(hoveredCompId);
        if (entry) {
          const { halfW, halfL } = getComponentFootprint(entry.comp);
          const r = Math.max(8, Math.hypot(halfW, halfL) + 2.4);
          hoverCompRing.visible = true;
          hoverCompRing.scale.set(r, r, 1);
          hoverCompRing.position.set(entry.comp.xMm, 0.22, entry.comp.zMm);
        } else {
          hoverCompRing.visible = false;
        }
      } else {
        hoverCompRing.visible = false;
      }

      enclosureRoot.visible = showEnc;
      if (showEnc && bounds && baseMesh && lidMesh && mountsMesh) {
        const hasLid =
          st.enclosureConfig.style !== 'open_frame' && st.enclosureConfig.lidStyle !== 'none';
        const hasMounts = (mountsMesh.geometry.getAttribute('position')?.count ?? 0) > 0;
        mountsMesh.visible = hasMounts;

        if (isPrintBed) {
          const gap = 14;
          baseMesh.position.set(hasLid ? -(bounds.outerWidthMm / 2 + gap / 2) : 0, 0, 0);
          baseMesh.rotation.set(0, 0, 0);

          mountsMesh.position.copy(baseMesh.position);
          mountsMesh.rotation.set(0, 0, 0);

          lidMesh.visible = hasLid;
          lidMesh.position.set(
            bounds.outerWidthMm / 2 + gap / 2,
            st.enclosureConfig.lidThicknessMm,
            0,
          );
          lidMesh.rotation.set(Math.PI, 0, 0);
        } else {
          baseMesh.position.set(bounds.centerXMm, 0, bounds.centerZMm);
          baseMesh.rotation.set(0, 0, 0);

          mountsMesh.position.set(bounds.centerXMm, curExplode * 6, bounds.centerZMm);
          mountsMesh.rotation.set(0, 0, 0);

          lidMesh.visible = hasLid;
          const lidExplodeLift = curExplode * 34;
          lidMesh.position.set(
            bounds.centerXMm,
            bounds.lidPivotY + lidExplodeLift,
            bounds.centerZMm,
          );
          lidMesh.rotation.set(bounds.lidTiltRad, 0, 0);
        }
      }

      updateSelectionVisuals();

      // Follow focused object when it moves (deferred while actively mouse-dragging to avoid cursor feedback)
      if (followTarget && !dragSession) {
        const hasPos = getTargetWorldAnchor(followTarget, _tmpVecA);
        if (hasPos) {
          if (lastFollowPos) {
            _tmpVecC.copy(_tmpVecA).sub(lastFollowPos);
            if (_tmpVecC.lengthSq() > 1e-4) {
              if (camTransition) {
                camTransition.targetPos.add(_tmpVecC);
                camTransition.targetLook.add(_tmpVecC);
              } else {
                camTransition = {
                  targetPos: camera.position.clone().add(_tmpVecC),
                  targetLook: controls.target.clone().add(_tmpVecC),
                };
              }
            }
          } else {
            lastFollowPos = _tmpVecA.clone();
          }
          lastFollowPos.copy(_tmpVecA);
        }
      }

      // WASD / QE camera translation (using physical key codes so Thai/non-Latin layouts work)
      let wasdActive = false;
      if (pressedKeys.size > 0) {
        const fIn = (pressedKeys.has('KeyW') ? 1 : 0) - (pressedKeys.has('KeyS') ? 1 : 0);
        const rIn = (pressedKeys.has('KeyD') ? 1 : 0) - (pressedKeys.has('KeyA') ? 1 : 0);
        const uIn = (pressedKeys.has('KeyE') ? 1 : 0) - (pressedKeys.has('KeyQ') ? 1 : 0);
        if (fIn !== 0 || rIn !== 0 || uIn !== 0) {
          wasdActive = true;
          camTransition = null;
          followTarget = null;
          lastFollowPos = null;
          const speed = (pressedKeys.has('ShiftLeft') || pressedKeys.has('ShiftRight') ? 175 : 95) * dt;
          _tmpDir.copy(controls.target).sub(camera.position);
          _tmpDir.y = 0;
          if (_tmpDir.lengthSq() < 1e-5) _tmpDir.set(0, 0, -1);
          _tmpDir.normalize();
          _tmpVecA.crossVectors(_tmpDir, camera.up).normalize();
          _tmpVecB.set(0, 0, 0);
          _tmpVecB.addScaledVector(_tmpDir, fIn);
          _tmpVecB.addScaledVector(_tmpVecA, rIn);
          if (_tmpVecB.lengthSq() > 1e-5) _tmpVecB.normalize().multiplyScalar(speed);
          _tmpVecB.y = uIn * speed * 0.75;

          const nextTargetY = Math.max(0, Math.min(200, controls.target.y + _tmpVecB.y));
          const actualDy = nextTargetY - controls.target.y;
          _tmpVecB.y = actualDy;

          camera.position.add(_tmpVecB);
          controls.target.add(_tmpVecB);
          const panLimit = Math.max(260, currentGridHalf * 1.6);
          const camLimit = Math.max(340, currentGridHalf * 2.2);
          camera.position.x = THREE.MathUtils.clamp(camera.position.x, -camLimit, camLimit);
          camera.position.z = THREE.MathUtils.clamp(camera.position.z, -camLimit, camLimit);
          camera.position.y = Math.max(6, Math.min(camLimit, camera.position.y));
          controls.target.x = THREE.MathUtils.clamp(controls.target.x, -panLimit, panLimit);
          controls.target.z = THREE.MathUtils.clamp(controls.target.z, -panLimit, panLimit);
        }
      }

      if (camTransition) {
        if (isSoftwareGl) {
          camera.position.copy(camTransition.targetPos);
          controls.target.copy(camTransition.targetLook);
          camTransition = null;
        } else {
          const factor = 1 - Math.exp(-8 * dt);
          camera.position.lerp(camTransition.targetPos, factor);
          controls.target.lerp(camTransition.targetLook, factor);
          if (
            camera.position.distanceTo(camTransition.targetPos) < 0.3 &&
            controls.target.distanceTo(camTransition.targetLook) < 0.25
          ) {
            camTransition = null;
          }
        }
      }

      // Update 2D expanding Wi-Fi / SoftAP / ESP-NOW wireless wave rings on the workbench floor
      let wirelessAnimating = false;
      if (isPrintBed || !st.simState.running) {
        wirelessWavesGroup.visible = false;
      } else {
        wirelessWavesGroup.visible = true;
        const effectiveComps = getEffectiveComponents();
        const effectiveBp = getEffectiveBoardPose();
        const emitters: Array<{ id: string; xMm: number; zMm: number; baseRadius: number; color: number }> = [];

        const packets = st.simState.espNowPackets ?? [];
        const mainHasEspNow = Boolean(st.simState.espNowActive) || packets.some((p) => p.fromBoardId === 'esp32');
        const mainHasWifi = Boolean(st.simState.wifiConnected);
        const mainHasAp = Boolean(st.simState.wifiApActive);
        if (st.boardPresent && (mainHasWifi || mainHasAp || mainHasEspNow)) {
          const fp = getEsp32Footprint(effectiveBp);
          const baseRadius = Math.max(20, Math.hypot(fp.halfW, fp.halfL) * 0.90);
          const color = mainHasAp && !mainHasWifi ? 0x0284c7 : mainHasWifi ? 0x059669 : 0xea580c;
          emitters.push({ id: 'esp32', xMm: effectiveBp.xMm, zMm: effectiveBp.zMm, baseRadius, color });
        }

        const macToBoardId = new Map<string, string>();
        macToBoardId.set('24:0A:C4:00:00:01', 'esp32');
        let mcuSeqIdx = 0;
        for (const c of effectiveComps) {
          if (isMcuBoardType(c.type)) {
            mcuSeqIdx++;
            const macHex = (mcuSeqIdx + 1).toString(16).toUpperCase().padStart(2, '0');
            macToBoardId.set(`24:0A:C4:00:00:${macHex}`, c.id);
          }
          const bState = st.simState.boardStates?.[c.id];
          if (!bState || !bState.running) continue;
          const bWifi = Boolean(bState.wifiConnected);
          const bAp = Boolean(bState.wifiApActive);
          const bEspNow = Boolean(bState.espNowActive) || packets.some((p) => p.fromBoardId === c.id);
          if (bWifi || bAp || bEspNow) {
            const fp = getComponentFootprint(c);
            const baseRadius = Math.max(18, Math.hypot(fp.halfW, fp.halfL) * 0.90);
            const color = bAp && !bWifi ? 0x0284c7 : bWifi ? 0x059669 : 0xea580c;
            emitters.push({ id: c.id, xMm: c.xMm, zMm: c.zMm, baseRadius, color });
          }
        }

        const activeCount = Math.min(MAX_WIRELESS_EMITTERS, emitters.length);
        for (let eIdx = 0; eIdx < MAX_WIRELESS_EMITTERS; eIdx++) {
          const emitter = eIdx < activeCount ? emitters[eIdx] : null;
          for (let k = 0; k < RINGS_PER_EMITTER; k++) {
            const slot = wirelessEmitterRings[eIdx * RINGS_PER_EMITTER + k];
            if (!emitter) {
              slot.mesh.visible = false;
              continue;
            }
            const phase = prefersReducedMotion
              ? 0.15 + k * 0.3
              : (elapsedSec * 0.56 + k / RINGS_PER_EMITTER + eIdx * 0.19) % 1;
            const radius = emitter.baseRadius + phase * 46;
            slot.mesh.visible = true;
            slot.mesh.position.set(emitter.xMm, 0.24, emitter.zMm);
            slot.mesh.scale.set(radius, radius, 1);
            slot.mat.color.setHex(emitter.color);
            slot.mat.opacity = prefersReducedMotion ? 0.55 * (1 - phase) : Math.pow(1 - phase, 1.25) * 0.84;
          }
        }

        // Render directional TX->RX pulses for recent ESP-NOW transmissions
        const boardCenter = (boardId: string): { xMm: number; zMm: number } | null => {
          if (boardId === 'esp32') {
            return st.boardPresent ? { xMm: effectiveBp.xMm, zMm: effectiveBp.zMm } : null;
          }
          const c = effectiveComps.find((item) => item.id === boardId);
          return c ? { xMm: c.xMm, zMm: c.zMm } : null;
        };

        const simElapsedMs = st.simState.elapsedMs;
        let pulseSlotIdx = 0;
        for (let i = packets.length - 1; i >= 0 && pulseSlotIdx < MAX_WIRELESS_PULSES; i--) {
          const pkt = packets[i];
          const ageMs = simElapsedMs - pkt.timeMs;
          if (ageMs < 0 || ageMs > 1200) continue;
          const fromPos = boardCenter(pkt.fromBoardId);
          if (!fromPos) continue;
          let targetBoardId = macToBoardId.get(pkt.toMac);
          if (!targetBoardId || targetBoardId === pkt.fromBoardId) {
            const fallback = emitters.find((e) => e.id !== pkt.fromBoardId);
            targetBoardId = fallback?.id;
          }
          const toPos = targetBoardId ? boardCenter(targetBoardId) : null;
          if (!toPos) continue;

          const t = prefersReducedMotion ? 0.5 : Math.min(1, ageMs / 950);
          const pulse = wirelessPacketPulses[pulseSlotIdx++];
          pulse.mesh.visible = true;
          pulse.mesh.position.set(
            fromPos.xMm + (toPos.xMm - fromPos.xMm) * t,
            0.28,
            fromPos.zMm + (toPos.zMm - fromPos.zMm) * t,
          );
          const s = 4.0 + Math.sin(t * Math.PI) * 2.6;
          pulse.mesh.scale.set(s, s, 1);
          pulse.mat.color.setHex(0xf97316);
          pulse.mat.opacity = Math.sin(t * Math.PI) * 0.85;
        }
        for (let i = pulseSlotIdx; i < MAX_WIRELESS_PULSES; i++) {
          wirelessPacketPulses[i].mesh.visible = false;
        }

        if ((activeCount > 0 || pulseSlotIdx > 0) && !prefersReducedMotion) {
          wirelessAnimating = true;
        }
      }

      return (
        Math.abs(curExplode - targetExplode) > 0.005 ||
        camTransition !== null ||
        wasdActive ||
        liftAnimating ||
        simRunning ||
        wirelessAnimating
      );
    }

    let pendingDragMove: { clientX: number; clientY: number } | null = null;
    let pendingRotateMove: { clientX: number; clientY: number; shiftKey: boolean } | null = null;
    let lastHoverRayTime = 0;

    function formatPinMatingHud(report: PinMatingReport, lang: Language): string | null {
      if (report.status === 'seated') {
        return lang === 'th'
          ? `✓ เสียบแน่น ${report.matchedPinCount} ขา · ลึก ${report.insertionDepthMm.toFixed(1)} มม.`
          : `✓ Seated ${report.matchedPinCount} pins · ${report.insertionDepthMm.toFixed(1)} mm`;
      }
      if (report.status === 'short_circuit_risk') {
        return lang === 'th'
          ? '⚠ เสี่ยงลัดวงจรบนแถวเดียวกัน (ไม่นำไฟฟ้า)'
          : '⚠ Same-strip short risk (not seated)';
      }
      if (report.status === 'partial_obstructed') {
        const blocker =
          lang === 'th'
            ? report.blockingPartLabelTh || 'ตัวบอร์ด'
            : report.blockingPartLabelEn || 'housing';
        return lang === 'th'
          ? `⚠ ติด${blocker} · ลึกได้ ${report.maxAchievableDepthMm.toFixed(1)}/${report.minRequiredDepthMm.toFixed(1)} มม.`
          : `⚠ Blocked by ${blocker} · max ${report.maxAchievableDepthMm.toFixed(1)}/${report.minRequiredDepthMm.toFixed(1)} mm`;
      }
      if (report.status === 'overhead_clear') {
        return lang === 'th'
          ? `↑ ลอยเคลียร์เหนือ ${report.targetLabel ?? 'บอร์ด'} (ลด Height Y เพื่อเสียบ)`
          : `↑ Clear over ${report.targetLabel ?? 'target'} (lower Y to seat)`;
      }
      if (report.status === 'incompatible_gender') {
        return lang === 'th' ? '✕ ขั้วไม่ตรงกัน (ผู้/เมีย)' : '✕ Incompatible pin gender';
      }
      return null;
    }

    function processPendingDragOrRotate() {
      const st = liveStateRef.current;
      const vm = viewportMetricsRef.current;

      if (pendingDragMove && dragSession) {
        const pt = pendingDragMove;
        pendingDragMove = null;
        pointer.x = ((pt.clientX - vm.left) / vm.w) * 2 - 1;
        pointer.y = -((pt.clientY - vm.top) / vm.h) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        dragPlane.constant = -dragSession.planeY;
        if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          const rawX = intersectPt.x + dragSession.offsetX;
          const rawZ = intersectPt.z + dragSession.offsetZ;
          const activeEnclosure =
            st.mode === 'enclosure' || st.showEnclosureInSim ? st.enclosureConfig : null;
          const relX = pt.clientX - vm.left;
          const relY = pt.clientY - vm.top;

          if (dragSession.kind === 'board' && esp32Handles) {
            const wp = dragSession.workingPose;
            const { halfW, halfL } = getEsp32Footprint(wp);
            const resolved = resolveNonOverlappingPose({
              movingId: '__esp32__',
              targetX: rawX,
              targetZ: rawZ,
              prevX: wp.xMm,
              prevZ: wp.zMm,
              halfW,
              halfL,
              movingYMm: wp.yMm ?? 0,
              boardPose: wp,
              boardPresent: st.boardPresent,
              components: st.components,
              enclosureConfig: activeEnclosure,
              smooth: true,
            });
            let finalX = resolved.xMm;
            let finalZ = resolved.zMm;
            const otherPoses = st.components.map((c) => buildHardwareItemPoseFromComponent(c));
            const snapRes = snapHorizontalDragToTargetSockets(
              buildHardwareItemPoseFromBoard({ ...wp, xMm: finalX, zMm: finalZ }),
              otherPoses,
            );
            if (snapRes.snapped) {
              finalX = snapRes.xMm;
              finalZ = snapRes.zMm;
            }
            const matingHud = formatPinMatingHud(snapRes.report, st.lang);
            if (matingHud) {
              setHoverUi({ text: matingHud, x: relX, y: relY }, 'grabbing');
            } else {
              setHoverUi(null, 'grabbing');
            }

            if (Math.abs(finalX - wp.xMm) > 0.04 || Math.abs(finalZ - wp.zMm) > 0.04) {
              wp.xMm = finalX;
              wp.zMm = finalZ;
              activeDragBoardPose = wp;
              applyBoardTransform(esp32Handles.group, wp);
              esp32Handles.group.updateMatrix();
              updateConnectedWiresFast('__esp32__', wp, st.boardPresent, st.components);
              updateSelectionVisuals();
            }
          } else if (dragSession.kind === 'comp') {
            const wc = dragSession.workingComp;
            const entry = compHandlesMap.get(dragSession.compId);
            if (entry) {
              const { halfW, halfL } = getComponentFootprint(wc);
              const resolved = resolveNonOverlappingPose({
                movingId: wc.id,
                targetX: rawX,
                targetZ: rawZ,
                prevX: wc.xMm,
                prevZ: wc.zMm,
                halfW,
                halfL,
                movingYMm: wc.yMm ?? 0,
                movingComp: wc,
                boardPose: st.boardPose,
                boardPresent: st.boardPresent,
                components: st.components,
                enclosureConfig: isPropComponent(wc.type) ? null : activeEnclosure,
                smooth: true,
              });
              let finalX = resolved.xMm;
              let finalZ = resolved.zMm;
              if (!isPropComponent(wc.type)) {
                const otherPoses = [
                  ...(st.boardPresent ? [buildHardwareItemPoseFromBoard(st.boardPose)] : []),
                  ...st.components
                    .filter((c) => c.id !== wc.id)
                    .map((c) => buildHardwareItemPoseFromComponent(c)),
                ];
                const snapRes = snapHorizontalDragToTargetSockets(
                  buildHardwareItemPoseFromComponent({ ...wc, xMm: finalX, zMm: finalZ }),
                  otherPoses,
                );
                if (snapRes.snapped) {
                  finalX = snapRes.xMm;
                  finalZ = snapRes.zMm;
                }
                const matingHud = formatPinMatingHud(snapRes.report, st.lang);
                if (matingHud) {
                  setHoverUi({ text: matingHud, x: relX, y: relY }, 'grabbing');
                } else {
                  setHoverUi(null, 'grabbing');
                }
              }

              if (Math.abs(finalX - wc.xMm) > 0.04 || Math.abs(finalZ - wc.zMm) > 0.04) {
                wc.xMm = finalX;
                wc.zMm = finalZ;
                activeDragComp = wc;
                entry.comp = wc;
                applyCompTransform(entry.handle.group, wc, 0);
                entry.handle.group.updateMatrix();
                const activeComps = getEffectiveComponents();
                updateConnectedWiresFast(wc.id, st.boardPose, st.boardPresent, activeComps);
                syncPumpTankTargets(st.simState.waterLevelPct ?? st.envInputs.waterLevelPct ?? 25);
                updateSelectionVisuals();
              }
            }
          }
        }
      }

      if (pendingRotateMove && rotateSession) {
        const rm = pendingRotateMove;
        pendingRotateMove = null;
        const dx = rm.clientX - rotateSession.startClientX;
        const dy = rm.clientY - rotateSession.startClientY;
        const relX = rm.clientX - vm.left;
        const relY = rm.clientY - vm.top;
        const snap = (deg: number) => (rm.shiftKey ? Math.round(deg / 15) * 15 : Math.round(deg));
        const wrap180 = (deg: number) => {
          let v = (((deg + 180) % 360) + 360) % 360 - 180;
          if (v === -180 && deg > 0) v = 180;
          return v;
        };
        const wrap360 = (deg: number) => ((deg % 360) + 360) % 360;

        let nextRotX = rotateSession.initRotX;
        let nextRotY = rotateSession.initRotY;
        let nextRotZ = rotateSession.initRotZ;
        let nextY = rotateSession.initY;
        let hudText = '';

        if (rotateSession.axis === 'x') {
          nextRotX = wrap180(snap(rotateSession.initRotX + dy * 0.9));
          hudText = `Pitch X: ${nextRotX}°`;
        } else if (rotateSession.axis === 'y') {
          nextRotY = wrap360(snap(rotateSession.initRotY + dx * 0.9));
          hudText = `Yaw Y: ${nextRotY}°`;
        } else if (rotateSession.axis === 'z') {
          nextRotZ = wrap180(snap(rotateSession.initRotZ - dx * 0.9));
          hudText = `Roll Z: ${nextRotZ}°`;
        } else if (rotateSession.axis === 'lift') {
          nextY = Math.max(0, Math.min(80, Math.round((rotateSession.initY - dy * 0.35) * 2) / 2));
          hudText = `Height Y: +${nextY.toFixed(1)} mm`;
        } else {
          nextRotY = wrap360(snap(rotateSession.initRotY + dx * 0.85));
          nextRotX = wrap180(snap(rotateSession.initRotX + dy * 0.85));
          hudText = `X:${nextRotX}° · Y:${nextRotY}°`;
        }

        const activeEnclosure =
          st.mode === 'enclosure' || st.showEnclosureInSim ? st.enclosureConfig : null;
        const nextStandVertical = Math.abs(nextRotX) >= 60 && Math.abs(nextRotX) <= 120;

        if (rotateSession.targetKind === 'board' && rotateSession.workingPose && esp32Handles) {
          const wp = rotateSession.workingPose;
          wp.rotXDeg = nextRotX;
          wp.rotationDeg = nextRotY;
          wp.rotZDeg = nextRotZ;
          wp.yMm = nextY;
          wp.standVertical = nextStandVertical;
          const otherPoses = st.components.map((c) => buildHardwareItemPoseFromComponent(c));
          const mating = evaluatePinMatingForItem(buildHardwareItemPoseFromBoard(wp), otherPoses);
          if (wp.yMm < mating.minAllowedYMm) {
            wp.yMm = Number(mating.minAllowedYMm.toFixed(2));
          }
          const finalMating =
            wp.yMm !== nextY
              ? evaluatePinMatingForItem(buildHardwareItemPoseFromBoard(wp), otherPoses)
              : mating;
          const matingHud = formatPinMatingHud(finalMating, st.lang);
          if (rotateSession.axis === 'lift') {
            hudText = matingHud
              ? `Height Y: +${wp.yMm.toFixed(1)} mm · ${matingHud}`
              : `Height Y: +${wp.yMm.toFixed(1)} mm`;
          } else if (matingHud) {
            hudText = `${hudText} · ${matingHud}`;
          }
          const { halfW, halfL } = getEsp32Footprint(wp);
          const resolved = resolveNonOverlappingPose({
            movingId: '__esp32__',
            targetX: wp.xMm,
            targetZ: wp.zMm,
            prevX: wp.xMm,
            prevZ: wp.zMm,
            halfW,
            halfL,
            movingYMm: wp.yMm ?? 0,
            boardPose: wp,
            boardPresent: st.boardPresent,
            components: st.components,
            enclosureConfig: activeEnclosure,
            smooth: true,
          });
          wp.xMm = resolved.xMm;
          wp.zMm = resolved.zMm;
          activeDragBoardPose = wp;
          applyBoardTransform(esp32Handles.group, wp);
          esp32Handles.group.updateMatrix();
          updateConnectedWiresFast('__esp32__', wp, st.boardPresent, st.components);
          syncPumpTankTargets(st.simState.waterLevelPct ?? st.envInputs.waterLevelPct ?? 25);
          updateSelectionVisuals();
        } else if (rotateSession.compId && rotateSession.workingComp) {
          const wc = rotateSession.workingComp;
          const entry = compHandlesMap.get(wc.id);
          if (entry) {
            wc.rotXDeg = nextRotX;
            wc.rotationDeg = nextRotY;
            wc.rotZDeg = nextRotZ;
            wc.yMm = nextY;
            wc.standVertical = nextStandVertical;
            if (!isPropComponent(wc.type)) {
              const otherPoses = [
                ...(st.boardPresent ? [buildHardwareItemPoseFromBoard(st.boardPose)] : []),
                ...st.components
                  .filter((c) => c.id !== wc.id)
                  .map((c) => buildHardwareItemPoseFromComponent(c)),
              ];
              const mating = evaluatePinMatingForItem(
                buildHardwareItemPoseFromComponent(wc),
                otherPoses,
              );
              if (wc.yMm < mating.minAllowedYMm) {
                wc.yMm = Number(mating.minAllowedYMm.toFixed(2));
              }
              const finalMating =
                wc.yMm !== nextY
                  ? evaluatePinMatingForItem(buildHardwareItemPoseFromComponent(wc), otherPoses)
                  : mating;
              const matingHud = formatPinMatingHud(finalMating, st.lang);
              if (rotateSession.axis === 'lift') {
                hudText = matingHud
                  ? `Height Y: +${wc.yMm.toFixed(1)} mm · ${matingHud}`
                  : `Height Y: +${wc.yMm.toFixed(1)} mm`;
              } else if (matingHud) {
                hudText = `${hudText} · ${matingHud}`;
              }
            }
            const { halfW, halfL } = getComponentFootprint(wc);
            const resolved = resolveNonOverlappingPose({
              movingId: wc.id,
              targetX: wc.xMm,
              targetZ: wc.zMm,
              prevX: wc.xMm,
              prevZ: wc.zMm,
              halfW,
              halfL,
              movingYMm: wc.yMm ?? 0,
              movingComp: wc,
              boardPose: st.boardPose,
              boardPresent: st.boardPresent,
              components: st.components,
              enclosureConfig: isPropComponent(wc.type) ? null : activeEnclosure,
              smooth: true,
            });
            wc.xMm = resolved.xMm;
            wc.zMm = resolved.zMm;
            activeDragComp = wc;
            entry.comp = wc;
            applyCompTransform(entry.handle.group, wc, 0);
            entry.handle.group.updateMatrix();
            const activeComps = getEffectiveComponents();
            updateConnectedWiresFast(wc.id, st.boardPose, st.boardPresent, activeComps);
            syncPumpTankTargets(st.simState.waterLevelPct ?? st.envInputs.waterLevelPct ?? 25);
            updateSelectionVisuals();
          }
        }
        setHoverUi({ text: hudText, x: relX, y: relY }, 'grabbing');
        clearHoverInspection();
      }
    }

    let isOrbitInteracting = false;

    const syncRenderQuality = () => {
      const qMode = liveStateRef.current.qualityMode;
      const wantShadows = !isSoftwareGl && qMode !== 'perf';
      if (renderer.shadowMap.enabled !== wantShadows || keyLight.castShadow !== wantShadows) {
        renderer.shadowMap.enabled = wantShadows;
        keyLight.castShadow = wantShadows;
        renderer.shadowMap.needsUpdate = true;
      }
      const nextPr = computePixelRatio();
      if (Math.abs(nextPr - lastQualityPixelRatio) > 0.01) {
        lastQualityPixelRatio = nextPr;
        const cw = container.clientWidth || 800;
        const ch = container.clientHeight || 600;
        renderer.setPixelRatio(nextPr);
        renderer.setSize(cw, ch);
        outlinePass.setSize(cw, ch, nextPr);
      }
    };

    const renderViewport = () => {
      const qMode = liveStateRef.current.qualityMode;
      const heavyScene =
        compHandlesMap.size + (liveStateRef.current.boardPresent ? 1 : 0) >= 15;
      const interacting =
        isOrbitInteracting ||
        dragSession !== null ||
        rotateSession !== null ||
        wireDragSession !== null;
      const skipOutline =
        qMode === 'perf' || (qMode === 'auto' && heavyScene && interacting);
      if (skipOutline) {
        renderer.render(scene, camera);
      } else {
        outlinePass.render(scene, camera);
      }
    };

    if (captureViewportRefHolder.current) {
      captureViewportRefHolder.current.current = (cameraPreset?: string) => {
        try {
          const cw = container.clientWidth || renderer.domElement.width || 900;
          const ch = container.clientHeight || renderer.domElement.height || 640;
          if (
            renderer.domElement.width === 0 ||
            renderer.domElement.height === 0 ||
            (container.clientWidth > 0 &&
              container.clientHeight > 0 &&
              (Math.abs(renderer.domElement.clientWidth - container.clientWidth) > 2 ||
                Math.abs(renderer.domElement.clientHeight - container.clientHeight) > 2))
          ) {
            const pr = computePixelRatio();
            camera.aspect = cw / Math.max(1, ch);
            camera.updateProjectionMatrix();
            renderer.setPixelRatio(pr);
            renderer.setSize(cw, ch);
            outlinePass.setSize(cw, ch, pr);
          }

          if (cameraPreset && cameraPreset in CAMERA_PRESETS) {
            const preset = CAMERA_PRESETS[cameraPreset as CameraPreset];
            camTransition = null;
            followTarget = null;
            lastFollowPos = null;
            camera.position.set(...preset.pos);
            controls.target.set(...preset.target);
          }

          applyTransforms(0.016);
          controls.update();
          camera.updateMatrixWorld(true);
          scene.updateMatrixWorld(true);
          renderViewport();
          renderer.getContext()?.finish?.();

          const srcCanvas = renderer.domElement;
          const srcW = srcCanvas.width || cw;
          const srcH = srcCanvas.height || ch;
          const maxCaptureWidth = 960;
          const scale = srcW > maxCaptureWidth ? maxCaptureWidth / srcW : 1;
          const outW = Math.max(1, Math.round(srcW * scale));
          const outH = Math.max(1, Math.round(srcH * scale));

          const offscreen = document.createElement('canvas');
          offscreen.width = outW;
          offscreen.height = outH;
          const ctx2d = offscreen.getContext('2d');
          if (!ctx2d) {
            return srcCanvas.toDataURL('image/png');
          }

          const checkNonBlank = (): boolean => {
            try {
              const sw = 24;
              const sh = 16;
              const probe = document.createElement('canvas');
              probe.width = sw;
              probe.height = sh;
              const pctx = probe.getContext('2d');
              if (!pctx) return true;
              pctx.drawImage(offscreen, 0, 0, sw, sh);
              const px = pctx.getImageData(0, 0, sw, sh).data;
              const r0 = px[0];
              const g0 = px[1];
              const b0 = px[2];
              let diffCount = 0;
              for (let i = 0; i < px.length; i += 4) {
                const delta =
                  Math.abs(px[i] - r0) + Math.abs(px[i + 1] - g0) + Math.abs(px[i + 2] - b0);
                if (delta > 18) diffCount++;
              }
              return diffCount >= 4;
            } catch {
              return true;
            }
          };

          ctx2d.drawImage(srcCanvas, 0, 0, outW, outH);
          // Guard against blank framebuffer (e.g. background tab or outlinePass FBO stall)
          if (!checkNonBlank()) {
            renderer.setRenderTarget(null);
            renderer.render(scene, camera);
            renderer.getContext()?.finish?.();
            ctx2d.clearRect(0, 0, outW, outH);
            ctx2d.drawImage(srcCanvas, 0, 0, outW, outH);
          }

          return offscreen.toDataURL('image/png');
        } catch {
          return null;
        }
      };
    }

    function requestRender() {
      if (disposed || renderBusy) {
        if (renderBusy) renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        const now = performance.now();
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;

        processPendingDragOrRotate();
        const keepGoing = applyTransforms(dt);
        controls.update();
        renderViewport();

        const done = () => {
          renderBusy = false;
          if (renderDirty || keepGoing) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', () => {
      isOrbitInteracting = true;
      camTransition = null;
      hoveredCompId = null;
      hoveredIsEsp32 = false;
      hoveredSubpartId = null;
      hoveredCompSubpart = null;
      hideCalloutDom();
      setContextMenu(null);
    });
    controls.addEventListener('end', () => {
      isOrbitInteracting = false;
      requestRender();
    });

    function makeCanonicalPinKey(ep: WireEndpoint, pos: THREE.Vector3): string {
      const rx = pos.x.toFixed(1);
      const ry = pos.y.toFixed(1);
      const rz = pos.z.toFixed(1);
      if (ep.kind === 'esp32') {
        return `esp32:${rx},${ry},${rz}`;
      }
      return `comp:${ep.compId}:${ep.pinKey}:${rx},${rz}`;
    }

    function rebuildWiresOnly(
      bp: BoardPose,
      boardPresentFlag: boolean,
      comps: PlacedComponent[],
      extraWiresList: WireConnection[],
    ) {
      for (const wh of wireHandles) wh.dispose();
      for (const sp of splitterHandles) sp.dispose();
      for (const ch of clipHandles) ch.dispose();
      wireHandles = [];
      splitterHandles = [];
      clipHandles = [];
      wiresGroup.clear();
      wireClipsGroup.clear();

      const st = liveStateRef.current;
      const wireRoutesMap = st.wireRoutes ?? {};
      const wireClipsList = st.wireClips ?? [];
      for (const clip of wireClipsList) {
        const ch = buildWireClipMesh(clip);
        wireClipsGroup.add(ch.mesh);
        clipHandles.push({ id: clip.id, mesh: ch.mesh, dispose: ch.dispose });
      }

      const standoff = st.enclosureConfig.includePcbStandoffs
        ? st.enclosureConfig.standoffHeightMm
        : 0.5;

      const obstacles = buildCircuitWireObstacles(bp, boardPresentFlag, comps);
      interface PendingWireSpec {
        wireId: string;
        slotId: string;
        fromEp: WireEndpoint;
        toEp: WireEndpoint;
        fromPose: { pos: THREE.Vector3; normal: THREE.Vector3 };
        toPose: { pos: THREE.Vector3; normal: THREE.Vector3 };
        fromKind: WireEndPinKind;
        toKind: WireEndPinKind;
        color: string;
        routeSpec: WireRouteSpec;
        meta: JumperWireMeta;
      }
      const pendingWires: PendingWireSpec[] = [];

      if (boardPresentFlag && esp32Handles) {
        esp32Handles.group.updateMatrix();
        for (const comp of comps) {
          const entry = compHandlesMap.get(comp.id);
          if (!entry) continue;
          entry.handle.group.updateMatrix();
          for (const [pinKey, targetPinLabel] of Object.entries(comp.pinMap)) {
            if (!targetPinLabel) continue;
            const fromEp: WireEndpoint = { kind: 'esp32', pinLabel: targetPinLabel };
            const toEp: WireEndpoint = { kind: 'comp', compId: comp.id, pinKey };
            const endPose = resolveEndpointLocalPose(toEp);
            const startPose = resolveEndpointLocalPose(
              fromEp,
              comp.xMm < bp.xMm ? 'left' : 'right',
            );
            if (!endPose || !startPose) continue;
            const pinMeta = findPinByLabel(targetPinLabel);
            const wireColor =
              pinKey === 'gnd' || pinKey === 'cathode'
                ? '#1E293B'
                : pinKey === 'vcc'
                  ? '#DC2626'
                  : pinMeta?.defaultColor || '#F97316';
            const wireId = makePinMapWireId(comp.id, pinKey);
            pendingWires.push({
              wireId,
              slotId: wireId,
              fromEp,
              toEp,
              fromPose: startPose,
              toPose: endPose,
              fromKind: 'male',
              toKind: resolveEndpointPinKind(toEp),
              color: wireColor,
              routeSpec: resolveWireRouteSpec(wireId, wireRoutesMap),
              meta: {
                kind: 'pinMap',
                compId: comp.id,
                pinKey,
                esp32PinLabel: targetPinLabel,
              },
            });
          }
        }
      }

      // Arbitrary point-to-point extra wires (Breadboard, Comp <-> Comp, ESP32 <-> Breadboard)
      for (const ew of extraWiresList) {
        const pFrom = resolveEndpointLocalPose(ew.from);
        const pTo = resolveEndpointLocalPose(ew.to);
        if (!pFrom || !pTo) continue;
        const guessGnd =
          (ew.from.kind === 'esp32' && ew.from.pinLabel.startsWith('GND')) ||
          (ew.to.kind === 'esp32' && ew.to.pinLabel.startsWith('GND')) ||
          (ew.from.kind === 'comp' && ew.from.pinKey.includes('neg')) ||
          (ew.to.kind === 'comp' && ew.to.pinKey.includes('neg'));
        const guessV =
          (ew.from.kind === 'esp32' && (ew.from.pinLabel === '3V3' || ew.from.pinLabel === 'VIN')) ||
          (ew.to.kind === 'esp32' && (ew.to.pinLabel === '3V3' || ew.to.pinLabel === 'VIN')) ||
          (ew.from.kind === 'comp' && ew.from.pinKey.includes('pos')) ||
          (ew.to.kind === 'comp' && ew.to.pinKey.includes('pos'));
        const color = ew.color || (guessGnd ? '#1E293B' : guessV ? '#DC2626' : '#0EA5E9');
        const wireId = makeExtraWireId(ew.id);
        pendingWires.push({
          wireId,
          slotId: `extra:${ew.id}`,
          fromEp: ew.from,
          toEp: ew.to,
          fromPose: pFrom,
          toPose: pTo,
          fromKind: resolveEndpointPinKind(ew.from),
          toKind: resolveEndpointPinKind(ew.to),
          color,
          routeSpec: resolveWireRouteSpec(wireId, wireRoutesMap, ew),
          meta: {
            kind: 'extra',
            wireId: ew.id,
            from: ew.from,
            to: ew.to,
          },
        });
      }

      // Resolve shared pins into realistic 1-to-N DuPont Y-Splitter manifolds with spaced ports
      const portRequests: EndpointPortRequest[] = [];
      for (const pw of pendingWires) {
        portRequests.push({
          wireSlotId: `${pw.slotId}:from`,
          canonicalPinKey: makeCanonicalPinKey(pw.fromEp, pw.fromPose.pos),
          basePos: pw.fromPose.pos,
          baseNormal: pw.fromPose.normal,
          farPos: pw.toPose.pos,
          wireColor: pw.color,
          basePinKind: pw.fromKind,
        });
        portRequests.push({
          wireSlotId: `${pw.slotId}:to`,
          canonicalPinKey: makeCanonicalPinKey(pw.toEp, pw.toPose.pos),
          basePos: pw.toPose.pos,
          baseNormal: pw.toPose.normal,
          farPos: pw.fromPose.pos,
          wireColor: pw.color,
          basePinKind: pw.toKind,
        });
      }

      const { resolved, splitters } = computeSharedPinPorts(portRequests);
      for (const spSpec of splitters) {
        const spHandle = buildPinSplitterAdapterMesh(spSpec);
        wiresGroup.add(spHandle.mesh);
        splitterHandles.push(spHandle);
      }

      // Preserve exact canonical wire order shared with resolveCircuitWirePaths for deterministic lane layering
      const routedOrder = pendingWires
        .map((pw, idx) => ({ pw, idx, len: pw.fromPose.pos.distanceToSquared(pw.toPose.pos) }))
        .sort((a, b) => comparePendingWireOrder(a.len, a.pw.wireId, b.len, b.pw.wireId));

      // Pre-build rigid plug/stem boxes for ALL occupied wire endpoints before routing any wire
      const allPinStemBoxes = buildOccupiedPinStemObstacles(
        routedOrder.flatMap(({ pw }) => {
          const sp = resolved.get(`${pw.slotId}:from`);
          const ep = resolved.get(`${pw.slotId}:to`);
          return [
            {
              slotKey: `${pw.slotId}:from`,
              portPos: sp?.portPos ?? pw.fromPose.pos,
              portNormal: sp?.portNormal ?? pw.fromPose.normal,
              tailMm: getPlugTailLength(sp?.effectivePinKind ?? pw.fromKind),
            },
            {
              slotKey: `${pw.slotId}:to`,
              portPos: ep?.portPos ?? pw.toPose.pos,
              portNormal: ep?.portNormal ?? pw.toPose.normal,
              tailMm: getPlugTailLength(ep?.effectivePinKind ?? pw.toKind),
            },
          ];
        }),
      );

      const routedPolys: WirePolylineSample[] = [];
      for (let layerIdx = 0; layerIdx < routedOrder.length; layerIdx++) {
        const { pw, idx } = routedOrder[layerIdx];
        const aFrom = resolved.get(`${pw.slotId}:from`);
        const aTo = resolved.get(`${pw.slotId}:to`);
        const pStart = aFrom?.portPos ?? pw.fromPose.pos;
        const pEnd = aTo?.portPos ?? pw.toPose.pos;
        const nStart = aFrom?.portNormal ?? pw.fromPose.normal;
        const nEnd = aTo?.portNormal ?? pw.toPose.normal;
        const sKind = aFrom?.effectivePinKind ?? pw.fromKind;
        const eKind = aTo?.effectivePinKind ?? pw.toKind;

        const hasExplicit =
          Array.isArray(pw.routeSpec.waypoints) && pw.routeSpec.waypoints.length > 0;
        const p0Tail = pStart.clone().addScaledVector(nStart, getPlugTailLength(sKind));
        const p3Tail = pEnd.clone().addScaledVector(nEnd, getPlugTailLength(eKind));
        const clipWps =
          !hasExplicit &&
          (pw.routeSpec.mode === 'auto' ||
            pw.routeSpec.mode === 'perimeter' ||
            pw.routeSpec.mode === 'low_profile')
            ? buildClipGuidedWaypoints(p0Tail, p3Tail, wireClipsList, idx)
            : [];
        const effWps = hasExplicit ? pw.routeSpec.waypoints! : clipWps;
        const showEnc = st.mode === 'enclosure' || st.showEnclosureInSim;
        const minYFloorMm =
          pw.routeSpec.mode === 'under_pcb'
            ? Math.max(showEnc ? -standoff + 1.2 : 1.0, -16)
            : pw.routeSpec.mode === 'custom'
              ? showEnc
                ? Math.max(-standoff + 1.2, -8)
                : 1.0
              : 1.4;

        const ownFromStemId = `__pin_stem__:${pw.slotId}:from`;
        const ownToStemId = `__pin_stem__:${pw.slotId}:to`;
        const otherPinStems = allPinStemBoxes.filter(
          (b) => b.id !== ownFromStemId && b.id !== ownToStemId,
        );
        const routeOptions: WireRouteBuildOptions = {
          routeMode: pw.routeSpec.mode,
          customWaypoints: effWps.length > 0 ? effWps : undefined,
          targetMaxY: pw.routeSpec.maxHeightMm,
          minYFloorMm,
          pinStemObstacles: otherPinStems,
          enclosureBounds: showEnc ? computeWireEnclosureBounds(st.enclosureConfig) : undefined,
        };

        const wire = buildJumperWireMesh(
          pStart,
          pEnd,
          pw.color,
          pw.meta,
          {
            startNormal: nStart,
            endNormal: nEnd,
            startKind: sKind,
            endKind: eKind,
            obstacles,
            fastPreview: false,
            existingWires: routedPolys,
            wireLayerIndex: layerIdx,
            routeOptions,
          },
        );
        wiresGroup.add(wire.mesh);
        wireHandles.push(wire);
        routedPolys.push(wire.curvePolyline);
      }
    }

    // Fast in-place wire update during active 60fps drag/rotate: repositions plugs & splitters smoothly without full solver cost
    function updateConnectedWiresFast(
      movedId: '__esp32__' | string,
      bp: BoardPose,
      boardPresentFlag: boolean,
      comps: PlacedComponent[],
    ) {
      if (wireHandles.length === 0) return;
      const obstacles = buildCircuitWireObstacles(bp, boardPresentFlag, comps);
      const compById = new Map<string, PlacedComponent>();
      for (const c of comps) compById.set(c.id, c);

      // Recompute splitter manifolds so Y-splitters stay locked onto moving boards/components during drag
      for (const sp of splitterHandles) {
        wiresGroup.remove(sp.mesh);
        sp.dispose();
      }
      splitterHandles = [];

      const requests: EndpointPortRequest[] = [];
      const resolvedWires: Array<{
        wh: JumperWireHandle;
        slotId: string;
        fromPos: THREE.Vector3;
        fromNormal: THREE.Vector3;
        toPos: THREE.Vector3;
        toNormal: THREE.Vector3;
        touched: boolean;
      }> = [];

      for (let i = 0; i < wireHandles.length; i++) {
        const wh = wireHandles[i];
        const meta = wh.meta;
        if (!meta) continue;
        if (meta.kind === 'pinMap') {
          const comp = compById.get(meta.compId);
          if (!comp) continue;
          const fromEp: WireEndpoint = { kind: 'esp32', pinLabel: meta.esp32PinLabel };
          const toEp: WireEndpoint = { kind: 'comp', compId: meta.compId, pinKey: meta.pinKey };
          const endPose = resolveEndpointLocalPose(toEp);
          const startPose = resolveEndpointLocalPose(
            fromEp,
            comp.xMm < bp.xMm ? 'left' : 'right',
          );
          if (!startPose || !endPose) continue;
          const slotId = `fast:${i}`;
          const wireColor = '#64748b';
          requests.push(
            {
              wireSlotId: `${slotId}:from`,
              canonicalPinKey: makeCanonicalPinKey(fromEp, startPose.pos),
              basePos: startPose.pos,
              baseNormal: startPose.normal,
              farPos: endPose.pos,
              wireColor,
              basePinKind: 'male',
            },
            {
              wireSlotId: `${slotId}:to`,
              canonicalPinKey: makeCanonicalPinKey(toEp, endPose.pos),
              basePos: endPose.pos,
              baseNormal: endPose.normal,
              farPos: startPose.pos,
              wireColor,
              basePinKind: resolveEndpointPinKind(toEp),
            },
          );
          resolvedWires.push({
            wh,
            slotId,
            fromPos: startPose.pos,
            fromNormal: startPose.normal,
            toPos: endPose.pos,
            toNormal: endPose.normal,
            touched: movedId === '__esp32__' || meta.compId === movedId,
          });
        } else if (meta.kind === 'extra') {
          const pFrom = resolveEndpointLocalPose(meta.from);
          const pTo = resolveEndpointLocalPose(meta.to);
          if (!pFrom || !pTo) continue;
          const slotId = `fast:${i}`;
          const wireColor = '#64748b';
          requests.push(
            {
              wireSlotId: `${slotId}:from`,
              canonicalPinKey: makeCanonicalPinKey(meta.from, pFrom.pos),
              basePos: pFrom.pos,
              baseNormal: pFrom.normal,
              farPos: pTo.pos,
              wireColor,
              basePinKind: resolveEndpointPinKind(meta.from),
            },
            {
              wireSlotId: `${slotId}:to`,
              canonicalPinKey: makeCanonicalPinKey(meta.to, pTo.pos),
              basePos: pTo.pos,
              baseNormal: pTo.normal,
              farPos: pFrom.pos,
              wireColor,
              basePinKind: resolveEndpointPinKind(meta.to),
            },
          );
          const touchesFrom =
            (movedId === '__esp32__' && meta.from.kind === 'esp32') ||
            (meta.from.kind === 'comp' && meta.from.compId === movedId);
          const touchesTo =
            (movedId === '__esp32__' && meta.to.kind === 'esp32') ||
            (meta.to.kind === 'comp' && meta.to.compId === movedId);
          resolvedWires.push({
            wh,
            slotId,
            fromPos: pFrom.pos,
            fromNormal: pFrom.normal,
            toPos: pTo.pos,
            toNormal: pTo.normal,
            touched: touchesFrom || touchesTo,
          });
        }
      }

      const { resolved, splitters } = computeSharedPinPorts(requests);
      for (const spSpec of splitters) {
        const spHandle = buildPinSplitterAdapterMesh(spSpec);
        wiresGroup.add(spHandle.mesh);
        splitterHandles.push(spHandle);
      }
      const stFast = liveStateRef.current;
      const wireRoutesFast = stFast.wireRoutes ?? {};
      for (const item of resolvedWires) {
        if (!item.touched) continue;
        const aFrom = resolved.get(`${item.slotId}:from`);
        const aTo = resolved.get(`${item.slotId}:to`);
        const wid = getWireMetaWireId(item.wh.meta);
        const ewMatch =
          item.wh.meta?.kind === 'extra'
            ? stFast.extraWires.find((ew) => ew.id === (item.wh.meta as { wireId: string }).wireId)
            : undefined;
        const rSpec = wid ? resolveWireRouteSpec(wid, wireRoutesFast, ewMatch) : undefined;
        item.wh.updateEndpoints(
          aFrom?.portPos ?? item.fromPos,
          aTo?.portPos ?? item.toPos,
          aFrom?.portNormal ?? item.fromNormal,
          aTo?.portNormal ?? item.toNormal,
          obstacles,
          true,
          undefined,
          0,
          rSpec
            ? {
                routeMode: rSpec.mode,
                customWaypoints: rSpec.waypoints,
                targetMaxY: rSpec.maxHeightMm,
              }
            : undefined,
        );
      }
    }

    function rebuildCircuit() {
      syncWorkspaceExtent();
      if (!esp32Handles) return;

      const st = liveStateRef.current;
      const bp = st.boardPose;
      esp32Handles.group.visible = st.boardPresent;
      applyBoardTransform(esp32Handles.group, bp);
      esp32Handles.group.updateMatrix();

      // Reconcile component visuals in-place so dragging/rotating/wiring never tears down intact CanvasTextures
      const nextById = new Map<string, PlacedComponent>();
      for (const comp of st.components) nextById.set(comp.id, comp);

      for (const [id, entry] of [...compHandlesMap.entries()]) {
        const nextComp = nextById.get(id);
        if (!nextComp || compTopologyKey(nextComp) !== entry.topoKey) {
          circuitRoot.remove(entry.handle.group);
          entry.handle.dispose();
          compHandlesMap.delete(id);
        }
      }

      for (const comp of st.components) {
        const topoKey = compTopologyKey(comp);
        const existing = compHandlesMap.get(comp.id);
        if (existing) {
          existing.comp = comp;
          applyCompTransform(existing.handle.group, comp, hoverLifts.get(comp.id) ?? 0);
          existing.handle.group.updateMatrix();
        } else {
          const localBox = new THREE.Box3();
          const handle = buildComponentVisual(comp, () => {
            if (disposed) return;
            const curSt = liveStateRef.current;
            const entryRef = compHandlesMap.get(comp.id);
            if (entryRef) {
              computeGroupLocalBox(entryRef.handle.group, entryRef.localBox);
            }
            rebuildWiresOnly(curSt.boardPose, curSt.boardPresent, curSt.components, curSt.extraWires);
            updateSelectionVisuals();
            requestRender();
          });
          computeGroupLocalBox(handle.group, localBox);
          applyCompTransform(handle.group, comp, 0);
          handle.group.updateMatrix();
          circuitRoot.add(handle.group);
          compHandlesMap.set(comp.id, { handle, comp, topoKey, localBox });
        }
      }

      rebuildWiresOnly(bp, st.boardPresent, st.components, st.extraWires);
      updateSelectionVisuals();
      updateSimulationVisuals();
      requestRender();
    }

    function rebuildEnclosure() {
      if (baseMesh) {
        enclosureRoot.remove(baseMesh);
        baseMesh.geometry.dispose();
      }
      if (lidMesh) {
        enclosureRoot.remove(lidMesh);
        lidMesh.geometry.dispose();
      }
      if (mountsMesh) {
        enclosureRoot.remove(mountsMesh);
        mountsMesh.geometry.dispose();
      }

      const st = liveStateRef.current;
      const cfg = st.enclosureConfig;
      const built = buildEnclosureGeometries(
        cfg,
        st.components,
        st.boardPose,
        st.boardPresent,
      );
      currentBuilt = built;

      baseMat.color.set(cfg.caseColorHex);
      lidMat.color.set(cfg.lidColorHex);
      lidMat.transparent = cfg.translucentLid || st.mode === 'simulator';
      lidMat.opacity = cfg.translucentLid
        ? 0.52
        : st.mode === 'simulator'
          ? 0.35
          : 1.0;

      baseMesh = new THREE.Mesh(built.baseGeometry, baseMat);
      baseMesh.castShadow = !isSoftwareGl;
      baseMesh.receiveShadow = true;

      lidMesh = new THREE.Mesh(built.lidGeometry, lidMat);
      lidMesh.castShadow = !isSoftwareGl;
      lidMesh.receiveShadow = true;

      mountsMesh = new THREE.Mesh(built.mountsGeometry, mountsMat);
      mountsMesh.castShadow = !isSoftwareGl;
      mountsMesh.receiveShadow = true;

      enclosureRoot.add(baseMesh, lidMesh, mountsMesh);

      const metrics = computeEnclosureMetrics(
        built.baseGeometry,
        built.lidGeometry,
        built.mountsGeometry,
        built.bounds,
        built.warnings,
      );
      callbacksRef.current.onEnclosureBuilt?.(built, metrics);
      requestRender();
    }

    function updateSimulationVisuals() {
      const { simState: sim, envInputs: env, components: comps, extraWires: ew, boardPresent: bpPresent } = liveStateRef.current;

      if (esp32Handles) {
        const gpio2 = sim.pins[2];
        const gpio2Intensity = gpio2
          ? gpio2.pwmDuty > 0
            ? (gpio2.pwmDuty / 255) * 2.4
            : gpio2.digital
              ? 2.4
              : 0.05
          : 0.05;
        esp32Handles.gpio2LedMat.emissiveIntensity = gpio2Intensity;
        const gpio2Halo = esp32Handles.gpio2LedMat.userData.halo as THREE.Sprite | undefined;
        if (gpio2Halo) {
          (gpio2Halo.material as THREE.SpriteMaterial).opacity =
            gpio2Intensity > 0.2 ? Math.min(0.68, gpio2Intensity * 0.28) : 0;
        }
      }

      const liveWaterPct = sim.waterLevelPct ?? env.waterLevelPct ?? 25;
      const fedTankIds = syncPumpTankTargets(liveWaterPct);
      const netlist = netlistCache.get(bpPresent, comps, ew);
      const primaryStandaloneMcu = getPrimaryStandaloneMcu(bpPresent, comps);
      const boardProfile = getBoardGpioProfile(primaryStandaloneMcu?.type ?? 'esp32_devkit_v1');
      const expectedSda = sim.electrical?.wireSdaPin ?? boardProfile.defaultSda;
      const expectedScl = sim.electrical?.wireSclPin ?? boardProfile.defaultScl;
      const sel = liveStateRef.current.selection;

      for (const [id, { handle, comp }] of compHandlesMap.entries()) {
        const isPowered = checkComponentPower(netlist, comp.id).powered;
        const isCompSelected = sel?.kind === 'comp' && sel.id === comp.id;
        const showInteractionZone = Boolean(sim.running || isCompSelected);
        if (comp.type === 'led') {
          const relayPwr = evaluateRelaySwitchedPower(netlist, sim.pins, comp.id, 'anode');
          if (relayPwr.switchedByRelay) {
            handle.updateVisual({
              digitalVal: relayPwr.energized ? 1 : 0,
              pwmDuty: relayPwr.energized ? 255 : 0,
            });
          } else {
            const g = getConnectedEsp32Gpio(netlist, comp.id, 'anode');
            const validDrive = isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g);
            const p = validDrive && g !== null ? sim.pins[g] : undefined;
            handle.updateVisual({ digitalVal: p?.digital ?? 0, pwmDuty: p?.pwmDuty ?? 0 });
          }
        } else if (comp.type === 'relay') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'in');
          const validDrive = isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g);
          const p = validDrive && g !== null ? sim.pins[g] : undefined;
          handle.updateVisual({ digitalVal: p?.digital ?? 0 });
        } else if (comp.type === 'hcsr04') {
          handle.updateVisual({
            showInteractionZone,
            distanceCm: isPowered ? env.distanceCm : undefined,
          });
        } else if (comp.type === 'pir') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'out');
          const p = isPowered && g !== null ? sim.pins[g] : undefined;
          handle.updateVisual({
            motionDetected: isPowered && env.motionDetected,
            digitalVal: p?.digital ?? 0,
            showInteractionZone,
          });
        } else if (comp.type === 'servo') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'sig');
          const validDrive = isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g);
          const angle = validDrive && g !== null ? (sim.servoAngles[g] ?? 90) : 90;
          handle.updateVisual({ servoAngle: angle, showInteractionZone });
        } else if (comp.type === 'oled') {
          const sda = getConnectedEsp32Gpio(netlist, comp.id, 'sda');
          const scl = getConnectedEsp32Gpio(netlist, comp.id, 'scl');
          const i2cWired = isPowered && sda === expectedSda && scl === expectedScl;
          handle.updateVisual({ oledCommands: i2cWired ? sim.oledCommands : [] });
        } else if (comp.type === 'lcd1602') {
          const sda = getConnectedEsp32Gpio(netlist, comp.id, 'sda');
          const scl = getConnectedEsp32Gpio(netlist, comp.id, 'scl');
          const i2cWired = isPowered && sda === expectedSda && scl === expectedScl;
          handle.updateVisual({ lcdLines: i2cWired ? sim.lcdLines : ['', ''] });
        } else if (comp.type === 'buzzer') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'sig');
          const validDrive = isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g);
          const p = validDrive && g !== null ? sim.pins[g] : undefined;
          handle.updateVisual({
            toneFreq: p?.toneFreq ?? 0,
            digitalVal: p?.digital ?? 0,
          });
        } else if (comp.type === 'microsd') {
          const cs = getConnectedEsp32Gpio(netlist, comp.id, 'cs');
          handle.updateVisual({ sdActive: isPowered && cs !== null && Boolean(sim.sdActive) });
        } else if (comp.type === 'neopixel') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'din');
          const validDrive = isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g);
          const cols = validDrive && g !== null ? sim.neopixelColors[g] : undefined;
          handle.updateVisual({ neopixelColors: cols });
        } else if (comp.type === 'potentiometer') {
          handle.updateVisual({ potValue: env.potValues[id] ?? 2048 });
        } else if (comp.type === 'button') {
          handle.updateVisual({ buttonPressed: Boolean(env.buttonStates[id]) });
        } else if (comp.type === 'radar') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'out');
          const p = isPowered && g !== null ? sim.pins[g] : undefined;
          handle.updateVisual({
            radarDetected: isPowered && Boolean(env.radarDetected),
            digitalVal: p?.digital ?? 0,
            showInteractionZone,
          });
        } else if (comp.type === 'water_pump') {
          const relayPwr = evaluateRelaySwitchedPower(netlist, sim.pins, comp.id, 'vcc');
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'in');
          if (relayPwr.switchedByRelay) {
            if (!relayPwr.energized) {
              handle.updateVisual({ pumpFlow: 0, digitalVal: 0, pwmDuty: 0 });
            } else if (g === null) {
              handle.updateVisual({ pumpFlow: 1, digitalVal: 1, pwmDuty: 255 });
            } else {
              const validDrive = !boardProfile.inputOnlyGpios.has(g);
              const p = validDrive ? sim.pins[g] : undefined;
              const pumpFlow = p ? (p.mode === 'PWM' ? p.pwmDuty / 255 : p.digital ? 1 : 0) : 0;
              handle.updateVisual({ pumpFlow, digitalVal: p?.digital ?? 0, pwmDuty: p?.pwmDuty ?? 0 });
            }
          } else {
            const validDrive = isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g);
            const p = validDrive && g !== null ? sim.pins[g] : undefined;
            const pumpFlow = p
              ? p.mode === 'PWM'
                ? p.pwmDuty / 255
                : p.digital
                  ? 1
                  : 0
              : 0;
            handle.updateVisual({
              pumpFlow,
              digitalVal: p?.digital ?? 0,
              pwmDuty: p?.pwmDuty ?? 0,
            });
          }
        } else if (comp.type === 'robot_arm') {
          const gBase = getConnectedEsp32Gpio(netlist, comp.id, 'base');
          const gGrip = getConnectedEsp32Gpio(netlist, comp.id, 'grip');
          const pBase =
            isPowered && gBase !== null && !boardProfile.inputOnlyGpios.has(gBase)
              ? sim.pins[gBase]
              : undefined;
          const pGrip =
            isPowered && gGrip !== null && !boardProfile.inputOnlyGpios.has(gGrip)
              ? sim.pins[gGrip]
              : undefined;
          const armBaseAngle =
            isPowered && gBase !== null && !boardProfile.inputOnlyGpios.has(gBase)
              ? (sim.servoAngles[gBase] ??
                (pBase?.mode === 'PWM' ? Math.round((pBase.pwmDuty / 255) * 180) : 90))
              : 90;
          const armGripAngle =
            isPowered && gGrip !== null && !boardProfile.inputOnlyGpios.has(gGrip)
              ? (sim.servoAngles[gGrip] ??
                (pGrip?.mode === 'PWM' ? Math.round((pGrip.pwmDuty / 255) * 180) : 35))
              : 35;
          handle.updateVisual({ armBaseAngle, armGripAngle, showInteractionZone });
        } else if (comp.type === 'prop_water_tank') {
          handle.updateVisual({
            waterLevelPct: liveWaterPct,
            inflowActive: Boolean(sim.pumpActive && fedTankIds.has(id)),
            drainActive: Boolean(env.drainValveOpen),
            overflowActive: Boolean(sim.tankOverflow && fedTankIds.has(id)),
          });
        } else if (comp.type === 'mosfet_driver') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'sig');
          const p =
            isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g) ? sim.pins[g] : undefined;
          handle.updateVisual({ digitalVal: p?.digital ?? 0, pwmDuty: p?.pwmDuty ?? 0 });
        } else if (comp.type === 'npn_transistor') {
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'base');
          const p =
            isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g) ? sim.pins[g] : undefined;
          handle.updateVisual({ digitalVal: p?.digital ?? 0, pwmDuty: p?.pwmDuty ?? 0 });
        } else if (comp.type === 'motor_driver') {
          const g1 = getConnectedEsp32Gpio(netlist, comp.id, 'in1');
          const ge = getConnectedEsp32Gpio(netlist, comp.id, 'ena');
          const p1 =
            isPowered && g1 !== null && !boardProfile.inputOnlyGpios.has(g1) ? sim.pins[g1] : undefined;
          const pe =
            isPowered && ge !== null && !boardProfile.inputOnlyGpios.has(ge) ? sim.pins[ge] : undefined;
          handle.updateVisual({
            digitalVal: p1?.digital ?? pe?.digital ?? 0,
            pwmDuty: pe?.pwmDuty ?? p1?.pwmDuty ?? 0,
          });
        } else if (comp.type === 'water_level_sensor') {
          handle.updateVisual({ waterLevelPct: isPowered ? liveWaterPct : 0 });
        } else if (comp.type === 'soil_moisture') {
          const soilPct = env.soilMoisturePct ?? 42;
          handle.updateVisual({
            digitalVal: isPowered && soilPct < 45 ? 1 : 0,
            waterLevelPct: isPowered ? soilPct : 0,
          });
        } else if (comp.type === 'solar_panel') {
          handle.updateVisual({ lightLux: env.lightLux });
        } else if (comp.type === 'tp4056_charger') {
          const hasPowerSrc = comps.some((c) => c.type === 'solar_panel' || c.type === 'battery18650');
          handle.updateVisual({ chargeActive: hasPowerSrc && env.lightLux >= 150 });
        } else if (comp.type === 'dc_fan') {
          const relayPwr = evaluateRelaySwitchedPower(netlist, sim.pins, comp.id, 'vcc');
          const g = getConnectedEsp32Gpio(netlist, comp.id, 'in');
          if (relayPwr.switchedByRelay) {
            if (!relayPwr.energized) {
              handle.updateVisual({ digitalVal: 0, pwmDuty: 0 });
            } else if (g === null) {
              handle.updateVisual({ digitalVal: 1, pwmDuty: 255 });
            } else {
              const p = !boardProfile.inputOnlyGpios.has(g) ? sim.pins[g] : undefined;
              handle.updateVisual({ digitalVal: p?.digital ?? 0, pwmDuty: p?.pwmDuty ?? 0 });
            }
          } else {
            const p =
              isPowered && g !== null && !boardProfile.inputOnlyGpios.has(g) ? sim.pins[g] : undefined;
            handle.updateVisual({ digitalVal: p?.digital ?? 0, pwmDuty: p?.pwmDuty ?? 0 });
          }
        } else if (comp.type === 'mq2_gas') {
          const gasPpm = env.gasPpm ?? 180;
          handle.updateVisual({ digitalVal: isPowered && gasPpm >= 400 ? 1 : 0 });
        }
      }

      // Live signal flow glow along active GPIO jumper wires during simulation
      for (const wh of wireHandles) {
        if (!sim.running || !wh.meta) {
          wh.setSignalLevel(0);
          continue;
        }
        let gpio: number | null = null;
        if (wh.meta.kind === 'pinMap') {
          gpio =
            getConnectedEsp32Gpio(netlist, wh.meta.compId, wh.meta.pinKey) ??
            findPinByLabel(wh.meta.esp32PinLabel)?.gpio ??
            null;
        } else {
          const epA = wh.meta.from;
          const epB = wh.meta.to;
          if (epA.kind === 'esp32') gpio = findPinByLabel(epA.pinLabel)?.gpio ?? null;
          else if (epB.kind === 'esp32') gpio = findPinByLabel(epB.pinLabel)?.gpio ?? null;
          else gpio = getConnectedEsp32Gpio(netlist, epA.compId, epA.pinKey);
        }
        const p = gpio !== null ? sim.pins[gpio] : undefined;
        const level = p
          ? p.toneFreq > 0
            ? 1
            : p.pwmDuty > 0
              ? Math.min(1, p.pwmDuty / 255)
              : p.digital
                ? 1
                : 0
          : 0;
        wh.setSignalLevel(level);
      }

      requestRender();
    }

    function getTargetWorldAnchor(target: SelectionTarget, out: THREE.Vector3): boolean {
      const st = liveStateRef.current;
      const baseElev = circuitRoot.position.y;
      if (!target) return false;
      if (target.kind === 'esp32' && st.boardPresent) {
        out.set(st.boardPose.xMm, baseElev + 5, st.boardPose.zMm);
        return true;
      }
      if (target.kind === 'comp') {
        const entry = compHandlesMap.get(target.id);
        if (!entry) return false;
        out.set(entry.comp.xMm, baseElev + entry.comp.yMm + 4, entry.comp.zMm);
        return true;
      }
      if (target.kind === 'enclosure' && currentBuilt) {
        out.set(
          currentBuilt.bounds.centerXMm,
          currentBuilt.bounds.outerHeightMm * 0.45,
          currentBuilt.bounds.centerZMm,
        );
        return true;
      }
      if (target.kind === 'wire') {
        const wh = wireHandles.find(
          (w) =>
            w.meta?.kind === 'pinMap' &&
            w.meta.compId === target.compId &&
            w.meta.pinKey === target.pinKey,
        );
        if (!wh) return false;
        out.copy(wh.startPos).add(wh.endPos).multiplyScalar(0.5);
        out.y += baseElev;
        return true;
      }
      if (target.kind === 'extra_wire') {
        const wh = wireHandles.find(
          (w) => w.meta?.kind === 'extra' && w.meta.wireId === target.id,
        );
        if (!wh) return false;
        out.copy(wh.startPos).add(wh.endPos).multiplyScalar(0.5);
        out.y += baseElev;
        return true;
      }
      return false;
    }

    function applyCameraPreset(preset: CameraPreset) {
      const p = CAMERA_PRESETS[preset];
      followTarget = null;
      lastFollowPos = null;
      camTransition = {
        targetPos: new THREE.Vector3(...p.pos),
        targetLook: new THREE.Vector3(...p.target),
      };
      requestRender();
    }

    function focusOnTarget(target: SelectionTarget) {
      let obj: THREE.Object3D | null = null;
      if (target?.kind === 'esp32' && esp32Handles && liveStateRef.current.boardPresent) {
        obj = esp32Handles.group;
      } else if (target?.kind === 'comp') {
        obj = compHandlesMap.get(target.id)?.handle.group ?? null;
      } else if (target?.kind === 'wire') {
        const wh = wireHandles.find(
          (w) =>
            w.meta?.kind === 'pinMap' &&
            w.meta.compId === target.compId &&
            w.meta.pinKey === target.pinKey,
        );
        obj = wh?.mesh ?? null;
      } else if (target?.kind === 'extra_wire') {
        const wh = wireHandles.find(
          (w) => w.meta?.kind === 'extra' && w.meta.wireId === target.id,
        );
        obj = wh?.mesh ?? null;
      } else if (target?.kind === 'enclosure' && enclosureRoot.visible) {
        obj = enclosureRoot;
      }
      if (!obj) {
        obj = circuitRoot;
      }

      scene.updateMatrixWorld(true);
      _tmpBox.setFromObject(obj);
      if (_tmpBox.isEmpty()) return;

      _tmpBox.getCenter(_tmpCenter);
      _tmpBox.getSize(_tmpSize);
      const maxExtent = Math.max(16, _tmpSize.length());
      const dist = Math.max(46, Math.min(210, maxExtent * 1.85));

      _tmpDir.copy(camera.position).sub(controls.target);
      if (_tmpDir.lengthSq() < 0.01) {
        _tmpDir.set(0.65, 0.72, 0.85);
      }
      _tmpDir.normalize();
      if (_tmpDir.y < 0.42) {
        _tmpDir.y = 0.56;
        _tmpDir.normalize();
      }

      if (target) {
        followTarget = target;
        if (getTargetWorldAnchor(target, _tmpVecA)) {
          lastFollowPos = _tmpVecA.clone();
        } else {
          lastFollowPos = _tmpCenter.clone();
        }
      } else {
        followTarget = null;
        lastFollowPos = null;
      }

      camTransition = {
        targetLook: _tmpCenter.clone(),
        targetPos: _tmpCenter.clone().addScaledVector(_tmpDir, dist),
      };
      requestRender();
    }

    sceneCtrlRef.current = {
      rebuildCircuit,
      rebuildEnclosure,
      updateSimulationVisuals,
      updateSelectionVisuals,
      syncRenderQuality,
      applyCameraPreset,
      focusOnTarget,
      requestRender,
    };

    // -----------------------------------------------------------------------
    // Raycast Interaction: Focus, Non-Overlapping Drag, Pin & Wire Dragging
    // -----------------------------------------------------------------------
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const intersectPt = new THREE.Vector3();

    let pointerDownPos = { x: 0, y: 0 };
    let rightDownPos: { x: number; y: number } | null = null;
    let activeButtonId: string | null = null;
    let wasButtonPress = false;
    const localPressedButtons = new Map<string, boolean>();
    const boardBtnPressLevels = new Map<string, number>();
    const buttonReleaseAnimating = new Map<string, number>();
    let dragSession:
      | {
          kind: 'board';
          offsetX: number;
          offsetZ: number;
          planeY: number;
          workingPose: BoardPose;
        }
      | {
          kind: 'comp';
          compId: string;
          offsetX: number;
          offsetZ: number;
          planeY: number;
          workingComp: PlacedComponent;
        }
      | null = null;
    let rotateSession:
      | {
          targetKind: 'board' | 'comp';
          compId?: string;
          axis: 'x' | 'y' | 'z' | 'lift' | 'free';
          startClientX: number;
          startClientY: number;
          initRotX: number;
          initRotY: number;
          initRotZ: number;
          initY: number;
          workingPose?: BoardPose;
          workingComp?: PlacedComponent;
        }
      | null = null;
    let wireDragSession:
      | {
          kind: 'new';
          from: WireEndpoint;
          anchorLocal: THREE.Vector3;
          anchorNormal: THREE.Vector3;
        }
      | {
          kind: 'finish_pending';
          from: WireEndpoint;
          to: WireEndpoint;
          anchorLocal: THREE.Vector3;
          anchorNormal: THREE.Vector3;
        }
      | {
          kind: 'reconnect';
          wire: JumperWireMeta;
          draggedEnd: 'from' | 'to';
          anchorEp: WireEndpoint;
          anchorLocal: THREE.Vector3;
          anchorNormal: THREE.Vector3;
        }
      | null = null;
    let waypointDragSession:
      | {
          wireId: string;
          wpIndex: number;
          axis: 'xz' | 'y';
          workingWaypoints: WireWaypoint[];
          initY: number;
          startClientY: number;
          planeY: number;
        }
      | null = null;
    let clipDragSession:
      | {
          clipId: string;
          offsetX: number;
          offsetZ: number;
          workingX: number;
          workingZ: number;
        }
      | null = null;

    const getBaseCursorForTool = (tool: InteractionTool) =>
      tool === 'move' ? 'move' : tool === 'wire' ? 'crosshair' : 'grab';

    const syncViewportRect = () => {
      const rect = renderer.domElement.getBoundingClientRect();
      viewportMetricsRef.current = {
        left: rect.left,
        top: rect.top,
        w: rect.width || container.clientWidth || 900,
        h: rect.height || container.clientHeight || 640,
      };
    };

    const hideCalloutDom = () => {
      if (hoverStateRef.current.calloutVisible) {
        if (calloutSvgRef.current) {
          calloutSvgRef.current.style.opacity = '0';
          calloutSvgRef.current.style.visibility = 'hidden';
        }
        if (calloutCardRef.current) {
          calloutCardRef.current.style.opacity = '0';
          calloutCardRef.current.style.visibility = 'hidden';
        }
        hoverStateRef.current.calloutVisible = false;
      }
      if (hoverStateRef.current.calloutKey !== null) {
        hoverStateRef.current.calloutKey = null;
        setCalloutData(null);
      }
    };

    const applyCalloutDom = (projected: ProjectedCallout | null) => {
      if (!projected) {
        hideCalloutDom();
        return;
      }
      if (hoverStateRef.current.calloutKey !== projected.key) {
        hoverStateRef.current.calloutKey = projected.key;
        setCalloutData({ key: projected.key, info: projected.info });
      }
      const cardW = cardSizeRef.current.w;
      const cardAttachX =
        projected.cardSide === 'left' ? projected.cardX + cardW : projected.cardX;
      const cardAttachY = projected.cardY + 26;
      const elbowX =
        projected.cardSide === 'left' ? cardAttachX + 18 : cardAttachX - 18;

      const svg = calloutSvgRef.current;
      if (svg) {
        const vpKey = `${projected.viewportW}x${projected.viewportH}`;
        if (hoverStateRef.current.lastViewportKey !== vpKey) {
          hoverStateRef.current.lastViewportKey = vpKey;
          svg.setAttribute('viewBox', `0 0 ${projected.viewportW} ${projected.viewportH}`);
        }
        if (!hoverStateRef.current.calloutVisible) {
          svg.style.opacity = '1';
          svg.style.visibility = 'visible';
        }
      }
      if (calloutPolyRef.current) {
        calloutPolyRef.current.setAttribute(
          'points',
          `${projected.anchorX.toFixed(1)},${projected.anchorY.toFixed(1)} ${elbowX.toFixed(1)},${cardAttachY.toFixed(1)} ${cardAttachX.toFixed(1)},${cardAttachY.toFixed(1)}`,
        );
        calloutPolyRef.current.setAttribute('stroke', projected.info.accentColor);
      }
      if (calloutRingOuterRef.current) {
        calloutRingOuterRef.current.setAttribute('cx', projected.anchorX.toFixed(1));
        calloutRingOuterRef.current.setAttribute('cy', projected.anchorY.toFixed(1));
        calloutRingOuterRef.current.setAttribute('stroke', projected.info.accentColor);
      }
      if (calloutRingInnerRef.current) {
        calloutRingInnerRef.current.setAttribute('cx', projected.anchorX.toFixed(1));
        calloutRingInnerRef.current.setAttribute('cy', projected.anchorY.toFixed(1));
        calloutRingInnerRef.current.setAttribute('fill', projected.info.accentColor);
      }
      const card = calloutCardRef.current;
      if (card) {
        card.style.transform = `translate3d(${projected.cardX.toFixed(1)}px, ${projected.cardY.toFixed(1)}px, 0)`;
        if (!hoverStateRef.current.calloutVisible) {
          card.style.opacity = '1';
          card.style.visibility = 'visible';
        }
      }
      hoverStateRef.current.calloutVisible = true;
    };

    const setHoverUi = (label: { text: string; x: number; y: number } | null, cursor: string | null) => {
      const resolvedCursor = cursor ?? getBaseCursorForTool(liveStateRef.current.interactionTool);
      if (hoverStateRef.current.cursor !== resolvedCursor) {
        hoverStateRef.current.cursor = resolvedCursor;
        container.style.cursor = resolvedCursor;
      }
      const lblEl = hoverLabelRef.current;
      if (!lblEl) return;
      if (label) {
        if (hoverStateRef.current.text !== label.text) {
          hoverStateRef.current.text = label.text;
          lblEl.textContent = label.text;
        }
        const vm = viewportMetricsRef.current;
        const maxX = Math.max(24, vm.w - hoverLabelSizeRef.current.w - 12);
        const tx = Math.min(Math.max(12, label.x + 14), maxX);
        const ty = Math.max(12, label.y - 26);
        lblEl.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
        if (!hoverStateRef.current.labelVisible) {
          lblEl.style.opacity = '1';
          lblEl.style.visibility = 'visible';
          hoverStateRef.current.labelVisible = true;
        }
        if (hoverStateRef.current.calloutVisible) {
          hideCalloutDom();
        }
      } else {
        if (hoverStateRef.current.text !== null) {
          hoverStateRef.current.text = null;
        }
        if (hoverStateRef.current.labelVisible) {
          lblEl.style.opacity = '0';
          lblEl.style.visibility = 'hidden';
          hoverStateRef.current.labelVisible = false;
        }
      }
    };

    const _projVec = new THREE.Vector3();
    const projectCallout = (
      key: string,
      worldAnchor: THREE.Vector3,
      info: HoverCalloutInfo,
      rectW: number,
      rectH: number,
    ): ProjectedCallout | null => {
      _projVec.copy(worldAnchor).project(camera);
      if (_projVec.z < -1 || _projVec.z > 1) return null;
      const anchorX = (_projVec.x * 0.5 + 0.5) * rectW;
      const anchorY = (-_projVec.y * 0.5 + 0.5) * rectH;
      if (anchorX < -20 || anchorX > rectW + 20 || anchorY < -20 || anchorY > rectH + 20) return null;

      const cardW = cardSizeRef.current.w;
      const cardH = cardSizeRef.current.h;
      const placeLeft = anchorX > rectW * 0.56;
      const cardSide: 'left' | 'right' = placeLeft ? 'left' : 'right';
      const rawCardX = placeLeft ? anchorX - cardW - 44 : anchorX + 44;
      const rawCardY = anchorY - 48;
      const cardX = Math.max(14, Math.min(rectW - cardW - 14, rawCardX));
      const cardY = Math.max(58, Math.min(rectH - cardH - 76, rawCardY));
      return {
        key,
        info,
        anchorX,
        anchorY,
        cardX,
        cardY,
        cardSide,
        viewportW: rectW,
        viewportH: rectH,
      };
    };

    const clearHoverInspection = () => {
      const hadHover =
        hoveredCompId !== null ||
        hoveredIsEsp32 ||
        hoveredSubpartId !== null ||
        hoveredCompSubpart !== null;
      hoveredCompId = null;
      hoveredIsEsp32 = false;
      hoveredSubpartId = null;
      hoveredCompSubpart = null;
      hideCalloutDom();
      if (hadHover) requestRender();
    };

    const updatePointer = (e: PointerEvent) => {
      const vm = viewportMetricsRef.current;
      pointer.x = ((e.clientX - vm.left) / vm.w) * 2 - 1;
      pointer.y = -((e.clientY - vm.top) / vm.h) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
    };

    const appendIntersectingTargets = (
      targets: THREE.Object3D[],
      includeEsp32: boolean,
      compFilter?: (entry: CompHandleEntry) => boolean,
    ) => {
      circuitRoot.updateWorldMatrix(true, false);
      if (includeEsp32 && esp32Handles && liveStateRef.current.boardPresent) {
        esp32Handles.group.updateWorldMatrix(false, false);
        if (esp32LocalBox.isEmpty()) {
          esp32Handles.group.updateMatrixWorld(true);
          targets.push(esp32Handles.group);
        } else {
          _rayBox.copy(esp32LocalBox).applyMatrix4(esp32Handles.group.matrixWorld);
          if (raycaster.ray.intersectsBox(_rayBox)) {
            esp32Handles.group.updateMatrixWorld(true);
            targets.push(esp32Handles.group);
          }
        }
      }
      for (const entry of compHandlesMap.values()) {
        if (compFilter && !compFilter(entry)) continue;
        entry.handle.group.updateWorldMatrix(false, false);
        if (entry.localBox.isEmpty()) {
          entry.handle.group.updateMatrixWorld(true);
          targets.push(entry.handle.group);
        } else {
          _rayBox.copy(entry.localBox).applyMatrix4(entry.handle.group.matrixWorld);
          if (raycaster.ray.intersectsBox(_rayBox)) {
            entry.handle.group.updateMatrixWorld(true);
            targets.push(entry.handle.group);
          }
        }
      }
    };

    const pickPinAtPointer = (
      excludeSelf?: WireEndpoint,
    ): {
      endpoint: WireEndpoint;
      label: string;
      localPos: THREE.Vector3;
      normal: THREE.Vector3;
      distance: number;
    } | null => {
      const targets: THREE.Object3D[] = [];
      appendIntersectingTargets(targets, true);
      if (targets.length === 0) return null;
      const hits = raycaster.intersectObjects(targets, true);
      for (const h of hits) {
        if (h.object.userData?.esp32PinLabel) {
          const pinLabel = String(h.object.userData.esp32PinLabel);
          const pinSide = h.object.userData.esp32PinSide as 'left' | 'right' | undefined;
          const exactPinLabel =
            pinLabel === 'GND' ? (pinSide === 'left' ? 'GND_L' : 'GND_R') : pinLabel;
          const ep: WireEndpoint = { kind: 'esp32', pinLabel: exactPinLabel };
          if (excludeSelf && areWireEndpointsEqual(ep, excludeSelf)) continue;
          const pose = resolveEndpointLocalPose(ep, pinSide);
          if (pose) {
            return {
              endpoint: ep,
              label: `ESP32 · ${exactPinLabel}`,
              localPos: pose.pos,
              normal: pose.normal,
              distance: h.distance,
            };
          }
        }
        if (h.object.userData?.compId && h.object.userData?.compPinKey) {
          const compId = String(h.object.userData.compId);
          const pinKey = String(h.object.userData.compPinKey);
          const entry = compHandlesMap.get(compId);
          const ep: WireEndpoint = { kind: 'comp', compId, pinKey };
          if (excludeSelf && areWireEndpointsEqual(ep, excludeSelf)) continue;
          const pose = resolveEndpointLocalPose(ep);
          if (pose && entry) {
            return {
              endpoint: ep,
              label: `${entry.comp.label} · ${pinKey}`,
              localPos: pose.pos,
              normal: pose.normal,
              distance: h.distance,
            };
          }
        }
        if (h.object.userData?.breadboardCompId) {
          const compId = String(h.object.userData.breadboardCompId);
          const entry = compHandlesMap.get(compId);
          if (!entry) continue;
          entry.handle.group.updateMatrixWorld(true);
          _tmpVecA.copy(h.point);
          entry.handle.group.worldToLocal(_tmpVecA);
          const sock = findNearestBreadboardSocket(_tmpVecA.x, _tmpVecA.z, 2.2);
          if (sock) {
            const ep: WireEndpoint = { kind: 'comp', compId, pinKey: sock.key };
            if (excludeSelf && areWireEndpointsEqual(ep, excludeSelf)) continue;
            const pose = resolveEndpointLocalPose(ep);
            if (pose) {
              return {
                endpoint: ep,
                label: `${entry.comp.label} · ${sock.label}`,
                localPos: pose.pos,
                normal: pose.normal,
                distance: h.distance,
              };
            }
          }
        }
      }
      return null;
    };

    const getWireMetaLabel = (meta: JumperWireMeta): string => {
      if (meta.kind === 'pinMap') {
        return `${meta.esp32PinLabel} ↔ ${meta.pinKey}`;
      }
      const f = meta.from.kind === 'esp32' ? meta.from.pinLabel : meta.from.pinKey;
      const t = meta.to.kind === 'esp32' ? meta.to.pinLabel : meta.to.pinKey;
      return `${f} ↔ ${t}`;
    };

    const getWireMetaEndpoints = (
      meta: JumperWireMeta,
    ): { from: WireEndpoint; to: WireEndpoint } => {
      if (meta.kind === 'pinMap') {
        return {
          from: { kind: 'esp32', pinLabel: meta.esp32PinLabel },
          to: { kind: 'comp', compId: meta.compId, pinKey: meta.pinKey },
        };
      }
      return { from: meta.from, to: meta.to };
    };

    const getWireSelectionTarget = (meta: JumperWireMeta): SelectionTarget => {
      if (meta.kind === 'pinMap') {
        return { kind: 'wire', compId: meta.compId, pinKey: meta.pinKey };
      }
      return { kind: 'extra_wire', id: meta.wireId };
    };

    const pickWireAtPointer = (): {
      wire: JumperWireMeta;
      end?: 'from' | 'to';
      nearestEnd: 'from' | 'to';
      distance: number;
    } | null => {
      const hits = raycaster.intersectObjects(wiresGroup.children, true);
      if (hits.length === 0) return null;

      // Priority 1: explicit plug/endpoint collider hit (hMesh, cMesh, pMesh, hitMesh)
      for (const h of hits) {
        if (h.object.userData?.wireEndpoint) {
          const ep = h.object.userData.wireEndpoint as JumperWireMeta & {
            end: 'from' | 'to';
          };
          return { wire: ep, end: ep.end, nearestEnd: ep.end, distance: h.distance };
        }
      }

      // Priority 2: wire tube hit -> resolve nearest plug end by local distance
      for (const h of hits) {
        if (h.object.userData?.wireRef) {
          const wr = h.object.userData.wireRef as JumperWireMeta;
          const wh = wireHandles.find((w) =>
            wr.kind === 'pinMap'
              ? w.meta?.kind === 'pinMap' &&
                w.meta.compId === wr.compId &&
                w.meta.pinKey === wr.pinKey
              : w.meta?.kind === 'extra' && w.meta.wireId === wr.wireId,
          );
          let nearestEnd: 'from' | 'to' = 'from';
          if (wh) {
            _tmpVecA.copy(h.point);
            circuitRoot.worldToLocal(_tmpVecA);
            const dFrom = _tmpVecA.distanceToSquared(wh.startPos);
            const dTo = _tmpVecA.distanceToSquared(wh.endPos);
            nearestEnd = dFrom <= dTo ? 'from' : 'to';
          }
          return { wire: wr, nearestEnd, distance: h.distance };
        }
      }
      return null;
    };

    const pickHardwareAtPointer = (): SelectionTarget => {
      const targets: THREE.Object3D[] = [];
      appendIntersectingTargets(targets, true);
      if (targets.length === 0) return null;
      const hits = raycaster.intersectObjects(targets, true);
      if (hits.length === 0) return null;
      let cur: THREE.Object3D | null = hits[0].object;
      while (cur && cur !== esp32Handles?.group && !cur.name.startsWith('COMP_')) {
        cur = cur.parent;
      }
      if (esp32Handles && cur === esp32Handles.group) return { kind: 'esp32' };
      if (cur && cur.name.startsWith('COMP_')) {
        return { kind: 'comp', id: cur.name.replace('COMP_', '') };
      }
      return null;
    };

    const pickRotGizmoAtPointer = (): 'x' | 'y' | 'z' | 'lift' | null => {
      if (!rotGizmoGroup.visible) return null;
      const prevMask = raycaster.layers.mask;
      raycaster.layers.set(1);
      const hits = raycaster.intersectObjects(rotGizmoGroup.children, false);
      raycaster.layers.mask = prevMask;
      for (const h of hits) {
        const ax = h.object.userData?.gizmoAxis as 'x' | 'y' | 'z' | 'lift' | undefined;
        if (ax) return ax;
      }
      return null;
    };

    const pickWaypointHandleAtPointer = (): {
      wireId: string;
      wpIndex: number;
      isSeed: boolean;
      axis: 'xz' | 'y';
    } | null => {
      if (waypointHandlesGroup.children.length === 0) return null;
      const prevMask = raycaster.layers.mask;
      raycaster.layers.set(1);
      const hits = raycaster.intersectObjects(waypointHandlesGroup.children, true);
      raycaster.layers.mask = prevMask;
      for (const h of hits) {
        const wd = h.object.userData?.waypointDrag as
          | { wireId: string; wpIndex: number; isSeed: boolean; axis: 'xz' | 'y' }
          | undefined;
        if (wd) return wd;
      }
      return null;
    };

    const pickWireClipAtPointer = (): string | null => {
      if (wireClipsGroup.children.length === 0) return null;
      const hits = raycaster.intersectObjects(wireClipsGroup.children, true);
      for (const h of hits) {
        if (h.object.userData?.wireClipId) {
          return String(h.object.userData.wireClipId);
        }
      }
      return null;
    };

    const pickEsp32SubpartAtPointer = (): Esp32SubpartId | null => {
      const st = liveStateRef.current;
      if (!esp32Handles || !st.boardPresent) return null;
      if (st.interactionTool === 'wire' && !st.inspectSubparts) return null;
      const targets: THREE.Object3D[] = [];
      appendIntersectingTargets(targets, true, () => false);
      if (targets.length === 0) return null;
      const hits = raycaster.intersectObjects(targets, true);
      for (const h of hits) {
        // Never allow decorative glow sprites or pin hit-spheres to leak subpart hits!
        if ((h.object as THREE.Sprite).isSprite) continue;
        if (h.object.userData?.esp32PinLabel) continue;
        // If bare PCB substrate is the closest hit, stop immediately -> zero false subpart leaks!
        if (h.object.userData?.isBarePcb) return null;
        let cur: THREE.Object3D | null = h.object;
        while (cur && cur !== esp32Handles.group) {
          if (cur.userData?.esp32SubpartId) {
            return cur.userData.esp32SubpartId as Esp32SubpartId;
          }
          cur = cur.parent;
        }
        // Hit any non-subpart structural mesh (pin strip / bare board) -> stop cleanly
        return null;
      }
      return null;
    };

    const pickCompSubpartAtPointer = (): { compId: string; subpartKey: string } | null => {
      const st = liveStateRef.current;
      if (st.interactionTool === 'wire' && !st.inspectSubparts) return null;
      const boardGroups: THREE.Object3D[] = [];
      appendIntersectingTargets(
        boardGroups,
        false,
        ({ handle }) => Boolean(handle.subparts && Object.keys(handle.subparts).length > 0),
      );
      if (boardGroups.length === 0) return null;
      const hits = raycaster.intersectObjects(boardGroups, true);
      for (const h of hits) {
        if ((h.object as THREE.Sprite).isSprite) continue;
        if (h.object.userData?.compPinKey) continue;
        // Bare PCB hit stops cleanly -> zero false subpart popup leaks on any board!
        if (h.object.userData?.isBarePcb) return null;
        let cur: THREE.Object3D | null = h.object;
        while (cur) {
          if (cur.userData?.compSubpartKey && cur.userData?.compId) {
            return {
              compId: cur.userData.compId as string,
              subpartKey: cur.userData.compSubpartKey as string,
            };
          }
          cur = cur.parent;
        }
        return null;
      }
      return null;
    };

    const pickEnclosureAtPointer = (): SelectionTarget => {
      if (!enclosureRoot.visible) return null;
      const hits = raycaster.intersectObjects(enclosureRoot.children, true);
      return hits.length > 0 ? { kind: 'enclosure' } : null;
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };

    const pickInteractiveButtonAtPointer = (): string | null => {
      const targets: THREE.Object3D[] = [];
      appendIntersectingTargets(targets, true);
      if (targets.length === 0) return null;
      const hits = raycaster.intersectObjects(targets, true);
      for (const h of hits) {
        if ((h.object as THREE.Sprite).isSprite) continue;
        if (h.object.userData?.esp32PinLabel || h.object.userData?.compPinKey) continue;
        const btnId =
          h.object.userData?.interactiveButtonId ??
          h.object.userData?.interactiveBoardBtnId;
        if (btnId) return String(btnId);
        // Stop on solid opaque front mesh so background buttons can't be clicked through boards
        if ((h.object as THREE.Mesh).material && !(h.object as THREE.Mesh).material.valueOf()) continue;
        const mat = (h.object as THREE.Mesh).material as THREE.Material | undefined;
        if (mat && mat.visible !== false) return null;
      }
      return null;
    };

    const onPointerDown = (e: PointerEvent) => {
      syncViewportRect();
      if (e.button === 2) {
        rightDownPos = { x: e.clientX, y: e.clientY };
        return;
      }
      if (e.button !== 0) return;
      setContextMenu(null);
      wasButtonPress = false;
      pointerDownPos = { x: e.clientX, y: e.clientY };
      updatePointer(e);
      const st = liveStateRef.current;
      const tool = st.interactionTool;

      // 0a. If user clicked a 3D sculpting waypoint handle on the selected wire -> drag XZ or Y immediately
      const wpHit = pickWaypointHandleAtPointer();
      if (wpHit) {
        const wh = wireHandles.find((w) => getWireMetaWireId(w.meta) === wpHit.wireId);
        if (wh) {
          const extraMatch =
            wh.meta?.kind === 'extra'
              ? st.extraWires.find((ew) => ew.id === (wh.meta as { wireId: string }).wireId)
              : undefined;
          const existingSpec = resolveWireRouteSpec(wpHit.wireId, st.wireRoutes, extraMatch);
          let workingWaypoints: WireWaypoint[] = [];
          if (!wpHit.isSeed && existingSpec.waypoints && existingSpec.waypoints.length > 0) {
            workingWaypoints = existingSpec.waypoints.map((w) => ({ ...w }));
          } else {
            const pts = wh.curvePolyline.points;
            const mid = pts[Math.floor(pts.length / 2)] ?? wh.startPos;
            workingWaypoints = [
              {
                xMm: Number(mid.x.toFixed(2)),
                yMm: Number(mid.y.toFixed(2)),
                zMm: Number(mid.z.toFixed(2)),
                pinned: true,
              },
            ];
          }
          const targetWp = workingWaypoints[wpHit.wpIndex] ?? workingWaypoints[0];
          controls.enabled = false;
          waypointDragSession = {
            wireId: wpHit.wireId,
            wpIndex: Math.min(wpHit.wpIndex, workingWaypoints.length - 1),
            axis: e.shiftKey ? 'y' : wpHit.axis,
            workingWaypoints,
            initY: targetWp.yMm,
            startClientY: e.clientY,
            planeY: circuitRoot.position.y + targetWp.yMm,
          };
          requestRender();
          return;
        }
      }

      // 0b. Click-to-place physical Cable Clip Anchor when clipPlaceMode is active
      if (st.clipPlaceMode) {
        dragPlane.constant = -circuitRoot.position.y;
        if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          controls.enabled = false;
          callbacksRef.current.onAddWireClip?.(
            Math.round(intersectPt.x),
            Math.round(intersectPt.z),
          );
          requestRender();
          return;
        }
      }

      // 0c. Drag existing physical Cable Clip Anchor
      const clipHitId = pickWireClipAtPointer();
      if (clipHitId && tool !== 'wire' && tool !== 'rotate') {
        const clipObj = (st.wireClips ?? []).find((c) => c.id === clipHitId);
        dragPlane.constant = -circuitRoot.position.y;
        if (clipObj && raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          controls.enabled = false;
          clipDragSession = {
            clipId: clipObj.id,
            offsetX: clipObj.xMm - intersectPt.x,
            offsetZ: clipObj.zMm - intersectPt.z,
            workingX: clipObj.xMm,
            workingZ: clipObj.zMm,
          };
          requestRender();
          return;
        }
      }

      // 0d. If user already started two-click wiring (`pendingWireFrom`), clicking a destination pin finishes it
      if (tool === 'wire' && st.pendingWireFrom) {
        const destPin = pickPinAtPointer(st.pendingWireFrom);
        if (destPin) {
          controls.enabled = false;
          const startPose = resolveEndpointLocalPose(st.pendingWireFrom);
          wireDragSession = {
            kind: 'finish_pending',
            from: st.pendingWireFrom,
            to: destPin.endpoint,
            anchorLocal: startPose?.pos ?? destPin.localPos,
            anchorNormal: startPose?.normal ?? _tmpUpVec.clone(),
          };
          return;
        }
      }

      const pinHit = tool === 'wire' ? pickPinAtPointer() : null;

      // 0e. Priority physical tactile 3D button press (works immediately in Orbit/Move/Inspect, and in Wire mode when not clicking a pin)
      if (tool !== 'wire' || !pinHit) {
        const hitBtnId = pickInteractiveButtonAtPointer();
        if (hitBtnId) {
          activeButtonId = hitBtnId;
          wasButtonPress = true;
          controls.enabled = false;
          localPressedButtons.set(hitBtnId, true);
          const isCompButton = !hitBtnId.startsWith('__esp32_') && !hitBtnId.includes(':');
          if (isCompButton) {
            const entry = compHandlesMap.get(hitBtnId);
            entry?.handle.updateVisual({ buttonPressed: true });
            callbacksRef.current.onToggleButton3D(hitBtnId, true);
          }
          requestRender();
          return;
        }
      }

      const hitWire = tool === 'wire' || tool === 'move' ? pickWireAtPointer() : null;

      // 1. Reconnect an existing wire if grabbing its plug in Move mode OR grabbing a wire away from any pin in Wire mode
      //    (In Wire mode, pin colliders ALWAYS take priority so already-occupied pins can still originate new wires cleanly!)
      const preferPlugReconnect =
        hitWire &&
        ((tool === 'move' && Boolean(hitWire.end)) ||
          (tool === 'wire' && !pinHit));

      if (preferPlugReconnect && hitWire) {
        const draggedEnd = hitWire.end ?? hitWire.nearestEnd;
        const eps = getWireMetaEndpoints(hitWire.wire);
        const anchorEp = draggedEnd === 'from' ? eps.to : eps.from;
        const anchorPose = resolveEndpointLocalPose(anchorEp);
        if (anchorPose) {
          controls.enabled = false;
          wireDragSession = {
            kind: 'reconnect',
            wire: hitWire.wire,
            draggedEnd,
            anchorEp,
            anchorLocal: anchorPose.pos,
            anchorNormal: anchorPose.normal,
          };
          callbacksRef.current.onSelect(getWireSelectionTarget(hitWire.wire));
          return;
        }
      }

      // 2. Wire tool: start click/drag from any pin collider or Breadboard 400pt hole
      if (tool === 'wire' && pinHit) {
        controls.enabled = false;
        wireDragSession = {
          kind: 'new',
          from: pinHit.endpoint,
          anchorLocal: pinHit.localPos,
          anchorNormal: pinHit.normal,
        };
        placeTorusAtPose(hoverRing, pinHit.localPos, pinHit.normal, 2.2);
        hoverRing.visible = true;
        requestRender();
        return;
      }

      // 3. Move tool: drag hardware on its true 3D elevation plane without 2D-wall interference
      if (tool === 'move') {
        const hwHit = pickHardwareAtPointer();
        if (hwHit) {
          if (hwHit.kind === 'esp32') {
            const planeY = circuitRoot.position.y + Math.max(0, st.boardPose.yMm ?? 0);
            dragPlane.constant = -planeY;
            if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
              controls.enabled = false;
              const workingPose: BoardPose = { ...st.boardPose };
              activeDragBoardPose = workingPose;
              dragSession = {
                kind: 'board',
                offsetX: st.boardPose.xMm - intersectPt.x,
                offsetZ: st.boardPose.zMm - intersectPt.z,
                planeY,
                workingPose,
              };
              callbacksRef.current.onSelect({ kind: 'esp32' });
              return;
            }
          }
          if (hwHit.kind === 'comp') {
            const entry = compHandlesMap.get(hwHit.id);
            if (entry) {
              const planeY = circuitRoot.position.y + Math.max(0, entry.comp.yMm ?? 0);
              dragPlane.constant = -planeY;
              if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
                controls.enabled = false;
                const workingComp: PlacedComponent = { ...entry.comp };
                activeDragComp = workingComp;
                entry.comp = workingComp;
                dragSession = {
                  kind: 'comp',
                  compId: hwHit.id,
                  offsetX: entry.comp.xMm - intersectPt.x,
                  offsetZ: entry.comp.zMm - intersectPt.z,
                  planeY,
                  workingComp,
                };
                callbacksRef.current.onSelect({ kind: 'comp', id: hwHit.id });
                return;
              }
            }
          }
        }
      }

      // 3b. Rotate 360° tool: grab any 3D gizmo axis ring / lift arrow OR grab object directly for free trackball rotation
      if (tool === 'rotate') {
        const startRotateForSelection = (
          target: SelectionTarget,
          axis: 'x' | 'y' | 'z' | 'lift' | 'free',
        ): boolean => {
          if (target?.kind === 'esp32' && st.boardPresent) {
            controls.enabled = false;
            const workingPose: BoardPose = { ...st.boardPose };
            activeDragBoardPose = workingPose;
            rotateSession = {
              targetKind: 'board',
              axis,
              startClientX: e.clientX,
              startClientY: e.clientY,
              initRotX: getEffectiveRotXDeg(st.boardPose),
              initRotY: st.boardPose.rotationDeg,
              initRotZ: getEffectiveRotZDeg(st.boardPose),
              initY: st.boardPose.yMm ?? 0,
              workingPose,
            };
            return true;
          }
          if (target?.kind === 'comp') {
            const entry = compHandlesMap.get(target.id);
            const comp = entry?.comp ?? st.components.find((c) => c.id === target.id);
            if (comp && entry) {
              controls.enabled = false;
              const workingComp: PlacedComponent = { ...comp };
              activeDragComp = workingComp;
              entry.comp = workingComp;
              rotateSession = {
                targetKind: 'comp',
                compId: comp.id,
                axis,
                startClientX: e.clientX,
                startClientY: e.clientY,
                initRotX: getEffectiveRotXDeg(comp),
                initRotY: comp.rotationDeg,
                initRotZ: getEffectiveRotZDeg(comp),
                initY: comp.yMm ?? 0,
                workingComp,
              };
              return true;
            }
          }
          return false;
        };

        const gizmoAx = pickRotGizmoAtPointer();
        if (gizmoAx && startRotateForSelection(st.selection, gizmoAx)) {
          return;
        }
        const hwHit = pickHardwareAtPointer();
        if (hwHit && (hwHit.kind === 'esp32' || hwHit.kind === 'comp')) {
          callbacksRef.current.onSelect(hwHit);
          if (startRotateForSelection(hwHit, 'free')) {
            return;
          }
        }
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      updatePointer(e);
      const st = liveStateRef.current;
      const vm = viewportMetricsRef.current;
      const relX = e.clientX - vm.left;
      const relY = e.clientY - vm.top;

      if (waypointDragSession) {
        const ws = waypointDragSession;
        const wp = ws.workingWaypoints[ws.wpIndex];
        const useY = e.shiftKey || ws.axis === 'y';
        if (useY) {
          const dy = ws.startClientY - e.clientY;
          const showEnc = st.mode === 'enclosure' || st.showEnclosureInSim;
          const minAllowedY = showEnc
            ? -(st.enclosureConfig.includePcbStandoffs ? st.enclosureConfig.standoffHeightMm : 0.5) + 1.2
            : 1.0;
          wp.yMm = Number(Math.max(minAllowedY, Math.min(75, ws.initY + dy * 0.25)).toFixed(1));
        } else {
          dragPlane.constant = -ws.planeY;
          if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
            wp.xMm = Number(intersectPt.x.toFixed(1));
            wp.zMm = Number(intersectPt.z.toFixed(1));
          }
        }
        wp.pinned = true;

        const wh = wireHandles.find((w) => getWireMetaWireId(w.meta) === ws.wireId);
        if (wh) {
          const obs = buildCircuitWireObstacles(st.boardPose, st.boardPresent, st.components);
          const showEnc = st.mode === 'enclosure' || st.showEnclosureInSim;
          const standoff = st.enclosureConfig.includePcbStandoffs
            ? st.enclosureConfig.standoffHeightMm
            : 0.5;
          wh.updateEndpoints(
            wh.startPos,
            wh.endPos,
            undefined,
            undefined,
            obs,
            true,
            undefined,
            0,
            {
              routeMode: 'custom',
              customWaypoints: ws.workingWaypoints,
              minYFloorMm: showEnc ? Math.max(-standoff + 1.2, -8) : 1.0,
            },
          );
        }
        const node = waypointHandlesGroup.children[ws.wpIndex];
        if (node) {
          node.position.set(wp.xMm, wp.yMm, wp.zMm);
        }
        setHoverUi(
          {
            text: `X:${wp.xMm} Y:${wp.yMm} Z:${wp.zMm}mm${useY ? '' : ' (Shift=Y)'}`,
            x: relX,
            y: relY,
          },
          'grabbing',
        );
        clearHoverInspection();
        requestRender();
        return;
      }

      if (clipDragSession) {
        dragPlane.constant = -circuitRoot.position.y;
        if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          clipDragSession.workingX = Math.round(intersectPt.x + clipDragSession.offsetX);
          clipDragSession.workingZ = Math.round(intersectPt.z + clipDragSession.offsetZ);
          const ch = clipHandles.find((c) => c.id === clipDragSession!.clipId);
          if (ch) {
            ch.mesh.position.x = clipDragSession.workingX;
            ch.mesh.position.z = clipDragSession.workingZ;
          }
          setHoverUi(
            {
              text: `Clip X:${clipDragSession.workingX} Z:${clipDragSession.workingZ}mm`,
              x: relX,
              y: relY,
            },
            'grabbing',
          );
          requestRender();
        }
        return;
      }

      if (wireDragSession) {
        const excludeSelf =
          wireDragSession.kind === 'new' || wireDragSession.kind === 'finish_pending'
            ? wireDragSession.from
            : wireDragSession.anchorEp;
        const obs = buildCircuitWireObstacles(st.boardPose, st.boardPresent, st.components);
        const snapPin = pickPinAtPointer(excludeSelf);
        if (snapPin) {
          placeTorusAtPose(hoverRing, snapPin.localPos, snapPin.normal, 2.2);
          hoverRing.visible = true;
          updatePreviewWire(
            wireDragSession.anchorLocal,
            snapPin.localPos,
            wireDragSession.anchorNormal,
            snapPin.normal,
            obs,
          );
          setHoverUi({ text: `-> ${snapPin.label}`, x: relX, y: relY }, 'crosshair');
        } else {
          hoverRing.visible = false;
          dragPlane.constant = -(circuitRoot.position.y + 4.5);
          if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
            _tmpVecB.set(intersectPt.x, 4.5, intersectPt.z);
            updatePreviewWire(
              wireDragSession.anchorLocal,
              _tmpVecB,
              wireDragSession.anchorNormal,
              _tmpUpVec,
              obs,
            );
          }
          setHoverUi(null, 'crosshair');
        }
        requestRender();
        return;
      }

      if (rotateSession) {
        pendingRotateMove = { clientX: e.clientX, clientY: e.clientY, shiftKey: e.shiftKey };
        requestRender();
        return;
      }

      if (dragSession) {
        pendingDragMove = { clientX: e.clientX, clientY: e.clientY };
        setHoverUi(null, 'grabbing');
        clearHoverInspection();
        requestRender();
        return;
      }

      // Throttle idle hover raycasting (~28ms) so sweeping across dense circuits stays effortlessly smooth
      const nowHover = performance.now();
      if (!st.pendingWireFrom && nowHover - lastHoverRayTime < 28) {
        return;
      }
      lastHoverRayTime = nowHover;

      // Hide callout cleanly if pointer leaves canvas or user is orbiting with mouse button held
      const insideCanvas =
        e.clientX >= vm.left &&
        e.clientX <= vm.left + vm.w &&
        e.clientY >= vm.top &&
        e.clientY <= vm.top + vm.h;
      if (!insideCanvas || e.buttons !== 0) {
        clearHoverInspection();
        setHoverUi(null, null);
        if (hoverRing.visible) {
          hoverRing.visible = false;
          requestRender();
        }
        return;
      }

      // Hover highlight for 3-Axis 360° Rotation + Lift Gizmo rings
      if (st.interactionTool === 'rotate' && rotGizmoGroup.visible) {
        const gAx = pickRotGizmoAtPointer();
        if (gAx !== hoveredGizmoAxis) {
          syncGizmoHighlight(gAx);
          requestRender();
        }
        if (gAx) {
          const axisHint =
            gAx === 'x'
              ? st.lang === 'th' ? 'หมุนแกน X (ก้ม-เงย 360°)' : 'Rotate X (Pitch 360°)'
              : gAx === 'y'
                ? st.lang === 'th' ? 'หมุนแกน Y (รอบทิศ 360°)' : 'Rotate Y (Yaw 360°)'
                : gAx === 'z'
                  ? st.lang === 'th' ? 'หมุนแกน Z (เอียงข้าง 360°)' : 'Rotate Z (Roll 360°)'
                  : st.lang === 'th' ? 'ดึงขึ้น-ลง ปรับความสูง Y (mm)' : 'Drag up/down for Height Y (mm)';
          clearHoverInspection();
          setHoverUi({ text: axisHint, x: relX, y: relY }, 'grab');
          return;
        }
      } else if (hoveredGizmoAxis !== null) {
        syncGizmoHighlight(null);
        requestRender();
      }

      // Update live rubber-band wire preview if two-click wiring is in progress
      if (st.pendingWireFrom) {
        const obs = buildCircuitWireObstacles(st.boardPose, st.boardPresent, st.components);
        const pinHitPending = pickPinAtPointer(st.pendingWireFrom);
        const pA = resolveEndpointLocalPose(st.pendingWireFrom);
        if (pinHitPending) {
          placeTorusAtPose(hoverRing, pinHitPending.localPos, pinHitPending.normal, 2.2);
          hoverRing.visible = true;
          updatePreviewWire(
            pA?.pos ?? null,
            pinHitPending.localPos,
            pA?.normal,
            pinHitPending.normal,
            obs,
          );
          setHoverUi({ text: `-> ${pinHitPending.label}`, x: relX, y: relY }, 'crosshair');
          clearHoverInspection();
          requestRender();
          return;
        }
        dragPlane.constant = -(circuitRoot.position.y + 4.5);
        if (pA && raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          _tmpVecB.set(intersectPt.x, 4.5, intersectPt.z);
          updatePreviewWire(pA.pos, _tmpVecB, pA.normal, _tmpUpVec, obs);
          requestRender();
        }
      } else if (previewWireMesh) {
        updatePreviewWire(null, null);
        requestRender();
      }

      // Universal Learn-ESP32 style Hover Inspection (pins/sockets -> wires -> components/ESP32)
      const isPrintBed = st.mode === 'enclosure' && st.viewPresentation === 'print_bed';
      if (!isPrintBed) {
        // 1. Pin or Breadboard 400-pt socket hover (works in orbit, move, AND wire modes!)
        const pinHit = pickPinAtPointer(st.pendingWireFrom ?? undefined);
        if (pinHit) {
          placeTorusAtPose(hoverRing, pinHit.localPos, pinHit.normal, 2.2);
          hoverRing.visible = true;
          const hadLift =
            hoveredCompId !== null ||
            hoveredIsEsp32 ||
            hoveredSubpartId !== null ||
            hoveredCompSubpart !== null;
          hoveredCompId = null;
          hoveredIsEsp32 = false;
          hoveredSubpartId = null;
          hoveredCompSubpart = null;

          let info: HoverCalloutInfo | null = null;
          let key = '';
          const ep = pinHit.endpoint;
          if (ep.kind === 'esp32') {
            key = `pin:esp32:${ep.pinLabel}`;
            info = describeEsp32PinCallout(
              ep.pinLabel,
              st.components,
              st.extraWires,
              st.lang,
            );
          } else {
            const comp = st.components.find((c) => c.id === ep.compId);
            if (comp) {
              key = `pin:comp:${comp.id}:${ep.pinKey}`;
              info = describeComponentPinCallout(
                comp,
                ep.pinKey,
                st.components,
                st.extraWires,
                st.lang,
                st.boardPresent,
              );
            }
          }

          if (info) {
            _tmpVecC.copy(pinHit.localPos);
            _tmpVecC.y += circuitRoot.position.y + 1.2;
            const projected = projectCallout(key, _tmpVecC, info, vm.w, vm.h);
            applyCalloutDom(projected);
          }
          setHoverUi(null, st.interactionTool === 'wire' ? 'crosshair' : 'pointer');
          if (hadLift || hoverRing.visible) requestRender();
          return;
        }

        if (hoverRing.visible) {
          hoverRing.visible = false;
          requestRender();
        }

        // 2. Wire hover
        const wireHit = pickWireAtPointer();
        if (wireHit) {
          const hadLift =
            hoveredCompId !== null ||
            hoveredIsEsp32 ||
            hoveredSubpartId !== null ||
            hoveredCompSubpart !== null;
          hoveredCompId = null;
          hoveredIsEsp32 = false;
          hoveredSubpartId = null;
          hoveredCompSubpart = null;
          const eps = getWireMetaEndpoints(wireHit.wire);
          const wh = wireHandles.find((w) =>
            wireHit.wire.kind === 'pinMap'
              ? w.meta?.kind === 'pinMap' &&
                w.meta.compId === wireHit.wire.compId &&
                w.meta.pinKey === wireHit.wire.pinKey
              : w.meta?.kind === 'extra' && w.meta.wireId === wireHit.wire.wireId,
          );
          if (wh) {
            _tmpVecC.copy(wh.startPos).add(wh.endPos).multiplyScalar(0.5);
            _tmpVecC.y += circuitRoot.position.y + 8;
            const info = describeWireCallout(
              eps.from,
              eps.to,
              st.components,
              st.extraWires,
              st.lang,
              st.boardPresent,
            );
            const key = `wire:${getWireMetaLabel(wireHit.wire)}`;
            const projected = projectCallout(key, _tmpVecC, info, vm.w, vm.h);
            applyCalloutDom(projected);
          }
          setHoverUi(null, 'pointer');
          if (hadLift) requestRender();
          return;
        }

        // 3. Liftable ESP32 DevKit V1 sub-part inspection (WROOM, USB-C, CP2102, AMS1117, EN/BOOT, LEDs)
        const subpartHit = pickEsp32SubpartAtPointer();
        if (subpartHit && esp32Handles) {
          const sub = esp32Handles.subparts[subpartHit];
          if (sub) {
            const changed =
              hoveredSubpartId !== subpartHit ||
              hoveredCompId !== null ||
              hoveredIsEsp32 ||
              hoveredCompSubpart !== null;
            hoveredSubpartId = subpartHit;
            hoveredCompId = null;
            hoveredIsEsp32 = false;
            hoveredCompSubpart = null;
            scene.updateMatrixWorld(true);
            sub.group.getWorldPosition(_tmpVecC);
            _tmpVecC.y += sub.anchorHeight + 2.4;
            const info = describeEsp32SubpartCallout(subpartHit, st.lang);
            const projected = projectCallout(
              `subpart:${subpartHit}`,
              _tmpVecC,
              info,
              vm.w,
              vm.h,
            );
            applyCalloutDom(projected);
            setHoverUi(null, 'pointer');
            if (changed) requestRender();
            return;
          }
        }

        // 3b. Liftable sub-part inspection on ALL 11 MCU & Raspberry Pi boards!
        const boardSubHit = pickCompSubpartAtPointer();
        if (boardSubHit) {
          const comp = st.components.find((c) => c.id === boardSubHit.compId);
          const entry = compHandlesMap.get(boardSubHit.compId);
          const sub = entry?.handle.subparts?.[boardSubHit.subpartKey];
          if (comp && sub) {
            const changed =
              hoveredCompSubpart?.compId !== boardSubHit.compId ||
              hoveredCompSubpart?.subpartKey !== boardSubHit.subpartKey ||
              hoveredSubpartId !== null ||
              hoveredCompId !== null ||
              hoveredIsEsp32;
            hoveredCompSubpart = boardSubHit;
            hoveredSubpartId = null;
            hoveredCompId = null;
            hoveredIsEsp32 = false;
            scene.updateMatrixWorld(true);
            sub.group.getWorldPosition(_tmpVecC);
            _tmpVecC.y += sub.anchorHeight + 2.4;
            const info = describeBoardSubpartCallout(comp.type, boardSubHit.subpartKey, st.lang);
            const projected = projectCallout(
              `boardsub:${comp.id}:${boardSubHit.subpartKey}`,
              _tmpVecC,
              info,
              vm.w,
              vm.h,
            );
            applyCalloutDom(projected);
            setHoverUi(null, 'pointer');
            if (changed) requestRender();
            return;
          }
        }

        // 4. Hardware component hover -> selective 3D lift + SVG leader-line callout
        // (Bare PCB hover on ESP32, all 11 MCU/Pi boards, and 400pt breadboards stays quiet so pin/subpart inspection never flickers!)
        const hwHit = pickHardwareAtPointer();
        if (hwHit?.kind === 'comp') {
          const comp = st.components.find((c) => c.id === hwHit.id);
          const entry = compHandlesMap.get(hwHit.id);
          if (comp && entry && !isMcuBoardType(comp.type) && comp.type !== 'breadboard') {
            const changed =
              hoveredCompId !== comp.id ||
              hoveredIsEsp32 ||
              hoveredSubpartId !== null ||
              hoveredCompSubpart !== null;
            hoveredCompId = comp.id;
            hoveredIsEsp32 = false;
            hoveredSubpartId = null;
            hoveredCompSubpart = null;
            const fp = getComponentFootprintMm(comp);
            const effH = comp.standVertical ? fp.length : fp.height;
            _tmpVecC.set(
              comp.xMm,
              circuitRoot.position.y + comp.yMm + Math.min(26, effH * 0.85) + 2.6,
              comp.zMm,
            );
            const info = describeComponentCallout(
              comp,
              st.components,
              st.extraWires,
              st.lang,
              st.boardPresent,
            );
            const projected = projectCallout(
              `comp:${comp.id}`,
              _tmpVecC,
              info,
              vm.w,
              vm.h,
            );
            applyCalloutDom(projected);
            setHoverUi(null, 'pointer');
            if (changed) requestRender();
            return;
          }
        }
      }

      clearHoverInspection();
      setHoverUi(null, null);
    };

    const onPointerUp = (e: PointerEvent) => {
      // Quick right-click (< 5px travel) opens Smart Code Context Menu without conflicting with right-drag pan!
      if (e.button === 2) {
        const down = rightDownPos;
        rightDownPos = null;
        if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) {
          const rect = renderer.domElement.getBoundingClientRect();
          const inside =
            e.clientX >= rect.left &&
            e.clientX <= rect.right &&
            e.clientY >= rect.top &&
            e.clientY <= rect.bottom;
          if (!inside) return;

          updatePointer(e);
          const st = liveStateRef.current;
          const menuX = Math.max(12, Math.min(rect.width - 274, e.clientX - rect.left + 6));
          const menuY = Math.max(54, Math.min(rect.height - 235, e.clientY - rect.top + 6));

          const pinHit = pickPinAtPointer();
          if (pinHit) {
            const ep = pinHit.endpoint;
            if (ep.kind === 'esp32') {
              const info = describeEsp32PinCallout(ep.pinLabel, st.components, st.extraWires, st.lang);
              const smartSpec = buildSmartInsertForEsp32Pin(ep.pinLabel, st.components, st.extraWires);
              hideCalloutDom();
              setContextMenu({
                x: menuX,
                y: menuY,
                badge: info.badge,
                title: info.title,
                subtitle: info.subtitle,
                accentColor: info.accentColor,
                smartSpec,
                cursorSnippet: smartSpec.cursorSnippet,
                selectionTarget: { kind: 'esp32' },
                canDelete: false,
              });
              return;
            }
            const comp = st.components.find((c) => c.id === ep.compId);
            if (comp) {
              const info = describeComponentPinCallout(comp, ep.pinKey, st.components, st.extraWires, st.lang);
              const smartSpec = buildSmartInsertForComponentPin(comp, ep.pinKey, st.components, st.extraWires);
              hideCalloutDom();
              setContextMenu({
                x: menuX,
                y: menuY,
                badge: info.badge,
                title: info.title,
                subtitle: info.subtitle,
                accentColor: info.accentColor,
                smartSpec,
                cursorSnippet: smartSpec.cursorSnippet,
                selectionTarget: { kind: 'comp', id: comp.id },
                canDelete: true,
              });
              return;
            }
          }

          const wireHit = pickWireAtPointer();
          if (wireHit) {
            const eps = getWireMetaEndpoints(wireHit.wire);
            const info = describeWireCallout(eps.from, eps.to, st.components, st.extraWires, st.lang);
            const wt = getWireSelectionTarget(wireHit.wire);
            const wireId = getWireMetaWireId(wireHit.wire);
            const wireHits = raycaster.intersectObjects(wiresGroup.children, true);
            let hitPtLocal: { xMm: number; yMm: number; zMm: number } | undefined;
            if (wireHits.length > 0) {
              _tmpVecA.copy(wireHits[0].point);
              circuitRoot.worldToLocal(_tmpVecA);
              hitPtLocal = {
                xMm: Number(_tmpVecA.x.toFixed(1)),
                yMm: Number(Math.max(1.5, _tmpVecA.y).toFixed(1)),
                zMm: Number(_tmpVecA.z.toFixed(1)),
              };
            }
            let smartSpec: SmartInsertSpec | undefined;
            if (eps.from.kind === 'esp32') {
              smartSpec = buildSmartInsertForEsp32Pin(eps.from.pinLabel, st.components, st.extraWires);
            } else if (eps.to.kind === 'esp32') {
              smartSpec = buildSmartInsertForEsp32Pin(eps.to.pinLabel, st.components, st.extraWires);
            }
            hideCalloutDom();
            setContextMenu({
              x: menuX,
              y: menuY,
              badge: info.badge,
              title: info.title,
              subtitle: info.subtitle,
              accentColor: info.accentColor,
              smartSpec,
              cursorSnippet: smartSpec?.cursorSnippet,
              selectionTarget: wt,
              canDelete: true,
              wireContext: wireId ? { wireId, hitPointLocal: hitPtLocal } : undefined,
            });
            return;
          }

          const rightClipId = pickWireClipAtPointer();
          if (rightClipId) {
            hideCalloutDom();
            setContextMenu({
              x: menuX,
              y: menuY,
              badge: st.lang === 'th' ? 'คลิปรัดสาย' : 'CABLE CLIP',
              title: rightClipId,
              subtitle: st.lang === 'th' ? 'ตัวยึดจัดระเบียบสายไฟบนบอร์ด' : 'Workbench cable routing anchor',
              accentColor: '#EA580C',
              canDelete: false,
              clipId: rightClipId,
            });
            return;
          }

          const subpartHit = pickEsp32SubpartAtPointer();
          if (subpartHit) {
            const info = describeEsp32SubpartCallout(subpartHit, st.lang);
            const smartSpec = buildSmartInsertForSubpart(subpartHit);
            hideCalloutDom();
            setContextMenu({
              x: menuX,
              y: menuY,
              badge: info.badge,
              title: info.title,
              subtitle: info.subtitle,
              accentColor: info.accentColor,
              smartSpec,
              cursorSnippet: smartSpec.cursorSnippet,
              selectionTarget: { kind: 'esp32' },
              canDelete: false,
            });
            return;
          }

          const boardSubHit = pickCompSubpartAtPointer();
          if (boardSubHit) {
            const comp = st.components.find((c) => c.id === boardSubHit.compId);
            if (comp) {
              const info = describeBoardSubpartCallout(comp.type, boardSubHit.subpartKey, st.lang);
              const smartSpec = buildSmartInsertForBoardSubpart(comp.type, boardSubHit.subpartKey);
              hideCalloutDom();
              setContextMenu({
                x: menuX,
                y: menuY,
                badge: info.badge,
                title: info.title,
                subtitle: info.subtitle,
                accentColor: info.accentColor,
                smartSpec,
                cursorSnippet: smartSpec.cursorSnippet,
                selectionTarget: { kind: 'comp', id: comp.id },
                canDelete: true,
              });
              return;
            }
          }

          const hwHit = pickHardwareAtPointer();
          if (hwHit?.kind === 'comp') {
            const comp = st.components.find((c) => c.id === hwHit.id);
            if (comp) {
              const info = describeComponentCallout(comp, st.components, st.extraWires, st.lang);
              const smartSpec = buildSmartInsertForComponent(comp, st.components, st.extraWires);
              hideCalloutDom();
              setContextMenu({
                x: menuX,
                y: menuY,
                badge: info.badge,
                title: info.title,
                subtitle: info.subtitle,
                accentColor: info.accentColor,
                smartSpec,
                cursorSnippet: smartSpec.cursorSnippet,
                selectionTarget: { kind: 'comp', id: comp.id },
                canDelete: true,
              });
              return;
            }
          } else if (hwHit?.kind === 'esp32' && st.boardPresent) {
            const info = describeEsp32BoardCallout(st.lang);
            const smartSpec = buildSmartInsertForSubpart('led_gpio2');
            hideCalloutDom();
            setContextMenu({
              x: menuX,
              y: menuY,
              badge: info.badge,
              title: info.title,
              subtitle: info.subtitle,
              accentColor: info.accentColor,
              smartSpec,
              cursorSnippet: 'LED_BUILTIN',
              selectionTarget: { kind: 'esp32' },
              canDelete: true,
            });
            return;
          }

          dragPlane.constant = -circuitRoot.position.y;
          if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
            hideCalloutDom();
            setContextMenu({
              x: menuX,
              y: menuY,
              badge: st.lang === 'th' ? 'พื้นที่จัดสาย' : 'WORKBENCH',
              title: `(${Math.round(intersectPt.x)}, ${Math.round(intersectPt.z)}) mm`,
              subtitle: st.lang === 'th' ? 'คลิกเพื่อวางคลิปรัดสายไฟตรงนี้' : 'Place a physical cable clip here',
              accentColor: '#334155',
              canDelete: false,
              groundPoint: {
                xMm: Math.round(intersectPt.x),
                zMm: Math.round(intersectPt.z),
              },
            });
            return;
          }

          setContextMenu(null);
        }
        return;
      }

      if (e.button !== 0) return;

      const dx = e.clientX - pointerDownPos.x;
      const dy = e.clientY - pointerDownPos.y;
      const wasClick = Math.hypot(dx, dy) < 6;

      if (waypointDragSession) {
        const ws = waypointDragSession;
        waypointDragSession = null;
        controls.enabled = true;
        setHoverUi(null, null);
        const stUp = liveStateRef.current;
        const extraMatch = stUp.extraWires.find((ew) => `extra:${ew.id}` === ws.wireId);
        const prevSpec = resolveWireRouteSpec(ws.wireId, stUp.wireRoutes, extraMatch);
        callbacksRef.current.onUpdateWireRoute?.(ws.wireId, {
          ...prevSpec,
          mode: 'custom',
          waypoints: ws.workingWaypoints,
        });
        requestRender();
        return;
      }

      if (clipDragSession) {
        const cs = clipDragSession;
        clipDragSession = null;
        controls.enabled = true;
        setHoverUi(null, null);
        if (!wasClick) {
          callbacksRef.current.onMoveWireClip?.(cs.clipId, cs.workingX, cs.workingZ);
        }
        requestRender();
        return;
      }

      if (liveStateRef.current.clipPlaceMode) {
        controls.enabled = true;
        return;
      }

      if (wireDragSession) {
        updatePointer(e);
        const session = wireDragSession;
        wireDragSession = null;
        controls.enabled = true;
        updatePreviewWire(null, null);
        hoverRing.visible = false;
        setHoverUi(null, null);

        if (session.kind === 'reconnect') {
          if (wasClick) {
            const wt = getWireSelectionTarget(session.wire);
            callbacksRef.current.onSelect(wt);
            focusOnTarget(wt);
          } else {
            const snapPin = pickPinAtPointer(session.anchorEp);
            if (snapPin) {
              callbacksRef.current.onReconnectWire(
                session.wire,
                session.draggedEnd,
                snapPin.endpoint,
              );
            }
          }
          requestRender();
          return;
        }

        if (session.kind === 'finish_pending') {
          if (wasClick) {
            callbacksRef.current.onConnectWire(session.from, session.to);
          } else {
            const snapPin = pickPinAtPointer(session.from);
            if (snapPin) {
              callbacksRef.current.onConnectWire(session.from, snapPin.endpoint);
            } else {
              callbacksRef.current.onConnectWire(session.from, session.to);
            }
          }
          requestRender();
          return;
        }

        // 'new' wire session
        if (wasClick) {
          callbacksRef.current.onWirePinPick(session.from);
        } else {
          const snapPin = pickPinAtPointer(session.from);
          if (snapPin) {
            callbacksRef.current.onConnectWire(session.from, snapPin.endpoint);
          }
        }
        requestRender();
        return;
      }

      if (rotateSession) {
        processPendingDragOrRotate();
        pendingRotateMove = null;
        const rs = rotateSession;
        rotateSession = null;
        activeDragBoardPose = null;
        activeDragComp = null;
        controls.enabled = true;
        setHoverUi(null, null);
        const stUp = liveStateRef.current;
        const activeEncUp =
          stUp.mode === 'enclosure' || stUp.showEnclosureInSim ? stUp.enclosureConfig : null;
        if (!wasClick) {
          if (rs.targetKind === 'board' && rs.workingPose) {
            const fp = getEsp32Footprint(rs.workingPose);
            const snapped = resolveNonOverlappingPose({
              movingId: '__esp32__',
              targetX: rs.workingPose.xMm,
              targetZ: rs.workingPose.zMm,
              prevX: stUp.boardPose.xMm,
              prevZ: stUp.boardPose.zMm,
              halfW: fp.halfW,
              halfL: fp.halfL,
              movingYMm: rs.workingPose.yMm ?? 0,
              boardPose: rs.workingPose,
              boardPresent: stUp.boardPresent,
              components: stUp.components,
              enclosureConfig: activeEncUp,
            });
            rs.workingPose.xMm = snapped.xMm;
            rs.workingPose.zMm = snapped.zMm;
            callbacksRef.current.onMoveBoard({ ...rs.workingPose });
          } else if (rs.compId && rs.workingComp) {
            const fp = getComponentFootprint(rs.workingComp);
            const snapped = resolveNonOverlappingPose({
              movingId: rs.compId,
              targetX: rs.workingComp.xMm,
              targetZ: rs.workingComp.zMm,
              prevX: rs.workingComp.xMm,
              prevZ: rs.workingComp.zMm,
              halfW: fp.halfW,
              halfL: fp.halfL,
              movingYMm: rs.workingComp.yMm ?? 0,
              movingComp: rs.workingComp,
              boardPose: stUp.boardPose,
              boardPresent: stUp.boardPresent,
              components: stUp.components,
              enclosureConfig: isPropComponent(rs.workingComp.type) ? null : activeEncUp,
            });
            rs.workingComp.xMm = snapped.xMm;
            rs.workingComp.zMm = snapped.zMm;
            callbacksRef.current.onTransformComponent?.(rs.compId, {
              xMm: rs.workingComp.xMm,
              zMm: rs.workingComp.zMm,
              rotXDeg: rs.workingComp.rotXDeg,
              rotationDeg: rs.workingComp.rotationDeg,
              rotZDeg: rs.workingComp.rotZDeg,
              yMm: rs.workingComp.yMm,
              standVertical: rs.workingComp.standVertical,
            });
          }
          rebuildWiresOnly(stUp.boardPose, stUp.boardPresent, getEffectiveComponents(), stUp.extraWires);
        }
        requestRender();
      }
      if (dragSession) {
        processPendingDragOrRotate();
        pendingDragMove = null;
        const ds = dragSession;
        dragSession = null;
        activeDragBoardPose = null;
        activeDragComp = null;
        controls.enabled = true;
        setHoverUi(null, null);
        const stUp = liveStateRef.current;
        const activeEncUp =
          stUp.mode === 'enclosure' || stUp.showEnclosureInSim ? stUp.enclosureConfig : null;
        if (!wasClick) {
          if (ds.kind === 'board') {
            const fp = getEsp32Footprint(ds.workingPose);
            const snapped = resolveNonOverlappingPose({
              movingId: '__esp32__',
              targetX: ds.workingPose.xMm,
              targetZ: ds.workingPose.zMm,
              prevX: stUp.boardPose.xMm,
              prevZ: stUp.boardPose.zMm,
              halfW: fp.halfW,
              halfL: fp.halfL,
              movingYMm: ds.workingPose.yMm ?? 0,
              boardPose: ds.workingPose,
              boardPresent: stUp.boardPresent,
              components: stUp.components,
              enclosureConfig: activeEncUp,
            });
            ds.workingPose.xMm = snapped.xMm;
            ds.workingPose.zMm = snapped.zMm;
            callbacksRef.current.onMoveBoard({ ...ds.workingPose });
          } else {
            const fp = getComponentFootprint(ds.workingComp);
            const snapped = resolveNonOverlappingPose({
              movingId: ds.compId,
              targetX: ds.workingComp.xMm,
              targetZ: ds.workingComp.zMm,
              prevX: ds.workingComp.xMm,
              prevZ: ds.workingComp.zMm,
              halfW: fp.halfW,
              halfL: fp.halfL,
              movingYMm: ds.workingComp.yMm ?? 0,
              movingComp: ds.workingComp,
              boardPose: stUp.boardPose,
              boardPresent: stUp.boardPresent,
              components: stUp.components,
              enclosureConfig: isPropComponent(ds.workingComp.type) ? null : activeEncUp,
            });
            ds.workingComp.xMm = snapped.xMm;
            ds.workingComp.zMm = snapped.zMm;
            callbacksRef.current.onMoveComponent(
              ds.compId,
              ds.workingComp.xMm,
              ds.workingComp.zMm,
            );
          }
          rebuildWiresOnly(stUp.boardPose, stUp.boardPresent, getEffectiveComponents(), stUp.extraWires);
        }
        requestRender();
      }
      if (activeButtonId) {
        const releasedId = activeButtonId;
        activeButtonId = null;
        controls.enabled = true;
        localPressedButtons.set(releasedId, false);
        const isCompButton = !releasedId.startsWith('__esp32_') && !releasedId.includes(':');
        if (isCompButton) {
          buttonReleaseAnimating.set(releasedId, 0.25);
          const entry = compHandlesMap.get(releasedId);
          entry?.handle.updateVisual({ buttonPressed: false });
          callbacksRef.current.onToggleButton3D(releasedId, false);
        }
        wasButtonPress = false;
        requestRender();
        return;
      }

      // Click-to-select & focus ANY object (esp32, comp, wire, extra_wire, or enclosure)
      if (wasClick && !wasButtonPress) {
        updatePointer(e);
        const hw = pickHardwareAtPointer();
        const wireHit = hw ? null : pickWireAtPointer();
        const encHit = !hw && !wireHit ? pickEnclosureAtPointer() : null;
        const target: SelectionTarget =
          hw ?? (wireHit ? getWireSelectionTarget(wireHit.wire) : encHit);

        if (target) {
          callbacksRef.current.onSelect(target);
          focusOnTarget(target);
        } else if (liveStateRef.current.interactionTool !== 'wire') {
          followTarget = null;
          lastFollowPos = null;
          callbacksRef.current.onSelect(null);
        }
      }
      wasButtonPress = false;
    };

    const onDoubleClick = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hw = pickHardwareAtPointer();
      if (hw) {
        callbacksRef.current.onSelect(hw);
        focusOnTarget(hw);
        return;
      }
      const wireHit = pickWireAtPointer();
      if (wireHit) {
        const wt = getWireSelectionTarget(wireHit.wire);
        callbacksRef.current.onSelect(wt);
        focusOnTarget(wt);
        return;
      }
      const encHit = pickEnclosureAtPointer();
      if (encHit) {
        callbacksRef.current.onSelect(encHit);
        focusOnTarget(encHit);
      }
    };

    const WASD_CODES = new Set([
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'KeyQ',
      'KeyE',
      'ShiftLeft',
      'ShiftRight',
    ]);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const activeEl = document.activeElement as HTMLElement | null;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          activeEl.tagName === 'SELECT' ||
          activeEl.isContentEditable)
      ) {
        return;
      }
      if (!WASD_CODES.has(e.code)) return;
      if (!pressedKeys.has(e.code)) {
        pressedKeys.add(e.code);
        requestRender();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      pressedKeys.delete(e.code);
    };

    const onWindowBlur = () => {
      pressedKeys.clear();
      setContextMenu(null);
      if (dragSession || rotateSession || wireDragSession || waypointDragSession || clipDragSession || activeButtonId || localPressedButtons.size > 0) {
        dragSession = null;
        rotateSession = null;
        wireDragSession = null;
        waypointDragSession = null;
        clipDragSession = null;
        activeDragBoardPose = null;
        activeDragComp = null;
        wasButtonPress = false;
        localPressedButtons.clear();
        if (activeButtonId) {
          const isCompButton = !activeButtonId.startsWith('__esp32_') && !activeButtonId.includes(':');
          if (isCompButton) {
            buttonReleaseAnimating.set(activeButtonId, 0.25);
            compHandlesMap.get(activeButtonId)?.handle.updateVisual({ buttonPressed: false });
            callbacksRef.current.onToggleButton3D(activeButtonId, false);
          }
          activeButtonId = null;
        }
        updatePreviewWire(null, null);
        controls.enabled = true;
        applyTransforms(0);
        const stBlur = liveStateRef.current;
        rebuildWiresOnly(stBlur.boardPose, stBlur.boardPresent, getEffectiveComponents(), stBlur.extraWires);
        requestRender();
      }
    };

    const onPointerLeave = () => {
      clearHoverInspection();
      setHoverUi(null, null);
      if (hoverRing.visible) {
        hoverRing.visible = false;
        requestRender();
      }
    };

    // Capture phase ensures `controls.enabled = false` runs BEFORE OrbitControls captures the pointer!
    syncViewportRect();
    renderer.domElement.addEventListener('pointerdown', onPointerDown, { capture: true });
    renderer.domElement.addEventListener('pointerenter', syncViewportRect);
    renderer.domElement.addEventListener('contextmenu', onContextMenu);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', syncViewportRect, { passive: true });
    window.addEventListener('scroll', syncViewportRect, { passive: true, capture: true });

    const resizeObs = new ResizeObserver(() => {
      if (!container || disposed) return;
      const w = container.clientWidth || 800;
      const h = container.clientHeight || 600;
      syncViewportRect();
      const pr = computePixelRatio();
      lastQualityPixelRatio = pr;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(pr);
      renderer.setSize(w, h);
      outlinePass.setSize(w, h, pr);
      applyTransforms(0);
      controls.update();
      renderViewport();
      requestRender();
    });
    resizeObs.observe(container);

    const overlayResizeObs = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const bw = entry.borderBoxSize?.[0]?.inlineSize;
        const bh = entry.borderBoxSize?.[0]?.blockSize;
        const rw = bw ?? entry.contentRect.width;
        const rh = bh ?? entry.contentRect.height;
        if (entry.target === calloutCardRef.current && rw > 0 && rh > 0) {
          cardSizeRef.current = { w: rw, h: rh };
        } else if (entry.target === hoverLabelRef.current && rw > 0 && rh > 0) {
          hoverLabelSizeRef.current = { w: rw, h: rh };
        }
      }
    });
    if (calloutCardRef.current) overlayResizeObs.observe(calloutCardRef.current);
    if (hoverLabelRef.current) overlayResizeObs.observe(hoverLabelRef.current);

    // Wait for hardware silkscreen font ("Barlow Semi Condensed") before building PCB & component textures
    void ensureHardwareFontsReady().then(() => {
      if (disposed) return;
      esp32Handles = buildEsp32BoardGroup();
      computeGroupLocalBox(esp32Handles.group, esp32LocalBox);
      circuitRoot.add(esp32Handles.group);

      rebuildCircuit();
      rebuildEnclosure();
      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }
      applyTransforms(0);
      controls.update();
      renderViewport();
      requestRender();
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObs.disconnect();
      overlayResizeObs.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown, { capture: true });
      renderer.domElement.removeEventListener('pointerenter', syncViewportRect);
      renderer.domElement.removeEventListener('contextmenu', onContextMenu);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', syncViewportRect);
      window.removeEventListener('scroll', syncViewportRect, { capture: true });
      controls.dispose();
      outlinePass.dispose();
      esp32Handles?.dispose();
      for (const { handle } of compHandlesMap.values()) handle.dispose();
      for (const wh of wireHandles) wh.dispose();
      for (const sp of splitterHandles) sp.dispose();
      for (const ch of clipHandles) ch.dispose();
      wpSphereGeo.dispose();
      wpPickGeo.dispose();
      wpConeGeo.dispose();
      wpStemGeo.dispose();
      wpSphereMat.dispose();
      wpSeedMat.dispose();
      wpLiftMat.dispose();
      wpStemMat.dispose();
      wpPickMat.dispose();
      hazardBeaconGeo.dispose();
      hazardBeaconMat.dispose();
      if (previewWireMesh) previewWireMesh.geometry.dispose();
      previewWireMat.dispose();
      if (baseMesh) baseMesh.geometry.dispose();
      if (lidMesh) lidMesh.geometry.dispose();
      if (mountsMesh) mountsMesh.geometry.dispose();
      baseMat.dispose();
      lidMat.dispose();
      mountsMat.dispose();
      disposeGridHelper(gridHelper);
      deskGeo.dispose();
      deskMat.dispose();
      bedOutlineGeo.dispose();
      bedOutlineMat.dispose();
      selRingGeo.dispose();
      selRingMat.dispose();
      matingRingGeo.dispose();
      matingRingMat.dispose();
      wireMarkerGeo.dispose();
      wireMarkerMat.dispose();
      hoverRingGeo.dispose();
      hoverRingMat.dispose();
      hoverCompRingGeo.dispose();
      hoverCompRingMat.dispose();
      uiBeaconPinGeo.dispose();
      uiBeaconPinMat.dispose();
      uiBeaconCompGeo.dispose();
      uiBeaconCompMat.dispose();
      wirelessRingGeo.dispose();
      wirelessPulseGeo.dispose();
      for (const r of wirelessEmitterRings) r.mat.dispose();
      for (const p of wirelessPacketPulses) p.mat.dispose();
      gizmoRingGeo.dispose();
      gizmoPickRingGeo.dispose();
      gizmoPickMat.dispose();
      gizmoMatX.dispose();
      gizmoMatY.dispose();
      gizmoMatZ.dispose();
      gizmoMatLift.dispose();
      gizmoLiftStemGeo.dispose();
      gizmoLiftConeGeo.dispose();
      gizmoLiftPickGeo.dispose();
      if (captureViewportRefHolder.current) {
        captureViewportRefHolder.current.current = null;
      }
      envTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  useEffect(() => {
    sceneCtrlRef.current?.rebuildCircuit();
    if (liveStateRef.current.mode === 'enclosure' || liveStateRef.current.showEnclosureInSim) {
      sceneCtrlRef.current?.rebuildEnclosure();
    }
  }, [components, extraWires, boardPose, boardPresent, wireRoutes, wireClips]);

  useEffect(() => {
    sceneCtrlRef.current?.rebuildEnclosure();
    sceneCtrlRef.current?.updateSelectionVisuals();
    sceneCtrlRef.current?.requestRender();
  }, [enclosureConfig, mode, showEnclosureInSim, wireFitReport]);

  useEffect(() => {
    if (!simLiveStore) return;
    liveStateRef.current.simState = simLiveStore.getState();
    sceneCtrlRef.current?.updateSimulationVisuals();
    return simLiveStore.subscribeFast((nextSim) => {
      liveStateRef.current.simState = nextSim;
      sceneCtrlRef.current?.updateSimulationVisuals();
    });
  }, [simLiveStore]);

  useEffect(() => {
    sceneCtrlRef.current?.updateSimulationVisuals();
  }, [simState, envInputs]);

  useEffect(() => {
    sceneCtrlRef.current?.syncRenderQuality();
    sceneCtrlRef.current?.updateSelectionVisuals();
    sceneCtrlRef.current?.updateSimulationVisuals();
    sceneCtrlRef.current?.requestRender();
  }, [
    mode,
    interactionTool,
    showEnclosureInSim,
    viewPresentation,
    explodeAmount,
    qualityMode,
    wireOpacityMode,
    selection,
    pendingWireFrom,
    inspectSubparts,
    highlightedPinLabel,
    highlightedCompId,
  ]);

  useEffect(() => {
    if (mode === 'enclosure') {
      sceneCtrlRef.current?.applyCameraPreset(
        viewPresentation === 'print_bed' ? 'print_bed' : 'enclosure',
      );
    } else {
      sceneCtrlRef.current?.applyCameraPreset('iso');
    }
  }, [mode, viewPresentation]);

  useEffect(() => {
    if (cameraPresetTrigger) {
      sceneCtrlRef.current?.applyCameraPreset(cameraPresetTrigger.preset);
    }
  }, [cameraPresetTrigger]);

  useEffect(() => {
    if (focusTargetTrigger) {
      sceneCtrlRef.current?.focusOnTarget(focusTargetTrigger.target);
    }
  }, [focusTargetTrigger]);

  useEffect(() => {
    const el = mountRef.current;
    if (el) {
      const nextCursor =
        interactionTool === 'move'
          ? 'move'
          : interactionTool === 'wire'
            ? 'crosshair'
            : 'grab';
      hoverStateRef.current.cursor = nextCursor;
      el.style.cursor = nextCursor;
    }
  }, [interactionTool]);

  const hasActiveWirelessWaves =
    simState.running &&
    Boolean(
      (boardPresent &&
        (simState.wifiConnected ||
          simState.wifiApActive ||
          simState.espNowActive ||
          simState.espNowPackets?.some((p) => p.fromBoardId === 'esp32'))) ||
        Object.values(simState.boardStates ?? {}).some(
          (bs) => bs.running && (bs.wifiConnected || bs.wifiApActive || bs.espNowActive),
        ),
    );

  return (
    <div
      ref={mountRef}
      data-testid="workbench-3d-canvas"
      data-wireless-active={hasActiveWirelessWaves ? 'true' : 'false'}
      className="w-full h-full relative select-none cursor-grab active:cursor-grabbing"
    >
      {/* Zero-rerender SVG dashed leader-line + floating code callout card (positioned via CSS translate3d) */}
      <svg
        ref={calloutSvgRef}
        className="pointer-events-none absolute inset-0 w-full h-full z-20 overflow-visible"
        style={{ opacity: 0, visibility: 'hidden' }}
        viewBox="0 0 900 640"
        preserveAspectRatio="none"
      >
        <polyline
          ref={calloutPolyRef}
          points="0,0 0,0 0,0"
          fill="none"
          stroke={calloutData?.info.accentColor ?? '#0284C7'}
          strokeWidth="1.5"
          strokeDasharray="4 3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle
          ref={calloutRingOuterRef}
          cx="0"
          cy="0"
          r="5.5"
          fill="#FAF3E6"
          stroke={calloutData?.info.accentColor ?? '#0284C7'}
          strokeWidth="2"
        />
        <circle
          ref={calloutRingInnerRef}
          cx="0"
          cy="0"
          r="2.2"
          fill={calloutData?.info.accentColor ?? '#0284C7'}
        />
      </svg>
      <div
        ref={calloutCardRef}
        data-testid="hover-callout-card"
        style={{
          left: 0,
          top: 0,
          width: 272,
          opacity: 0,
          visibility: 'hidden',
          transform: 'translate3d(-9999px, -9999px, 0)',
          willChange: 'transform',
        }}
        className="pointer-events-none absolute z-20 rounded-xl bg-[#FAF3E6] border border-[#CDBEAA] shadow-[0_8px_24px_rgba(28,25,23,0.12)] px-3 py-2.5 text-left"
      >
        {calloutData && (
          <>
            <div className="flex items-center justify-between gap-1.5 mb-0.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: calloutData.info.accentColor }}
                />
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#78716C] truncate">
                  {calloutData.info.badge}
                </span>
              </div>
              <span className="text-[9.5px] font-medium text-[#A8A29E] shrink-0">
                {lang === 'th' ? 'คลิกขวา = โค้ด' : 'Right-click'}
              </span>
            </div>
            <div className="text-[13px] font-bold text-[#1C1917] leading-tight truncate">
              {calloutData.info.title}
            </div>
            <div className="text-[11px] text-[#57534E] leading-snug mt-0.5 line-clamp-2">
              {calloutData.info.subtitle}
            </div>
            <div className="mt-1.5 px-2 py-1 rounded-md bg-[#EAE0D0] border border-[#D6C6AF] font-mono text-[10.5px] leading-snug text-[#1C1917] break-words">
              {calloutData.info.codeHint}
            </div>
          </>
        )}
      </div>

      {/* Quick Right-Click Smart Code Context Menu (Solid Cream, zero backdrop-blur) */}
      {contextMenu && (
        <div
          data-testid="workbench-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y, width: 262 }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="absolute z-30 rounded-xl bg-[#FAF3E6] border border-[#CDBEAA] shadow-[0_14px_34px_rgba(28,25,23,0.18)] overflow-hidden text-left"
        >
          <div className="px-3 py-2 bg-[#EAE0D0] border-b border-[#D6C6AF]">
            <div className="flex items-center gap-1.5">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: contextMenu.accentColor }}
              />
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-[#78716C] truncate">
                {contextMenu.badge}
              </span>
            </div>
            <div className="text-[12.5px] font-bold text-[#1C1917] truncate mt-0.5">
              {contextMenu.title}
            </div>
            <div className="text-[10.5px] text-[#57534E] truncate">{contextMenu.subtitle}</div>
          </div>

          <div className="p-1.5 flex flex-col gap-0.5">
            {contextMenu.smartSpec && onSmartInsertCode && (
              <button
                type="button"
                data-testid="ctx-smart-insert-btn"
                onClick={() => {
                  if (contextMenu.smartSpec) onSmartInsertCode(contextMenu.smartSpec);
                  setContextMenu(null);
                }}
                className="w-full flex items-start gap-2 px-2.5 py-2 rounded-lg text-left hover:bg-[#FDECE3] text-[#1C1917] transition-colors cursor-pointer"
              >
                <Code2 className="w-3.5 h-3.5 text-[#EA580C] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11.5px] font-semibold text-[#1C1917] leading-tight">
                    {lang === 'th' ? 'แทรกโค้ดครบชุดอัตโนมัติ' : 'Smart Insert Full Code'}
                  </div>
                  <div className="text-[10px] text-[#78716C] truncate mt-0.5">
                    {lang === 'th'
                      ? contextMenu.smartSpec.summaryTh
                      : contextMenu.smartSpec.summaryEn}
                  </div>
                </div>
              </button>
            )}

            {contextMenu.cursorSnippet && onCursorInsertCode && (
              <button
                type="button"
                data-testid="ctx-cursor-insert-btn"
                onClick={() => {
                  if (contextMenu.cursorSnippet) {
                    onCursorInsertCode(contextMenu.cursorSnippet, contextMenu.title);
                  }
                  setContextMenu(null);
                }}
                className="w-full flex items-start gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-[#EAE0D0] text-[#1C1917] transition-colors cursor-pointer"
              >
                <PlusCircle className="w-3.5 h-3.5 text-[#0284C7] mt-0.5 shrink-0" />
                <div className="min-w-0">
                  <div className="text-[11.5px] font-medium text-[#1C1917] leading-tight">
                    {lang === 'th' ? 'แทรกตรงเคอร์เซอร์' : 'Insert at Cursor'}
                  </div>
                  <div className="font-mono text-[10px] text-[#57534E] truncate mt-0.5">
                    {contextMenu.cursorSnippet}
                  </div>
                </div>
              </button>
            )}

            {contextMenu.wireContext && onUpdateWireRoute && (
              <>
                {contextMenu.wireContext.hitPointLocal && (
                  <button
                    type="button"
                    data-testid="ctx-add-waypoint-btn"
                    onClick={() => {
                      const wc = contextMenu.wireContext!;
                      const pt = wc.hitPointLocal!;
                      const existing = wireRoutes[wc.wireId];
                      const nextWps = [...(existing?.waypoints ?? []), { ...pt, pinned: true }];
                      onUpdateWireRoute(wc.wireId, {
                        ...existing,
                        mode: 'custom',
                        waypoints: nextWps,
                      });
                      if (contextMenu.selectionTarget) onSelect(contextMenu.selectionTarget);
                      setContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-[#FDECE3] text-[11.5px] font-semibold text-[#1C1917] transition-colors cursor-pointer"
                  >
                    <Waypoints className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                    <span>{lang === 'th' ? '+ เพิ่มจุดดัดสายตรงนี้' : '+ Add Sculpt Waypoint'}</span>
                  </button>
                )}
                <div className="flex items-center gap-1 px-1.5 py-1">
                  <button
                    type="button"
                    data-testid="ctx-wire-perimeter-btn"
                    onClick={() => {
                      onUpdateWireRoute(contextMenu.wireContext!.wireId, { mode: 'perimeter' });
                      setContextMenu(null);
                    }}
                    className="flex-1 px-1.5 py-1 rounded bg-[#EAE0D0] hover:bg-[#D6C6AF] text-[10px] font-semibold text-[#1C1917] cursor-pointer flex items-center justify-center gap-1"
                  >
                    <GitBranch className="w-3 h-3" />
                    <span>{lang === 'th' ? 'เดินริม' : 'Perimeter'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="ctx-wire-low-btn"
                    onClick={() => {
                      onUpdateWireRoute(contextMenu.wireContext!.wireId, { mode: 'low_profile' });
                      setContextMenu(null);
                    }}
                    className="flex-1 px-1.5 py-1 rounded bg-[#EAE0D0] hover:bg-[#D6C6AF] text-[10px] font-semibold text-[#1C1917] cursor-pointer"
                  >
                    {lang === 'th' ? 'แนบต่ำ' : 'Low-Profile'}
                  </button>
                  <button
                    type="button"
                    data-testid="ctx-wire-reset-btn"
                    onClick={() => {
                      onUpdateWireRoute(contextMenu.wireContext!.wireId, null);
                      setContextMenu(null);
                    }}
                    className="px-1.5 py-1 rounded bg-[#EAE0D0] hover:bg-[#D6C6AF] text-[10px] font-semibold text-[#57534E] cursor-pointer"
                    title={lang === 'th' ? 'รีเซ็ตเส้นทาง' : 'Reset Route'}
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                </div>
              </>
            )}

            {contextMenu.groundPoint && onAddWireClip && (
              <button
                type="button"
                data-testid="ctx-add-clip-btn"
                onClick={() => {
                  onAddWireClip(contextMenu.groundPoint!.xMm, contextMenu.groundPoint!.zMm);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-[#FDECE3] text-[11.5px] font-semibold text-[#1C1917] transition-colors cursor-pointer"
              >
                <Paperclip className="w-3.5 h-3.5 text-[#EA580C] shrink-0" />
                <span>{lang === 'th' ? '+ วางคลิปรัดสายตรงนี้' : '+ Place Cable Clip Here'}</span>
              </button>
            )}

            {contextMenu.clipId && onDeleteWireClip && (
              <button
                type="button"
                data-testid="ctx-delete-clip-btn"
                onClick={() => {
                  onDeleteWireClip(contextMenu.clipId!);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-red-50 text-[11.5px] font-medium text-red-700 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5 text-red-600 shrink-0" />
                <span>{lang === 'th' ? 'ลบคลิปรัดสาย' : 'Delete Cable Clip'}</span>
              </button>
            )}

            {contextMenu.selectionTarget && (
              <button
                type="button"
                data-testid="ctx-focus-btn"
                onClick={() => {
                  if (contextMenu.selectionTarget) {
                    onSelect(contextMenu.selectionTarget);
                    sceneCtrlRef.current?.focusOnTarget(contextMenu.selectionTarget);
                  }
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-[#EAE0D0] text-[11.5px] font-medium text-[#44403C] transition-colors cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5 text-[#57534E] shrink-0" />
                <span>{lang === 'th' ? 'โฟกัสกล้องที่จุดนี้' : 'Focus Camera Here'}</span>
              </button>
            )}

            {contextMenu.canDelete && contextMenu.selectionTarget && onDeleteTarget && (
              <button
                type="button"
                data-testid="ctx-delete-btn"
                onClick={() => {
                  if (contextMenu.selectionTarget) onDeleteTarget(contextMenu.selectionTarget);
                  setContextMenu(null);
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left hover:bg-red-50 text-[11.5px] font-medium text-red-700 transition-colors cursor-pointer border-t border-[#D6C6AF] mt-0.5 pt-2"
              >
                <Trash2 className="w-3.5 h-3.5 text-red-600 shrink-0" />
                <span>{lang === 'th' ? 'ลบวัตถุ / ตัดสายนี้' : 'Delete / Disconnect'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div
        ref={hoverLabelRef}
        style={{
          left: 0,
          top: 0,
          opacity: 0,
          visibility: 'hidden',
          transform: 'translate3d(-9999px, -9999px, 0)',
          willChange: 'transform',
        }}
        className="pointer-events-none absolute z-20 px-2 py-0.5 rounded bg-stone-900 text-white text-[11px] font-mono shadow-sm whitespace-nowrap"
      />
    </div>
  );
}
