import {
  COMPONENT_CATALOG,
  ESP32_BOARD_DIMS,
  extractGpioNumber,
  findBreadboardSocket,
} from './esp32Pinout';
import {
  BoardPose,
  ComponentType,
  EnclosureConfig,
  PlacedComponent,
  WireConnection,
  WireEndpointRef,
} from './types';

export interface Footprint2D {
  id: string;
  xMm: number;
  zMm: number;
  halfW: number;
  halfL: number;
  heightMm: number;
}

export interface HardwareEnvelope {
  empty: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxHeightMm: number;
  minInnerWidthMm: number;
  minInnerLengthMm: number;
  minInnerHeightMm: number;
  items: Footprint2D[];
}

export function getEffectiveRotXDeg(obj: { rotXDeg?: number; standVertical?: boolean }): number {
  if (typeof obj.rotXDeg === 'number' && Number.isFinite(obj.rotXDeg)) {
    return obj.rotXDeg;
  }
  return obj.standVertical ? 90 : 0;
}

export function getEffectiveRotZDeg(obj: { rotZDeg?: number }): number {
  if (typeof obj.rotZDeg === 'number' && Number.isFinite(obj.rotZDeg)) {
    return obj.rotZDeg;
  }
  return 0;
}

/**
 * Computes exact 3D axis-aligned bounding extents of a box [width x height x length]
 * whose local origin sits at the center of its bottom face (x in [-w/2, w/2], y in [0, h], z in [-l/2, l/2]),
 * rotated in Euler order YXZ by (rotXDeg, rotYDeg, rotZDeg).
 * Also returns `minLocalY` (negative when corners dip below local y=0) so the object can be lifted
 * flush onto the y=0 workbench floor at ANY 360° angle!
 */
export function get3DRotatedBoxMetrics(
  widthMm: number,
  heightMm: number,
  lengthMm: number,
  rotXDeg: number,
  rotYDeg: number,
  rotZDeg: number,
): {
  halfW: number;
  halfL: number;
  totalHeightMm: number;
  minLocalY: number;
  maxLocalY: number;
  groundLiftY: number;
} {
  const rx = (rotXDeg * Math.PI) / 180;
  const ry = (rotYDeg * Math.PI) / 180;
  const rz = (rotZDeg * Math.PI) / 180;

  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  // Rotation matrix R = Ry * Rx * Rz (Euler order 'YXZ')
  const m00 = cy * cz + sy * sx * sz;
  const m01 = -cy * sz + sy * sx * cz;
  const m02 = sy * cx;
  const m10 = cx * sz;
  const m11 = cx * cz;
  const m12 = -sx;
  const m20 = -sy * cz + cy * sx * sz;
  const m21 = sy * sz + cy * sx * cz;
  const m22 = cy * cx;

  const hx = widthMm / 2;
  const hz = lengthMm / 2;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const lx of [-hx, hx]) {
    for (const ly of [0, heightMm]) {
      for (const lz of [-hz, hz]) {
        const wx = m00 * lx + m01 * ly + m02 * lz;
        const wy = m10 * lx + m11 * ly + m12 * lz;
        const wz = m20 * lx + m21 * ly + m22 * lz;
        if (wx < minX) minX = wx;
        if (wx > maxX) maxX = wx;
        if (wy < minY) minY = wy;
        if (wy > maxY) maxY = wy;
        if (wz < minZ) minZ = wz;
        if (wz > maxZ) maxZ = wz;
      }
    }
  }

  return {
    halfW: Math.max(2, (maxX - minX) / 2),
    halfL: Math.max(2, (maxZ - minZ) / 2),
    totalHeightMm: Math.max(2, maxY - minY),
    minLocalY: minY,
    maxLocalY: maxY,
    groundLiftY: -minY,
  };
}

/**
 * Computes the world-space direction of a local +Y face normal rotated by Euler YXZ (rotX, rotY, rotZ).
 */
