import * as THREE from 'three';
import {
  buildCircuitWireObstacles,
  buildComponentVisual,
  getEsp32PinWorldLocalPos,
} from './esp32Model';
import {
  CATALOG_SPATIAL_METADATA,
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
import { getComponentWorldFrontVector } from './spatialRealism';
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
  segmentIntersectsAabb3D,
  segmentToSegmentDistSq3D,
  SplitterManifoldSpec,
  WIRE_RADIUS_MM,
  WireCurveWithHandles,
  WireEndPinKind,
  WireObstacleBox,
  WirePolylineSample,
  WireRouteBuildOptions,
} from './wireRouting';

/**
 * Canonical deterministic wire layering comparator shared by resolveCircuitWirePaths and Workbench3D:
 * shortest wires lay down first at low height so longer crossing wires arch cleanly over them.
 */
export function comparePendingWireOrder(
  distSqA: number,
  idA: string,
  distSqB: number,
  idB: string,
): number {
  if (Math.abs(distSqA - distSqB) > 1e-4) return distSqA - distSqB;
  return idA.localeCompare(idB);
}

/**
 * Builds compact rigid AABB obstacles for every occupied wire port's plug housing + collinear exit stem
 * so earlier-routed wires never fly straight through a neighboring wire's rigid DuPont plug or stem!
 */
