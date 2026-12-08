'use client';

import { useEffect } from 'react';

const RELOAD_STORAGE_KEY = 'esp32_studio_chunk_recovery_ts';
const RELOAD_COOLDOWN_MS = 30_000;

export function isChunkLoadFailure(value: unknown): boolean {
  if (!value) return false;
  const text =
    typeof value === 'string'
      ? value
      : value instanceof Error
        ? `${value.name} ${value.message}`
        : typeof value === 'object' && 'message' in value
          ? String((value as { message?: unknown }).message ?? '')
          : String(value);

  return (
    /ChunkLoadError/i.test(text) ||
    /Loading chunk [\w-]+ failed/i.test(text) ||
    /Failed to fetch dynamically imported module/i.test(text) ||
    /Importing a module script failed/i.test(text)
  );
}

export function triggerGuardedChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const lastAttempt = Number(window.sessionStorage.getItem(RELOAD_STORAGE_KEY) || '0');
    if (Number.isFinite(lastAttempt) && now - lastAttempt < RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(RELOAD_STORAGE_KEY, String(now));
  } catch {
    // sessionStorage may be blocked in strict privacy contexts; still reload once.
  }
  window.location.reload();
  return true;
}

export default function ChunkRecoveryGuard() {
  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      if (isChunkLoadFailure(event.error) || isChunkLoadFailure(event.message)) {
        triggerGuardedChunkReload();
      }
    };

    const handleRejection = (event: PromiseRejectionEvent) => {
      if (isChunkLoadFailure(event.reason)) {
        triggerGuardedChunkReload();
      }
    };

    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleRejection);
    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleRejection);
    };
  }, []);

  return null;
}
