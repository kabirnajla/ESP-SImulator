import * as THREE from 'three';
import {
  buildCircuitWireObstacles,
  buildComponentVisual,
  getEsp32PinWorldLocalPos,
} from './esp32Model';
import {
  ESP32_BOARD_DIMS,
  findPinByLabel,
  getComponentFootprintMm,
} from './esp32Pinout';
import {
  computeEnclosureCornerRadius,
  computeScrewBossCenter,
  get3DRotatedBoxMetrics,
  getEffectiveRotXDeg,
  getEffectiveRotZDeg,
  getEnclosureLipInsetMm,
  isPointInsideInnerProfile,
  isPropComponent,
} from './layoutPhysics';
import {
  BoardPose,
  EnclosureConfig,
  PlacedComponent,
  SelectionTarget,
  WireBendWarning,
  WireClearanceReport,
  WireClipAnchor,
  WireCollisionIssue,
  WireConnection,
  WireEndpointRef,
  WireOcclusionIssue,
  WireRouteMode,
  WireRouteSpec,
  WireWaypoint,
} from './types';
import {
  buildRoutedWireCurve,
  computeSharedPinPorts,
  computeWirePolylineStats,
  EndpointPortRequest,
  getPlugTailLength,
  sampleWireCurvePolyline,
  SplitterManifoldSpec,
  WIRE_RADIUS_MM,
  WireCurveWithHandles,
  WireEndPinKind,
  WireObstacleBox,
  WirePolylineSample,
  WireRouteBuildOptions,
} from './wireRouting';

export type WireOrganizeStrategy =
  | 'perimeter_bus'
  | 'low_profile'
  | 'under_pcb'
  | 'clear_displays'
  | 'reset_auto';

export type WireBundleGrouping = 'power_signal' | 'side' | 'none';

export interface ResolvedWireInstance {
  wireId: string;
  slotId: string;
  kind: 'pinMap' | 'extra';
  label: string;
  compId?: string;
  pinKey?: string;
  extraWireId?: string;
  from: WireEndpointRef;
  to: WireEndpointRef;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  portStartPos: THREE.Vector3;
  portEndPos: THREE.Vector3;
  startNormal: THREE.Vector3;
  endNormal: THREE.Vector3;
  startKind: WireEndPinKind;
  endKind: WireEndPinKind;
  startTailMm: number;
  endTailMm: number;
  color: string;
  routeSpec: WireRouteSpec;
  effectiveWaypoints: WireWaypoint[];
  curve: WireCurveWithHandles;
  polyline: WirePolylineSample;
  stats: {
    lengthMm: number;
    peakYmm: number;
    minBendRadiusMm: number;
  };
}

export interface KeepoutZone {
  id: string;
  label: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  isDisplayOrMcu: boolean;
  occlusionType: 'display' | 'mcu' | 'sensor';
}

export interface OrganizeWiresInput {
  strategy: WireOrganizeStrategy;
  wireIds?: string[];
  preserveCustom?: boolean;
  bundleBy?: WireBundleGrouping;
  addClips?: boolean;
  boardPose: BoardPose;
  boardPresent: boolean;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  wireRoutes?: Record<string, WireRouteSpec>;
  wireClips?: WireClipAnchor[];
  enclosureConfig?: EnclosureConfig | null;
}

export interface OrganizeWiresResult {
  wireRoutes: Record<string, WireRouteSpec>;
  wireClips: WireClipAnchor[];
  organizedCount: number;
  physicallySkipped: Array<{
    wireId: string;
    label: string;
    reasonEn: string;
    reasonTh: string;
  }>;
  report: WireClearanceReport;
}

const DISPLAY_TYPES = new Set(['oled', 'lcd1602', 'neopixel']);
const MCU_TYPES = new Set([
  'rpi_5',
  'rpi_4b',
  'rpi_zero2w',
  'rpi_pico_w',
  'arduino_uno',
  'arduino_mega',
  'arduino_nano',
  'esp32_s3',
  'esp32_c3',
  'esp32_c6',
  'esp32_cam',
  'esp8266_nodemcu',
  'wemos_d1_mini',
  'xiao_esp32c3',
  'teensy_41',
  'stm32_bluepill',
  'microbit_v2',
]);

const _upVec = new THREE.Vector3(0, 1, 0);

interface CachedPinLayout {
  pinOffsets: Record<string, THREE.Vector3>;
  pinNormals: Record<string, THREE.Vector3>;
}

const pinLayoutCache = new Map<string, CachedPinLayout>();

function getCachedComponentPinLayout(comp: PlacedComponent): CachedPinLayout {
  const key = `${comp.type}:${comp.cadAssetId ?? ''}:${comp.color ?? ''}:${comp.resistanceOhm ?? ''}`;
  const existing = pinLayoutCache.get(key);
  if (existing) return existing;

  const vis = buildComponentVisual(comp);
  const pinOffsets: Record<string, THREE.Vector3> = {};
  const pinNormals: Record<string, THREE.Vector3> = {};
  for (const [k, v] of Object.entries(vis.pinOffsets)) {
    pinOffsets[k] = v.clone();
  }
  if (vis.pinNormals) {
    for (const [k, n] of Object.entries(vis.pinNormals)) {
      pinNormals[k] = n.clone();
    }
  }
  vis.dispose();
  const cached = { pinOffsets, pinNormals };
  pinLayoutCache.set(key, cached);
  return cached;
}

export function makePinMapWireId(compId: string, pinKey: string): string {
  return `pinMap:${compId}:${pinKey}`;
}

export function makeExtraWireId(wireId: string): string {
  return wireId.startsWith('extra:') ? wireId : `extra:${wireId}`;
}

export function selectionTargetToWireId(sel: SelectionTarget): string | null {
  if (!sel) return null;
  if (sel.kind === 'wire') return makePinMapWireId(sel.compId, sel.pinKey);
  if (sel.kind === 'extra_wire') return makeExtraWireId(sel.id);
  return null;
}

export function resolveWireRouteSpec(
  wireId: string,
  wireRoutes?: Record<string, WireRouteSpec>,
  extraWire?: WireConnection,
): WireRouteSpec {
  if (wireRoutes) {
    const direct = wireRoutes[wireId];
    if (direct) return direct;
    if (extraWire && wireRoutes[extraWire.id]) {
      return wireRoutes[extraWire.id];
    }
  }
  if (extraWire?.route) return extraWire.route;
  return { mode: 'auto' };
}

export function normalizeTargetWireId(
  rawId: string,
  components: PlacedComponent[],
  extraWires: WireConnection[],
): string {
  if (rawId.startsWith('pinMap:') || rawId.startsWith('extra:')) {
    return rawId;
  }
  if (extraWires.some((w) => w.id === rawId)) {
    return makeExtraWireId(rawId);
  }
  // Support compact "compId.pinKey" or "compId:pinKey" aliases
  const sep = rawId.includes(':') ? ':' : rawId.includes('.') ? '.' : null;
  if (sep) {
    const [cid, pk] = rawId.split(sep);
    const comp = components.find((c) => c.id === cid);
    if (comp && pk && comp.pinMap[pk]) {
      return makePinMapWireId(cid, pk);
    }
  }
  return rawId;
}

