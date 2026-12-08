import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { COMPONENT_CATALOG, ESP32_BOARD_DIMS, getComponentFootprintMm } from './esp32Pinout';
import {
  BoardPose,
  CustomCutout,
  EnclosureConfig,
  EnclosureShapeProfile,
  PlacedComponent,
  WireClipAnchor,
  WireConnection,
  WireRouteSpec,
} from './types';
import {
  clampEnclosureConfigToHardware,
  computeEnclosureCornerRadius,
  computeRequiredInnerHeightMm,
  computeScrewBossCenter,
  expandEnclosureForCornerClearance,
  getComponentFootprint,
  getEnclosureLipInsetMm,
  getEsp32Footprint,
  getRequiredHardwareEnvelope,
  isPointInsideInnerProfile,
} from './layoutPhysics';
import { evaluateWireEnclosureFit, resolveCircuitWirePaths } from './wireOrganizer';

export const DEFAULT_BOARD_POSE: BoardPose = {
  xMm: -26,
  zMm: 0,
  rotationDeg: 0,
};

export const DEFAULT_ENCLOSURE_CONFIG: EnclosureConfig = {
  style: 'snap_fit',
  shapeProfile: 'rounded_rect',
  lidStyle: 'solid',
  pcbMountType: 'snap_rails',
  pcbScrewSize: 'M2_5',
  componentBracketStyle: 'auto_cradle',
  includeComponentBrackets: true,
  mountAccessory: 'none',
  cableExitSide: 'none',
  cableExitWidthMm: 10,
  innerWidthMm: 112,
  innerLengthMm: 94,
  innerHeightMm: 26,
  offsetXMm: 2,
  offsetZMm: 0,
  slopeDropMm: 8,
  wallThicknessMm: 2.4,
  floorThicknessMm: 2.2,
  cornerRadiusMm: 4.5,
  toleranceMm: 0.25,
  standoffHeightMm: 5.5,
  lidThicknessMm: 2.2,
  lipHeightMm: 2.8,
  includeUsbCutout: true,
  usbCutoutOffsetXMm: 0,
  usbCutoutWidthMm: 11.4,
  usbCutoutHeightMm: 6.2,
  includeVentSlots: true,
  ventCount: 4,
  includePcbStandoffs: true,
  autoComponentCutouts: true,
  caseColorHex: '#334155',
  lidColorHex: '#EA580C',
  translucentLid: false,
  customCutouts: [],
};

export interface EnclosureLayoutBounds {
  innerWidthMm: number;
  innerLengthMm: number;
  innerHeightMm: number;
  frontInnerHeightMm: number;
  outerWidthMm: number;
  outerLengthMm: number;
  outerHeightMm: number;
  centerXMm: number;
  centerZMm: number;
  pcbOffsetXMm: number;
  pcbOffsetZMm: number;
  lidLengthMm: number;
  lidTiltRad: number;
  lidPivotY: number;
}

/**
 * Convenience helper invoked ONLY when the user explicitly clicks "Auto-Fit to Circuit".
 */
export function computeAutoFitEnclosurePatch(
  boardPose: BoardPose,
  components: PlacedComponent[],
  current: EnclosureConfig,
  boardPresent = true,
  wireOptions?: {
    extraWires?: WireConnection[];
    wireRoutes?: Record<string, WireRouteSpec>;
    wireClips?: WireClipAnchor[];
  },
): Partial<EnclosureConfig> {
  const hasLip =
    current.style !== 'open_frame' &&
    current.style !== 'screw_lid' &&
    current.style !== 'sloped_console' &&
    current.lidStyle !== 'none';
  const sideClear = current.style === 'screw_lid' ? 6.5 : hasLip ? 5.2 : 4.4;
  const env = getRequiredHardwareEnvelope(boardPose, boardPresent, components, sideClear);

  if (env.empty) {
    return {
      innerWidthMm: 52,
      innerLengthMm: 68,
      innerHeightMm: 22,
      offsetXMm: 0,
      offsetZMm: 0,
      usbCutoutOffsetXMm: 0,
    };
  }

  const offsetXMm = Math.round((env.minX + env.maxX) / 2);
  const offsetZMm = Math.round((env.minZ + env.maxZ) / 2);
  const baseW = Math.round(Math.max(38, env.minInnerWidthMm));
  const baseL = Math.round(Math.max(56, env.minInnerLengthMm));

  const cornerExpanded = expandEnclosureForCornerClearance(
    baseW,
    baseL,
    offsetXMm,
    offsetZMm,
    current,
    env,
    hasLip ? 3.4 : 2.6,
  );

  const reqH = computeRequiredInnerHeightMm(
    {
      ...current,
      innerLengthMm: cornerExpanded.innerLengthMm,
      offsetZMm,
    },
    env,
  );

  const clamped = clampEnclosureConfigToHardware(
    {
      ...current,
      innerWidthMm: cornerExpanded.innerWidthMm,
      innerLengthMm: cornerExpanded.innerLengthMm,
      innerHeightMm: Math.max(20, reqH + 2),
      offsetXMm,
      offsetZMm,
    },
    boardPose,
    boardPresent,
    components,
  );

  let fitted: EnclosureConfig = { ...clamped };

  if (wireOptions) {
    // Pass 1: Measure full natural wire footprint (including any pre-organized perimeter waypoints & rigid plug tails)
    const freeResolved = resolveCircuitWirePaths({
      boardPose,
      boardPresent,
      components,
      extraWires: wireOptions.extraWires ?? [],
      wireRoutes: wireOptions.wireRoutes,
      wireClips: wireOptions.wireClips,
      enclosureConfig: undefined,
    });

    if (freeResolved.wires.length > 0) {
      let minX = env.minX;
      let maxX = env.maxX;
      let minZ = env.minZ;
      let maxZ = env.maxZ;
      for (const w of freeResolved.wires) {
        for (const pt of w.polyline.points) {
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.z < minZ) minZ = pt.z;
          if (pt.z > maxZ) maxZ = pt.z;
        }
        const p0Tail = w.portStartPos.clone().addScaledVector(w.startNormal, w.startTailMm);
        const p3Tail = w.portEndPos.clone().addScaledVector(w.endNormal, w.endTailMm);
        for (const tp of [w.portStartPos, p0Tail, p3Tail, w.portEndPos]) {
          if (tp.x < minX) minX = tp.x;
          if (tp.x > maxX) maxX = tp.x;
          if (tp.z < minZ) minZ = tp.z;
          if (tp.z > maxZ) maxZ = tp.z;
        }
      }

      const wireSidePad = current.style === 'screw_lid' ? 7.2 : hasLip ? 5.2 : 3.8;
      const combinedW = Math.ceil(Math.max(fitted.innerWidthMm, maxX - minX + wireSidePad * 2));
      const combinedL = Math.ceil(Math.max(fitted.innerLengthMm, maxZ - minZ + wireSidePad * 2));
      const combinedOffX = Math.round((minX + maxX) / 2);
      const combinedOffZ = Math.round((minZ + maxZ) / 2);
      const wireExpanded = expandEnclosureForCornerClearance(
        Math.min(360, combinedW),
        Math.min(360, combinedL),
        combinedOffX,
        combinedOffZ,
        current,
        {
          ...env,
          minX,
          maxX,
          minZ,
          maxZ,
        },
        hasLip ? 3.4 : 2.6,
      );

      fitted = clampEnclosureConfigToHardware(
        {
          ...fitted,
          innerWidthMm: Math.min(360, Math.max(fitted.innerWidthMm, wireExpanded.innerWidthMm)),
          innerLengthMm: Math.min(360, Math.max(fitted.innerLengthMm, wireExpanded.innerLengthMm)),
          offsetXMm: combinedOffX,
          offsetZMm: combinedOffZ,
        },
        boardPose,
        boardPresent,
        components,
      );
    }

    // Pass 2 & 3: Resolve wires inside candidate enclosure and expand any remaining wall/boss/lid interference
    for (let pass = 0; pass < 2; pass++) {
      const resolvedWires = resolveCircuitWirePaths({
        boardPose,
        boardPresent,
        components,
        extraWires: wireOptions.extraWires ?? [],
        wireRoutes: wireOptions.wireRoutes,
        wireClips: wireOptions.wireClips,
        enclosureConfig: fitted,
      });
      const fitReport = evaluateWireEnclosureFit(
        resolvedWires.wires,
        fitted,
        boardPose,
        boardPresent,
        components,
      );

      let changed = false;
      if (fitReport.requiredInnerHeightForWiresMm > fitted.innerHeightMm) {
        fitted = {
          ...fitted,
          innerHeightMm: Math.min(160, Math.ceil(fitReport.requiredInnerHeightForWiresMm)),
        };
        changed = true;
      }

      let maxWallPenX = 0;
      let maxWallPenZ = 0;
      let maxBossPen = 0;
      let maxRoofPen = 0;
      for (const issue of fitReport.collidingSegments) {
        if (issue.blockingPart === 'wall') {
          const ex = Math.abs(issue.xMm - fitted.offsetXMm);
          const ez = Math.abs(issue.zMm - fitted.offsetZMm);
          if (ex >= fitted.innerWidthMm / 2 - 4) {
            maxWallPenX = Math.max(maxWallPenX, issue.penetrationMm);
          }
          if (ez >= fitted.innerLengthMm / 2 - 4) {
            maxWallPenZ = Math.max(maxWallPenZ, issue.penetrationMm);
          }
          if (maxWallPenX === 0 && maxWallPenZ === 0) {
            maxWallPenX = Math.max(maxWallPenX, issue.penetrationMm);
            maxWallPenZ = Math.max(maxWallPenZ, issue.penetrationMm);
          }
        } else if (issue.blockingPart === 'screw_boss') {
          maxBossPen = Math.max(maxBossPen, issue.penetrationMm);
        } else {
          maxRoofPen = Math.max(maxRoofPen, issue.penetrationMm);
        }
      }

      if (maxWallPenX > 0 || maxBossPen > 0) {
        const addW = Math.ceil(Math.max(maxWallPenX, maxBossPen) * 2 + 4);
        fitted = {
          ...fitted,
          innerWidthMm: Math.min(360, fitted.innerWidthMm + addW),
        };
        changed = true;
      }
      if (maxWallPenZ > 0 || maxBossPen > 0) {
        const addL = Math.ceil(Math.max(maxWallPenZ, maxBossPen) * 2 + 4);
        fitted = {
          ...fitted,
          innerLengthMm: Math.min(360, fitted.innerLengthMm + addL),
        };
        changed = true;
      }
      if (maxRoofPen > 0) {
        fitted = {
          ...fitted,
          innerHeightMm: Math.min(160, fitted.innerHeightMm + Math.ceil(maxRoofPen + 2)),
        };
        changed = true;
      }

      if (!changed) break;
      fitted = clampEnclosureConfigToHardware(fitted, boardPose, boardPresent, components);
    }
  }

  return {
    innerWidthMm: fitted.innerWidthMm,
    innerLengthMm: fitted.innerLengthMm,
    innerHeightMm: fitted.innerHeightMm,
    offsetXMm: fitted.offsetXMm,
    offsetZMm: fitted.offsetZMm,
    usbCutoutOffsetXMm: Math.round((boardPresent ? boardPose.xMm : fitted.offsetXMm) - fitted.offsetXMm),
  };
}

