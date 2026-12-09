import {
  COMPONENT_CATALOG,
  ESP32_BOARD_DIMS,
  getComponentFootprintMm,
} from './esp32Pinout';
import { buildCircuitNetlist, getConnectedEsp32Gpio } from './circuitNetlist';
import {
  buildHardwareItemPoseFromBoard,
  buildHardwareItemPoseFromComponent,
  hasDownwardMalePins,
  hasUpwardFemaleSockets,
  transformHardwareToWorld,
} from './pinMatingPhysics';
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
  /** Bottom elevation in mm above workbench floor (yMm). */
  minY?: number;
  /** Top elevation in mm above workbench floor (minY + totalHeightMm). */
  maxY?: number;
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
  const minY = Math.max(0, boardPose.yMm ?? 0);
  const maxY = minY + metrics.totalHeightMm;
  return {
    id: '__esp32__',
    xMm: boardPose.xMm,
    zMm: boardPose.zMm,
    halfW: metrics.halfW,
    halfL: metrics.halfL,
    heightMm: maxY,
    minY,
    maxY,
  };
}

export function getComponentFootprint(comp: PlacedComponent): Footprint2D {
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
  const minY = Math.max(0, comp.yMm ?? 0);
  const maxY = minY + metrics.totalHeightMm;
  return {
    id: comp.id,
    xMm: comp.xMm,
    zMm: comp.zMm,
    halfW: metrics.halfW,
    halfL: metrics.halfL,
    heightMm: maxY,
    minY,
    maxY,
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
  a: { xMm: number; zMm: number; halfW: number; halfL: number; minY?: number; maxY?: number },
  b: { xMm: number; zMm: number; halfW: number; halfL: number; minY?: number; maxY?: number },
  gapMm = 1.5,
): boolean {
  // True 3D vertical separation: if one object floats cleanly above the other, they NEVER collide in XZ!
  if (
    typeof a.minY === 'number' &&
    typeof a.maxY === 'number' &&
    typeof b.minY === 'number' &&
    typeof b.maxY === 'number'
  ) {
    if (a.maxY <= b.minY + 0.25 || b.maxY <= a.minY + 0.25) {
      return false;
    }
  }
  const reqX = a.halfW + b.halfW + gapMm;
  const reqZ = a.halfL + b.halfL + gapMm;
  return Math.abs(a.xMm - b.xMm) < reqX && Math.abs(a.zMm - b.zMm) < reqZ;
}

export function computeScrewBossCenter(
  innerW: number,
  innerL: number,
  innerCornerR: number,
  innerChamferInset: number,
  shapeProfile: EnclosureConfig['shapeProfile'],
  bossRadius = 3.2,
): { bossCenterX: number; bossCenterZ: number } {
  const flatX = Math.max(0, innerW / 2 - bossRadius + 0.5);
  const flatZ = Math.max(0, innerL / 2 - bossRadius + 0.5);
  if (innerCornerR <= 0.2) {
    return { bossCenterX: flatX, bossCenterZ: flatZ };
  }
  const coreX = Math.max(0, innerW / 2 - innerCornerR);
  const coreZ = Math.max(0, innerL / 2 - innerCornerR);
  if (shapeProfile === 'chamfered_oct') {
    const d = Math.max(0, (innerChamferInset - (bossRadius - 0.35) * Math.SQRT2) / 2);
    return {
      bossCenterX: Math.min(flatX, coreX + d),
      bossCenterZ: Math.min(flatZ, coreZ + d),
    };
  }
  // Rounded rectangle or pill/stadium: seat boss cleanly inside the inner corner arc at 45°
  const d = Math.max(0, innerCornerR - bossRadius + 0.35) * Math.SQRT1_2;
  return {
    bossCenterX: Math.min(flatX, coreX + d),
    bossCenterZ: Math.min(flatZ, coreZ + d),
  };
}

function getEnclosureScrewBossObstacles(cfg: EnclosureConfig): Footprint2D[] {
  if (cfg.style !== 'screw_lid') return [];
  const bossRadius = 3.4;
  const { innerCornerR, innerChamferInset } = computeEnclosureCornerRadius(cfg);
  const { bossCenterX, bossCenterZ } = computeScrewBossCenter(
    cfg.innerWidthMm,
    cfg.innerLengthMm,
    innerCornerR,
    innerChamferInset,
    cfg.shapeProfile,
    3.2,
  );
  const list: Footprint2D[] = [];
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      list.push({
        id: `__boss_${sx}_${sz}`,
        xMm: cfg.offsetXMm + sx * bossCenterX,
        zMm: cfg.offsetZMm + sz * bossCenterZ,
        halfW: bossRadius,
        halfL: bossRadius,
        heightMm: cfg.innerHeightMm,
        minY: 0,
        maxY: cfg.innerHeightMm,
      });
    }
  }
  return list;
}

