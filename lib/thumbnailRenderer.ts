import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildCircuitWireObstacles,
  buildComponentVisual,
  buildEsp32BoardGroup,
  buildJumperWireMesh,
  ComponentVisualHandle,
  ensureHardwareFontsReady,
  getEsp32PinWorldLocalPos,
  JumperWireHandle,
  setModelMaxAnisotropy,
  WireEndPinKind,
} from './esp32Model';
import { COMPONENT_CATALOG, ESP32_BOARD_DIMS, findPinByLabel } from './esp32Pinout';
import {
  get3DRotatedBoxMetrics,
  getEffectiveRotXDeg,
  getEffectiveRotZDeg,
} from './layoutPhysics';
import {
  buildEnclosureGeometries,
  DEFAULT_ENCLOSURE_CONFIG,
} from './enclosureBuilder';
import { getCachedThumbnail, setCachedThumbnail } from './thumbnailCache';
import {
  BoardPose,
  ComponentType,
  EnclosureConfig,
  PlacedComponent,
  StarterPreset,
  WireConnection,
  WireEndpointRef,
} from './types';

export type ProjectThumbnailMode = 'circuit' | 'circuit_case';

export interface ProjectThumbnailSubject {
  id: string;
  versionKey: string | number;
  boardPresent?: boolean;
  boardPose: BoardPose;
  components: PlacedComponent[];
  extraWires?: WireConnection[];
  enclosureConfig?: Partial<EnclosureConfig> | null;
}

const thumbnailCache = new Map<ComponentType, string>();
let inflightBatch: Promise<Partial<Record<ComponentType, string>>> | null = null;

const templateThumbnailCache = new Map<string, string>();
let inflightTemplateBatch: Promise<Record<string, string>> | null = null;
const templateProgressListeners = new Set<(presetId: string, dataUrl: string) => void>();

const projectThumbnailCache = new Map<string, string>();
let inflightProjectBatch: Promise<Record<string, string>> | null = null;
const projectProgressListeners = new Set<(cacheKey: string, id: string, dataUrl: string) => void>();

type WebGlMode = 'hardware' | 'software' | 'none';

function probeWebGlMode(): WebGlMode {
  if (typeof document === 'undefined' || typeof window === 'undefined') return 'none';
  try {
    const probeCanvas = document.createElement('canvas');
    const probeGl =
      probeCanvas.getContext('webgl2') ||
      probeCanvas.getContext('webgl');
    if (!probeGl) return 'none';
    const ext = probeGl.getExtension('WEBGL_debug_renderer_info');
    const gpuName = String(
      probeGl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : probeGl.RENDERER),
    );
    probeGl.getExtension('WEBGL_lose_context')?.loseContext();
    if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuName)) {
      return 'software';
    }
    return 'hardware';
  } catch {
    return 'none';
  }
}

export function makeProjectThumbCacheKey(
  id: string,
  versionKey: string | number,
  mode: ProjectThumbnailMode,
): string {
  return `${id}:${versionKey}:${mode}`;
}

