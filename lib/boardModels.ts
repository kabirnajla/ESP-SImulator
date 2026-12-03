import * as THREE from 'three';
import { COMPONENT_CATALOG } from './esp32Pinout';
import { ComponentType, PlacedComponent } from './types';

export interface BoardVisualResult {
  group: THREE.Group;
  pinOffsets: Record<string, THREE.Vector3>;
  updateVisual: (params: { digitalVal?: number; pwmDuty?: number }) => void;
  dispose: () => void;
}

const MCU_BOARD_TYPES = new Set<ComponentType>([
  'rpi_5',
  'rpi_4b',
  'rpi_zero2w',
  'rpi_pico_w',
  'arduino_uno',
  'arduino_mega',
  'arduino_nano',
  'esp32_s3',
  'esp32_c3',
  'stm32_bluepill',
  'microbit_v2',
]);

export function isMcuBoardType(type: ComponentType): boolean {
  return MCU_BOARD_TYPES.has(type);
}

function makeRoundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const shape = new THREE.Shape();
  const x0 = -w / 2;
  const y0 = -h / 2;
  const rad = Math.min(r, w / 2 - 0.1, h / 2 - 0.1);
  shape.moveTo(x0 + rad, y0);
  shape.lineTo(x0 + w - rad, y0);
  shape.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + rad);
  shape.lineTo(x0 + w, y0 + h - rad);
  shape.quadraticCurveTo(x0 + w, y0 + h, x0 + w - rad, y0 + h);
  shape.lineTo(x0 + rad, y0 + h);
  shape.quadraticCurveTo(x0, y0 + h, x0, y0 + h - rad);
  shape.lineTo(x0, y0 + rad);
  shape.quadraticCurveTo(x0, y0, x0 + rad, y0);
  return shape;
}

function makeBoardTex(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, cw: number, ch: number) => void,
  disposables: Array<{ dispose: () => void }>,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  disposables.push(tex);
  return tex;
}

function makeBox(
  w: number,
  h: number,
  d: number,
  mat: THREE.Material,
  x: number,
  yBottom: number,
  z: number,
  disposables: Array<{ dispose: () => void }>,
  rotY = 0,
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(w, h, d);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, yBottom + h / 2, z);
  mesh.rotation.y = rotY;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  disposables.push(geo);
  return mesh;
}

function makeCyl(
  rTop: number,
  rBot: number,
  h: number,
  seg: number,
  mat: THREE.Material,
  x: number,
  yBottom: number,
  z: number,
  disposables: Array<{ dispose: () => void }>,
): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, seg);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, yBottom + h / 2, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  disposables.push(geo);
  return mesh;
}

