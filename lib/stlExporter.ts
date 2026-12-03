import * as THREE from 'three';
import { EnclosureMetrics } from './types';
import { EnclosureLayoutBounds } from './enclosureBuilder';

/**
 * Computes exact signed mesh volume in mm^3 using the divergence theorem
 * on a triangulated BufferGeometry (non-indexed or indexed).
 */
export function computeGeometryVolumeMm3(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count === 0) return 0;

  const idx = geometry.getIndex();
  let volume6 = 0;

  const ax = new THREE.Vector3();
  const bx = new THREE.Vector3();
  const cx = new THREE.Vector3();
  const cross = new THREE.Vector3();

  const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  for (let i = 0; i < triCount; i++) {
    const i0 = idx ? idx.getX(i * 3) : i * 3;
    const i1 = idx ? idx.getX(i * 3 + 1) : i * 3 + 1;
    const i2 = idx ? idx.getX(i * 3 + 2) : i * 3 + 2;

    ax.fromBufferAttribute(pos, i0);
    bx.fromBufferAttribute(pos, i1);
    cx.fromBufferAttribute(pos, i2);

    cross.crossVectors(bx, cx);
    volume6 += ax.dot(cross);
  }

  return Math.abs(volume6 / 6);
}

export function getTriangleCount(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count === 0) return 0;
  const idx = geometry.getIndex();
  return idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
}

export function computeEnclosureMetrics(
  baseGeo: THREE.BufferGeometry,
  lidGeo: THREE.BufferGeometry,
  mountsGeo: THREE.BufferGeometry,
  bounds: EnclosureLayoutBounds,
  warnings: string[],
): EnclosureMetrics {
  const baseVolCm3 = computeGeometryVolumeMm3(baseGeo) / 1000;
  const lidVolCm3 = computeGeometryVolumeMm3(lidGeo) / 1000;
  const mountsVolCm3 = computeGeometryVolumeMm3(mountsGeo) / 1000;
  const totalVolCm3 = baseVolCm3 + lidVolCm3 + mountsVolCm3;
  // PLA density ~ 1.24 g/cm^3
  const totalFilamentGrams = Number((totalVolCm3 * 1.24).toFixed(1));
  const estimatedPrintMinutes = Math.max(10, Math.round(totalVolCm3 * 2.4 + 8));

  return {
    outerWidthMm: Number(bounds.outerWidthMm.toFixed(1)),
    outerLengthMm: Number(bounds.outerLengthMm.toFixed(1)),
    outerHeightMm: Number(bounds.outerHeightMm.toFixed(1)),
    baseTriangleCount: getTriangleCount(baseGeo),
    lidTriangleCount: getTriangleCount(lidGeo),
    mountsTriangleCount: getTriangleCount(mountsGeo),
    baseVolumeCm3: Number(baseVolCm3.toFixed(2)),
    lidVolumeCm3: Number(lidVolCm3.toFixed(2)),
    mountsVolumeCm3: Number(mountsVolCm3.toFixed(2)),
    totalFilamentGrams,
    estimatedPrintMinutes,
    warnings,
  };
}

export interface StlPartInput {
  geometry: THREE.BufferGeometry;
  /** Optional placement transform in Three.js Y-up millimeter coordinates */
  matrix?: THREE.Matrix4;
}

/**
 * Serializes one or more BufferGeometries into a standard Little-Endian Binary STL.
 * Converts Three.js Y-up coordinates (x, y, z) to Slicer Z-up coordinates (x, -z, y),
 * preserving determinant (+1) and outward face normals at 1 unit = 1 mm scale.
 */
export function exportPartsToBinaryStl(
  parts: StlPartInput[],
  headerText = 'ESP32 Studio & Case CAD - Binary STL (mm)',
): Uint8Array {
  let totalTris = 0;
  for (const p of parts) {
    totalTris += getTriangleCount(p.geometry);
  }

  const byteLength = 84 + totalTris * 50;
  const buffer = new ArrayBuffer(byteLength);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  const encoder = new TextEncoder();
  const headerBytes = encoder.encode(headerText.slice(0, 79));
  bytes.set(headerBytes, 0);

  view.setUint32(80, totalTris, true);

  let offset = 84;
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const cb = new THREE.Vector3();
  const ab = new THREE.Vector3();

  const toSlicerZUp = (v: THREE.Vector3) => {
    const x = v.x;
    const y = -v.z;
    const z = v.y;
    v.set(x, y, z);
  };

  for (const part of parts) {
    const pos = part.geometry.getAttribute('position');
    if (!pos || pos.count === 0) continue;
    const idx = part.geometry.getIndex();
    const triCount = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

    for (let i = 0; i < triCount; i++) {
      const i0 = idx ? idx.getX(i * 3) : i * 3;
      const i1 = idx ? idx.getX(i * 3 + 1) : i * 3 + 1;
      const i2 = idx ? idx.getX(i * 3 + 2) : i * 3 + 2;

      vA.fromBufferAttribute(pos, i0);
      vB.fromBufferAttribute(pos, i1);
      vC.fromBufferAttribute(pos, i2);

      if (part.matrix) {
        vA.applyMatrix4(part.matrix);
        vB.applyMatrix4(part.matrix);
        vC.applyMatrix4(part.matrix);
      }

      toSlicerZUp(vA);
      toSlicerZUp(vB);
      toSlicerZUp(vC);

      cb.subVectors(vC, vB);
      ab.subVectors(vA, vB);
      cb.cross(ab).normalize();

      view.setFloat32(offset, cb.x, true);
      view.setFloat32(offset + 4, cb.y, true);
      view.setFloat32(offset + 8, cb.z, true);

      view.setFloat32(offset + 12, vA.x, true);
      view.setFloat32(offset + 16, vA.y, true);
      view.setFloat32(offset + 20, vA.z, true);

      view.setFloat32(offset + 24, vB.x, true);
      view.setFloat32(offset + 28, vB.y, true);
      view.setFloat32(offset + 32, vB.z, true);

      view.setFloat32(offset + 36, vC.x, true);
      view.setFloat32(offset + 40, vC.y, true);
      view.setFloat32(offset + 44, vC.z, true);

      view.setUint16(offset + 48, 0, true);
      offset += 50;
    }
  }

  return bytes;
}

export function triggerStlDownload(stlBytes: Uint8Array, filename: string): void {
  const safeBytes = new Uint8Array(stlBytes);
  const blob = new Blob([safeBytes.buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename.endsWith('.stl') ? filename : `${filename}.stl`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