/**
 * Renders 3D hardware catalog thumbnails using a SINGLE temporary WebGLRenderer
 * and caches PNG data URLs in memory so catalog cards stay crisp with zero extra GPU contexts.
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
    const glMode = probeWebGlMode();
    if (glMode === 'none') return {};
    const isSoftware = glMode === 'software';
    await ensureHardwareFontsReady();

    let renderer: THREE.WebGLRenderer | null = null;
    let envTex: THREE.Texture | null = null;
    try {
      const size = isSoftware ? 144 : 168;
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftware,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
      });
      renderer.setPixelRatio(1);
      renderer.setSize(size, size);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = isSoftware ? 1.18 : 1.1;
      setModelMaxAnisotropy(isSoftware ? 1 : renderer.capabilities.getMaxAnisotropy());

      const scene = new THREE.Scene();
      if (!isSoftware) {
        const pmrem = new THREE.PMREMGenerator(renderer);
        const env = new RoomEnvironment();
        envTex = pmrem.fromScene(env, 0.04).texture;
        scene.environment = envTex;
        pmrem.dispose();
      }

      const hemi = new THREE.HemisphereLight(0xfffdf9, 0xd6d0c4, isSoftware ? 1.3 : 0.9);
      const dir = new THREE.DirectionalLight(0xfff5eb, isSoftware ? 1.65 : 1.4);
      dir.position.set(45, 75, 55);
      const rim = new THREE.DirectionalLight(0xdbeafe, isSoftware ? 0.7 : 0.35);
      rim.position.set(-45, 38, -45);
      scene.add(hemi, dir, rim);

      const camera = new THREE.PerspectiveCamera(34, 1, 0.5, 450);

      for (const type of missing) {
        if (type === 'cad_glb') continue;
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

        const dataUrl = renderer.domElement.toDataURL('image/png');
        if (dataUrl && dataUrl.startsWith('data:image/png')) {
          thumbnailCache.set(type, dataUrl);
        }
        scene.remove(handle.group);
        handle.dispose();
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    } catch (err) {
      console.warn('[thumbnailRenderer:catalog]', err);
    } finally {
      envTex?.dispose();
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

function renderSingleAssemblySnapshot(opts: {
  subject: ProjectThumbnailSubject;
  mode: ProjectThumbnailMode;
  sharedEsp: ReturnType<typeof buildEsp32BoardGroup>;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
}): string | null {
  const { subject, mode, sharedEsp, scene, camera, renderer } = opts;
  const upVec = new THREE.Vector3(0, 1, 0);
  const root = new THREE.Group();
  const bp: BoardPose = subject.boardPose;
  const boardPresent = subject.boardPresent !== false;

  if (boardPresent) {
    const bRotX = getEffectiveRotXDeg(bp);
    const bRotZ = getEffectiveRotZDeg(bp);
    const bMet = get3DRotatedBoxMetrics(
      ESP32_BOARD_DIMS.widthMm,
      ESP32_BOARD_DIMS.totalHeightMm,
      ESP32_BOARD_DIMS.lengthMm,
      bRotX,
      bp.rotationDeg,
      bRotZ,
    );
    sharedEsp.group.rotation.order = 'YXZ';
    sharedEsp.group.position.set(bp.xMm, bMet.groundLiftY + Math.max(0, bp.yMm ?? 0), bp.zMm);
    sharedEsp.group.rotation.set(
      (bRotX * Math.PI) / 180,
      (bp.rotationDeg * Math.PI) / 180,
      (bRotZ * Math.PI) / 180,
    );
    sharedEsp.group.updateMatrix();
    root.add(sharedEsp.group);
  }

  const compMap = new Map<string, { comp: PlacedComponent; handle: ComponentVisualHandle }>();
  for (const comp of subject.components) {
    const spec = COMPONENT_CATALOG[comp.type];
    if (!spec) continue;
    const rotX = getEffectiveRotXDeg(comp);
    const rotZ = getEffectiveRotZDeg(comp);
    const met = get3DRotatedBoxMetrics(
      spec.footprintMm.width,
      spec.footprintMm.height,
      spec.footprintMm.length,
      rotX,
      comp.rotationDeg,
      rotZ,
    );
    const handle = buildComponentVisual(comp);
    handle.group.rotation.order = 'YXZ';
    handle.group.position.set(comp.xMm, met.groundLiftY + Math.max(0, comp.yMm ?? 0), comp.zMm);
    handle.group.rotation.set(
      (rotX * Math.PI) / 180,
      (comp.rotationDeg * Math.PI) / 180,
      (rotZ * Math.PI) / 180,
    );
    handle.group.updateMatrix();
    compMap.set(comp.id, { comp, handle });
    root.add(handle.group);
  }

  const resolvePose = (ep: WireEndpointRef, fallbackSide: 'left' | 'right' = 'right') => {
    if (ep.kind === 'esp32') {
      if (!boardPresent) return null;
      return {
        pos: getEsp32PinWorldLocalPos(ep.pinLabel, fallbackSide).applyMatrix4(sharedEsp.group.matrix),
        normal: upVec.clone().applyQuaternion(sharedEsp.group.quaternion).normalize(),
      };
    }
    const entry = compMap.get(ep.compId);
    const off = entry?.handle.pinOffsets[ep.pinKey];
    if (!entry || !off) return null;
    const locNormal = entry.handle.pinNormals?.[ep.pinKey] ?? upVec;
    return {
      pos: off.clone().applyMatrix4(entry.handle.group.matrix),
      normal: locNormal.clone().applyQuaternion(entry.handle.group.quaternion).normalize(),
    };
  };

  const resolveKind = (ep: WireEndpointRef): WireEndPinKind => {
    if (ep.kind === 'esp32') return 'male';
    const entry = compMap.get(ep.compId);
    if (!entry) return 'male';
    const ct = entry.comp.type;
    if (ct === 'breadboard') return 'female';
    if (ct === 'microbit_v2') return 'pad';
    if (ct === 'arduino_uno' || ct === 'arduino_mega') {
      return ep.pinKey.startsWith('icsp') ? 'male' : 'female';
    }
    if (ct === 'relay' && (ep.pinKey === 'com' || ep.pinKey === 'no' || ep.pinKey === 'nc')) {
      return 'female';
    }
    return 'male';
  };

  const obstacles = buildCircuitWireObstacles(bp, boardPresent, subject.components);
  const wireHandles: JumperWireHandle[] = [];

  for (const comp of subject.components) {
    for (const [pinKey, targetLabel] of Object.entries(comp.pinMap ?? {})) {
      if (!targetLabel) continue;
      const startPose = resolvePose(
        { kind: 'esp32', pinLabel: targetLabel },
        comp.xMm < bp.xMm ? 'left' : 'right',
      );
      const endPose = resolvePose({ kind: 'comp', compId: comp.id, pinKey });
      if (!startPose || !endPose) continue;
      const pinMeta = findPinByLabel(targetLabel);
      const wireColor =
        pinKey === 'gnd' || pinKey === 'cathode' || pinKey === 'in_neg' || pinKey === 'out_neg' || pinKey === 'load_neg'
          ? '#1E293B'
          : pinKey === 'vcc' || pinKey === 'out_pos' || pinKey === 'hv' || pinKey === 'load_pos'
            ? '#DC2626'
            : pinMeta?.defaultColor || '#F97316';
      const wh = buildJumperWireMesh(startPose.pos, endPose.pos, wireColor, undefined, {
        startNormal: startPose.normal,
        endNormal: endPose.normal,
        startKind: 'male',
        endKind: resolveKind({ kind: 'comp', compId: comp.id, pinKey }),
        obstacles,
        fastPreview: true,
      });
      root.add(wh.mesh);
      wireHandles.push(wh);
    }
  }

  for (const ew of subject.extraWires ?? []) {
    const pFrom = resolvePose(ew.from);
    const pTo = resolvePose(ew.to);
    if (!pFrom || !pTo) continue;
    const wh = buildJumperWireMesh(pFrom.pos, pTo.pos, ew.color || '#0EA5E9', undefined, {
      startNormal: pFrom.normal,
      endNormal: pTo.normal,
      startKind: resolveKind(ew.from),
      endKind: resolveKind(ew.to),
      obstacles,
      fastPreview: true,
    });
    root.add(wh.mesh);
    wireHandles.push(wh);
  }

  // Optional 3D Enclosure CAD Shell overlay (translucent base & lid so internal circuit remains visible)
  const disposableGeos: THREE.BufferGeometry[] = [];
  const disposableMats: THREE.Material[] = [];
  if (mode === 'circuit_case' && subject.enclosureConfig) {
    const cfg: EnclosureConfig = {
      ...DEFAULT_ENCLOSURE_CONFIG,
      ...subject.enclosureConfig,
      customCutouts: Array.isArray(subject.enclosureConfig.customCutouts)
        ? subject.enclosureConfig.customCutouts
        : [],
    };
    const built = buildEnclosureGeometries(cfg, subject.components, bp, boardPresent);
    disposableGeos.push(built.baseGeometry, built.lidGeometry, built.mountsGeometry);

    const baseMat = new THREE.MeshStandardMaterial({
      color: cfg.caseColorHex || '#334155',
      roughness: 0.55,
      metalness: 0.08,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    });
    const mountsMat = new THREE.MeshStandardMaterial({
      color: '#0F766E',
      roughness: 0.6,
      metalness: 0.05,
    });
    const lidMat = new THREE.MeshStandardMaterial({
      color: cfg.lidColorHex || '#EA580C',
      roughness: 0.45,
      metalness: 0.05,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    disposableMats.push(baseMat, mountsMat, lidMat);

    const baseMesh = new THREE.Mesh(built.baseGeometry, baseMat);
    baseMesh.position.set(built.bounds.centerXMm, 0, built.bounds.centerZMm);
    root.add(baseMesh);

    if ((built.mountsGeometry.getAttribute('position')?.count ?? 0) > 0) {
      const mountsMesh = new THREE.Mesh(built.mountsGeometry, mountsMat);
      mountsMesh.position.set(built.bounds.centerXMm, 0, built.bounds.centerZMm);
      root.add(mountsMesh);
    }

    const hasLid =
      cfg.style !== 'open_frame' &&
      cfg.lidStyle !== 'none' &&
      (built.lidGeometry.getAttribute('position')?.count ?? 0) > 0;
    if (hasLid) {
      const lidMesh = new THREE.Mesh(built.lidGeometry, lidMat);
      lidMesh.position.set(built.bounds.centerXMm, built.bounds.lidPivotY, built.bounds.centerZMm);
      lidMesh.rotation.set(built.bounds.lidTiltRad, 0, 0);
      root.add(lidMesh);
    }
  }

  scene.add(root);
  const box = new THREE.Box3().setFromObject(root);
  const center = box.isEmpty() ? new THREE.Vector3(0, 6, 0) : box.getCenter(new THREE.Vector3());
  const sz = box.isEmpty() ? new THREE.Vector3(60, 20, 60) : box.getSize(new THREE.Vector3());

  const matW = Math.max(sz.x + 28, 76);
  const matL = Math.max(sz.z + 28, 76);
  const padGeo = new THREE.BoxGeometry(matW, 0.8, matL);
  const padMat = new THREE.MeshStandardMaterial({
    color: '#e7decb',
    roughness: 0.92,
    metalness: 0.02,
  });
  const padMesh = new THREE.Mesh(padGeo, padMat);
  padMesh.position.set(center.x, -0.5, center.z);
  const borderGeo = new THREE.EdgesGeometry(padGeo);
  const borderMat = new THREE.LineBasicMaterial({ color: '#c4b49a' });
  const padBorder = new THREE.LineSegments(borderGeo, borderMat);
  padBorder.position.copy(padMesh.position);
  scene.add(padMesh, padBorder);

  const span = Math.max(sz.x * 0.96, sz.z * 1.18, sz.y * 1.45, 56);
  const dist = span * 1.24;

  camera.position.set(center.x + dist * 0.5, center.y + dist * 0.72, center.z + dist * 0.72);
  camera.lookAt(center.x, center.y + sz.y * 0.1, center.z);
  camera.updateProjectionMatrix();

  renderer.render(scene, camera);

  const dataUrl = renderer.domElement.toDataURL('image/png');

  if (boardPresent) {
    root.remove(sharedEsp.group);
  }
  scene.remove(root, padMesh, padBorder);
  padGeo.dispose();
  padMat.dispose();
  borderGeo.dispose();
  borderMat.dispose();
  for (const g of disposableGeos) g.dispose();
  for (const m of disposableMats) m.dispose();
  for (const { handle } of compMap.values()) handle.dispose();
  for (const wh of wireHandles) wh.dispose();

  return dataUrl && dataUrl.startsWith('data:image/png') ? dataUrl : null;
}

/**
 * Renders full 3D circuit assemblies (ESP32 + components + obstacle-routed DuPont jumper wires)
 * for template gallery cards using a single WebGLRenderer and caches PNG data URLs.
 */