export function buildMcuBoardVisual(comp: PlacedComponent): BoardVisualResult {
  const group = new THREE.Group();
  group.name = `COMP_${comp.id}`;
  const disposables: Array<{ dispose: () => void }> = [];
  const pinOffsets: Record<string, THREE.Vector3> = {};

  // Shared PBR materials (all tracked in disposables)
  const matBlackPlastic = new THREE.MeshStandardMaterial({ color: '#1b1f27', roughness: 0.56, metalness: 0.05 });
  const matChip = new THREE.MeshStandardMaterial({ color: '#1f232c', roughness: 0.42, metalness: 0.14 });
  const matSilver = new THREE.MeshStandardMaterial({ color: '#cfd5de', roughness: 0.28, metalness: 0.84 });
  const matBrushed = new THREE.MeshStandardMaterial({ color: '#b7c0cc', roughness: 0.34, metalness: 0.78 });
  const matGold = new THREE.MeshStandardMaterial({ color: '#dfb147', roughness: 0.25, metalness: 0.88 });
  const matUsbBlue = new THREE.MeshStandardMaterial({ color: '#1d6ce0', roughness: 0.4, metalness: 0.05 });
  const matWhitePlastic = new THREE.MeshStandardMaterial({ color: '#edeae1', roughness: 0.52, metalness: 0.04 });
  const matYellow = new THREE.MeshStandardMaterial({ color: '#f5b800', roughness: 0.44, metalness: 0.06 });
  const matRedCeramic = new THREE.MeshStandardMaterial({ color: '#c4322a', roughness: 0.42, metalness: 0.1 });
  const matLedGreen = new THREE.MeshStandardMaterial({
    color: '#22c55e',
    emissive: '#22c55e',
    emissiveIntensity: 1.4,
    roughness: 0.25,
  });
  const matLedRed = new THREE.MeshStandardMaterial({
    color: '#ef4444',
    emissive: '#ef4444',
    emissiveIntensity: 1.4,
    roughness: 0.25,
  });
  const matLedAmber = new THREE.MeshStandardMaterial({
    color: '#f59e0b',
    emissive: '#f59e0b',
    emissiveIntensity: 0.9,
    roughness: 0.25,
  });
  const matHit = new THREE.MeshBasicMaterial({ visible: false });
  const hitSphereGeo = new THREE.SphereGeometry(1.7, 8, 8);
  disposables.push(
    matBlackPlastic, matChip, matSilver, matBrushed, matGold, matUsbBlue,
    matWhitePlastic, matYellow, matRedCeramic, matLedGreen, matLedRed, matLedAmber,
    matHit, hitSphereGeo,
  );

  const registerPin = (key: string, x: number, y: number, z: number) => {
    pinOffsets[key] = new THREE.Vector3(x, y, z);
    const hit = new THREE.Mesh(hitSphereGeo, matHit);
    hit.position.set(x, y + 1.2, z);
    hit.userData.compId = comp.id;
    hit.userData.compPinKey = key;
    group.add(hit);
  };

  const addMountingRings = (holes: Array<{ xMm: number; zMm: number; holeDiaMm: number }>, pcbT: number) => {
    for (const h of holes) {
      const rOuter = h.holeDiaMm / 2 + 1.1;
      const rInner = h.holeDiaMm / 2;
      const ringGeo = new THREE.RingGeometry(rInner, rOuter, 18);
      ringGeo.rotateX(-Math.PI / 2);
      const ring = new THREE.Mesh(ringGeo, matGold);
      ring.position.set(h.xMm, pcbT + 0.06, h.zMm);
      const holeGeo = new THREE.CylinderGeometry(rInner * 0.95, rInner * 0.95, pcbT + 0.14, 14);
      const holeMesh = new THREE.Mesh(holeGeo, matBlackPlastic);
      holeMesh.position.set(h.xMm, pcbT / 2, h.zMm);
      group.add(ring, holeMesh);
      disposables.push(ringGeo, holeGeo);
    }
  };

  const addBoardPcb = (
    w: number,
    l: number,
    pcbT: number,
    radius: number,
    baseColor: string,
    edgeColor: string,
    titleText: string,
    subText: string,
    accentHex = '#ffffff',
  ) => {
    const tex = makeBoardTex(
      512,
      Math.max(160, Math.round((512 * l) / Math.max(16, w))),
      (ctx, cw, ch) => {
        ctx.fillStyle = baseColor;
        ctx.fillRect(0, 0, cw, ch);
        // Subtle copper traces
        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        ctx.lineWidth = 2;
        for (let i = 1; i <= 7; i++) {
          const y = (ch / 8) * i;
          ctx.beginPath();
          ctx.moveTo(16, y);
          ctx.lineTo(cw * 0.35, y);
          ctx.lineTo(cw * 0.42, y + (i % 2 === 0 ? 12 : -12));
          ctx.lineTo(cw - 16, y + (i % 2 === 0 ? 12 : -12));
          ctx.stroke();
        }
        // Crisp white silkscreen border
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.lineWidth = 3;
        ctx.strokeRect(8, 8, cw - 16, ch - 16);
        // Title silkscreen
        ctx.fillStyle = accentHex;
        ctx.font = `700 ${Math.max(16, Math.min(28, Math.round(cw * 0.055)))}px sans-serif`;
        ctx.fillText(titleText, 24, ch - 34);
        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.font = `600 ${Math.max(12, Math.min(18, Math.round(cw * 0.034)))}px monospace`;
        ctx.fillText(subText, 24, ch - 14);
      },
      disposables,
    );

    const matTop = new THREE.MeshStandardMaterial({
      color: tex ? '#ffffff' : baseColor,
      map: tex ?? undefined,
      roughness: 0.44,
      metalness: 0.08,
    });
    const matEdge = new THREE.MeshStandardMaterial({
      color: edgeColor,
      roughness: 0.6,
      metalness: 0.05,
    });
    disposables.push(matTop, matEdge);

    const shape = makeRoundedRectShape(w, l, radius);
    const pcbGeo = new THREE.ExtrudeGeometry(shape, { depth: pcbT, bevelEnabled: false, curveSegments: 10 });
    pcbGeo.rotateX(-Math.PI / 2);
    // Planar top UVs normalized cleanly to [0,1]
    const pos = pcbGeo.attributes.position;
    const uv = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      uv[i * 2] = (pos.getX(i) + w / 2) / w;
      uv[i * 2 + 1] = 1 - (pos.getZ(i) + l / 2) / l;
    }
    pcbGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const pcbMesh = new THREE.Mesh(pcbGeo, [matTop, matEdge]);
    pcbMesh.castShadow = true;
    pcbMesh.receiveShadow = true;
    group.add(pcbMesh);
    disposables.push(pcbGeo);
  };

  const addDualRowHeader40 = (cx: number, z: number, pcbT: number) => {
    const stripW = 50.8;
    const base = makeBox(stripW, 2.5, 5.1, matBlackPlastic, cx, pcbT, z, disposables);
    group.add(base);
    const pinGeo = new THREE.BoxGeometry(0.64, 6.2, 0.64);
    const inst = new THREE.InstancedMesh(pinGeo, matGold, 40);
    const dummy = new THREE.Object3D();
    let idx = 0;
    for (let col = 0; col < 20; col++) {
      const px = cx - (19 * 2.54) / 2 + col * 2.54;
      for (const rz of [-1.27, 1.27]) {
        dummy.position.set(px, pcbT + 2.5 + 3.1, z + rz);
        dummy.updateMatrix();
        inst.setMatrixAt(idx++, dummy.matrix);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    group.add(inst);
    disposables.push(pinGeo);
  };

  const addSingleRowMalePins = (
    count: number,
    x: number,
    zStart: number,
    pitch: number,
    pcbT: number,
    along: 'z' | 'x' = 'z',
  ) => {
    const len = count * pitch;
    const base =
      along === 'z'
        ? makeBox(2.5, 2.4, len, matBlackPlastic, x, pcbT, zStart + ((count - 1) * pitch) / 2, disposables)
        : makeBox(len, 2.4, 2.5, matBlackPlastic, x + ((count - 1) * pitch) / 2, pcbT, zStart, disposables);
    group.add(base);
    const pinGeo = new THREE.BoxGeometry(0.62, 5.6, 0.62);
    const inst = new THREE.InstancedMesh(pinGeo, matGold, count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const px = along === 'x' ? x + i * pitch : x;
      const pz = along === 'z' ? zStart + i * pitch : zStart;
      dummy.position.set(px, pcbT + 2.4 + 2.8, pz);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    group.add(inst);
    disposables.push(pinGeo);
  };

  const addFemaleHeader = (w: number, d: number, x: number, z: number, pcbT: number) => {
    const block = makeBox(w, 8.2, d, matBlackPlastic, x, pcbT, z, disposables);
    group.add(block);
    const holes = Math.max(2, Math.floor(Math.max(w, d) / 2.54));
    const slotGeo = new THREE.BoxGeometry(1.1, 0.2, 1.1);
    const slotMat = new THREE.MeshStandardMaterial({ color: '#090b0f', roughness: 0.9 });
    const inst = new THREE.InstancedMesh(slotGeo, slotMat, holes);
    const dummy = new THREE.Object3D();
    const alongX = w >= d;
    for (let i = 0; i < holes; i++) {
      const offset = -((holes - 1) * 2.54) / 2 + i * 2.54;
      dummy.position.set(alongX ? x + offset : x, pcbT + 8.15, alongX ? z : z + offset);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
    disposables.push(slotGeo, slotMat);
  };

  const spec = COMPONENT_CATALOG[comp.type];
  const pcbT = 1.6;

  switch (comp.type) {
    case 'rpi_5':
    case 'rpi_4b': {
      const isPi5 = comp.type === 'rpi_5';
      const w = 85;
      const l = 56;
      addBoardPcb(
        w,
        l,
        pcbT,
        3.0,
        isPi5 ? '#1c7c40' : '#1b7a3d',
        '#145a2d',
        isPi5 ? 'Raspberry Pi 5' : 'Raspberry Pi 4 Model B',
        isPi5 ? 'BCM2712 · RP1 · PCIe · 40-Pin GPIO' : 'BCM2711 · Gigabit Eth · USB-C',
      );
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm, pcbT);

      // 40-pin GPIO along back edge
      addDualRowHeader40(-10, -24.5, pcbT);

      // Broadcom silver heat-spreader SoC + RAM chip
      const soc = makeBox(15.5, 2.2, 15.5, matBrushed, -8, pcbT, -1, disposables);
      const ram = makeBox(11.5, 1.4, 9.2, matChip, 8.5, pcbT, -1, disposables);
      group.add(soc, ram);

      // Wi-Fi RF shield top-left
      const wifi = makeBox(11.5, 2.0, 12.5, matSilver, -31.5, pcbT, -10.5, disposables);
      group.add(wifi);

      // Right-edge stacked I/O ports (Pi 5 puts Ethernet at bottom-right; Pi 4 puts Ethernet at top-right)
      const ethZ = isPi5 ? 16.5 : -16.5;
      const usb3Z = 0;
      const usb2Z = isPi5 ? -16.5 : 16.5;
      const rj45 = makeBox(21.2, 13.6, 15.8, matSilver, 33.8, pcbT, ethZ, disposables);
      const usb3Body = makeBox(17.2, 15.2, 13.6, matSilver, 35.6, pcbT, usb3Z, disposables);
      const usb3Tongue = makeBox(2.2, 11.5, 10.6, matUsbBlue, 43.3, pcbT + 1.8, usb3Z, disposables);
      const usb2Body = makeBox(17.2, 15.2, 13.6, matSilver, 35.6, pcbT, usb2Z, disposables);
      group.add(rj45, usb3Body, usb3Tongue, usb2Body);

      // Front-edge USB-C + Dual micro-HDMI (+ 3.5mm audio on Pi 4, RP1 + PCIe FFC on Pi 5)
      const usbc = makeBox(9.0, 3.3, 7.6, matSilver, -31.5, pcbT, 24.8, disposables);
      const hdmi0 = makeBox(6.8, 3.0, 7.4, matSilver, -16.5, pcbT, 24.8, disposables);
      const hdmi1 = makeBox(6.8, 3.0, 7.4, matSilver, -3.5, pcbT, 24.8, disposables);
      group.add(usbc, hdmi0, hdmi1);

      if (isPi5) {
        const rp1 = makeBox(10.5, 1.3, 10.5, matChip, 16.0, pcbT, 12.5, disposables);
        const pcie = makeBox(4.2, 4.4, 17.5, matBlackPlastic, -39.5, pcbT, 2.5, disposables);
        const csi0 = makeBox(3.2, 5.2, 14.5, matWhitePlastic, 17.0, pcbT, -13.5, disposables);
        const csi1 = makeBox(3.2, 5.2, 14.5, matWhitePlastic, 21.8, pcbT, -13.5, disposables);
        const pwrBtn = makeBox(3.8, 2.2, 3.8, matWhitePlastic, -40.2, pcbT, 15.2, disposables);
        group.add(rp1, pcie, csi0, csi1, pwrBtn);
      } else {
        const audio = makeBox(6.6, 5.8, 12.5, matBlackPlastic, 11.0, pcbT, 21.8, disposables);
        const csi = makeBox(3.0, 5.4, 21.5, matWhitePlastic, 6.2, pcbT, 12.5, disposables);
        const dsi = makeBox(3.0, 5.4, 21.5, matWhitePlastic, -39.0, pcbT, 0, disposables);
        group.add(audio, csi, dsi);
      }

      // Status LEDs
      group.add(
        makeBox(1.8, 0.7, 1.1, matLedRed, -39.5, pcbT, 20.8, disposables),
        makeBox(1.8, 0.7, 1.1, matLedGreen, -39.5, pcbT, 18.8, disposables),
      );

      // Register clickable pins along the 40-pin header
      spec.pins.forEach((p, idx) => {
        const px = -34.1 + idx * 5.08;
        const pz = idx % 2 === 0 ? -25.77 : -23.23;
        registerPin(p.key, px, pcbT + 8.6, pz);
      });
      break;
    }

    case 'rpi_zero2w': {
      addBoardPcb(65, 30, pcbT, 2.8, '#1e8244', '#145a2d', 'Pi Zero 2 W', 'RP3A0 · 40-Pin · Wi-Fi');
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm, pcbT);
      addDualRowHeader40(0, -11.5, pcbT);

      const rp3a0 = makeBox(11.0, 1.6, 11.0, matChip, -2.5, pcbT, 2.0, disposables);
      const sdSlot = makeBox(14.0, 1.9, 12.5, matSilver, -25.0, pcbT, 2.5, disposables);
      const miniHdmi = makeBox(11.2, 3.2, 7.2, matSilver, -15.5, pcbT, 11.8, disposables);
      const usbData = makeBox(7.6, 2.6, 5.8, matSilver, 6.0, pcbT, 12.2, disposables);
      const usbPwr = makeBox(7.6, 2.6, 5.8, matSilver, 18.0, pcbT, 12.2, disposables);
      const csi = makeBox(4.5, 2.4, 16.5, matBlackPlastic, 30.2, pcbT, 1.5, disposables);
      const actLed = makeBox(1.8, 0.7, 1.0, matLedGreen, 24.5, pcbT, 10.5, disposables);
      group.add(rp3a0, sdSlot, miniHdmi, usbData, usbPwr, csi, actLed);

      spec.pins.forEach((p, idx) => {
        const px = -24.0 + idx * 7.62;
        registerPin(p.key, px, pcbT + 8.6, idx % 2 === 0 ? -12.77 : -10.23);
      });
      break;
    }

    case 'rpi_pico_w': {
      addBoardPcb(21, 51, pcbT, 1.2, '#1d8242', '#13572c', 'Pico W', 'RP2040 · Wi-Fi');
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm, pcbT);
      addSingleRowMalePins(20, -8.89, -24.13, 2.54, pcbT, 'z');
      addSingleRowMalePins(20, 8.89, -24.13, 2.54, pcbT, 'z');

      const usb = makeBox(7.6, 2.8, 5.6, matSilver, 0, pcbT, -23.5, disposables);
      const bootsel = makeBox(4.4, 1.8, 3.6, matWhitePlastic, -2.5, pcbT, -13.5, disposables);
      const rp2040 = makeBox(7.0, 1.0, 7.0, matChip, 0, pcbT, -1.5, disposables);
      const wifiShield = makeBox(10.0, 1.9, 10.5, matSilver, 0, pcbT, 11.5, disposables);
      const antTri = makeBox(8.5, 0.25, 5.0, matGold, 0, pcbT, 21.5, disposables);
      const led = makeBox(1.6, 0.65, 1.0, matLedGreen, 3.5, pcbT, -16.5, disposables);
      group.add(usb, bootsel, rp2040, wifiShield, antTri, led);

      spec.pins.forEach((p, idx) => {
        const isLeft = idx < 4;
        const row = idx % 4;
        registerPin(p.key, isLeft ? -8.89 : 8.89, pcbT + 8.0, -19.0 + row * 10.16);
      });
      break;
    }

    case 'arduino_uno': {
      addBoardPcb(68.6, 53.4, pcbT, 1.6, '#007c80', '#005659', 'ARDUINO UNO R3', 'ATmega328P · 5V · 16MHz');
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm, pcbT);

      // Silver USB-B + Black DC Barrel Jack on left edge
      const usbB = makeBox(16.2, 10.8, 12.0, matSilver, -29.2, pcbT, -11.5, disposables);
      const barrel = makeBox(14.2, 10.8, 9.0, matBlackPlastic, -28.0, pcbT, 16.5, disposables);
      // DIP-28 ATmega328P in socket
      const dipSocket = makeBox(35.5, 3.2, 8.8, matBlackPlastic, 11.5, pcbT, 10.5, disposables);
      const dipIc = makeBox(34.0, 3.0, 7.4, matChip, 11.5, pcbT + 2.8, 10.5, disposables);
      // 16MHz crystal + Reset button + ICSP 2x3
      const xtal = makeBox(10.2, 3.5, 4.2, matSilver, -6.5, pcbT, -6.5, disposables);
      const rstBtn = makeBox(5.2, 2.4, 5.2, matWhitePlastic, -27.2, pcbT, -21.8, disposables);
      const rstCap = makeBox(2.8, 1.4, 2.8, matRedCeramic, -27.2, pcbT + 2.4, -21.8, disposables);
      const icsp = makeBox(5.2, 5.8, 7.8, matGold, 30.8, pcbT, 1.0, disposables);
      // Capacitors
      const cap1 = makeCyl(3.0, 3.0, 5.5, 14, matSilver, -13.5, pcbT, 11.5, disposables);
      const cap2 = makeCyl(3.0, 3.0, 5.5, 14, matSilver, -6.5, pcbT, 11.5, disposables);
      // Female header banks (Top: Digital 0..13, Bottom: Power + Analog A0..A5)
      addFemaleHeader(26.5, 2.6, -2.5, -24.1, pcbT);
      addFemaleHeader(21.5, 2.6, 22.8, -24.1, pcbT);
      addFemaleHeader(21.5, 2.6, -1.5, 24.1, pcbT);
      addFemaleHeader(16.0, 2.6, 21.0, 24.1, pcbT);
      // Status LEDs
      group.add(
        usbB, barrel, dipSocket, dipIc, xtal, rstBtn, rstCap, icsp, cap1, cap2,
        makeBox(1.8, 0.7, 1.1, matLedGreen, 18.0, pcbT, -10.5, disposables),
        makeBox(1.8, 0.7, 1.1, matLedAmber, -10.0, pcbT, -14.0, disposables),
      );

      registerPin('5v', -6.5, pcbT + 8.3, 24.1);
      registerPin('3v3', -9.0, pcbT + 8.3, 24.1);
      registerPin('gnd', -1.5, pcbT + 8.3, 24.1);
      registerPin('a0', 14.5, pcbT + 8.3, 24.1);
      registerPin('a4', 24.6, pcbT + 8.3, 24.1);
      registerPin('a5', 27.1, pcbT + 8.3, 24.1);
      registerPin('d9', 15.5, pcbT + 8.3, -24.1);
      registerPin('d13', -7.5, pcbT + 8.3, -24.1);
      break;
    }

    case 'arduino_mega': {
      addBoardPcb(101.5, 53.3, pcbT, 1.6, '#007377', '#004e51', 'ARDUINO MEGA 2560', 'ATmega2560 · 54 Digital · 16 Analog');
      if (spec.mountingHolesMm) addMountingRings(spec.mountingHolesMm, pcbT);

      const usbB = makeBox(16.2, 10.8, 12.0, matSilver, -45.5, pcbT, -11.5, disposables);
      const barrel = makeBox(14.2, 10.8, 9.0, matBlackPlastic, -44.2, pcbT, 16.5, disposables);
      const mcu = makeBox(14.0, 1.6, 14.0, matChip, 10.5, pcbT, 2.0, disposables);
      const rstBtn = makeBox(5.2, 2.6, 5.2, matWhitePlastic, -43.0, pcbT, -21.8, disposables);
      const cap1 = makeCyl(3.0, 3.0, 5.5, 14, matSilver, -29.5, pcbT, 12.0, disposables);
      const cap2 = makeCyl(3.0, 3.0, 5.5, 14, matSilver, -22.5, pcbT, 12.0, disposables);

      // Extended top & bottom female headers + iconic double-row rear expansion block
      addFemaleHeader(26.5, 2.6, -18.5, -24.1, pcbT);
      addFemaleHeader(21.5, 2.6, 7.5, -24.1, pcbT);
      addFemaleHeader(21.5, 2.6, 30.5, -24.1, pcbT);
      addFemaleHeader(21.5, 2.6, -18.0, 24.1, pcbT);
      addFemaleHeader(21.5, 2.6, 5.5, 24.1, pcbT);
      addFemaleHeader(21.5, 2.6, 28.5, 24.1, pcbT);
      addFemaleHeader(5.4, 46.0, 46.8, 0, pcbT);

      group.add(
        usbB, barrel, mcu, rstBtn, cap1, cap2,
        makeBox(1.8, 0.7, 1.1, matLedGreen, 28.0, pcbT, -10.0, disposables),
        makeBox(1.8, 0.7, 1.1, matLedAmber, -24.0, pcbT, -14.0, disposables),
      );

      registerPin('5v', -22.5, pcbT + 8.3, 24.1);
      registerPin('3v3', -25.0, pcbT + 8.3, 24.1);
      registerPin('gnd', -17.5, pcbT + 8.3, 24.1);
      registerPin('sda', 25.0, pcbT + 8.3, -24.1);
      registerPin('scl', 27.6, pcbT + 8.3, -24.1);
      registerPin('tx1', 30.2, pcbT + 8.3, -24.1);
      registerPin('rx1', 32.8, pcbT + 8.3, -24.1);
      registerPin('d13', -22.0, pcbT + 8.3, -24.1);
      break;
    }

    case 'arduino_nano': {
      addBoardPcb(18, 45, pcbT, 1.0, '#007d82', '#005659', 'NANO', 'ATmega328P');
      addSingleRowMalePins(15, -7.62, -17.78, 2.54, pcbT, 'z');
      addSingleRowMalePins(15, 7.62, -17.78, 2.54, pcbT, 'z');

      const usbc = makeBox(8.8, 3.2, 7.2, matSilver, 0, pcbT, -20.0, disposables);
      const mcu = makeBox(7.2, 1.1, 7.2, matChip, 0, pcbT, 1.5, disposables, Math.PI / 4);
      const rstBtn = makeBox(3.6, 1.8, 3.6, matWhitePlastic, 0, pcbT, -9.5, disposables);
      const icsp = makeBox(7.4, 5.2, 5.0, matGold, 0, pcbT, 19.2, disposables);
      const ledPwr = makeBox(1.5, 0.6, 0.9, matLedGreen, -3.5, pcbT, -12.5, disposables);
      const led13 = makeBox(1.5, 0.6, 0.9, matLedAmber, 3.5, pcbT, -12.5, disposables);
      group.add(usbc, mcu, rstBtn, icsp, ledPwr, led13);

      registerPin('5v', 7.62, pcbT + 8.0, 10.16);
      registerPin('3v3', 7.62, pcbT + 8.0, -12.7);
      registerPin('gnd', 7.62, pcbT + 8.0, 15.24);
      registerPin('a4', 7.62, pcbT + 8.0, 0.0);
      registerPin('a5', 7.62, pcbT + 8.0, 2.54);
      registerPin('d2', -7.62, pcbT + 8.0, -7.62);
      registerPin('d13', -7.62, pcbT + 8.0, -17.78);
      break;
    }

    case 'esp32_s3': {
      addBoardPcb(28, 62.7, pcbT, 1.4, '#1b1f27', '#11141a', 'ESP32-S3', 'DevKitC-1 · Dual USB-C');
      addSingleRowMalePins(22, -12.7, -26.67, 2.54, pcbT, 'z');
      addSingleRowMalePins(22, 12.7, -26.67, 2.54, pcbT, 'z');

      // WROOM-1 S3 Module + Antenna
      const modPcb = makeBox(18.0, 0.8, 25.5, matChip, 0, pcbT, -18.0, disposables);
      const shield = makeBox(16.0, 2.4, 18.0, matBrushed, 0, pcbT + 0.8, -14.5, disposables);
      // Dual USB-C ports at front edge
      const usbc1 = makeBox(8.8, 3.2, 7.2, matSilver, -5.2, pcbT, 28.0, disposables);
      const usbc2 = makeBox(8.8, 3.2, 7.2, matSilver, 5.2, pcbT, 28.0, disposables);
      const cp = makeBox(4.5, 0.9, 4.5, matChip, 3.5, pcbT, 14.0, disposables);
      const reg = makeBox(6.2, 1.5, 3.6, matChip, -4.5, pcbT, 10.5, disposables);
      const btnBoot = makeBox(3.8, 1.8, 3.2, matWhitePlastic, 5.5, pcbT, 21.0, disposables);
      const btnRst = makeBox(3.8, 1.8, 3.2, matWhitePlastic, -5.5, pcbT, 21.0, disposables);
      const rgbMat = new THREE.MeshStandardMaterial({
        color: '#a855f7',
        emissive: '#a855f7',
        emissiveIntensity: 1.8,
        roughness: 0.2,
      });
      disposables.push(rgbMat);
      const rgbLed = makeBox(3.2, 1.0, 3.2, rgbMat, 0, pcbT, 2.5, disposables);
      group.add(modPcb, shield, usbc1, usbc2, cp, reg, btnBoot, btnRst, rgbLed);

      registerPin('5v', -12.7, pcbT + 8.0, 21.5);
      registerPin('3v3', -12.7, pcbT + 8.0, -24.1);
      registerPin('gnd', 12.7, pcbT + 8.0, 21.5);
      registerPin('io8', -12.7, pcbT + 8.0, -6.3);
      registerPin('io9', -12.7, pcbT + 8.0, -3.8);
      registerPin('io4', -12.7, pcbT + 8.0, -16.5);
      registerPin('io48', 12.7, pcbT + 8.0, 6.3);
      break;
    }

    case 'esp32_c3': {
      addBoardPcb(18, 22.5, pcbT, 1.0, '#181b22', '#0f1116', 'ESP32-C3', 'SuperMini');
      addSingleRowMalePins(8, -7.62, -8.89, 2.54, pcbT, 'z');
      addSingleRowMalePins(8, 7.62, -8.89, 2.54, pcbT, 'z');

      const usbc = makeBox(8.6, 3.1, 6.8, matSilver, 0, pcbT, 8.6, disposables);
      const chip = makeBox(5.2, 0.9, 5.2, matChip, 0, pcbT, -0.5, disposables);
      const ceramicAnt = makeBox(4.8, 1.3, 2.2, matRedCeramic, 0, pcbT, -8.8, disposables);
      const btnB = makeBox(2.6, 1.3, 2.2, matWhitePlastic, -3.8, pcbT, 3.8, disposables);
      const btnR = makeBox(2.6, 1.3, 2.2, matWhitePlastic, 3.8, pcbT, 3.8, disposables);
      const ledMat = new THREE.MeshStandardMaterial({
        color: '#3b82f6',
        emissive: '#3b82f6',
        emissiveIntensity: 1.6,
      });
      disposables.push(ledMat);
      const blueLed = makeBox(1.4, 0.6, 0.9, ledMat, -3.6, pcbT, -5.0, disposables);
      group.add(usbc, chip, ceramicAnt, btnB, btnR, blueLed);

      registerPin('5v', 7.62, pcbT + 8.0, -8.89);
      registerPin('3v3', 7.62, pcbT + 8.0, -3.81);
      registerPin('gnd', 7.62, pcbT + 8.0, -6.35);
      registerPin('io8', -7.62, pcbT + 8.0, 3.81);
      registerPin('io9', -7.62, pcbT + 8.0, 6.35);
      registerPin('io4', -7.62, pcbT + 8.0, -6.35);
      break;
    }

    case 'stm32_bluepill': {
      addBoardPcb(22.8, 53, pcbT, 1.1, '#12489e', '#0c306b', 'STM32F103', 'Blue Pill · 72MHz');
      addSingleRowMalePins(20, -10.16, -24.13, 2.54, pcbT, 'z');
      addSingleRowMalePins(20, 10.16, -24.13, 2.54, pcbT, 'z');

      const usb = makeBox(7.6, 2.8, 5.6, matSilver, 0, pcbT, -24.2, disposables);
      const mcu = makeBox(7.2, 1.2, 7.2, matChip, 0, pcbT, -1.5, disposables, Math.PI / 4);
      const xtal = makeBox(3.4, 2.2, 7.2, matSilver, -5.2, pcbT, -10.5, disposables);
      // Iconic yellow BOOT0 / BOOT1 jumper blocks!
      const jmp0 = makeBox(5.2, 4.6, 2.5, matYellow, 0, pcbT, 11.0, disposables);
      const jmp1 = makeBox(5.2, 4.6, 2.5, matYellow, 0, pcbT, 14.5, disposables);
      const rstBtn = makeBox(3.8, 1.8, 3.8, matWhitePlastic, 0, pcbT, -14.8, disposables);
      const swd = makeBox(10.2, 2.8, 5.2, matGold, 0, pcbT, 24.5, disposables);
      const ledPwr = makeBox(1.5, 0.6, 0.9, matLedRed, 4.6, pcbT, -14.5, disposables);
      const ledPc13 = makeBox(1.5, 0.6, 0.9, matLedGreen, 4.6, pcbT, -11.5, disposables);
      group.add(usb, mcu, xtal, jmp0, jmp1, rstBtn, swd, ledPwr, ledPc13);

      registerPin('5v', 10.16, pcbT + 8.0, 19.0);
      registerPin('3v3', 10.16, pcbT + 8.0, 24.1);
      registerPin('gnd', 10.16, pcbT + 8.0, 21.5);
      registerPin('pb7', -10.16, pcbT + 8.0, 11.4);
      registerPin('pb6', -10.16, pcbT + 8.0, 8.8);
      registerPin('pa9', 10.16, pcbT + 8.0, -3.8);
      registerPin('pc13', -10.16, pcbT + 8.0, -19.0);
      break;
    }

    case 'microbit_v2': {
      addBoardPcb(52, 42, pcbT, 2.2, '#181a20', '#0e1014', 'micro:bit V2', '5x5 LED · A/B · Touch');

      // Gold edge strip + 5 large gold alligator-clip rings (0, 1, 2, 3V, GND)
      const edgeStrip = makeBox(48.0, 0.25, 6.2, matGold, 0, pcbT, 17.5, disposables);
      group.add(edgeStrip);
      const ringXs = [-19.5, -9.8, 0, 9.8, 19.5];
      const ringKeys = ['p0', 'p1', 'p2', '3v', 'gnd'];
      ringXs.forEach((rx, idx) => {
        const ringGeo = new THREE.RingGeometry(2.1, 3.6, 20);
        ringGeo.rotateX(-Math.PI / 2);
        const ring = new THREE.Mesh(ringGeo, matGold);
        ring.position.set(rx, pcbT + 0.14, 17.2);
        const holeGeo = new THREE.CylinderGeometry(2.0, 2.0, pcbT + 0.2, 16);
        const hole = new THREE.Mesh(holeGeo, matBlackPlastic);
        hole.position.set(rx, pcbT / 2, 17.2);
        group.add(ring, hole);
        disposables.push(ringGeo, holeGeo);
        registerPin(ringKeys[idx], rx, pcbT + 1.4, 17.2);
      });

      // 5x5 Red LED Matrix (heart pattern!)
      const heart = [
        [0, 1, 0, 1, 0],
        [1, 1, 1, 1, 1],
        [1, 1, 1, 1, 1],
        [0, 1, 1, 1, 0],
        [0, 0, 1, 0, 0],
      ];
      const ledOffMat = new THREE.MeshStandardMaterial({ color: '#3b1c20', roughness: 0.45 });
      disposables.push(ledOffMat);
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          const lit = heart[r][c] === 1;
          const dot = makeBox(
            1.6,
            0.7,
            2.1,
            lit ? matLedRed : ledOffMat,
            (c - 2) * 4.2,
            pcbT,
            -7.5 + r * 4.0,
            disposables,
          );
          group.add(dot);
        }
      }

      // Tactile Buttons A (left) and B (right) + Gold capacitive touch logo + Micro-USB top
      const btnA = makeBox(6.2, 2.2, 6.2, matBlackPlastic, -18.5, pcbT, 0.5, disposables);
      const capA = makeCyl(2.0, 2.0, 1.4, 14, matWhitePlastic, -18.5, pcbT + 2.2, 0.5, disposables);
      const btnB = makeBox(6.2, 2.2, 6.2, matBlackPlastic, 18.5, pcbT, 0.5, disposables);
      const capB = makeCyl(2.0, 2.0, 1.4, 14, matWhitePlastic, 18.5, pcbT + 2.2, 0.5, disposables);
      const touchLogo = makeBox(11.0, 0.3, 4.4, matGold, 0, pcbT, -15.5, disposables);
      const usb = makeBox(7.6, 2.6, 5.4, matSilver, 0, pcbT, -19.2, disposables);
      group.add(btnA, capA, btnB, capB, touchLogo, usb);
      break;
    }

    default:
      break;
  }

  return {
    group,
    pinOffsets,
    updateVisual: () => {},
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}