export function computeEnclosureCornerRadius(
  cfg: Pick<
    EnclosureConfig,
    'shapeProfile' | 'cornerRadiusMm' | 'innerWidthMm' | 'innerLengthMm' | 'wallThicknessMm'
  >,
): { outerCornerR: number; innerCornerR: number; innerChamferInset: number } {
  const w = Math.max(1.2, cfg.wallThicknessMm);
  const outerW = Math.max(34, cfg.innerWidthMm) + w * 2;
  const outerL = Math.max(50, cfg.innerLengthMm) + w * 2;
  let outerCornerR: number;
  if (cfg.shapeProfile === 'pill_stadium') {
    outerCornerR = Math.max(w + 0.5, Math.min(outerW, outerL) * 0.42);
  } else if (cfg.shapeProfile === 'chamfered_oct') {
    const cap = Math.max(w + 0.5, Math.min(outerW, outerL) * 0.35);
    outerCornerR = Math.max(w + 0.5, Math.min(cfg.cornerRadiusMm, cap));
  } else {
    const cap = Math.max(w + 0.5, Math.min(outerW, outerL) * 0.42);
    outerCornerR = Math.max(w + 0.5, Math.min(cfg.cornerRadiusMm, cap));
  }
  const innerCornerR = Math.max(0, outerCornerR - w);
  const innerChamferInset = Math.max(0.1, outerCornerR - w * Math.SQRT2);
  return { outerCornerR, innerCornerR, innerChamferInset };
}

export function getEnclosureLipInsetMm(
  cfg: Pick<EnclosureConfig, 'style' | 'lidStyle' | 'toleranceMm'>,
): number {
  const hasLip =
    cfg.style !== 'open_frame' &&
    cfg.style !== 'screw_lid' &&
    cfg.style !== 'sloped_console' &&
    cfg.lidStyle !== 'none';
  if (!hasLip) return 0;
  return 1.6 + Math.max(0.1, cfg.toleranceMm ?? 0.25);
}

export function isPointInsideInnerProfile(
  lx: number,
  lz: number,
  innerW: number,
  innerL: number,
  innerCornerR: number,
  shapeProfile: EnclosureConfig['shapeProfile'],
  style: EnclosureConfig['style'],
  marginMm: number,
  innerChamferInset?: number,
): boolean {
  const halfW = innerW / 2 - marginMm;
  const halfL = innerL / 2 - marginMm;
  const ax = Math.abs(lx);
  const az = Math.abs(lz);
  if (ax > halfW + 1e-4 || az > halfL + 1e-4) return false;

  if (style === 'screw_lid') {
    const bossRadius = 3.2;
    const { bossCenterX, bossCenterZ } = computeScrewBossCenter(
      innerW,
      innerL,
      innerCornerR,
      innerChamferInset ?? innerCornerR,
      shapeProfile,
      bossRadius,
    );
    const clearBossR = bossRadius + Math.max(0.35, marginMm * 0.45);
    if (ax >= bossCenterX && az >= bossCenterZ) return false;
    const bdx = ax - bossCenterX;
    const bdz = az - bossCenterZ;
    if (bdx * bdx + bdz * bdz < clearBossR * clearBossR) return false;
    // Also disallow tucking into the tiny unreachable pocket between boss and wall
    if (ax > bossCenterX - clearBossR && az > bossCenterZ - clearBossR) {
      if (ax > bossCenterX - 0.2 || az > bossCenterZ - 0.2) return false;
    }
  }

  if (innerCornerR <= 0.2) return true;
  const coreX = innerW / 2 - innerCornerR;
  const coreZ = innerL / 2 - innerCornerR;
  if (ax <= coreX || az <= coreZ) return true;

  const dx = ax - coreX;
  const dz = az - coreZ;
  if (shapeProfile === 'chamfered_oct') {
    const inset = innerChamferInset ?? innerCornerR;
    const clearChamfer = inset - marginMm * Math.SQRT2;
    if (clearChamfer <= 0) return false;
    return dx + dz <= clearChamfer + 1e-4;
  }
  const clearR = innerCornerR - marginMm;
  if (clearR <= 0) return false;
  return dx * dx + dz * dz <= clearR * clearR + 1e-4;
}

