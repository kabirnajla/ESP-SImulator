import * as THREE from 'three';

export const DUPONT_PLUG_H = 6.5;
export const SPLITTER_STEM_H = 6.2;
export const SPLITTER_PORT_SPACING = 2.65;
export const WIRE_RADIUS_MM = 0.56;
export const WIRE_COLLISION_MIN_DIST = 1.9;

export type WireEndPinKind =
  | 'male'
  | 'female'
  | 'alligator'
  | 'edge_pad'
  | 'screw_ferrule'
  | 'pad'
  | 'splitter_ferrule';

export function getPlugTailLength(kind: WireEndPinKind): number {
  switch (kind) {
    case 'alligator':
      return 9.4;
    case 'edge_pad':
      return 7.4;
    case 'screw_ferrule':
      return 5.6;
    case 'splitter_ferrule':
      return 4.2;
    default:
      return DUPONT_PLUG_H + 1.05;
  }
}

export interface WireObstacleBox {
  id?: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

export interface WirePolylineSample {
  id?: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  points: THREE.Vector3[];
}

export interface WireCurveWithHandles extends THREE.Curve<THREE.Vector3> {
  v0?: THREE.Vector3;
  v1?: THREE.Vector3;
  v2?: THREE.Vector3;
  v3?: THREE.Vector3;
}

export interface EndpointPortRequest {
  wireSlotId: string;
  canonicalPinKey: string;
  basePos: THREE.Vector3;
  baseNormal: THREE.Vector3;
  farPos: THREE.Vector3;
  wireColor: string;
  basePinKind: WireEndPinKind;
}

export interface ResolvedPortAssignment {
  wireSlotId: string;
  canonicalPinKey: string;
  portPos: THREE.Vector3;
  portNormal: THREE.Vector3;
  effectivePinKind: WireEndPinKind;
  hasSplitter: boolean;
}

export interface SplitterManifoldSpec {
  canonicalPinKey: string;
  basePos: THREE.Vector3;
  baseNormal: THREE.Vector3;
  basePinKind: WireEndPinKind;
  spreadAxis: THREE.Vector3;
  stemHeightMm: number;
  ports: Array<{
    wireSlotId: string;
    portPos: THREE.Vector3;
    portNormal: THREE.Vector3;
    wireColor: string;
    localOffsetMm: number;
  }>;
}

function projectPerpendicular(vec: THREE.Vector3, unitNormal: THREE.Vector3): THREE.Vector3 {
  return vec.clone().addScaledVector(unitNormal, -vec.dot(unitNormal));
}

function chooseSplitterSpreadAxis(
  basePos: THREE.Vector3,
  unitNormal: THREE.Vector3,
  farPositions: THREE.Vector3[],
): THREE.Vector3 {
  const dirs = farPositions
    .map((fp) => projectPerpendicular(fp.clone().sub(basePos), unitNormal))
    .filter((v) => v.lengthSq() > 0.01);

  if (dirs.length >= 2) {
    // Pick the pair with widest angular/spatial separation projected onto the normal plane
    let bestDiff = new THREE.Vector3();
    let bestLenSq = 0;
    for (let i = 0; i < dirs.length; i++) {
      const a = dirs[i].clone().normalize();
      for (let j = i + 1; j < dirs.length; j++) {
        const b = dirs[j].clone().normalize();
        const diff = b.sub(a);
        const lsq = diff.lengthSq();
        if (lsq > bestLenSq) {
          bestLenSq = lsq;
          bestDiff = diff;
        }
      }
    }
    if (bestLenSq > 0.01) {
      return bestDiff.normalize();
    }
    // All wires head in the same direction -> fan perpendicular to travel direction
    const avg = dirs.reduce((acc, v) => acc.add(v), new THREE.Vector3()).normalize();
    const ortho = new THREE.Vector3().crossVectors(unitNormal, avg);
    if (ortho.lengthSq() > 0.01) {
      return ortho.normalize();
    }
  }

  const refAxis =
    Math.abs(unitNormal.x) < 0.8
      ? new THREE.Vector3(1, 0, 0)
      : new THREE.Vector3(0, 0, 1);
  return projectPerpendicular(refAxis, unitNormal).normalize();
}

/**
 * Distance from point `p` to 3D segment `[a, b]` projected onto the plane perpendicular to `normal`.
 */
function distPointToSegInNormalPlane(
  p: THREE.Vector3,
  a: THREE.Vector3,
  b: THREE.Vector3,
  normal: THREE.Vector3,
): number {
  const pa = projectPerpendicular(p.clone().sub(a), normal);
  const ab = projectPerpendicular(b.clone().sub(a), normal);
  const abLenSq = ab.lengthSq();
  if (abLenSq < 1e-6) return pa.length();
  const t = Math.max(0, Math.min(1, pa.dot(ab) / abLenSq));
  return pa.sub(ab.multiplyScalar(t)).length();
}

/**
 * Minimum distance between two 3D line segments `[a0, a1]` and `[b0, b1]` in the plane perpendicular to `normal`.
 */
function distSegToSegInNormalPlane(
  a0: THREE.Vector3,
  a1: THREE.Vector3,
  b0: THREE.Vector3,
  b1: THREE.Vector3,
  normal: THREE.Vector3,
): number {
  let best = Math.min(
    distPointToSegInNormalPlane(a0, b0, b1, normal),
    distPointToSegInNormalPlane(a1, b0, b1, normal),
    distPointToSegInNormalPlane(b0, a0, a1, normal),
    distPointToSegInNormalPlane(b1, a0, a1, normal),
  );
  // Sample 5 interior points on [a0, a1] to catch crossing bars accurately
  const tmp = new THREE.Vector3();
  for (let i = 1; i <= 5; i++) {
    tmp.copy(a0).lerp(a1, i / 6);
    const d = distPointToSegInNormalPlane(tmp, b0, b1, normal);
    if (d < best) best = d;
  }
  return best;
}

/**
 * Resolves shared-pin endpoints into physical single-plug or 1-to-N DuPont Y-Splitter
 * manifold ports so multiple wires never magically bifurcate out of one housing and
 * adjacent header plugs / neighboring splitters never clip into each other.
 */
export function computeSharedPinPorts(requests: EndpointPortRequest[]): {
  resolved: Map<string, ResolvedPortAssignment>;
  splitters: SplitterManifoldSpec[];
} {
  const groups = new Map<string, EndpointPortRequest[]>();
  for (const req of requests) {
    const arr = groups.get(req.canonicalPinKey);
    if (arr) arr.push(req);
    else groups.set(req.canonicalPinKey, [req]);
  }

  const resolved = new Map<string, ResolvedPortAssignment>();
  const splitters: SplitterManifoldSpec[] = [];

  // Record every occupied pin base so multi-wire splitter bars detect & clear neighboring DuPont housings
  const allOccupiedBases: Array<{ key: string; pos: THREE.Vector3; normal: THREE.Vector3 }> = [];
  for (const [k, items] of groups.entries()) {
    allOccupiedBases.push({
      key: k,
      pos: items[0].basePos.clone(),
      normal: items[0].baseNormal.clone().normalize(),
    });
  }

  interface PlacedBarInfo {
    a: THREE.Vector3;
    b: THREE.Vector3;
    normal: THREE.Vector3;
    baseYAlongNormal: number;
    stemHeight: number;
  }
  const placedBars: PlacedBarInfo[] = [];

  for (const [canonicalPinKey, items] of groups.entries()) {
    if (items.length === 1) {
      const only = items[0];
      resolved.set(only.wireSlotId, {
        wireSlotId: only.wireSlotId,
        canonicalPinKey,
        portPos: only.basePos.clone(),
        portNormal: only.baseNormal.clone().normalize(),
        effectivePinKind: only.basePinKind,
        hasSplitter: false,
      });
      continue;
    }

    const basePos = items[0].basePos.clone();
    const baseNormal = items[0].baseNormal.clone().normalize();
    const basePinKind = items[0].basePinKind;
    let spreadAxis = chooseSplitterSpreadAxis(
      basePos,
      baseNormal,
      items.map((it) => it.farPos),
    );

    const n = items.length;
    const halfBarSpan = ((n - 1) * SPLITTER_PORT_SPACING) * 0.5 + 1.25;

    // If the orthogonal spread axis clears neighboring header pins better (e.g. fanning perpendicular to a 2.54mm pin row), prefer it
    const countNeighborHits = (axis: THREE.Vector3): number => {
      const barA = basePos.clone().addScaledVector(axis, -halfBarSpan);
      const barB = basePos.clone().addScaledVector(axis, halfBarSpan);
      let hits = 0;
      for (const other of allOccupiedBases) {
        if (other.key === canonicalPinKey) continue;
        if (other.normal.dot(baseNormal) < 0.7) continue;
        const axialDiff = Math.abs(other.pos.clone().sub(basePos).dot(baseNormal));
        if (axialDiff > DUPONT_PLUG_H + 2.5) continue;
        if (distPointToSegInNormalPlane(other.pos, barA, barB, baseNormal) < 2.65) {
          hits++;
        }
      }
      return hits;
    };

    const orthoAxis = new THREE.Vector3().crossVectors(baseNormal, spreadAxis);
    if (orthoAxis.lengthSq() > 0.01) {
      orthoAxis.normalize();
      if (countNeighborHits(orthoAxis) < countNeighborHits(spreadAxis)) {
        spreadAxis = orthoAxis;
      }
    }

    // Order ports cleanly along spreadAxis relative to opposite wire endpoints so wires never cross right at the splitter
    const ordered = [...items].sort((a, b) => {
      const pa = a.farPos.clone().sub(basePos).dot(spreadAxis);
      const pb = b.farPos.clone().sub(basePos).dot(spreadAxis);
      if (Math.abs(pa - pb) > 1e-4) return pa - pb;
      return a.wireSlotId.localeCompare(b.wireSlotId);
    });

    const barA = basePos.clone().addScaledVector(spreadAxis, -halfBarSpan);
    const barB = basePos.clone().addScaledVector(spreadAxis, halfBarSpan);

    let stemOffset = basePinKind === 'female' ? SPLITTER_STEM_H + 0.6 : SPLITTER_STEM_H;

    // 1. If the horizontal distribution bar passes over any adjacent occupied pin's DuPont housing, elevate above it!
    if (countNeighborHits(spreadAxis) > 0) {
      stemOffset = Math.max(stemOffset, DUPONT_PLUG_H + 2.6);
    }

    // 2. If another splitter manifold bar overlaps in XZ, stack cleanly on a distinct vertical tier!
    const baseProj = basePos.dot(baseNormal);
    for (let tierAttempt = 0; tierAttempt < 8; tierAttempt++) {
      let conflict = false;
      for (const pb of placedBars) {
        if (pb.normal.dot(baseNormal) < 0.7) continue;
        const distPlane = distSegToSegInNormalPlane(barA, barB, pb.a, pb.b, baseNormal);
        if (distPlane < 2.75) {
          const myBarH = baseProj + stemOffset;
          const otherBarH = pb.baseYAlongNormal + pb.stemHeight;
          if (Math.abs(myBarH - otherBarH) < 3.2) {
            stemOffset = Math.max(stemOffset + 3.4, otherBarH - baseProj + 3.4);
            conflict = true;
            break;
          }
        }
      }
      if (!conflict) break;
    }

    placedBars.push({
      a: barA,
      b: barB,
      normal: baseNormal,
      baseYAlongNormal: baseProj,
      stemHeight: stemOffset,
    });

    const ports: SplitterManifoldSpec['ports'] = [];
    for (let i = 0; i < n; i++) {
      const item = ordered[i];
      const localOffsetMm = (i - (n - 1) / 2) * SPLITTER_PORT_SPACING;
      const portPos = basePos
        .clone()
        .addScaledVector(baseNormal, stemOffset)
        .addScaledVector(spreadAxis, localOffsetMm);
      const portNormal = baseNormal.clone();

      ports.push({
        wireSlotId: item.wireSlotId,
        portPos,
        portNormal,
        wireColor: item.wireColor,
        localOffsetMm,
      });

      resolved.set(item.wireSlotId, {
        wireSlotId: item.wireSlotId,
        canonicalPinKey,
        portPos: portPos.clone(),
        portNormal: portNormal.clone(),
        effectivePinKind: 'splitter_ferrule',
        hasSplitter: true,
      });
    }

    splitters.push({
      canonicalPinKey,
      basePos,
      baseNormal,
      basePinKind,
      spreadAxis,
      stemHeightMm: Number(stemOffset.toFixed(2)),
      ports,
    });
  }

  return { resolved, splitters };
}

export function sampleWireCurvePolyline(
  curve: THREE.Curve<THREE.Vector3>,
  sampleCount = 28,
  id?: string,
): WirePolylineSample {
  const points: THREE.Vector3[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i <= sampleCount; i++) {
    const pt = curve.getPoint(i / sampleCount);
    points.push(pt);
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }

  return { id, minX, maxX, minY, maxY, minZ, maxZ, points };
}

function pointToSegmentDistSq(
  p: THREE.Vector3,
  a: THREE.Vector3,
  b: THREE.Vector3,
  outClosest?: THREE.Vector3,
): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const lenSq = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (lenSq > 1e-8) {
    t = ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / lenSq;
    t = Math.max(0, Math.min(1, t));
  }
  const cx = a.x + abx * t;
  const cy = a.y + aby * t;
  const cz = a.z + abz * t;
  if (outClosest) outClosest.set(cx, cy, cz);
  const dx = p.x - cx;
  const dy = p.y - cy;
  const dz = p.z - cz;
  return dx * dx + dy * dy + dz * dz;
}