export function computeEnclosureBounds(
  config: EnclosureConfig,
  boardPose: BoardPose = { xMm: 0, zMm: 0, rotationDeg: 0 },
): EnclosureLayoutBounds {
  const innerWidthMm = Math.max(34, config.innerWidthMm);
  const innerLengthMm = Math.max(50, config.innerLengthMm);
  const rawInnerHeight = Math.max(14, config.innerHeightMm);
  const innerHeightMm =
    config.style === 'open_frame' ? Math.min(rawInnerHeight, 18) : rawInnerHeight;

  const maxDrop = Math.max(0, innerHeightMm - 10);
  const drop =
    config.style === 'sloped_console'
      ? Math.max(0, Math.min(config.slopeDropMm, maxDrop))
      : 0;
  const frontInnerHeightMm = innerHeightMm - drop;

  const w = Math.max(1.2, config.wallThicknessMm);
  const floorT = Math.max(1.2, config.floorThicknessMm);
  const hasLid = config.style !== 'open_frame' && config.lidStyle !== 'none';
  const lidT = hasLid ? Math.max(1.2, config.lidThicknessMm) : 0;

  const outerWidthMm = innerWidthMm + 2 * w;
  const outerLengthMm = innerLengthMm + 2 * w;
  const outerHeightMm = innerHeightMm + floorT + lidT;

  const centerXMm = config.offsetXMm;
  const centerZMm = config.offsetZMm;

  const lidTiltRad = drop > 0 ? Math.atan2(drop, outerLengthMm) : 0;
  const lidLengthMm = drop > 0 ? Math.hypot(outerLengthMm, drop) : outerLengthMm;
  const lidPivotY = floorT + (innerHeightMm + frontInnerHeightMm) / 2;

  return {
    innerWidthMm,
    innerLengthMm,
    innerHeightMm,
    frontInnerHeightMm,
    outerWidthMm,
    outerLengthMm,
    outerHeightMm,
    centerXMm,
    centerZMm,
    pcbOffsetXMm: boardPose.xMm - centerXMm,
    pcbOffsetZMm: boardPose.zMm - centerZMm,
    lidLengthMm,
    lidTiltRad,
    lidPivotY,
  };
}

function resolveEffectiveCornerRadius(
  cornerRadius: number,
  width: number,
  height: number,
  profile: EnclosureShapeProfile,
  minWallInset = 2.0,
): number {
  const maxR = Math.max(1.5, Math.min(width / 2 - minWallInset, height / 2 - minWallInset));
  if (profile === 'pill_stadium') {
    return Math.max(1.5, Math.min(maxR, Math.min(width, height) * 0.42));
  }
  if (profile === 'chamfered_oct') {
    return Math.max(1.5, Math.min(cornerRadius, maxR, Math.min(width, height) * 0.35));
  }
  return Math.max(1.0, Math.min(cornerRadius, maxR, Math.min(width, height) * 0.42));
}

function makePerimeterShape(
  width: number,
  height: number,
  cornerRadius: number,
  profile: EnclosureShapeProfile,
): THREE.Shape {
  const r = resolveEffectiveCornerRadius(cornerRadius, width, height, profile, 0.5);
  const hw = width / 2;
  const hh = height / 2;
  const s = new THREE.Shape();

  if (profile === 'chamfered_oct') {
    s.moveTo(-hw + r, -hh);
    s.lineTo(hw - r, -hh);
    s.lineTo(hw, -hh + r);
    s.lineTo(hw, hh - r);
    s.lineTo(hw - r, hh);
    s.lineTo(-hw + r, hh);
    s.lineTo(-hw, hh - r);
    s.lineTo(-hw, -hh + r);
    s.closePath();
    return s;
  }

  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  if (r > 0.05) s.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  s.lineTo(hw, hh - r);
  if (r > 0.05) s.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  s.lineTo(-hw + r, hh);
  if (r > 0.05) s.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hh + r);
  if (r > 0.05) s.absarc(-hw + r, -hh + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

function makeRectPath(
  cx: number,
  cy: number,
  w: number,
  h: number,
  radius = 0,
): THREE.Path {
  const r = Math.max(0, Math.min(radius, w / 2 - 0.15, h / 2 - 0.15));
  const hw = w / 2;
  const hh = h / 2;
  const p = new THREE.Path();
  if (r > 0.1) {
    p.absarc(cx - hw + r, cy - hh + r, r, -Math.PI / 2, -Math.PI, true);
    p.absarc(cx - hw + r, cy + hh - r, r, Math.PI, Math.PI / 2, true);
    p.absarc(cx + hw - r, cy + hh - r, r, Math.PI / 2, 0, true);
    p.absarc(cx + hw - r, cy - hh + r, r, 0, -Math.PI / 2, true);
  } else {
    p.moveTo(cx - hw, cy - hh);
    p.lineTo(cx - hw, cy + hh);
    p.lineTo(cx + hw, cy + hh);
    p.lineTo(cx + hw, cy - hh);
  }
  p.closePath();
  return p;
}

function makeRotatedRectPath(
  cx: number,
  cy: number,
  w: number,
  h: number,
  rotRad: number,
  radius = 0.8,
): THREE.Path {
  if (Math.abs(rotRad) < 0.015) {
    return makeRectPath(cx, cy, w, h, radius);
  }
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.max(0, Math.min(radius, hw - 0.1, hh - 0.1));
  const c = Math.cos(rotRad);
  const s = Math.sin(rotRad);
  const toWorld = (lx: number, ly: number): [number, number] => [
    cx + lx * c - ly * s,
    cy + lx * s + ly * c,
  ];
  // Clockwise corner-chamfered path (for Shape holes)
  const pts: Array<[number, number]> =
    r > 0.15
      ? [
          toWorld(-hw + r, -hh),
          toWorld(-hw, -hh + r),
          toWorld(-hw, hh - r),
          toWorld(-hw + r, hh),
          toWorld(hw - r, hh),
          toWorld(hw, hh - r),
          toWorld(hw, -hh + r),
          toWorld(hw - r, -hh),
        ]
      : [
          toWorld(-hw, -hh),
          toWorld(-hw, hh),
          toWorld(hw, hh),
          toWorld(hw, -hh),
        ];
  const p = new THREE.Path();
  p.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    p.lineTo(pts[i][0], pts[i][1]);
  }
  p.closePath();
  return p;
}