export function clampInsideEnclosure(
  xMm: number,
  zMm: number,
  halfW: number,
  halfL: number,
  cfg: EnclosureConfig,
  wallMarginMm = 2.0,
  smooth = false,
): { xMm: number; zMm: number } {
  const lipInset = getEnclosureLipInsetMm(cfg);
  const effMargin = wallMarginMm + lipInset;
  const maxDx = Math.max(0, cfg.innerWidthMm / 2 - halfW - effMargin);
  const maxDz = Math.max(0, cfg.innerLengthMm / 2 - halfL - effMargin);
  let lx = Math.max(-maxDx, Math.min(maxDx, xMm - cfg.offsetXMm));
  let lz = Math.max(-maxDz, Math.min(maxDz, zMm - cfg.offsetZMm));

  // Push inward away from rounded/chamfered/pill corners & corner screw bosses if any corner hits
  const { innerCornerR, innerChamferInset } = computeEnclosureCornerRadius(cfg);
  const cornerCheck = (cx: number, cz: number) =>
    isPointInsideInnerProfile(
      Math.abs(cx) + halfW,
      Math.abs(cz) + halfL,
      cfg.innerWidthMm,
      cfg.innerLengthMm,
      innerCornerR,
      cfg.shapeProfile,
      cfg.style,
      effMargin,
      innerChamferInset,
    );

  if (!cornerCheck(lx, lz)) {
    const stepSize = smooth ? 0.5 : 1.0;
    const maxSteps = smooth ? 48 : 24;
    for (let step = 0; step < maxSteps; step++) {
      const shrinkX = Math.max(0, Math.abs(lx) - stepSize) * Math.sign(lx);
      const shrinkZ = Math.max(0, Math.abs(lz) - stepSize) * Math.sign(lz);
      if (cornerCheck(shrinkX, lz)) {
        lx = shrinkX;
        break;
      }
      if (cornerCheck(lx, shrinkZ)) {
        lz = shrinkZ;
        break;
      }
      lx = shrinkX;
      lz = shrinkZ;
      if (cornerCheck(lx, lz)) break;
    }
  }

  return {
    xMm: smooth ? Math.round((cfg.offsetXMm + lx) * 10) / 10 : Math.round(cfg.offsetXMm + lx),
    zMm: smooth ? Math.round((cfg.offsetZMm + lz) * 10) / 10 : Math.round(cfg.offsetZMm + lz),
  };
}