export async function renderTemplateThumbnails(
  presets: StarterPreset[],
  onProgress?: (presetId: string, dataUrl: string) => void,
): Promise<Record<string, string>> {
  for (const p of presets) {
    const cached = templateThumbnailCache.get(p.id);
    if (cached) onProgress?.(p.id, cached);
  }

  const missing = presets.filter((p) => !templateThumbnailCache.has(p.id));
  if (missing.length === 0) {
    const out: Record<string, string> = {};
    for (const p of presets) {
      const url = templateThumbnailCache.get(p.id);
      if (url) out[p.id] = url;
    }
    return out;
  }

  if (onProgress) {
    templateProgressListeners.add(onProgress);
  }

  try {
    if (inflightTemplateBatch) {
      await inflightTemplateBatch;
      const out: Record<string, string> = {};
      for (const p of presets) {
        const url = templateThumbnailCache.get(p.id);
        if (url) out[p.id] = url;
      }
      return out;
    }

    inflightTemplateBatch = (async () => {
      const glMode = probeWebGlMode();
      if (glMode === 'none') return {};
      const isSoftware = glMode === 'software';
      await new Promise<void>((resolve) => window.setTimeout(resolve, 60));
      await ensureHardwareFontsReady();

      let renderer: THREE.WebGLRenderer | null = null;
      let envTex: THREE.Texture | null = null;
      let sharedEsp: ReturnType<typeof buildEsp32BoardGroup> | null = null;
      try {
        const w = isSoftware ? 340 : 440;
        const h = isSoftware ? 200 : 260;
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftware,
          alpha: true,
          preserveDrawingBuffer: true,
          powerPreference: 'low-power',
        });
        renderer.shadowMap.enabled = false;
        renderer.setPixelRatio(1);
        renderer.setSize(w, h);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = isSoftware ? 1.18 : 1.08;
        setModelMaxAnisotropy(isSoftware ? 1 : renderer.capabilities.getMaxAnisotropy());

        const scene = new THREE.Scene();
        if (!isSoftware) {
          const pmrem = new THREE.PMREMGenerator(renderer);
          const env = new RoomEnvironment();
          envTex = pmrem.fromScene(env, 0.04).texture;
          scene.environment = envTex;
          pmrem.dispose();
        }

        const hemi = new THREE.HemisphereLight(0xfffdf9, 0xd6cfc2, isSoftware ? 1.42 : 0.95);
        const dir = new THREE.DirectionalLight(0xfff6ec, isSoftware ? 1.65 : 1.38);
        dir.position.set(58, 96, 68);
        const fill = new THREE.DirectionalLight(0xdbeafe, isSoftware ? 0.72 : 0.45);
        fill.position.set(-55, 44, -55);
        const frontFill = new THREE.DirectionalLight(0xffffff, isSoftware ? 0.48 : 0.2);
        frontFill.position.set(0, 35, 90);
        scene.add(hemi, dir, fill, frontFill);

        const camera = new THREE.PerspectiveCamera(32, w / h, 0.5, 900);
        sharedEsp = buildEsp32BoardGroup();

        for (const preset of missing) {
          const dataUrl = renderSingleAssemblySnapshot({
            subject: {
              id: preset.id,
              versionKey: 'preset',
              boardPresent: true,
              boardPose: preset.boardPose,
              components: preset.components,
              extraWires: preset.extraWires,
              enclosureConfig: preset.enclosureOverrides,
            },
            mode: 'circuit',
            sharedEsp,
            scene,
            camera,
            renderer,
          });
          if (dataUrl) {
            templateThumbnailCache.set(preset.id, dataUrl);
            for (const listener of templateProgressListeners) {
              listener(preset.id, dataUrl);
            }
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, isSoftware ? 32 : 8));
        }
      } catch (err) {
        console.warn('[thumbnailRenderer:templates]', err);
      } finally {
        sharedEsp?.dispose();
        envTex?.dispose();
        if (renderer) renderer.dispose();
        inflightTemplateBatch = null;
      }

      const out: Record<string, string> = {};
      for (const p of presets) {
        const url = templateThumbnailCache.get(p.id);
        if (url) out[p.id] = url;
      }
      return out;
    })();

    return await inflightTemplateBatch;
  } finally {
    if (onProgress) {
      templateProgressListeners.delete(onProgress);
    }
  }
}

