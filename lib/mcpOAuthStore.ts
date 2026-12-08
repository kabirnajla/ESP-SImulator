import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface OAuthClientRecord {
  clientId: string;
  clientSecretHash: Buffer | null;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  createdAt: number;
}

interface AuthCodeRecord {
  codeHash: Buffer;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  scope: string;
  resource?: string;
  bridgeSessionId: string | null;
  ownerUid: string | null;
  expiresAt: number;
}

export interface OAuthAccessTokenRecord {
  tokenId: string;
  tokenHash: Buffer;
  clientId: string;
  scope: string;
  boundBridgeSessionId: string | null;
  ownerUid: string | null;
  expiresAt: number;
}

interface OAuthRefreshTokenRecord {
  tokenHash: Buffer;
  clientId: string;
  scope: string;
  boundBridgeSessionId: string | null;
  ownerUid: string | null;
  expiresAt: number;
}

export interface SerializedOAuthClient {
  clientId: string;
  clientSecretHashHex: string | null;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  createdAt: number;
}

export interface SerializedOAuthAccessToken {
  tokenHashHex: string;
  tokenId: string;
  clientId: string;
  scope: string;
  boundBridgeSessionId: string | null;
  ownerUid?: string | null;
  expiresAt: number;
}

export interface SerializedOAuthRefreshToken {
  tokenHashHex: string;
  clientId: string;
  scope: string;
  boundBridgeSessionId: string | null;
  ownerUid?: string | null;
  expiresAt: number;
}

export interface OAuthPersistenceAdapter {
  saveClient(client: SerializedOAuthClient): void;
  deleteClient(clientId: string): void;
  saveAccessToken(token: SerializedOAuthAccessToken): void;
  deleteAccessToken(tokenHashHex: string): void;
  saveRefreshToken(token: SerializedOAuthRefreshToken): void;
  deleteRefreshToken(tokenHashHex: string): void;
  clearBridgeBindings(bridgeSessionId: string): void;
}

interface McpOAuthState {
  clients: Map<string, OAuthClientRecord>;
  codes: Map<string, AuthCodeRecord>;
  accessTokens: Map<string, OAuthAccessTokenRecord>;
  refreshTokens: Map<string, OAuthRefreshTokenRecord>;
  persistence: OAuthPersistenceAdapter | null;
}

const GLOBAL_OAUTH_KEY = '__esp32StudioMcpOAuthState__';
const AUTH_CODE_TTL_MS = 2 * 60 * 1000;
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CLIENTS = 250;

const ALLOWED_EXTERNAL_OAUTH_HOSTS = new Set([
  'oauth-redirect.googleusercontent.com',
  'oauth-redirect-sandbox.googleusercontent.com',
  'oauth-redirect-test.googleusercontent.com',
  'claude.ai',
  'chatgpt.com',
  'chat.openai.com',
  'gemini.google.com',
]);

function getOAuthState(): McpOAuthState {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!g[GLOBAL_OAUTH_KEY] || typeof g[GLOBAL_OAUTH_KEY] !== 'object') {
    g[GLOBAL_OAUTH_KEY] = {
      clients: new Map<string, OAuthClientRecord>(),
      codes: new Map<string, AuthCodeRecord>(),
      accessTokens: new Map<string, OAuthAccessTokenRecord>(),
      refreshTokens: new Map<string, OAuthRefreshTokenRecord>(),
      persistence: null,
    } satisfies McpOAuthState;
  }
  return g[GLOBAL_OAUTH_KEY] as McpOAuthState;
}

export function setOAuthPersistenceAdapter(adapter: OAuthPersistenceAdapter | null): void {
  getOAuthState().persistence = adapter;
}