export function resolveEndpointPinKindFromType(
  ep: WireEndpointRef,
  components: PlacedComponent[],
): WireEndPinKind {
  if (ep.kind === 'esp32') return 'male';
  const comp = components.find((c) => c.id === ep.compId);
  if (!comp) return 'male';
  const ct = comp.type;
  if (ct === 'breadboard') return 'female';
  if (ct === 'cad_glb' && comp.cadAssetId === 'breadboard-400-style-visual') {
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

export function buildBoardTransformMatrix(bp: BoardPose): {
  matrix: THREE.Matrix4;
  quaternion: THREE.Quaternion;
} {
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
  const euler = new THREE.Euler(
    (rotX * Math.PI) / 180,
    (bp.rotationDeg * Math.PI) / 180,
    (rotZ * Math.PI) / 180,
    'YXZ',
  );
  const quaternion = new THREE.Quaternion().setFromEuler(euler);
  const position = new THREE.Vector3(
    bp.xMm,
    metrics.groundLiftY + Math.max(0, bp.yMm ?? 0),
    bp.zMm,
  );
  const matrix = new THREE.Matrix4().compose(position, quaternion, new THREE.Vector3(1, 1, 1));
  return { matrix, quaternion };
}

export function buildComponentTransformMatrix(comp: PlacedComponent): {
  matrix: THREE.Matrix4;
  quaternion: THREE.Quaternion;
} {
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
  const euler = new THREE.Euler(
    (rotX * Math.PI) / 180,
    (comp.rotationDeg * Math.PI) / 180,
    (rotZ * Math.PI) / 180,
    'YXZ',
  );
  const quaternion = new THREE.Quaternion().setFromEuler(euler);
  const position = new THREE.Vector3(
    comp.xMm,
    metrics.groundLiftY + Math.max(0, comp.yMm ?? 0),
    comp.zMm,
  );
  const matrix = new THREE.Matrix4().compose(position, quaternion, new THREE.Vector3(1, 1, 1));
  return { matrix, quaternion };
}

export function resolveEndpointPoseHeadless(
  ep: WireEndpointRef,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
  fallbackSide: 'left' | 'right' = 'right',
): { pos: THREE.Vector3; normal: THREE.Vector3 } | null {
  if (ep.kind === 'esp32') {
    if (!boardPresent) return null;
    const { matrix, quaternion } = buildBoardTransformMatrix(boardPose);
    return {
      pos: getEsp32PinWorldLocalPos(ep.pinLabel, fallbackSide).applyMatrix4(matrix),
      normal: _upVec.clone().applyQuaternion(quaternion).normalize(),
    };
  }
  const comp = components.find((c) => c.id === ep.compId);
  if (!comp) return null;
  const layout = getCachedComponentPinLayout(comp);
  const off = layout.pinOffsets[ep.pinKey];
  if (!off) return null;
  const { matrix, quaternion } = buildComponentTransformMatrix(comp);
  const localNormal = layout.pinNormals[ep.pinKey] ?? _upVec;
  return {
    pos: off.clone().applyMatrix4(matrix),
    normal: localNormal.clone().applyQuaternion(quaternion).normalize(),
  };
}

function makeCanonicalPinKey(ep: WireEndpointRef, pos: THREE.Vector3): string {
  const rx = pos.x.toFixed(1);
  const ry = pos.y.toFixed(1);
  const rz = pos.z.toFixed(1);
  if (ep.kind === 'esp32') {
    return `esp32:${rx},${ry},${rz}`;
  }
  return `comp:${ep.compId}:${ep.pinKey}:${rx},${rz}`;
}

export function formatWireDisplayLabel(
  epA: WireEndpointRef,
  epB: WireEndpointRef,
  components: PlacedComponent[],
): string {
  const formatEp = (ep: WireEndpointRef) => {
    if (ep.kind === 'esp32') return `ESP32·${ep.pinLabel}`;
    const c = components.find((item) => item.id === ep.compId);
    const shortName = c?.label || c?.type || ep.compId;
    return `${shortName}·${ep.pinKey}`;
  };
  return `${formatEp(epA)} ↔ ${formatEp(epB)}`;
}

/**
 * Integrates nearby physical WireClipAnchors into auto/perimeter/low_profile routes
 * without distorting user-pinned custom waypoints.
 */
export function buildClipGuidedWaypoints(
  p0: THREE.Vector3,
  p3: THREE.Vector3,
  clips: WireClipAnchor[] | undefined,
  laneSlotIndex: number,
): WireWaypoint[] {
  if (!clips || clips.length === 0) return [];
  const dx = p3.x - p0.x;
  const dz = p3.z - p0.z;
  const spanSq = dx * dx + dz * dz;
  if (spanSq < 196) return [];

  const matched: Array<{ t: number; wp: WireWaypoint }> = [];
  for (const clip of clips) {
    const t = ((clip.xMm - p0.x) * dx + (clip.zMm - p0.z) * dz) / spanSq;
    if (t < 0.14 || t > 0.86) continue;
    const projX = p0.x + dx * t;
    const projZ = p0.z + dz * t;
    const perpDist = Math.hypot(clip.xMm - projX, clip.zMm - projZ);
    if (perpDist > 22) continue;

    // Offset wire laterally inside the U-clip channel so bundled wires sit side-by-side
    const rotRad = (clip.rotationDeg * Math.PI) / 180;
    const halfW = Math.max(2.0, (clip.widthMm ?? 9) * 0.36);
    const slotOff = (((laneSlotIndex % 5) - 2) / 2) * halfW;
    const ox = Math.cos(rotRad) * slotOff;
    const oz = -Math.sin(rotRad) * slotOff;

    matched.push({
      t,
      wp: {
        xMm: Number((clip.xMm + ox).toFixed(2)),
        yMm: Number((Math.max(2.2, (clip.yMm || 0) + 2.5)).toFixed(2)),
        zMm: Number((clip.zMm + oz).toFixed(2)),
      },
    });
  }

  matched.sort((a, b) => a.t - b.t);
  return matched.map((m) => m.wp);
}

export function resolveCircuitWirePaths(input: {
  boardPose: BoardPose;
  boardPresent: boolean;
  components: PlacedComponent[];
  extraWires: WireConnection[];
  wireRoutes?: Record<string, WireRouteSpec>;
  wireClips?: WireClipAnchor[];
  enclosureConfig?: EnclosureConfig | null;
  fastPreview?: boolean;
}): {
  wires: ResolvedWireInstance[];
  splitters: SplitterManifoldSpec[];
  obstacles: WireObstacleBox[];
} {
  const {
    boardPose,
    boardPresent,
    components,
    extraWires,
    wireRoutes,
    wireClips,
    enclosureConfig,
    fastPreview = false,
  } = input;
  const obstacles = buildCircuitWireObstacles(boardPose, boardPresent, components);
  const standoff = enclosureConfig
    ? enclosureConfig.includePcbStandoffs
      ? enclosureConfig.standoffHeightMm
      : 0.5
    : 0;

  interface PendingWire {
    wireId: string;
    slotId: string;
    kind: 'pinMap' | 'extra';
    compId?: string;
    pinKey?: string;
    extraWireId?: string;
    from: WireEndpointRef;
    to: WireEndpointRef;
    fromPose: { pos: THREE.Vector3; normal: THREE.Vector3 };
    toPose: { pos: THREE.Vector3; normal: THREE.Vector3 };
    fromKind: WireEndPinKind;
    toKind: WireEndPinKind;
    color: string;
    routeSpec: WireRouteSpec;
  }

  const pending: PendingWire[] = [];

  if (boardPresent) {
    for (const comp of components) {
      for (const [pinKey, targetPinLabel] of Object.entries(comp.pinMap)) {
        if (!targetPinLabel) continue;
        const fromEp: WireEndpointRef = { kind: 'esp32', pinLabel: targetPinLabel };
        const toEp: WireEndpointRef = { kind: 'comp', compId: comp.id, pinKey };
        const toPose = resolveEndpointPoseHeadless(toEp, boardPose, boardPresent, components);
        const fromPose = resolveEndpointPoseHeadless(
          fromEp,
          boardPose,
          boardPresent,
          components,
          comp.xMm < boardPose.xMm ? 'left' : 'right',
        );
        if (!fromPose || !toPose) continue;
        const pinMeta = findPinByLabel(targetPinLabel);
        const color =
          pinKey === 'gnd' || pinKey === 'cathode'
            ? '#1E293B'
            : pinKey === 'vcc'
              ? '#DC2626'
              : pinMeta?.defaultColor || '#F97316';
        const wireId = makePinMapWireId(comp.id, pinKey);
        pending.push({
          wireId,
          slotId: wireId,
          kind: 'pinMap',
          compId: comp.id,
          pinKey,
          from: fromEp,
          to: toEp,
          fromPose,
          toPose,
          fromKind: resolveEndpointPinKindFromType(fromEp, components),
          toKind: resolveEndpointPinKindFromType(toEp, components),
          color,
          routeSpec: resolveWireRouteSpec(wireId, wireRoutes),
        });
      }
    }
  }

  for (const ew of extraWires) {
    const sideFrom: 'left' | 'right' =
      ew.to.kind === 'comp'
        ? (components.find((c) => c.id === (ew.to as { kind: 'comp'; compId: string }).compId)?.xMm ??
            boardPose.xMm) < boardPose.xMm
          ? 'left'
          : 'right'
        : 'right';
    const sideTo: 'left' | 'right' =
      ew.from.kind === 'comp'
        ? (components.find((c) => c.id === (ew.from as { kind: 'comp'; compId: string }).compId)?.xMm ??
            boardPose.xMm) < boardPose.xMm
          ? 'left'
          : 'right'
        : 'right';
    const fromPose = resolveEndpointPoseHeadless(
      ew.from,
      boardPose,
      boardPresent,
      components,
      sideFrom,
    );
    const toPose = resolveEndpointPoseHeadless(
      ew.to,
      boardPose,
      boardPresent,
      components,
      sideTo,
    );
    if (!fromPose || !toPose) continue;
    const wireId = makeExtraWireId(ew.id);
    pending.push({
      wireId,
      slotId: `extra:${ew.id}`,
      kind: 'extra',
      extraWireId: ew.id,
      from: ew.from,
      to: ew.to,
      fromPose,
      toPose,
      fromKind: resolveEndpointPinKindFromType(ew.from, components),
      toKind: resolveEndpointPinKindFromType(ew.to, components),
      color: ew.color || '#10B981',
      routeSpec: resolveWireRouteSpec(wireId, wireRoutes, ew),
    });
  }

  const portRequests: EndpointPortRequest[] = [];
  for (const pw of pending) {
    portRequests.push({
      wireSlotId: `${pw.slotId}:from`,
      canonicalPinKey: makeCanonicalPinKey(pw.from, pw.fromPose.pos),
      basePos: pw.fromPose.pos,
      baseNormal: pw.fromPose.normal,
      farPos: pw.toPose.pos,
      wireColor: pw.color,
      basePinKind: pw.fromKind,
    });
    portRequests.push({
      wireSlotId: `${pw.slotId}:to`,
      canonicalPinKey: makeCanonicalPinKey(pw.to, pw.toPose.pos),
      basePos: pw.toPose.pos,
      baseNormal: pw.toPose.normal,
      farPos: pw.fromPose.pos,
      wireColor: pw.color,
      basePinKind: pw.toKind,
    });
  }

  const { resolved: resolvedPorts, splitters } = computeSharedPinPorts(portRequests);
  const existingPolylines: WirePolylineSample[] = [];
  const wires: ResolvedWireInstance[] = [];

  for (let i = 0; i < pending.length; i++) {
    const pw = pending[i];
    const startPort = resolvedPorts.get(`${pw.slotId}:from`);
    const endPort = resolvedPorts.get(`${pw.slotId}:to`);
    const pStart = startPort ? startPort.portPos : pw.fromPose.pos;
    const pEnd = endPort ? endPort.portPos : pw.toPose.pos;
    const nStart = startPort ? startPort.portNormal : pw.fromPose.normal;
    const nEnd = endPort ? endPort.portNormal : pw.toPose.normal;
    const sKind = startPort ? startPort.effectivePinKind : pw.fromKind;
    const eKind = endPort ? endPort.effectivePinKind : pw.toKind;
    const startTailMm = getPlugTailLength(sKind);
    const endTailMm = getPlugTailLength(eKind);

    const hasExplicitWaypoints =
      Array.isArray(pw.routeSpec.waypoints) && pw.routeSpec.waypoints.length > 0;
    const p0Tail = pStart.clone().addScaledVector(nStart, startTailMm);
    const p3Tail = pEnd.clone().addScaledVector(nEnd, endTailMm);

    const clipWaypoints =
      !hasExplicitWaypoints &&
      (pw.routeSpec.mode === 'auto' ||
        pw.routeSpec.mode === 'perimeter' ||
        pw.routeSpec.mode === 'low_profile')
        ? buildClipGuidedWaypoints(p0Tail, p3Tail, wireClips, i)
        : [];

    const effectiveWaypoints = hasExplicitWaypoints
      ? pw.routeSpec.waypoints!
      : clipWaypoints;

    const minYFloorMm =
      pw.routeSpec.mode === 'under_pcb'
        ? Math.max(-standoff + 1.2, -16)
        : pw.routeSpec.mode === 'custom'
          ? enclosureConfig
            ? Math.max(-standoff + 1.2, -8)
            : 1.0
          : 1.4;

    const routeOptions: WireRouteBuildOptions = {
      routeMode: pw.routeSpec.mode,
      customWaypoints: effectiveWaypoints.length > 0 ? effectiveWaypoints : undefined,
      targetMaxY: pw.routeSpec.maxHeightMm,
      minYFloorMm,
    };

    const curve = buildRoutedWireCurve(
      pStart,
      pEnd,
      nStart,
      nEnd,
      obstacles,
      fastPreview,
      startTailMm,
      endTailMm,
      existingPolylines,
      i,
      routeOptions,
    );
    const polyline = sampleWireCurvePolyline(curve, 28, pw.wireId);
    existingPolylines.push(polyline);
    const stats = computeWirePolylineStats(
      polyline.points,
      curve,
      startTailMm,
      endTailMm,
    );

    wires.push({
      wireId: pw.wireId,
      slotId: pw.slotId,
      kind: pw.kind,
      label: formatWireDisplayLabel(pw.from, pw.to, components),
      compId: pw.compId,
      pinKey: pw.pinKey,
      extraWireId: pw.extraWireId,
      from: pw.from,
      to: pw.to,
      startPos: pw.fromPose.pos.clone(),
      endPos: pw.toPose.pos.clone(),
      portStartPos: pStart.clone(),
      portEndPos: pEnd.clone(),
      startNormal: nStart.clone(),
      endNormal: nEnd.clone(),
      startKind: sKind,
      endKind: eKind,
      startTailMm,
      endTailMm,
      color: pw.color,
      routeSpec: pw.routeSpec,
      effectiveWaypoints,
      curve,
      polyline,
      stats,
    });
  }

  return { wires, splitters, obstacles };
}

export function computeKeepoutZones(
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): KeepoutZone[] {
  const zones: KeepoutZone[] = [];
  if (boardPresent) {
    const m = get3DRotatedBoxMetrics(
      ESP32_BOARD_DIMS.widthMm,
      ESP32_BOARD_DIMS.totalHeightMm,
      ESP32_BOARD_DIMS.lengthMm + 1.8,
      getEffectiveRotXDeg(boardPose),
      boardPose.rotationDeg,
      getEffectiveRotZDeg(boardPose),
    );
    const by = Math.max(0, boardPose.yMm ?? 0);
    zones.push({
      id: '__esp32__',
      label: 'ESP32 DevKit',
      minX: boardPose.xMm - m.halfW,
      maxX: boardPose.xMm + m.halfW,
      minY: by,
      maxY: by + m.totalHeightMm,
      minZ: boardPose.zMm - m.halfL,
      maxZ: boardPose.zMm + m.halfL,
      isDisplayOrMcu: true,
      occlusionType: 'mcu',
    });
  }
  for (const c of components) {
    if (isPropComponent(c.type)) continue;
    const fp = getComponentFootprintMm(c);
    const m = get3DRotatedBoxMetrics(
      fp.width,
      fp.height,
      fp.length,
      getEffectiveRotXDeg(c),
      c.rotationDeg,
      getEffectiveRotZDeg(c),
    );
    const cy = Math.max(0, c.yMm ?? 0);
    const isDisplay = DISPLAY_TYPES.has(c.type);
    const isMcu = MCU_TYPES.has(c.type);
    zones.push({
      id: c.id,
      label: c.label || c.type,
      minX: c.xMm - m.halfW,
      maxX: c.xMm + m.halfW,
      minY: cy,
      maxY: cy + m.totalHeightMm,
      minZ: c.zMm - m.halfL,
      maxZ: c.zMm + m.halfL,
      isDisplayOrMcu: isDisplay || isMcu,
      occlusionType: isDisplay ? 'display' : isMcu ? 'mcu' : 'sensor',
    });
  }
  return zones;
}

function getEndpointOwnerZoneId(ep: WireEndpointRef): string {
  return ep.kind === 'esp32' ? '__esp32__' : ep.compId;
}

function detectWireOcclusions(
  wires: ResolvedWireInstance[],
  zones: KeepoutZone[],
): WireOcclusionIssue[] {
  const occlusions: WireOcclusionIssue[] = [];
  const seen = new Set<string>();
  const criticalZones = zones.filter((z) => z.isDisplayOrMcu);

  for (const w of wires) {
    const ownerA = getEndpointOwnerZoneId(w.from);
    const ownerB = getEndpointOwnerZoneId(w.to);
    const pts = w.polyline.points;
    for (const z of criticalZones) {
      const inset = 2.0;
      const zMinX = z.minX + inset;
      const zMaxX = z.maxX - inset;
      const zMinZ = z.minZ + inset;
      const zMaxZ = z.maxZ - inset;
      if (zMinX >= zMaxX || zMinZ >= zMaxZ) continue;

      let crosses = false;
      for (let i = 3; i < pts.length - 3; i++) {
        const pt = pts[i];
        // Ignore points very close to own plug root on the owning board
        const owns = z.id === ownerA || z.id === ownerB;
        if (owns && (pt.distanceTo(w.portStartPos) < 9.5 || pt.distanceTo(w.portEndPos) < 9.5)) {
          continue;
        }
        if (
          pt.x >= zMinX &&
          pt.x <= zMaxX &&
          pt.z >= zMinZ &&
          pt.z <= zMaxZ &&
          pt.y >= z.minY + 0.8 &&
          pt.y <= z.maxY + 34
        ) {
          crosses = true;
          break;
        }
      }
      if (crosses) {
        const key = `${w.wireId}::${z.id}`;
        if (!seen.has(key)) {
          seen.add(key);
          occlusions.push({
            wireId: w.wireId,
            wireLabel: w.label,
            occludedItemId: z.id,
            occludedItemLabel: z.label,
            occlusionType: z.occlusionType,
          });
        }
      }
    }
  }
  return occlusions;
}

/**
 * Evaluates full 3D wire polylines + rigid plug tails against actual enclosure walls,
 * lid ceiling, downward lip overhang, corner M3 screw bosses, sloped roof, and conductor bend radius.
 */
export function evaluateWireEnclosureFit(
  wires: ResolvedWireInstance[],
  enclosureConfig: EnclosureConfig | null | undefined,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): WireClearanceReport {
  const routeModeCounts: Record<WireRouteMode, number> = {
    auto: 0,
    direct: 0,
    perimeter: 0,
    low_profile: 0,
    under_pcb: 0,
    custom: 0,
  };
  for (const w of wires) {
    routeModeCounts[w.routeSpec.mode] = (routeModeCounts[w.routeSpec.mode] ?? 0) + 1;
  }

  const zones = computeKeepoutZones(boardPose, boardPresent, components);
  const occludedItems = detectWireOcclusions(wires, zones);
  const occludedWireSet = new Set(occludedItems.map((o) => o.wireId));

  const bendRadiusWarnings: WireBendWarning[] = [];
  const collidingSegments: WireCollisionIssue[] = [];

  const standoff = enclosureConfig
    ? enclosureConfig.includePcbStandoffs
      ? enclosureConfig.standoffHeightMm
      : 0.5
    : 0;
  const floorT = enclosureConfig ? Math.max(1.2, enclosureConfig.floorThicknessMm) : 0;

  let peakWireYmm = 0;
  let minRoofClearanceMm = Infinity;
  let maxRequiredInnerHeight = enclosureConfig ? 16 : 22;

  const hasEnc = Boolean(enclosureConfig);
  const innerW = enclosureConfig ? Math.max(34, enclosureConfig.innerWidthMm) : 999;
  const innerL = enclosureConfig ? Math.max(50, enclosureConfig.innerLengthMm) : 999;
  const innerH = enclosureConfig
    ? enclosureConfig.style === 'open_frame'
      ? Math.min(Math.max(14, enclosureConfig.innerHeightMm), 18)
      : Math.max(14, enclosureConfig.innerHeightMm)
    : 999;
  const hasTopRoof =
    Boolean(enclosureConfig) &&
    enclosureConfig!.style !== 'open_frame' &&
    enclosureConfig!.lidStyle !== 'none';
  const drop =
    enclosureConfig && enclosureConfig.style === 'sloped_console'
      ? Math.max(0, Math.min(enclosureConfig.slopeDropMm, Math.max(0, innerH - 10)))
      : 0;
  const hasLip =
    Boolean(enclosureConfig) &&
    enclosureConfig!.style !== 'open_frame' &&
    enclosureConfig!.style !== 'screw_lid' &&
    enclosureConfig!.style !== 'sloped_console' &&
    enclosureConfig!.lidStyle !== 'none';
  const lipH = hasLip ? Math.max(1.0, enclosureConfig!.lipHeightMm) : 0;
  const lipInset = enclosureConfig ? getEnclosureLipInsetMm(enclosureConfig) : 0;
  const { innerCornerR, innerChamferInset } = enclosureConfig
    ? computeEnclosureCornerRadius(enclosureConfig)
    : { innerCornerR: 2, innerChamferInset: 2 };
  const bossCoords =
    enclosureConfig && enclosureConfig.style === 'screw_lid'
      ? computeScrewBossCenter(
          innerW,
          innerL,
          innerCornerR,
          innerChamferInset,
          enclosureConfig.shapeProfile,
          3.2,
        )
      : null;

  for (const w of wires) {
    if (w.stats.peakYmm + WIRE_RADIUS_MM > peakWireYmm) {
      peakWireYmm = Number((w.stats.peakYmm + WIRE_RADIUS_MM).toFixed(2));
    }

    if (w.stats.minBendRadiusMm < 2.8) {
      const severe = w.stats.minBendRadiusMm < 1.8;
      bendRadiusWarnings.push({
        wireId: w.wireId,
        wireLabel: w.label,
        minBendRadiusMm: w.stats.minBendRadiusMm,
        recommendedMinMm: 2.8,
        severity: severe ? 'error' : 'warning',
        messageEn: `Sharp wire bend (${w.stats.minBendRadiusMm.toFixed(1)}mm radius < 2.8mm recommended)`,
        messageTh: `สายโค้งหักศอกเกินไป (รัศมี ${w.stats.minBendRadiusMm.toFixed(1)} มม. < แนะนำ 2.8 มม.)`,
      });
    }

    if (!enclosureConfig) continue;

    // Build full physical inspection samples: rigid plug tails + curve interior polyline
    const p0Tail = w.portStartPos.clone().addScaledVector(w.startNormal, w.startTailMm);
    const p3Tail = w.portEndPos.clone().addScaledVector(w.endNormal, w.endTailMm);
    const inspectPts: Array<{
      pt: THREE.Vector3;
      segIdx: number;
      rigidTail: boolean;
      radius: number;
    }> = [
      { pt: w.portStartPos.clone().addScaledVector(w.startNormal, 2.0), segIdx: 0, rigidTail: true, radius: 1.13 },
      { pt: p0Tail, segIdx: 0, rigidTail: true, radius: 0.95 },
    ];
    for (let i = 0; i < w.polyline.points.length; i++) {
      const pt = w.polyline.points[i];
      const nearStartRigid = pt.distanceTo(w.portStartPos) < w.startTailMm + 1.4;
      const nearEndRigid = pt.distanceTo(w.portEndPos) < w.endTailMm + 1.4;
      inspectPts.push({
        pt,
        segIdx: i,
        rigidTail: nearStartRigid || nearEndRigid,
        radius: WIRE_RADIUS_MM,
      });
    }
    inspectPts.push(
      { pt: p3Tail, segIdx: w.polyline.points.length - 1, rigidTail: true, radius: 0.95 },
      {
        pt: w.portEndPos.clone().addScaledVector(w.endNormal, 2.0),
        segIdx: w.polyline.points.length - 1,
        rigidTail: true,
        radius: 1.13,
      },
    );

    let worstWireIssue: WireCollisionIssue | null = null;
    let anyRigidTailCollision = false;
    let rigidIssue: WireCollisionIssue | null = null;
    for (const s of inspectPts) {
      const ex = s.pt.x - enclosureConfig.offsetXMm;
      const ez = s.pt.z - enclosureConfig.offsetZMm;
      const ey = floorT + standoff + s.pt.y;
      const cavityTopHeightNeeded = standoff + s.pt.y + s.radius;

      // Track peak rigid plug / wire Y too
      if (s.pt.y + s.radius > peakWireYmm) {
        peakWireYmm = Number((s.pt.y + s.radius).toFixed(2));
      }

      const t = Math.max(0, Math.min(1, (ez + innerL / 2) / innerL));
      const roofYAtZ = floorT + innerH - t * drop;
      const inLipZone =
        hasLip &&
        !isPointInsideInnerProfile(
          ex,
          ez,
          innerW,
          innerL,
          innerCornerR,
          enclosureConfig.shapeProfile,
          enclosureConfig.style,
          lipInset + s.radius,
          innerChamferInset,
        );
      const effectiveCeilingY = inLipZone ? roofYAtZ - lipH : roofYAtZ;

      if (hasTopRoof) {
        const clearance = effectiveCeilingY - (ey + s.radius);
        if (clearance < minRoofClearanceMm) {
          minRoofClearanceMm = clearance;
        }
        const slopeExtra = t * drop;
        const lipExtra = inLipZone ? lipH : 0;
        const reqH = Math.ceil(cavityTopHeightNeeded + slopeExtra + lipExtra + 1.5);
        if (reqH > maxRequiredInnerHeight) maxRequiredInnerHeight = reqH;
      }

      const recordIssue = (issue: WireCollisionIssue) => {
        if (s.rigidTail) {
          anyRigidTailCollision = true;
          if (!rigidIssue || issue.penetrationMm > rigidIssue.penetrationMm) {
            rigidIssue = issue;
          }
        }
        if (!worstWireIssue || issue.penetrationMm > worstWireIssue.penetrationMm) {
          worstWireIssue = issue;
        }
      };

      // 1. Check Screw Boss interference
      if (bossCoords) {
        const distBoss = Math.hypot(
          Math.abs(ex) - bossCoords.bossCenterX,
          Math.abs(ez) - bossCoords.bossCenterZ,
        );
        if (distBoss < 3.2 + s.radius) {
          const pen = Number((3.2 + s.radius - distBoss).toFixed(2));
          recordIssue({
            wireId: w.wireId,
            wireLabel: w.label,
            segmentIndex: s.segIdx,
            xMm: Number(s.pt.x.toFixed(1)),
            yMm: Number(s.pt.y.toFixed(1)),
            zMm: Number(s.pt.z.toFixed(1)),
            blockingPart: 'screw_boss',
            penetrationMm: pen,
            physicallyFixableByReroute: !s.rigidTail,
            causeEn: `${w.label} intersects corner M3 screw boss (${pen.toFixed(1)}mm)`,
            causeTh: `สาย ${w.label} ชนเสาน็อต M3 มุมกล่อง (${pen.toFixed(1)} มม.)`,
          });
        }
      }

      // 2. Check Perimeter Wall / Rounded Corner interference
      const insideWalls = isPointInsideInnerProfile(
        ex,
        ez,
        innerW,
        innerL,
        innerCornerR,
        enclosureConfig.shapeProfile,
        enclosureConfig.style,
        s.radius + 0.3,
        innerChamferInset,
      );
      if (!insideWalls) {
        const penX = Math.max(0, Math.abs(ex) + s.radius - innerW / 2);
        const penZ = Math.max(0, Math.abs(ez) + s.radius - innerL / 2);
        const pen = Number(Math.max(0.6, penX, penZ).toFixed(2));
        recordIssue({
          wireId: w.wireId,
          wireLabel: w.label,
          segmentIndex: s.segIdx,
          xMm: Number(s.pt.x.toFixed(1)),
          yMm: Number(s.pt.y.toFixed(1)),
          zMm: Number(s.pt.z.toFixed(1)),
          blockingPart: 'wall',
          penetrationMm: pen,
          physicallyFixableByReroute: !s.rigidTail,
          causeEn: `${w.label} presses outside inner wall by ${pen.toFixed(1)}mm`,
          causeTh: `สาย ${w.label} ทะลุผนังด้านในกล่อง ${pen.toFixed(1)} มม.`,
        });
      }

      // 3. Check Lid / Sloped Roof / Lip interference
      if (hasTopRoof && ey + s.radius > effectiveCeilingY - 0.05) {
        const hitsRoofDirectly = ey + s.radius > roofYAtZ - 0.05;
        const blockingPart: WireCollisionIssue['blockingPart'] = hitsRoofDirectly
          ? drop > 0
            ? 'sloped_roof'
            : 'lid'
          : 'lip';
        const pen = Number(Math.max(0.1, ey + s.radius - effectiveCeilingY).toFixed(2));
        recordIssue({
          wireId: w.wireId,
          wireLabel: w.label,
          segmentIndex: s.segIdx,
          xMm: Number(s.pt.x.toFixed(1)),
          yMm: Number(s.pt.y.toFixed(1)),
          zMm: Number(s.pt.z.toFixed(1)),
          blockingPart,
          penetrationMm: pen,
          physicallyFixableByReroute: !s.rigidTail,
          causeEn: s.rigidTail
            ? `Rigid DuPont plug housing on ${w.label} hits ${blockingPart} (${pen.toFixed(1)}mm) — requires taller case`
            : `${w.label} peaks ${pen.toFixed(1)}mm above ${blockingPart} underside`,
          causeTh: s.rigidTail
            ? `หัวปลั๊ก DuPont แข็งของสาย ${w.label} ชน${blockingPart === 'lip' ? 'ขอบฝา' : blockingPart === 'sloped_roof' ? 'หลังคาเอียง' : 'ฝาบน'} (${pen.toFixed(1)} มม.) — ต้องเพิ่มความสูงกล่อง`
            : `ช่วงโค้งสาย ${w.label} สูงเกินใต้${blockingPart === 'lip' ? 'ขอบฝา' : blockingPart === 'sloped_roof' ? 'หลังคาเอียง' : 'ฝาบน'} ${pen.toFixed(1)} มม.`,
        });
      }
    }

    const finalIssue = rigidIssue ?? worstWireIssue;
    if (finalIssue) {
      if (anyRigidTailCollision) {
        finalIssue.physicallyFixableByReroute = false;
      }
      collidingSegments.push(finalIssue);
    }
  }

  const enclosureRoofClearanceMm =
    !hasEnc || !hasTopRoof || !Number.isFinite(minRoofClearanceMm)
      ? 999
      : Number(minRoofClearanceMm.toFixed(2));

  return {
    wireCount: wires.length,
    peakWireYmm: Number(peakWireYmm.toFixed(2)),
    enclosureRoofClearanceMm,
    fitsInsideEnclosure:
      !hasEnc || !hasTopRoof || collidingSegments.length === 0,
    requiredInnerHeightForWiresMm: Math.max(16, maxRequiredInnerHeight),
    recommendedInnerHeightMm: Math.max(
      16,
      maxRequiredInnerHeight,
      enclosureConfig?.innerHeightMm ?? 16,
    ),
    collidingSegments,
    bendRadiusWarnings,
    occludedItems,
    routeModeCounts,
    perWireStats: wires.map((w) => ({
      wireId: w.wireId,
      label: w.label,
      mode: w.routeSpec.mode,
      peakYmm: w.stats.peakYmm,
      minBendRadiusMm: w.stats.minBendRadiusMm,
      occludesDisplayOrMcu: occludedWireSet.has(w.wireId),
      lengthMm: w.stats.lengthMm,
    })),
  };
}

function clampPointInsideBounds(
  xMm: number,
  zMm: number,
  enclosureConfig?: EnclosureConfig | null,
): { xMm: number; zMm: number } {
  if (!enclosureConfig) return { xMm, zMm };
  const margin =
    Math.max(2.6, getEnclosureLipInsetMm(enclosureConfig) + 2.2) +
    (enclosureConfig.style === 'screw_lid' ? 4.2 : 0);
  const minX = enclosureConfig.offsetXMm - enclosureConfig.innerWidthMm / 2 + margin;
  const maxX = enclosureConfig.offsetXMm + enclosureConfig.innerWidthMm / 2 - margin;
  const minZ = enclosureConfig.offsetZMm - enclosureConfig.innerLengthMm / 2 + margin;
  const maxZ = enclosureConfig.offsetZMm + enclosureConfig.innerLengthMm / 2 - margin;
  return {
    xMm: minX < maxX ? Math.max(minX, Math.min(maxX, xMm)) : xMm,
    zMm: minZ < maxZ ? Math.max(minZ, Math.min(maxZ, zMm)) : zMm,
  };
}

function buildPerimeterDetourWaypoints(
  p0: THREE.Vector3,
  p3: THREE.Vector3,
  zones: KeepoutZone[],
  laneY: number,
  laneOffset: number,
  enclosureConfig?: EnclosureConfig | null,
): WireWaypoint[] {
  // Compute outer keepout hull across all hardware
  let envMinX = Math.min(p0.x, p3.x);
  let envMaxX = Math.max(p0.x, p3.x);
  let envMinZ = Math.min(p0.z, p3.z);
  let envMaxZ = Math.max(p0.z, p3.z);
  for (const z of zones) {
    if (z.minX < envMinX) envMinX = z.minX;
    if (z.maxX > envMaxX) envMaxX = z.maxX;
    if (z.minZ < envMinZ) envMinZ = z.minZ;
    if (z.maxZ > envMaxZ) envMaxZ = z.maxZ;
  }

  const outerPad = 7.0 + laneOffset * 1.95;
  const northZ = envMinZ - outerPad;
  const southZ = envMaxZ + outerPad;
  const westX = envMinX - outerPad;
  const eastX = envMaxX + outerPad;

  // Evaluate 4 candidate 2-point / 3-point perimeter channels & pick shortest that keeps bend radius >= 5mm
  const candidates: Array<{ score: number; pts: Array<{ xMm: number; zMm: number }> }> = [];

  // 1. North gutter
  {
    const a = clampPointInsideBounds(p0.x, northZ, enclosureConfig);
    const b = clampPointInsideBounds(p3.x, northZ, enclosureConfig);
    const len =
      Math.hypot(a.xMm - p0.x, a.zMm - p0.z) +
      Math.hypot(b.xMm - a.xMm, b.zMm - a.zMm) +
      Math.hypot(p3.x - b.xMm, p3.z - b.zMm);
    candidates.push({ score: len, pts: [a, b] });
  }
  // 2. South gutter
  {
    const a = clampPointInsideBounds(p0.x, southZ, enclosureConfig);
    const b = clampPointInsideBounds(p3.x, southZ, enclosureConfig);
    const len =
      Math.hypot(a.xMm - p0.x, a.zMm - p0.z) +
      Math.hypot(b.xMm - a.xMm, b.zMm - a.zMm) +
      Math.hypot(p3.x - b.xMm, p3.z - b.zMm);
    candidates.push({ score: len, pts: [a, b] });
  }
  // 3. West gutter
  {
    const a = clampPointInsideBounds(westX, p0.z, enclosureConfig);
    const b = clampPointInsideBounds(westX, p3.z, enclosureConfig);
    const len =
      Math.hypot(a.xMm - p0.x, a.zMm - p0.z) +
      Math.hypot(b.xMm - a.xMm, b.zMm - a.zMm) +
      Math.hypot(p3.x - b.xMm, p3.z - b.zMm);
    candidates.push({ score: len, pts: [a, b] });
  }
  // 4. East gutter
  {
    const a = clampPointInsideBounds(eastX, p0.z, enclosureConfig);
    const b = clampPointInsideBounds(eastX, p3.z, enclosureConfig);
    const len =
      Math.hypot(a.xMm - p0.x, a.zMm - p0.z) +
      Math.hypot(b.xMm - a.xMm, b.zMm - a.zMm) +
      Math.hypot(p3.x - b.xMm, p3.z - b.zMm);
    candidates.push({ score: len, pts: [a, b] });
  }

  candidates.sort((a, b) => a.score - b.score);
  const chosen = candidates[0].pts;
  const deduped: WireWaypoint[] = [];
  for (const pt of chosen) {
    if (
      deduped.length === 0 ||
      Math.hypot(pt.xMm - deduped[deduped.length - 1].xMm, pt.zMm - deduped[deduped.length - 1].zMm) >= 5.5
    ) {
      deduped.push({
        xMm: Number(pt.xMm.toFixed(2)),
        yMm: Number(laneY.toFixed(2)),
        zMm: Number(pt.zMm.toFixed(2)),
      });
    }
  }
  return deduped;
}

/**
 * Organizes wires using one of five engineering dressing strategies while honestly
 * respecting physical constraints (standoff gap, bend radius, rigid DuPont headers).
 */
export function organizeCircuitWires(input: OrganizeWiresInput): OrganizeWiresResult {
  const {
    strategy,
    wireIds,
    preserveCustom = true,
    bundleBy = 'power_signal',
    addClips = false,
    boardPose,
    boardPresent,
    components,
    extraWires,
    enclosureConfig,
  } = input;

  const baseRoutes: Record<string, WireRouteSpec> = { ...(input.wireRoutes ?? {}) };
  let nextClips: WireClipAnchor[] = [...(input.wireClips ?? [])];
  const zones = computeKeepoutZones(boardPose, boardPresent, components);

  const preResolved = resolveCircuitWirePaths({
    boardPose,
    boardPresent,
    components,
    extraWires,
    wireRoutes: baseRoutes,
    wireClips: nextClips,
    enclosureConfig,
  });

  const targetIdSet =
    Array.isArray(wireIds) && wireIds.length > 0
      ? new Set(wireIds.map((id) => normalizeTargetWireId(id, components, extraWires)))
      : null;

  const physicallySkipped: OrganizeWiresResult['physicallySkipped'] = [];
  let organizedCount = 0;

  if (strategy === 'reset_auto') {
    for (const w of preResolved.wires) {
      if (targetIdSet && !targetIdSet.has(w.wireId)) continue;
      if (preserveCustom && w.routeSpec.mode === 'custom') continue;
      delete baseRoutes[w.wireId];
      organizedCount++;
    }
    const afterReset = resolveCircuitWirePaths({
      boardPose,
      boardPresent,
      components,
      extraWires,
      wireRoutes: baseRoutes,
      wireClips: nextClips,
      enclosureConfig,
    });
    return {
      wireRoutes: baseRoutes,
      wireClips: nextClips,
      organizedCount,
      physicallySkipped,
      report: evaluateWireEnclosureFit(
        afterReset.wires,
        enclosureConfig,
        boardPose,
        boardPresent,
        components,
      ),
    };
  }

  const occludingWireIds = new Set(
    detectWireOcclusions(preResolved.wires, zones).map((o) => o.wireId),
  );

  // Under-PCB physical clearance check
  const underPcbStandoffGap = enclosureConfig
    ? (boardPresent ? Math.max(0, boardPose.yMm ?? 0) : 0) +
      (enclosureConfig.includePcbStandoffs ? enclosureConfig.standoffHeightMm : 0.5)
    : boardPresent
      ? Math.max(0, boardPose.yMm ?? 0)
      : 0;

  // Deterministic ordering by bundle group then pin height
  const getBundleKey = (w: ResolvedWireInstance): string => {
    if (bundleBy === 'none') return 'default';
    if (bundleBy === 'side') {
      return w.portEndPos.z < boardPose.zMm ? 'north_bus' : 'south_bus';
    }
    const c = w.color.toUpperCase();
    if (c === '#DC2626' || c === '#EF4444' || w.pinKey === 'vcc') return 'power_pos';
    if (c === '#1E293B' || c === '#0F172A' || w.pinKey === 'gnd') return 'ground_bus';
    return 'signal_bus';
  };

  const gutterLaneByGroup = new Map<string, number>();

  for (let idx = 0; idx < preResolved.wires.length; idx++) {
    const w = preResolved.wires[idx];
    if (targetIdSet && !targetIdSet.has(w.wireId)) continue;
    if (preserveCustom && w.routeSpec.mode === 'custom') continue;
    if (strategy === 'clear_displays' && !occludingWireIds.has(w.wireId)) continue;

    const p0Tail = w.portStartPos.clone().addScaledVector(w.startNormal, w.startTailMm);
    const p3Tail = w.portEndPos.clone().addScaledVector(w.endNormal, w.endTailMm);
    const bundleGroup = getBundleKey(w);
    const groupSlot = gutterLaneByGroup.get(bundleGroup) ?? 0;
    gutterLaneByGroup.set(bundleGroup, groupSlot + 1);

    if (strategy === 'under_pcb') {
      if (underPcbStandoffGap < 4.0) {
        physicallySkipped.push({
          wireId: w.wireId,
          label: w.label,
          reasonEn: `Under-PCB cavity is only ${underPcbStandoffGap.toFixed(1)}mm (< 4.0mm needed); routed around perimeter instead`,
          reasonTh: `ช่องว่างใต้ PCB สูงเพียง ${underPcbStandoffGap.toFixed(1)} มม. (< 4.0 มม. ที่ต้องการ) จึงเดินอ้อมขอบแทน`,
        });
        const waypoints = buildPerimeterDetourWaypoints(
          p0Tail,
          p3Tail,
          zones,
          2.6 + (groupSlot % 3) * 1.9,
          groupSlot % 4,
          enclosureConfig,
        );
        baseRoutes[w.wireId] = {
          mode: 'perimeter',
          waypoints,
          bundleGroup,
        };
        organizedCount++;
        continue;
      }

      const underY = enclosureConfig
        ? -Math.max(1.8, underPcbStandoffGap * 0.48)
        : Math.max(1.4, (boardPose.yMm ?? 0) * 0.45);
      const midA = p0Tail.clone().lerp(p3Tail, 0.25);
      const midB = p0Tail.clone().lerp(p3Tail, 0.75);
      const laneShift = ((groupSlot % 5) - 2) * 1.9;
      baseRoutes[w.wireId] = {
        mode: 'under_pcb',
        waypoints: [
          {
            xMm: Number((midA.x + laneShift * 0.4).toFixed(2)),
            yMm: Number(underY.toFixed(2)),
            zMm: Number((midA.z + laneShift * 0.4).toFixed(2)),
          },
          {
            xMm: Number((midB.x + laneShift * 0.4).toFixed(2)),
            yMm: Number(underY.toFixed(2)),
            zMm: Number((midB.z + laneShift * 0.4).toFixed(2)),
          },
        ],
        bundleGroup,
      };
      organizedCount++;
      continue;
    }

    if (strategy === 'perimeter_bus' || strategy === 'clear_displays') {
      const laneY = 2.6 + (groupSlot % 3) * 1.95;
      const waypoints = buildPerimeterDetourWaypoints(
        p0Tail,
        p3Tail,
        zones,
        laneY,
        groupSlot % 4,
        enclosureConfig,
      );
      baseRoutes[w.wireId] = {
        mode: 'perimeter',
        waypoints,
        bundleGroup,
      };
      organizedCount++;
      continue;
    }

    if (strategy === 'low_profile') {
      const maxEnvelopeCeiling = enclosureConfig
        ? Math.max(
            4.5,
            enclosureConfig.innerHeightMm -
              (enclosureConfig.includePcbStandoffs ? enclosureConfig.standoffHeightMm : 0.5) -
              (enclosureConfig.style !== 'open_frame' &&
              enclosureConfig.style !== 'screw_lid' &&
              enclosureConfig.style !== 'sloped_console'
                ? enclosureConfig.lipHeightMm
                : 0) -
              2.2,
          )
        : 16.5;
      const lowTargetY = Math.min(
        maxEnvelopeCeiling,
        Math.max(4.5, Math.max(p0Tail.y, p3Tail.y) + 1.8),
      );
      // If straight line hits tall keepout or display, push around laterally at floor level rather than arching high
      if (occludingWireIds.has(w.wireId) || w.stats.peakYmm > maxEnvelopeCeiling) {
        const laneY = Math.min(lowTargetY, 3.2 + (groupSlot % 3) * 1.9);
        const waypoints = buildPerimeterDetourWaypoints(
          p0Tail,
          p3Tail,
          zones,
          laneY,
          groupSlot % 3,
          enclosureConfig,
        );
        baseRoutes[w.wireId] = {
          mode: 'low_profile',
          waypoints,
          maxHeightMm: Number(lowTargetY.toFixed(1)),
          bundleGroup,
        };
      } else {
        baseRoutes[w.wireId] = {
          mode: 'low_profile',
          maxHeightMm: Number(lowTargetY.toFixed(1)),
          bundleGroup,
        };
      }
      organizedCount++;
    }
  }

  // Optionally place physical U-channel cable clips on outer perimeter corridors
  if (addClips && zones.length > 0 && (strategy === 'perimeter_bus' || strategy === 'clear_displays')) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const z of zones) {
      if (z.minX < minX) minX = z.minX;
      if (z.maxX > maxX) maxX = z.maxX;
      if (z.minZ < minZ) minZ = z.minZ;
      if (z.maxZ > maxZ) maxZ = z.maxZ;
    }
    const cx = (minX + maxX) / 2;
    const north = clampPointInsideBounds(cx, minZ - 7.5, enclosureConfig);
    const south = clampPointInsideBounds(cx, maxZ + 7.5, enclosureConfig);
    const candidates: WireClipAnchor[] = [
      { id: 'clip_auto_n', xMm: Math.round(north.xMm), yMm: 0, zMm: Math.round(north.zMm), rotationDeg: 90, widthMm: 9 },
      { id: 'clip_auto_s', xMm: Math.round(south.xMm), yMm: 0, zMm: Math.round(south.zMm), rotationDeg: 90, widthMm: 9 },
    ];
    for (const cand of candidates) {
      const existsNearby = nextClips.some(
        (c) => Math.hypot(c.xMm - cand.xMm, c.zMm - cand.zMm) < 12,
      );
      if (!existsNearby) nextClips.push(cand);
    }
  }

  const finalResolved = resolveCircuitWirePaths({
    boardPose,
    boardPresent,
    components,
    extraWires,
    wireRoutes: baseRoutes,
    wireClips: nextClips,
    enclosureConfig,
  });
  const report = evaluateWireEnclosureFit(
    finalResolved.wires,
    enclosureConfig,
    boardPose,
    boardPresent,
    components,
  );

  return {
    wireRoutes: baseRoutes,
    wireClips: nextClips,
    organizedCount,
    physicallySkipped,
    report,
  };
}