/**
 * Resolves a target (x, z) pose for either the ESP32 board or a component in true 3D space:
 * - Objects floating cleanly above obstacles (`minY >= obstacle.maxY`) glide freely overhead without false 2D walls.
 * - Inverted male-pin boards/components over female-socket targets (Breadboard / Arduino female headers) use
 *   solid-body clearance so pins can pass cleanly into sockets while solid housings still collide realistically!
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
  smooth?: boolean;
  /** Optional explicit elevation override (mm). Auto-derived from boardPose/components when omitted. */
  movingYMm?: number;
  /** Optional explicit rotated height override (mm). Auto-derived from boardPose/components when omitted. */
  movingHeightMm?: number;
  /** Optional live moving component snapshot (for in-flight rotation/elevation drags). */
  movingComp?: PlacedComponent;
}): { xMm: number; zMm: number; collided: boolean } {
  const gap = opts.gapMm ?? 1.5;
  const smooth = Boolean(opts.smooth);
  const quantize = (v: number) => (smooth ? Math.round(v * 10) / 10 : Math.round(v));

  // Derive true 3D vertical interval [movingMinY, movingMaxY] and physical profile for the moving object
  let movingMinY = 0;
  let movingMaxY = 14;
  let movingHardwarePose =
    opts.movingId === '__esp32__'
      ? buildHardwareItemPoseFromBoard({
          ...opts.boardPose,
          yMm: opts.movingYMm ?? opts.boardPose.yMm ?? 0,
        })
      : (() => {
          const comp =
            opts.movingComp ?? opts.components.find((c) => c.id === opts.movingId);
          return comp
            ? buildHardwareItemPoseFromComponent({
                ...comp,
                yMm: opts.movingYMm ?? comp.yMm ?? 0,
              })
            : null;
        })();

  if (opts.movingId === '__esp32__') {
    const fp = getEsp32Footprint({
      ...opts.boardPose,
      yMm: opts.movingYMm ?? opts.boardPose.yMm ?? 0,
    });
    movingMinY = fp.minY ?? 0;
    movingMaxY =
      typeof opts.movingHeightMm === 'number'
        ? movingMinY + opts.movingHeightMm
        : (fp.maxY ?? fp.heightMm);
  } else {
    const comp = opts.movingComp ?? opts.components.find((c) => c.id === opts.movingId);
    if (comp) {
      const fp = getComponentFootprint({
        ...comp,
        yMm: opts.movingYMm ?? comp.yMm ?? 0,
      });
      movingMinY = fp.minY ?? 0;
      movingMaxY =
        typeof opts.movingHeightMm === 'number'
          ? movingMinY + opts.movingHeightMm
          : (fp.maxY ?? fp.heightMm);
    } else if (typeof opts.movingYMm === 'number') {
      movingMinY = Math.max(0, opts.movingYMm);
      movingMaxY = movingMinY + (opts.movingHeightMm ?? 12);
    }
  }

  // Build world physical state for accurate solid-body vs male-pin clearance
  const movingWorldAt = (cx: number, cz: number) =>
    movingHardwarePose
      ? transformHardwareToWorld({ ...movingHardwarePose, xMm: cx, zMm: cz })
      : null;

  const movingSample = movingWorldAt(opts.targetX, opts.targetZ);
  const movingHasDownMale = movingSample ? hasDownwardMalePins(movingSample) : false;

  // Map obstacles to both Footprint2D and optional world physical state (for female-socket targets)
  const rawObstacles = collectObstacleFootprints(
    opts.movingId,
    opts.boardPose,
    opts.boardPresent,
    opts.components,
  );
  if (opts.enclosureConfig) {
    rawObstacles.push(...getEnclosureScrewBossObstacles(opts.enclosureConfig));
  }

  const obstacleWorldMap = new Map<string, ReturnType<typeof transformHardwareToWorld>>();
  if (movingHasDownMale) {
    for (const c of opts.components) {
      if (c.id === opts.movingId) continue;
      obstacleWorldMap.set(c.id, transformHardwareToWorld(buildHardwareItemPoseFromComponent(c)));
    }
    if (opts.boardPresent && opts.movingId !== '__esp32__') {
      obstacleWorldMap.set(
        '__esp32__',
        transformHardwareToWorld(buildHardwareItemPoseFromBoard(opts.boardPose)),
      );
    }
  }

  // Filter out obstacles that are completely vertically separated from our moving item!
  // Also allow inverted male pins to enter upward female-socket targets as long as solid bodies clear vertically!
  const obstacles = rawObstacles.filter((ob) => {
    const obMinY = ob.minY ?? 0;
    const obMaxY = ob.maxY ?? ob.heightMm;
    // Standard full-box vertical clearance
    if (movingMaxY <= obMinY + 0.25 || obMaxY <= movingMinY + 0.25) {
      return false;
    }
    // Check true overall 3D bounds when flipped (e.g. ESP32 PCB+pins height is 10.2mm vs nominal 14mm box)
    if (movingSample) {
      const obWorld = obstacleWorldMap.get(ob.id);
      const obTop = obWorld ? obWorld.overallBounds.maxY : obMaxY;
      const obBot = obWorld ? obWorld.overallBounds.minY : obMinY;
      if (
        movingSample.overallBounds.maxY <= obBot + 0.25 ||
        movingSample.overallBounds.minY >= obTop - 0.25
      ) {
        return false;
      }
      // If moving has downward male pins AND obstacle has upward female sockets,
      // allow horizontal travel over/into the target whenever ALL solid body boxes clear the target top!
      if (obWorld && hasUpwardFemaleSockets(obWorld)) {
        const solidBodyClearsTarget = movingSample.bodyBounds.minY >= obWorld.bodyBounds.maxY - 0.25;
        if (solidBodyClearsTarget) {
          return false;
        }
      }
    }
    return true;
  });

  // For any remaining obstacle where moving has downward male pins and target has female sockets
  // but a partial solid sub-box is low (e.g. tall Ethernet ports on RPi or LED dome), check exact sub-box overlap!
  const overlapsAnyObstacleAt = (cx: number, cz: number): boolean => {
    for (const ob of obstacles) {
      const obWorld = obstacleWorldMap.get(ob.id);
      if (movingHasDownMale && obWorld && hasUpwardFemaleSockets(obWorld)) {
        const mw = movingWorldAt(cx, cz);
        if (mw) {
          let hitSolid = false;
          for (const mb of mw.solidBoxes) {
            for (const sb of obWorld.solidBoxes) {
              const overlapX = mb.minX < sb.maxX - 0.2 && mb.maxX > sb.minX + 0.2;
              const overlapY = mb.minY < sb.maxY - 0.2 && mb.maxY > sb.minY + 0.2;
              const overlapZ = mb.minZ < sb.maxZ - 0.2 && mb.maxZ > sb.minZ + 0.2;
              if (overlapX && overlapY && overlapZ) {
                hitSolid = true;
                break;
              }
            }
            if (hitSolid) break;
          }
          if (hitSolid) return true;
          continue;
        }
      }
      if (
        footprintsOverlap(
          {
            xMm: cx,
            zMm: cz,
            halfW: opts.halfW,
            halfL: opts.halfL,
            minY: movingMinY,
            maxY: movingMaxY,
          },
          ob,
          gap,
        )
      ) {
        return true;
      }
    }
    return false;
  };

  const clampBounds = (x: number, z: number) => {
    const cx = Math.max(-1200, Math.min(1200, quantize(x)));
    const cz = Math.max(-1200, Math.min(1200, quantize(z)));
    if (opts.enclosureConfig) {
      return clampInsideEnclosure(cx, cz, opts.halfW, opts.halfL, opts.enclosureConfig, 2.0, smooth);
    }
    return { xMm: cx, zMm: cz };
  };

  const cur = clampBounds(opts.targetX, opts.targetZ);

  const isFree = (cx: number, cz: number) => !overlapsAnyObstacleAt(cx, cz);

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
          pushX += (dx >= 0 ? 1 : -1) * (smooth ? penX + 0.1 : Math.ceil(penX));
        } else {
          pushZ += (dz >= 0 ? 1 : -1) * (smooth ? penZ + 0.1 : Math.ceil(penZ));
        }
        const bounded = clampBounds(pushX, pushZ);
        pushX = bounded.xMm;
        pushZ = bounded.zMm;
      }
    }
    if (!pushed) break;
  }

  if (isFree(pushX, pushZ)) {
    return { xMm: quantize(pushX), zMm: quantize(pushZ), collided: true };
  }

  // Spiral search around target/previous spot so rotating next to a neighbor ALWAYS finds a valid non-overlapping spot
  for (let rad = 4; rad <= 76; rad += 6) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const cand = clampBounds(cur.xMm + Math.cos(ang) * rad, cur.zMm + Math.sin(ang) * rad);
      if (isFree(cand.xMm, cand.zMm)) {
        return { ...cand, collided: true };
      }
    }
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
  cadAssetId?: string,
): { xMm: number; zMm: number } {
  const spec = COMPONENT_CATALOG[type];
  const fp = getComponentFootprintMm({ type, cadAssetId });
  const isProp = spec.category === 'prop';
  const effectiveEnc = isProp ? null : enclosureConfig;
  const halfW = fp.width / 2;
  const halfL = fp.length / 2;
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
    'style' | 'lidStyle' | 'includePcbStandoffs' | 'standoffHeightMm' | 'slopeDropMm' | 'innerLengthMm' | 'offsetZMm' | 'lipHeightMm'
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
  // Account for FULL downward hanging lid lip so tall boards/modules near walls never touch the lip
  const lidHang =
    cfg.style !== 'screw_lid' && !isSloped
      ? Math.max(1.0, cfg.lipHeightMm ?? 2.8)
      : 0;

  const hasWiredCircuit = env.items.length > 1;
  const getItemWireHeadroom = (heightMm: number): number => {
    if (!hasWiredCircuit) return 2.4;
    if (heightMm <= 26) return 13.5;
    if (heightMm <= 42) return 10.0;
    return 6.0;
  };

  let reqBackH = Math.ceil(
    env.maxHeightMm + standoffH + lidHang + getItemWireHeadroom(env.maxHeightMm),
  );
  for (const item of env.items) {
    const itemClearTop = item.heightMm + standoffH + lidHang + getItemWireHeadroom(item.heightMm);
    if (Math.ceil(itemClearTop) > reqBackH) {
      reqBackH = Math.ceil(itemClearTop);
    }
    if (drop > 0) {
      // Check both front and back Z edges of every item under the tilted roof plane
      for (const zEdge of [item.zMm - item.halfL, item.zMm + item.halfL]) {
        const zLocal = zEdge - cfg.offsetZMm;
        const t = Math.max(0, Math.min(1, (zLocal + len / 2) / len));
        const itemTop = item.heightMm + standoffH + getItemWireHeadroom(item.heightMm);
        const reqForItem = Math.ceil(itemTop + t * drop);
        if (reqForItem > reqBackH) reqBackH = reqForItem;
      }
    }
  }
  return Math.max(16, reqBackH);
}

