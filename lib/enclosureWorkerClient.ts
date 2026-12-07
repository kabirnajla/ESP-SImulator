import * as THREE from 'three';
import type { CadWorkerInMessage, CadWorkerOutMessage } from './enclosure.worker';
import {
  buildEnclosureGeometries,
  BuiltEnclosureGeometries,
} from './enclosureBuilder';
import {
  deserializeBufferGeometry,
  serializeBufferGeometry,
} from './enclosureTransfer';
import {
  computeEnclosureMetrics,
  exportPartsToBinaryStl,
  StlPartInput,
} from './stlExporter';
import type {
  BoardPose,
  EnclosureConfig,
  EnclosureMetrics,
  PlacedComponent,
} from './types';

export interface EnclosureWorkerResult {
  built: BuiltEnclosureGeometries;
  metrics: EnclosureMetrics;
  seq: number;
}

/**
 * Main-thread client for Worker 2 (CAD / CSG & STL Export Worker).
 * Automatically discards stale enclosure builds via monotonic seq numbers and
 * falls back cleanly in non-Worker environments.
 */
export class EnclosureWorkerClient {
  private worker: Worker | null = null;
  private nextSeq = 0;
  private latestRequestedBuildSeq = 0;
  private pendingBuild = new Map<
    number,
    {
      resolve: (res: EnclosureWorkerResult | null) => void;
      reject: (err: Error) => void;
    }
  >();
  private pendingStl = new Map<
    number,
    {
      resolve: (bytes: Uint8Array) => void;
      reject: (err: Error) => void;
    }
  >();

  private ensureWorker(): Worker | null {
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined') return null;
    try {
      const w = new Worker(new URL('./enclosure.worker.ts', import.meta.url), {
        type: 'module',
      });
      w.onmessage = (ev: MessageEvent<CadWorkerOutMessage>) => {
        const msg = ev.data;
        if (msg.type === 'PONG') return;
        if (msg.type === 'ENCLOSURE_BUILT') {
          const pending = this.pendingBuild.get(msg.seq);
          this.pendingBuild.delete(msg.seq);
          if (!pending) return;

          // Drop stale build if user kept dragging sliders while Worker 2 ran
          if (msg.seq < this.latestRequestedBuildSeq) {
            pending.resolve(null);
            return;
          }

          const built: BuiltEnclosureGeometries = {
            baseGeometry: deserializeBufferGeometry(msg.base),
            lidGeometry: deserializeBufferGeometry(msg.lid),
            mountsGeometry: deserializeBufferGeometry(msg.mounts),
            bounds: msg.bounds,
            warnings: msg.warnings,
          };
          pending.resolve({ built, metrics: msg.metrics, seq: msg.seq });
        } else if (msg.type === 'STL_READY') {
          const pending = this.pendingStl.get(msg.seq);
          this.pendingStl.delete(msg.seq);
          if (!pending) return;
          pending.resolve(new Uint8Array(msg.stlBuffer));
        } else if (msg.type === 'CAD_ERROR') {
          const b = this.pendingBuild.get(msg.seq);
          if (b) {
            this.pendingBuild.delete(msg.seq);
            b.reject(new Error(msg.error));
          }
          const s = this.pendingStl.get(msg.seq);
          if (s) {
            this.pendingStl.delete(msg.seq);
            s.reject(new Error(msg.error));
          }
        }
      };
      w.onerror = (ev) => {
        const err = new Error(ev.message || 'CAD worker crashed');
        for (const p of this.pendingBuild.values()) p.reject(err);
        for (const p of this.pendingStl.values()) p.reject(err);
        this.pendingBuild.clear();
        this.pendingStl.clear();
      };
      this.worker = w;
      return w;
    } catch {
      return null;
    }
  }

  warmUp(): void {
    const w = this.ensureWorker();
    if (w) {
      w.postMessage({ type: 'PING' } satisfies CadWorkerInMessage);
    }
  }

  buildEnclosureAsync(params: {
    config: EnclosureConfig;
    components: PlacedComponent[];
    boardPose: BoardPose;
    boardPresent: boolean;
  }): Promise<EnclosureWorkerResult | null> {
    const seq = ++this.nextSeq;
    this.latestRequestedBuildSeq = seq;

    // Resolve earlier superseded requests immediately with null so callers don't hang
    for (const [oldSeq, pending] of this.pendingBuild.entries()) {
      if (oldSeq < seq) {
        this.pendingBuild.delete(oldSeq);
        pending.resolve(null);
      }
    }

    const w = this.ensureWorker();
    if (!w) {
      const built = buildEnclosureGeometries(
        params.config,
        params.components,
        params.boardPose,
        params.boardPresent,
      );
      const metrics = computeEnclosureMetrics(
        built.baseGeometry,
        built.lidGeometry,
        built.mountsGeometry,
        built.bounds,
        built.warnings,
      );
      return Promise.resolve({ built, metrics, seq });
    }

    return new Promise((resolve, reject) => {
      this.pendingBuild.set(seq, { resolve, reject });
      const msg: CadWorkerInMessage = {
        type: 'BUILD_ENCLOSURE',
        seq,
        config: params.config,
        components: params.components,
        boardPose: params.boardPose,
        boardPresent: params.boardPresent,
      };
      w.postMessage(msg);
    });
  }

  exportStlAsync(
    parts: StlPartInput[],
    headerText = 'ESP32 Studio & Case CAD - Binary STL (mm)',
  ): Promise<Uint8Array> {
    const seq = ++this.nextSeq;
    const w = this.ensureWorker();
    if (!w) {
      return Promise.resolve(exportPartsToBinaryStl(parts, headerText));
    }

    const transferables: ArrayBuffer[] = [];
    const payload = parts.map((p) => {
      const cloneGeo = p.geometry.clone();
      const serialized = serializeBufferGeometry(cloneGeo, transferables);
      cloneGeo.dispose();
      return {
        geometry: serialized,
        matrixElements: p.matrix ? Array.from(p.matrix.elements) : undefined,
      };
    });

    return new Promise((resolve, reject) => {
      this.pendingStl.set(seq, { resolve, reject });
      const msg: CadWorkerInMessage = {
        type: 'EXPORT_STL',
        seq,
        headerText,
        parts: payload,
      };
      w.postMessage(msg, transferables);
    });
  }

  dispose(): void {
    for (const p of this.pendingBuild.values()) p.resolve(null);
    this.pendingBuild.clear();
    this.pendingStl.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
