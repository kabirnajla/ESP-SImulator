/// <reference lib="webworker" />

import * as THREE from 'three';
import {
  buildEnclosureGeometries,
  EnclosureLayoutBounds,
} from './enclosureBuilder';
import {
  deserializeBufferGeometry,
  serializeBufferGeometry,
  SerializedGeometryBuffers,
} from './enclosureTransfer';
import { computeEnclosureMetrics, exportPartsToBinaryStl } from './stlExporter';
import type {
  BoardPose,
  EnclosureConfig,
  EnclosureMetrics,
  PlacedComponent,
} from './types';

export interface CadStlPartPayload {
  geometry: SerializedGeometryBuffers;
  matrixElements?: number[];
}

export type CadWorkerInMessage =
  | { type: 'PING' }
  | {
      type: 'BUILD_ENCLOSURE';
      seq: number;
      config: EnclosureConfig;
      components: PlacedComponent[];
      boardPose: BoardPose;
      boardPresent: boolean;
    }
  | {
      type: 'EXPORT_STL';
      seq: number;
      headerText: string;
      parts: CadStlPartPayload[];
    };

export type CadWorkerOutMessage =
  | { type: 'PONG' }
  | {
      type: 'ENCLOSURE_BUILT';
      seq: number;
      base: SerializedGeometryBuffers;
      lid: SerializedGeometryBuffers;
      mounts: SerializedGeometryBuffers;
      bounds: EnclosureLayoutBounds;
      warnings: string[];
      metrics: EnclosureMetrics;
    }
  | {
      type: 'STL_READY';
      seq: number;
      stlBuffer: ArrayBuffer;
    }
  | {
      type: 'CAD_ERROR';
      seq: number;
      error: string;
    };

self.onmessage = (event: MessageEvent<CadWorkerInMessage>) => {
  const msg = event.data;

  if (msg.type === 'PING') {
    self.postMessage({ type: 'PONG' } satisfies CadWorkerOutMessage);
    return;
  }

  if (msg.type === 'BUILD_ENCLOSURE') {
    try {
      const built = buildEnclosureGeometries(
        msg.config,
        msg.components,
        msg.boardPose,
        msg.boardPresent,
      );
      const metrics = computeEnclosureMetrics(
        built.baseGeometry,
        built.lidGeometry,
        built.mountsGeometry,
        built.bounds,
        built.warnings,
      );

      const transferables: ArrayBuffer[] = [];
      const base = serializeBufferGeometry(built.baseGeometry, transferables);
      const lid = serializeBufferGeometry(built.lidGeometry, transferables);
      const mounts = serializeBufferGeometry(built.mountsGeometry, transferables);

      built.baseGeometry.dispose();
      built.lidGeometry.dispose();
      built.mountsGeometry.dispose();

      const out: CadWorkerOutMessage = {
        type: 'ENCLOSURE_BUILT',
        seq: msg.seq,
        base,
        lid,
        mounts,
        bounds: built.bounds,
        warnings: built.warnings,
        metrics,
      };
      self.postMessage(out, transferables);
    } catch (err: unknown) {
      self.postMessage({
        type: 'CAD_ERROR',
        seq: msg.seq,
        error: err instanceof Error ? err.message : 'CAD build failed',
      } satisfies CadWorkerOutMessage);
    }
    return;
  }

  if (msg.type === 'EXPORT_STL') {
    const tempGeos: THREE.BufferGeometry[] = [];
    try {
      const stlParts = msg.parts.map((p) => {
        const geo = deserializeBufferGeometry(p.geometry);
        tempGeos.push(geo);
        const mat = p.matrixElements ? new THREE.Matrix4().fromArray(p.matrixElements) : undefined;
        return { geometry: geo, matrix: mat };
      });
      const bytes = exportPartsToBinaryStl(stlParts, msg.headerText);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      self.postMessage(
        {
          type: 'STL_READY',
          seq: msg.seq,
          stlBuffer: buffer,
        } satisfies CadWorkerOutMessage,
        [buffer],
      );
    } catch (err: unknown) {
      self.postMessage({
        type: 'CAD_ERROR',
        seq: msg.seq,
        error: err instanceof Error ? err.message : 'STL export failed',
      } satisfies CadWorkerOutMessage);
    } finally {
      tempGeos.forEach((g) => g.dispose());
    }
  }
};