export function hydrateOAuthStore(snapshot: {
  clients?: SerializedOAuthClient[];
  accessTokens?: SerializedOAuthAccessToken[];
  refreshTokens?: SerializedOAuthRefreshToken[];
}): void {
  const state = getOAuthState();
  const now = Date.now();
  if (Array.isArray(snapshot.clients)) {
    for (const c of snapshot.clients) {
      state.clients.set(c.clientId, {
        clientId: c.clientId,
        clientSecretHash: c.clientSecretHashHex ? Buffer.from(c.clientSecretHashHex, 'hex') : null,
        clientName: c.clientName,
        redirectUris: Array.isArray(c.redirectUris) ? c.redirectUris : [],
        tokenEndpointAuthMethod: c.tokenEndpointAuthMethod,
        createdAt: c.createdAt,
      });
    }
  }
  if (Array.isArray(snapshot.accessTokens)) {
    for (const t of snapshot.accessTokens) {
      if (t.expiresAt <= now) continue;
      state.accessTokens.set(t.tokenHashHex, {
        tokenId: t.tokenId,
        tokenHash: Buffer.from(t.tokenHashHex, 'hex'),
        clientId: t.clientId,
        scope: t.scope,
        boundBridgeSessionId: t.boundBridgeSessionId ?? null,
        ownerUid: t.ownerUid ?? null,
        expiresAt: t.expiresAt,
      });
    }
  }
  if (Array.isArray(snapshot.refreshTokens)) {
    for (const r of snapshot.refreshTokens) {
      if (r.expiresAt <= now) continue;
      state.refreshTokens.set(r.tokenHashHex, {
        tokenHash: Buffer.from(r.tokenHashHex, 'hex'),
        clientId: r.clientId,
        scope: r.scope,
        boundBridgeSessionId: r.boundBridgeSessionId ?? null,
        ownerUid: r.ownerUid ?? null,
        expiresAt: r.expiresAt,
      });
    }
  }
}

export function resetOAuthStoreForTests(): void {
  const state = getOAuthState();
  state.clients.clear();
  state.codes.clear();
  state.accessTokens.clear();
  state.refreshTokens.clear();
  state.persistence = null;
}

function sha256Buf(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('base64url');
}