const _wireClosestScratch = new THREE.Vector3();
const _wireUpAxis = new THREE.Vector3(0, 1, 0);

function closestDistToWirePolyline(
  pt: THREE.Vector3,
  poly: WirePolylineSample,
  outClosest: THREE.Vector3,
): number {
  const pts = poly.points;
  let bestSq = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    // Skip very ends inside another wire's plug/stem so adjacent pins on same header don't cause false alarms
    if (i === 0 || i === pts.length - 2) continue;
    const dSq = pointToSegmentDistSq(pt, pts[i], pts[i + 1], _wireClosestScratch);
    if (dSq < bestSq) {
      bestSq = dSq;
      outClosest.copy(_wireClosestScratch);
    }
  }
  return Math.sqrt(bestSq);
}

export interface WireRouteBuildOptions {
  routeMode?: 'auto' | 'direct' | 'perimeter' | 'low_profile' | 'under_pcb' | 'custom';
  customWaypoints?: Array<{ xMm: number; yMm: number; zMm: number; pinned?: boolean }>;
  targetMaxY?: number;
  minYFloorMm?: number;
  enclosureBounds?: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    maxY?: number;
  };
}

export interface WirePolylineStats {
  lengthMm: number;
  peakYmm: number;
  minBendRadiusMm: number;
}