export function getRotatedUpNormal(
  rotXDeg: number,
  rotYDeg: number,
  rotZDeg: number,
): { x: number; y: number; z: number } {
  const rx = (rotXDeg * Math.PI) / 180;
  const ry = (rotYDeg * Math.PI) / 180;
  const rz = (rotZDeg * Math.PI) / 180;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  // Column 1 of R = Ry * Rx * Rz (transforms local [0, 1, 0])
  return {
    x: -cy * sz + sy * sx * cz,
    y: cx * cz,
    z: sy * sz + cy * sx * cz,
  };
}

export function getRotatedHalfExtents(
  widthMm: number,
  lengthMm: number,
  rotationDeg: number,
): { halfW: number; halfL: number } {
  const rad = (rotationDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(rad));
  const s = Math.abs(Math.sin(rad));
  return {
    halfW: (widthMm * c + lengthMm * s) / 2,
    halfL: (widthMm * s + lengthMm * c) / 2,
  };
}

export function isPropComponent(type: ComponentType): boolean {
  return COMPONENT_CATALOG[type]?.category === 'prop';
}

export function getEsp32Footprint(boardPose: BoardPose): Footprint2D {
  const rotX = getEffectiveRotXDeg(boardPose);
  const rotZ = getEffectiveRotZDeg(boardPose);
  const metrics = get3DRotatedBoxMetrics(
    ESP32_BOARD_DIMS.widthMm,
    ESP32_BOARD_DIMS.totalHeightMm,
    ESP32_BOARD_DIMS.lengthMm,
    rotX,
    boardPose.rotationDeg,
    rotZ,
  );
  return {
    id: '__esp32__',
    xMm: boardPose.xMm,
    zMm: boardPose.zMm,
    halfW: metrics.halfW,
    halfL: metrics.halfL,
    heightMm: metrics.totalHeightMm + Math.max(0, boardPose.yMm ?? 0),
  };
}

export function getComponentFootprint(comp: PlacedComponent): Footprint2D {
  const spec = COMPONENT_CATALOG[comp.type];
  const rotX = getEffectiveRotXDeg(comp);
  const rotZ = getEffectiveRotZDeg(comp);
  const metrics = get3DRotatedBoxMetrics(
    spec.footprintMm.width,
    spec.footprintMm.height,
    spec.footprintMm.length,
    rotX,
    comp.rotationDeg,
    rotZ,
  );
  return {
    id: comp.id,
    xMm: comp.xMm,
    zMm: comp.zMm,
    halfW: metrics.halfW,
    halfL: metrics.halfL,
    heightMm: metrics.totalHeightMm + Math.max(0, comp.yMm ?? 0),
  };
}

export function collectObstacleFootprints(
  excludeId: string,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): Footprint2D[] {
  const list: Footprint2D[] = [];
  if (boardPresent && excludeId !== '__esp32__') {
    list.push(getEsp32Footprint(boardPose));
  }
  for (const c of components) {
    if (c.id !== excludeId) {
      list.push(getComponentFootprint(c));
    }
  }
  return list;
}

export function footprintsOverlap(
  a: { xMm: number; zMm: number; halfW: number; halfL: number },
  b: { xMm: number; zMm: number; halfW: number; halfL: number },
  gapMm = 1.5,
): boolean {
  const reqX = a.halfW + b.halfW + gapMm;
  const reqZ = a.halfL + b.halfL + gapMm;
  return Math.abs(a.xMm - b.xMm) < reqX && Math.abs(a.zMm - b.zMm) < reqZ;
}

function getEnclosureScrewBossObstacles(cfg: EnclosureConfig): Footprint2D[] {
  if (cfg.style !== 'screw_lid') return [];
  const bossRadius = 3.4;
  const bossInsetX = cfg.innerWidthMm / 2 - 2.7;
  const bossInsetZ = cfg.innerLengthMm / 2 - 2.7;
  const list: Footprint2D[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      list.push({
        id: `__boss_${sx}_${sz}`,
        xMm: cfg.offsetXMm + sx * bossInsetX,
        zMm: cfg.offsetZMm + sz * bossInsetZ,
        halfW: bossRadius,
        halfL: bossRadius,
        heightMm: cfg.innerHeightMm,
      });
    }
  }
  return list;
}