function makeCirclePath(cx: number, cy: number, radius: number): THREE.Path {
  const p = new THREE.Path();
  p.absarc(cx, cy, Math.max(0.2, radius), 0, Math.PI * 2, true);
  return p;
}

function normalizeGeo(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  nonIndexed.computeVertexNormals();
  if (!nonIndexed.getAttribute('uv')) {
    const count = nonIndexed.getAttribute('position').count;
    nonIndexed.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return nonIndexed;
}

function createEmptyNormalizedGeo(): THREE.BufferGeometry {
  const empty = new THREE.BufferGeometry();
  empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
  empty.setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
  empty.setAttribute('uv', new THREE.Float32BufferAttribute([], 2));
  return empty;
}

function makeBoxGeo(
  w: number,
  h: number,
  d: number,
  x = 0,
  yBottom = 0,
  z = 0,
  rotY = 0,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(0, h / 2, 0);
  if (rotY !== 0) g.rotateY(rotY);
  g.translate(x, yBottom, z);
  return normalizeGeo(g);
}

function extrudeXZ(
  shape: THREE.Shape,
  heightY: number,
  yBottom = 0,
  bevel = 0,
): THREE.BufferGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: heightY,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: bevel > 0 ? 2 : 0,
    curveSegments: 10,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, yBottom, 0);
  return normalizeGeo(geo);
}

interface WallHoleSpec {
  cx: number;
  cy: number;
  w: number;
  h: number;
  shape: 'rect' | 'circle' | 'slot';
  r?: number;
}

function addWallWithHoles(
  width: number,
  heightLeft: number,
  heightRight: number,
  thickness: number,
  holes: WallHoleSpec[],
  transform: (g: THREE.BufferGeometry) => void,
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const hw = width / 2;
  shape.moveTo(-hw, 0);
  shape.lineTo(hw, 0);
  shape.lineTo(hw, heightRight);
  shape.lineTo(-hw, heightLeft);
  shape.closePath();

  const minWallH = Math.min(heightLeft, heightRight);
  for (const h of holes) {
    const localTop =
      heightLeft + ((h.cx + hw) / Math.max(1, width)) * (heightRight - heightLeft);
    const maxAllowedTop = Math.max(4, localTop - 1.5);
    const safeCx = Math.max(-hw + 1.5, Math.min(hw - 1.5, h.cx));

    if (h.shape === 'circle') {
      const r = Math.min(h.r ?? h.w / 2, minWallH / 2 - 0.8, width / 2 - 1);
      const safeCy = Math.max(r + 1.0, Math.min(maxAllowedTop - r, h.cy));
      if (r > 0.4) shape.holes.push(makeCirclePath(safeCx, safeCy, r));
    } else {
      const w = Math.min(h.w, Math.max(1, width - 3));
      const hh = Math.min(h.h, Math.max(1, maxAllowedTop - 2));
      const safeCy = Math.max(hh / 2 + 0.8, Math.min(maxAllowedTop - hh / 2, h.cy));
      const radius = h.shape === 'slot' ? hh / 2 : Math.min(1.0, hh * 0.25);
      shape.holes.push(makeRectPath(safeCx, safeCy, w, hh, radius));
    }
  }

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 10,
  });
  geo.translate(0, 0, -thickness / 2);
  transform(geo);
  return normalizeGeo(geo);
}

function buildCornerGeometry(
  profile: EnclosureShapeProfile,
  rOut: number,
  wallT: number,
  height: number,
  yBottom: number,
): THREE.BufferGeometry {
  const rIn = Math.max(0.2, rOut - wallT);
  const cornerShape = new THREE.Shape();

  if (profile === 'chamfered_oct') {
    const innerInset = Math.max(0.1, rOut - wallT * Math.SQRT2);
    cornerShape.moveTo(innerInset, 0);
    cornerShape.lineTo(rOut, 0);
    cornerShape.lineTo(0, rOut);
    cornerShape.lineTo(0, innerInset);
    cornerShape.closePath();
  } else {
    cornerShape.moveTo(rIn, 0);
    cornerShape.lineTo(rOut, 0);
    cornerShape.absarc(0, 0, rOut, 0, Math.PI / 2, false);
    cornerShape.lineTo(0, rIn);
    cornerShape.absarc(0, 0, rIn, Math.PI / 2, 0, true);
    cornerShape.closePath();
  }

  return extrudeXZ(cornerShape, height, yBottom);
}

function isPointInsideRect(
  px: number,
  py: number,
  cx: number,
  cy: number,
  w: number,
  h: number,
): boolean {
  return Math.abs(px - cx) < w / 2 && Math.abs(py - cy) < h / 2;
}

/**
 * Builds printable mounts, PCB retention clips/clamps, component cradles, cable channels,
 * and external mounting hardware (Wall Tabs, DIN Rail, Zip-Tie Anchors, VESA 75, Desk Feet).
 */