/**
 * Computes minimum inner width/length expansion so NO hardware corner protrudes
 * through rounded corners, chamfered octagons, pill/stadium ends, lid lips, or M3 screw bosses.
 */
export function expandEnclosureForCornerClearance(
  baseWidthMm: number,
  baseLengthMm: number,
  offsetXMm: number,
  offsetZMm: number,
  cfg: Pick<
    EnclosureConfig,
    'style' | 'shapeProfile' | 'lidStyle' | 'wallThicknessMm' | 'cornerRadiusMm' | 'toleranceMm'
  >,
  env: HardwareEnvelope,
  marginMm = 2.4,
): { innerWidthMm: number; innerLengthMm: number } {
  let w = baseWidthMm;
  let l = baseLengthMm;
  if (env.empty || env.items.length === 0) return { innerWidthMm: w, innerLengthMm: l };

  const MAX_DIM = 300;
  const lipInset = getEnclosureLipInsetMm(cfg);
  const effMargin = marginMm + lipInset;

  for (let pass = 0; pass < 48; pass++) {
    const { innerCornerR, innerChamferInset } = computeEnclosureCornerRadius({
      ...cfg,
      innerWidthMm: w,
      innerLengthMm: l,
    });
    let worstOverflowW = 0;
    let worstOverflowL = 0;

    for (const item of env.items) {
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const px = item.xMm + sx * item.halfW - offsetXMm;
          const pz = item.zMm + sz * item.halfL - offsetZMm;
          if (
            isPointInsideInnerProfile(
              px,
              pz,
              w,
              l,
              innerCornerR,
              cfg.shapeProfile,
              cfg.style,
              effMargin,
              innerChamferInset,
            )
          ) {
            continue;
          }
          const ax = Math.abs(px);
          const az = Math.abs(pz);
          const reqHalfWFromFlat = ax + effMargin;
          const reqHalfLFromFlat = az + effMargin;
          if (reqHalfWFromFlat > w / 2) {
            worstOverflowW = Math.max(worstOverflowW, Math.ceil((reqHalfWFromFlat - w / 2) * 2));
          }
          if (reqHalfLFromFlat > l / 2) {
            worstOverflowL = Math.max(worstOverflowL, Math.ceil((reqHalfLFromFlat - l / 2) * 2));
          }
          if (cfg.style === 'screw_lid') {
            const bossRadius = 3.2;
            const { bossCenterX, bossCenterZ } = computeScrewBossCenter(
              w,
              l,
              innerCornerR,
              innerChamferInset,
              cfg.shapeProfile,
              bossRadius,
            );
            const clearBossR = bossRadius + Math.max(0.35, effMargin * 0.45);
            const overBossX = ax - (bossCenterX - clearBossR);
            const overBossZ = az - (bossCenterZ - clearBossR);
            if (overBossX > 0 && overBossZ > 0) {
              if (overBossX <= overBossZ) {
                worstOverflowW = Math.max(worstOverflowW, Math.ceil(overBossX * 2));
              } else {
                worstOverflowL = Math.max(worstOverflowL, Math.ceil(overBossZ * 2));
              }
            }
          }
          if (innerCornerR > 0.2) {
            const coreX = w / 2 - innerCornerR;
            const coreZ = l / 2 - innerCornerR;
            if (ax > coreX && az > coreZ) {
              const dx = ax - coreX;
              const dz = az - coreZ;
              const err =
                cfg.shapeProfile === 'chamfered_oct'
                  ? dx + dz - Math.max(0.2, innerChamferInset - effMargin * Math.SQRT2)
                  : Math.hypot(dx, dz) - Math.max(0.2, innerCornerR - effMargin);
              if (err > 0) {
                // For pill_stadium, outerCornerR tracks min(outerW, outerL), so expanding the LONG axis
                // moves corners strictly away from the semicircular ends without enlarging cornerR!
                if (cfg.shapeProfile === 'pill_stadium') {
                  if (w >= l) {
                    worstOverflowW = Math.max(worstOverflowW, Math.ceil(err * 2 + 2));
                  } else {
                    worstOverflowL = Math.max(worstOverflowL, Math.ceil(err * 2 + 2));
                  }
                } else {
                  worstOverflowW = Math.max(worstOverflowW, Math.ceil(err * 2));
                  worstOverflowL = Math.max(worstOverflowL, Math.ceil(err * 2));
                }
              }
            }
          }
        }
      }
    }

    if (worstOverflowW <= 0 && worstOverflowL <= 0) break;
    const prevW = w;
    const prevL = l;
    w = Math.min(MAX_DIM, w + (worstOverflowW > 0 ? Math.min(10, worstOverflowW) : 0));
    l = Math.min(MAX_DIM, l + (worstOverflowL > 0 ? Math.min(10, worstOverflowL) : 0));
    if (w === prevW && l === prevL) break;
  }

  return { innerWidthMm: Math.round(w), innerLengthMm: Math.round(l) };
}

