import type { CompileBoardId } from './types';

export const COMPILE_SERVER_SERVICE_NAME = 'esp-simulator-compile-server';
export const COMPILE_SERVER_PROTOCOL_VERSION = '2.0.0';

export const COMPILE_SERVER_BOARDS: CompileBoardId[] = [
  'esp32_devkit_v1',
  'esp32_s3',
  'esp32_c3',
  'arduino_uno',
  'arduino_mega',
  'arduino_nano',
  'rpi_pico_w',
  'stm32_bluepill',
];

export interface CompileServerHealthResponse {
  ok: boolean;
  service: string;
  version: string;
  mode: 'studio-api' | 'external-server';
  compiler: 'g++';
  gppAvailable: boolean;
  gppVersion?: string;
  endpoints: {
    health: string;
    compile: string;
    compileCpp: string;
  };
  capabilities: {
    syntaxCheck: boolean;
    cppHalRun: boolean;
    boards: CompileBoardId[];
  };
}

export interface ResolvedCompileEndpoints {
  source: 'external' | 'studio' | 'browser-only';
  baseUrl: string | null;
  healthUrl: string | null;
  syntaxCheckUrl: string | null;
  cppRunUrl: string | null;
  isStaticExport: boolean;
}

export interface CompileServerProbeResult {
  status: 'online' | 'offline' | 'browser-only';
  source: 'external' | 'studio' | 'browser-only';
  baseUrl: string | null;
  health: CompileServerHealthResponse | null;
  cppHalAvailable: boolean;
  syntaxServerAvailable: boolean;
  checkedAt: number;
}

export interface EndpointEnvInput {
  compileServerUrl?: string;
  legacyCppCompileUrl?: string;
  staticExport?: string;
}

/**
 * Normalizes an operator-supplied external Compile Server URL into a clean base origin/path.
 * Handles accidental trailing slashes or endpoint suffixes (/compile-cpp, /compile, /health, /api/*).
 */
export function normalizeCompileServerBaseUrl(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  let pathname = parsed.pathname.replace(/\/+$/, '');
  pathname = pathname.replace(/\/(?:api\/)?(?:compile-cpp|compile|health)$/i, '');
  pathname = pathname.replace(/\/+$/, '');

  return `${parsed.origin}${pathname}`;
}

/**
 * Plug & Play endpoint resolver:
 * 1. If NEXT_PUBLIC_COMPILE_SERVER_URL (or legacy NEXT_PUBLIC_CPP_COMPILE_URL) is set,
 *    ALWAYS route to that external server — even when built with STATIC_EXPORT=true for Cloudflare Pages.
 * 2. Otherwise, if NEXT_PUBLIC_STATIC_EXPORT=true, enter clean browser-only mode without 404 probes.
 * 3. Otherwise (AI Studio / Next.js server), use local /api/health, /api/compile, /api/compile-cpp.
 */
export function resolveCompileServerEndpoints(
  envOverride?: EndpointEnvInput,
): ResolvedCompileEndpoints {
  const rawPrimary =
    envOverride !== undefined
      ? envOverride.compileServerUrl
      : process.env.NEXT_PUBLIC_COMPILE_SERVER_URL;
  const rawLegacy =
    envOverride !== undefined
      ? envOverride.legacyCppCompileUrl
      : process.env.NEXT_PUBLIC_CPP_COMPILE_URL;
  const staticFlag =
    envOverride !== undefined
      ? envOverride.staticExport
      : process.env.NEXT_PUBLIC_STATIC_EXPORT;

  const isStaticExport = staticFlag === 'true';
  const externalBase =
    normalizeCompileServerBaseUrl(rawPrimary) ?? normalizeCompileServerBaseUrl(rawLegacy);

  if (externalBase) {
    return {
      source: 'external',
      baseUrl: externalBase,
      healthUrl: `${externalBase}/health`,
      syntaxCheckUrl: `${externalBase}/compile`,
      cppRunUrl: `${externalBase}/compile-cpp`,
      isStaticExport,
    };
  }

  if (isStaticExport) {
    return {
      source: 'browser-only',
      baseUrl: null,
      healthUrl: null,
      syntaxCheckUrl: null,
      cppRunUrl: null,
      isStaticExport: true,
    };
  }

  return {
    source: 'studio',
    baseUrl: '',
    healthUrl: '/api/health',
    syntaxCheckUrl: '/api/compile',
    cppRunUrl: '/api/compile-cpp',
    isStaticExport: false,
  };
}

export async function probeCompileServerHealth(options?: {
  envOverride?: EndpointEnvInput;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<CompileServerProbeResult> {
  const endpoints = resolveCompileServerEndpoints(options?.envOverride);
  const checkedAt = Date.now();

  if (!endpoints.healthUrl) {
    return {
      status: 'browser-only',
      source: 'browser-only',
      baseUrl: null,
      health: null,
      cppHalAvailable: false,
      syntaxServerAvailable: false,
      checkedAt,
    };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 3000;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller !== null ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetchFn(endpoints.healthUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: controller?.signal,
    });
    if (!res.ok) {
      return {
        status: 'offline',
        source: endpoints.source,
        baseUrl: endpoints.baseUrl,
        health: null,
        cppHalAvailable: false,
        syntaxServerAvailable: false,
        checkedAt,
      };
    }

    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      return {
        status: 'offline',
        source: endpoints.source,
        baseUrl: endpoints.baseUrl,
        health: null,
        cppHalAvailable: false,
        syntaxServerAvailable: false,
        checkedAt,
      };
    }

    const data = (await res.json()) as Partial<CompileServerHealthResponse> | null;
    if (!data || data.ok !== true || !data.capabilities) {
      return {
        status: 'offline',
        source: endpoints.source,
        baseUrl: endpoints.baseUrl,
        health: null,
        cppHalAvailable: false,
        syntaxServerAvailable: false,
        checkedAt,
      };
    }

    const health = data as CompileServerHealthResponse;
    return {
      status: health.gppAvailable ? 'online' : 'offline',
      source: endpoints.source,
      baseUrl: endpoints.baseUrl,
      health,
      cppHalAvailable: Boolean(health.gppAvailable && health.capabilities.cppHalRun),
      syntaxServerAvailable: Boolean(health.gppAvailable && health.capabilities.syntaxCheck),
      checkedAt,
    };
  } catch {
    return {
      status: 'offline',
      source: endpoints.source,
      baseUrl: endpoints.baseUrl,
      health: null,
      cppHalAvailable: false,
      syntaxServerAvailable: false,
      checkedAt,
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