export function buildOccupiedPinStemObstacles(
  ports: Array<{
    slotKey: string;
    portPos: THREE.Vector3;
    portNormal: THREE.Vector3;
    tailMm: number;
  }>,
): WireObstacleBox[] {
  const out: WireObstacleBox[] = [];
  const halfR = 0.62;
  for (const p of ports) {
    const tip = p.portPos.clone().addScaledVector(p.portNormal, p.tailMm + 2.8);
    out.push({
      id: `__pin_stem__:${p.slotKey}`,
      minX: Math.min(p.portPos.x, tip.x) - halfR,
      maxX: Math.max(p.portPos.x, tip.x) + halfR,
      minY: Math.min(p.portPos.y, tip.y) - halfR,
      maxY: Math.max(p.portPos.y, tip.y) + halfR,
      minZ: Math.min(p.portPos.z, tip.z) - halfR,
      maxZ: Math.max(p.portPos.z, tip.z) + halfR,
    });
  }
  return out;
}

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

  // Sort deterministically shortest-first (identical to Workbench3D) so local links stay low and longer runs clear them
  const orderedPending = pending
    .map((pw) => ({
      pw,
      distSq: pw.fromPose.pos.distanceToSquared(pw.toPose.pos),
    }))
    .sort((a, b) => comparePendingWireOrder(a.distSq, a.pw.wireId, b.distSq, b.pw.wireId));

  // Pre-build rigid plug/stem boxes for ALL occupied wire endpoints before routing any wire
  const allPinStemBoxes = buildOccupiedPinStemObstacles(
    orderedPending.flatMap(({ pw }) => {
      const sp = resolvedPorts.get(`${pw.slotId}:from`);
      const ep = resolvedPorts.get(`${pw.slotId}:to`);
      return [
        {
          slotKey: `${pw.slotId}:from`,
          portPos: sp ? sp.portPos : pw.fromPose.pos,
          portNormal: sp ? sp.portNormal : pw.fromPose.normal,
          tailMm: getPlugTailLength(sp ? sp.effectivePinKind : pw.fromKind),
        },
        {
          slotKey: `${pw.slotId}:to`,
          portPos: ep ? ep.portPos : pw.toPose.pos,
          portNormal: ep ? ep.portNormal : pw.toPose.normal,
          tailMm: getPlugTailLength(ep ? ep.effectivePinKind : pw.toKind),
        },
      ];
    }),
  );

  for (let i = 0; i < orderedPending.length; i++) {
    const pw = orderedPending[i].pw;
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

    const enclosureBounds = computeWireEnclosureBounds(enclosureConfig);
    const ownFromStemId = `__pin_stem__:${pw.slotId}:from`;
    const ownToStemId = `__pin_stem__:${pw.slotId}:to`;
    const otherPinStems = allPinStemBoxes.filter(
      (b) => b.id !== ownFromStemId && b.id !== ownToStemId,
    );
    const routeOptions: WireRouteBuildOptions = {
      routeMode: pw.routeSpec.mode,
      customWaypoints: effectiveWaypoints.length > 0 ? effectiveWaypoints : undefined,
      targetMaxY: pw.routeSpec.maxHeightMm,
      minYFloorMm,
      pinStemObstacles: otherPinStems,
      enclosureBounds,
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
    const polyline = sampleWireCurvePolyline(curve, 44, pw.wireId);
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
    const meta = CATALOG_SPATIAL_METADATA[c.type];
    const isDisplay = DISPLAY_TYPES.has(c.type) || meta?.role === 'ui_display';
    const isMcu = MCU_TYPES.has(c.type) || meta?.role === 'controller';
    const isSensitiveZone =
      isDisplay ||
      isMcu ||
      c.type === 'esp32_cam' ||
      meta?.role === 'sensing_directional' ||
      meta?.role === 'actuator_airflow';
    zones.push({
      id: c.id,
      label: c.label || c.type,
      minX: c.xMm - m.halfW,
      maxX: c.xMm + m.halfW,
      minY: cy,
      maxY: cy + m.totalHeightMm,
      minZ: c.zMm - m.halfL,
      maxZ: c.zMm + m.halfL,
      isDisplayOrMcu: isSensitiveZone,
      occlusionType: isDisplay ? 'display' : isMcu ? 'mcu' : 'sensor',
    });

    // Respect directional sensor/camera keepOutMm.front so organized wires never cross in front of lenses/eyes
    const frontKeepOut = meta?.keepOutMm?.front ?? 0;
    if (
      frontKeepOut > 0 &&
      (meta?.role === 'sensing_directional' || c.type === 'esp32_cam')
    ) {
      const front = getComponentWorldFrontVector(c);
      const horizLen = Math.hypot(front.x, front.z);
      if (horizLen > 0.45) {
        const fx = front.x / horizLen;
        const fz = front.z / horizLen;
        const depthMm = Math.min(18, Math.max(8, frontKeepOut));
        // Leave 7.5mm past the PCB face so bottom-edge DuPont boots can bend cleanly away before the sensing FOV cone
        const startGap = 7.5;
        const fovMinY = cy + Math.max(4.5, m.totalHeightMm * 0.25);
        const spanHalfW = Math.max(4, Math.min(m.halfW, m.halfL) * 0.82);
        // Project a clean axis-aligned front keep-out box along the dominant horizontal front axis
        if (Math.abs(fz) >= Math.abs(fx)) {
          const zStart = fz > 0 ? c.zMm + m.halfL + startGap : c.zMm - m.halfL - startGap - depthMm;
          const zEnd = fz > 0 ? c.zMm + m.halfL + startGap + depthMm : c.zMm - m.halfL - startGap;
          zones.push({
            id: `${c.id}__front_keepout`,
            label: `${c.label || c.type} Front FOV`,
            minX: c.xMm - Math.max(spanHalfW, m.halfW * 0.82),
            maxX: c.xMm + Math.max(spanHalfW, m.halfW * 0.82),
            minY: fovMinY,
            maxY: cy + m.totalHeightMm + 4,
            minZ: Math.min(zStart, zEnd),
            maxZ: Math.max(zStart, zEnd),
            isDisplayOrMcu: true,
            occlusionType: 'sensor',
          });
        } else {
          const xStart = fx > 0 ? c.xMm + m.halfW + startGap : c.xMm - m.halfW - startGap - depthMm;
          const xEnd = fx > 0 ? c.xMm + m.halfW + startGap + depthMm : c.xMm - m.halfW - startGap;
          zones.push({
            id: `${c.id}__front_keepout`,
            label: `${c.label || c.type} Front FOV`,
            minX: Math.min(xStart, xEnd),
            maxX: Math.max(xStart, xEnd),
            minY: fovMinY,
            maxY: cy + m.totalHeightMm + 4,
            minZ: c.zMm - Math.max(spanHalfW, m.halfL * 0.82),
            maxZ: c.zMm + Math.max(spanHalfW, m.halfL * 0.82),
            isDisplayOrMcu: true,
            occlusionType: 'sensor',
          });
        }
      }
    }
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
        // Ignore points directly above own plug root / vertical DuPont boot on the owning board
        const baseZoneId = z.id.endsWith('__front_keepout')
          ? z.id.slice(0, -'__front_keepout'.length)
          : z.id;
        const owns = baseZoneId === ownerA || baseZoneId === ownerB;
        if (owns) {
          const stemLimit = z.id.endsWith('__front_keepout') ? 13.0 : 9.5;
          const nearStartStem =
            baseZoneId === ownerA &&
            (pt.distanceTo(w.portStartPos) < stemLimit ||
              Math.hypot(pt.x - w.portStartPos.x, pt.z - w.portStartPos.z) < 3.6);
          const nearEndStem =
            baseZoneId === ownerB &&
            (pt.distanceTo(w.portEndPos) < stemLimit ||
              Math.hypot(pt.x - w.portEndPos.x, pt.z - w.portEndPos.z) < 3.6);
          if (nearStartStem || nearEndStem) continue;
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

    let worstWireIssue = null as WireCollisionIssue | null;
    let anyRigidTailCollision = false;
    let rigidIssue = null as WireCollisionIssue | null;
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
    fitsInsideEnclosure: !hasEnc || collidingSegments.length === 0,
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

export function computeWireEnclosureBounds(
  enclosureConfig?: EnclosureConfig | null,
): { minX: number; maxX: number; minZ: number; maxZ: number; maxY?: number } | undefined {
  if (!enclosureConfig) return undefined;
  const innerW = Math.max(34, enclosureConfig.innerWidthMm);
  const innerL = Math.max(50, enclosureConfig.innerLengthMm);
  const innerH =
    enclosureConfig.style === 'open_frame'
      ? Math.min(Math.max(14, enclosureConfig.innerHeightMm), 18)
      : Math.max(14, enclosureConfig.innerHeightMm);
  const lipInset = getEnclosureLipInsetMm(enclosureConfig);
  const baseWallMargin =
    Math.max(2.6, lipInset + 1.8) + (enclosureConfig.style === 'screw_lid' ? 4.4 : 0);
  const halfW = innerW / 2;
  const halfL = innerL / 2;
  const effMarginX = Math.min(baseWallMargin, Math.max(1.8, halfW - 4));
  const effMarginZ = Math.min(baseWallMargin, Math.max(1.8, halfL - 4));

  const minX = enclosureConfig.offsetXMm - halfW + effMarginX;
  const maxX = enclosureConfig.offsetXMm + halfW - effMarginX;
  const minZ = enclosureConfig.offsetZMm - halfL + effMarginZ;
  const maxZ = enclosureConfig.offsetZMm + halfL - effMarginZ;

  const hasTopRoof =
    enclosureConfig.style !== 'open_frame' && enclosureConfig.lidStyle !== 'none';
  let maxY: number | undefined;
  if (hasTopRoof) {
    const standoff = enclosureConfig.includePcbStandoffs
      ? enclosureConfig.standoffHeightMm
      : 0.5;
    const hasLip =
      enclosureConfig.style !== 'screw_lid' && enclosureConfig.style !== 'sloped_console';
    const lipH = hasLip ? Math.max(1.0, enclosureConfig.lipHeightMm) : 0;
    const drop =
      enclosureConfig.style === 'sloped_console'
        ? Math.max(0, Math.min(enclosureConfig.slopeDropMm, Math.max(0, innerH - 10)))
        : 0;
    maxY = Math.max(4.0, innerH - standoff - lipH - drop * 0.5 - 1.5);
  }

  return { minX, maxX, minZ, maxZ, maxY };
}

function clampPointInsideBounds(
  xMm: number,
  zMm: number,
  enclosureConfig?: EnclosureConfig | null,
): { xMm: number; zMm: number; clamped: boolean } {
  if (!enclosureConfig) return { xMm, zMm, clamped: false };
  const bounds = computeWireEnclosureBounds(enclosureConfig);
  if (!bounds) return { xMm, zMm, clamped: false };

  let nx =
    bounds.minX < bounds.maxX
      ? Math.max(bounds.minX, Math.min(bounds.maxX, xMm))
      : enclosureConfig.offsetXMm;
  let nz =
    bounds.minZ < bounds.maxZ
      ? Math.max(bounds.minZ, Math.min(bounds.maxZ, zMm))
      : enclosureConfig.offsetZMm;
  let clamped = Math.abs(nx - xMm) > 0.05 || Math.abs(nz - zMm) > 0.05;

  const innerW = Math.max(34, enclosureConfig.innerWidthMm);
  const innerL = Math.max(50, enclosureConfig.innerLengthMm);
  const { innerCornerR, innerChamferInset } = computeEnclosureCornerRadius(enclosureConfig);

  // Push away from corner M3 screw bosses when screw_lid is active
  if (enclosureConfig.style === 'screw_lid') {
    const boss = computeScrewBossCenter(
      innerW,
      innerL,
      innerCornerR,
      innerChamferInset,
      enclosureConfig.shapeProfile,
      3.2,
    );
    const ex = nx - enclosureConfig.offsetXMm;
    const ez = nz - enclosureConfig.offsetZMm;
    const bx = Math.sign(ex || 1) * boss.bossCenterX;
    const bz = Math.sign(ez || 1) * boss.bossCenterZ;
    const dist = Math.hypot(ex - bx, ez - bz);
    const minClear = 3.2 + WIRE_RADIUS_MM + 1.4;
    if (dist < minClear) {
      // Push inward toward enclosure center
      const toCenterX = -ex;
      const toCenterZ = -ez;
      const len = Math.hypot(toCenterX, toCenterZ) || 1;
      const push = minClear - dist + 0.6;
      nx += (toCenterX / len) * push;
      nz += (toCenterZ / len) * push;
      clamped = true;
    }
  }

  // Pull inward if rounded/chamfered corner cuts into waypoint
  for (let iter = 0; iter < 6; iter++) {
    const ex = nx - enclosureConfig.offsetXMm;
    const ez = nz - enclosureConfig.offsetZMm;
    const inside = isPointInsideInnerProfile(
      ex,
      ez,
      innerW,
      innerL,
      innerCornerR,
      enclosureConfig.shapeProfile,
      enclosureConfig.style,
      WIRE_RADIUS_MM + 1.4,
      innerChamferInset,
    );
    if (inside) break;
    nx = enclosureConfig.offsetXMm + ex * 0.92;
    nz = enclosureConfig.offsetZMm + ez * 0.92;
    clamped = true;
  }

  return { xMm: nx, zMm: nz, clamped };
}

function segmentIntersectsRect2D(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): boolean {
  const dx = bx - ax;
  const dz = bz - az;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, ax - minX],
    [dx, maxX - ax],
    [-dz, az - minZ],
    [dz, maxZ - az],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-6) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

type PerimeterSideKey = 'N' | 'S' | 'W' | 'E' | 'NW' | 'NE' | 'SW' | 'SE';

function scorePerimeterCandidate(
  p0: THREE.Vector3,
  p3: THREE.Vector3,
  pts: Array<{ xMm: number; zMm: number; clamped: boolean }>,
  zones: KeepoutZone[],
  ownerA: string,
  ownerB: string,
): number {
  const chain: Array<{ x: number; z: number }> = [
    { x: p0.x, z: p0.z },
    ...pts.map((p) => ({ x: p.xMm, z: p.zMm })),
    { x: p3.x, z: p3.z },
  ];
  let score = 0;
  for (let i = 0; i < chain.length - 1; i++) {
    const a = chain[i];
    const b = chain[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    score += segLen;
    if (segLen < 0.5) continue;

    // Slight trim on first/last segment near own pin so exiting an owned board doesn't get penalized
    const isFirst = i === 0;
    const isLast = i === chain.length - 2;
    for (const z of zones) {
      const isOwner = z.id === ownerA || z.id === ownerB;
      if (z.occlusionType === 'display') {
        // Never cross an OLED/LCD display face (even if owned, leave strictly from its pin edge!)
        const pad = isOwner ? -1.4 : 2.2;
        const zMinX = z.minX - pad;
        const zMaxX = z.maxX + pad;
        const zMinZ = z.minZ - pad;
        const zMaxZ = z.maxZ + pad;
        if (zMinX < zMaxX && zMinZ < zMaxZ) {
          const trimFrac = Math.min(0.18, 2.5 / Math.max(segLen, 1));
          const ax = isFirst && z.id === ownerA ? a.x + (b.x - a.x) * trimFrac : a.x;
          const az = isFirst && z.id === ownerA ? a.z + (b.z - a.z) * trimFrac : a.z;
          const bx = isLast && z.id === ownerB ? b.x - (b.x - a.x) * trimFrac : b.x;
          const bz = isLast && z.id === ownerB ? b.z - (b.z - a.z) * trimFrac : b.z;
          if (segmentIntersectsRect2D(ax, az, bx, bz, zMinX, zMaxX, zMinZ, zMaxZ)) {
            score += 920;
          }
        }
        // Extra preference: approach an owned display from the side its pin sits on (prevents spline overshoot over glass)
        if (isOwner) {
          const zMidZ = (z.minZ + z.maxZ) * 0.5;
          if (isFirst && z.id === ownerA) {
            const pinIsNorth = a.z < zMidZ;
            const goingWrongSide = pinIsNorth ? b.z > a.z + 1.2 : b.z < a.z - 1.2;
            if (goingWrongSide) score += 750;
          }
          if (isLast && z.id === ownerB) {
            const pinIsNorth = b.z < zMidZ;
            const comingWrongSide = pinIsNorth ? a.z > b.z + 1.2 : a.z < b.z - 1.2;
            if (comingWrongSide) score += 750;
          }
        }
        continue;
      }

      const baseZoneId = z.id.endsWith('__front_keepout')
        ? z.id.slice(0, -'__front_keepout'.length)
        : z.id;
      const isZoneOwner = baseZoneId === ownerA || baseZoneId === ownerB;
      const inset = isZoneOwner ? 1.8 : 0.6;
      const zMinX = z.minX + inset;
      const zMaxX = z.maxX - inset;
      const zMinZ = z.minZ + inset;
      const zMaxZ = z.maxZ - inset;
      if (zMinX >= zMaxX || zMinZ >= zMaxZ) continue;
      // Trim only the immediate pin-exit zone (~3.2mm, or ~10mm for owned front keepout) so crossing the full body IS penalized!
      const trimDist = isZoneOwner && z.id.endsWith('__front_keepout') ? 10.0 : 3.2;
      const trimFrac = Math.min(isZoneOwner && z.id.endsWith('__front_keepout') ? 0.5 : 0.22, trimDist / Math.max(segLen, 1));
      const ax = isFirst && baseZoneId === ownerA ? a.x + (b.x - a.x) * trimFrac : a.x;
      const az = isFirst && baseZoneId === ownerA ? a.z + (b.z - a.z) * trimFrac : a.z;
      const bx = isLast && baseZoneId === ownerB ? b.x - (b.x - a.x) * trimFrac : b.x;
      const bz = isLast && baseZoneId === ownerB ? b.z - (b.z - a.z) * trimFrac : b.z;
      if (segmentIntersectsRect2D(ax, az, bx, bz, zMinX, zMaxX, zMinZ, zMaxZ)) {
        score += isZoneOwner ? (z.occlusionType === 'mcu' ? 185 : 140) : z.occlusionType === 'mcu' ? 340 : 210;
      }
    }
  }
  for (const p of pts) {
    if (p.clamped) score += 28;
  }
  return score;
}

function computeLocalCorridorHull(
  p0: THREE.Vector3,
  p3: THREE.Vector3,
  zones: KeepoutZone[],
  obstacles: WireObstacleBox[],
  ownerA: string,
  ownerB: string,
): { minX: number; maxX: number; minZ: number; maxZ: number } {
  let minX = Math.min(p0.x, p3.x);
  let maxX = Math.max(p0.x, p3.x);
  let minZ = Math.min(p0.z, p3.z);
  let maxZ = Math.max(p0.z, p3.z);

  // Always include the wire's two endpoint owner boards/components so the gutter clears their edges cleanly
  for (const z of zones) {
    if (
      z.id === ownerA ||
      z.id === ownerB ||
      z.id === `${ownerA}__front_keepout` ||
      z.id === `${ownerB}__front_keepout`
    ) {
      if (z.minX < minX) minX = z.minX;
      if (z.maxX > maxX) maxX = z.maxX;
      if (z.minZ < minZ) minZ = z.minZ;
      if (z.maxZ > maxZ) maxZ = z.maxZ;
    }
  }

  // Iteratively pull in only nearby obstacles/zones that actually encroach on this wire's corridor
  // so wires thread naturally through open gaps between boards instead of detouring around distant modules.
  const corridorMargin = 5.5;
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const z of zones) {
      const overlaps =
        z.maxX >= minX - corridorMargin &&
        z.minX <= maxX + corridorMargin &&
        z.maxZ >= minZ - corridorMargin &&
        z.minZ <= maxZ + corridorMargin;
      if (!overlaps) continue;
      if (z.minX < minX) {
        minX = z.minX;
        changed = true;
      }
      if (z.maxX > maxX) {
        maxX = z.maxX;
        changed = true;
      }
      if (z.minZ < minZ) {
        minZ = z.minZ;
        changed = true;
      }
      if (z.maxZ > maxZ) {
        maxZ = z.maxZ;
        changed = true;
      }
    }
    for (const ob of obstacles) {
      const overlaps =
        ob.maxX >= minX - corridorMargin &&
        ob.minX <= maxX + corridorMargin &&
        ob.maxZ >= minZ - corridorMargin &&
        ob.minZ <= maxZ + corridorMargin;
      if (!overlaps) continue;
      if (ob.minX < minX) {
        minX = ob.minX;
        changed = true;
      }
      if (ob.maxX > maxX) {
        maxX = ob.maxX;
        changed = true;
      }
      if (ob.minZ < minZ) {
        minZ = ob.minZ;
        changed = true;
      }
      if (ob.maxZ > maxZ) {
        maxZ = ob.maxZ;
        changed = true;
      }
    }
    if (!changed) break;
  }

  return { minX, maxX, minZ, maxZ };
}

function chooseBestPerimeterSide(
  p0: THREE.Vector3,
  p3: THREE.Vector3,
  zones: KeepoutZone[],
  ownerA: string,
  ownerB: string,
  enclosureConfig?: EnclosureConfig | null,
): PerimeterSideKey {
  const hull = computeLocalCorridorHull(p0, p3, zones, [], ownerA, ownerB);
  const envMinX = hull.minX;
  const envMaxX = hull.maxX;
  const envMinZ = hull.minZ;
  const envMaxZ = hull.maxZ;

  const probePad = 4.6;
  const northZ = envMinZ - probePad;
  const southZ = envMaxZ + probePad;
  const westX = envMinX - probePad;
  const eastX = envMaxX + probePad;

  const candidates: Array<{ side: PerimeterSideKey; pts: Array<{ xMm: number; zMm: number; clamped: boolean }> }> = [
    { side: 'N', pts: [clampPointInsideBounds(p0.x, northZ, enclosureConfig), clampPointInsideBounds(p3.x, northZ, enclosureConfig)] },
    { side: 'S', pts: [clampPointInsideBounds(p0.x, southZ, enclosureConfig), clampPointInsideBounds(p3.x, southZ, enclosureConfig)] },
    { side: 'W', pts: [clampPointInsideBounds(westX, p0.z, enclosureConfig), clampPointInsideBounds(westX, p3.z, enclosureConfig)] },
    { side: 'E', pts: [clampPointInsideBounds(eastX, p0.z, enclosureConfig), clampPointInsideBounds(eastX, p3.z, enclosureConfig)] },
    {
      side: 'NW',
      pts: [
        clampPointInsideBounds(p0.x, northZ, enclosureConfig),
        clampPointInsideBounds(westX, northZ, enclosureConfig),
        clampPointInsideBounds(westX, p3.z, enclosureConfig),
      ],
    },
    {
      side: 'NW',
      pts: [
        clampPointInsideBounds(westX, p0.z, enclosureConfig),
        clampPointInsideBounds(westX, northZ, enclosureConfig),
        clampPointInsideBounds(p3.x, northZ, enclosureConfig),
      ],
    },
    {
      side: 'NE',
      pts: [
        clampPointInsideBounds(p0.x, northZ, enclosureConfig),
        clampPointInsideBounds(eastX, northZ, enclosureConfig),
        clampPointInsideBounds(eastX, p3.z, enclosureConfig),
      ],
    },
    {
      side: 'NE',
      pts: [
        clampPointInsideBounds(eastX, p0.z, enclosureConfig),
        clampPointInsideBounds(eastX, northZ, enclosureConfig),
        clampPointInsideBounds(p3.x, northZ, enclosureConfig),
      ],
    },
    {
      side: 'SW',
      pts: [
        clampPointInsideBounds(p0.x, southZ, enclosureConfig),
        clampPointInsideBounds(westX, southZ, enclosureConfig),
        clampPointInsideBounds(westX, p3.z, enclosureConfig),
      ],
    },
    {
      side: 'SW',
      pts: [
        clampPointInsideBounds(westX, p0.z, enclosureConfig),
        clampPointInsideBounds(westX, southZ, enclosureConfig),
        clampPointInsideBounds(p3.x, southZ, enclosureConfig),
      ],
    },
    {
      side: 'SE',
      pts: [
        clampPointInsideBounds(p0.x, southZ, enclosureConfig),
        clampPointInsideBounds(eastX, southZ, enclosureConfig),
        clampPointInsideBounds(eastX, p3.z, enclosureConfig),
      ],
    },
    {
      side: 'SE',
      pts: [
        clampPointInsideBounds(eastX, p0.z, enclosureConfig),
        clampPointInsideBounds(eastX, southZ, enclosureConfig),
        clampPointInsideBounds(p3.x, southZ, enclosureConfig),
      ],
    },
  ];

  let bestSide: PerimeterSideKey = 'N';
  let bestScore = Infinity;
  for (const c of candidates) {
    const sc = scorePerimeterCandidate(p0, p3, c.pts, zones, ownerA, ownerB);
    if (sc < bestScore) {
      bestScore = sc;
      bestSide = c.side;
    }
  }
  return bestSide;
}

/**
 * Computes the parametric exit interval [tMin, tMax] of a 2D XZ segment (x0,z0)->(x1,z1) intersecting a rectangle.
 */
function segmentRectExitT2D(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
): number | null {
  let tmin = 0;
  let tmax = 1;
  const dx = x1 - x0;
  const dz = z1 - z0;
  if (Math.abs(dx) < 1e-8) {
    if (x0 < minX || x0 > maxX) return null;
  } else {
    let t1 = (minX - x0) / dx;
    let t2 = (maxX - x0) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (Math.abs(dz) < 1e-8) {
    if (z0 < minZ || z0 > maxZ) return null;
  } else {
    let t1 = (minZ - z0) / dz;
    let t2 = (maxZ - z0) / dz;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0 || tmin > 1) return null;
  return Math.min(1, tmax);
}

/**
 * Computes an elevated board-clearance shoulder waypoint along an entry/exit leg (pin -> gutterCorner)
 * so the wire stays cleanly ABOVE any crossed board/component before descending into the empty perimeter gutter.
 */
function computeLegClearanceShoulder(
  pinTail: THREE.Vector3,
  gutterCorner: { xMm: number; yMm: number; zMm: number },
  obstacles: WireObstacleBox[],
  tier: number,
  colIdx: number,
  enclosureConfig?: EnclosureConfig | null,
): WireWaypoint | null {
  const segLen = Math.hypot(gutterCorner.xMm - pinTail.x, gutterCorner.zMm - pinTail.z);
  if (segLen < 6.0) return null;

  let maxBlockY = -Infinity;
  let farthestExitT = 0;
  const pad = 1.95;

  for (const ob of obstacles) {
    // Only care about obstacles taller than the gutter height - 1mm
    if (ob.maxY <= gutterCorner.yMm - 0.8) continue;
    const tExit = segmentRectExitT2D(
      pinTail.x,
      pinTail.z,
      gutterCorner.xMm,
      gutterCorner.zMm,
      ob.minX - pad,
      ob.maxX + pad,
      ob.minZ - pad,
      ob.maxZ + pad,
    );
    if (tExit === null || tExit <= 0.04) continue;
    if (ob.maxY > maxBlockY) maxBlockY = ob.maxY;
    if (tExit > farthestExitT) farthestExitT = tExit;
  }

  if (maxBlockY <= gutterCorner.yMm - 0.5 || farthestExitT <= 0.05) return null;

  // Place shoulder just past the last crossed hardware edge so the drop into the gutter happens in open air!
  const tShoulder = Math.min(0.92, Math.max(0.18, farthestExitT + Math.min(0.08, 2.2 / segLen)));
  const rawX = pinTail.x + (gutterCorner.xMm - pinTail.x) * tShoulder;
  const rawZ = pinTail.z + (gutterCorner.zMm - pinTail.z) * tShoulder;
  const clamped = clampPointInsideBounds(rawX, rawZ, enclosureConfig);
  const encBounds = computeWireEnclosureBounds(enclosureConfig);
  let shoulderY = Math.max(pinTail.y + 0.5, maxBlockY + 2.4 + tier * 2.2 + colIdx * 1.15);
  if (encBounds?.maxY !== undefined) {
    shoulderY = Math.min(shoulderY, encBounds.maxY - 0.4);
  }
  shoulderY = Math.max(gutterCorner.yMm + 0.8, shoulderY);

  // Skip if too close horizontally to either pin or corner
  if (
    Math.hypot(clamped.xMm - pinTail.x, clamped.zMm - pinTail.z) < 3.2 ||
    Math.hypot(clamped.xMm - gutterCorner.xMm, clamped.zMm - gutterCorner.zMm) < 2.2
  ) {
    return null;
  }

  return {
    xMm: Number(clamped.xMm.toFixed(2)),
    yMm: Number(shoulderY.toFixed(2)),
    zMm: Number(clamped.zMm.toFixed(2)),
  };
}

function buildPerimeterDetourWaypoints(
  p0: THREE.Vector3,
  p3: THREE.Vector3,
  zones: KeepoutZone[],
  obstacles: WireObstacleBox[],
  ownerA: string,
  ownerB: string,
  laneY: number,
  colNS: number,
  colEW: number,
  tier: number,
  preferredSide: PerimeterSideKey | null,
  enclosureConfig?: EnclosureConfig | null,
): WireWaypoint[] {
  // Compute tight local corridor hull around the wire's actual hardware neighborhood so wires
  // stay compact instead of detouring 300+ mm around unrelated distant modules; fall back to
  // global workbench hull only if all local corridor candidates still cross an obstacle zone.
  const localHull = computeLocalCorridorHull(p0, p3, zones, obstacles, ownerA, ownerB);

  const buildCandidatesForHull = (hull: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
  }): Array<{
    side: PerimeterSideKey;
    pts: Array<{ xMm: number; zMm: number; clamped: boolean }>;
  }> => {
    // Tight space-saving 2D ribbon pitch: 3.6mm base offset from board edges + 2.55mm per parallel lane
    const outerPadNS = 3.6 + colNS * 2.55;
    const outerPadEW = 3.6 + colEW * 2.55;
    const northZ = hull.minZ - outerPadNS;
    const southZ = hull.maxZ + outerPadNS;
    const westX = hull.minX - outerPadEW;
    const eastX = hull.maxX + outerPadEW;

    return [
      {
        side: 'N',
        pts: [
          clampPointInsideBounds(p0.x, northZ, enclosureConfig),
          clampPointInsideBounds(p3.x, northZ, enclosureConfig),
        ],
      },
      {
        side: 'S',
        pts: [
          clampPointInsideBounds(p0.x, southZ, enclosureConfig),
          clampPointInsideBounds(p3.x, southZ, enclosureConfig),
        ],
      },
      {
        side: 'W',
        pts: [
          clampPointInsideBounds(westX, p0.z, enclosureConfig),
          clampPointInsideBounds(westX, p3.z, enclosureConfig),
        ],
      },
      {
        side: 'E',
        pts: [
          clampPointInsideBounds(eastX, p0.z, enclosureConfig),
          clampPointInsideBounds(eastX, p3.z, enclosureConfig),
        ],
      },
      {
        side: 'NW',
        pts: [
          clampPointInsideBounds(p0.x, northZ, enclosureConfig),
          clampPointInsideBounds(westX, northZ, enclosureConfig),
          clampPointInsideBounds(westX, p3.z, enclosureConfig),
        ],
      },
      {
        side: 'NW',
        pts: [
          clampPointInsideBounds(westX, p0.z, enclosureConfig),
          clampPointInsideBounds(westX, northZ, enclosureConfig),
          clampPointInsideBounds(p3.x, northZ, enclosureConfig),
        ],
      },
      {
        side: 'NE',
        pts: [
          clampPointInsideBounds(p0.x, northZ, enclosureConfig),
          clampPointInsideBounds(eastX, northZ, enclosureConfig),
          clampPointInsideBounds(eastX, p3.z, enclosureConfig),
        ],
      },
      {
        side: 'NE',
        pts: [
          clampPointInsideBounds(eastX, p0.z, enclosureConfig),
          clampPointInsideBounds(eastX, northZ, enclosureConfig),
          clampPointInsideBounds(p3.x, northZ, enclosureConfig),
        ],
      },
      {
        side: 'SW',
        pts: [
          clampPointInsideBounds(p0.x, southZ, enclosureConfig),
          clampPointInsideBounds(westX, southZ, enclosureConfig),
          clampPointInsideBounds(westX, p3.z, enclosureConfig),
        ],
      },
      {
        side: 'SW',
        pts: [
          clampPointInsideBounds(westX, p0.z, enclosureConfig),
          clampPointInsideBounds(westX, southZ, enclosureConfig),
          clampPointInsideBounds(p3.x, southZ, enclosureConfig),
        ],
      },
      {
        side: 'SE',
        pts: [
          clampPointInsideBounds(p0.x, southZ, enclosureConfig),
          clampPointInsideBounds(eastX, southZ, enclosureConfig),
          clampPointInsideBounds(eastX, p3.z, enclosureConfig),
        ],
      },
      {
        side: 'SE',
        pts: [
          clampPointInsideBounds(eastX, p0.z, enclosureConfig),
          clampPointInsideBounds(eastX, southZ, enclosureConfig),
          clampPointInsideBounds(p3.x, southZ, enclosureConfig),
        ],
      },
    ];
  };

  const localCandidates = buildCandidatesForHull(localHull);
  const pool = preferredSide
    ? localCandidates.filter((c) => c.side === preferredSide)
    : localCandidates;
  const scored = pool.map((c) => ({
    score: scorePerimeterCandidate(p0, p3, c.pts, zones, ownerA, ownerB),
    pts: c.pts,
  }));
  scored.sort((a, b) => a.score - b.score);

  // Fallback to full local/global pool if preferredSide local path hits a keepout zone
  if (scored[0] && scored[0].score >= 165) {
    let globalMinX = localHull.minX;
    let globalMaxX = localHull.maxX;
    let globalMinZ = localHull.minZ;
    let globalMaxZ = localHull.maxZ;
    for (const z of zones) {
      if (z.minX < globalMinX) globalMinX = z.minX;
      if (z.maxX > globalMaxX) globalMaxX = z.maxX;
      if (z.minZ < globalMinZ) globalMinZ = z.minZ;
      if (z.maxZ > globalMaxZ) globalMaxZ = z.maxZ;
    }
    for (const ob of obstacles) {
      if (ob.minX < globalMinX) globalMinX = ob.minX;
      if (ob.maxX > globalMaxX) globalMaxX = ob.maxX;
      if (ob.minZ < globalMinZ) globalMinZ = ob.minZ;
      if (ob.maxZ > globalMaxZ) globalMaxZ = ob.maxZ;
    }
    const fallbackPool = [
      ...localCandidates,
      ...buildCandidatesForHull({
        minX: globalMinX,
        maxX: globalMaxX,
        minZ: globalMinZ,
        maxZ: globalMaxZ,
      }),
    ];
    for (const c of fallbackPool) {
      scored.push({
        score: scorePerimeterCandidate(p0, p3, c.pts, zones, ownerA, ownerB),
        pts: c.pts,
      });
    }
    scored.sort((a, b) => a.score - b.score);
  }

  const encBounds = computeWireEnclosureBounds(enclosureConfig);
  const safeY =
    encBounds?.maxY !== undefined
      ? Math.max(2.0, Math.min(laneY, encBounds.maxY - 0.6))
      : Math.max(2.0, laneY);

  const chosen = scored[0].pts;
  const deduped: WireWaypoint[] = [];
  for (const pt of chosen) {
    if (
      deduped.length === 0 ||
      Math.hypot(pt.xMm - deduped[deduped.length - 1].xMm, pt.zMm - deduped[deduped.length - 1].zMm) >= 4.2
    ) {
      deduped.push({
        xMm: Number(pt.xMm.toFixed(2)),
        yMm: Number(safeY.toFixed(2)),
        zMm: Number(pt.zMm.toFixed(2)),
      });
    }
  }

  // Insert a mid-gutter anchor on long straight runs (> 26mm) so Catmull-Rom stays flat & razor-straight
  if (deduped.length === 2) {
    const runLen = Math.hypot(
      deduped[1].xMm - deduped[0].xMm,
      deduped[1].zMm - deduped[0].zMm,
    );
    if (runLen > 26) {
      const mid = clampPointInsideBounds(
        (deduped[0].xMm + deduped[1].xMm) * 0.5,
        (deduped[0].zMm + deduped[1].zMm) * 0.5,
        enclosureConfig,
      );
      deduped.splice(1, 0, {
        xMm: Number(mid.xMm.toFixed(2)),
        yMm: Number(safeY.toFixed(2)),
        zMm: Number(mid.zMm.toFixed(2)),
      });
    }
  }

  // Add board-clearance shoulder risers on entry/exit legs so wires glide OVER hardware edges before dropping into the gutter!
  if (deduped.length >= 1) {
    const startShoulder = computeLegClearanceShoulder(
      p0,
      deduped[0],
      obstacles,
      tier,
      colNS,
      enclosureConfig,
    );
    const endShoulder = computeLegClearanceShoulder(
      p3,
      deduped[deduped.length - 1],
      obstacles,
      tier,
      colEW,
      enclosureConfig,
    );
    if (startShoulder) {
      deduped.unshift(startShoulder);
    }
    if (endShoulder) {
      deduped.push(endShoulder);
    }
  }

  return deduped;
}

/**
 * Organizes wires using one of five engineering dressing strategies while honestly
 * respecting physical constraints (standoff gap, bend radius, rigid DuPont headers,
 * non-overlapping 2D ribbon lanes, and enclosure walls/roof/screw bosses).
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
  const nextClips: WireClipAnchor[] = [...(input.wireClips ?? [])];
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

  const COMM_PIN_KEYS = new Set([
    'sda', 'scl', 'sck', 'clk', 'mosi', 'miso', 'cs', 'ss', 'tx', 'rx', 'u0t', 'u0r',
  ]);
  const getBundleKey = (w: ResolvedWireInstance): string => {
    if (bundleBy === 'none') return 'default';
    if (bundleBy === 'side') {
      return w.portEndPos.z < boardPose.zMm ? 'north_bus' : 'south_bus';
    }
    const c = w.color.toUpperCase();
    const pk = (w.pinKey ?? '').toLowerCase();
    const lbl = w.label.toLowerCase();
    if (
      c === '#DC2626' ||
      c === '#EF4444' ||
      pk === 'vcc' ||
      pk === 'vin' ||
      pk === '3v3' ||
      pk === '5v' ||
      /\b(vcc|vin|3v3|5v)\b/.test(lbl)
    ) {
      return 'power_pos';
    }
    if (c === '#1E293B' || c === '#0F172A' || pk === 'gnd' || /\bgnd\b/.test(lbl)) {
      return 'ground_bus';
    }
    if (COMM_PIN_KEYS.has(pk) || /\b(sda|scl|sck|mosi|miso|tx|rx)\b/.test(lbl)) {
      return 'comm_bus';
    }
    return 'signal_bus';
  };

  const bundleRank = (key: string): number =>
    key === 'power_pos'
      ? 0
      : key === 'ground_bus'
        ? 1
        : key === 'comm_bus'
          ? 2
          : key === 'north_bus'
            ? 0
            : 3;

  // Determine how many horizontal parallel columns fit cleanly in the perimeter gutter
  const encBounds = computeWireEnclosureBounds(enclosureConfig);
  let ribbonCols = 4;
  if (encBounds && zones.length > 0) {
    let hwMinX = Infinity;
    let hwMaxX = -Infinity;
    let hwMinZ = Infinity;
    let hwMaxZ = -Infinity;
    for (const z of zones) {
      if (z.minX < hwMinX) hwMinX = z.minX;
      if (z.maxX > hwMaxX) hwMaxX = z.maxX;
      if (z.minZ < hwMinZ) hwMinZ = z.minZ;
      if (z.maxZ > hwMaxZ) hwMaxZ = z.maxZ;
    }
    const minCorridor = Math.max(
      2.2,
      Math.min(
        hwMinX - encBounds.minX,
        encBounds.maxX - hwMaxX,
        hwMinZ - encBounds.minZ,
        encBounds.maxZ - hwMaxZ,
      ),
    );
    ribbonCols = Math.max(2, Math.min(4, Math.floor((minCorridor - 2.0) / 2.15) + 1));
  }

  // Sort wires deterministically by bundle group then endpoint position so parallel ribbon runs never braid
  const orderedWires = [...preResolved.wires].sort((a, b) => {
    const ba = bundleRank(getBundleKey(a));
    const bb = bundleRank(getBundleKey(b));
    if (ba !== bb) return ba - bb;
    const da = a.portStartPos.x + a.portEndPos.x + (a.portStartPos.z + a.portEndPos.z) * 0.5;
    const db = b.portStartPos.x + b.portEndPos.x + (b.portStartPos.z + b.portEndPos.z) * 0.5;
    return da - db;
  });

  const obstacles = buildCircuitWireObstacles(boardPose, boardPresent, components);

  // Per-corridor monotonic slot counter: guarantees every wire (including L-corner routes NW/NE/SW/SE!)
  // reserves a UNIQUE non-colliding slot on EVERY corridor edge it traverses!
  const corridorSlotMap = new Map<string, number>();
  const allocCorridorSlot = (
    side: PerimeterSideKey,
  ): { colNS: number; colEW: number; tier: number } => {
    if (side.length === 2) {
      const kNS = side[0]; // 'N' | 'S'
      const kEW = side[1]; // 'W' | 'E'
      const sNS = corridorSlotMap.get(kNS) ?? 0;
      const sEW = corridorSlotMap.get(kEW) ?? 0;
      corridorSlotMap.set(kNS, sNS + 1);
      corridorSlotMap.set(kEW, sEW + 1);
      return {
        colNS: sNS % ribbonCols,
        colEW: sEW % ribbonCols,
        tier: Math.max(Math.floor(sNS / ribbonCols), Math.floor(sEW / ribbonCols)),
      };
    }
    const slot = corridorSlotMap.get(side) ?? 0;
    corridorSlotMap.set(side, slot + 1);
    const col = slot % ribbonCols;
    return {
      colNS: col,
      colEW: col,
      tier: Math.floor(slot / ribbonCols),
    };
  };

  let underPcbSlot = 0;

  for (let idx = 0; idx < orderedWires.length; idx++) {
    const w = orderedWires[idx];
    if (targetIdSet && !targetIdSet.has(w.wireId)) continue;
    if (preserveCustom && w.routeSpec.mode === 'custom') continue;
    if (strategy === 'clear_displays' && !occludingWireIds.has(w.wireId)) continue;

    const p0Tail = w.portStartPos.clone().addScaledVector(w.startNormal, w.startTailMm);
    const p3Tail = w.portEndPos.clone().addScaledVector(w.endNormal, w.endTailMm);
    const ownerA = getEndpointOwnerZoneId(w.from);
    const ownerB = getEndpointOwnerZoneId(w.to);
    const bundleGroup = getBundleKey(w);

    if (strategy === 'under_pcb') {
      if (underPcbStandoffGap < 4.0) {
        physicallySkipped.push({
          wireId: w.wireId,
          label: w.label,
          reasonEn: `Under-PCB cavity is only ${underPcbStandoffGap.toFixed(1)}mm (< 4.0mm needed); routed around perimeter instead`,
          reasonTh: `ช่องว่างใต้ PCB สูงเพียง ${underPcbStandoffGap.toFixed(1)} มม. (< 4.0 มม. ที่ต้องการ) จึงเดินอ้อมขอบแทน`,
        });
        const side = chooseBestPerimeterSide(p0Tail, p3Tail, zones, ownerA, ownerB, enclosureConfig);
        const { colNS, colEW, tier } = allocCorridorSlot(side);
        const laneY = 2.2 + tier * 2.25;
        const waypoints = buildPerimeterDetourWaypoints(
          p0Tail,
          p3Tail,
          zones,
          obstacles,
          ownerA,
          ownerB,
          laneY,
          colNS,
          colEW,
          tier,
          side,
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
      const laneShift = (underPcbSlot - 2) * 2.15;
      underPcbSlot++;
      const aClamped = clampPointInsideBounds(
        midA.x + laneShift * 0.4,
        midA.z + laneShift * 0.4,
        enclosureConfig,
      );
      const bClamped = clampPointInsideBounds(
        midB.x + laneShift * 0.4,
        midB.z + laneShift * 0.4,
        enclosureConfig,
      );
      baseRoutes[w.wireId] = {
        mode: 'under_pcb',
        waypoints: [
          {
            xMm: Number(aClamped.xMm.toFixed(2)),
            yMm: Number(underY.toFixed(2)),
            zMm: Number(aClamped.zMm.toFixed(2)),
          },
          {
            xMm: Number(bClamped.xMm.toFixed(2)),
            yMm: Number(underY.toFixed(2)),
            zMm: Number(bClamped.zMm.toFixed(2)),
          },
        ],
        bundleGroup,
      };
      organizedCount++;
      continue;
    }

    if (strategy === 'perimeter_bus' || strategy === 'clear_displays') {
      const distXZ = Math.hypot(p3Tail.x - p0Tail.x, p3Tail.z - p0Tail.z);
      const trimFracLocal = Math.min(0.22, 3.2 / Math.max(distXZ, 1));
      const crossesAnyZone =
        occludingWireIds.has(w.wireId) ||
        zones.some((z) => {
          const isOwner = z.id === ownerA || z.id === ownerB;
          if (z.occlusionType === 'display') {
            const pad = isOwner ? -1.4 : 2.0;
            const zMinX = z.minX - pad;
            const zMaxX = z.maxX + pad;
            const zMinZ = z.minZ - pad;
            const zMaxZ = z.maxZ + pad;
            if (zMinX >= zMaxX || zMinZ >= zMaxZ) return false;
            const ax = z.id === ownerA ? p0Tail.x + (p3Tail.x - p0Tail.x) * trimFracLocal : p0Tail.x;
            const az = z.id === ownerA ? p0Tail.z + (p3Tail.z - p0Tail.z) * trimFracLocal : p0Tail.z;
            const bx = z.id === ownerB ? p3Tail.x - (p3Tail.x - p0Tail.x) * trimFracLocal : p3Tail.x;
            const bz = z.id === ownerB ? p3Tail.z - (p3Tail.z - p0Tail.z) * trimFracLocal : p3Tail.z;
            return segmentIntersectsRect2D(ax, az, bx, bz, zMinX, zMaxX, zMinZ, zMaxZ);
          }
          if (isOwner) {
            // Check if the direct line cuts across the interior of its own board body
            const ax = z.id === ownerA ? p0Tail.x + (p3Tail.x - p0Tail.x) * trimFracLocal : p0Tail.x;
            const az = z.id === ownerA ? p0Tail.z + (p3Tail.z - p0Tail.z) * trimFracLocal : p0Tail.z;
            const bx = z.id === ownerB ? p3Tail.x - (p3Tail.x - p0Tail.x) * trimFracLocal : p3Tail.x;
            const bz = z.id === ownerB ? p3Tail.z - (p3Tail.z - p0Tail.z) * trimFracLocal : p3Tail.z;
            return segmentIntersectsRect2D(
              ax,
              az,
              bx,
              bz,
              z.minX + 1.8,
              z.maxX - 1.8,
              z.minZ + 1.8,
              z.maxZ - 1.8,
            );
          }
          return segmentIntersectsRect2D(
            p0Tail.x,
            p0Tail.z,
            p3Tail.x,
            p3Tail.z,
            z.minX - 1.2,
            z.maxX + 1.2,
            z.minZ - 1.2,
            z.maxZ + 1.2,
          );
        });

      // Short, unobstructed adjacent links stay tight & direct with monotonic staggered heights
      if (strategy === 'perimeter_bus' && distXZ <= 32 && !crossesAnyZone) {
        const localSlot = corridorSlotMap.get('LOCAL') ?? 0;
        corridorSlotMap.set('LOCAL', localSlot + 1);
        const maxEnvelopeCeiling = encBounds?.maxY ?? 28.0;
        const lowTargetY = Math.min(
          maxEnvelopeCeiling,
          Math.max(4.8, Math.max(p0Tail.y, p3Tail.y) + 1.6 + localSlot * 2.15),
        );
        baseRoutes[w.wireId] = {
          mode: 'low_profile',
          maxHeightMm: Number(lowTargetY.toFixed(1)),
          bundleGroup,
        };
        organizedCount++;
        continue;
      }

      const side = chooseBestPerimeterSide(p0Tail, p3Tail, zones, ownerA, ownerB, enclosureConfig);
      const { colNS, colEW, tier } = allocCorridorSlot(side);
      const laneY = 2.4 + tier * 2.3;
      const waypoints = buildPerimeterDetourWaypoints(
        p0Tail,
        p3Tail,
        zones,
        obstacles,
        ownerA,
        ownerB,
        laneY,
        colNS,
        colEW,
        tier,
        side,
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
      const maxEnvelopeCeiling = encBounds?.maxY ?? 18.5;
      const lowTargetY = Math.min(
        maxEnvelopeCeiling,
        Math.max(4.2, Math.max(p0Tail.y, p3Tail.y) + 1.6),
      );
      const side = chooseBestPerimeterSide(p0Tail, p3Tail, zones, ownerA, ownerB, enclosureConfig);
      const { colNS, colEW, tier } = allocCorridorSlot(side);
      const directCrossesObstacle =
        occludingWireIds.has(w.wireId) ||
        w.stats.peakYmm > maxEnvelopeCeiling ||
        zones.some((z) => {
          if (z.id === ownerA || z.id === ownerB) return false;
          return segmentIntersectsRect2D(
            p0Tail.x,
            p0Tail.z,
            p3Tail.x,
            p3Tail.z,
            z.minX - 1.0,
            z.maxX + 1.0,
            z.minZ - 1.0,
            z.maxZ + 1.0,
          );
        });
      if (directCrossesObstacle) {
        const laneY = Math.min(lowTargetY, 2.2 + tier * 2.25);
        const waypoints = buildPerimeterDetourWaypoints(
          p0Tail,
          p3Tail,
          zones,
          obstacles,
          ownerA,
          ownerB,
          laneY,
          colNS,
          colEW,
          tier,
          side,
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
    const north = clampPointInsideBounds(cx, minZ - 6.0, enclosureConfig);
    const south = clampPointInsideBounds(cx, maxZ + 6.0, enclosureConfig);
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

export interface WireRealismAuditResult {
  hardwarePiercings: Array<{
    wireId: string;
    obstacleId: string;
    segmentIndex: number;
    yMm: number;
    obstacleMaxY: number;
  }>;
  wireOverlaps: Array<{
    wireA: string;
    wireB: string;
    minDistMm: number;
    xMm: number;
    yMm: number;
    zMm: number;
  }>;
  minWireSeparationMm: number;
}

/**
 * Strict 3D geometric realism auditor: verifies every wire tube (radius = WIRE_RADIUS_MM)
 * against EVERY hardware obstacle AABB (segment-vs-AABB) and EVERY other wire (segment-vs-segment).
 */
export function auditWireRealism(
  wires: ResolvedWireInstance[],
  obstacles: WireObstacleBox[],
  minAllowedWireCenterDistMm = WIRE_RADIUS_MM * 2 + 0.14,
): WireRealismAuditResult {
  const hardwarePiercings: WireRealismAuditResult['hardwarePiercings'] = [];
  const wireOverlaps: WireRealismAuditResult['wireOverlaps'] = [];
  let minWireSeparationMm = Infinity;

  const sampled = wires.map((w) => ({
    wire: w,
    pts: w.curve.getPoints(48),
    startOwner: w.from.kind === 'esp32' ? '__esp32__' : w.from.compId,
    endOwner: w.to.kind === 'esp32' ? '__esp32__' : w.to.compId,
  }));

  const isInPinColumn = (
    pt: THREE.Vector3,
    portPos: THREE.Vector3,
    portNormal: THREE.Vector3,
    tailMm: number,
    ob: WireObstacleBox,
  ) => {
    const vx = pt.x - portPos.x;
    const vy = pt.y - portPos.y;
    const vz = pt.z - portPos.z;
    const axial = vx * portNormal.x + vy * portNormal.y + vz * portNormal.z;
    // Allow recessed vertical pins (like servo pigtail headers sitting inside the tall servo AABB) to rise cleanly straight up
    const maxAxial =
      portNormal.y > 0.75
        ? Math.max(tailMm + 4.4, ob.maxY - portPos.y + 1.2)
        : tailMm + 4.4;
    if (axial < -0.6 || axial > maxAxial) return false;
    const px = vx - portNormal.x * axial;
    const py = vy - portNormal.y * axial;
    const pz = vz - portNormal.z * axial;
    return px * px + py * py + pz * pz <= 2.35 * 2.35;
  };

  // 1. Hardware piercing audit (exact 3D segment-vs-AABB)
  for (const item of sampled) {
    const { wire, pts, startOwner, endOwner } = item;
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      const mid = a.clone().add(b).multiplyScalar(0.5);
      for (const ob of obstacles) {
        const isStartBox = ob.id === startOwner;
        const isEndBox = ob.id === endOwner;
        if (
          (isStartBox &&
            (isInPinColumn(mid, wire.portStartPos, wire.startNormal, wire.startTailMm, ob) ||
              isInPinColumn(a, wire.portStartPos, wire.startNormal, wire.startTailMm, ob))) ||
          (isEndBox &&
            (isInPinColumn(mid, wire.portEndPos, wire.endNormal, wire.endTailMm, ob) ||
              isInPinColumn(b, wire.portEndPos, wire.endNormal, wire.endTailMm, ob)))
        ) {
          continue;
        }
        // Check with physical wire half-radius penetration tolerance (+0.15mm outside solid box)
        if (segmentIntersectsAabb3D(a, b, ob, 0.15, 0.15)) {
          hardwarePiercings.push({
            wireId: wire.wireId,
            obstacleId: ob.id ?? 'unknown',
            segmentIndex: k,
            yMm: Number(mid.y.toFixed(2)),
            obstacleMaxY: Number(ob.maxY.toFixed(2)),
          });
          break;
        }
      }
    }
  }

  // 2. Wire-to-wire overlap audit (exact 3D segment-vs-segment)
  const c1 = new THREE.Vector3();
  const c2 = new THREE.Vector3();
  for (let i = 0; i < sampled.length; i++) {
    const wa = sampled[i];
    for (let j = i + 1; j < sampled.length; j++) {
      const wb = sampled[j];
      let bestDistSq = Infinity;
      let bestMid = new THREE.Vector3();
      for (let sa = 0; sa < wa.pts.length - 1; sa++) {
        for (let sb = 0; sb < wb.pts.length - 1; sb++) {
          const dSq = segmentToSegmentDistSq3D(
            wa.pts[sa],
            wa.pts[sa + 1],
            wb.pts[sb],
            wb.pts[sb + 1],
            c1,
            c2,
          );
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestMid.addVectors(c1, c2).multiplyScalar(0.5);
          }
        }
      }
      const dist = Math.sqrt(bestDistSq);
      if (dist < minWireSeparationMm) minWireSeparationMm = dist;
      if (dist < minAllowedWireCenterDistMm) {
        wireOverlaps.push({
          wireA: wa.wire.wireId,
          wireB: wb.wire.wireId,
          minDistMm: Number(dist.toFixed(2)),
          xMm: Number(bestMid.x.toFixed(1)),
          yMm: Number(bestMid.y.toFixed(1)),
          zMm: Number(bestMid.z.toFixed(1)),
        });
      }
    }
  }

  return {
    hardwarePiercings,
    wireOverlaps,
    minWireSeparationMm: Number.isFinite(minWireSeparationMm)
      ? Number(minWireSeparationMm.toFixed(2))
      : 999,
  };
}

