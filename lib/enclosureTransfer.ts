import * as THREE from 'three';

export interface SerializedGeometryBuffers {
  positionBuffer: ArrayBuffer;
  normalBuffer: ArrayBuffer | null;
  uvBuffer: ArrayBuffer | null;
  indexBuffer: ArrayBuffer | null;
  indexIsUint32: boolean;
}

export function serializeBufferGeometry(
  geometry: THREE.BufferGeometry,
  transferables: ArrayBuffer[],
): SerializedGeometryBuffers {
  const posAttr = geometry.getAttribute('position');
  const posCount = posAttr ? posAttr.count : 0;
  const posBuf = new ArrayBuffer(posCount * 3 * 4);
  const posArray = new Float32Array(posBuf);
  if (posAttr) {
    if (posAttr.array instanceof Float32Array && posAttr.itemSize === 3) {
      posArray.set(posAttr.array.subarray(0, posCount * 3));
    } else {
      for (let i = 0; i < posCount; i++) {
        posArray[i * 3] = posAttr.getX(i);
        posArray[i * 3 + 1] = posAttr.getY(i);
        posArray[i * 3 + 2] = posAttr.getZ(i);
      }
    }
  }
  transferables.push(posBuf);

  if (posCount > 0 && !geometry.getAttribute('normal')) {
    geometry.computeVertexNormals();
  }

  let normalBuffer: ArrayBuffer | null = null;
  const normAttr = geometry.getAttribute('normal');
  if (normAttr) {
    const normBuf = new ArrayBuffer(normAttr.count * 3 * 4);
    const normArray = new Float32Array(normBuf);
    if (normAttr.array instanceof Float32Array && normAttr.itemSize === 3) {
      normArray.set(normAttr.array.subarray(0, normAttr.count * 3));
    } else {
      for (let i = 0; i < normAttr.count; i++) {
        normArray[i * 3] = normAttr.getX(i);
        normArray[i * 3 + 1] = normAttr.getY(i);
        normArray[i * 3 + 2] = normAttr.getZ(i);
      }
    }
    normalBuffer = normBuf;
    transferables.push(normBuf);
  }

  let uvBuffer: ArrayBuffer | null = null;
  const uvAttr = geometry.getAttribute('uv');
  if (uvAttr) {
    const uvBuf = new ArrayBuffer(uvAttr.count * 2 * 4);
    const uvArray = new Float32Array(uvBuf);
    for (let i = 0; i < uvAttr.count; i++) {
      uvArray[i * 2] = uvAttr.getX(i);
      uvArray[i * 2 + 1] = uvAttr.getY(i);
    }
    uvBuffer = uvBuf;
    transferables.push(uvBuf);
  }

  let indexBuffer: ArrayBuffer | null = null;
  let indexIsUint32 = false;
  const idxAttr = geometry.getIndex();
  if (idxAttr && idxAttr.count > 0) {
    const needsUint32 = posCount > 65535 || idxAttr.array instanceof Uint32Array;
    if (needsUint32) {
      const idxBuf = new ArrayBuffer(idxAttr.count * 4);
      const idxArray = new Uint32Array(idxBuf);
      for (let i = 0; i < idxAttr.count; i++) idxArray[i] = idxAttr.getX(i);
      indexBuffer = idxBuf;
      indexIsUint32 = true;
      transferables.push(idxBuf);
    } else {
      const idxBuf = new ArrayBuffer(idxAttr.count * 2);
      const idxArray = new Uint16Array(idxBuf);
      for (let i = 0; i < idxAttr.count; i++) idxArray[i] = idxAttr.getX(i);
      indexBuffer = idxBuf;
      transferables.push(idxBuf);
    }
  }

  return {
    positionBuffer: posBuf,
    normalBuffer,
    uvBuffer,
    indexBuffer,
    indexIsUint32,
  };
}

export function deserializeBufferGeometry(
  serialized: SerializedGeometryBuffers,
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const posArr = new Float32Array(serialized.positionBuffer);
  geo.setAttribute('position', new THREE.BufferAttribute(posArr, 3));

  if (serialized.normalBuffer) {
    geo.setAttribute(
      'normal',
      new THREE.BufferAttribute(new Float32Array(serialized.normalBuffer), 3),
    );
  } else if (posArr.length > 0) {
    geo.computeVertexNormals();
  }

  if (serialized.uvBuffer) {
    geo.setAttribute(
      'uv',
      new THREE.BufferAttribute(new Float32Array(serialized.uvBuffer), 2),
    );
  }

  if (serialized.indexBuffer) {
    const idxArr = serialized.indexIsUint32
      ? new Uint32Array(serialized.indexBuffer)
      : new Uint16Array(serialized.indexBuffer);
    geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
  }

  if (posArr.length > 0) {
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  }
  return geo;
}
