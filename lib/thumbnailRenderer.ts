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
  BoardPose,
  ComponentType,
  PlacedComponent,
  StarterPreset,
  WireEndpointRef,
} from './types';

const thumbnailCache = new Map<ComponentType, string>();
let inflightBatch: Promise<Partial<Record<ComponentType, string>>> | null = null;

const templateThumbnailCache = new Map<string, string>();
let inflightTemplateBatch: Promise<Record<string, string>> | null = null;
const templateProgressListeners = new Set<(presetId: string, dataUrl: string) => void>();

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

/**
 * Renders full 3D circuit assemblies (ESP32 + components + obstacle-routed DuPont jumper wires)
 * for template gallery cards using a single WebGLRenderer and caches PNG data URLs.
 * Works reliably in both hardware GPU and software WebGL environments, with StrictMode-safe progress broadcasting.
 */
export async function renderTemplateThumbnails(
  presets: StarterPreset[],
  onProgress?: (presetId: string, dataUrl: string) => void,
): Promise<Record<string, string>> {
  // Immediately replay already-cached thumbnails to caller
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
      // Let the Templates page paint immediately before WebGL compiles shaders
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
        const upVec = new THREE.Vector3(0, 1, 0);

        // Build ONE ESP32 board and reuse it across all template snapshots (8x fewer texture uploads!)
        sharedEsp = buildEsp32BoardGroup();

        for (const preset of missing) {
          const root = new THREE.Group();
          const bp: BoardPose = preset.boardPose;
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

          const compMap = new Map<string, { comp: PlacedComponent; handle: ComponentVisualHandle }>();
          for (const comp of preset.components) {
            const spec = COMPONENT_CATALOG[comp.type];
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
              return {
                pos: getEsp32PinWorldLocalPos(ep.pinLabel, fallbackSide).applyMatrix4(sharedEsp!.group.matrix),
                normal: upVec.clone().applyQuaternion(sharedEsp!.group.quaternion).normalize(),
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

          const obstacles = buildCircuitWireObstacles(bp, true, preset.components);
          const wireHandles: JumperWireHandle[] = [];

          for (const comp of preset.components) {
            for (const [pinKey, targetLabel] of Object.entries(comp.pinMap)) {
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

          for (const ew of preset.extraWires ?? []) {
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

          scene.add(root);
          const box = new THREE.Box3().setFromObject(root);
          const center = box.getCenter(new THREE.Vector3());
          const sz = box.getSize(new THREE.Vector3());

          // Subtle warm studio drafting mat grounded beneath the circuit assembly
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
          if (dataUrl && dataUrl.startsWith('data:image/png')) {
            templateThumbnailCache.set(preset.id, dataUrl);
            for (const listener of templateProgressListeners) {
              listener(preset.id, dataUrl);
            }
          }

          root.remove(sharedEsp.group);
          scene.remove(root, padMesh, padBorder);
          padGeo.dispose();
          padMat.dispose();
          borderGeo.dispose();
          borderMat.dispose();
          for (const { handle } of compMap.values()) handle.dispose();
          for (const wh of wireHandles) wh.dispose();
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