function buildPrintableMountsGeometry(
  config: EnclosureConfig,
  bounds: EnclosureLayoutBounds,
  components: PlacedComponent[],
  boardPose: BoardPose,
  boardPresent: boolean,
): THREE.BufferGeometry {
  const mountParts: THREE.BufferGeometry[] = [];
  const floorT = Math.max(1.2, config.floorThicknessMm);
  const standoffH = Math.max(1.0, config.standoffHeightMm);
  const innerW = bounds.innerWidthMm;
  const innerL = bounds.innerLengthMm;
  const outerW = bounds.outerWidthMm;
  const outerL = bounds.outerLengthMm;

  const transformBoardPoint = (lx: number, lz: number, bRad: number) => {
    const cos = Math.cos(bRad);
    const sin = Math.sin(bRad);
    return {
      x: bounds.pcbOffsetXMm + lx * cos + lz * sin,
      z: bounds.pcbOffsetZMm - lx * sin + lz * cos,
    };
  };

  const screwDim =
    config.pcbScrewSize === 'M2'
      ? { holeR: 0.95, bossR: 2.35, collarR: 3.35 }
      : config.pcbScrewSize === 'M3'
        ? { holeR: 1.45, bossR: 3.15, collarR: 4.35 }
        : { holeR: 1.15, bossR: 2.65, collarR: 3.7 };

  // 1. ESP32 PCB Mounts (Standoffs, Snap Rails, Slide Cradle, or Screw Clamps)
  if (boardPresent && config.includePcbStandoffs && standoffH > 0.5) {
    const bRad = (boardPose.rotationDeg * Math.PI) / 180;
    const espW = ESP32_BOARD_DIMS.widthMm;
    const espL = ESP32_BOARD_DIMS.lengthMm;
    const pcbT = ESP32_BOARD_DIMS.pcbThicknessMm;

    if (config.pcbMountType === 'standoff_m25' || config.pcbMountType === 'screw_clamps') {
      const holeX = espW / 2 - ESP32_BOARD_DIMS.mountingHoleInsetMm;
      const holeZ = espL / 2 - ESP32_BOARD_DIMS.mountingHoleInsetMm;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const p = transformBoardPoint(sx * holeX, sz * holeZ, bRad);
          if (Math.abs(p.x) < innerW / 2 - 2.2 && Math.abs(p.z) < innerL / 2 - 2.2) {
            const collar = new THREE.Shape();
            collar.absarc(0, 0, screwDim.collarR, 0, Math.PI * 2, false);
            collar.holes.push(makeCirclePath(0, 0, screwDim.holeR));
            const collarGeo = extrudeXZ(collar, 1.4, floorT);
            collarGeo.translate(p.x, 0, p.z);
            mountParts.push(collarGeo);

            const stShape = new THREE.Shape();
            stShape.absarc(0, 0, screwDim.bossR, 0, Math.PI * 2, false);
            stShape.holes.push(makeCirclePath(0, 0, screwDim.holeR));
            const stGeo = extrudeXZ(stShape, standoffH, floorT);
            stGeo.translate(p.x, 0, p.z);
            mountParts.push(stGeo);
          }
        }
      }

      if (config.pcbMountType === 'screw_clamps') {
        // Twin lateral clamp ears + bridge bars locking PCB down over standoffs
        for (const side of [-1, 1]) {
          const earP = transformBoardPoint(side * (espW / 2 + screwDim.bossR + 0.4), 0, bRad);
          if (Math.abs(earP.x) < innerW / 2 - 1.8 && Math.abs(earP.z) < innerL / 2 - 3) {
            const boss = new THREE.Shape();
            boss.absarc(0, 0, screwDim.bossR + 0.3, 0, Math.PI * 2, false);
            boss.holes.push(makeCirclePath(0, 0, screwDim.holeR));
            const bossGeo = extrudeXZ(boss, standoffH + pcbT, floorT);
            bossGeo.translate(earP.x, 0, earP.z);
            mountParts.push(bossGeo);

            // Clamp bridge ear overlapping PCB edge by 2mm
            const bridgeP = transformBoardPoint(side * (espW / 2 + 0.6), 0, bRad);
            mountParts.push(
              makeBoxGeo(5.6, 1.8, 7.5, bridgeP.x, floorT + standoffH + pcbT + 0.1, bridgeP.z, bRad),
            );
          }
        }
      }
    } else if (config.pcbMountType === 'snap_rails') {
      for (const side of [-1, 1]) {
        const railOffsetX = side * (espW / 2 + 1.25);
        const p = transformBoardPoint(railOffsetX, 0, bRad);
        if (Math.abs(p.x) < innerW / 2 - 1.5 && Math.abs(p.z) < innerL / 2 - 2) {
          const shelfP = transformBoardPoint(side * (espW / 2 - 0.5), 0, bRad);
          mountParts.push(makeBoxGeo(2.8, standoffH, espL - 4, shelfP.x, floorT, shelfP.z, bRad));
          mountParts.push(
            makeBoxGeo(2.0, standoffH + pcbT + 1.6, espL - 4, p.x, floorT, p.z, bRad),
          );
          for (const zHook of [-14, 14]) {
            const hp = transformBoardPoint(side * (espW / 2 + 0.1), zHook, bRad);
            mountParts.push(
              makeBoxGeo(2.6, 1.3, 6.5, hp.x, floorT + standoffH + pcbT + 0.25, hp.z, bRad),
            );
          }
        }
      }
      for (const endZ of [-1, 1]) {
        const ep = transformBoardPoint(0, endZ * (espL / 2 + 1.1), bRad);
        if (Math.abs(ep.x) < innerW / 2 - 2 && Math.abs(ep.z) < innerL / 2 - 1.2) {
          mountParts.push(makeBoxGeo(16, standoffH + pcbT, 1.8, ep.x, floorT, ep.z, bRad));
        }
      }
    } else {
      // 'slide_cradle': Slotted card cradle tray with rear end stop + side ledges
      const trayP = transformBoardPoint(0, 0, bRad);
      if (Math.abs(trayP.x) < innerW / 2 - 2 && Math.abs(trayP.z) < innerL / 2 - 2) {
        mountParts.push(makeBoxGeo(espW + 3.2, 1.6, espL + 2.4, trayP.x, floorT, trayP.z, bRad));
        for (const side of [-1, 1]) {
          const lp = transformBoardPoint(side * (espW / 2 + 1.0), 0, bRad);
          mountParts.push(
            makeBoxGeo(2.2, standoffH + pcbT + 1.8, espL + 2.4, lp.x, floorT, lp.z, bRad),
          );
          const lipP = transformBoardPoint(side * (espW / 2 - 0.1), 0, bRad);
          mountParts.push(
            makeBoxGeo(2.0, 1.2, espL - 2, lipP.x, floorT + standoffH + pcbT + 0.2, lipP.z, bRad),
          );
        }
        const stopP = transformBoardPoint(0, -(espL / 2 + 1.1), bRad);
        mountParts.push(
          makeBoxGeo(espW + 3.2, standoffH + pcbT + 1.6, 2.2, stopP.x, floorT, stopP.z, bRad),
        );
      }
    }
  }

  // 2. Per-Component Printable Brackets, PCB Screw-Hole Standoffs, Snap Clip Pillars & Cable Routing Channels
  const bracketStyle = config.componentBracketStyle ?? 'auto_cradle';
  if (config.includeComponentBrackets) {
    for (const comp of components) {
      const spec = COMPONENT_CATALOG[comp.type];
      if (spec.category === 'prop') continue;
      const cx = comp.xMm - bounds.centerXMm;
      const cz = comp.zMm - bounds.centerZMm;
      const rad = (comp.rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const toLocal = (lx: number, lz: number) => ({
        x: cx + lx * cos + lz * sin,
        z: cz - lx * sin + lz * cos,
      });

      const fp = getComponentFootprintMm(comp);
      const halfW = fp.width / 2;
      const halfL = fp.length / 2;
      if (Math.abs(cx) > innerW / 2 - 2 || Math.abs(cz) > innerL / 2 - 2) continue;

      if (bracketStyle === 'pcb_screw_holes') {
        const holes = spec.mountingHolesMm;
        const postH =
          comp.type === 'servo'
            ? standoffH + comp.yMm + 12.0
            : Math.max(2.0, standoffH + comp.yMm);

        if (holes && holes.length > 0) {
          for (const hole of holes) {
            const p = toLocal(hole.xMm, hole.zMm);
            if (
              Math.abs(p.x) < innerW / 2 - screwDim.bossR - 0.5 &&
              Math.abs(p.z) < innerL / 2 - screwDim.bossR - 0.5
            ) {
              const collar = new THREE.Shape();
              collar.absarc(0, 0, screwDim.collarR, 0, Math.PI * 2, false);
              collar.holes.push(makeCirclePath(0, 0, screwDim.holeR));
              const collarGeo = extrudeXZ(collar, 1.3, floorT);
              collarGeo.translate(p.x, 0, p.z);
              mountParts.push(collarGeo);

              const boss = new THREE.Shape();
              boss.absarc(0, 0, screwDim.bossR, 0, Math.PI * 2, false);
              boss.holes.push(makeCirclePath(0, 0, screwDim.holeR));
              const bossGeo = extrudeXZ(boss, postH, floorT);
              bossGeo.translate(p.x, 0, p.z);
              mountParts.push(bossGeo);
            }
          }
        } else {
          // Edge screw-down bosses for parts without integrated PCB mounting holes
          const spanX = halfW + screwDim.bossR + 0.4;
          for (const sx of [-1, 1]) {
            const p = toLocal(sx * spanX, 0);
            if (Math.abs(p.x) < innerW / 2 - 1.5 && Math.abs(p.z) < innerL / 2 - 1.5) {
              const boss = new THREE.Shape();
              boss.absarc(0, 0, screwDim.bossR, 0, Math.PI * 2, false);
              boss.holes.push(makeCirclePath(0, 0, screwDim.holeR));
              const bossGeo = extrudeXZ(boss, postH + 1.4, floorT);
              bossGeo.translate(p.x, 0, p.z);
              mountParts.push(bossGeo);
            }
          }
          mountParts.push(
            makeBoxGeo(Math.max(4, halfW * 1.4), Math.max(1.2, postH * 0.45), 3.0, cx, floorT, cz, rad),
          );
        }
        continue;
      }

      if (bracketStyle === 'clip_pillars') {
        // Universal 4-corner spring clip pillars + overhang retention hooks for tool-less snap-in
        const postH = Math.min(standoffH + 3.2, Math.max(5.5, fp.height * 0.45 + 3));
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const p = toLocal(sx * (halfW + 0.9), sz * (halfL - 2.0));
            if (Math.abs(p.x) < innerW / 2 - 1.2 && Math.abs(p.z) < innerL / 2 - 1.2) {
              mountParts.push(makeBoxGeo(1.8, postH, 4.2, p.x, floorT, p.z, rad));
              const hook = toLocal(sx * (halfW - 0.1), sz * (halfL - 2.0));
              mountParts.push(makeBoxGeo(2.2, 1.2, 4.2, hook.x, floorT + postH - 0.2, hook.z, rad));
            }
          }
        }
        // Under-module support pad rib
        mountParts.push(makeBoxGeo(Math.max(4, halfW * 1.1), Math.max(1.2, standoffH * 0.4), 2.8, cx, floorT, cz, rad));
        continue;
      }

      if (comp.type === 'breadboard') {
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const pX = toLocal(sx * (halfW + 1.2), sz * (halfL - 5));
            const pZ = toLocal(sx * (halfW - 5), sz * (halfL + 1.2));
            mountParts.push(makeBoxGeo(2.2, 5.2, 12, pX.x, floorT, pX.z, rad));
            mountParts.push(makeBoxGeo(12, 5.2, 2.2, pZ.x, floorT, pZ.z, rad));
          }
        }
      } else if (comp.type === 'hcsr04') {
        for (const sx of [-1, 1]) {
          const p = toLocal(sx * 19.5, 0);
          mountParts.push(makeBoxGeo(3.2, standoffH + 3.5, 22, p.x, floorT, p.z, rad));
        }
        const backBar = toLocal(0, -10.8);
        mountParts.push(makeBoxGeo(44, standoffH + 2.5, 2.2, backBar.x, floorT, backBar.z, rad));
      } else if (comp.type === 'servo') {
        for (const sx of [-1, 1]) {
          const p = toLocal(sx * 13.8, 0);
          mountParts.push(makeBoxGeo(4.2, standoffH + 14.5, 13.0, p.x, floorT, p.z, rad));
        }
      } else if (comp.type === 'battery18650') {
        for (const sz of [-24, 24]) {
          for (const sx of [-1, 1]) {
            const p = toLocal(sx * (halfW + 1.1), sz);
            mountParts.push(makeBoxGeo(2.2, 9.5, 9.0, p.x, floorT, p.z, rad));
          }
          const baseBar = toLocal(0, sz);
          mountParts.push(makeBoxGeo(23, 1.4, 8.0, baseBar.x, floorT, baseBar.z, rad));
        }
      } else if (
        comp.type === 'oled' ||
        comp.type === 'lcd1602' ||
        comp.type === 'relay' ||
        comp.type === 'pir' ||
        comp.type === 'microsd'
      ) {
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const p = toLocal(sx * (halfW - 1.2), sz * (halfL - 1.2));
            if (Math.abs(p.x) < innerW / 2 - 1.5 && Math.abs(p.z) < innerL / 2 - 1.5) {
              mountParts.push(makeBoxGeo(3.4, standoffH, 3.4, p.x, floorT, p.z, rad));
              const clipP = toLocal(sx * (halfW + 0.9), sz * (halfL - 2.0));
              mountParts.push(makeBoxGeo(1.8, standoffH + 2.2, 5.5, clipP.x, floorT, clipP.z, rad));
            }
          }
        }
      } else {
        const cradleW = Math.max(6, fp.width + 2.4);
        const cradleL = Math.max(6, fp.length + 2.4);
        for (const sx of [-1, 1]) {
          const p = toLocal(sx * (cradleW / 2), 0);
          if (Math.abs(p.x) < innerW / 2 - 1.2 && Math.abs(p.z) < innerL / 2 - 1.2) {
            mountParts.push(
              makeBoxGeo(1.8, Math.min(standoffH + 2.0, 7.5), Math.min(14, cradleL), p.x, floorT, p.z, rad),
            );
          }
        }
      }

      // Extra cable-routing U-guides positioned neatly along wire path between module & ESP32
      if (bracketStyle === 'cable_channels' && boardPresent) {
        const midX = (cx + bounds.pcbOffsetXMm) / 2;
        const midZ = (cz + bounds.pcbOffsetZMm) / 2;
        const dist = Math.hypot(cx - bounds.pcbOffsetXMm, cz - bounds.pcbOffsetZMm);
        if (
          dist > 28 &&
          Math.abs(midX) < innerW / 2 - 5 &&
          Math.abs(midZ) < innerL / 2 - 5
        ) {
          const ang = Math.atan2(bounds.pcbOffsetXMm - cx, bounds.pcbOffsetZMm - cz);
          const sideX = Math.cos(ang) * 3.2;
          const sideZ = -Math.sin(ang) * 3.2;
          mountParts.push(makeBoxGeo(1.6, 5.0, 8.0, midX + sideX, floorT, midZ + sideZ, ang));
          mountParts.push(makeBoxGeo(1.6, 5.0, 8.0, midX - sideX, floorT, midZ - sideZ, ang));
          mountParts.push(makeBoxGeo(8.0, 1.4, 3.0, midX, floorT + 5.0, midZ, ang));
        }
      }
    }
  }

  // 3. Enclosure External Mounting Accessories & Feet
  if (config.mountAccessory === 'wall_tabs') {
    const earW = 12;
    const earL = 18;
    for (const side of [-1, 1]) {
      for (const zSign of [-1, 1]) {
        const earShape = makePerimeterShape(earW, earL, 3.5, 'rounded_rect');
        earShape.holes.push(makeCirclePath(0, 0, 2.1));
        const earGeo = extrudeXZ(earShape, Math.max(3.0, floorT), 0);
        earGeo.translate(
          side * (outerW / 2 + earW / 2 - 1),
          0,
          zSign * (outerL / 2 - earL / 2 - 4),
        );
        mountParts.push(earGeo);
      }
    }
  } else if (config.mountAccessory === 'din_rail_clip') {
    const clipW = Math.min(44, Math.max(26, outerW * 0.48));
    mountParts.push(makeBoxGeo(clipW, 3.2, 46, 0, -3.2, 0));
    mountParts.push(makeBoxGeo(clipW, 5.2, 4.2, 0, -8.4, 19.6));
    mountParts.push(makeBoxGeo(clipW, 2.4, 6.2, 0, -8.4, 16.5));
    mountParts.push(makeBoxGeo(clipW, 5.2, 3.6, 0, -8.4, -19.2));
    mountParts.push(makeBoxGeo(clipW * 0.72, 2.2, 5.5, 0, -8.4, -16.8));
    mountParts.push(makeBoxGeo(14, 2.4, 8.5, 0, -5.6, -24.5));
  } else if (config.mountAccessory === 'cable_tie_anchors') {
    const archX = Math.max(10, innerW / 2 - 6);
    const archZ = Math.max(10, innerL / 2 - 6);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = sx * archX;
        const pz = sz * archZ;
        mountParts.push(makeBoxGeo(2.0, 3.6, 2.4, px - 3.2, floorT, pz));
        mountParts.push(makeBoxGeo(2.0, 3.6, 2.4, px + 3.2, floorT, pz));
        mountParts.push(makeBoxGeo(8.4, 1.6, 2.4, px, floorT + 3.6, pz));
      }
    }
  } else if (config.mountAccessory === 'vesa_75') {
    // Standard 75x75mm VESA M4 mounting X-bracket attached cleanly below enclosure floor
    const plateShape = makePerimeterShape(86, 86, 6, 'rounded_rect');
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        plateShape.holes.push(makeCirclePath(sx * 37.5, sz * 37.5, 2.25));
      }
    }
    // Center weight-saving cutout
    plateShape.holes.push(makeRectPath(0, 0, 44, 44, 6));
    mountParts.push(extrudeXZ(plateShape, 3.4, -3.4));
  } else if (config.mountAccessory === 'desk_feet') {
    // 4 non-slip corner stand feet with slightly taller rear feet for ergonomic tilt
    const footX = Math.max(12, outerW / 2 - 8);
    const footZ = Math.max(12, outerL / 2 - 8);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const footH = sz < 0 ? 5.0 : 2.8;
        const pad = new THREE.Shape();
        pad.absarc(0, 0, 5.2, 0, Math.PI * 2, false);
        pad.holes.push(makeCirclePath(0, 0, 1.8));
        const g = extrudeXZ(pad, footH, -footH);
        g.translate(sx * footX, 0, sz * footZ);
        mountParts.push(g);
      }
    }
  }

  if (mountParts.length === 0) {
    return createEmptyNormalizedGeo();
  }

  const merged = mergeGeometries(mountParts, false);
  mountParts.forEach((g) => g.dispose());
  return merged;
}