/**
 * Renders 3D previews for User / Community Work projects (either circuit-only or circuit + translucent 3D Enclosure CAD),
 * consulting IndexedDB thumbnailCache first so previously rendered works appear instantly with zero Firestore storage cost.
 */
export async function renderProjectThumbnails(
  subjects: ProjectThumbnailSubject[],
  mode: ProjectThumbnailMode,
  onProgress?: (id: string, dataUrl: string) => void,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const missing: ProjectThumbnailSubject[] = [];

  for (const subj of subjects) {
    const key = makeProjectThumbCacheKey(subj.id, subj.versionKey, mode);
    let url = projectThumbnailCache.get(key) ?? null;
    if (!url) {
      url = await getCachedThumbnail(key);
      if (url) projectThumbnailCache.set(key, url);
    }
    if (url) {
      out[subj.id] = url;
      onProgress?.(subj.id, url);
    } else {
      missing.push(subj);
    }
  }

  if (missing.length === 0) return out;

  const wrappedListener = onProgress
    ? (cacheKey: string, id: string, dataUrl: string) => {
        if (subjects.some((s) => makeProjectThumbCacheKey(s.id, s.versionKey, mode) === cacheKey)) {
          onProgress(id, dataUrl);
        }
      }
    : null;
  if (wrappedListener) projectProgressListeners.add(wrappedListener);

  try {
    if (inflightProjectBatch) {
      await inflightProjectBatch;
      for (const subj of subjects) {
        const key = makeProjectThumbCacheKey(subj.id, subj.versionKey, mode);
        const url = projectThumbnailCache.get(key);
        if (url) out[subj.id] = url;
      }
      return out;
    }

    inflightProjectBatch = (async () => {
      const glMode = probeWebGlMode();
      if (glMode === 'none') return {};
      const isSoftware = glMode === 'software';
      await new Promise<void>((resolve) => window.setTimeout(resolve, 40));
      await ensureHardwareFontsReady();

      let renderer: THREE.WebGLRenderer | null = null;
      let envTex: THREE.Texture | null = null;
      let sharedEsp: ReturnType<typeof buildEsp32BoardGroup> | null = null;

      try {
        const w = isSoftware ? 340 : 440;
        const h = isSoftware ? 200 : 260;
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftware,
          alpha: true,
          preserveDrawingBuffer: true,
          powerPreference: 'low-power',
        });
        renderer.shadowMap.enabled = false;
        renderer.setPixelRatio(1);
        renderer.setSize(w, h);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = isSoftware ? 1.18 : 1.08;
        setModelMaxAnisotropy(isSoftware ? 1 : renderer.capabilities.getMaxAnisotropy());

        const scene = new THREE.Scene();
        if (!isSoftware) {
          const pmrem = new THREE.PMREMGenerator(renderer);
          const env = new RoomEnvironment();
          envTex = pmrem.fromScene(env, 0.04).texture;
          scene.environment = envTex;
          pmrem.dispose();
        }

        const hemi = new THREE.HemisphereLight(0xfffdf9, 0xd6cfc2, isSoftware ? 1.42 : 0.95);
        const dir = new THREE.DirectionalLight(0xfff6ec, isSoftware ? 1.65 : 1.38);
        dir.position.set(58, 96, 68);
        const fill = new THREE.DirectionalLight(0xdbeafe, isSoftware ? 0.72 : 0.45);
        fill.position.set(-55, 44, -55);
        const frontFill = new THREE.DirectionalLight(0xffffff, isSoftware ? 0.48 : 0.2);
        frontFill.position.set(0, 35, 90);
        scene.add(hemi, dir, fill, frontFill);

        const camera = new THREE.PerspectiveCamera(32, w / h, 0.5, 900);
        sharedEsp = buildEsp32BoardGroup();

        for (const subj of missing) {
          const cacheKey = makeProjectThumbCacheKey(subj.id, subj.versionKey, mode);
          const dataUrl = renderSingleAssemblySnapshot({
            subject: subj,
            mode,
            sharedEsp,
            scene,
            camera,
            renderer,
          });
          if (dataUrl) {
            projectThumbnailCache.set(cacheKey, dataUrl);
            void setCachedThumbnail(cacheKey, dataUrl);
            for (const listener of projectProgressListeners) {
              listener(cacheKey, subj.id, dataUrl);
            }
          }
          await new Promise<void>((resolve) => window.setTimeout(resolve, isSoftware ? 32 : 8));
        }
      } catch (err) {
        console.warn('[thumbnailRenderer:projects]', err);
      } finally {
        sharedEsp?.dispose();
        envTex?.dispose();
        if (renderer) renderer.dispose();
        inflightProjectBatch = null;
      }

      const rendered: Record<string, string> = {};
      for (const subj of subjects) {
        const key = makeProjectThumbCacheKey(subj.id, subj.versionKey, mode);
        const url = projectThumbnailCache.get(key);
        if (url) rendered[subj.id] = url;
      }
      return rendered;
    })();

    const batchRes = await inflightProjectBatch;
    return { ...out, ...batchRes };
  } finally {
    if (wrappedListener) {
      projectProgressListeners.delete(wrappedListener);
    }
  }
}