/**
 * Clamps enclosure inner dimensions & center offsets so the case cannot be shrunk
 * or shifted to overlap/penetrate enclosed boards, components, rounded/pill corners, corner bosses, or sloped lids.
 */
export function clampEnclosureConfigToHardware(
  candidate: EnclosureConfig,
  boardPose: BoardPose,
  boardPresent: boolean,
  components: PlacedComponent[],
): EnclosureConfig {
  const MAX_DIM = 300;
  const lipInset = getEnclosureLipInsetMm(candidate);
  const baseSideClearance =
    candidate.style === 'screw_lid' ? 5.6 : 2.5 + lipInset;
  const env = getRequiredHardwareEnvelope(
    boardPose,
    boardPresent,
    components,
    baseSideClearance,
  );

  let innerWidthMm = Math.max(
    36,
    env.empty ? 36 : env.minInnerWidthMm,
    Math.min(MAX_DIM, Math.round(candidate.innerWidthMm)),
  );
  let innerLengthMm = Math.max(
    52,
    env.empty ? 52 : env.minInnerLengthMm,
    Math.min(MAX_DIM, Math.round(candidate.innerLengthMm)),
  );

  let offsetXMm = Math.max(-140, Math.min(140, Math.round(candidate.offsetXMm)));
  let offsetZMm = Math.max(-140, Math.min(140, Math.round(candidate.offsetZMm)));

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

    const expanded = expandEnclosureForCornerClearance(
      innerWidthMm,
      innerLengthMm,
      offsetXMm,
      offsetZMm,
      candidate,
      env,
      2.4,
    );
    innerWidthMm = expanded.innerWidthMm;
    innerLengthMm = expanded.innerLengthMm;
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
    Math.min(160, Math.round(candidate.innerHeightMm)),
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
  boardPresent = true,
): number | null {
  const netlist = buildCircuitNetlist(boardPresent, components, extraWires);
  return getConnectedEsp32Gpio(netlist, compId, pinKey);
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

  const getPoseMetrics = (c: PlacedComponent) => {
    const fp = getComponentFootprintMm(c);
    const rotX = getEffectiveRotXDeg(c);
    const rotZ = getEffectiveRotZDeg(c);
    const n = getRotatedUpNormal(rotX, c.rotationDeg, rotZ);
    const metrics = get3DRotatedBoxMetrics(
      fp.width,
      fp.height,
      fp.length,
      rotX,
      c.rotationDeg,
      rotZ,
    );
    const floorY = metrics.groundLiftY + Math.max(0, c.yMm ?? 0);
    return { rotX, rotZ, n, metrics, floorY };
  };

  // True 3D ray-to-water-meniscus cast for overhead/angled HC-SR04 aimed into an upright prop_water_tank
  const evalUltrasonicTankMeniscus = (
    sensor: PlacedComponent,
  ): { cm: number; label: string } | null => {
    const { n, floorY } = getPoseMetrics(sensor);
    if (n.y >= -0.18) return null; // Must be aimed downward toward water surface
    const ox = sensor.xMm + 12.0 * n.x;
    const oy = floorY + 12.0 * n.y;
    const oz = sensor.zMm + 12.0 * n.z;

    let best: { cm: number; label: string } | null = null;
    for (const prop of props) {
      if (prop.type !== 'prop_water_tank') continue;
      const tankPose = getPoseMetrics(prop);
      if (tankPose.n.y < 0.7) continue; // Tank must be upright
      const waterY = tankPose.floorY + 2.9 + (clampedWaterPct / 100) * 28.5;
      if (oy <= waterY) continue;
      const t = (waterY - oy) / n.y;
      if (t <= 0 || t > 260) continue;

      const hx = ox + t * n.x;
      const hz = oz + t * n.z;
      const yawRad = (-prop.rotationDeg * Math.PI) / 180;
      const dx = hx - prop.xMm;
      const dz = hz - prop.zMm;
      const localX = dx * Math.cos(yawRad) - dz * Math.sin(yawRad);
      const localZ = dx * Math.sin(yawRad) + dz * Math.cos(yawRad);

      // Inside 33.2 x 33.2 mm open tank interior
      if (Math.abs(localX) <= 16.6 && Math.abs(localZ) <= 16.6) {
        const cm = Math.max(2, Math.min(200, Math.round(t * 0.45)));
        if (!best || cm < best.cm) {
          best = { cm, label: prop.label };
        }
      }
    }
    return best;
  };

  const evalSensorVsProps = (
    sensor: PlacedComponent,
    maxRangeMm: number,
    minConeDot: number,
  ): { edgeDistMm: number; label: string; propType: PlacedComponent['type'] } | null => {
    const { n, floorY } = getPoseMetrics(sensor);
    const sensorFaceY = floorY + 12.0 * n.y;
    const horizLen = Math.hypot(n.x, n.z);
    const isDirectional = horizLen > 0.25;
    const fwdX = isDirectional ? n.x / horizLen : 0;
    const fwdZ = isDirectional ? n.z / horizLen : 1;
    const sFp = getComponentFootprint(sensor);
    const sRadius = Math.max(sFp.halfW, sFp.halfL) * 0.65;

    let closest: { edgeDistMm: number; label: string; propType: PlacedComponent['type'] } | null = null;
    for (const prop of props) {
      const pFp = getComponentFootprint(prop);
      const propTopY = pFp.heightMm;
      if (sensorFaceY > propTopY + 12 && n.y >= -0.05) continue;

      const dx = prop.xMm - sensor.xMm;
      const dz = prop.zMm - sensor.zMm;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.001) continue;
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
      const meniscusHit = evalUltrasonicTankMeniscus(comp);
      if (meniscusHit) {
        if (bestUltraCm === null || meniscusHit.cm < bestUltraCm) {
          bestUltraCm = meniscusHit.cm;
          bestUltraLabel = meniscusHit.label;
        }
        continue;
      }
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