export function clampInsideEnclosure(
  xMm: number,
  zMm: number,
  halfW: number,
  halfL: number,
  cfg: EnclosureConfig,
  wallMarginMm = 2.0,
): { xMm: number; zMm: number } {
  const maxDx = Math.max(0, cfg.innerWidthMm / 2 - halfW - wallMarginMm);
  const maxDz = Math.max(0, cfg.innerLengthMm / 2 - halfL - wallMarginMm);
  return {
    xMm: Math.round(Math.max(cfg.offsetXMm - maxDx, Math.min(cfg.offsetXMm + maxDx, xMm))),
    zMm: Math.round(Math.max(cfg.offsetZMm - maxDz, Math.min(cfg.offsetZMm + maxDz, zMm))),
  };
}

/**
 * Resolves a target (x, z) pose for either the ESP32 board or a component
 * so it never overlaps any sibling hardware (or corner bosses) and optionally stays strictly inside the enclosure.
 */
export function resolveNonOverlappingPose(opts: {
  movingId: string;
  targetX: number;
  targetZ: number;
  prevX: number;
  prevZ: number;
  halfW: number;
  halfL: number;
  boardPose: BoardPose;
  boardPresent: boolean;
  components: PlacedComponent[];
  enclosureConfig?: EnclosureConfig | null;
  gapMm?: number;
}): { xMm: number; zMm: number; collided: boolean } {
  const gap = opts.gapMm ?? 1.5;
  const obstacles = collectObstacleFootprints(
    opts.movingId,
    opts.boardPose,
    opts.boardPresent,
    opts.components,
  );
  if (opts.enclosureConfig) {
    obstacles.push(...getEnclosureScrewBossObstacles(opts.enclosureConfig));
  }

  const clampBounds = (x: number, z: number) => {
    const cx = Math.max(-1200, Math.min(1200, Math.round(x)));
    const cz = Math.max(-1200, Math.min(1200, Math.round(z)));
    if (opts.enclosureConfig) {
      return clampInsideEnclosure(cx, cz, opts.halfW, opts.halfL, opts.enclosureConfig);
    }
    return { xMm: cx, zMm: cz };
  };

  const cur = clampBounds(opts.targetX, opts.targetZ);

  const isFree = (cx: number, cz: number) =>
    !obstacles.some((ob) =>
      footprintsOverlap({ xMm: cx, zMm: cz, halfW: opts.halfW, halfL: opts.halfL }, ob, gap),
    );

  if (isFree(cur.xMm, cur.zMm)) {
    return { ...cur, collided: false };
  }

  // Try sliding along X-only or Z-only first for natural wall-sliding drag feel
  const slideX = clampBounds(cur.xMm, opts.prevZ);
  if (isFree(slideX.xMm, slideX.zMm)) {
    return { ...slideX, collided: true };
  }
  const slideZ = clampBounds(opts.prevX, cur.zMm);
  if (isFree(slideZ.xMm, slideZ.zMm)) {
    return { ...slideZ, collided: true };
  }

  // Iterative minimum-penetration push-out
  let pushX = cur.xMm;
  let pushZ = cur.zMm;
  for (let iter = 0; iter < 5; iter++) {
    let pushed = false;
    for (const ob of obstacles) {
      const dx = pushX - ob.xMm;
      const dz = pushZ - ob.zMm;
      const reqX = opts.halfW + ob.halfW + gap;
      const reqZ = opts.halfL + ob.halfL + gap;
      const penX = reqX - Math.abs(dx);
      const penZ = reqZ - Math.abs(dz);
      if (penX > 0 && penZ > 0) {
        pushed = true;
        if (penX < penZ) {
          pushX += (dx >= 0 ? 1 : -1) * Math.ceil(penX);
        } else {
          pushZ += (dz >= 0 ? 1 : -1) * Math.ceil(penZ);
        }
        const bounded = clampBounds(pushX, pushZ);
        pushX = bounded.xMm;
        pushZ = bounded.zMm;
      }
    }
    if (!pushed) break;
  }

  if (isFree(pushX, pushZ)) {
    return { xMm: Math.round(pushX), zMm: Math.round(pushZ), collided: true };
  }

  // Fallback: stay at previous non-overlapping position if completely blocked
  const prevBounded = clampBounds(opts.prevX, opts.prevZ);
  if (isFree(prevBounded.xMm, prevBounded.zMm)) {
    return { ...prevBounded, collided: true };
  }

  return { xMm: cur.xMm, zMm: cur.zMm, collided: true };
}

