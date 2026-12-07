import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';

export interface NormalizedGlbTemplate {
  root: THREE.Group;
  sizeMm: THREE.Vector3;
  pinMarkerPositions: Record<string, THREE.Vector3>;
}

export interface InstantiatedGlb {
  group: THREE.Group;
  sizeMm: THREE.Vector3;
  pinMarkerPositions: Record<string, THREE.Vector3>;
  dispose: () => void;
}

let sharedLoader: GLTFLoader | null = null;
let sharedDraco: DRACOLoader | null = null;
let dracoPreloaded = false;
const templateCache = new Map<string, Promise<NormalizedGlbTemplate>>();
let cacheHits = 0;
let cacheMisses = 0;

function getSharedGltfLoader(): GLTFLoader {
  if (sharedLoader) return sharedLoader;
  const loader = new GLTFLoader();
  const draco = new DRACOLoader();
  draco.setDecoderPath('/draco/');
  loader.setDRACOLoader(draco);
  sharedDraco = draco;
  sharedLoader = loader;
  return loader;
}

/**
 * Warms up the Draco WASM decoder + JS wrapper silently during browser idle time
 * so the first KiCad .glb component spawns instantaneously.
 */
export function preloadDracoDecoder(): void {
  if (typeof window === 'undefined' || dracoPreloaded) return;
  dracoPreloaded = true;
  getSharedGltfLoader();
  try {
    sharedDraco?.preload();
  } catch {
    // Best-effort idle warmup
  }
}

export function getGlbCacheStats(): {
  cachedCount: number;
  hits: number;
  misses: number;
  dracoPreloaded: boolean;
} {
  return {
    cachedCount: templateCache.size,
    hits: cacheHits,
    misses: cacheMisses,
    dracoPreloaded,
  };
}

/**
 * Loads a KiCad/CAD .glb (stored in meters, +Y up, Draco compressed),
 * scales it x1000 into workbench mm, centers it horizontally on XZ,
 * grounds its lowest vertex flush at y = 0, and caches the template.
 */
export function loadGlbTemplate(modelUrl: string): Promise<NormalizedGlbTemplate> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('GLB loading is browser-only'));
  }

  const cached = templateCache.get(modelUrl);
  if (cached) {
    cacheHits += 1;
    return cached;
  }
  cacheMisses += 1;

  const promise = getSharedGltfLoader()
    .loadAsync(modelUrl)
    .then((gltf) => {
      const rawScene = gltf.scene || gltf.scenes[0];
      if (!rawScene) {
        throw new Error(`Empty GLTF scene: ${modelUrl}`);
      }

      // Convert meters -> mm (1 Three.js unit = 1 mm on the workbench)
      rawScene.scale.setScalar(1000);
      rawScene.updateMatrixWorld(true);

      const box = new THREE.Box3().setFromObject(rawScene);
      const center = new THREE.Vector3();
      const size = new THREE.Vector3();
      box.getCenter(center);
      box.getSize(size);

      // Wrap in a normalized root group so bottom is flush at y = 0 and XZ centered at (0, 0)
      const root = new THREE.Group();
      root.name = `glb_root_${modelUrl}`;
      rawScene.position.set(-center.x, -box.min.y, -center.z);
      root.add(rawScene);
      root.updateMatrixWorld(true);

      // Extract Pin_* marker node positions in normalized root mm space
      const pinMarkerPositions: Record<string, THREE.Vector3> = {};
      const tmpBox = new THREE.Box3();
      const tmpCenter = new THREE.Vector3();

      rawScene.traverse((obj) => {
        if (obj.name && /^Pin_/i.test(obj.name)) {
          tmpBox.setFromObject(obj);
          if (!tmpBox.isEmpty()) {
            tmpBox.getCenter(tmpCenter);
            // Place DuPont anchor near top of the pin marker
            pinMarkerPositions[obj.name] = new THREE.Vector3(
              tmpCenter.x,
              Math.max(1.5, tmpBox.max.y),
              tmpCenter.z,
            );
          }
        }
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          const geom = mesh.geometry;
          if (geom && !geom.attributes.normal) {
            geom.computeVertexNormals();
          }
          // Ensure materials look crisp under the workbench lighting rig
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            if (!mat) continue;
            if ((mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
              const std = mat as THREE.MeshStandardMaterial;
              std.envMapIntensity = 0.9;
              if (std.roughness < 0.12) std.roughness = 0.22;
              if (!std.map && std.metalness < 0.25) {
                const lum = std.color.r * 0.299 + std.color.g * 0.587 + std.color.b * 0.114;
                if (lum < 0.045) {
                  std.color.offsetHSL(0, 0, 0.08);
                  std.roughness = Math.min(std.roughness, 0.52);
                }
              }
            }
          }
        }
      });

      return {
        root,
        sizeMm: size,
        pinMarkerPositions,
      };
    })
    .catch((err) => {
      templateCache.delete(modelUrl);
      throw err;
    });

  templateCache.set(modelUrl, promise);
  return promise;
}

/**
 * Instantiates a cached normalized GLB template tagged for Workbench3D picking,
 * hover inspection, shadows, and clean teardown without corrupting cached geometries/materials.
 */
export async function instantiateGlbModel(
  modelUrl: string,
  compId: string,
  options?: { castShadow?: boolean },
): Promise<InstantiatedGlb> {
  const tpl = await loadGlbTemplate(modelUrl);
  const clone = tpl.root.clone(true);
  const castShadow = options?.castShadow ?? true;

  clone.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh;
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.userData.compId = compId;
      const nodeLabel = mesh.name || mesh.parent?.name || '';
      if (nodeLabel) {
        mesh.userData.glbNodeName = nodeLabel;
      }
    }
  });

  const clonedPinMarkers: Record<string, THREE.Vector3> = {};
  for (const [k, v] of Object.entries(tpl.pinMarkerPositions)) {
    clonedPinMarkers[k] = v.clone();
  }

  return {
    group: clone,
    sizeMm: tpl.sizeMm.clone(),
    pinMarkerPositions: clonedPinMarkers,
    // Geometries & materials belong to the shared templateCache, so disposal only detaches the clone
    dispose: () => {
      clone.clear();
    },
  };
}