export interface BuiltEnclosureGeometries {
  baseGeometry: THREE.BufferGeometry;
  lidGeometry: THREE.BufferGeometry;
  mountsGeometry: THREE.BufferGeometry;
  bounds: EnclosureLayoutBounds;
  warnings: string[];
}

export function buildEnclosureGeometries(
  config: EnclosureConfig,
  components: PlacedComponent[],
  boardPose: BoardPose = { xMm: 0, zMm: 0, rotationDeg: 0 },
  boardPresent = true,
): BuiltEnclosureGeometries {
  const bounds = computeEnclosureBounds(config, boardPose);
  const warnings: string[] = [];

  const w = Math.max(1.2, config.wallThicknessMm);
  const floorT = Math.max(1.2, config.floorThicknessMm);
  const hasLid = config.style !== 'open_frame' && config.lidStyle !== 'none';
  const lidT = hasLid ? Math.max(1.2, config.lidThicknessMm) : 0;
  const lipH = Math.max(1.0, config.lipHeightMm);

  if (w < 1.6) warnings.push('Wall thickness below 1.6mm may be fragile on FDM printers.');
  if (floorT < 1.6) warnings.push('Floor thickness below 1.6mm may warp on print bed.');
  if (config.toleranceMm < 0.15) warnings.push('Lid clearance below 0.15mm may cause a tight fit.');

  const outerW = bounds.outerWidthMm;
  const outerL = bounds.outerLengthMm;
  const innerW = bounds.innerWidthMm;
  const innerL = bounds.innerLengthMm;
  const backH = bounds.innerHeightMm;
  const frontH = bounds.frontInnerHeightMm;
  const cornerMetrics = computeEnclosureCornerRadius({
    shapeProfile: config.shapeProfile,
    cornerRadiusMm: config.cornerRadiusMm,
    innerWidthMm: innerW,
    innerLengthMm: innerL,
    wallThicknessMm: w,
  });
  const cornerR = cornerMetrics.outerCornerR;

  const baseParts: THREE.BufferGeometry[] = [];

  // 1. Floor Plate (with optional 'floor' custom cutouts)
  const floorShape = makePerimeterShape(outerW, outerL, cornerR, config.shapeProfile);
  for (const cc of config.customCutouts) {
    if (cc.surface !== 'floor') continue;
    const sx = cc.offsetXMm;
    const sy = -cc.offsetYMm;
    if (Math.abs(sx) > innerW / 2 - 2 || Math.abs(sy) > innerL / 2 - 2) continue;
    if (cc.shape === 'circle') {
      floorShape.holes.push(makeCirclePath(sx, sy, cc.diameterMm / 2));
    } else {
      const r = cc.shape === 'slot' ? Math.min(cc.widthMm, cc.heightMm) / 2 : 0.8;
      floorShape.holes.push(makeRectPath(sx, sy, cc.widthMm, cc.heightMm, r));
    }
  }
  baseParts.push(extrudeXZ(floorShape, floorT, 0));

  // Optional Flanged Mounting Ears
  if (config.style === 'flanged_mount') {
    const earW = 11;
    const earL = 16;
    for (const side of [-1, 1]) {
      for (const zSign of [-1, 1]) {
        const earShape = makePerimeterShape(earW, earL, 3, 'rounded_rect');
        earShape.holes.push(makeCirclePath(0, 0, 1.9));
        const earGeo = extrudeXZ(earShape, Math.max(2.6, floorT), 0);
        earGeo.translate(
          side * (outerW / 2 + earW / 2 - 1),
          0,
          zSign * (outerL / 2 - earL / 2 - 3),
        );
        baseParts.push(earGeo);
      }
    }
  }

  // Optional Desk Stand integrated rear kickstand fins (prints flat on Y=0 bed)
  if (config.style === 'desk_stand') {
    const finSpanX = Math.max(10, Math.min(outerW / 2 - 8, 28));
    const finH = Math.min(backH + floorT - 2, 18);
    const finShape = new THREE.Shape();
    finShape.moveTo(0, 0);
    finShape.lineTo(14, 0);
    finShape.lineTo(0, finH);
    finShape.closePath();
    for (const sx of [-1, 1]) {
      const fin = new THREE.ExtrudeGeometry(finShape, { depth: 3.2, bevelEnabled: false });
      fin.rotateY(Math.PI / 2);
      fin.translate(sx * finSpanX - 1.6, 0, -outerL / 2 - 13.5);
      baseParts.push(normalizeGeo(fin));
    }
    baseParts.push(makeBoxGeo(finSpanX * 2 + 3.2, 2.2, 6, 0, 0, -outerL / 2 - 11));
  }

  // 2. Perimeter Walls
  const collectWallHoles = (surface: CustomCutout['surface']): WallHoleSpec[] => {
    const list: WallHoleSpec[] = [];
    for (const c of config.customCutouts) {
      if (c.surface === surface) {
        list.push({
          cx: c.offsetXMm,
          cy: Math.max(2, c.offsetYMm),
          w: c.widthMm,
          h: c.heightMm,
          shape: c.shape,
          r: c.diameterMm / 2,
        });
      }
    }
    return list;
  };

  // Front Wall (+Z)
  const frontHoles = collectWallHoles('front');
  if (config.includeUsbCutout && boardPresent) {
    const usbY =
      (config.includePcbStandoffs ? config.standoffHeightMm : 0.5) +
      ESP32_BOARD_DIMS.pcbThicknessMm +
      1.8;
    frontHoles.push({
      cx: config.usbCutoutOffsetXMm,
      cy: usbY,
      w: Math.max(4, config.usbCutoutWidthMm),
      h: Math.max(2.5, config.usbCutoutHeightMm),
      shape: 'slot',
    });
  }
  const frontBackW = Math.max(4, outerW - cornerR * 2);
  baseParts.push(
    addWallWithHoles(frontBackW, frontH, frontH, w, frontHoles, (g) => {
      g.translate(0, floorT, outerL / 2 - w / 2);
    }),
  );

  // Back Wall (-Z)
  const backHoles = collectWallHoles('back');
  if (config.cableExitSide === 'back') {
    const cw = Math.max(5, Math.min(frontBackW - 4, config.cableExitWidthMm ?? 10));
    const ch = Math.max(4.5, Math.min(backH - 4, cw * 0.65));
    backHoles.push({ cx: 0, cy: ch / 2 + 1.2, w: cw, h: ch, shape: 'slot' });
  }
  baseParts.push(
    addWallWithHoles(frontBackW, backH, backH, w, backHoles, (g) => {
      g.rotateY(Math.PI);
      g.translate(0, floorT, -outerL / 2 + w / 2);
    }),
  );

  // Side Walls (-X Left, +X Right)
  const sideWallL = Math.max(4, outerL - cornerR * 2);
  const leftHoles = collectWallHoles('left');
  const rightHoles = collectWallHoles('right');

  const slopeEdgeOffset =
    config.style === 'sloped_console'
      ? ((backH - frontH) * (cornerR / Math.max(1, outerL)))
      : 0;
  const sideFrontH = frontH + slopeEdgeOffset;
  const sideBackH = backH - slopeEdgeOffset;

  if (config.cableExitSide === 'left') {
    const cw = Math.max(5, Math.min(sideWallL - 4, config.cableExitWidthMm ?? 10));
    const ch = Math.max(4.5, Math.min(Math.min(sideFrontH, sideBackH) - 4, cw * 0.65));
    leftHoles.push({ cx: 0, cy: ch / 2 + 1.2, w: cw, h: ch, shape: 'slot' });
  } else if (config.cableExitSide === 'right') {
    const cw = Math.max(5, Math.min(sideWallL - 4, config.cableExitWidthMm ?? 10));
    const ch = Math.max(4.5, Math.min(Math.min(sideFrontH, sideBackH) - 4, cw * 0.65));
    rightHoles.push({ cx: 0, cy: ch / 2 + 1.2, w: cw, h: ch, shape: 'slot' });
  }

  if (config.includeVentSlots && config.ventCount > 0 && Math.min(sideFrontH, sideBackH) >= 13) {
    const slots = Math.min(config.ventCount, Math.max(1, Math.floor((sideWallL - 8) / 6.5)));
    const slotH = Math.min(8, Math.min(sideFrontH, sideBackH) * 0.42);
    for (let i = 0; i < slots; i++) {
      const cx = -((slots - 1) * 6.2) / 2 + i * 6.2;
      if (config.cableExitSide !== 'left' || Math.abs(cx) > 7) {
        leftHoles.push({
          cx,
          cy: Math.min(sideFrontH, sideBackH) * 0.6,
          w: 2.2,
          h: slotH,
          shape: 'slot',
        });
      }
      if (config.cableExitSide !== 'right' || Math.abs(cx) > 7) {
        rightHoles.push({
          cx,
          cy: Math.min(sideFrontH, sideBackH) * 0.6,
          w: 2.2,
          h: slotH,
          shape: 'slot',
        });
      }
    }
  }

  baseParts.push(
    addWallWithHoles(sideWallL, sideBackH, sideFrontH, w, leftHoles, (g) => {
      g.rotateY(-Math.PI / 2);
      g.translate(-outerW / 2 + w / 2, floorT, 0);
    }),
  );
  baseParts.push(
    addWallWithHoles(sideWallL, sideFrontH, sideBackH, w, rightHoles, (g) => {
      g.rotateY(Math.PI / 2);
      g.translate(outerW / 2 - w / 2, floorT, 0);
    }),
  );

  // Exterior reinforcement ribs for split_ribbed architecture
  if (config.style === 'split_ribbed') {
    const ribH = Math.max(6, Math.min(frontH, backH) - 2);
    const ribCountSide = Math.max(2, Math.floor((sideWallL - 8) / 16));
    for (let i = 0; i < ribCountSide; i++) {
      const zPos = -((ribCountSide - 1) * 14) / 2 + i * 14;
      for (const sx of [-1, 1]) {
        baseParts.push(makeBoxGeo(1.3, ribH, 2.2, sx * (outerW / 2 + 0.55), floorT + 0.8, zPos));
      }
    }
    const ribCountBack = Math.max(2, Math.floor((frontBackW - 8) / 18));
    for (let i = 0; i < ribCountBack; i++) {
      const xPos = -((ribCountBack - 1) * 15) / 2 + i * 15;
      baseParts.push(makeBoxGeo(2.2, ribH, 1.3, xPos, floorT + 0.8, -(outerL / 2 + 0.55)));
    }
  }

  // Tangent Corner Walls
  const arcCenterX = outerW / 2 - cornerR;
  const arcCenterZ = outerL / 2 - cornerR;
  const backCornerGeo = buildCornerGeometry(config.shapeProfile, cornerR, w, backH, floorT);
  const frontCornerGeo =
    Math.abs(frontH - backH) < 0.01
      ? backCornerGeo
      : buildCornerGeometry(config.shapeProfile, cornerR, w, frontH, floorT);

  const cornerTransforms: Array<{ x: number; z: number; rotY: number; isFront: boolean }> = [
    { x: arcCenterX, z: -arcCenterZ, rotY: 0, isFront: false },
    { x: -arcCenterX, z: -arcCenterZ, rotY: Math.PI / 2, isFront: false },
    { x: -arcCenterX, z: arcCenterZ, rotY: Math.PI, isFront: true },
    { x: arcCenterX, z: arcCenterZ, rotY: -Math.PI / 2, isFront: true },
  ];
  for (const ct of cornerTransforms) {
    const cg = (ct.isFront ? frontCornerGeo : backCornerGeo).clone();
    cg.rotateY(ct.rotY);
    cg.translate(ct.x, 0, ct.z);
    baseParts.push(cg);
  }
  backCornerGeo.dispose();
  if (frontCornerGeo !== backCornerGeo) frontCornerGeo.dispose();

  // 3. Corner M3 Screw Bosses (profile-aware: follows rounded, chamfered, and pill/stadium inner corners)
  const bossRadius = 3.2;
  const { bossCenterX: bossInsetX, bossCenterZ: bossInsetZ } = computeScrewBossCenter(
    innerW,
    innerL,
    cornerMetrics.innerCornerR,
    cornerMetrics.innerChamferInset,
    config.shapeProfile,
    bossRadius,
  );
  if (config.style === 'screw_lid') {
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const bossShape = new THREE.Shape();
        bossShape.absarc(0, 0, bossRadius, 0, Math.PI * 2, false);
        bossShape.holes.push(makeCirclePath(0, 0, 1.4));
        const bossGeo = extrudeXZ(bossShape, backH - 0.2, floorT);
        bossGeo.translate(sx * bossInsetX, 0, sz * bossInsetZ);
        baseParts.push(bossGeo);
      }
    }
  }

  // Helper to verify a 2D footprint's 4 corners stay strictly inside inner cavity + corner profile + screw bosses + lip
  const innerCornerClearR = cornerMetrics.innerCornerR;
  const innerChamferInset = cornerMetrics.innerChamferInset;
  const lipInset = getEnclosureLipInsetMm(config);
  const isFootprintInsideCase = (fp: { xMm: number; zMm: number; halfW: number; halfL: number; heightMm: number }): { ok: boolean; heightOk: boolean } => {
    const minWallClear = 0.25 + lipInset;
    let ok = true;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const lx = fp.xMm + sx * fp.halfW - bounds.centerXMm;
        const lz = fp.zMm + sz * fp.halfL - bounds.centerZMm;
        if (
          !isPointInsideInnerProfile(
            lx,
            lz,
            innerW,
            innerL,
            innerCornerClearR,
            config.shapeProfile,
            config.style,
            minWallClear,
            innerChamferInset,
          )
        ) {
          ok = false;
        }
      }
    }

    let heightOk = true;
    if (hasLid) {
      const standoffH = config.includePcbStandoffs ? config.standoffHeightMm : 0.5;
      const lipDrop = config.style !== 'screw_lid' && config.style !== 'sloped_console' ? lipH : 0;
      for (const zEdge of [fp.zMm - fp.halfL, fp.zMm + fp.halfL]) {
        const zLocal = zEdge - bounds.centerZMm;
        const tSlope = Math.max(0, Math.min(1, (zLocal + innerL / 2) / Math.max(1, innerL)));
        const localRoofH = backH - tSlope * (backH - frontH);
        if (fp.heightMm + standoffH > localRoofH - lipDrop + 0.25) {
          heightOk = false;
        }
      }
    }

    return { ok, heightOk };
  };

  // Check if ESP32 board protrudes beyond enclosure walls, rounded corners, bosses, or roof
  if (boardPresent) {
    const espFp = getEsp32Footprint(boardPose);
    const check = isFootprintInsideCase(espFp);
    if (!check.ok || !check.heightOk) {
      warnings.push(
        !check.ok
          ? 'ESP32 board extends outside current enclosure inner walls or corners — widen or shift offset.'
          : 'ESP32 board height touches the enclosure lid — increase Inner Height.',
      );
    }
  }

  // Check ALL non-prop components regardless of whether a lid is enabled (so open_frame also reports wall/corner protrusions)
  const compChecks = new Map<string, { ok: boolean; heightOk: boolean }>();
  for (const comp of components) {
    const spec = COMPONENT_CATALOG[comp.type];
    if (!spec || spec.category === 'prop') continue;
    const compFp = getComponentFootprint(comp);
    const fpCheck = isFootprintInsideCase(compFp);
    compChecks.set(comp.id, fpCheck);
    if (!fpCheck.ok) {
      warnings.push(`${comp.label} extends close to or outside the enclosure wall/corner.`);
    } else if (!fpCheck.heightOk) {
      warnings.push(`${comp.label} is taller than the enclosure cavity at its position.`);
    }
  }

  // 4. Printable Mounts & Hardware Brackets
  const mountsGeometry = buildPrintableMountsGeometry(
    config,
    bounds,
    components,
    boardPose,
    boardPresent,
  );

  // 5. Top Lid Geometry (omitted for open_frame or lidStyle === 'none')
  let lidGeometry: THREE.BufferGeometry;
  if (!hasLid) {
    lidGeometry = createEmptyNormalizedGeo();
  } else {
    const lidParts: THREE.BufferGeometry[] = [];
    const lidLen = bounds.lidLengthMm;
    const lidShape = makePerimeterShape(outerW, lidLen, cornerR, config.shapeProfile);
    const occupiedZones: Array<{ x: number; y: number; w: number; h: number }> = [];

    if (config.style === 'screw_lid') {
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const hx = sx * bossInsetX;
          const hy = -sz * bossInsetZ;
          lidShape.holes.push(makeCirclePath(hx, hy, 1.65));
          occupiedZones.push({ x: hx, y: hy, w: 9, h: 9 });
        }
      }
    }

    for (const comp of components) {
      const spec = COMPONENT_CATALOG[comp.type];
      if (!spec || spec.category === 'prop') continue;
      const fpCheck = compChecks.get(comp.id) ?? { ok: true, heightOk: true };

      if (!config.autoComponentCutouts || !spec.cutoutHint) continue;

      const lx = comp.xMm - bounds.centerXMm;
      const lz = comp.zMm - bounds.centerZMm;
      const sx = lx;
      const sy = -lz / (Math.cos(bounds.lidTiltRad) || 1);

      if (!fpCheck.ok || Math.abs(sx) > innerW / 2 - 2 || Math.abs(sy) > lidLen / 2 - w - 2) {
        continue;
      }

      if (spec.cutoutHint.shape === 'circle') {
        const r = (spec.cutoutHint.diameterMm ?? 6) / 2 + 0.35;
        lidShape.holes.push(makeCirclePath(sx, sy, r));
        occupiedZones.push({ x: sx, y: sy, w: r * 2 + 3, h: r * 2 + 3 });
      } else if (spec.cutoutHint.shape === 'rect') {
        const rotRad = (-comp.rotationDeg * Math.PI) / 180;
        const cw = spec.cutoutHint.widthMm + 0.6;
        const ch = spec.cutoutHint.lengthMm + 0.6;
        const c = Math.abs(Math.cos(rotRad));
        const s = Math.abs(Math.sin(rotRad));
        const aabbW = cw * c + ch * s;
        const aabbH = cw * s + ch * c;
        if (Math.abs(sx) + aabbW / 2 <= innerW / 2 - 0.8 && Math.abs(sy) + aabbH / 2 <= lidLen / 2 - w - 0.8) {
          lidShape.holes.push(makeRotatedRectPath(sx, sy, cw, ch, rotRad, 0.9));
          occupiedZones.push({ x: sx, y: sy, w: aabbW + 3, h: aabbH + 3 });
        }
      } else if (spec.cutoutHint.shape === 'dual_circle') {
        const rad = (comp.rotationDeg * Math.PI) / 180;
        const dx = Math.cos(rad) * 13;
        const dy = -Math.sin(rad) * 13;
        const r = (spec.cutoutHint.diameterMm ?? 16.4) / 2;
        lidShape.holes.push(makeCirclePath(sx - dx, sy - dy, r));
        lidShape.holes.push(makeCirclePath(sx + dx, sy + dy, r));
        occupiedZones.push({ x: sx, y: sy, w: 46, h: 22 });
      }
    }

    for (const cc of config.customCutouts) {
      if (cc.surface !== 'lid') continue;
      const sx = cc.offsetXMm;
      const sy = -cc.offsetYMm;
      if (Math.abs(sx) > innerW / 2 - 1.5 || Math.abs(sy) > lidLen / 2 - w - 1.5) continue;

      if (cc.shape === 'circle') {
        lidShape.holes.push(makeCirclePath(sx, sy, cc.diameterMm / 2));
        occupiedZones.push({ x: sx, y: sy, w: cc.diameterMm + 3, h: cc.diameterMm + 3 });
      } else {
        const r = cc.shape === 'slot' ? Math.min(cc.widthMm, cc.heightMm) / 2 : 0.8;
        lidShape.holes.push(makeRectPath(sx, sy, cc.widthMm, cc.heightMm, r));
        occupiedZones.push({ x: sx, y: sy, w: cc.widthMm + 3, h: cc.heightMm + 3 });
      }
    }

    if (config.lidStyle === 'perforated_grille') {
      // Ventilated honeycomb-like perforation matrix across safe lid surface
      const pitch = 7.4;
      const holeSize = 3.6;
      const maxCols = Math.floor((innerW - 14) / pitch);
      const maxRows = Math.floor((lidLen - w * 2 - 14) / pitch);
      for (let r = 0; r < maxRows; r++) {
        for (let c = 0; c < maxCols; c++) {
          const gx = (c - (maxCols - 1) / 2) * pitch;
          const gy = (r - (maxRows - 1) / 2) * pitch;
          const blocked = occupiedZones.some((z) =>
            isPointInsideRect(gx, gy, z.x, z.y, z.w + holeSize + 1.5, z.h + holeSize + 1.5),
          );
          if (!blocked) {
            lidShape.holes.push(makeRectPath(gx, gy, holeSize, holeSize, 1.1));
          }
        }
      }
    } else if (config.includeVentSlots && config.ventCount > 0) {
      const ventCenterX = bounds.pcbOffsetXMm;
      const ventCenterY = -(bounds.pcbOffsetZMm - 8);
      const slotW = 14;
      const slotH = 2.0;
      const topVents = Math.min(config.ventCount, 5);
      const startIdx = -((topVents - 1) / 2);
      for (let i = 0; i < topVents; i++) {
        const sy = ventCenterY + (startIdx + i) * 4.2;
        const blocked = occupiedZones.some((z) =>
          isPointInsideRect(ventCenterX, sy, z.x, z.y, z.w + slotW, z.h + slotH),
        );
        if (
          !blocked &&
          Math.abs(ventCenterX) + slotW / 2 < innerW / 2 - 4 &&
          Math.abs(sy) + 2 < lidLen / 2 - w - 4
        ) {
          lidShape.holes.push(makeRectPath(ventCenterX, sy, slotW, slotH, 0.9));
        }
      }
    }

    lidParts.push(extrudeXZ(lidShape, lidT, 0, 0));

    // Raised perimeter bezel rim for 'recessed_bezel' lid style
    if (config.lidStyle === 'recessed_bezel' && outerW > 22 && lidLen > 22) {
      const bezelShape = makePerimeterShape(outerW, lidLen, cornerR, config.shapeProfile);
      const bezelHoleW = outerW - 7.5;
      const bezelHoleL = lidLen - 7.5;
      bezelShape.holes.push(
        makeRectPath(0, 0, bezelHoleW, bezelHoleL, Math.max(1.0, cornerR - 3.5)),
      );
      lidParts.push(extrudeXZ(bezelShape, 1.6, lidT));
    }

    const lipOuterW = innerW - config.toleranceMm * 2;
    const lipOuterL = innerL - config.toleranceMm * 2;
    const lipThick = 1.6;
    if (
      lipOuterW > 12 &&
      lipOuterL > 12 &&
      config.style !== 'screw_lid' &&
      config.style !== 'sloped_console'
    ) {
      const lipShape = makePerimeterShape(
        lipOuterW,
        lipOuterL,
        Math.max(1, cornerR - w),
        config.shapeProfile,
      );
      const lipHoleW = lipOuterW - lipThick * 2;
      const lipHoleL = lipOuterL - lipThick * 2;
      if (lipHoleW > 4 && lipHoleL > 4) {
        lipShape.holes.push(
          makeRectPath(0, 0, lipHoleW, lipHoleL, Math.max(0.5, cornerR - w - lipThick)),
        );
        lidParts.push(extrudeXZ(lipShape, lipH, -lipH));
      }
    }

    lidGeometry = mergeGeometries(lidParts, false);
    lidParts.forEach((g) => g.dispose());
  }

  const baseGeometry = mergeGeometries(baseParts, false);
  baseParts.forEach((g) => g.dispose());

  return {
    baseGeometry,
    lidGeometry,
    mountsGeometry,
    bounds,
    warnings,
  };
}

