import {
  CATALOG_SPATIAL_METADATA,
  COMPONENT_CATALOG,
  ESP32_BOARD_DIMS,
  getComponentFootprintMm,
} from './esp32Pinout';
import {
  get3DRotatedBoxMetrics,
  getEffectiveRotXDeg,
  getEffectiveRotZDeg,
  isPropComponent,
} from './layoutPhysics';
import type {
  BoardPose,
  EnclosureConfig,
  PlacedComponent,
  SpatialLocalAxis,
} from './types';

export interface SpatialValidationIssue {
  code:
    | 'DIRECTIONAL_SENSOR_FACING_AWAY'
    | 'DIRECTIONAL_SENSOR_FLAT_ORIENTATION'
    | 'SENSOR_FOV_OCCLUDED'
    | 'DISPLAY_UPSIDE_DOWN'
    | 'ACTUATOR_OUT_OF_REACH'
    | 'PROP_INSIDE_ENCLOSURE'
    | 'PORT_OR_SLOT_BLOCKED'
    | 'UI_INDICATOR_OCCLUDED';
  severity: 'warning' | 'error';
  compId: string;
  compLabel: string;
  messageEn: string;
  messageTh: string;
  suggestion?: string;
}

export interface SpatialRealismReport {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  issues: SpatialValidationIssue[];
  summaryEn: string;
  summaryTh: string;
}

export interface Vec3Plain {
  x: number;
  y: number;
  z: number;
}

export function getLocalAxisVector(axis: SpatialLocalAxis): Vec3Plain {
  switch (String(axis).toUpperCase()) {
    case '+X':
      return { x: 1, y: 0, z: 0 };
    case '-X':
      return { x: -1, y: 0, z: 0 };
    case '+Y':
      return { x: 0, y: 1, z: 0 };
    case '-Y':
      return { x: 0, y: -1, z: 0 };
    case '+Z':
      return { x: 0, y: 0, z: 1 };
    case '-Z':
      return { x: 0, y: 0, z: -1 };
    case 'NONE':
    default:
      return { x: 0, y: 1, z: 0 };
  }
}

/**
 * Transforms a local 3D vector using Three.js Euler order 'YXZ'
 * matching Workbench3D.tsx and layoutPhysics.ts (R_y(yaw) * R_x(pitch) * R_z(roll)).
 */
export function transformLocalVectorToWorld(
  vec: Vec3Plain,
  rotXDeg: number,
  rotationDeg: number,
  rotZDeg: number,
): Vec3Plain {
  const rx = (rotXDeg * Math.PI) / 180;
  const ry = (rotationDeg * Math.PI) / 180;
  const rz = (rotZDeg * Math.PI) / 180;

  // 1. Roll around Z
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);
  const x1 = vec.x * cz - vec.y * sz;
  const y1 = vec.x * sz + vec.y * cz;
  const z1 = vec.z;

  // 2. Pitch around X
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const x2 = x1;
  const y2 = y1 * cx - z1 * sx;
  const z2 = y1 * sx + z1 * cx;

  // 3. Yaw around Y
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const x3 = x2 * cy + z2 * sy;
  const y3 = y2;
  const z3 = -x2 * sy + z2 * cy;

  const len = Math.hypot(x3, y3, z3) || 1;
  return { x: x3 / len, y: y3 / len, z: z3 / len };
}

export function getComponentWorldFrontVector(comp: PlacedComponent): Vec3Plain {
  const meta = CATALOG_SPATIAL_METADATA[comp.type];
  const localAxis = getLocalAxisVector(meta?.frontAxis ?? '+Y');
  return transformLocalVectorToWorld(
    localAxis,
    getEffectiveRotXDeg(comp),
    comp.rotationDeg ?? 0,
    getEffectiveRotZDeg(comp),
  );
}