/**
 * Finds the nearest free workbench coordinate when adding a new component.
 */
export function findNonOverlappingSpawn(
  type: ComponentType,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
  enclosureConfig?: EnclosureConfig | null,
): { xMm: number; zMm: number } {
  const spec = COMPONENT_CATALOG[type];
  const isProp = spec.category === 'prop';
  const effectiveEnc = isProp ? null : enclosureConfig;
  const halfW = spec.footprintMm.width / 2;
  const halfL = spec.footprintMm.length / 2;
  const obstacles = collectObstacleFootprints('__new__', boardPose, boardPresent, components);
  if (effectiveEnc) {
    obstacles.push(...getEnclosureScrewBossObstacles(effectiveEnc));
  }
  const anchorX = boardPresent ? boardPose.xMm : 0;
  const anchorZ = boardPresent ? boardPose.zMm : 0;

  const fits = (cx: number, cz: number) => {
    if (Math.abs(cx) > 1200 || Math.abs(cz) > 1200) return false;
    if (effectiveEnc) {
      const clamped = clampInsideEnclosure(cx, cz, halfW, halfL, effectiveEnc);
      if (clamped.xMm !== cx || clamped.zMm !== cz) return false;
    }
    return !obstacles.some((ob) =>
      footprintsOverlap({ xMm: cx, zMm: cz, halfW, halfL }, ob, 2.5),
    );
  };

  for (let radius = 34; radius <= 260; radius += 7) {
    for (let step = 0; step < 20; step++) {
      const ang = (step / 20) * Math.PI * 2 + components.length * 0.45;
      const cx = Math.round(anchorX + Math.cos(ang) * radius);
      const cz = Math.round(anchorZ + Math.sin(ang) * radius);
      if (fits(cx, cz)) return { xMm: cx, zMm: cz };
    }
  }

  return { xMm: Math.round(anchorX + 52), zMm: Math.round(anchorZ) };
}

/**
 * Computes the minimum bounding envelope of all hardware currently on the workbench.
 */
export function getRequiredHardwareEnvelope(
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
  clearanceMm = 2.5,
): HardwareEnvelope {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxHeightMm = 0;
  const items: Footprint2D[] = [];

  if (boardPresent) {
    const fp = getEsp32Footprint(boardPose);
    items.push(fp);
    minX = Math.min(minX, fp.xMm - fp.halfW - clearanceMm);
    maxX = Math.max(maxX, fp.xMm + fp.halfW + clearanceMm);
    minZ = Math.min(minZ, fp.zMm - fp.halfL - clearanceMm);
    maxZ = Math.max(maxZ, fp.zMm + fp.halfL + clearanceMm);
    maxHeightMm = Math.max(maxHeightMm, fp.heightMm);
  }

  for (const c of components) {
    if (isPropComponent(c.type)) continue;
    const fp = getComponentFootprint(c);
    items.push(fp);
    minX = Math.min(minX, fp.xMm - fp.halfW - clearanceMm);
    maxX = Math.max(maxX, fp.xMm + fp.halfW + clearanceMm);
    minZ = Math.min(minZ, fp.zMm - fp.halfL - clearanceMm);
    maxZ = Math.max(maxZ, fp.zMm + fp.halfL + clearanceMm);
    maxHeightMm = Math.max(maxHeightMm, fp.heightMm);
  }

  if (!Number.isFinite(minX)) {
    return {
      empty: true,
      minX: -18,
      maxX: 18,
      minZ: -26,
      maxZ: 26,
      maxHeightMm: 10,
      minInnerWidthMm: 36,
      minInnerLengthMm: 52,
      minInnerHeightMm: 16,
      items: [],
    };
  }

  return {
    empty: false,
    minX,
    maxX,
    minZ,
    maxZ,
    maxHeightMm,
    minInnerWidthMm: Math.ceil(maxX - minX),
    minInnerLengthMm: Math.ceil(maxZ - minZ),
    minInnerHeightMm: Math.ceil(maxHeightMm),
    items,
  };
}

