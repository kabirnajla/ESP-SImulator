import firebaseConfig from '../firebase-applet-config.json';

const SECURE_TOKEN_JWK_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const FIREBASE_UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export interface VerifiedFirebaseUser {
  uid: string;
  email: string | null;
  emailVerified: boolean;
}

export interface FirebaseJwk extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface CachedJwks {
  keys: FirebaseJwk[];
  expiresAtMs: number;
}

const GLOBAL_JWKS_CACHE_KEY = '__esp32StudioFirebaseJwksCache__';

function getJwksCache(): CachedJwks | null {
  const g = globalThis as unknown as Record<string, unknown>;
  return (g[GLOBAL_JWKS_CACHE_KEY] as CachedJwks | undefined) ?? null;
}

function setJwksCache(cache: CachedJwks | null): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g[GLOBAL_JWKS_CACHE_KEY] = cache;
}

function parseCacheMaxAgeMs(cacheControl: string | null): number {
  if (!cacheControl) return 3600 * 1000;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return 3600 * 1000;
  const secs = Number(match[1]);
  if (!Number.isFinite(secs) || secs <= 0) return 3600 * 1000;
  return Math.min(secs, 86400) * 1000;
}

async function fetchGoogleSecureTokenJwks(forceRefresh = false): Promise<FirebaseJwk[]> {
  const cached = getJwksCache();
  if (!forceRefresh && cached && cached.expiresAtMs > Date.now()) {
    return cached.keys;
  }

  const res = await fetch(SECURE_TOKEN_JWK_URL, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public JWKs (${res.status})`);
  }
  const body = (await res.json()) as { keys?: FirebaseJwk[] };
  if (!body || !Array.isArray(body.keys)) {
    throw new Error('Malformed Firebase JWKs payload');
  }
  const ttlMs = parseCacheMaxAgeMs(res.headers.get('cache-control'));
  setJwksCache({
    keys: body.keys,
    expiresAtMs: Date.now() + ttlMs,
  });
  return body.keys;
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const b64 = padded + '='.repeat(padLen);
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const bytes = base64UrlToUint8Array(segment);
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export interface VerifyFirebaseIdTokenOptions {
  projectId?: string;
  nowSec?: number;
  jwksFetcher?: () => Promise<FirebaseJwk[]>;
}

/**
 * Cryptographically verifies a Firebase Auth ID Token (RS256) using Google's
 * public SecureToken JWKs + Web Crypto API (runs identically on Node.js and Cloudflare Workers).
 */
export async function verifyFirebaseIdToken(
  idToken: string | null | undefined,
  options: VerifyFirebaseIdTokenOptions = {},
): Promise<VerifiedFirebaseUser | null> {
  if (!idToken || typeof idToken !== 'string') return null;
  const trimmed = idToken.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) return null;

  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) return null;

  const header = decodeBase64UrlJson<{ alg?: unknown; kid?: unknown }>(headerSeg);
  const payload = decodeBase64UrlJson<{
    aud?: unknown;
    iss?: unknown;
    sub?: unknown;
    exp?: unknown;
    iat?: unknown;
    auth_time?: unknown;
    email?: unknown;
    email_verified?: unknown;
  }>(payloadSeg);

  if (!header || !payload) return null;
  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const projectId = options.projectId || firebaseConfig.projectId;
  if (!projectId || projectId.startsWith('remixed-')) {
    return null;
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const expectedIss = `https://securetoken.google.com/${projectId}`;

  if (payload.aud !== projectId || payload.iss !== expectedIss) {
    return null;
  }
  if (typeof payload.sub !== 'string' || !FIREBASE_UID_RE.test(payload.sub)) {
    return null;
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec - 30) {
    return null;
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    return null;
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) {
    return null;
  }

  let keys: FirebaseJwk[];
  try {
    keys = options.jwksFetcher
      ? await options.jwksFetcher()
      : await fetchGoogleSecureTokenJwks(false);
  } catch {
    return null;
  }

  let matchingJwk = keys.find((k) => k.kid === header.kid);
  if (!matchingJwk && !options.jwksFetcher) {
    try {
      keys = await fetchGoogleSecureTokenJwks(true);
      matchingJwk = keys.find((k) => k.kid === header.kid);
    } catch {
      return null;
    }
  }
  if (!matchingJwk) return null;

  try {
    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      matchingJwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const signingInput = new TextEncoder().encode(`${headerSeg}.${payloadSeg}`);
    const signature = base64UrlToUint8Array(sigSeg);
    const sigBuf = new Uint8Array(signature.byteLength);
    sigBuf.set(signature);
    const valid = await crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      cryptoKey,
      sigBuf,
      signingInput,
    );
    if (!valid) return null;
  } catch {
    return null;
  }

  return {
    uid: payload.sub,
    email: typeof payload.email === 'string' ? payload.email : null,
    emailVerified: payload.email_verified === true,
  };
}
