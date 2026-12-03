import { COMPONENT_CATALOG, ESP32_BOARD_DIMS } from './esp32Pinout';
import {
  BoardPose,
  ComponentType,
  EnclosureConfig,
  PlacedComponent,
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

export function getEsp32Footprint(boardPose: BoardPose): Footprint2D {
  const { halfW, halfL } = getRotatedHalfExtents(
    ESP32_BOARD_DIMS.widthMm,
    ESP32_BOARD_DIMS.lengthMm,
    boardPose.rotationDeg,
  );
  return {
    id: '__esp32__',
    xMm: boardPose.xMm,
    zMm: boardPose.zMm,
    halfW,
    halfL,
    heightMm: ESP32_BOARD_DIMS.totalHeightMm,
  };
}

export function getComponentFootprint(comp: PlacedComponent): Footprint2D {
  const spec = COMPONENT_CATALOG[comp.type];
  const { halfW, halfL } = getRotatedHalfExtents(
    spec.footprintMm.width,
    spec.footprintMm.length,
    comp.rotationDeg,
  );
  return {
    id: comp.id,
    xMm: comp.xMm,
    zMm: comp.zMm,
    halfW,
    halfL,
    heightMm: spec.footprintMm.height + comp.yMm,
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
 * so it never overlaps any sibling hardware and optionally stays strictly inside the enclosure.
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

  const clampBounds = (x: number, z: number) => {
    const cx = Math.max(-110, Math.min(110, Math.round(x)));
    const cz = Math.max(-110, Math.min(110, Math.round(z)));
    if (opts.enclosureConfig) {
      return clampInsideEnclosure(cx, cz, opts.halfW, opts.halfL, opts.enclosureConfig);
    }
    return { xMm: cx, zMm: cz };
  };

  let cur = clampBounds(opts.targetX, opts.targetZ);
  let collided = false;

  const isFree = (cx: number, cz: number) =>
    !obstacles.some((ob) =>
      footprintsOverlap({ xMm: cx, zMm: cz, halfW: opts.halfW, halfL: opts.halfL }, ob, gap),
    );

  if (isFree(cur.xMm, cur.zMm)) {
    return { ...cur, collided: false };
  }

  collided = true;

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
  for (let iter = 0; iter < 4; iter++) {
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
  const halfW = spec.footprintMm.width / 2;
  const halfL = spec.footprintMm.length / 2;
  const obstacles = collectObstacleFootprints('__new__', boardPose, boardPresent, components);
  const anchorX = boardPresent ? boardPose.xMm : 0;
  const anchorZ = boardPresent ? boardPose.zMm : 0;

  const fits = (cx: number, cz: number) => {
    if (Math.abs(cx) > 105 || Math.abs(cz) > 105) return false;
    if (enclosureConfig) {
      const clamped = clampInsideEnclosure(cx, cz, halfW, halfL, enclosureConfig);
      if (clamped.xMm !== cx || clamped.zMm !== cz) return false;
    }
    return !obstacles.some((ob) =>
      footprintsOverlap({ xMm: cx, zMm: cz, halfW, halfL }, ob, 2.5),
    );
  };

  for (let radius = 34; radius <= 125; radius += 8) {
    for (let step = 0; step < 16; step++) {
      const ang = (step / 16) * Math.PI * 2 + components.length * 0.45;
      const cx = Math.round(anchorX + Math.cos(ang) * radius);
      const cz = Math.round(anchorZ + Math.sin(ang) * radius);
      if (fits(cx, cz)) return { xMm: cx, zMm: cz };
    }
  }

  return { xMm: Math.round(anchorX + 45), zMm: Math.round(anchorZ) };
}

/**
 * Computes the minimum bounding envelope of all hardware currently on the workbench.
 */
export function getRequiredHardwareEnvelope(
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
  clearanceMm = 2.0,
): HardwareEnvelope {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxHeightMm = 0;

  if (boardPresent) {
    const fp = getEsp32Footprint(boardPose);
    minX = Math.min(minX, fp.xMm - fp.halfW - clearanceMm);
    maxX = Math.max(maxX, fp.xMm + fp.halfW + clearanceMm);
    minZ = Math.min(minZ, fp.zMm - fp.halfL - clearanceMm);
    maxZ = Math.max(maxZ, fp.zMm + fp.halfL + clearanceMm);
    maxHeightMm = Math.max(maxHeightMm, fp.heightMm);
  }

  for (const c of components) {
    const fp = getComponentFootprint(c);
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
  };
}

/**
 * Clamps enclosure inner dimensions & center offsets so the case cannot be shrunk
 * or shifted to overlap/penetrate enclosed boards or components.
 */
export function clampEnclosureConfigToHardware(
  candidate: EnclosureConfig,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): EnclosureConfig {
  const env = getRequiredHardwareEnvelope(boardPose, boardPresent, components, 2.0);

  const standoffH = candidate.includePcbStandoffs ? candidate.standoffHeightMm : 0.5;
  const slopeExtra =
    candidate.style === 'sloped_console' ? Math.max(0, candidate.slopeDropMm) : 0;
  const requiredHeight = Math.ceil(
    env.empty ? 16 : env.maxHeightMm + standoffH + 1.5 + slopeExtra * 0.5,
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
  const innerHeightMm = Math.max(
    16,
    requiredHeight,
    Math.min(140, Math.round(candidate.innerHeightMm)),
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

  return {
    ...candidate,
    innerWidthMm,
    innerLengthMm,
    innerHeightMm,
    offsetXMm,
    offsetZMm,
  };
}

// ---------------------------------------------------------------------------
// Pure Wiring Graph Helpers
// ---------------------------------------------------------------------------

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
  target: { kind: 'esp32'; pinLabel: string } | { kind: 'comp'; compId: string; pinKey: string },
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