/**
 * Computes minimum back wall inner height needed to clear every hardware item
 * even under a sloped lid (sloped_console / desk_stand) or corner M3 screw bosses.
 */
export function computeRequiredInnerHeightMm(
  cfg: Pick<
    EnclosureConfig,
    'style' | 'lidStyle' | 'includePcbStandoffs' | 'standoffHeightMm' | 'slopeDropMm' | 'innerLengthMm' | 'offsetZMm'
  >,
  env: HardwareEnvelope,
): number {
  if (env.empty) return 16;
  const standoffH = cfg.includePcbStandoffs ? cfg.standoffHeightMm : 0.5;
  const hasTopRoof = cfg.style !== 'open_frame' && cfg.lidStyle !== 'none';
  if (!hasTopRoof) {
    return 14;
  }

  const isSloped = cfg.style === 'sloped_console';
  const drop = isSloped ? Math.max(0, cfg.slopeDropMm) : 0;
  const len = Math.max(52, cfg.innerLengthMm, env.minInnerLengthMm);

  let reqBackH = Math.ceil(env.maxHeightMm + standoffH + 2.0);
  if (drop > 0) {
    for (const item of env.items) {
      const frontZLocal = item.zMm + item.halfL - cfg.offsetZMm;
      const t = Math.max(0, Math.min(1, (frontZLocal + len / 2) / len));
      const itemTop = item.heightMm + standoffH + 2.2;
      const reqForItem = Math.ceil(itemTop + t * drop);
      if (reqForItem > reqBackH) reqBackH = reqForItem;
    }
  }
  return Math.max(16, reqBackH);
}

/**
 * Clamps enclosure inner dimensions & center offsets so the case cannot be shrunk
 * or shifted to overlap/penetrate enclosed boards, components, corner bosses, or sloped lids.
 */
export function clampEnclosureConfigToHardware(
  candidate: EnclosureConfig,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): EnclosureConfig {
  const cornerBossClearance = candidate.style === 'screw_lid' ? 5.2 : 2.5;
  const env = getRequiredHardwareEnvelope(
    boardPose,
    boardPresent,
    components,
    cornerBossClearance,
  );

  const innerWidthMm = Math.max(
    36,
    env.empty ? 36 : env.minInnerWidthMm,
    Math.min(215, Math.round(candidate.innerWidthMm)),
  );
  const innerLengthMm = Math.max(
    52,
    env.empty ? 52 : env.minInnerLengthMm,
    Math.min(215, Math.round(candidate.innerLengthMm)),
  );

  let offsetXMm = Math.max(-80, Math.min(80, Math.round(candidate.offsetXMm)));
  let offsetZMm = Math.max(-80, Math.min(80, Math.round(candidate.offsetZMm)));

  if (!env.empty) {
    const minOffX = Math.ceil(env.maxX - innerWidthMm / 2);
    const maxOffX = Math.floor(env.minX + innerWidthMm / 2);
    if (minOffX <= maxOffX) {
      offsetXMm = Math.max(minOffX, Math.min(maxOffX, offsetXMm));
    } else {
      offsetXMm = Math.round((env.minX + env.maxX) / 2);
    }

    const minOffZ = Math.ceil(env.maxZ - innerLengthMm / 2);
    const maxOffZ = Math.floor(env.minZ + innerLengthMm / 2);
    if (minOffZ <= maxOffZ) {
      offsetZMm = Math.max(minOffZ, Math.min(maxOffZ, offsetZMm));
    } else {
      offsetZMm = Math.round((env.minZ + env.maxZ) / 2);
    }
  }

  const requiredHeight = computeRequiredInnerHeightMm(
    {
      ...candidate,
      innerLengthMm,
      offsetZMm,
    },
    env,
  );

  const innerHeightMm = Math.max(
    16,
    requiredHeight,
    Math.min(140, Math.round(candidate.innerHeightMm)),
  );

  const slopeDropMm =
    candidate.style === 'sloped_console'
      ? Math.max(2, Math.min(candidate.slopeDropMm, Math.max(2, innerHeightMm - 14)))
      : candidate.slopeDropMm;

  return {
    ...candidate,
    innerWidthMm,
    innerLengthMm,
    innerHeightMm,
    slopeDropMm,
    offsetXMm,
    offsetZMm,
  };
}

