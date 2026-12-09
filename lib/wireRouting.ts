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
  sampleCount = 44,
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

/**
 * Exact 3D Liang-Barsky slab intersection test between segment [a, b] and an AABB expanded by (padXZ, padY).
 */
export function segmentIntersectsAabb3D(
  a: THREE.Vector3,
  b: THREE.Vector3,
  box: WireObstacleBox,
  padXZ = 0,
  padY = 0,
): boolean {
  let tmin = 0;
  let tmax = 1;

  // X slab
  const dx = b.x - a.x;
  const bMinX = box.minX - padXZ;
  const bMaxX = box.maxX + padXZ;
  if (Math.abs(dx) < 1e-8) {
    if (a.x < bMinX || a.x > bMaxX) return false;
  } else {
    let t1 = (bMinX - a.x) / dx;
    let t2 = (bMaxX - a.x) / dx;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }

  // Y slab
  const dy = b.y - a.y;
  const bMinY = box.minY - padY;
  const bMaxY = box.maxY + padY;
  if (Math.abs(dy) < 1e-8) {
    if (a.y < bMinY || a.y > bMaxY) return false;
  } else {
    let t1 = (bMinY - a.y) / dy;
    let t2 = (bMaxY - a.y) / dy;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }

  // Z slab
  const dz = b.z - a.z;
  const bMinZ = box.minZ - padXZ;
  const bMaxZ = box.maxZ + padXZ;
  if (Math.abs(dz) < 1e-8) {
    if (a.z < bMinZ || a.z > bMaxZ) return false;
  } else {
    let t1 = (bMinZ - a.z) / dz;
    let t2 = (bMaxZ - a.z) / dz;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return false;
  }

  return tmax >= tmin && tmax >= 0 && tmin <= 1;
}

/**
 * Exact squared minimum distance between two 3D line segments [p1, q1] and [p2, q2]
 * (Christer Ericson, Real-Time Collision Detection §5.1.9). Zero allocations.
 */
export function segmentToSegmentDistSq3D(
  p1: THREE.Vector3,
  q1: THREE.Vector3,
  p2: THREE.Vector3,
  q2: THREE.Vector3,
  outC1?: THREE.Vector3,
  outC2?: THREE.Vector3,
): number {
  const d1x = q1.x - p1.x;
  const d1y = q1.y - p1.y;
  const d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x;
  const d2y = q2.y - p2.y;
  const d2z = q2.z - p2.z;
  const rx = p1.x - p2.x;
  const ry = p1.y - p2.y;
  const rz = p1.z - p2.z;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;

  if (a <= 1e-9 && e <= 1e-9) {
    if (outC1) outC1.copy(p1);
    if (outC2) outC2.copy(p2);
    return rx * rx + ry * ry + rz * rz;
  }
  if (a <= 1e-9) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-9) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }

  const c1x = p1.x + d1x * s;
  const c1y = p1.y + d1y * s;
  const c1z = p1.z + d1z * s;
  const c2x = p2.x + d2x * t;
  const c2y = p2.y + d2y * t;
  const c2z = p2.z + d2z * t;
  if (outC1) outC1.set(c1x, c1y, c1z);
  if (outC2) outC2.set(c2x, c2y, c2z);
  const dx = c1x - c2x;
  const dy = c1y - c2y;
  const dz = c1z - c2z;
  return dx * dx + dy * dy + dz * dz;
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
const _wireSegC1Scratch = new THREE.Vector3();
const _wireSegC2Scratch = new THREE.Vector3();
const _wireUpAxis = new THREE.Vector3(0, 1, 0);

function closestDistToWirePolyline(
  pt: THREE.Vector3,
  poly: WirePolylineSample,
  outClosest: THREE.Vector3,
): number {
  const pts = poly.points;
  let bestSq = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const dSq = pointToSegmentDistSq(pt, pts[i], pts[i + 1], _wireClosestScratch);
    if (dSq < bestSq) {
      bestSq = dSq;
      outClosest.copy(_wireClosestScratch);
    }
  }
  return Math.sqrt(bestSq);
}