function safeEqualText(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function pruneExpired(): void {
  const state = getOAuthState();
  const now = Date.now();
  for (const [k, v] of state.codes.entries()) {
    if (v.expiresAt <= now) state.codes.delete(k);
  }
  for (const [k, v] of state.accessTokens.entries()) {
    if (v.expiresAt <= now) {
      state.accessTokens.delete(k);
      state.persistence?.deleteAccessToken(k);
    }
  }
  for (const [k, v] of state.refreshTokens.entries()) {
    if (v.expiresAt <= now) {
      state.refreshTokens.delete(k);
      state.persistence?.deleteRefreshToken(k);
    }
  }
}

export function getPublicOriginFromRequest(request: Request): string {
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || request.headers.get('host')?.trim();
  const forwardedProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
  if (host) {
    const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    const proto = forwardedProto || (isLocal ? 'http' : 'https');
    return `${proto}://${host}`;
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function isAllowedOAuthRedirectUri(uri: string, serverOrigin?: string): boolean {
  if (!uri || typeof uri !== 'string' || uri.length > 512) return false;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.hash) return false;

  if (parsed.protocol === 'http:') {
    return parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  }
  if (parsed.protocol !== 'https:') return false;

  if (ALLOWED_EXTERNAL_OAUTH_HOSTS.has(parsed.hostname.toLowerCase())) {
    if (parsed.hostname.endsWith('.googleusercontent.com')) {
      return parsed.pathname.startsWith('/r/');
    }
    return true;
  }

  if (serverOrigin) {
    try {
      const originUrl = new URL(serverOrigin);
      if (parsed.origin === originUrl.origin) return true;
    } catch {
      // ignore invalid origin
    }
  }
  return false;
}

export function registerOAuthClient(input: {
  clientName?: string;
  redirectUris: string[];
  tokenEndpointAuthMethod?: string;
  serverOrigin?: string;
}): {
  ok: true;
  clientId: string;
  clientSecret?: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: 'none' | 'client_secret_post' | 'client_secret_basic';
  createdAt: number;
} | { ok: false; error: string } {
  pruneExpired();
  const validUris = Array.from(
    new Set(
      (input.redirectUris || [])
        .map((u) => (typeof u === 'string' ? u.trim() : ''))
        .filter((u) => isAllowedOAuthRedirectUri(u, input.serverOrigin)),
    ),
  );

  if (validUris.length === 0) {
    return {
      ok: false,
      error:
        'At least one valid redirect_uri is required (e.g. https://oauth-redirect.googleusercontent.com/r/... or http://localhost:...)',
    };
  }

  const state = getOAuthState();
  if (state.clients.size >= MAX_CLIENTS) {
    const oldestKey = state.clients.keys().next().value;
    if (oldestKey) {
      state.clients.delete(oldestKey);
      state.persistence?.deleteClient(oldestKey);
    }
  }

  const method: 'none' | 'client_secret_post' | 'client_secret_basic' =
    input.tokenEndpointAuthMethod === 'none'
      ? 'none'
      : input.tokenEndpointAuthMethod === 'client_secret_basic'
        ? 'client_secret_basic'
        : 'client_secret_post';

  const clientId = `esp32mcp_${randomBytes(12).toString('hex')}`;
  const clientSecret = method === 'none' ? undefined : `esp32sec_${randomBytes(24).toString('hex')}`;
  const clientName = (input.clientName || 'Gemini MCP Client').trim().slice(0, 100);
  const createdAt = Date.now();
  const secretHash = clientSecret ? sha256Buf(clientSecret) : null;

  state.clients.set(clientId, {
    clientId,
    clientSecretHash: secretHash,
    clientName,
    redirectUris: validUris,
    tokenEndpointAuthMethod: method,
    createdAt,
  });

  state.persistence?.saveClient({
    clientId,
    clientSecretHashHex: secretHash ? secretHash.toString('hex') : null,
    clientName,
    redirectUris: validUris,
    tokenEndpointAuthMethod: method,
    createdAt,
  });

  return {
    ok: true,
    clientId,
    clientSecret,
    clientName,
    redirectUris: validUris,
    tokenEndpointAuthMethod: method,
    createdAt,
  };
}

export function getOAuthClient(clientId?: string | null): OAuthClientRecord | null {
  if (!clientId || typeof clientId !== 'string') return null;
  return getOAuthState().clients.get(clientId.trim()) ?? null;
}

export function verifyOAuthClientCredentials(
  client: OAuthClientRecord,
  clientSecret?: string | null,
): boolean {
  if (!client.clientSecretHash) return true;
  if (!clientSecret || typeof clientSecret !== 'string') return false;
  const candidate = sha256Buf(clientSecret.trim());
  return (
    candidate.length === client.clientSecretHash.length &&
    timingSafeEqual(candidate, client.clientSecretHash)
  );
}

export function issueAuthorizationCode(params: {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  scope?: string;
  resource?: string;
  bridgeSessionId?: string | null;
  ownerUid?: string | null;
  serverOrigin?: string;
}): { ok: true; code: string } | { ok: false; error: string } {
  pruneExpired();
  const client = getOAuthClient(params.clientId);
  if (!client) {
    return { ok: false, error: 'Unknown OAuth client_id' };
  }
  if (
    !client.redirectUris.includes(params.redirectUri) ||
    !isAllowedOAuthRedirectUri(params.redirectUri, params.serverOrigin)
  ) {
    return { ok: false, error: 'redirect_uri is not registered for this client' };
  }
  if (params.codeChallengeMethod !== 'S256' || !params.codeChallenge || params.codeChallenge.length < 32) {
    return { ok: false, error: 'PKCE code_challenge with code_challenge_method=S256 is required' };
  }

  const code = `mcpa_${randomBytes(24).toString('hex')}`;
  const codeHash = sha256Buf(code);
  const key = codeHash.toString('hex');

  getOAuthState().codes.set(key, {
    codeHash,
    clientId: client.clientId,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    codeChallengeMethod: 'S256',
    scope: (params.scope || 'mcp:tools').trim().slice(0, 120),
    resource: params.resource?.trim().slice(0, 256),
    bridgeSessionId: params.bridgeSessionId ?? null,
    ownerUid: params.ownerUid ?? null,
    expiresAt: Date.now() + AUTH_CODE_TTL_MS,
  });

  return { ok: true, code };
}

export function exchangeAuthorizationCode(params: {
  code: string;
  clientId: string;
  clientSecret?: string | null;
  redirectUri: string;
  codeVerifier: string;
}):
  | {
      ok: true;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      scope: string;
    }
  | { ok: false; error: string; errorCode: string } {
  pruneExpired();
  const state = getOAuthState();
  const key = sha256Buf(params.code.trim()).toString('hex');
  const record = state.codes.get(key);
  if (!record) {
    return { ok: false, errorCode: 'invalid_grant', error: 'Authorization code is invalid or expired' };
  }
  // Single-use authorization code: consume immediately
  state.codes.delete(key);

  const client = getOAuthClient(params.clientId);
  if (!client || record.clientId !== client.clientId) {
    return { ok: false, errorCode: 'invalid_client', error: 'client_id does not match authorization code' };
  }
  if (!verifyOAuthClientCredentials(client, params.clientSecret)) {
    return { ok: false, errorCode: 'invalid_client', error: 'Invalid client_secret' };
  }
  if (record.redirectUri !== params.redirectUri) {
    return { ok: false, errorCode: 'invalid_grant', error: 'redirect_uri mismatch' };
  }
  if (!params.codeVerifier || params.codeVerifier.length < 32) {
    return { ok: false, errorCode: 'invalid_grant', error: 'Missing PKCE code_verifier' };
  }
  const computedChallenge = sha256Base64Url(params.codeVerifier);
  if (!safeEqualText(computedChallenge, record.codeChallenge)) {
    return { ok: false, errorCode: 'invalid_grant', error: 'PKCE S256 verification failed' };
  }

  return mintTokenPair(client.clientId, record.scope, record.bridgeSessionId, record.ownerUid);
}

export function exchangeRefreshToken(params: {
  refreshToken: string;
  clientId?: string | null;
  clientSecret?: string | null;
}):
  | {
      ok: true;
      accessToken: string;
      refreshToken: string;
      expiresIn: number;
      scope: string;
    }
  | { ok: false; error: string; errorCode: string } {
  pruneExpired();
  const state = getOAuthState();
  const key = sha256Buf(params.refreshToken.trim()).toString('hex');
  const record = state.refreshTokens.get(key);
  if (!record) {
    return { ok: false, errorCode: 'invalid_grant', error: 'Refresh token is invalid or expired' };
  }
  const client = getOAuthClient(record.clientId);
  if (!client || (params.clientId && params.clientId !== client.clientId)) {
    return { ok: false, errorCode: 'invalid_client', error: 'client_id mismatch for refresh token' };
  }
  if (!verifyOAuthClientCredentials(client, params.clientSecret)) {
    return { ok: false, errorCode: 'invalid_client', error: 'Invalid client_secret' };
  }
  state.refreshTokens.delete(key);
  state.persistence?.deleteRefreshToken(key);
  return mintTokenPair(client.clientId, record.scope, record.boundBridgeSessionId, record.ownerUid);
}

function mintTokenPair(
  clientId: string,
  scope: string,
  boundBridgeSessionId: string | null,
  ownerUid: string | null,
): {
  ok: true;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  scope: string;
} {
  const state = getOAuthState();
  const now = Date.now();
  const accessToken = `mcpoa_${randomBytes(24).toString('hex')}`;
  const refreshToken = `mcprt_${randomBytes(24).toString('hex')}`;
  const accessHash = sha256Buf(accessToken);
  const refreshHash = sha256Buf(refreshToken);
  const accessHashHex = accessHash.toString('hex');
  const refreshHashHex = refreshHash.toString('hex');
  const tokenId = `oat_${randomBytes(8).toString('hex')}`;
  const accessExpiresAt = now + ACCESS_TOKEN_TTL_MS;
  const refreshExpiresAt = now + REFRESH_TOKEN_TTL_MS;

  state.accessTokens.set(accessHashHex, {
    tokenId,
    tokenHash: accessHash,
    clientId,
    scope,
    boundBridgeSessionId,
    ownerUid,
    expiresAt: accessExpiresAt,
  });

  state.refreshTokens.set(refreshHashHex, {
    tokenHash: refreshHash,
    clientId,
    scope,
    boundBridgeSessionId,
    ownerUid,
    expiresAt: refreshExpiresAt,
  });

  state.persistence?.saveAccessToken({
    tokenHashHex: accessHashHex,
    tokenId,
    clientId,
    scope,
    boundBridgeSessionId,
    ownerUid,
    expiresAt: accessExpiresAt,
  });

  state.persistence?.saveRefreshToken({
    tokenHashHex: refreshHashHex,
    clientId,
    scope,
    boundBridgeSessionId,
    ownerUid,
    expiresAt: refreshExpiresAt,
  });

  return {
    ok: true,
    accessToken,
    refreshToken,
    expiresIn: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
    scope,
  };
}

export function authenticateOAuthAccessToken(
  token: string | null | undefined,
): OAuthAccessTokenRecord | null {
  if (!token || typeof token !== 'string' || !token.startsWith('mcpoa_')) return null;
  pruneExpired();
  const candidateHash = sha256Buf(token.trim());
  const rec = getOAuthState().accessTokens.get(candidateHash.toString('hex'));
  if (!rec) return null;
  if (rec.tokenHash.length !== candidateHash.length || !timingSafeEqual(rec.tokenHash, candidateHash)) {
    return null;
  }
  return rec;
}

export function bindOAuthAccessTokenToBridge(
  token: string | null | undefined,
  bridgeSessionId: string | null,
): boolean {
  const rec = authenticateOAuthAccessToken(token);
  if (!rec) return false;
  const state = getOAuthState();
  rec.boundBridgeSessionId = bridgeSessionId;
  state.persistence?.saveAccessToken({
    tokenHashHex: rec.tokenHash.toString('hex'),
    tokenId: rec.tokenId,
    clientId: rec.clientId,
    scope: rec.scope,
    boundBridgeSessionId: rec.boundBridgeSessionId,
    ownerUid: rec.ownerUid,
    expiresAt: rec.expiresAt,
  });
  for (const [refreshHashHex, refreshRec] of state.refreshTokens.entries()) {
    if (refreshRec.clientId === rec.clientId) {
      refreshRec.boundBridgeSessionId = bridgeSessionId;
      state.persistence?.saveRefreshToken({
        tokenHashHex: refreshHashHex,
        clientId: refreshRec.clientId,
        scope: refreshRec.scope,
        boundBridgeSessionId: refreshRec.boundBridgeSessionId,
        ownerUid: refreshRec.ownerUid,
        expiresAt: refreshRec.expiresAt,
      });
    }
  }
  return true;
}

export function revokeBridgeFromOAuthTokens(bridgeSessionId: string): void {
  const state = getOAuthState();
  for (const rec of state.accessTokens.values()) {
    if (rec.boundBridgeSessionId === bridgeSessionId) {
      rec.boundBridgeSessionId = null;
    }
  }
  for (const rec of state.refreshTokens.values()) {
    if (rec.boundBridgeSessionId === bridgeSessionId) {
      rec.boundBridgeSessionId = null;
    }
  }
  state.persistence?.clearBridgeBindings(bridgeSessionId);
}

export function buildProtectedResourceMetadata(origin: string, resourcePath = '/api/mcp') {
  const normalizedPath = resourcePath.startsWith('/') ? resourcePath : `/${resourcePath}`;
  return {
    resource: `${origin}${normalizedPath}`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    scopes_supported: ['mcp:tools'],
    resource_name: 'ESP32 Studio 3D Hardware & CAD MCP Server',
  };
}

export function buildAuthorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/api/mcp/oauth/authorize`,
    token_endpoint: `${origin}/api/mcp/oauth/token`,
    registration_endpoint: `${origin}/api/mcp/oauth/register`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['mcp:tools'],
    authorization_response_iss_parameter_supported: true,
    service_documentation: origin,
  };
}