// ---------------------------------------------------------------------------
// Pure Wiring Graph Helpers (Direct pinMap + Arbitrary Point-to-Point Wires)
// ---------------------------------------------------------------------------

export function areWireEndpointsEqual(a: WireEndpointRef, b: WireEndpointRef): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'esp32' && b.kind === 'esp32') {
    return a.pinLabel === b.pinLabel;
  }
  if (a.kind === 'comp' && b.kind === 'comp') {
    return a.compId === b.compId && a.pinKey === b.pinKey;
  }
  return false;
}

export function connectComponentWire(
  components: PlacedComponent[],
  compId: string,
  pinKey: string,
  esp32PinLabel: string,
): PlacedComponent[] {
  return components.map((c) =>
    c.id === compId ? { ...c, pinMap: { ...c.pinMap, [pinKey]: esp32PinLabel } } : c,
  );
}

export function disconnectComponentWire(
  components: PlacedComponent[],
  compId: string,
  pinKey: string,
): PlacedComponent[] {
  return components.map((c) => {
    if (c.id !== compId) return c;
    const nextPinMap = { ...c.pinMap };
    delete nextPinMap[pinKey];
    return { ...c, pinMap: nextPinMap };
  });
}

export function reconnectWireEndpoint(
  components: PlacedComponent[],
  sourceWire: { compId: string; pinKey: string },
  draggedEnd: 'esp32' | 'comp',
  target: WireEndpointRef,
): PlacedComponent[] {
  const srcComp = components.find((c) => c.id === sourceWire.compId);
  const existingEspPin = srcComp?.pinMap[sourceWire.pinKey];
  if (!srcComp || !existingEspPin) return components;

  if (draggedEnd === 'esp32' && target.kind === 'esp32') {
    return connectComponentWire(components, sourceWire.compId, sourceWire.pinKey, target.pinLabel);
  }

  if (draggedEnd === 'comp' && target.kind === 'comp') {
    if (target.compId === sourceWire.compId && target.pinKey === sourceWire.pinKey) {
      return components;
    }
    const detached = disconnectComponentWire(components, sourceWire.compId, sourceWire.pinKey);
    return connectComponentWire(detached, target.compId, target.pinKey, existingEspPin);
  }

  return components;
}

