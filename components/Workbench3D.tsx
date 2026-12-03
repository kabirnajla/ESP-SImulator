'use client';

import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  buildComponentVisual,
  buildEsp32BoardGroup,
  buildJumperWireMesh,
  buildWireCurve,
  ComponentVisualHandle,
  ensureHardwareFontsReady,
  Esp32BoardHandles,
  getEsp32PinWorldLocalPos,
  JumperWireHandle,
  setModelMaxAnisotropy,
} from '@/lib/esp32Model';
import { CadOutlinePass } from '@/lib/cadOutlinePass';
import {
  buildEnclosureGeometries,
  BuiltEnclosureGeometries,
} from '@/lib/enclosureBuilder';
import { COMPONENT_CATALOG, ESP32_BOARD_DIMS, extractGpioNumber, findPinByLabel } from '@/lib/esp32Pinout';
import { getRotatedHalfExtents, resolveNonOverlappingPose } from '@/lib/layoutPhysics';
import {
  BoardPose,
  EnclosureConfig,
  EnclosureMetrics,
  EnvironmentInputs,
  PlacedComponent,
  SelectionTarget,
  SimulationState,
  ViewPresentation,
  WorkspaceMode,
} from '@/lib/types';
import { computeEnclosureMetrics } from '@/lib/stlExporter';

export type CameraPreset = 'iso' | 'top' | 'front' | 'side' | 'enclosure' | 'print_bed';
export type InteractionTool = 'orbit' | 'move' | 'wire';

export type WireEndpoint =
  | { kind: 'esp32'; pinLabel: string }
  | { kind: 'comp'; compId: string; pinKey: string };

export interface Workbench3DProps {
  mode: WorkspaceMode;
  interactionTool: InteractionTool;
  boardPresent: boolean;
  boardPose: BoardPose;
  components: PlacedComponent[];
  selection: SelectionTarget;
  pendingWireFrom: WireEndpoint | null;
  onSelect: (target: SelectionTarget) => void;
  onMoveBoard: (nextPose: BoardPose) => void;
  onMoveComponent: (id: string, xMm: number, zMm: number) => void;
  onWirePinPick: (endpoint: WireEndpoint) => void;
  onConnectWire: (from: WireEndpoint, to: WireEndpoint) => void;
  onReconnectWire: (
    wire: { compId: string; pinKey: string },
    draggedEnd: 'esp32' | 'comp',
    target: WireEndpoint,
  ) => void;
  onToggleButton3D: (componentId: string, pressed: boolean) => void;
  simState: SimulationState;
  envInputs: EnvironmentInputs;
  enclosureConfig: EnclosureConfig;
  showEnclosureInSim: boolean;
  viewPresentation: ViewPresentation;
  explodeAmount: number;
  cameraPresetTrigger: { preset: CameraPreset; seq: number } | null;
  focusTargetTrigger: { target: SelectionTarget; seq: number } | null;
  onEnclosureBuilt?: (built: BuiltEnclosureGeometries, metrics: EnclosureMetrics) => void;
}

const CAMERA_PRESETS: Record<
  CameraPreset,
  { pos: [number, number, number]; target: [number, number, number] }
> = {
  iso: { pos: [82, 88, 108], target: [0, 8, 0] },
  top: { pos: [0, 148, 2], target: [0, 4, 0] },
  front: { pos: [0, 38, 134], target: [0, 12, 0] },
  side: { pos: [132, 42, 0], target: [0, 12, 0] },
  enclosure: { pos: [128, 132, 156], target: [0, 18, -8] },
  print_bed: { pos: [0, 240, 228], target: [0, 4, 0] },
};

