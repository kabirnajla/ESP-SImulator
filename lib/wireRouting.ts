import * as THREE from 'three';

export const DUPONT_PLUG_H = 6.5;
export const SPLITTER_STEM_H = 5.4;
export const SPLITTER_PORT_SPACING = 2.3;
export const WIRE_RADIUS_MM = 0.56;
export const WIRE_COLLISION_MIN_DIST = 1.75;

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
 * Resolves shared-pin endpoints into physical single-plug or 1-to-N DuPont Y-Splitter
 * manifold ports so multiple wires never magically bifurcate out of one housing.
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
    const spreadAxis = chooseSplitterSpreadAxis(
      basePos,
      baseNormal,
      items.map((it) => it.farPos),
    );

    // Order ports cleanly along spreadAxis relative to opposite wire endpoints so wires never cross right at the splitter
    const ordered = [...items].sort((a, b) => {
      const pa = a.farPos.clone().sub(basePos).dot(spreadAxis);
      const pb = b.farPos.clone().sub(basePos).dot(spreadAxis);
      if (Math.abs(pa - pb) > 1e-4) return pa - pb;
      return a.wireSlotId.localeCompare(b.wireSlotId);
    });

    const n = ordered.length;
    const ports: SplitterManifoldSpec['ports'] = [];
    const stemOffset = basePinKind === 'female' ? SPLITTER_STEM_H + 0.6 : SPLITTER_STEM_H;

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
  curve?: THREE.CatmullRomCurve3,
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

  // Explicit user-sculpted or organizer-computed spline waypoints: strictly preserve collinear stems!
  if (hasCustomWaypoints) {
    const rawUserPts = routeOptions!.customWaypoints!.map(
      (wp) =>
        new THREE.Vector3(
          Number.isFinite(wp.xMm) ? wp.xMm : 0,
          Math.max(minYFloor, Number.isFinite(wp.yMm) ? wp.yMm : 3.0),
          Number.isFinite(wp.zMm) ? wp.zMm : 0,
        ),
    );
    const stemDistA = Math.min(2.6, Math.max(1.1, dist * 0.07));
    const stemDistB = Math.min(5.2, Math.max(2.3, dist * 0.14));
    const p0StemA = p0.clone().addScaledVector(nStart, stemDistA);
    const p0StemB = p0.clone().addScaledVector(nStart, stemDistB);
    const p3StemB = p3.clone().addScaledVector(nEnd, stemDistB);
    const p3StemA = p3.clone().addScaledVector(nEnd, stemDistA);

    const rawPts = [p0, p0StemA, p0StemB, ...rawUserPts, p3StemB, p3StemA, p3];
    const deduped: THREE.Vector3[] = [];
    for (const pt of rawPts) {
      if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || !Number.isFinite(pt.z)) continue;
      if (deduped.length === 0 || pt.distanceToSquared(deduped[deduped.length - 1]) > 0.04) {
        deduped.push(pt);
      }
    }
    if (deduped.length >= 4) {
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
    }
  }

  // Spatial AABB pre-filtering: ignore distant boards & unrelated wires across large 20-30 component layouts
  const spanPad = Math.max(24, dist * 0.45);
  const segMinX = Math.min(p0.x, p3.x, p1.x, p2.x) - spanPad;
  const segMaxX = Math.max(p0.x, p3.x, p1.x, p2.x) + spanPad;
  const segMinY = Math.min(p0.y, p3.y, p1.y, p2.y) - spanPad;
  const segMaxY = Math.max(p0.y, p3.y, p1.y, p2.y) + spanPad + 36;
  const segMinZ = Math.min(p0.z, p3.z, p1.z, p2.z) - spanPad;
  const segMaxZ = Math.max(p0.z, p3.z, p1.z, p2.z) + spanPad;

  const nearbyObstacles: WireObstacleBox[] = [];
  if (routeMode !== 'direct' && obstacles && obstacles.length > 0) {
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
  if (routeMode === 'direct' || (dist < 7.0 && !hasObstacles && !hasOtherWires)) {
    return baseCurve;
  }

  const padXZ = 2.0;
  const padTopY = routeMode === 'low_profile' ? 1.5 : 2.4;
  const pointHitsBox = (pt: THREE.Vector3, ob: WireObstacleBox, extraMargin = 0) =>
    pt.x >= ob.minX - (padXZ + extraMargin) &&
    pt.x <= ob.maxX + (padXZ + extraMargin) &&
    pt.z >= ob.minZ - (padXZ + extraMargin) &&
    pt.z <= ob.maxZ + (padXZ + extraMargin) &&
    pt.y >= ob.minY - 0.5 &&
    pt.y <= ob.maxY + (padTopY + extraMargin);

  const pushPointOutOfBox = (pt: THREE.Vector3, ob: WireObstacleBox, liftBonus = 0) => {
    const upClear = routeMode === 'low_profile' ? 2.4 : 4.4;
    const upTargetY = ob.maxY + upClear + liftBonus;
    const upCost = Math.max(0, upTargetY - pt.y);
    const sidePad = (routeMode === 'low_profile' ? 3.8 : 4.6) + liftBonus * 0.5;
    const dxMin = Math.abs(pt.x - (ob.minX - sidePad));
    const dxMax = Math.abs(ob.maxX + sidePad - pt.x);
    const dzMin = Math.abs(pt.z - (ob.minZ - sidePad));
    const dzMax = Math.abs(ob.maxZ + sidePad - pt.z);
    const minSide = Math.min(dxMin, dxMax, dzMin, dzMax);

    const preferSideAroundBox =
      routeMode === 'low_profile'
        ? minSide <= upCost * 2.1 || (typeof routeOptions?.targetMaxY === 'number' && upTargetY > routeOptions.targetMaxY)
        : ob.maxY >= 28 && pt.y < ob.maxY * 0.78 && minSide <= upCost * 1.4;

    if (!preferSideAroundBox && (ob.maxY <= 44 || upCost <= minSide * 1.45)) {
      pt.y = Math.max(pt.y, upTargetY);
    } else if (minSide === dxMin) {
      pt.x = ob.minX - sidePad;
    } else if (minSide === dxMax) {
      pt.x = ob.maxX + sidePad;
    } else if (minSide === dzMin) {
      pt.z = ob.minZ - sidePad;
    } else {
      pt.z = ob.maxZ + sidePad;
    }
    pt.y = Math.max(1.8, pt.y);
  };

  // Collinear guard radius: keep waypoints within 7.5mm of p0 / p3 strictly clear of sideways deflection
  const stemGuardDist = Math.min(7.5, Math.max(3.6, dist * 0.2));
  const isNearStem = (pt: THREE.Vector3) =>
    pt.distanceTo(p0) < stemGuardDist || pt.distanceTo(p3) < stemGuardDist;

  const sampleCount = fastPreview ? 10 : 24;
  const interior: THREE.Vector3[] = [];
  for (let i = 1; i < sampleCount; i++) {
    const pt = baseCurve.getPoint(i / sampleCount);
    if (routeMode === 'low_profile' && typeof routeOptions?.targetMaxY === 'number') {
      const spanFrac = i / sampleCount;
      // Tuck mid-span cleanly while preserving smooth plug exit tangents
      if (spanFrac > 0.2 && spanFrac < 0.8) {
        pt.y = Math.min(pt.y, Math.max(minYFloor + 1.2, routeOptions.targetMaxY));
      }
    }
    interior.push(pt);
  }

  let anyHit = false;
  if (hasObstacles) {
    const maxPasses = fastPreview ? 2 : 5;
    for (let pass = 0; pass < maxPasses; pass++) {
      let passHit = false;
      for (const pt of interior) {
        if (isNearStem(pt)) continue;
        for (const ob of nearbyObstacles) {
          if (!pointHitsBox(pt, ob)) continue;
          anyHit = true;
          passHit = true;
          pushPointOutOfBox(pt, ob);
        }
      }
      if (!passHit) break;
    }

    if (!anyHit && !fastPreview) {
      for (let s = 3; s < 37; s++) {
        const sp = baseCurve.getPoint(s / 40);
        if (isNearStem(sp)) continue;
        for (const ob of nearbyObstacles) {
          if (pointHitsBox(sp, ob, -0.3)) {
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

  // Wire-vs-wire 3D collision avoidance (arches smoothly over previously routed wires)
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
          const archBump = Math.max(2.35, overlap + 1.45 + liftBase + (wireLayerIndex % 3) * 0.4);
          // Smooth bell-shaped bridge across neighboring interior waypoints
          for (let k = Math.max(0, i - 2); k <= Math.min(interior.length - 1, i + 2); k++) {
            const wPt = interior[k];
            if (isNearStem(wPt)) continue;
            const weight = k === i ? 1.0 : Math.abs(k - i) === 1 ? 0.68 : 0.3;
            wPt.y = Math.max(wPt.y, closestScratch.y + archBump * weight);
          }
        }
      }
    }
    return bumpedAny;
  };

  if (hasOtherWires) {
    if (applyWireAvoidanceOnInterior(0)) {
      anyHit = true;
    }
  }

  // Always run unobstructed fastPreview via simple Bezier when dragging rapidly; full renders get collinear Catmull-Rom stems!
  if (!anyHit && fastPreview) {
    return baseCurve;
  }

  // Filter out interior waypoints closer than the collinear stem anchors so stems never fold or tilt
  const stemDistA = Math.min(2.8, Math.max(1.2, dist * 0.08));
  const stemDistB = Math.min(5.9, Math.max(2.6, dist * 0.17));
  const p0StemA = p0.clone().addScaledVector(nStart, stemDistA);
  const p0StemB = p0.clone().addScaledVector(nStart, stemDistB);
  const p3StemB = p3.clone().addScaledVector(nEnd, stemDistB);
  const p3StemA = p3.clone().addScaledVector(nEnd, stemDistA);

  const validInterior = interior.filter(
    (pt) =>
      pt.distanceTo(p0) > stemDistB + 1.1 &&
      pt.distanceTo(p3) > stemDistB + 1.1 &&
      pt.distanceTo(p0StemB) > 0.9 &&
      pt.distanceTo(p3StemB) > 0.9,
  );
  const midList =
    validInterior.length > 0
      ? validInterior
      : [
          p0StemB
            .clone()
            .lerp(p3StemB, 0.5)
            .add(new THREE.Vector3(0, routeMode === 'low_profile' ? 2.0 : 4.5, 0)),
        ];

  // Smooth elevated waypoints upward without sharp dips
  for (let s = 0; s < 2; s++) {
    for (let i = 1; i < midList.length - 1; i++) {
      midList[i].y = Math.max(
        midList[i].y,
        (midList[i - 1].y + midList[i].y * 2 + midList[i + 1].y) * 0.25,
      );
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

  // Strict final spline verification sweep against both hardware AABBs and existing wire polylines
  const verifySteps = 48;
  for (let refine = 0; refine < 4; refine++) {
    let splineHit = false;
    for (let s = 4; s <= verifySteps - 4; s++) {
      const t = s / verifySteps;
      const sp = routed.getPoint(t);
      if (isNearStem(sp)) continue;

      if (hasObstacles) {
        let hitOb = false;
        for (const ob of nearbyObstacles) {
          if (
            sp.x >= ob.minX - 0.6 &&
            sp.x <= ob.maxX + 0.6 &&
            sp.z >= ob.minZ - 0.6 &&
            sp.z <= ob.maxZ + 0.6 &&
            sp.y >= ob.minY + 0.1 &&
            sp.y <= ob.maxY + 1.2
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
                pushPointOutOfBox(midList[k], ob, 1.2 + refine * 1.1);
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
          if (d < minCenterDist - 0.12) {
            splineHit = true;
            const approxIdx = Math.max(
              0,
              Math.min(midList.length - 1, Math.round(t * (midList.length - 1))),
            );
            const bump = Math.max(1.9, minCenterDist - d + 1.25 + refine * 0.7);
            for (
              let k = Math.max(0, approxIdx - 1);
              k <= Math.min(midList.length - 1, approxIdx + 1);
              k++
            ) {
              if (!isNearStem(midList[k])) {
                const weight = k === approxIdx ? 1.0 : 0.68;
                midList[k].y = Math.max(midList[k].y, closestScratch.y + bump * weight);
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