/**
 * Computes physical curve length, peak vertical Y elevation, and minimum discrete
 * circumradius across interior segments (ignoring rigid DuPont plug housings).
 */
export function computeWirePolylineStats(
  points: THREE.Vector3[],
  curve?: THREE.Curve<THREE.Vector3>,
  startTailMm = 7.55,
  endTailMm = 7.55,
): WirePolylineStats {
  if (points.length === 0) {
    return { lengthMm: 0, peakYmm: 0, minBendRadiusMm: 999 };
  }
  let lengthMm = 0;
  let peakYmm = -Infinity;
  for (let i = 0; i < points.length; i++) {
    if (points[i].y > peakYmm) peakYmm = points[i].y;
    if (i > 0) lengthMm += points[i].distanceTo(points[i - 1]);
  }
  const bendPts = curve ? curve.getSpacedPoints(36) : points;
  const pStart = bendPts[0];
  const pEnd = bendPts[bendPts.length - 1];
  const minIdx = curve ? 4 : 2;
  const maxIdx = bendPts.length - (curve ? 5 : 3);
  let minBendRadiusMm = 999;
  const u = new THREE.Vector3();
  const v = new THREE.Vector3();
  const chord = new THREE.Vector3();
  const cross = new THREE.Vector3();
  for (let i = minIdx; i <= maxIdx; i++) {
    const pt = bendPts[i];
    if (curve) {
      if (pt.distanceTo(pStart) < startTailMm + 2.4) continue;
      if (pt.distanceTo(pEnd) < endTailMm + 2.4) continue;
    }
    u.subVectors(pt, bendPts[i - 1]);
    v.subVectors(bendPts[i + 1], pt);
    const lu = u.length();
    const lv = v.length();
    if (lu < 0.35 || lv < 0.35) continue;
    chord.subVectors(bendPts[i + 1], bendPts[i - 1]);
    const lc = chord.length();
    cross.crossVectors(u, v);
    const crossLen = cross.length();
    if (crossLen < 1e-4) continue;
    // Triangle circumradius R = (|u| * |v| * |u+v|) / (2 * |u x v|)
    const R = (lu * lv * lc) / (2 * crossLen);
    if (Number.isFinite(R) && R > 0.05 && R < minBendRadiusMm) {
      minBendRadiusMm = R;
    }
  }
  return {
    lengthMm: Number(lengthMm.toFixed(2)),
    peakYmm: Number((Number.isFinite(peakYmm) ? peakYmm : 0).toFixed(2)),
    minBendRadiusMm: Number(minBendRadiusMm.toFixed(2)),
  };
}