export default function Workbench3D({
  mode,
  interactionTool,
  boardPresent,
  boardPose,
  components,
  selection,
  pendingWireFrom,
  onSelect,
  onMoveBoard,
  onMoveComponent,
  onWirePinPick,
  onConnectWire,
  onReconnectWire,
  onToggleButton3D,
  simState,
  envInputs,
  enclosureConfig,
  showEnclosureInSim,
  viewPresentation,
  explodeAmount,
  cameraPresetTrigger,
  focusTargetTrigger,
  onEnclosureBuilt,
}: Workbench3DProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [hoverLabel, setHoverLabel] = useState<{ text: string; x: number; y: number } | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string | null>(null);

  const callbacksRef = useRef({
    onSelect,
    onMoveBoard,
    onMoveComponent,
    onWirePinPick,
    onConnectWire,
    onReconnectWire,
    onToggleButton3D,
    onEnclosureBuilt,
  });

  const liveStateRef = useRef({
    mode,
    interactionTool,
    boardPresent,
    boardPose,
    components,
    selection,
    pendingWireFrom,
    simState,
    envInputs,
    enclosureConfig,
    showEnclosureInSim,
    viewPresentation,
    explodeAmount,
  });

  useEffect(() => {
    callbacksRef.current = {
      onSelect,
      onMoveBoard,
      onMoveComponent,
      onWirePinPick,
      onConnectWire,
      onReconnectWire,
      onToggleButton3D,
      onEnclosureBuilt,
    };
  }, [
    onSelect,
    onMoveBoard,
    onMoveComponent,
    onWirePinPick,
    onConnectWire,
    onReconnectWire,
    onToggleButton3D,
    onEnclosureBuilt,
  ]);

  useEffect(() => {
    liveStateRef.current = {
      mode,
      interactionTool,
      boardPresent,
      boardPose,
      components,
      selection,
      pendingWireFrom,
      simState,
      envInputs,
      enclosureConfig,
      showEnclosureInSim,
      viewPresentation,
      explodeAmount,
    };
  }, [
    mode,
    interactionTool,
    boardPresent,
    boardPose,
    components,
    selection,
    pendingWireFrom,
    simState,
    envInputs,
    enclosureConfig,
    showEnclosureInSim,
    viewPresentation,
    explodeAmount,
  ]);

  const sceneCtrlRef = useRef<{
    rebuildCircuit: () => void;
    rebuildEnclosure: () => void;
    updateSimulationVisuals: () => void;
    updateSelectionVisuals: () => void;
    applyCameraPreset: (preset: CameraPreset) => void;
    focusOnTarget: (target: SelectionTarget) => void;
    requestRender: () => void;
  } | null>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = (() => {
      try {
        const c = document.createElement('canvas');
        const gl = c.getContext('webgl2');
        if (!gl) return true;
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
        const gpu = String(gl.getParameter(param));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
      } catch {
        return true;
      }
    })();

    const computePixelRatio = () => {
      if (isSoftwareGl) return 1;
      const rect = container.getBoundingClientRect();
      const viewportScale =
        container.clientWidth > 0
          ? Math.max(1, container.clientWidth / Math.max(1, rect.width))
          : 1;
      return Math.min(2, Math.max(1.5, window.devicePixelRatio * viewportScale));
    };

    const width = container.clientWidth || 900;
    const height = container.clientHeight || 640;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    const pixelRatio = computePixelRatio();
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    setModelMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());

    const outlinePass = new CadOutlinePass(renderer, isSoftwareGl, {
      lineColor: '#151a2c',
      thickness: 1.05,
      opacity: 0.9,
    });
    outlinePass.setSize(width, height, pixelRatio);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xfaf8f3);
    scene.fog = new THREE.Fog(0xfaf8f3, 240, 480);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(40, width / height, 0.5, 850);
    camera.position.set(...CAMERA_PRESETS.iso.pos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(...CAMERA_PRESETS.iso.target);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.07;
    controls.minDistance = 24;
    controls.maxDistance = 310;
    controls.maxPolarAngle = Math.PI / 2 - 0.04;

    const hemi = new THREE.HemisphereLight(0xf1f5f9, 0xd6d0c4, 0.85);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e6, 1.55);
    keyLight.position.set(75, 130, 85);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -120;
    keyLight.shadow.camera.right = 120;
    keyLight.shadow.camera.top = 120;
    keyLight.shadow.camera.bottom = -120;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xe0f2fe, 0.55);
    rimLight.position.set(-85, 65, -75);
    scene.add(rimLight);

    const deskGeo = new THREE.PlaneGeometry(520, 520);
    const deskMat = new THREE.MeshStandardMaterial({
      color: 0xf4f0e6,
      roughness: 0.92,
      metalness: 0,
    });
    const deskMesh = new THREE.Mesh(deskGeo, deskMat);
    deskMesh.rotation.x = -Math.PI / 2;
    deskMesh.position.y = -0.04;
    deskMesh.receiveShadow = true;
    deskMesh.layers.set(1);
    scene.add(deskMesh);

    const gridHelper = new THREE.GridHelper(260, 26, 0xc2b9a7, 0xe4dfd3);
    gridHelper.position.y = 0.01;
    gridHelper.layers.set(1);
    scene.add(gridHelper);

    const bedOutlineGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(220, 0.2, 220));
    const bedOutlineMat = new THREE.LineBasicMaterial({
      color: 0xea580c,
      transparent: true,
      opacity: 0.45,
    });
    const bedOutline = new THREE.LineSegments(bedOutlineGeo, bedOutlineMat);
    bedOutline.position.y = 0.1;
    bedOutline.visible = false;
    bedOutline.layers.set(1);
    scene.add(bedOutline);

    const circuitRoot = new THREE.Group();
    const enclosureRoot = new THREE.Group();
    scene.add(circuitRoot, enclosureRoot);

    let esp32Handles: Esp32BoardHandles | null = null;
    const compHandlesMap = new Map<
      string,
      { handle: ComponentVisualHandle; comp: PlacedComponent }
    >();
    let wireHandles: JumperWireHandle[] = [];
    const wiresGroup = new THREE.Group();
    circuitRoot.add(wiresGroup);

    // Selection ring (unit radius 1.0, scaled dynamically to match object footprint)
    const selRingGeo = new THREE.RingGeometry(0.92, 1.04, 40);
    const selRingMat = new THREE.MeshBasicMaterial({
      color: 0xea580c,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.88,
    });
    const selRing = new THREE.Mesh(selRingGeo, selRingMat);
    selRing.rotation.x = -Math.PI / 2;
    selRing.position.y = 0.25;
    selRing.visible = false;
    selRing.layers.set(1);
    circuitRoot.add(selRing);

    // Pin markers (selected start pin + hovered pin highlight)
    const wireMarkerGeo = new THREE.TorusGeometry(1.7, 0.35, 10, 24);
    const wireMarkerMat = new THREE.MeshBasicMaterial({ color: 0xea580c });
    const wireMarker = new THREE.Mesh(wireMarkerGeo, wireMarkerMat);
    wireMarker.rotation.x = Math.PI / 2;
    wireMarker.visible = false;
    wireMarker.layers.set(1);
    circuitRoot.add(wireMarker);

    const hoverRingGeo = new THREE.TorusGeometry(1.55, 0.3, 10, 24);
    const hoverRingMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9 });
    const hoverRing = new THREE.Mesh(hoverRingGeo, hoverRingMat);
    hoverRing.rotation.x = Math.PI / 2;
    hoverRing.visible = false;
    hoverRing.layers.set(1);
    circuitRoot.add(hoverRing);

    // Live rubber-band 3D preview wire during click-drag wiring
    const previewWireMat = new THREE.MeshStandardMaterial({
      color: 0xea580c,
      emissive: 0xea580c,
      emissiveIntensity: 0.5,
      roughness: 0.35,
    });
    let previewWireMesh: THREE.Mesh | null = null;

    let baseMesh: THREE.Mesh | null = null;
    let lidMesh: THREE.Mesh | null = null;
    let mountsMesh: THREE.Mesh | null = null;
    let currentBuilt: BuiltEnclosureGeometries | null = null;

    const baseMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(liveStateRef.current.enclosureConfig.caseColorHex),
      roughness: 0.58,
      metalness: 0.08,
    });
    const lidMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(liveStateRef.current.enclosureConfig.lidColorHex),
      roughness: 0.42,
      metalness: 0.06,
      transparent: false,
      opacity: 1,
    });
    const mountsMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#0F766E'),
      roughness: 0.5,
      metalness: 0.12,
    });

    let curExplode = liveStateRef.current.explodeAmount;
    let camTransition: { targetPos: THREE.Vector3; targetLook: THREE.Vector3 } | null = null;

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;
    let lastTime = performance.now();

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function updatePreviewWire(startLocal: THREE.Vector3 | null, endLocal: THREE.Vector3 | null) {
      if (previewWireMesh) {
        circuitRoot.remove(previewWireMesh);
        previewWireMesh.geometry.dispose();
        previewWireMesh = null;
      }
      if (!startLocal || !endLocal) return;
      if (startLocal.distanceTo(endLocal) < 0.5) return;
      const curve = buildWireCurve(startLocal, endLocal);
      const geo = new THREE.TubeGeometry(curve, 32, 0.52, 8, false);
      previewWireMesh = new THREE.Mesh(geo, previewWireMat);
      previewWireMesh.layers.set(1);
      circuitRoot.add(previewWireMesh);
    }

    function resolveEndpointLocalPos(ep: WireEndpoint): THREE.Vector3 | null {
      if (ep.kind === 'esp32') {
        if (!esp32Handles || !liveStateRef.current.boardPresent) return null;
        esp32Handles.group.updateMatrix();
        return getEsp32PinWorldLocalPos(ep.pinLabel).applyMatrix4(esp32Handles.group.matrix);
      }
      const entry = compHandlesMap.get(ep.compId);
      const off = entry?.handle.pinOffsets[ep.pinKey];
      if (!entry || !off) return null;
      entry.handle.group.updateMatrix();
      return off.clone().applyMatrix4(entry.handle.group.matrix);
    }

    function updateSelectionVisuals() {
      const st = liveStateRef.current;
      const isPrintBed = st.mode === 'enclosure' && st.viewPresentation === 'print_bed';

      // Wire highlight
      for (const wh of wireHandles) {
        const isWireSel =
          st.selection?.kind === 'wire' &&
          wh.meta?.compId === st.selection.compId &&
          wh.meta?.pinKey === st.selection.pinKey;
        wh.setHighlighted(Boolean(isWireSel));
      }

      if (isPrintBed) {
        selRing.visible = false;
        wireMarker.visible = false;
        return;
      }

      if (st.selection?.kind === 'esp32' && st.boardPresent) {
        const { halfW, halfL } = getRotatedHalfExtents(
          ESP32_BOARD_DIMS.widthMm,
          ESP32_BOARD_DIMS.lengthMm,
          st.boardPose.rotationDeg,
        );
        const r = Math.hypot(halfW, halfL) + 3.5;
        selRing.visible = true;
        selRing.scale.set(r, r, 1);
        selRing.position.set(st.boardPose.xMm, 0.25, st.boardPose.zMm);
      } else if (st.selection?.kind === 'comp') {
        const entry = compHandlesMap.get(st.selection.id);
        if (entry) {
          const spec = COMPONENT_CATALOG[entry.comp.type];
          const { halfW, halfL } = getRotatedHalfExtents(
            spec.footprintMm.width,
            spec.footprintMm.length,
            entry.comp.rotationDeg,
          );
          const r = Math.max(8, Math.hypot(halfW, halfL) + 3.0);
          selRing.visible = true;
          selRing.scale.set(r, r, 1);
          selRing.position.set(entry.comp.xMm, 0.25, entry.comp.zMm);
        } else {
          selRing.visible = false;
        }
      } else {
        selRing.visible = false;
      }

      if (st.pendingWireFrom) {
        const p = resolveEndpointLocalPos(st.pendingWireFrom);
        if (p) {
          wireMarker.position.copy(p).add(new THREE.Vector3(0, 2.2, 0));
          wireMarker.visible = true;
        } else {
          wireMarker.visible = false;
        }
      } else {
        wireMarker.visible = false;
      }
    }

    function applyTransforms(dt: number) {
      const st = liveStateRef.current;
      const showEnc = st.mode === 'enclosure' || st.showEnclosureInSim;
      const isPrintBed = st.mode === 'enclosure' && st.viewPresentation === 'print_bed';

      bedOutline.visible = isPrintBed;

      const targetExplode = isPrintBed
        ? 0
        : st.mode === 'enclosure' && st.viewPresentation === 'exploded'
          ? Math.max(0.45, st.explodeAmount)
          : st.explodeAmount;
      curExplode = isSoftwareGl
        ? targetExplode
        : THREE.MathUtils.damp(curExplode, targetExplode, 8, dt);

      const bounds = currentBuilt?.bounds;
      const floorT = st.enclosureConfig.floorThicknessMm;
      const standoff = st.enclosureConfig.includePcbStandoffs
        ? st.enclosureConfig.standoffHeightMm
        : 0.5;

      circuitRoot.visible = !isPrintBed;
      const boardElevateY = showEnc ? floorT + standoff + curExplode * 16 : 3.5;
      circuitRoot.position.y = boardElevateY;

      if (esp32Handles) {
        esp32Handles.group.visible = st.boardPresent;
        esp32Handles.group.position.set(st.boardPose.xMm, 0, st.boardPose.zMm);
        esp32Handles.group.rotation.y = (st.boardPose.rotationDeg * Math.PI) / 180;
      }

      enclosureRoot.visible = showEnc;
      if (showEnc && bounds && baseMesh && lidMesh && mountsMesh) {
        const hasLid = st.enclosureConfig.style !== 'open_frame';
        const hasMounts = (mountsMesh.geometry.getAttribute('position')?.count ?? 0) > 0;
        mountsMesh.visible = hasMounts;

        if (isPrintBed) {
          const gap = 14;
          baseMesh.position.set(hasLid ? -(bounds.outerWidthMm / 2 + gap / 2) : 0, 0, 0);
          baseMesh.rotation.set(0, 0, 0);

          mountsMesh.position.copy(baseMesh.position);
          mountsMesh.rotation.set(0, 0, 0);

          lidMesh.visible = hasLid;
          lidMesh.position.set(
            bounds.outerWidthMm / 2 + gap / 2,
            st.enclosureConfig.lidThicknessMm,
            0,
          );
          lidMesh.rotation.set(Math.PI, 0, 0);
        } else {
          baseMesh.position.set(bounds.centerXMm, 0, bounds.centerZMm);
          baseMesh.rotation.set(0, 0, 0);

          mountsMesh.position.set(bounds.centerXMm, curExplode * 6, bounds.centerZMm);
          mountsMesh.rotation.set(0, 0, 0);

          lidMesh.visible = hasLid;
          const lidExplodeLift = curExplode * 34;
          lidMesh.position.set(
            bounds.centerXMm,
            bounds.lidPivotY + lidExplodeLift,
            bounds.centerZMm,
          );
          lidMesh.rotation.set(bounds.lidTiltRad, 0, 0);
        }
      }

      updateSelectionVisuals();

      if (camTransition) {
        if (isSoftwareGl) {
          camera.position.copy(camTransition.targetPos);
          controls.target.copy(camTransition.targetLook);
          camTransition = null;
        } else {
          const factor = 1 - Math.exp(-8 * dt);
          camera.position.lerp(camTransition.targetPos, factor);
          controls.target.lerp(camTransition.targetLook, factor);
          if (
            camera.position.distanceTo(camTransition.targetPos) < 0.3 &&
            controls.target.distanceTo(camTransition.targetLook) < 0.25
          ) {
            camTransition = null;
          }
        }
      }

      return Math.abs(curExplode - targetExplode) > 0.005 || camTransition !== null;
    }

    function requestRender() {
      if (disposed || renderBusy) {
        if (renderBusy) renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        const now = performance.now();
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
        lastTime = now;

        const keepGoing = applyTransforms(dt);
        controls.update();
        outlinePass.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty || keepGoing) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    }

    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', () => {
      camTransition = null;
    });

    function rebuildCircuit() {
      if (!esp32Handles) return;
      for (const { handle } of compHandlesMap.values()) {
        circuitRoot.remove(handle.group);
        handle.dispose();
      }
      compHandlesMap.clear();
      for (const wh of wireHandles) wh.dispose();
      wireHandles = [];
      wiresGroup.clear();

      const st = liveStateRef.current;
      const bp = st.boardPose;
      esp32Handles.group.visible = st.boardPresent;
      esp32Handles.group.position.set(bp.xMm, 0, bp.zMm);
      esp32Handles.group.rotation.y = (bp.rotationDeg * Math.PI) / 180;
      esp32Handles.group.updateMatrix();

      for (const comp of st.components) {
        const handle = buildComponentVisual(comp);
        handle.group.position.set(comp.xMm, comp.yMm, comp.zMm);
        handle.group.rotation.y = (comp.rotationDeg * Math.PI) / 180;
        circuitRoot.add(handle.group);
        compHandlesMap.set(comp.id, { handle, comp });

        if (!st.boardPresent) continue;

        handle.group.updateMatrix();
        for (const [pinKey, targetPinLabel] of Object.entries(comp.pinMap)) {
          if (!targetPinLabel) continue;
          const localPin = handle.pinOffsets[pinKey];
          if (!localPin) continue;
          const endPos = localPin.clone().applyMatrix4(handle.group.matrix);
          const localEspPos = getEsp32PinWorldLocalPos(
            targetPinLabel,
            comp.xMm < bp.xMm ? 'left' : 'right',
          );
          const startPos = localEspPos.clone().applyMatrix4(esp32Handles.group.matrix);
          const pinMeta = findPinByLabel(targetPinLabel);
          const wireColor =
            pinKey === 'gnd' || pinKey === 'cathode'
              ? '#1E293B'
              : pinKey === 'vcc'
                ? '#DC2626'
                : pinMeta?.defaultColor || '#F97316';
          const wire = buildJumperWireMesh(startPos, endPos, wireColor, {
            compId: comp.id,
            pinKey,
            esp32PinLabel: targetPinLabel,
          });
          wiresGroup.add(wire.mesh);
          wireHandles.push(wire);
        }
      }
      updateSelectionVisuals();
      updateSimulationVisuals();
      requestRender();
    }

    function rebuildEnclosure() {
      if (baseMesh) {
        enclosureRoot.remove(baseMesh);
        baseMesh.geometry.dispose();
      }
      if (lidMesh) {
        enclosureRoot.remove(lidMesh);
        lidMesh.geometry.dispose();
      }
      if (mountsMesh) {
        enclosureRoot.remove(mountsMesh);
        mountsMesh.geometry.dispose();
      }

      const st = liveStateRef.current;
      const cfg = st.enclosureConfig;
      const built = buildEnclosureGeometries(
        cfg,
        st.components,
        st.boardPose,
        st.boardPresent,
      );
      currentBuilt = built;

      baseMat.color.set(cfg.caseColorHex);
      lidMat.color.set(cfg.lidColorHex);
      lidMat.transparent = cfg.translucentLid || st.mode === 'simulator';
      lidMat.opacity = cfg.translucentLid
        ? 0.52
        : st.mode === 'simulator'
          ? 0.35
          : 1.0;

      baseMesh = new THREE.Mesh(built.baseGeometry, baseMat);
      baseMesh.castShadow = !isSoftwareGl;
      baseMesh.receiveShadow = true;

      lidMesh = new THREE.Mesh(built.lidGeometry, lidMat);
      lidMesh.castShadow = !isSoftwareGl;
      lidMesh.receiveShadow = true;

      mountsMesh = new THREE.Mesh(built.mountsGeometry, mountsMat);
      mountsMesh.castShadow = !isSoftwareGl;
      mountsMesh.receiveShadow = true;

      enclosureRoot.add(baseMesh, lidMesh, mountsMesh);

      const metrics = computeEnclosureMetrics(
        built.baseGeometry,
        built.lidGeometry,
        built.mountsGeometry,
        built.bounds,
        built.warnings,
      );
      callbacksRef.current.onEnclosureBuilt?.(built, metrics);
      requestRender();
    }

    function updateSimulationVisuals() {
      const { simState: sim, envInputs: env } = liveStateRef.current;

      if (esp32Handles) {
        const gpio2 = sim.pins[2];
        const gpio2Intensity = gpio2
          ? gpio2.pwmDuty > 0
            ? (gpio2.pwmDuty / 255) * 2.4
            : gpio2.digital
              ? 2.4
              : 0.05
          : 0.05;
        esp32Handles.gpio2LedMat.emissiveIntensity = gpio2Intensity;
        const gpio2Halo = esp32Handles.gpio2LedMat.userData.halo as THREE.Sprite | undefined;
        if (gpio2Halo) {
          (gpio2Halo.material as THREE.SpriteMaterial).opacity =
            gpio2Intensity > 0.2 ? Math.min(0.68, gpio2Intensity * 0.28) : 0;
        }
      }

      for (const [id, { handle, comp }] of compHandlesMap.entries()) {
        if (comp.type === 'led') {
          const g = extractGpioNumber(comp.pinMap.anode);
          const p = g !== null ? sim.pins[g] : undefined;
          handle.updateVisual({ digitalVal: p?.digital ?? 0, pwmDuty: p?.pwmDuty ?? 0 });
        } else if (comp.type === 'relay') {
          const g = extractGpioNumber(comp.pinMap.in);
          const p = g !== null ? sim.pins[g] : undefined;
          handle.updateVisual({ digitalVal: p?.digital ?? 0 });
        } else if (comp.type === 'pir') {
          const g = extractGpioNumber(comp.pinMap.out);
          const p = g !== null ? sim.pins[g] : undefined;
          handle.updateVisual({
            motionDetected: env.motionDetected,
            digitalVal: p?.digital ?? 0,
          });
        } else if (comp.type === 'servo') {
          const g = extractGpioNumber(comp.pinMap.sig);
          const angle = g !== null ? (sim.servoAngles[g] ?? 90) : 90;
          handle.updateVisual({ servoAngle: angle });
        } else if (comp.type === 'oled') {
          handle.updateVisual({ oledCommands: sim.oledCommands });
        } else if (comp.type === 'lcd1602') {
          handle.updateVisual({ lcdLines: sim.lcdLines });
        } else if (comp.type === 'neopixel') {
          const g = extractGpioNumber(comp.pinMap.din);
          const cols = g !== null ? sim.neopixelColors[g] : undefined;
          handle.updateVisual({ neopixelColors: cols });
        } else if (comp.type === 'potentiometer') {
          handle.updateVisual({ potValue: env.potValues[id] ?? 2048 });
        } else if (comp.type === 'button') {
          handle.updateVisual({ buttonPressed: Boolean(env.buttonStates[id]) });
        }
      }
      requestRender();
    }

    function applyCameraPreset(preset: CameraPreset) {
      const p = CAMERA_PRESETS[preset];
      camTransition = {
        targetPos: new THREE.Vector3(...p.pos),
        targetLook: new THREE.Vector3(...p.target),
      };
      requestRender();
    }

    function focusOnTarget(target: SelectionTarget) {
      let obj: THREE.Object3D | null = null;
      if (target?.kind === 'esp32' && esp32Handles && liveStateRef.current.boardPresent) {
        obj = esp32Handles.group;
      } else if (target?.kind === 'comp') {
        obj = compHandlesMap.get(target.id)?.handle.group ?? null;
      } else if (target?.kind === 'wire') {
        const wh = wireHandles.find(
          (w) => w.meta?.compId === target.compId && w.meta?.pinKey === target.pinKey,
        );
        obj = wh?.mesh ?? null;
      }
      if (!obj) {
        obj = circuitRoot;
      }

      scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(obj);
      if (box.isEmpty()) return;

      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxExtent = Math.max(16, size.length());
      const dist = Math.max(46, Math.min(185, maxExtent * 1.85));

      const viewDir = camera.position.clone().sub(controls.target);
      if (viewDir.lengthSq() < 0.01) {
        viewDir.set(0.65, 0.72, 0.85);
      }
      viewDir.normalize();
      if (viewDir.y < 0.42) {
        viewDir.y = 0.56;
        viewDir.normalize();
      }

      camTransition = {
        targetLook: center.clone(),
        targetPos: center.clone().addScaledVector(viewDir, dist),
      };
      requestRender();
    }

    sceneCtrlRef.current = {
      rebuildCircuit,
      rebuildEnclosure,
      updateSimulationVisuals,
      updateSelectionVisuals,
      applyCameraPreset,
      focusOnTarget,
      requestRender,
    };

    // -----------------------------------------------------------------------
    // Raycast Interaction: Focus, Non-Overlapping Drag, Pin & Wire Dragging
    // -----------------------------------------------------------------------
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const intersectPt = new THREE.Vector3();

    let pointerDownPos = { x: 0, y: 0 };
    let activeButtonId: string | null = null;
    let dragSession:
      | { kind: 'board'; offsetX: number; offsetZ: number }
      | { kind: 'comp'; compId: string; offsetX: number; offsetZ: number }
      | null = null;
    let wireDragSession:
      | {
          kind: 'new';
          from: WireEndpoint;
          anchorLocal: THREE.Vector3;
        }
      | {
          kind: 'reconnect';
          wire: { compId: string; pinKey: string };
          draggedEnd: 'esp32' | 'comp';
          anchorLocal: THREE.Vector3;
        }
      | null = null;

    const updatePointer = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
    };

    const pickPinAtPointer = (
      requiredKind?: 'esp32' | 'comp',
    ): { endpoint: WireEndpoint; label: string; localPos: THREE.Vector3 } | null => {
      const targets: THREE.Object3D[] = [];
      if (requiredKind !== 'comp' && esp32Handles && liveStateRef.current.boardPresent) {
        targets.push(esp32Handles.group);
      }
      if (requiredKind !== 'esp32') {
        for (const { handle } of compHandlesMap.values()) targets.push(handle.group);
      }
      const hits = raycaster.intersectObjects(targets, true);
      for (const h of hits) {
        if (h.object.userData?.esp32PinLabel && requiredKind !== 'comp') {
          const pinLabel = String(h.object.userData.esp32PinLabel);
          const pinSide = h.object.userData.esp32PinSide as 'left' | 'right' | undefined;
          const exactPinLabel =
            pinLabel === 'GND' && pinSide === 'left'
              ? 'GND'
              : pinLabel;
          const ep: WireEndpoint = { kind: 'esp32', pinLabel: exactPinLabel };
          const pos = resolveEndpointLocalPos(ep);
          if (pos) {
            return { endpoint: ep, label: `ESP32 · ${exactPinLabel}`, localPos: pos };
          }
        }
        if (h.object.userData?.compId && h.object.userData?.compPinKey && requiredKind !== 'esp32') {
          const compId = String(h.object.userData.compId);
          const pinKey = String(h.object.userData.compPinKey);
          const entry = compHandlesMap.get(compId);
          const ep: WireEndpoint = { kind: 'comp', compId, pinKey };
          const pos = resolveEndpointLocalPos(ep);
          if (pos && entry) {
            return { endpoint: ep, label: `${entry.comp.label} · ${pinKey}`, localPos: pos };
          }
        }
      }
      return null;
    };

    const pickWireAtPointer = (): {
      wire: { compId: string; pinKey: string; esp32PinLabel: string };
      end?: 'esp32' | 'comp';
    } | null => {
      const hits = raycaster.intersectObjects(wiresGroup.children, true);
      for (const h of hits) {
        if (h.object.userData?.wireEndpoint) {
          const ep = h.object.userData.wireEndpoint as {
            compId: string;
            pinKey: string;
            esp32PinLabel: string;
            end: 'esp32' | 'comp';
          };
          return {
            wire: { compId: ep.compId, pinKey: ep.pinKey, esp32PinLabel: ep.esp32PinLabel },
            end: ep.end,
          };
        }
        if (h.object.userData?.wireRef) {
          const wr = h.object.userData.wireRef as {
            compId: string;
            pinKey: string;
            esp32PinLabel: string;
          };
          return { wire: wr };
        }
      }
      return null;
    };

    const pickHardwareAtPointer = (): SelectionTarget => {
      const targets: THREE.Object3D[] = [];
      if (esp32Handles && liveStateRef.current.boardPresent) targets.push(esp32Handles.group);
      for (const { handle } of compHandlesMap.values()) targets.push(handle.group);
      const hits = raycaster.intersectObjects(targets, true);
      if (hits.length === 0) return null;
      let cur: THREE.Object3D | null = hits[0].object;
      while (cur && cur !== esp32Handles?.group && !cur.name.startsWith('COMP_')) {
        cur = cur.parent;
      }
      if (esp32Handles && cur === esp32Handles.group) return { kind: 'esp32' };
      if (cur && cur.name.startsWith('COMP_')) {
        return { kind: 'comp', id: cur.name.replace('COMP_', '') };
      }
      return null;
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      pointerDownPos = { x: e.clientX, y: e.clientY };
      updatePointer(e);
      const st = liveStateRef.current;
      const tool = st.interactionTool;

      // 1. Check existing wire/plug grab (allows dragging plugs in 'wire' OR 'move' mode)
      if (tool === 'wire' || tool === 'move') {
        const hitWire = pickWireAtPointer();
        if (hitWire && (hitWire.end || tool === 'wire')) {
          const draggedEnd = hitWire.end ?? 'esp32';
          const anchorEp: WireEndpoint =
            draggedEnd === 'esp32'
              ? { kind: 'comp', compId: hitWire.wire.compId, pinKey: hitWire.wire.pinKey }
              : { kind: 'esp32', pinLabel: hitWire.wire.esp32PinLabel };
          const anchorLocal = resolveEndpointLocalPos(anchorEp);
          if (anchorLocal) {
            controls.enabled = false;
            wireDragSession = {
              kind: 'reconnect',
              wire: { compId: hitWire.wire.compId, pinKey: hitWire.wire.pinKey },
              draggedEnd,
              anchorLocal,
            };
            callbacksRef.current.onSelect({
              kind: 'wire',
              compId: hitWire.wire.compId,
              pinKey: hitWire.wire.pinKey,
            });
            return;
          }
        }
      }

      // 2. Wire tool: start click/drag from any pin collider
      if (tool === 'wire') {
        const pinHit = pickPinAtPointer();
        if (pinHit) {
          controls.enabled = false;
          wireDragSession = {
            kind: 'new',
            from: pinHit.endpoint,
            anchorLocal: pinHit.localPos,
          };
          hoverRing.position.copy(pinHit.localPos).add(new THREE.Vector3(0, 2.2, 0));
          hoverRing.visible = true;
          requestRender();
          return;
        }
      }

      // 3. Move tool: drag hardware without overlap
      const compGroups: THREE.Object3D[] = [];
      for (const { handle } of compHandlesMap.values()) compGroups.push(handle.group);

      if (tool === 'move') {
        dragPlane.constant = -circuitRoot.position.y;
        const hwHit = pickHardwareAtPointer();
        if (hwHit && raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          if (hwHit.kind === 'esp32') {
            controls.enabled = false;
            dragSession = {
              kind: 'board',
              offsetX: st.boardPose.xMm - intersectPt.x,
              offsetZ: st.boardPose.zMm - intersectPt.z,
            };
            callbacksRef.current.onSelect({ kind: 'esp32' });
            return;
          }
          if (hwHit.kind === 'comp') {
            const entry = compHandlesMap.get(hwHit.id);
            if (entry) {
              controls.enabled = false;
              dragSession = {
                kind: 'comp',
                compId: hwHit.id,
                offsetX: entry.comp.xMm - intersectPt.x,
                offsetZ: entry.comp.zMm - intersectPt.z,
              };
              callbacksRef.current.onSelect({ kind: 'comp', id: hwHit.id });
              return;
            }
          }
        }
      }

      // 4. Tactile 3D button press
      const btnHits = raycaster.intersectObjects(compGroups, true);
      if (btnHits.length > 0 && btnHits[0].object.userData?.interactiveButtonId) {
        const btnId = String(btnHits[0].object.userData.interactiveButtonId);
        activeButtonId = btnId;
        controls.enabled = false;
        callbacksRef.current.onToggleButton3D(btnId, true);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      updatePointer(e);
      const st = liveStateRef.current;
      const rect = renderer.domElement.getBoundingClientRect();
      const relX = e.clientX - rect.left;
      const relY = e.clientY - rect.top;

      if (wireDragSession) {
        const requiredKind =
          wireDragSession.kind === 'new'
            ? wireDragSession.from.kind === 'esp32'
              ? 'comp'
              : 'esp32'
            : wireDragSession.draggedEnd;
        const snapPin = pickPinAtPointer(requiredKind);
        if (snapPin) {
          hoverRing.position.copy(snapPin.localPos).add(new THREE.Vector3(0, 2.2, 0));
          hoverRing.visible = true;
          updatePreviewWire(wireDragSession.anchorLocal, snapPin.localPos);
          setHoverLabel({ text: `-> ${snapPin.label}`, x: relX, y: relY });
        } else {
          hoverRing.visible = false;
          dragPlane.constant = -(circuitRoot.position.y + 4.5);
          if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
            const localCursor = new THREE.Vector3(intersectPt.x, 4.5, intersectPt.z);
            updatePreviewWire(wireDragSession.anchorLocal, localCursor);
          }
          setHoverLabel(null);
        }
        requestRender();
        return;
      }

      if (dragSession) {
        dragPlane.constant = -circuitRoot.position.y;
        if (raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          const rawX = Math.round(intersectPt.x + dragSession.offsetX);
          const rawZ = Math.round(intersectPt.z + dragSession.offsetZ);
          const activeEnclosure =
            st.mode === 'enclosure' || st.showEnclosureInSim ? st.enclosureConfig : null;

          if (dragSession.kind === 'board') {
            const { halfW, halfL } = getRotatedHalfExtents(
              ESP32_BOARD_DIMS.widthMm,
              ESP32_BOARD_DIMS.lengthMm,
              st.boardPose.rotationDeg,
            );
            const resolved = resolveNonOverlappingPose({
              movingId: '__esp32__',
              targetX: rawX,
              targetZ: rawZ,
              prevX: st.boardPose.xMm,
              prevZ: st.boardPose.zMm,
              halfW,
              halfL,
              boardPose: st.boardPose,
              boardPresent: st.boardPresent,
              components: st.components,
              enclosureConfig: activeEnclosure,
            });
            callbacksRef.current.onMoveBoard({
              ...st.boardPose,
              xMm: resolved.xMm,
              zMm: resolved.zMm,
            });
          } else {
            const draggedCompId = dragSession.compId;
            const comp = st.components.find((c) => c.id === draggedCompId);
            if (comp) {
              const spec = COMPONENT_CATALOG[comp.type];
              const { halfW, halfL } = getRotatedHalfExtents(
                spec.footprintMm.width,
                spec.footprintMm.length,
                comp.rotationDeg,
              );
              const resolved = resolveNonOverlappingPose({
                movingId: comp.id,
                targetX: rawX,
                targetZ: rawZ,
                prevX: comp.xMm,
                prevZ: comp.zMm,
                halfW,
                halfL,
                boardPose: st.boardPose,
                boardPresent: st.boardPresent,
                components: st.components,
                enclosureConfig: activeEnclosure,
              });
              callbacksRef.current.onMoveComponent(comp.id, resolved.xMm, resolved.zMm);
            }
          }
        }
        return;
      }

      // Hover feedback for pins and wires
      if (st.interactionTool === 'wire' && st.mode === 'simulator') {
        const pinHit = pickPinAtPointer();
        if (pinHit) {
          hoverRing.position.copy(pinHit.localPos).add(new THREE.Vector3(0, 2.2, 0));
          hoverRing.visible = true;
          setHoverLabel({ text: pinHit.label, x: relX, y: relY });
          setHoverCursor('crosshair');
          if (st.pendingWireFrom) {
            const pA = resolveEndpointLocalPos(st.pendingWireFrom);
            updatePreviewWire(pA, pinHit.localPos);
          }
          requestRender();
          return;
        }
      }

      if (hoverRing.visible) {
        hoverRing.visible = false;
        requestRender();
      }
      if (st.pendingWireFrom) {
        const pA = resolveEndpointLocalPos(st.pendingWireFrom);
        dragPlane.constant = -(circuitRoot.position.y + 4.5);
        if (pA && raycaster.ray.intersectPlane(dragPlane, intersectPt)) {
          updatePreviewWire(pA, new THREE.Vector3(intersectPt.x, 4.5, intersectPt.z));
          requestRender();
        }
      } else if (previewWireMesh) {
        updatePreviewWire(null, null);
        requestRender();
      }

      const wireHit = pickWireAtPointer();
      if (wireHit) {
        const epText = wireHit.end
          ? `Drag plug (${wireHit.end === 'esp32' ? wireHit.wire.esp32PinLabel : wireHit.wire.pinKey})`
          : `Wire ${wireHit.wire.esp32PinLabel} ↔ ${wireHit.wire.pinKey}`;
        setHoverLabel({ text: epText, x: relX, y: relY });
        setHoverCursor('pointer');
      } else {
        setHoverLabel(null);
        setHoverCursor(null);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      const dx = e.clientX - pointerDownPos.x;
      const dy = e.clientY - pointerDownPos.y;
      const wasClick = Math.hypot(dx, dy) < 6;

      if (wireDragSession) {
        updatePointer(e);
        const session = wireDragSession;
        wireDragSession = null;
        controls.enabled = true;
        updatePreviewWire(null, null);
        hoverRing.visible = false;
        setHoverLabel(null);

        if (session.kind === 'reconnect') {
          if (wasClick) {
            callbacksRef.current.onSelect({
              kind: 'wire',
              compId: session.wire.compId,
              pinKey: session.wire.pinKey,
            });
          } else {
            const snapPin = pickPinAtPointer(session.draggedEnd);
            if (snapPin) {
              callbacksRef.current.onReconnectWire(
                session.wire,
                session.draggedEnd,
                snapPin.endpoint,
              );
            }
          }
          requestRender();
          return;
        }

        // 'new' wire session
        if (wasClick) {
          callbacksRef.current.onWirePinPick(session.from);
        } else {
          const requiredKind = session.from.kind === 'esp32' ? 'comp' : 'esp32';
          const snapPin = pickPinAtPointer(requiredKind);
          if (snapPin) {
            callbacksRef.current.onConnectWire(session.from, snapPin.endpoint);
          }
        }
        requestRender();
        return;
      }

      if (dragSession) {
        dragSession = null;
        controls.enabled = true;
      }
      if (activeButtonId) {
        callbacksRef.current.onToggleButton3D(activeButtonId, false);
        activeButtonId = null;
        controls.enabled = true;
      }

      // Click-to-select & focus object (in Orbit or Wire fallback)
      if (wasClick) {
        updatePointer(e);
        const hw = pickHardwareAtPointer();
        const wireHit = hw ? null : pickWireAtPointer();
        if (hw) {
          callbacksRef.current.onSelect(hw);
          if (liveStateRef.current.interactionTool === 'orbit') {
            focusOnTarget(hw);
          }
        } else if (wireHit) {
          const wt: SelectionTarget = {
            kind: 'wire',
            compId: wireHit.wire.compId,
            pinKey: wireHit.wire.pinKey,
          };
          callbacksRef.current.onSelect(wt);
          if (liveStateRef.current.interactionTool === 'orbit') {
            focusOnTarget(wt);
          }
        } else if (liveStateRef.current.interactionTool === 'orbit') {
          callbacksRef.current.onSelect(null);
        }
      }
    };

    const onDoubleClick = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const hw = pickHardwareAtPointer();
      if (hw) {
        callbacksRef.current.onSelect(hw);
        focusOnTarget(hw);
        return;
      }
      const wireHit = pickWireAtPointer();
      if (wireHit) {
        const wt: SelectionTarget = {
          kind: 'wire',
          compId: wireHit.wire.compId,
          pinKey: wireHit.wire.pinKey,
        };
        callbacksRef.current.onSelect(wt);
        focusOnTarget(wt);
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    const resizeObs = new ResizeObserver(() => {
      if (!container || disposed) return;
      const w = container.clientWidth || 800;
      const h = container.clientHeight || 600;
      const pr = computePixelRatio();
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(pr);
      renderer.setSize(w, h);
      outlinePass.setSize(w, h, pr);
      applyTransforms(0);
      controls.update();
      outlinePass.render(scene, camera);
      requestRender();
    });
    resizeObs.observe(container);

    // Wait for hardware silkscreen font ("Barlow Semi Condensed") before building PCB & component textures
    void ensureHardwareFontsReady().then(() => {
      if (disposed) return;
      esp32Handles = buildEsp32BoardGroup();
      circuitRoot.add(esp32Handles.group);

      rebuildCircuit();
      rebuildEnclosure();
      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }
      applyTransforms(0);
      controls.update();
      outlinePass.render(scene, camera);
      requestRender();
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObs.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      outlinePass.dispose();
      esp32Handles?.dispose();
      for (const { handle } of compHandlesMap.values()) handle.dispose();
      for (const wh of wireHandles) wh.dispose();
      if (previewWireMesh) previewWireMesh.geometry.dispose();
      previewWireMat.dispose();
      if (baseMesh) baseMesh.geometry.dispose();
      if (lidMesh) lidMesh.geometry.dispose();
      if (mountsMesh) mountsMesh.geometry.dispose();
      baseMat.dispose();
      lidMat.dispose();
      mountsMat.dispose();
      deskGeo.dispose();
      deskMat.dispose();
      bedOutlineGeo.dispose();
      bedOutlineMat.dispose();
      selRingGeo.dispose();
      selRingMat.dispose();
      wireMarkerGeo.dispose();
      wireMarkerMat.dispose();
      hoverRingGeo.dispose();
      hoverRingMat.dispose();
      envTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  useEffect(() => {
    sceneCtrlRef.current?.rebuildCircuit();
    sceneCtrlRef.current?.rebuildEnclosure();
  }, [components, boardPose, boardPresent]);

  useEffect(() => {
    sceneCtrlRef.current?.rebuildEnclosure();
  }, [enclosureConfig, mode]);

  useEffect(() => {
    sceneCtrlRef.current?.updateSimulationVisuals();
  }, [simState, envInputs]);

  useEffect(() => {
    sceneCtrlRef.current?.updateSelectionVisuals();
    sceneCtrlRef.current?.requestRender();
  }, [
    mode,
    showEnclosureInSim,
    viewPresentation,
    explodeAmount,
    selection,
    pendingWireFrom,
  ]);

  useEffect(() => {
    if (mode === 'enclosure') {
      sceneCtrlRef.current?.applyCameraPreset(
        viewPresentation === 'print_bed' ? 'print_bed' : 'enclosure',
      );
    } else {
      sceneCtrlRef.current?.applyCameraPreset('iso');
    }
  }, [mode, viewPresentation]);

  useEffect(() => {
    if (cameraPresetTrigger) {
      sceneCtrlRef.current?.applyCameraPreset(cameraPresetTrigger.preset);
    }
  }, [cameraPresetTrigger]);

  useEffect(() => {
    if (focusTargetTrigger) {
      sceneCtrlRef.current?.focusOnTarget(focusTargetTrigger.target);
    }
  }, [focusTargetTrigger]);

  const cursorClass = hoverCursor
    ? hoverCursor === 'crosshair'
      ? 'cursor-crosshair'
      : 'cursor-pointer'
    : interactionTool === 'move'
      ? 'cursor-move'
      : interactionTool === 'wire'
        ? 'cursor-crosshair'
        : 'cursor-grab active:cursor-grabbing';

  return (
    <div
      ref={mountRef}
      data-testid="workbench-3d-canvas"
      className={`w-full h-full relative select-none ${cursorClass}`}
    >
      {hoverLabel && (
        <div
          style={{
            left: Math.min(Math.max(12, hoverLabel.x + 14), 680),
            top: Math.max(12, hoverLabel.y - 26),
          }}
          className="pointer-events-none absolute z-20 px-2 py-0.5 rounded bg-stone-900 text-white text-[11px] font-mono shadow-sm whitespace-nowrap"
        >
          {hoverLabel.text}
        </div>
      )}
    </div>
  );
}
