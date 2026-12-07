import { preloadDracoDecoder } from './glbLoader';

let idleWarmupScheduled = false;

export interface IdleWarmupCallbacks {
  warmSimWorker?: () => void;
  warmCadWorker?: () => void;
}

/**
 * Runs non-critical background preloads via requestIdleCallback ONLY after the initial
 * 3D workbench is visible and interactive (<1.5s first paint).
 */
export function scheduleIdleWarmup(callbacks?: IdleWarmupCallbacks): void {
  if (typeof window === 'undefined' || idleWarmupScheduled) return;
  idleWarmupScheduled = true;

  const runStage1 = () => {
    preloadDracoDecoder();
    callbacks?.warmSimWorker?.();
    callbacks?.warmCadWorker?.();
  };

  const runStage2 = () => {
    // Gently prime catalog.json into browser HTTP/memory cache during idle time
    void fetch('/catalog.json', { cache: 'force-cache' }).catch(() => {});
  };

  const ric = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;

  if (typeof ric === 'function') {
    ric(
      () => {
        runStage1();
        ric(runStage2, { timeout: 4000 });
      },
      { timeout: 2200 },
    );
  } else {
    window.setTimeout(() => {
      runStage1();
      window.setTimeout(runStage2, 900);
    }, 600);
  }
}
