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

function isHardwareWebGlAvailable(): boolean {
  if (typeof document === 'undefined' || typeof window === 'undefined') return false;
  try {
    const probeCanvas = document.createElement('canvas');
    const probeGl = probeCanvas.getContext('webgl2');
    if (!probeGl) return false;
    const ext = probeGl.getExtension('WEBGL_debug_renderer_info');
    const gpuName = String(
      probeGl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : probeGl.RENDERER),
    );
    probeGl.getExtension('WEBGL_lose_context')?.loseContext();
    if (/SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpuName)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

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
    if (!isHardwareWebGlAvailable()) return {};
    await ensureHardwareFontsReady();

    let renderer: THREE.WebGLRenderer | null = null;
    try {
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

/**
 * Renders full 3D circuit assemblies (ESP32 + components + obstacle-routed DuPont jumper wires)
 * for template gallery cards using a single WebGLRenderer and caches PNG object URLs.
 */
export async function renderTemplateThumbnails(
  presets: StarterPreset[],
): Promise<Record<string, string>> {
  const missing = presets.filter((p) => !templateThumbnailCache.has(p.id));
  if (missing.length === 0) {
    const out: Record<string, string> = {};
    for (const p of presets) {
      const url = templateThumbnailCache.get(p.id);
      if (url) out[p.id] = url;
    }
    return out;
  }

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
    if (!isHardwareWebGlAvailable()) return {};
    await ensureHardwareFontsReady();

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      const w = 384;
      const h = 230;
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'low-power',
      });
      renderer.setPixelRatio(1);
      renderer.setSize(w, h);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      setModelMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());

      const scene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(renderer);
      const env = new RoomEnvironment();
      const envTex = pmrem.fromScene(env, 0.04).texture;
      scene.environment = envTex;
      pmrem.dispose();

      const hemi = new THREE.HemisphereLight(0xfdfbf7, 0xd6cfc2, 0.95);
      const dir = new THREE.DirectionalLight(0xfff6ec, 1.38);
      dir.position.set(58, 92, 68);
      const fill = new THREE.DirectionalLight(0xe2e8f0, 0.45);
      fill.position.set(-55, 42, -55);
      scene.add(hemi, dir, fill);

      const camera = new THREE.PerspectiveCamera(32, w / h, 0.5, 650);
      const upVec = new THREE.Vector3(0, 1, 0);

      for (const preset of missing) {
        const root = new THREE.Group();
        const esp = buildEsp32BoardGroup();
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
        esp.group.rotation.order = 'YXZ';
        esp.group.position.set(bp.xMm, bMet.groundLiftY + Math.max(0, bp.yMm ?? 0), bp.zMm);
        esp.group.rotation.set(
          (bRotX * Math.PI) / 180,
          (bp.rotationDeg * Math.PI) / 180,
          (bRotZ * Math.PI) / 180,
        );
        esp.group.updateMatrix();
        root.add(esp.group);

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
              pos: getEsp32PinWorldLocalPos(ep.pinLabel, fallbackSide).applyMatrix4(esp.group.matrix),
              normal: upVec.clone().applyQuaternion(esp.group.quaternion).normalize(),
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
              pinKey === 'gnd' || pinKey === 'cathode'
                ? '#1E293B'
                : pinKey === 'vcc' || pinKey === 'out_pos'
                  ? '#DC2626'
                  : pinMeta?.defaultColor || '#F97316';
            const wh = buildJumperWireMesh(startPose.pos, endPose.pos, wireColor, undefined, {
              startNormal: startPose.normal,
              endNormal: endPose.normal,
              startKind: 'male',
              endKind: resolveKind({ kind: 'comp', compId: comp.id, pinKey }),
              obstacles,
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
          });
          root.add(wh.mesh);
          wireHandles.push(wh);
        }

        scene.add(root);
        const box = new THREE.Box3().setFromObject(root);
        const center = box.getCenter(new THREE.Vector3());
        const sz = box.getSize(new THREE.Vector3());
        const span = Math.max(sz.x, sz.z * 1.15, sz.y * 1.4, 48);
        const dist = span * 1.38;

        camera.position.set(center.x + dist * 0.56, center.y + dist * 0.72, center.z + dist * 0.68);
        camera.lookAt(center.x, center.y + sz.y * 0.12, center.z);
        camera.updateProjectionMatrix();

        renderer.render(scene, camera);

        const blobUrl = await new Promise<string | null>((resolve) => {
          renderer?.domElement.toBlob(
            (blob) => resolve(blob ? URL.createObjectURL(blob) : null),
            'image/png',
          );
        });

        if (blobUrl) {
          templateThumbnailCache.set(preset.id, blobUrl);
        }

        scene.remove(root);
        esp.dispose();
        for (const { handle } of compMap.values()) handle.dispose();
        for (const wh of wireHandles) wh.dispose();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }

      envTex.dispose();
    } catch {
      // Safe fallback to SVG schematic preview
    } finally {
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

  return inflightTemplateBatch;
}