export function buildRoutedWireCurve(
  startWorld: THREE.Vector3,
  endWorld: THREE.Vector3,
  startNormal?: THREE.Vector3,
  endNormal?: THREE.Vector3,
  obstacles?: WireObstacleBox[],
  fastPreview = false,
  startTailMm = DUPONT_PLUG_H + 1.05,
  endTailMm = DUPONT_PLUG_H + 1.05,
  existingWires?: WirePolylineSample[],
  wireLayerIndex = 0,
  routeOptions?: WireRouteBuildOptions,
): WireCurveWithHandles {
  const nStart = (startNormal ?? _wireUpAxis).clone().normalize();
  const nEnd = (endNormal ?? _wireUpAxis).clone().normalize();
  const routeMode = routeOptions?.routeMode ?? 'auto';
  const minYFloor =
    routeOptions?.minYFloorMm ??
    (routeMode === 'under_pcb' ? -20 : routeMode === 'custom' ? 1.0 : 1.4);

  const p0 = startWorld.clone().addScaledVector(nStart, startTailMm);
  const p3 = endWorld.clone().addScaledVector(nEnd, endTailMm);
  const dist = p0.distanceTo(p3);
  const extBase =
    routeMode === 'low_profile'
      ? Math.min(7.2, Math.max(3.6, dist * 0.12))
      : routeMode === 'perimeter' || routeMode === 'under_pcb'
        ? Math.min(8.5, Math.max(4.0, dist * 0.13))
        : Math.min(13.0, Math.max(5.5, dist * 0.17));

  const p1 = p0.clone().addScaledVector(nStart, extBase);
  const p2 = p3.clone().addScaledVector(nEnd, extBase);
  if (p1.y < minYFloor - 2.5) p1.y = minYFloor - 2.5;
  if (p2.y < minYFloor - 2.5) p2.y = minYFloor - 2.5;

  const baseCurve = new THREE.CubicBezierCurve3(p0, p1, p2, p3);

  const hasCustomWaypoints =
    Array.isArray(routeOptions?.customWaypoints) && routeOptions.customWaypoints.length > 0;
  const encBounds = routeOptions?.enclosureBounds;

  let guideCurve: THREE.Curve<THREE.Vector3> = baseCurve;
  const rawUserPts: THREE.Vector3[] = [];
  if (hasCustomWaypoints) {
    for (const wp of routeOptions!.customWaypoints!) {
      rawUserPts.push(
        new THREE.Vector3(
          Number.isFinite(wp.xMm) ? wp.xMm : 0,
          Math.max(minYFloor, Number.isFinite(wp.yMm) ? wp.yMm : 3.0),
          Number.isFinite(wp.zMm) ? wp.zMm : 0,
        ),
      );
    }
    const stemDistA0 = Math.min(2.4, Math.max(1.0, dist * 0.06));
    const stemDistB0 = Math.min(4.8, Math.max(2.1, dist * 0.12));
    const guideRawPts = [
      p0,
      p0.clone().addScaledVector(nStart, stemDistA0),
      p0.clone().addScaledVector(nStart, stemDistB0),
      ...rawUserPts,
      p3.clone().addScaledVector(nEnd, stemDistB0),
      p3.clone().addScaledVector(nEnd, stemDistA0),
      p3,
    ];
    const guideDeduped: THREE.Vector3[] = [];
    for (const pt of guideRawPts) {
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.z)) continue;
      if (guideDeduped.length === 0 || pt.distanceToSquared(guideDeduped[guideDeduped.length - 1]) > 0.04) {
        guideDeduped.push(pt);
      }
    }
    if (guideDeduped.length >= 4) {
      const c = new THREE.CatmullRomCurve3(
        guideDeduped,
        false,
        'centripetal',
        0.4,
      ) as WireCurveWithHandles;
      c.v0 = p0;
      c.v1 = p1;
      c.v2 = p2;
      c.v3 = p3;
      if (fastPreview || routeMode === 'direct') {
        return c;
      }
      guideCurve = c;
    }
  }

  // Spatial AABB pre-filtering: include custom waypoints so perimeter detours check EVERY board & wire along their corridor
  const spanPad = Math.max(24, dist * 0.45);
  let segMinX = Math.min(p0.x, p3.x, p1.x, p2.x);
  let segMaxX = Math.max(p0.x, p3.x, p1.x, p2.x);
  let segMinY = Math.min(p0.y, p3.y, p1.y, p2.y);
  let segMaxY = Math.max(p0.y, p3.y, p1.y, p2.y);
  let segMinZ = Math.min(p0.z, p3.z, p1.z, p2.z);
  let segMaxZ = Math.max(p0.z, p3.z, p1.z, p2.z);
  for (const wp of rawUserPts) {
    if (wp.x < segMinX) segMinX = wp.x;
    if (wp.x > segMaxX) segMaxX = wp.x;
    if (wp.y < segMinY) segMinY = wp.y;
    if (wp.y > segMaxY) segMaxY = wp.y;
    if (wp.z < segMinZ) segMinZ = wp.z;
    if (wp.z > segMaxZ) segMaxZ = wp.z;
  }
  segMinX -= spanPad;
  segMaxX += spanPad;
  segMinY -= spanPad;
  segMaxY += spanPad + 36;
  segMinZ -= spanPad;
  segMaxZ += spanPad;

  const nearbyObstacles: WireObstacleBox[] = [];
  if (routeMode !== 'direct' && routeMode !== 'under_pcb' && obstacles && obstacles.length > 0) {
    for (let i = 0; i < obstacles.length; i++) {
      const ob = obstacles[i];
      if (
        ob.maxX < segMinX || ob.minX > segMaxX ||
        ob.maxZ < segMinZ || ob.minZ > segMaxZ ||
        ob.maxY < segMinY || ob.minY > segMaxY
      ) {
        continue;
      }
      nearbyObstacles.push(ob);
    }
  }

  const nearbyWires: WirePolylineSample[] = [];
  if (!fastPreview && routeMode !== 'direct' && existingWires && existingWires.length > 0) {
    for (let i = 0; i < existingWires.length; i++) {
      const ow = existingWires[i];
      if (
        ow.maxX < segMinX || ow.minX > segMaxX ||
        ow.maxZ < segMinZ || ow.minZ > segMaxZ ||
        ow.maxY < segMinY || ow.minY > segMaxY
      ) {
        continue;
      }
      nearbyWires.push(ow);
    }
  }

  const hasObstacles = nearbyObstacles.length > 0;
  const hasOtherWires = nearbyWires.length > 0;
  if (
    !hasCustomWaypoints &&
    (routeMode === 'direct' || (dist < 7.0 && !hasObstacles && !hasOtherWires && !encBounds))
  ) {
    return baseCurve;
  }

  const clampPointToEnclosure = (pt: THREE.Vector3) => {
    if (!encBounds) return;
    if (encBounds.minX < encBounds.maxX) {
      pt.x = Math.max(encBounds.minX, Math.min(encBounds.maxX, pt.x));
    }
    if (encBounds.minZ < encBounds.maxZ) {
      pt.z = Math.max(encBounds.minZ, Math.min(encBounds.maxZ, pt.z));
    }
    if (typeof encBounds.maxY === 'number') {
      pt.y = Math.min(encBounds.maxY, pt.y);
    }
  };

  const padXZ = 1.65;
  const padTopY = routeMode === 'low_profile' ? 1.45 : 2.1;
  const pointHitsBox = (pt: THREE.Vector3, ob: WireObstacleBox, extraMargin = 0) =>
    pt.x >= ob.minX - (padXZ + extraMargin) &&
    pt.x <= ob.maxX + (padXZ + extraMargin) &&
    pt.z >= ob.minZ - (padXZ + extraMargin) &&
    pt.z <= ob.maxZ + (padXZ + extraMargin) &&
    pt.y >= ob.minY - 0.4 &&
    pt.y <= ob.maxY + (padTopY + extraMargin);

  const pushPointOutOfBox = (pt: THREE.Vector3, ob: WireObstacleBox, liftBonus = 0) => {
    const upClear = routeMode === 'low_profile' ? 2.2 : 3.4;
    const upTargetY = ob.maxY + upClear + liftBonus;
    const upCost = Math.max(0, upTargetY - pt.y);
    const sidePad = (routeMode === 'low_profile' || routeMode === 'perimeter' ? 2.6 : 3.4) + liftBonus * 0.4;

    const candXMin = ob.minX - sidePad;
    const candXMax = ob.maxX + sidePad;
    const candZMin = ob.minZ - sidePad;
    const candZMax = ob.maxZ + sidePad;

    const sideOptions: Array<{ axis: 'x' | 'z'; val: number; dist: number; valid: boolean }> = [
      {
        axis: 'x',
        val: candXMin,
        dist: Math.abs(pt.x - candXMin),
        valid: !encBounds || candXMin >= encBounds.minX,
      },
      {
        axis: 'x',
        val: candXMax,
        dist: Math.abs(candXMax - pt.x),
        valid: !encBounds || candXMax <= encBounds.maxX,
      },
      {
        axis: 'z',
        val: candZMin,
        dist: Math.abs(pt.z - candZMin),
        valid: !encBounds || candZMin >= encBounds.minZ,
      },
      {
        axis: 'z',
        val: candZMax,
        dist: Math.abs(candZMax - pt.z),
        valid: !encBounds || candZMax <= encBounds.maxZ,
      },
    ];
    const validSides = sideOptions.filter((s) => s.valid).sort((a, b) => a.dist - b.dist);
    const bestSide = validSides[0];

    const ceilingOk =
      typeof encBounds?.maxY !== 'number' || upTargetY <= encBounds.maxY;
    const preferSideAroundBox =
      Boolean(bestSide) &&
      (routeMode === 'perimeter' ||
        routeMode === 'low_profile'
          ? bestSide.dist <= upCost * 2.4 ||
            !ceilingOk ||
            (typeof routeOptions?.targetMaxY === 'number' && upTargetY > routeOptions.targetMaxY)
          : (ob.maxY >= 24 && pt.y < ob.maxY * 0.8 && bestSide.dist <= upCost * 1.5) || !ceilingOk);

    if (preferSideAroundBox && bestSide) {
      if (bestSide.axis === 'x') pt.x = bestSide.val;
      else pt.z = bestSide.val;
    } else if (ceilingOk && (!bestSide || ob.maxY <= 42 || upCost <= bestSide.dist * 1.4)) {
      pt.y = Math.max(pt.y, upTargetY);
    } else if (bestSide) {
      if (bestSide.axis === 'x') pt.x = bestSide.val;
      else pt.z = bestSide.val;
    } else {
      pt.y = Math.max(pt.y, upTargetY);
    }
    pt.y = Math.max(minYFloor, pt.y);
    clampPointToEnclosure(pt);
  };

  // Compact collinear guard radius: protect only the rigid crimp boot exit so wire routes cleanly around nearby objects
  const stemGuardDist = Math.min(4.2, Math.max(2.2, dist * 0.1));
  const isNearStem = (pt: THREE.Vector3) =>
    pt.distanceTo(p0) < stemGuardDist || pt.distanceTo(p3) < stemGuardDist;

  const sampleCount = fastPreview ? 10 : hasCustomWaypoints ? 28 : 24;
  const interior: THREE.Vector3[] = [];
  for (let i = 1; i < sampleCount; i++) {
    const pt = guideCurve.getPoint(i / sampleCount);
    if (routeMode === 'low_profile' && typeof routeOptions?.targetMaxY === 'number') {
      const spanFrac = i / sampleCount;
      if (spanFrac > 0.18 && spanFrac < 0.82) {
        pt.y = Math.min(pt.y, Math.max(minYFloor + 1.2, routeOptions.targetMaxY));
      }
    }
    if (!isNearStem(pt)) {
      clampPointToEnclosure(pt);
    }
    interior.push(pt);
  }

  let anyHit = hasCustomWaypoints;
  if (hasObstacles) {
    const maxPasses = fastPreview ? 2 : 6;
    for (let pass = 0; pass < maxPasses; pass++) {
      let passHit = false;
      for (const pt of interior) {
        if (isNearStem(pt)) continue;
        for (const ob of nearbyObstacles) {
          if (!pointHitsBox(pt, ob)) continue;
          anyHit = true;
          passHit = true;
          pushPointOutOfBox(pt, ob, pass * 0.35);
        }
      }
      if (!passHit) break;
    }

    if (!anyHit && !fastPreview) {
      for (let s = 3; s < 37; s++) {
        const sp = guideCurve.getPoint(s / 40);
        if (isNearStem(sp)) continue;
        for (const ob of nearbyObstacles) {
          if (pointHitsBox(sp, ob, -0.25)) {
            anyHit = true;
            const idx = Math.max(
              0,
              Math.min(interior.length - 1, Math.round((s / 40) * interior.length)),
            );
            if (!isNearStem(interior[idx])) {
              pushPointOutOfBox(interior[idx], ob, 0.8);
            }
          }
        }
      }
    }
  }

  // Wire-vs-wire 3D collision avoidance (separates parallel lanes cleanly & arches smoothly over crossings)
  const minCenterDist = WIRE_COLLISION_MIN_DIST;
  const closestScratch = new THREE.Vector3();
  const applyWireAvoidanceOnInterior = (liftBase = 0): boolean => {
    if (!hasOtherWires) return false;
    let bumpedAny = false;
    for (let i = 0; i < interior.length; i++) {
      const pt = interior[i];
      if (isNearStem(pt)) continue;
      for (const other of nearbyWires) {
        const pad = minCenterDist + 1.0;
        if (
          pt.x < other.minX - pad ||
          pt.x > other.maxX + pad ||
          pt.y < other.minY - pad ||
          pt.y > other.maxY + pad ||
          pt.z < other.minZ - pad ||
          pt.z > other.maxZ + pad
        ) {
          continue;
        }
        const d = closestDistToWirePolyline(pt, other, closestScratch);
        if (d < minCenterDist) {
          bumpedAny = true;
          const overlap = minCenterDist - d;
          const archBump = Math.max(2.25, overlap + 1.45 + liftBase + (wireLayerIndex % 3) * 0.35);
          for (let k = Math.max(0, i - 2); k <= Math.min(interior.length - 1, i + 2); k++) {
            const wPt = interior[k];
            if (isNearStem(wPt)) continue;
            const weight = k === i ? 1.0 : Math.abs(k - i) === 1 ? 0.68 : 0.32;
            const targetY = closestScratch.y + archBump * weight;
            if (typeof encBounds?.maxY === 'number' && targetY > encBounds.maxY) {
              // If near enclosure lid, nudge laterally away from the blocking wire instead of piercing the roof!
              const dx = wPt.x - closestScratch.x;
              const dz = wPt.z - closestScratch.z;
              const hLen = Math.hypot(dx, dz);
              const shift = (minCenterDist - d + 0.85) * weight;
              if (hLen > 0.05) {
                wPt.x += (dx / hLen) * shift;
                wPt.z += (dz / hLen) * shift;
              } else {
                const sign = (wireLayerIndex % 2 === 0 ? 1 : -1);
                wPt.x += sign * shift;
              }
              clampPointToEnclosure(wPt);
            } else {
              wPt.y = Math.max(wPt.y, targetY);
            }
          }
        }
      }
    }
    return bumpedAny;
  };

  if (hasOtherWires) {
    for (let wPass = 0; wPass < 3; wPass++) {
      if (!applyWireAvoidanceOnInterior(wPass * 0.35)) break;
      anyHit = true;
    }
  }

  if (!anyHit && fastPreview) {
    return baseCurve;
  }

  // Filter out interior waypoints closer than the collinear stem anchors so stems never fold or tilt
  const stemDistA = Math.min(2.4, Math.max(1.0, dist * 0.065));
  const stemDistB = Math.min(4.8, Math.max(2.1, dist * 0.13));
  const p0StemA = p0.clone().addScaledVector(nStart, stemDistA);
  const p0StemB = p0.clone().addScaledVector(nStart, stemDistB);
  const p3StemB = p3.clone().addScaledVector(nEnd, stemDistB);
  const p3StemA = p3.clone().addScaledVector(nEnd, stemDistA);

  const validInterior = interior.filter(
    (pt) =>
      pt.distanceTo(p0) > stemDistB + 0.8 &&
      pt.distanceTo(p3) > stemDistB + 0.8 &&
      pt.distanceTo(p0StemB) > 0.75 &&
      pt.distanceTo(p3StemB) > 0.75,
  );
  const midList =
    validInterior.length > 0
      ? validInterior
      : [
          p0StemB
            .clone()
            .lerp(p3StemB, 0.5)
            .add(new THREE.Vector3(0, routeMode === 'low_profile' ? 2.0 : 4.0, 0)),
        ];

  // Smooth elevated waypoints upward without sharp dips (only when not tightly pinned by enclosure roof)
  for (let s = 0; s < 2; s++) {
    for (let i = 1; i < midList.length - 1; i++) {
      midList[i].y = Math.max(
        midList[i].y,
        (midList[i - 1].y + midList[i].y * 2 + midList[i + 1].y) * 0.25,
      );
      clampPointToEnclosure(midList[i]);
    }
  }

  const buildSpline = () => {
    const rawPts = [p0, p0StemA, p0StemB, ...midList, p3StemB, p3StemA, p3];
    const deduped: THREE.Vector3[] = [];
    for (let i = 0; i < rawPts.length; i++) {
      const pt = rawPts[i];
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.z)) continue;
      if (deduped.length === 0 || pt.distanceToSquared(deduped[deduped.length - 1]) > 0.0025) {
        deduped.push(pt);
      }
    }
    if (deduped.length < 4) {
      return baseCurve;
    }
    const c = new THREE.CatmullRomCurve3(
      deduped,
      false,
      'centripetal',
      0.4,
    ) as WireCurveWithHandles;
    c.v0 = p0;
    c.v1 = p1;
    c.v2 = p2;
    c.v3 = p3;
    return c;
  };

  let routed = buildSpline();
  if (fastPreview) {
    return routed;
  }

  // Strict final spline verification sweep against hardware AABBs, existing wires, AND enclosure bounds
  const verifySteps = 60;
  for (let refine = 0; refine < 6; refine++) {
    let splineHit = false;
    for (let s = 3; s <= verifySteps - 3; s++) {
      const t = s / verifySteps;
      const sp = routed.getPoint(t);
      if (isNearStem(sp)) continue;

      if (encBounds) {
        let wallOut = false;
        const approxIdx = Math.max(
          0,
          Math.min(midList.length - 1, Math.round(t * (midList.length - 1))),
        );
        if (encBounds.minX < encBounds.maxX && (sp.x < encBounds.minX - 0.15 || sp.x > encBounds.maxX + 0.15)) {
          wallOut = true;
        }
        if (encBounds.minZ < encBounds.maxZ && (sp.z < encBounds.minZ - 0.15 || sp.z > encBounds.maxZ + 0.15)) {
          wallOut = true;
        }
        if (typeof encBounds.maxY === 'number' && sp.y > encBounds.maxY + 0.15) {
          wallOut = true;
        }
        if (wallOut) {
          splineHit = true;
          for (
            let k = Math.max(0, approxIdx - 1);
            k <= Math.min(midList.length - 1, approxIdx + 1);
            k++
          ) {
            if (!isNearStem(midList[k])) {
              clampPointToEnclosure(midList[k]);
              // Pull slightly further inward to counter Catmull-Rom overshoot
              if (encBounds.minX < encBounds.maxX) {
                if (sp.x < encBounds.minX) midList[k].x = Math.min(encBounds.maxX, midList[k].x + 0.8);
                else if (sp.x > encBounds.maxX) midList[k].x = Math.max(encBounds.minX, midList[k].x - 0.8);
              }
              if (encBounds.minZ < encBounds.maxZ) {
                if (sp.z < encBounds.minZ) midList[k].z = Math.min(encBounds.maxZ, midList[k].z + 0.8);
                else if (sp.z > encBounds.maxZ) midList[k].z = Math.max(encBounds.minZ, midList[k].z - 0.8);
              }
            }
          }
        }
      }

      if (hasObstacles) {
        let hitOb = false;
        for (const ob of nearbyObstacles) {
          if (
            sp.x >= ob.minX - 0.65 &&
            sp.x <= ob.maxX + 0.65 &&
            sp.z >= ob.minZ - 0.65 &&
            sp.z <= ob.maxZ + 0.65 &&
            sp.y >= ob.minY + 0.05 &&
            sp.y <= ob.maxY + 1.05
          ) {
            splineHit = true;
            hitOb = true;
            const approxIdx = Math.max(
              0,
              Math.min(midList.length - 1, Math.round(t * (midList.length - 1))),
            );
            for (
              let k = Math.max(0, approxIdx - 1);
              k <= Math.min(midList.length - 1, approxIdx + 1);
              k++
            ) {
              if (!isNearStem(midList[k])) {
                pushPointOutOfBox(midList[k], ob, 1.0 + refine * 0.9);
              }
            }
            break;
          }
        }
        if (hitOb) continue;
      }

      if (hasOtherWires) {
        for (const other of nearbyWires) {
          const pad = minCenterDist + 0.8;
          if (
            sp.x < other.minX - pad ||
            sp.x > other.maxX + pad ||
            sp.y < other.minY - pad ||
            sp.y > other.maxY + pad ||
            sp.z < other.minZ - pad ||
            sp.z > other.maxZ + pad
          ) {
            continue;
          }
          const d = closestDistToWirePolyline(sp, other, closestScratch);
          if (d < minCenterDist - 0.08) {
            splineHit = true;
            const approxIdx = Math.max(
              0,
              Math.min(midList.length - 1, Math.round(t * (midList.length - 1))),
            );
            const bump = Math.max(2.0, minCenterDist - d + 1.2 + refine * 0.6);
            for (
              let k = Math.max(0, approxIdx - 1);
              k <= Math.min(midList.length - 1, approxIdx + 1);
              k++
            ) {
              if (!isNearStem(midList[k])) {
                const weight = k === approxIdx ? 1.0 : 0.68;
                const nextY = closestScratch.y + bump * weight;
                if (typeof encBounds?.maxY === 'number' && nextY > encBounds.maxY) {
                  const dx = midList[k].x - closestScratch.x;
                  const dz = midList[k].z - closestScratch.z;
                  const hLen = Math.hypot(dx, dz);
                  const shift = (minCenterDist - d + 0.9) * weight;
                  if (hLen > 0.05) {
                    midList[k].x += (dx / hLen) * shift;
                    midList[k].z += (dz / hLen) * shift;
                  } else {
                    midList[k].x += (wireLayerIndex % 2 === 0 ? 1 : -1) * shift;
                  }
                  clampPointToEnclosure(midList[k]);
                } else {
                  midList[k].y = Math.max(midList[k].y, nextY);
                }
              }
            }
            break;
          }
        }
      }
    }
    if (!splineHit) break;
    routed = buildSpline();
  }

  return routed;
}