export function connectAnyWire(
  components: PlacedComponent[],
  extraWires: WireConnection[],
  from: WireEndpointRef,
  to: WireEndpointRef,
  color?: string,
): { components: PlacedComponent[]; extraWires: WireConnection[]; createdExtraWireId?: string } {
  if (areWireEndpointsEqual(from, to)) {
    return { components, extraWires };
  }

  const fromComp = from.kind === 'comp' ? components.find((c) => c.id === from.compId) : undefined;
  const toComp = to.kind === 'comp' ? components.find((c) => c.id === to.compId) : undefined;

  // Store direct ESP32 <-> non-breadboard component single-pin connections in comp.pinMap when free/matching;
  // if that pin already has a different wire attached, branch cleanly via extraWires instead of deleting the existing wire.
  if (from.kind === 'esp32' && to.kind === 'comp' && toComp && toComp.type !== 'breadboard') {
    const cur = toComp.pinMap[to.pinKey];
    if (!cur || cur === from.pinLabel) {
      return {
        components: connectComponentWire(components, to.compId, to.pinKey, from.pinLabel),
        extraWires,
      };
    }
  }
  if (to.kind === 'esp32' && from.kind === 'comp' && fromComp && fromComp.type !== 'breadboard') {
    const cur = fromComp.pinMap[from.pinKey];
    if (!cur || cur === to.pinLabel) {
      return {
        components: connectComponentWire(components, from.compId, from.pinKey, to.pinLabel),
        extraWires,
      };
    }
  }

  // Otherwise store as a general point-to-point WireConnection (supports Breadboard, comp-to-comp, etc.)
  const dup = extraWires.find(
    (w) =>
      (areWireEndpointsEqual(w.from, from) && areWireEndpointsEqual(w.to, to)) ||
      (areWireEndpointsEqual(w.from, to) && areWireEndpointsEqual(w.to, from)),
  );
  if (dup) {
    return { components, extraWires, createdExtraWireId: dup.id };
  }

  const id = `wire-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  return {
    components,
    extraWires: [...extraWires, { id, from, to, color }],
    createdExtraWireId: id,
  };
}

export function disconnectExtraWire(
  extraWires: WireConnection[],
  wireId: string,
): WireConnection[] {
  return extraWires.filter((w) => w.id !== wireId);
}

export function reconnectExtraWireEndpoint(
  extraWires: WireConnection[],
  wireId: string,
  draggedEnd: 'from' | 'to',
  target: WireEndpointRef,
): WireConnection[] {
  return extraWires.map((w) => {
    if (w.id !== wireId) return w;
    const anchor = draggedEnd === 'from' ? w.to : w.from;
    if (areWireEndpointsEqual(anchor, target)) return w;
    return draggedEnd === 'from' ? { ...w, from: target } : { ...w, to: target };
  });
}

/**
 * Resolves the effective ESP32 GPIO number for a component pin, traversing both
 * direct `pinMap` entries and Breadboard/point-to-point `extraWires` netlists.
 */
export function resolveEffectiveGpio(
  compId: string,
  pinKey: string,
  components: PlacedComponent[],
  extraWires: WireConnection[] = [],
): number | null {
  const comp = components.find((c) => c.id === compId);
  if (!comp) return null;

  const direct = extractGpioNumber(comp.pinMap[pinKey]);
  if (direct !== null) return direct;

  if (extraWires.length === 0) return null;

  // BFS across extraWires + breadboard shared electrical tie-strips
  const epKey = (ep: WireEndpointRef) =>
    ep.kind === 'esp32' ? `esp:${ep.pinLabel}` : `comp:${ep.compId}:${ep.pinKey}`;

  const busMap = new Map<string, WireEndpointRef[]>();
  for (const c of components) {
    if (c.type !== 'breadboard') continue;
    for (const p of COMPONENT_CATALOG.breadboard.pins) {
      if (!p.busGroup) continue;
      const bId = `${c.id}:${p.busGroup}`;
      const arr = busMap.get(bId) ?? [];
      arr.push({ kind: 'comp', compId: c.id, pinKey: p.key });
      busMap.set(bId, arr);
    }
  }

  const queue: WireEndpointRef[] = [{ kind: 'comp', compId, pinKey }];
  const visited = new Set<string>([epKey(queue[0])]);

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.kind === 'esp32') {
      const g = extractGpioNumber(cur.pinLabel);
      if (g !== null) return g;
      continue;
    }

    const curComp = components.find((c) => c.id === cur.compId);
    if (curComp) {
      const mapped = extractGpioNumber(curComp.pinMap[cur.pinKey]);
      if (mapped !== null) return mapped;

      if (curComp.type === 'breadboard') {
        const sockDef = findBreadboardSocket(cur.pinKey);
        if (sockDef?.busGroup) {
          for (const sibling of busMap.get(`${curComp.id}:${sockDef.busGroup}`) ?? []) {
            const k = epKey(sibling);
            if (!visited.has(k)) {
              visited.add(k);
              queue.push(sibling);
            }
          }
        }
      }
    }

    for (const w of extraWires) {
      let next: WireEndpointRef | null = null;
      if (areWireEndpointsEqual(w.from, cur)) next = w.to;
      else if (areWireEndpointsEqual(w.to, cur)) next = w.from;
      if (next) {
        const k = epKey(next);
        if (!visited.has(k)) {
          visited.add(k);
          queue.push(next);
        }
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// 3D Spatial Sensor Coupling (Ultrasonic / Radar / PIR <-> Placed 3D Props)
// ---------------------------------------------------------------------------

export interface SpatialSensorReading {
  hasProps: boolean;
  ultrasonicCm: number | null;
  ultrasonicTargetLabel: string | null;
  radarDetected: boolean;
  radarTargetLabel: string | null;
  pirDetected: boolean;
}

/**
 * Computes real 3D proximity/cone readings between placed distance/motion sensors
 * (HC-SR04 Ultrasonic, 24GHz Radar, PIR) and draggable 3D test props
 * (prop_box, prop_car, prop_water_tank) on the workbench.
 */
export function compute3DSpatialSensorReadings(
  components: PlacedComponent[],
  waterLevelPct = 25,
): SpatialSensorReading {
  const props = components.filter((c) => isPropComponent(c.type));
  if (props.length === 0) {
    return {
      hasProps: false,
      ultrasonicCm: null,
      ultrasonicTargetLabel: null,
      radarDetected: false,
      radarTargetLabel: null,
      pirDetected: false,
    };
  }

  let bestUltraCm: number | null = null;
  let bestUltraLabel: string | null = null;
  let radarDetected = false;
  let radarTargetLabel: string | null = null;
  let pirDetected = false;
  const clampedWaterPct = Math.max(0, Math.min(100, waterLevelPct));

  const evalSensorVsProps = (
    sensor: PlacedComponent,
    maxRangeMm: number,
    minConeDot: number,
  ): { edgeDistMm: number; label: string; propType: PlacedComponent['type'] } | null => {
    const rotX = getEffectiveRotXDeg(sensor);
    const rotZ = getEffectiveRotZDeg(sensor);
    const n = getRotatedUpNormal(rotX, sensor.rotationDeg, rotZ);
    const horizLen = Math.hypot(n.x, n.z);
    const isDirectional = horizLen > 0.25;
    const fwdX = isDirectional ? n.x / horizLen : 0;
    const fwdZ = isDirectional ? n.z / horizLen : 1;
    const sFp = getComponentFootprint(sensor);
    const sRadius = Math.max(sFp.halfW, sFp.halfL) * 0.65;

    let closest: { edgeDistMm: number; label: string; propType: PlacedComponent['type'] } | null = null;
    for (const prop of props) {
      const dx = prop.xMm - sensor.xMm;
      const dz = prop.zMm - sensor.zMm;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.001) continue;
      const pFp = getComponentFootprint(prop);
      const pRadius = Math.max(pFp.halfW, pFp.halfL) * 0.85;
      const edgeDist = Math.max(0, dist - sRadius - pRadius);
      if (edgeDist > maxRangeMm) continue;

      if (isDirectional) {
        const dot = (dx * fwdX + dz * fwdZ) / dist;
        if (dot < minConeDot) continue;
      } else {
        // Flat sensor still detects nearby props in a shorter omni radius
        if (edgeDist > maxRangeMm * 0.55) continue;
      }

      if (!closest || edgeDist < closest.edgeDistMm) {
        closest = { edgeDistMm: edgeDist, label: prop.label, propType: prop.type };
      }
    }
    return closest;
  };

  for (const comp of components) {
    if (comp.type === 'hcsr04') {
      const hit = evalSensorVsProps(comp, 180, 0.42);
      if (hit) {
        // Map workbench mm -> realistic cm test reading; for prop_water_tank add live meniscus depth
        const baseGapCm = Math.round(hit.edgeDistMm * 0.5);
        const cm =
          hit.propType === 'prop_water_tank'
            ? Math.max(2, Math.min(200, baseGapCm + Math.round(3 + (1 - clampedWaterPct / 100) * 26)))
            : Math.max(2, Math.min(200, baseGapCm));
        if (bestUltraCm === null || cm < bestUltraCm) {
          bestUltraCm = cm;
          bestUltraLabel = hit.label;
        }
      }
    } else if (comp.type === 'radar') {
      const hit = evalSensorVsProps(comp, 130, 0.25);
      if (hit) {
        radarDetected = true;
        radarTargetLabel = hit.label;
      }
    } else if (comp.type === 'pir') {
      const hit = evalSensorVsProps(comp, 110, 0.2);
      if (hit) {
        pirDetected = true;
      }
    }
  }

  return {
    hasProps: true,
    ultrasonicCm: bestUltraCm,
    ultrasonicTargetLabel: bestUltraLabel,
    radarDetected,
    radarTargetLabel,
    pirDetected,
  };
}
