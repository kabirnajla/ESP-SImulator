import * as THREE from 'three';

const cachedCanvasTextures = new Map<string, THREE.Texture>();
const cachedBoxGeometries = new Map<string, THREE.BoxGeometry>();
const cachedCylGeometries = new Map<string, THREE.CylinderGeometry>();
const sharedAssetSet = new WeakSet<object>();

function roundKey(n: number): string {
  return (Math.round(n * 1000) / 1000).toString();
}

export function markSharedAsset<T extends object>(asset: T): T {
  sharedAssetSet.add(asset);
  return asset;
}

export function isSharedAsset(asset: unknown): boolean {
  return typeof asset === 'object' && asset !== null && sharedAssetSet.has(asset);
}

/**
 * Returns a shared, persistent procedural CanvasTexture keyed by `cacheKey`.
 * Cached textures are shared across repeated board/component instances and
 * skipped by per-instance `dispose()`.
 */
export function getSharedCanvasTexture(
  cacheKey: string,
  w: number,
  h: number,
  anisotropy: number,
  draw: (ctx: CanvasRenderingContext2D, cw: number, ch: number) => void,
): THREE.Texture {
  const existing = cachedCanvasTextures.get(cacheKey);
  if (existing) {
    if ('anisotropy' in existing && existing.anisotropy < anisotropy) {
      existing.anisotropy = anisotropy;
    }
    return existing;
  }

  let tex: THREE.Texture;
  if (typeof document === 'undefined') {
    const fallback = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    fallback.needsUpdate = true;
    tex = fallback;
  } else {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (ctx) draw(ctx, w, h);
    const ct = new THREE.CanvasTexture(canvas);
    ct.colorSpace = THREE.SRGBColorSpace;
    ct.anisotropy = anisotropy;
    ct.generateMipmaps = true;
    ct.minFilter = THREE.LinearMipmapLinearFilter;
    tex = ct;
  }

  sharedAssetSet.add(tex);
  cachedCanvasTextures.set(cacheKey, tex);
  return tex;
}

/**
 * Returns a shared BoxGeometry for repeated board/component dimensions.
 */
export function getSharedBoxGeometry(w: number, h: number, d: number): THREE.BoxGeometry {
  const key = `${roundKey(w)}x${roundKey(h)}x${roundKey(d)}`;
  let geo = cachedBoxGeometries.get(key);
  if (!geo) {
    geo = new THREE.BoxGeometry(w, h, d);
    sharedAssetSet.add(geo);
    cachedBoxGeometries.set(key, geo);
  }
  return geo;
}

/**
 * Returns a shared CylinderGeometry for repeated pins, standoffs, capacitors, and bushings.
 */
export function getSharedCylGeometry(
  rTop: number,
  rBot: number,
  h: number,
  seg: number,
): THREE.CylinderGeometry {
  const key = `${roundKey(rTop)}:${roundKey(rBot)}:${roundKey(h)}:${seg}`;
  let geo = cachedCylGeometries.get(key);
  if (!geo) {
    geo = new THREE.CylinderGeometry(rTop, rBot, h, seg);
    sharedAssetSet.add(geo);
    cachedCylGeometries.set(key, geo);
  }
  return geo;
}

export function getModelAssetCacheStats(): {
  textures: number;
  boxGeometries: number;
  cylGeometries: number;
} {
  return {
    textures: cachedCanvasTextures.size,
    boxGeometries: cachedBoxGeometries.size,
    cylGeometries: cachedCylGeometries.size,
  };
}

export function clearModelAssetCacheForTests(): void {
  for (const t of cachedCanvasTextures.values()) t.dispose();
  for (const g of cachedBoxGeometries.values()) g.dispose();
  for (const g of cachedCylGeometries.values()) g.dispose();
  cachedCanvasTextures.clear();
  cachedBoxGeometries.clear();
  cachedCylGeometries.clear();
}
