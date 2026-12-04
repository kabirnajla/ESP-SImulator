import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildComponentVisual,
  ensureHardwareFontsReady,
  setModelMaxAnisotropy,
} from './esp32Model';
import { ComponentType, PlacedComponent } from './types';

const thumbnailCache = new Map<ComponentType, string>();
let inflightBatch: Promise<Partial<Record<ComponentType, string>>> | null = null;

/**
 * Renders 3D hardware catalog thumbnails using a SINGLE temporary WebGLRenderer
 * and caches PNG blob: object URLs in memory so catalog cards stay crisp with zero extra GPU contexts.
 */
export async function renderCatalogThumbnails(
  types: ComponentType[],
): Promise<Partial<Record<ComponentType, string>>> {
  const missing = types.filter((t) => !thumbnailCache.has(t));
  if (missing.length === 0) {
    const out: Partial<Record<ComponentType, string>> = {};
    for (const t of types) out[t] = thumbnailCache.get(t);
    return out;
  }

  if (inflightBatch) {
    await inflightBatch;
    const out: Partial<Record<ComponentType, string>> = {};
    for (const t of types) {
      const url = thumbnailCache.get(t);
      if (url) out[t] = url;
    }
    return out;
  }

  inflightBatch = (async () => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return {};
    await ensureHardwareFontsReady();

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      const probeCanvas = document.createElement('canvas');
      const probeGl = probeCanvas.getContext('webgl2');
      if (!probeGl) return {};
      const ext = probeGl.getExtension('WEBGL_debug_renderer_info');
      const gpuName = String(
        probeGl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : probeGl.RENDERER),
      );
      probeGl.getExtension('WEBGL_lose_context')?.loseContext();
      // Skip thumbnail pre-render under software SwiftShader so headless CPU stays snappy
      if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuName)) {
        return {};
      }

      const size = 168;
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
      });
      renderer.setPixelRatio(1);
      renderer.setSize(size, size);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.1;
      setModelMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());

      const scene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(renderer);
      const env = new RoomEnvironment();
      const envTex = pmrem.fromScene(env, 0.04).texture;
      scene.environment = envTex;
      pmrem.dispose();

      const hemi = new THREE.HemisphereLight(0xf8fafc, 0xd6d0c4, 0.9);
      const dir = new THREE.DirectionalLight(0xfff5eb, 1.4);
      dir.position.set(45, 75, 55);
      scene.add(hemi, dir);

      const camera = new THREE.PerspectiveCamera(34, 1, 0.5, 450);

      for (const type of missing) {
        const stub: PlacedComponent = {
          id: `thumb-${type}`,
          type,
          label: type,
          xMm: 0,
          zMm: 0,
          yMm: 0,
          rotationDeg: 0,
          pinMap: {},
          color: type === 'led' ? '#EF4444' : undefined,
        };
        const handle = buildComponentVisual(stub);
        scene.add(handle.group);

        const box = new THREE.Box3().setFromObject(handle.group);
        const center = box.getCenter(new THREE.Vector3());
        const sz = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(sz.x, sz.y, sz.z, 8);
        const dist = maxDim * 2.05;

        camera.position.set(center.x + dist * 0.72, center.y + dist * 0.68, center.z + dist * 0.78);
        camera.lookAt(center);
        camera.updateProjectionMatrix();

        renderer.render(scene, camera);

        const blobUrl = await new Promise<string | null>((resolve) => {
          renderer?.domElement.toBlob(
            (blob) => resolve(blob ? URL.createObjectURL(blob) : null),
            'image/png',
          );
        });

        if (blobUrl) {
          thumbnailCache.set(type, blobUrl);
        }
        scene.remove(handle.group);
        handle.dispose();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }

      envTex.dispose();
    } catch {
      // Safe fallback to vector icons
    } finally {
      if (renderer) {
        renderer.dispose();
      }
      inflightBatch = null;
    }

    const out: Partial<Record<ComponentType, string>> = {};
    for (const t of types) {
      const url = thumbnailCache.get(t);
      if (url) out[t] = url;
    }
    return out;
  })();

  return inflightBatch;
}