function closestDistSegToWirePolyline(
  a: THREE.Vector3,
  b: THREE.Vector3,
  poly: WirePolylineSample,
  outMyPt: THREE.Vector3,
  outOtherPt: THREE.Vector3,
): number {
  const pts = poly.points;
  let bestSq = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const dSq = segmentToSegmentDistSq3D(
      a,
      b,
      pts[i],
      pts[i + 1],
      _wireSegC1Scratch,
      _wireSegC2Scratch,
    );
    if (dSq < bestSq) {
      bestSq = dSq;
      outMyPt.copy(_wireSegC1Scratch);
      outOtherPt.copy(_wireSegC2Scratch);
    }
  }
  return Math.sqrt(bestSq);
}

export interface WireRouteBuildOptions {
  routeMode?: 'auto' | 'direct' | 'perimeter' | 'low_profile' | 'under_pcb' | 'custom';
  customWaypoints?: Array<{ xMm: number; yMm: number; zMm: number; pinned?: boolean }>;
  targetMaxY?: number;
  minYFloorMm?: number;
  /** Rigid plug/stem boxes of OTHER occupied pins in the circuit so wires never fly through adjacent DuPont plugs. */
  pinStemObstacles?: WireObstacleBox[];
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

/**
 * Checks whether a point lies inside the collinear plug-entry cylinder emerging from a pin along its normal.
 */
function isPointInPortEntryColumn(
  pt: THREE.Vector3,
  portBase: THREE.Vector3,
  portNormal: THREE.Vector3,
  tailLenMm: number,
): boolean {
  const vx = pt.x - portBase.x;
  const vy = pt.y - portBase.y;
  const vz = pt.z - portBase.z;
  const axial = vx * portNormal.x + vy * portNormal.y + vz * portNormal.z;
  if (axial < -0.6 || axial > tailLenMm + 3.4) return false;
  const px = vx - portNormal.x * axial;
  const py = vy - portNormal.y * axial;
  const pz = vz - portNormal.z * axial;
  return px * px + py * py + pz * pz <= 2.25 * 2.25;
}

function boxContainsPort(portBase: THREE.Vector3, ob: WireObstacleBox): boolean {
  return (
    portBase.x >= ob.minX - 2.6 &&
    portBase.x <= ob.maxX + 2.6 &&
    portBase.z >= ob.minZ - 2.6 &&
    portBase.z <= ob.maxZ + 2.6 &&
    portBase.y >= ob.minY - 2.6 &&
    portBase.y <= ob.maxY + 2.6
  );
}

/**
 * Discretizes a polyline [a, ...pts, b] with crisp corner chamfers and evenly spaced anchors
 * so Catmull-Rom follows straight runs without bowing into adjacent boards.
 */
function discretizeGuidePolyline(
  anchors: THREE.Vector3[],
  maxSegLen = 8.5,
): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i];
    const b = anchors[i + 1];
    const segLen = a.distanceTo(b);
    if (segLen < 0.3) continue;
    if (i > 0) {
      // Preserve interior waypoint anchor
      if (out.length === 0 || out[out.length - 1].distanceToSquared(a) > 0.25) {
        out.push(a.clone());
      }
    }
    if (segLen > maxSegLen) {
      const steps = Math.max(2, Math.ceil(segLen / maxSegLen));
      for (let s = 1; s < steps; s++) {
        out.push(a.clone().lerp(b, s / steps));
      }
    } else if (segLen > 4.2 && i > 0 && i < anchors.length - 2) {
      out.push(a.clone().lerp(b, 0.5));
    }
  }
  return out;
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
    if (fastPreview || routeMode === 'direct') {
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
        return c;
      }
    }
  }

  // Spatial AABB pre-filtering: include custom waypoints so perimeter detours check EVERY board & wire along their corridor
  const spanPad = Math.max(28, dist * 0.45);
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
  segMaxY += spanPad + 42;
  segMinZ -= spanPad;
  segMaxZ += spanPad;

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
  const pinStemObs = routeOptions?.pinStemObstacles;
  if (!fastPreview && routeMode !== 'direct' && pinStemObs && pinStemObs.length > 0) {
    for (let i = 0; i < pinStemObs.length; i++) {
      const ob = pinStemObs[i];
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

  const startOwnerBoxes = new Set<WireObstacleBox>();
  const endOwnerBoxes = new Set<WireObstacleBox>();
  for (const ob of nearbyObstacles) {
    if (ob.id?.startsWith('__pin_stem__:')) continue;
    if (boxContainsPort(startWorld, ob)) startOwnerBoxes.add(ob);
    if (boxContainsPort(endWorld, ob)) endOwnerBoxes.add(ob);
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
    (routeMode === 'direct' || (dist < 6.5 && !hasObstacles && !hasOtherWires && !encBounds))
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

  const isInsideEnclosure = (x: number, y: number, z: number): boolean => {
    if (!encBounds) return true;
    if (encBounds.minX < encBounds.maxX && (x < encBounds.minX || x > encBounds.maxX)) return false;
    if (encBounds.minZ < encBounds.maxZ && (z < encBounds.minZ || z > encBounds.maxZ)) return false;
    if (typeof encBounds.maxY === 'number' && y > encBounds.maxY) return false;
    return true;
  };

  const padXZ = 1.45;
  const padTopY = routeMode === 'low_profile' ? 1.35 : 1.85;
  const pointHitsBox = (pt: THREE.Vector3, ob: WireObstacleBox, extraMargin = 0) =>
    pt.x >= ob.minX - (padXZ + extraMargin) &&
    pt.x <= ob.maxX + (padXZ + extraMargin) &&
    pt.z >= ob.minZ - (padXZ + extraMargin) &&
    pt.z <= ob.maxZ + (padXZ + extraMargin) &&
    pt.y >= ob.minY - (0.55 + extraMargin * 0.5) &&
    pt.y <= ob.maxY + (padTopY + extraMargin);

  const isExemptFromBox = (pt: THREE.Vector3, ob: WireObstacleBox): boolean => {
    if (startOwnerBoxes.has(ob) && isPointInPortEntryColumn(pt, startWorld, nStart, startTailMm)) {
      return true;
    }
    if (endOwnerBoxes.has(ob) && isPointInPortEntryColumn(pt, endWorld, nEnd, endTailMm)) {
      return true;
    }
    return false;
  };

  const tmpCand = new THREE.Vector3();
  const countOtherBoxHits = (x: number, y: number, z: number, skipOb?: WireObstacleBox): number => {
    tmpCand.set(x, y, z);
    let hits = 0;
    for (let i = 0; i < nearbyObstacles.length; i++) {
      const ob2 = nearbyObstacles[i];
      if (ob2 === skipOb) continue;
      if (isExemptFromBox(tmpCand, ob2)) continue;
      if (pointHitsBox(tmpCand, ob2, -0.15)) hits++;
    }
    return hits;
  };

  const pushPointOutOfBox = (pt: THREE.Vector3, ob: WireObstacleBox, liftBonus = 0) => {
    const upClear = (routeMode === 'low_profile' ? 1.95 : 2.75) + liftBonus;
    const upTargetY = ob.maxY + upClear;
    const sidePad = (routeMode === 'low_profile' || routeMode === 'perimeter' ? 2.25 : 2.85) + liftBonus * 0.35;

    const isOwnerNearPort =
      (startOwnerBoxes.has(ob) && Math.hypot(pt.x - startWorld.x, pt.z - startWorld.z) < 26) ||
      (endOwnerBoxes.has(ob) && Math.hypot(pt.x - endWorld.x, pt.z - endWorld.z) < 26);

    const candidates: Array<{ x: number; y: number; z: number; cost: number }> = [];

    // 1. Escape UP over the top of the obstacle
    const upCeilingOk = typeof encBounds?.maxY !== 'number' || upTargetY <= encBounds.maxY;
    if (upCeilingOk) {
      const upCost = Math.max(0, upTargetY - pt.y);
      const otherHits = countOtherBoxHits(pt.x, upTargetY, pt.z, ob);
      const targetPenalty =
        typeof routeOptions?.targetMaxY === 'number' && upTargetY > routeOptions.targetMaxY
          ? (upTargetY - routeOptions.targetMaxY) * 1.4
          : 0;
      const modeBias =
        isOwnerNearPort && pt.y >= ob.maxY - 8.0
          ? 0.45
          : routeMode === 'perimeter' || routeMode === 'low_profile'
            ? 1.55
            : 0.95;
      candidates.push({
        x: pt.x,
        y: Math.max(pt.y, upTargetY),
        z: pt.z,
        cost: upCost * modeBias + targetPenalty + otherHits * 90,
      });
    }

    // 2. Escape UNDERNEATH only in under_pcb mode when cavity exists
    if (routeMode === 'under_pcb' && minYFloor <= ob.minY - 1.4) {
      const downY = Math.max(minYFloor, ob.minY - 1.65);
      if (downY < ob.minY - 0.9) {
        const otherHits = countOtherBoxHits(pt.x, downY, pt.z, ob);
        candidates.push({
          x: pt.x,
          y: downY,
          z: pt.z,
          cost: Math.abs(pt.y - downY) * 0.7 + otherHits * 90,
        });
      }
    }

    // 3. Escape laterally (-X, +X, -Z, +Z)
    const sideSpecs: Array<{ x: number; z: number; dist: number }> = [
      { x: ob.minX - sidePad, z: pt.z, dist: Math.abs(pt.x - (ob.minX - sidePad)) },
      { x: ob.maxX + sidePad, z: pt.z, dist: Math.abs(ob.maxX + sidePad - pt.x) },
      { x: pt.x, z: ob.minZ - sidePad, dist: Math.abs(pt.z - (ob.minZ - sidePad)) },
      { x: pt.x, z: ob.maxZ + sidePad, dist: Math.abs(ob.maxZ + sidePad - pt.z) },
    ];
    for (const s of sideSpecs) {
      if (!isInsideEnclosure(s.x, pt.y, s.z)) continue;
      const otherHits = countOtherBoxHits(s.x, pt.y, s.z, ob);
      const sideBias =
        routeMode === 'perimeter' || routeMode === 'low_profile' ? 0.85 : 1.1;
      candidates.push({
        x: s.x,
        y: pt.y,
        z: s.z,
        cost: s.dist * sideBias + otherHits * 90,
      });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.cost - b.cost);
      pt.set(candidates[0].x, Math.max(minYFloor, candidates[0].y), candidates[0].z);
    } else {
      pt.y = Math.max(minYFloor, upTargetY);
    }
    clampPointToEnclosure(pt);
  };

  // Clamp collinear stem extension against any facing non-owner obstacle (e.g. horizontal screw terminal facing a nearby board)
  const computeSafeStemLen = (
    origin: THREE.Vector3,
    normal: THREE.Vector3,
    desired: number,
    ownerSet: Set<WireObstacleBox>,
  ): number => {
    let safe = desired;
    const probe = new THREE.Vector3();
    for (const ob of nearbyObstacles) {
      if (ownerSet.has(ob) || ob.id?.startsWith('__pin_stem__:')) continue;
      // Binary/step shrink if segment [origin, origin + normal * safe] hits ob
      probe.copy(origin).addScaledVector(normal, safe);
      if (!segmentIntersectsAabb3D(origin, probe, ob, 0.9, 0.9)) continue;
      let lo = 0.55;
      let hi = safe;
      for (let it = 0; it < 6; it++) {
        const mid = (lo + hi) * 0.5;
        probe.copy(origin).addScaledVector(normal, mid);
        if (segmentIntersectsAabb3D(origin, probe, ob, 0.9, 0.9)) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      safe = Math.min(safe, lo);
    }
    return Math.max(0.55, safe);
  };

  const baseStemB = Math.min(3.8, Math.max(1.8, dist * 0.105));
  const startStemDistB = computeSafeStemLen(p0, nStart, baseStemB, startOwnerBoxes);
  const startStemDistA = Math.min(2.0, startStemDistB * 0.52);
  const endStemDistB = computeSafeStemLen(p3, nEnd, baseStemB, endOwnerBoxes);
  const endStemDistA = Math.min(2.0, endStemDistB * 0.52);

  const p0StemA = p0.clone().addScaledVector(nStart, startStemDistA);
  const p0StemB = p0.clone().addScaledVector(nStart, startStemDistB);
  const p3StemB = p3.clone().addScaledVector(nEnd, endStemDistB);
  const p3StemA = p3.clone().addScaledVector(nEnd, endStemDistA);

  // Tight guard around plug crimp exit so plug stems remain strictly collinear
  const isNearStem = (pt: THREE.Vector3) =>
    pt.distanceTo(p0) < Math.min(2.4, startStemDistB * 0.72) ||
    pt.distanceTo(p3) < Math.min(2.4, endStemDistB * 0.72);

  // Build initial interior control points:
  // - For custom/perimeter/organized routes, discretize the piecewise-linear waypoint chain directly
  //   so straight perimeter ribbons don't bow sideways into neighboring hardware!
  // - For auto/freeform routes, sample the smooth Bezier arch.
  const interior: THREE.Vector3[] = [];
  if (hasCustomWaypoints) {
    const chain = [p0StemB, ...rawUserPts, p3StemB];
    const discretized = discretizeGuidePolyline(chain, fastPreview ? 16 : 8.5);
    for (const pt of discretized) {
      if (!isNearStem(pt)) {
        clampPointToEnclosure(pt);
      }
      interior.push(pt);
    }
  } else {
    const sampleCount = fastPreview ? 10 : Math.min(34, Math.max(20, Math.ceil(dist / 6)));
    for (let i = 1; i < sampleCount; i++) {
      const pt = baseCurve.getPoint(i / sampleCount);
      if (routeMode === 'low_profile' && typeof routeOptions?.targetMaxY === 'number') {
        const spanFrac = i / sampleCount;
        if (spanFrac > 0.16 && spanFrac < 0.84) {
          pt.y = Math.min(pt.y, Math.max(minYFloor + 1.2, routeOptions.targetMaxY));
        }
      }
      if (!isNearStem(pt)) {
        clampPointToEnclosure(pt);
      }
      interior.push(pt);
    }
  }

  let anyHit = hasCustomWaypoints;
  if (hasObstacles) {
    const maxPasses = fastPreview ? 2 : 6;
    for (let pass = 0; pass < maxPasses; pass++) {
      let passHit = false;
      for (const pt of interior) {
        if (isNearStem(pt)) continue;
        for (const ob of nearbyObstacles) {
          if (isExemptFromBox(pt, ob)) continue;
          if (!pointHitsBox(pt, ob)) continue;
          anyHit = true;
          passHit = true;
          pushPointOutOfBox(pt, ob, pass * 0.35);
        }
      }
      if (!passHit) break;
    }
  }

  const minCenterDist = WIRE_COLLISION_MIN_DIST;
  const closestScratch = new THREE.Vector3();
  const wireScoreCand = new THREE.Vector3();
  const wireScoreClosest = new THREE.Vector3();

  // Score how badly candidate (x,y,z) collides with ALL nearbyWires simultaneously so we NEVER ping-pong onto wire B!
  const scoreAllNearbyWireOverlap = (x: number, y: number, z: number): number => {
    wireScoreCand.set(x, y, z);
    let penalty = 0;
    const pad = minCenterDist + 0.6;
    for (let i = 0; i < nearbyWires.length; i++) {
      const ow = nearbyWires[i];
      if (
        x < ow.minX - pad || x > ow.maxX + pad ||
        y < ow.minY - pad || y > ow.maxY + pad ||
        z < ow.minZ - pad || z > ow.maxZ + pad
      ) {
        continue;
      }
      const d = closestDistToWirePolyline(wireScoreCand, ow, wireScoreClosest);
      if (d < minCenterDist) {
        penalty += 220 + (minCenterDist - d) * 140;
      }
    }
    return penalty;
  };

  // Helper: separate a single control point away from ALL overlapping wires while strictly respecting obstacles & enclosure
  const separatePointFromWire = (
    wPt: THREE.Vector3,
    otherPt: THREE.Vector3,
    segDirX: number,
    segDirZ: number,
    overlap: number,
    weight: number,
    liftBonus: number,
  ) => {
    const needLift = Math.min(2.4, Math.max(1.45, overlap + 0.85 + Math.min(0.6, liftBonus))) * weight;
    const needShift = Math.min(2.6, Math.max(1.5, overlap + 0.85 + Math.min(0.4, liftBonus * 0.4))) * weight;
    const dx = wPt.x - otherPt.x;
    const dz = wPt.z - otherPt.z;
    const hLen = Math.hypot(dx, dz);

    // Perpendicular lateral direction in XZ
    const segLenXZ = Math.hypot(segDirX, segDirZ);
    const perpX = segLenXZ > 0.05 ? -segDirZ / segLenXZ : 1;
    const perpZ = segLenXZ > 0.05 ? segDirX / segLenXZ : 0;
    const prefSign = wireLayerIndex % 2 === 0 ? 1 : -1;

    const moves: Array<{ x: number; y: number; z: number; cost: number }> = [];
    const evalCandidate = (x: number, y: number, z: number, baseBias: number) => {
      const clampedY = Math.max(minYFloor, y);
      if (!isInsideEnclosure(x, clampedY, z)) return;
      const obHits = countOtherBoxHits(x, clampedY, z);
      const wirePen = scoreAllNearbyWireOverlap(x, clampedY, z);
      const moveDist = Math.hypot(x - wPt.x, clampedY - wPt.y, z - wPt.z);
      moves.push({
        x,
        y: clampedY,
        z,
        cost: obHits * 1500 + wirePen + baseBias + moveDist * 0.35,
      });
    };

    // 1. Lift +Y smoothly (bounded to avoid spiky vertical towers near headers)
    evalCandidate(wPt.x, Math.max(wPt.y + needLift * 0.75, otherPt.y + needLift), wPt.z, wPt.y < 7.5 ? 2.0 : 0.7);
    evalCandidate(wPt.x, Math.max(wPt.y, otherPt.y) + needLift + 1.4, wPt.z, 3.8);

    // 2. Lateral directly away from otherPt
    if (hLen > 0.08) {
      const ux = dx / hLen;
      const uz = dz / hLen;
      evalCandidate(wPt.x + ux * needShift, wPt.y, wPt.z + uz * needShift, wPt.y < 7.5 ? 0.5 : 1.4);
      evalCandidate(wPt.x + ux * (needShift + 2.1), wPt.y, wPt.z + uz * (needShift + 2.1), 2.8);
    }

    // 3. Perpendicular lateral left/right (1 lane and 2 lanes out)
    for (const sgn of [prefSign, -prefSign]) {
      const b = sgn === prefSign ? 0.9 : 1.3;
      evalCandidate(wPt.x + perpX * sgn * needShift, wPt.y, wPt.z + perpZ * sgn * needShift, b);
      evalCandidate(
        wPt.x + perpX * sgn * (needShift + 2.2),
        wPt.y,
        wPt.z + perpZ * sgn * (needShift + 2.2),
        b + 2.4,
      );
      // Combined diagonal UP + lateral
      evalCandidate(
        wPt.x + perpX * sgn * needShift * 0.85,
        Math.max(wPt.y, otherPt.y + needLift * 0.85),
        wPt.z + perpZ * sgn * needShift * 0.85,
        b + 3.2,
      );
    }

    // 4. Slight dip down if safely above floor and obstacles
    if (wPt.y - needLift >= minYFloor + 1.2) {
      evalCandidate(wPt.x, Math.min(wPt.y, otherPt.y - needLift), wPt.z, 3.0);
    }

    if (moves.length > 0) {
      moves.sort((a, b) => a.cost - b.cost);
      wPt.set(moves[0].x, moves[0].y, moves[0].z);
    } else {
      wPt.y = Math.max(wPt.y, otherPt.y + needLift);
    }
    clampPointToEnclosure(wPt);

    // Coupled safety invariant: NEVER let wire avoidance shove a point back inside a hardware obstacle
    if (hasObstacles) {
      for (const ob of nearbyObstacles) {
        if (isExemptFromBox(wPt, ob)) continue;
        if (pointHitsBox(wPt, ob, -0.05)) {
          pushPointOutOfBox(wPt, ob, 0.5);
        }
      }
    }
  };

  if (hasOtherWires) {
    for (let wPass = 0; wPass < 3; wPass++) {
      let bumpedAny = false;
      for (let i = 0; i < interior.length; i++) {
        const pt = interior[i];
        if (isNearStem(pt)) continue;
        const prev = i > 0 ? interior[i - 1] : p0StemB;
        const next = i < interior.length - 1 ? interior[i + 1] : p3StemB;
        const segDirX = next.x - prev.x;
        const segDirZ = next.z - prev.z;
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
            anyHit = true;
            const overlap = minCenterDist - d;
            for (let k = Math.max(0, i - 1); k <= Math.min(interior.length - 1, i + 1); k++) {
              if (isNearStem(interior[k])) continue;
              const weight = k === i ? 1.0 : 0.65;
              separatePointFromWire(
                interior[k],
                closestScratch,
                segDirX,
                segDirZ,
                overlap,
                weight,
                wPass * 0.35,
              );
            }
          }
        }
      }
      if (!bumpedAny) break;
    }
  }

  if (!anyHit && fastPreview) {
    return baseCurve;
  }

  // Filter out interior waypoints closer than the collinear stem anchors so stems never fold or tilt
  const validInterior = interior.filter(
    (pt) =>
      pt.distanceTo(p0) > startStemDistB + 0.45 &&
      pt.distanceTo(p3) > endStemDistB + 0.45 &&
      pt.distanceTo(p0StemB) > 0.55 &&
      pt.distanceTo(p3StemB) > 0.55,
  );
  const midList: THREE.Vector3[] =
    validInterior.length > 0
      ? validInterior
      : [
          p0StemB
            .clone()
            .lerp(p3StemB, 0.5)
            .add(new THREE.Vector3(0, routeMode === 'low_profile' ? 2.0 : 3.5, 0)),
        ];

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

  // Helper: find actual closest midList control point index (or insert a local point when segment spans too far)
  const findOrInsertControlIndex = (targetPt: THREE.Vector3): number => {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    for (let i = 0; i < midList.length; i++) {
      const dSq = midList[i].distanceToSquared(targetPt);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    const distToRoot = Math.min(targetPt.distanceTo(p0), targetPt.distanceTo(p3));
    if (
      bestDistSq > 5.5 * 5.5 &&
      distToRoot > 7.5 &&
      midList.length < 48 &&
      !isNearStem(targetPt)
    ) {
      // Find which segment of [p0StemB, ...midList, p3StemB] targetPt lies closest to
      let bestSeg = 0;
      let bestSegDistSq = Infinity;
      const totalNodes = midList.length + 2;
      for (let i = 0; i < totalNodes - 1; i++) {
        const na = i === 0 ? p0StemB : midList[i - 1];
        const nb = i === totalNodes - 2 ? p3StemB : midList[i];
        const dSq = pointToSegmentDistSq(targetPt, na, nb);
        if (dSq < bestSegDistSq) {
          bestSegDistSq = dSq;
          bestSeg = i;
        }
      }
      const insertAt = Math.max(0, Math.min(midList.length, bestSeg));
      midList.splice(insertAt, 0, targetPt.clone());
      return insertAt;
    }
    return bestIdx;
  };

  // Coupled multi-pass exact 3D spline verification sweep:
  // 1) Exact 3D segment-vs-AABB check against EVERY nearby board/component
  // 2) Exact 3D segment-vs-segment check against EVERY nearby wire (including stems!)
  // 3) Enclosure wall & roof clamp
  const verifySteps = 48;
  const segMid = new THREE.Vector3();
  const myHitPt = new THREE.Vector3();
  const otherHitPt = new THREE.Vector3();

  for (let refine = 0; refine < 8; refine++) {
    let splineHit = false;
    const pts = routed.getPoints(verifySteps);

    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      segMid.addVectors(a, b).multiplyScalar(0.5);

      // Protect only the tiny rigid crimp exit right at p0/p3
      const nearStartBoot = segMid.distanceTo(p0) < 1.65;
      const nearEndBoot = segMid.distanceTo(p3) < 1.65;
      if (nearStartBoot || nearEndBoot) continue;

      // 1. Enclosure bounds check
      if (encBounds) {
        let wallOut = false;
        if (encBounds.minX < encBounds.maxX && (segMid.x < encBounds.minX - 0.12 || segMid.x > encBounds.maxX + 0.12)) {
          wallOut = true;
        }
        if (encBounds.minZ < encBounds.maxZ && (segMid.z < encBounds.minZ - 0.12 || segMid.z > encBounds.maxZ + 0.12)) {
          wallOut = true;
        }
        if (typeof encBounds.maxY === 'number' && segMid.y > encBounds.maxY + 0.12) {
          wallOut = true;
        }
        if (wallOut) {
          splineHit = true;
          const idx = findOrInsertControlIndex(segMid);
          for (let k = Math.max(0, idx - 1); k <= Math.min(midList.length - 1, idx + 1); k++) {
            if (isNearStem(midList[k])) continue;
            clampPointToEnclosure(midList[k]);
            if (encBounds.minX < encBounds.maxX) {
              if (segMid.x < encBounds.minX) midList[k].x = Math.min(encBounds.maxX, midList[k].x + 0.9);
              else if (segMid.x > encBounds.maxX) midList[k].x = Math.max(encBounds.minX, midList[k].x - 0.9);
            }
            if (encBounds.minZ < encBounds.maxZ) {
              if (segMid.z < encBounds.minZ) midList[k].z = Math.min(encBounds.maxZ, midList[k].z + 0.9);
              else if (segMid.z > encBounds.maxZ) midList[k].z = Math.max(encBounds.minZ, midList[k].z - 0.9);
            }
          }
        }
      }

      // 2. Exact 3D segment-vs-AABB hardware collision check
      if (hasObstacles) {
        let hitOb = false;
        const hwPadXZ = 0.78;
        const hwPadY = 0.78;
        for (let oi = 0; oi < nearbyObstacles.length; oi++) {
          const ob = nearbyObstacles[oi];
          if (isExemptFromBox(segMid, ob) && isExemptFromBox(a, ob) && isExemptFromBox(b, ob)) {
            continue;
          }
          if (!segmentIntersectsAabb3D(a, b, ob, hwPadXZ, hwPadY)) continue;

          // If only one endpoint of the segment is inside the owner's pin column and the other is exiting cleanly above/out, skip
          if (
            (isExemptFromBox(a, ob) || isExemptFromBox(b, ob)) &&
            !segmentIntersectsAabb3D(a, b, ob, -0.1, -0.1)
          ) {
            continue;
          }

          splineHit = true;
          hitOb = true;
          const idx = findOrInsertControlIndex(segMid);
          const liftBonus = 0.65 + refine * 0.55;
          if (!isNearStem(midList[idx])) {
            pushPointOutOfBox(midList[idx], ob, liftBonus);
          }
          // Also push immediate neighbors if they are inside or right on the boundary of ob
          for (const nk of [idx - 1, idx + 1]) {
            if (nk < 0 || nk >= midList.length) continue;
            if (isNearStem(midList[nk])) continue;
            if (pointHitsBox(midList[nk], ob, 0.35)) {
              pushPointOutOfBox(midList[nk], ob, liftBonus * 0.8);
            }
          }
          break;
        }
        if (hitOb) continue;
      }

      // 3. Exact 3D segment-vs-segment wire collision check
      if (hasOtherWires) {
        const segMinXLoc = Math.min(a.x, b.x) - (minCenterDist + 0.9);
        const segMaxXLoc = Math.max(a.x, b.x) + (minCenterDist + 0.9);
        const segMinYLoc = Math.min(a.y, b.y) - (minCenterDist + 0.9);
        const segMaxYLoc = Math.max(a.y, b.y) + (minCenterDist + 0.9);
        const segMinZLoc = Math.min(a.z, b.z) - (minCenterDist + 0.9);
        const segMaxZLoc = Math.max(a.z, b.z) + (minCenterDist + 0.9);

        for (let wi = 0; wi < nearbyWires.length; wi++) {
          const other = nearbyWires[wi];
          if (
            other.maxX < segMinXLoc ||
            other.minX > segMaxXLoc ||
            other.maxY < segMinYLoc ||
            other.minY > segMaxYLoc ||
            other.maxZ < segMinZLoc ||
            other.minZ > segMaxZLoc
          ) {
            continue;
          }
          const d = closestDistSegToWirePolyline(a, b, other, myHitPt, otherHitPt);
          if (d < minCenterDist - 0.05) {
            // Skip tightly packed pin-header exit bundles (< 5.2mm from plug root) so adjacent 2.54mm headers stay smooth & parallel
            const rootClear = Math.min(myHitPt.distanceTo(p0), myHitPt.distanceTo(p3));
            if (rootClear < 5.2) continue;

            splineHit = true;
            const idx = findOrInsertControlIndex(myHitPt);
            const overlap = minCenterDist - d;
            const segDirX = b.x - a.x;
            const segDirZ = b.z - a.z;
            for (let k = Math.max(0, idx - 1); k <= Math.min(midList.length - 1, idx + 1); k++) {
              if (isNearStem(midList[k])) continue;
              if (Math.min(midList[k].distanceTo(p0), midList[k].distanceTo(p3)) < 4.5) continue;
              const weight = k === idx ? 0.92 : 0.52;
              separatePointFromWire(
                midList[k],
                otherHitPt,
                segDirX,
                segDirZ,
                overlap,
                weight,
                0.2 + refine * 0.18,
              );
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