function normalizeSignedDeg(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

/**
 * Computes the yaw rotation (`rotationDeg`) that aims a component's physical `frontAxis`
 * (or its viewer-facing `+Z` edge when `frontAxis` is purely vertical, such as a flat OLED/LCD)
 * directly toward a target XZ point `(target.xMm, target.zMm)`.
 */
export function computeYawToFaceTarget(
  comp: Pick<PlacedComponent, 'type' | 'xMm' | 'zMm' | 'rotXDeg' | 'rotZDeg' | 'standVertical'>,
  target: { xMm: number; zMm: number },
): number {
  const dx = target.xMm - comp.xMm;
  const dz = target.zMm - comp.zMm;
  if (Math.hypot(dx, dz) < 0.5) return 0;

  const meta = CATALOG_SPATIAL_METADATA[comp.type];
  const localAxis = getLocalAxisVector(meta?.frontAxis ?? '+Y');
  const baseVec = transformLocalVectorToWorld(
    localAxis,
    getEffectiveRotXDeg(comp),
    0,
    getEffectiveRotZDeg(comp),
  );
  const horizLen = Math.hypot(baseVec.x, baseVec.z);
  const refX = horizLen >= 0.2 ? baseVec.x : 0;
  const refZ = horizLen >= 0.2 ? baseVec.z : 1;

  const targetAngleDeg = (Math.atan2(dx, dz) * 180) / Math.PI;
  const baseAngleDeg = (Math.atan2(refX, refZ) * 180) / Math.PI;
  const raw = normalizeSignedDeg(targetAngleDeg - baseAngleDeg);
  const nearestInt = Math.round(raw);
  return Math.abs(raw - nearestInt) < 0.15 ? nearestInt : Number(raw.toFixed(1));
}

interface BoxMetricsEntry {
  id: string;
  label: string;
  type: string;
  isProp: boolean;
  cx: number;
  cz: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  halfW: number;
  halfL: number;
  height: number;
}

function buildBoxEntry(comp: PlacedComponent): BoxMetricsEntry {
  const fp = getComponentFootprintMm(comp);
  const m = get3DRotatedBoxMetrics(
    fp.width,
    fp.height,
    fp.length,
    getEffectiveRotXDeg(comp),
    comp.rotationDeg ?? 0,
    getEffectiveRotZDeg(comp),
  );
  const y0 = Math.max(0, comp.yMm ?? 0);
  return {
    id: comp.id,
    label: comp.label || COMPONENT_CATALOG[comp.type]?.nameEn || comp.type,
    type: comp.type,
    isProp: isPropComponent(comp.type),
    cx: comp.xMm,
    cz: comp.zMm,
    minX: comp.xMm - m.halfW,
    maxX: comp.xMm + m.halfW,
    minY: y0,
    maxY: y0 + m.totalHeightMm,
    minZ: comp.zMm - m.halfL,
    maxZ: comp.zMm + m.halfL,
    halfW: m.halfW,
    halfL: m.halfL,
    height: m.totalHeightMm,
  };
}

export function validateSpatialRealism(input: {
  boardPose: BoardPose;
  boardPresent: boolean;
  components: PlacedComponent[];
  enclosureConfig?: EnclosureConfig | null;
  showEnclosureInSim?: boolean;
}): SpatialRealismReport {
  const { boardPose, boardPresent, components, enclosureConfig, showEnclosureInSim } = input;
  const issues: SpatialValidationIssue[] = [];

  const boxes: BoxMetricsEntry[] = components.map(buildBoxEntry);
  if (boardPresent) {
    const bm = get3DRotatedBoxMetrics(
      ESP32_BOARD_DIMS.widthMm,
      ESP32_BOARD_DIMS.totalHeightMm,
      ESP32_BOARD_DIMS.lengthMm,
      getEffectiveRotXDeg(boardPose),
      boardPose.rotationDeg ?? 0,
      getEffectiveRotZDeg(boardPose),
    );
    const by0 = Math.max(0, boardPose.yMm ?? 0);
    boxes.push({
      id: '__esp32__',
      label: 'ESP32 DevKit V1',
      type: 'esp32_devkit_v1',
      isProp: false,
      cx: boardPose.xMm,
      cz: boardPose.zMm,
      minX: boardPose.xMm - bm.halfW,
      maxX: boardPose.xMm + bm.halfW,
      minY: by0,
      maxY: by0 + bm.totalHeightMm,
      minZ: boardPose.zMm - bm.halfL,
      maxZ: boardPose.zMm + bm.halfL,
      halfW: bm.halfW,
      halfL: bm.halfL,
      height: bm.totalHeightMm,
    });
  }

  const targetProps = components.filter(
    (c) => c.type === 'prop_car' || c.type === 'prop_box',
  );
  const waterTanks = components.filter((c) => c.type === 'prop_water_tank');

  for (const comp of components) {
    const meta = CATALOG_SPATIAL_METADATA[comp.type];
    if (!meta) continue;
    const compBox = boxes.find((b) => b.id === comp.id);
    if (!compBox) continue;
    const label = compBox.label;

    // 1. Directional sensors (hcsr04, pir, radar) & esp32_cam facing check + FOV occlusion
    if (meta.role === 'sensing_directional' || comp.type === 'esp32_cam') {
      const front = getComponentWorldFrontVector(comp);
      const hMag = Math.hypot(front.x, front.z);
      const isHorizontal = hMag > 0.4;

      if (targetProps.length > 0) {
        let nearest = targetProps[0];
        let bestD = Infinity;
        for (const tp of targetProps) {
          const d = Math.hypot(tp.xMm - comp.xMm, tp.zMm - comp.zMm);
          if (d < bestD) {
            bestD = d;
            nearest = tp;
          }
        }
        const toX = nearest.xMm - comp.xMm;
        const toZ = nearest.zMm - comp.zMm;
        const toLen = Math.hypot(toX, toZ) || 1;
        const idealYawDeg = Math.round((Math.atan2(toX, toZ) * 180) / Math.PI);

        if (!isHorizontal) {
          issues.push({
            code: 'DIRECTIONAL_SENSOR_FLAT_ORIENTATION',
            severity: 'warning',
            compId: comp.id,
            compLabel: label,
            messageEn: `${label} is lying flat (frontAxis facing +Y upward) instead of standing upright toward ${nearest.label || nearest.type}.`,
            messageTh: `${label} วางนอนหงายขึ้นฟ้า (+Y) แทนที่จะตั้งตรงหันหน้าไปทาง ${nearest.label || nearest.type}`,
            suggestion: `Set standVertical: true (rotXDeg: 90) and rotationDeg: ${idealYawDeg}`,
          });
        } else {
          const fx = front.x / hMag;
          const fz = front.z / hMag;
          const dot = (fx * toX + fz * toZ) / toLen;
          if (dot < 0.2) {
            issues.push({
              code: 'DIRECTIONAL_SENSOR_FACING_AWAY',
              severity: 'warning',
              compId: comp.id,
              compLabel: label,
              messageEn: `${label} is aimed away from ${nearest.label || nearest.type} (alignment ${(dot * 100).toFixed(0)}%).`,
              messageTh: `${label} หันหน้าไม่ตรงกับ ${nearest.label || nearest.type} (ทิศทางตรงเพียง ${(dot * 100).toFixed(0)}%)`,
              suggestion: `Rotate rotationDeg toward ${idealYawDeg}° so frontAxis faces the target`,
            });
          }
        }
      }

      // Check if any tall non-prop hardware blocks the sensor's horizontal FOV cone
      if (isHorizontal && meta.interactionZone?.kind === 'fov_cone') {
        const fx = front.x / hMag;
        const fz = front.z / hMag;
        const maxCheckRange = Math.min(140, meta.interactionZone.rangeMm ?? 120);
        const halfAngleCos = Math.cos(
          ((Math.min(45, meta.interactionZone.coneHalfAngleDeg ?? 25)) * Math.PI) / 180,
        );
        const sensorMidY = (compBox.minY + compBox.maxY) * 0.5;

        for (const other of boxes) {
          if (other.id === comp.id || other.isProp) continue;
          const dx = other.cx - comp.xMm;
          const dz = other.cz - comp.zMm;
          const dist = Math.hypot(dx, dz);
          if (dist < 4 || dist > maxCheckRange) continue;
          const forwardProj = dx * fx + dz * fz;
          if (forwardProj <= Math.max(compBox.halfW, compBox.halfL) * 0.5) continue;
          const cosAng = forwardProj / dist;
          if (cosAng >= halfAngleCos && other.maxY >= sensorMidY - 1.5 && other.minY <= compBox.maxY + 2) {
            issues.push({
              code: 'SENSOR_FOV_OCCLUDED',
              severity: 'warning',
              compId: comp.id,
              compLabel: label,
              messageEn: `${label} field of view is blocked by ${other.label} (${dist.toFixed(0)}mm ahead).`,
              messageTh: `มุมมองการตรวจจับของ ${label} ถูกบังโดย ${other.label} ที่ระยะ ${dist.toFixed(0)} มม.`,
              suggestion: `Move ${label} to the outer front edge or relocate ${other.label} out of its FOV cone`,
            });
            break;
          }
        }
      }
    }

    // 2. Display orientation check (OLED / LCD1602 should read upright from default camera)
    if (meta.role === 'ui_display') {
      const yaw = normalizeSignedDeg(comp.rotationDeg ?? 0);
      if (Math.abs(yaw) > 110) {
        issues.push({
          code: 'DISPLAY_UPSIDE_DOWN',
          severity: 'warning',
          compId: comp.id,
          compLabel: label,
          messageEn: `${label} is rotated ${yaw.toFixed(0)}°; screen text will appear upside-down from the front camera.`,
          messageTh: `${label} หมุนอยู่ ${yaw.toFixed(0)}° ทำให้ข้อความบนจอกลับหัวจากมุมกล้องหลัก`,
          suggestion: `Set rotationDeg near 0° (within ±90°) so text reads upright`,
        });
      }
    }

    // 3. Actuator practical reach checks (robot_arm -> prop_box/prop_car, water_pump -> prop_water_tank)
    if (comp.type === 'robot_arm' && targetProps.length > 0) {
      let minD = Infinity;
      let nearest = targetProps[0];
      for (const tp of targetProps) {
        const d = Math.hypot(tp.xMm - comp.xMm, tp.zMm - comp.zMm);
        if (d < minD) {
          minD = d;
          nearest = tp;
        }
      }
      if (minD > 78) {
        issues.push({
          code: 'ACTUATOR_OUT_OF_REACH',
          severity: 'warning',
          compId: comp.id,
          compLabel: label,
          messageEn: `${label} is ${minD.toFixed(0)}mm from ${nearest.label || nearest.type} (exceeds ~65mm gripper reach).`,
          messageTh: `${label} อยู่ห่างจาก ${nearest.label || nearest.type} ถึง ${minD.toFixed(0)} มม. เกินระยะเอื้อมของแขนกล (~65 มม.)`,
          suggestion: `Position target prop within 45–65mm in front of ${label}`,
        });
      }
    }

    if (comp.type === 'water_pump' && waterTanks.length > 0) {
      let minD = Infinity;
      let nearest = waterTanks[0];
      for (const tank of waterTanks) {
        const d = Math.hypot(tank.xMm - comp.xMm, tank.zMm - comp.zMm);
        if (d < minD) {
          minD = d;
          nearest = tank;
        }
      }
      if (minD > 125) {
        issues.push({
          code: 'ACTUATOR_OUT_OF_REACH',
          severity: 'warning',
          compId: comp.id,
          compLabel: label,
          messageEn: `${label} is ${minD.toFixed(0)}mm from ${nearest.label || nearest.type} (beyond practical 110mm hose/jet range).`,
          messageTh: `${label} อยู่ห่างจาก ${nearest.label || nearest.type} ถึง ${minD.toFixed(0)} มม. เกินระยะท่อ/ลำน้ำ (~110 มม.)`,
          suggestion: `Place ${nearest.label || nearest.type} within 55–105mm of ${label}`,
        });
      }
    }

    // 4. External stage props must stay outside active enclosure bounds
    if (meta.mountingZone === 'external_stage' && enclosureConfig && showEnclosureInSim) {
      const halfInnerW = enclosureConfig.innerWidthMm / 2;
      const halfInnerL = enclosureConfig.innerLengthMm / 2;
      const insideX =
        comp.xMm >= enclosureConfig.offsetXMm - halfInnerW &&
        comp.xMm <= enclosureConfig.offsetXMm + halfInnerW;
      const insideZ =
        comp.zMm >= enclosureConfig.offsetZMm - halfInnerL &&
        comp.zMm <= enclosureConfig.offsetZMm + halfInnerL;
      if (insideX && insideZ) {
        issues.push({
          code: 'PROP_INSIDE_ENCLOSURE',
          severity: 'error',
          compId: comp.id,
          compLabel: label,
          messageEn: `External scene prop ${label} is placed inside the 3D enclosure interior.`,
          messageTh: `วัตถุทดสอบภายนอก ${label} ถูกวางซ้อนอยู่ภายในกล่อง 3D`,
          suggestion: `Move ${label} outside the enclosure walls onto the external workbench stage`,
        });
      }
    }

    // 5. Storage media / edge-port slot (microSD, USB/port openings) front keep-out clearance
    if (
      (comp.type === 'microsd' || meta.mountingZone === 'edge_port') &&
      meta.keepOutMm.front >= 12
    ) {
      const front = getComponentWorldFrontVector(comp);
      const hMag = Math.hypot(front.x, front.z);
      if (hMag > 0.4) {
        const fx = front.x / hMag;
        const fz = front.z / hMag;
        const probeX = comp.xMm + fx * (compBox.halfL + meta.keepOutMm.front * 0.55);
        const probeZ = comp.zMm + fz * (compBox.halfL + meta.keepOutMm.front * 0.55);
        for (const other of boxes) {
          if (other.id === comp.id || other.isProp) continue;
          const overlapsY = other.maxY > compBox.minY + 0.5 && other.minY < compBox.maxY + 2;
          if (
            overlapsY &&
            probeX >= other.minX - 2 &&
            probeX <= other.maxX + 2 &&
            probeZ >= other.minZ - 2 &&
            probeZ <= other.maxZ + 2
          ) {
            issues.push({
              code: 'PORT_OR_SLOT_BLOCKED',
              severity: 'warning',
              compId: comp.id,
              compLabel: label,
              messageEn: `${label} card slot opening is blocked by ${other.label}.`,
              messageTh: `ช่องเสียบการ์ดของ ${label} ถูกขวางโดย ${other.label}`,
              suggestion: `Rotate or move ${label} so its card slot faces an open edge with >= ${meta.keepOutMm.front}mm clearance`,
            });
            break;
          }
        }
      }
    }

    // 6. UI indicator / input visibility from default +Z user camera
    if (meta.role === 'ui_indicator' || meta.role === 'ui_input') {
      for (const other of boxes) {
        if (other.id === comp.id || other.isProp) continue;
        const dz = other.cz - comp.zMm;
        const dx = Math.abs(other.cx - comp.xMm);
        if (
          dz > 4 &&
          dz < 22 + other.halfL &&
          dx < (other.halfW + compBox.halfW) * 0.72 &&
          other.maxY > compBox.maxY + 12
        ) {
          issues.push({
            code: 'UI_INDICATOR_OCCLUDED',
            severity: 'warning',
            compId: comp.id,
            compLabel: label,
            messageEn: `${label} is visually hidden behind taller ${other.label} on the front (+Z) side.`,
            messageTh: `${label} ถูกบังสายตาจากด้านหน้า (+Z) โดย ${other.label} ที่สูงกว่า`,
            suggestion: `Place ${label} closer to the front (+Z) panel or beside ${other.label}`,
          });
          break;
        }
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const valid = errorCount === 0;

  return {
    valid,
    errorCount,
    warningCount,
    issues,
    summaryEn:
      issues.length === 0
        ? 'Spatial orientation, sensor FOV, actuator reach, and port access all look realistic.'
        : `Spatial audit found ${errorCount} error(s) and ${warningCount} warning(s).`,
    summaryTh:
      issues.length === 0
        ? 'การวางตำแหน่ง ทิศทางเซนเซอร์ ระยะทำงาน และช่องเสียบทั้งหมดสมจริงเรียบร้อย'
        : `ตรวจสอบเชิงพื้นที่พบข้อผิดพลาด ${errorCount} รายการ และคำแนะนำ ${warningCount} รายการ`,
  };
}
