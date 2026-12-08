import {
  authenticateBridgeToken,
  closeBridgeSession,
  completeBridgeCommand,
  deleteMcpClientSession,
  getActiveBridgeCount,
  getCapturedViewportPng,
  getOrCreateStudioKeyForUser,
  handleMcpJsonRpcWithContext,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  pollBridgeCommand,
  registerActiveTabBridgeSession,
  rotateStudioKeyForUser,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  touchBridgeSession,
  verifyPermanentStudioKey,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from './mcpBridgeStore';
import { verifyFirebaseIdToken } from './firebaseAuthVerify';
import {
  authenticateOAuthAccessToken,
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  getOAuthClient,
  getPublicOriginFromRequest,
  isAllowedOAuthRedirectUri,
  issueAuthorizationCode,
  registerOAuthClient,
} from './mcpOAuthStore';
import { MCP_TOOL_DEFINITIONS, type StudioCommandResult } from './studioCommandBus';

const MAX_MCP_BODY_BYTES = 256 * 1024;
const MAX_BATCH_SIZE = 20;
const BRIDGE_COOKIE_NAME = 'esp32_mcp_bridge';
const BRIDGE_COOKIE_MAX_AGE = 24 * 60 * 60;

function extractBridgeCookie(request: Request): string | null {
  const rawCookie = request.headers.get('cookie');
  if (!rawCookie) return null;
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name !== BRIDGE_COOKIE_NAME) continue;
    const value = part.slice(idx + 1).trim();
    try {
      const decoded = decodeURIComponent(value);
      return decoded.startsWith('mcp_') ? decoded : null;
    } catch {
      return value.startsWith('mcp_') ? value : null;
    }
  }
  return null;
}

function buildBridgeSetCookie(token: string, origin: string): string {
  const isHttps = origin.startsWith('https://');
  const attrs = [
    `${BRIDGE_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${BRIDGE_COOKIE_MAX_AGE}`,
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

function buildBridgeClearCookie(origin: string): string {
  const isHttps = origin.startsWith('https://');
  const attrs = [
    `${BRIDGE_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  return attrs.join('; ');
}

function jsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      ...(init.headers ?? {}),
    },
  });
}

function redirectResponse(location: string, status = 302): Response {
  return new Response(null, {
    status,
    headers: {
      Location: location,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

function extractAuthorizationBearerOnly(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim() || null;
  }
  return null;
}

function extractMcpAuthCredential(request: Request): string | null {
  const bearer = extractAuthorizationBearerOnly(request);
  if (bearer) return bearer;
  const headerToken = request.headers.get('x-mcp-session-token')?.trim();
  if (headerToken) return headerToken;
  try {
    const url = new URL(request.url);
    const keyParam = url.searchParams.get('key')?.trim() || url.searchParams.get('token')?.trim();
    if (keyParam) return keyParam;
  } catch {
    // ignore invalid request URL
  }
  return null;
}

function isSameOriginMutation(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host =
    request.headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    request.headers.get('host')?.trim() ||
    (() => {
      try {
        return new URL(request.url).host;
      } catch {
        return '';
      }
    })();
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function buildMcpHeaders(options?: {
  mcpSessionId?: string;
  protocolVersion?: string;
  contentType?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'MCP-Protocol-Version': options?.protocolVersion || MCP_PROTOCOL_VERSION,
  };
  if (options?.mcpSessionId) {
    headers['Mcp-Session-Id'] = options.mcpSessionId;
  }
  if (options?.contentType) {
    headers['Content-Type'] = options.contentType;
  }
  return headers;
}

function prefersSseOnly(request: Request): boolean {
  const accept = (request.headers.get('accept') || '').toLowerCase();
  return accept.includes('text/event-stream') && !accept.includes('application/json');
}

async function parseTokenBody(request: Request): Promise<Record<string, string>> {
  const ct = (request.headers.get('content-type') || '').toLowerCase();
  const raw = await request.text();
  if (ct.includes('application/json')) {
    try {
      const obj = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'string') out[k] = v;
      }
      return out;
    } catch {
      return {};
    }
  }
  const params = new URLSearchParams(raw);
  const out: Record<string, string> = {};
  for (const [k, v] of params.entries()) {
    out[k] = v;
  }
  return out;
}

function parseBasicAuth(request: Request): { clientId?: string; clientSecret?: string } {
  const auth = request.headers.get('authorization');
  if (!auth || !/^Basic\s+/i.test(auth)) return {};
  try {
    const decoded = Buffer.from(auth.replace(/^Basic\s+/i, '').trim(), 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep < 0) return {};
    return {
      clientId: decodeURIComponent(decoded.slice(0, sep)),
      clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
    };
  } catch {
    return {};
  }
}

async function handleCoreMcpRequest(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        Allow: 'GET, POST, DELETE, OPTIONS',
        'Cache-Control': 'no-store',
        'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      },
    });
  }

  if (method === 'GET') {
    const mcpSessionId = request.headers.get('mcp-session-id')?.trim() || undefined;
    if (prefersSseOnly(request)) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(': esp32-studio-mcp streamable-http ready\n\n'));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          ...buildMcpHeaders({ mcpSessionId }),
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        },
      });
    }

    return jsonResponse(
      {
        ok: true,
        protocol: 'model-context-protocol',
        protocolVersion: MCP_PROTOCOL_VERSION,
        supportedProtocolVersions: SUPPORTED_MCP_PROTOCOL_VERSIONS,
        serverInfo: MCP_SERVER_INFO,
        transport: 'streamable-http',
        toolCount: MCP_TOOL_DEFINITIONS.length,
        activeBridgeSessions: getActiveBridgeCount(),
        tools: MCP_TOOL_DEFINITIONS.map((t) => ({
          name: t.name,
          category: t.category,
          mutatesWorkspace: t.mutatesWorkspace,
        })),
      },
      { headers: buildMcpHeaders({ mcpSessionId }) },
    );
  }

  if (method === 'DELETE') {
    const mcpSessionId = request.headers.get('mcp-session-id')?.trim();
    if (mcpSessionId) {
      deleteMcpClientSession(mcpSessionId);
    }
    return new Response(null, {
      status: 204,
      headers: buildMcpHeaders(),
    });
  }

  if (method !== 'POST') {
    return jsonResponse(
      { error: 'method_not_allowed' },
      { status: 405, headers: { Allow: 'GET, POST, DELETE, OPTIONS' } },
    );
  }

  try {
    const rawText = await request.text();
    if (new TextEncoder().encode(rawText).byteLength > MAX_MCP_BODY_BYTES) {
      return jsonResponse(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Request payload exceeds 256 KB limit' },
        },
        { status: 413, headers: buildMcpHeaders() },
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return jsonResponse(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON' },
        },
        { status: 400, headers: buildMcpHeaders() },
      );
    }

    const token = extractMcpAuthCredential(request);
    const incomingMcpSessionId = request.headers.get('mcp-session-id')?.trim() || null;
    const publicOrigin = getPublicOriginFromRequest(request);

    if (Array.isArray(parsed)) {
      if (parsed.length === 0 || parsed.length > MAX_BATCH_SIZE) {
        return jsonResponse(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid JSON-RPC batch size' },
          },
          { status: 400, headers: buildMcpHeaders() },
        );
      }

      const responses: JsonRpcResponse[] = [];
      let resolvedSessionId = incomingMcpSessionId ?? undefined;
      let resolvedProtocolVersion = MCP_PROTOCOL_VERSION;

      for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          responses.push({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid JSON-RPC request in batch' },
          });
          continue;
        }
        const outcome = await handleMcpJsonRpcWithContext(item as JsonRpcRequest, {
          sessionToken: token,
          mcpSessionId: resolvedSessionId ?? null,
          publicOrigin,
        });
        if (outcome.mcpSessionId) resolvedSessionId = outcome.mcpSessionId;
        if (outcome.protocolVersion) resolvedProtocolVersion = outcome.protocolVersion;
        if (outcome.response) responses.push(outcome.response);
      }

      const headers = buildMcpHeaders({
        mcpSessionId: resolvedSessionId,
        protocolVersion: resolvedProtocolVersion,
      });
      if (responses.length === 0) {
        return new Response(null, { status: 202, headers });
      }
      return jsonResponse(responses, { status: 200, headers });
    }

    if (!parsed || typeof parsed !== 'object') {
      return jsonResponse(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request object' },
        },
        { status: 400, headers: buildMcpHeaders() },
      );
    }

    const outcome = await handleMcpJsonRpcWithContext(parsed as JsonRpcRequest, {
      sessionToken: token,
      mcpSessionId: incomingMcpSessionId,
      publicOrigin,
    });

    const headers = buildMcpHeaders({
      mcpSessionId: outcome.mcpSessionId ?? incomingMcpSessionId ?? undefined,
      protocolVersion: outcome.protocolVersion,
    });

    if (!outcome.response) {
      return new Response(null, { status: 202, headers });
    }

    if (prefersSseOnly(request)) {
      const ssePayload = `event: message\ndata: ${JSON.stringify(outcome.response)}\n\n`;
      return new Response(ssePayload, {
        status: 200,
        headers: {
          ...headers,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
        },
      });
    }

    const status = outcome.response.error?.code === -32001 ? 401 : 200;
    return jsonResponse(outcome.response, { status, headers });
  } catch (err) {
    return jsonResponse(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal MCP server error',
        },
      },
      { status: 500, headers: buildMcpHeaders() },
    );
  }
}

async function handleGeminiMcpRequest(request: Request): Promise<Response> {
  if (request.method.toUpperCase() === 'OPTIONS') {
    return handleCoreMcpRequest(request);
  }
  const token = extractMcpAuthCredential(request);
  const authorized = Boolean(
    token &&
      (authenticateOAuthAccessToken(token) ||
        authenticateBridgeToken(token) ||
        verifyPermanentStudioKey(token)),
  );
  if (!authorized) {
    const origin = getPublicOriginFromRequest(request);
    const metadataUrl = `${origin}/.well-known/oauth-protected-resource/api/mcp/gemini`;
    return jsonResponse(
      {
        error: 'unauthorized',
        error_description:
          'OAuth 2.1 Bearer token or Permanent Studio Key (?key=esp32k_... / Bearer) required for Gemini Web MCP endpoint',
      },
      {
        status: 401,
        headers: {
          'WWW-Authenticate': `Bearer realm="esp32-studio-mcp", resource_metadata="${metadataUrl}", scope="mcp:tools"`,
          'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
        },
      },
    );
  }
  return handleCoreMcpRequest(request);
}

async function handleStudioKeyRequest(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { Allow: 'GET, POST, OPTIONS', 'Cache-Control': 'no-store' },
    });
  }
  if (method !== 'GET' && method !== 'POST') {
    return jsonResponse({ ok: false, error: 'Method not allowed' }, { status: 405 });
  }
  if (method === 'POST' && !isSameOriginMutation(request)) {
    return jsonResponse({ ok: false, error: 'Cross-origin studio-key mutation blocked' }, { status: 403 });
  }

  const bearer = extractAuthorizationBearerOnly(request);
  const verified = await verifyFirebaseIdToken(bearer);
  if (!verified) {
    return jsonResponse(
      { ok: false, error: 'Valid Firebase ID token in Authorization Bearer header is required' },
      { status: 401 },
    );
  }

  if (method === 'GET') {
    const issued = getOrCreateStudioKeyForUser(verified.uid);
    return jsonResponse({
      ok: true,
      uid: verified.uid,
      email: verified.email,
      ...issued,
    });
  }

  const body = (await request.json().catch(() => ({}))) as { action?: unknown } | null;
  const action = body?.action === 'rotate' ? 'rotate' : 'get';
  const issued =
    action === 'rotate'
      ? rotateStudioKeyForUser(verified.uid)
      : getOrCreateStudioKeyForUser(verified.uid);
  return jsonResponse({
    ok: true,
    rotated: action === 'rotate',
    uid: verified.uid,
    email: verified.email,
    ...issued,
  });
}

async function handleBridgeRequest(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  const origin = getPublicOriginFromRequest(request);

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { Allow: 'GET, POST, DELETE, OPTIONS', 'Cache-Control': 'no-store' },
    });
  }

  if (method === 'GET') {
    const url = new URL(request.url);
    const token = extractAuthorizationBearerOnly(request) || extractBridgeCookie(request);

    if (url.searchParams.get('action') === 'status') {
      const sess = authenticateBridgeToken(token);
      if (!sess || !token) {
        return jsonResponse({ ok: true, active: false });
      }
      touchBridgeSession(sess);
      return jsonResponse(
        {
          ok: true,
          active: true,
          sessionId: sess.sessionId,
          sessionToken: token,
          ownerUid: sess.ownerUid,
          createdAt: sess.createdAt,
        },
        { headers: { 'Set-Cookie': buildBridgeSetCookie(token, origin) } },
      );
    }

    const sess = authenticateBridgeToken(token);
    if (!sess || !token) {
      return jsonResponse(
        { ok: false, error: 'Unauthorized or expired MCP bridge session' },
        { status: 401 },
      );
    }
    const waitMs = Math.max(500, Math.min(18000, Number(url.searchParams.get('waitMs') || 12000)));
    const command = await pollBridgeCommand(token, waitMs);
    return jsonResponse({ ok: true, sessionId: sess.sessionId, command });
  }

  if (method === 'POST') {
    if (!isSameOriginMutation(request)) {
      return jsonResponse({ ok: false, error: 'Cross-origin bridge request blocked' }, { status: 403 });
    }
    const body = (await request.json().catch(() => null)) as {
      action?: unknown;
      projectName?: unknown;
      forceNew?: unknown;
      firebaseIdToken?: unknown;
      commandId?: unknown;
      result?: unknown;
    } | null;

    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    if (body.action === 'start') {
      const existingCookieToken = extractBridgeCookie(request);
      const bearerHeader = extractAuthorizationBearerOnly(request);
      const candidateIdToken =
        typeof body.firebaseIdToken === 'string' && body.firebaseIdToken.trim()
          ? body.firebaseIdToken.trim()
          : bearerHeader && !bearerHeader.startsWith('mcp_') && !bearerHeader.startsWith('esp32k_')
            ? bearerHeader
            : null;

      const verifiedUser = candidateIdToken ? await verifyFirebaseIdToken(candidateIdToken) : null;
      const projectName =
        typeof body.projectName === 'string' ? body.projectName.slice(0, 120) : 'ESP32 Studio';

      const registered = registerActiveTabBridgeSession({
        existingCookieToken,
        ownerUid: verifiedUser?.uid ?? null,
        projectName,
        forceNew: body.forceNew === true,
      });

      return jsonResponse(
        { ok: true, ...registered },
        { headers: { 'Set-Cookie': buildBridgeSetCookie(registered.sessionToken, origin) } },
      );
    }

    if (body.action === 'result') {
      const token = extractAuthorizationBearerOnly(request) || extractBridgeCookie(request);
      if (!token || !authenticateBridgeToken(token)) {
        return jsonResponse({ ok: false, error: 'Unauthorized bridge token' }, { status: 401 });
      }
      const commandId = typeof body.commandId === 'string' ? body.commandId : '';
      const result = body.result as StudioCommandResult | undefined;
      if (!commandId || !result || typeof result !== 'object') {
        return jsonResponse({ ok: false, error: 'Missing commandId or result' }, { status: 400 });
      }
      const completed = completeBridgeCommand(token, commandId, result);
      return jsonResponse({ ok: completed }, { status: completed ? 200 : 404 });
    }

    return jsonResponse({ ok: false, error: 'Unsupported bridge action' }, { status: 400 });
  }

  if (method === 'DELETE') {
    if (!isSameOriginMutation(request)) {
      return jsonResponse({ ok: false, error: 'Cross-origin bridge request blocked' }, { status: 403 });
    }
    const token = extractAuthorizationBearerOnly(request) || extractBridgeCookie(request);
    const closed = token ? closeBridgeSession(token) : false;
    return jsonResponse(
      { ok: closed },
      { headers: { 'Set-Cookie': buildBridgeClearCookie(origin) } },
    );
  }

  return jsonResponse({ ok: false, error: 'Method not allowed' }, { status: 405 });
}

async function handleOAuthRegisterRequest(request: Request): Promise<Response> {
  if (request.method.toUpperCase() === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { Allow: 'POST, OPTIONS', 'Cache-Control': 'no-store' },
    });
  }
  if (request.method.toUpperCase() !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, { status: 405 });
  }

  try {
    const body = (await request.json().catch(() => null)) as {
      client_name?: unknown;
      redirect_uris?: unknown;
      token_endpoint_auth_method?: unknown;
    } | null;

    if (!body || typeof body !== 'object') {
      return jsonResponse(
        { error: 'invalid_client_metadata', error_description: 'Invalid JSON request body' },
        { status: 400 },
      );
    }

    const redirectUris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((u): u is string => typeof u === 'string')
      : [];

    const origin = getPublicOriginFromRequest(request);
    const result = registerOAuthClient({
      clientName: typeof body.client_name === 'string' ? body.client_name : undefined,
      redirectUris,
      tokenEndpointAuthMethod:
        typeof body.token_endpoint_auth_method === 'string'
          ? body.token_endpoint_auth_method
          : undefined,
      serverOrigin: origin,
    });

    if (!result.ok) {
      return jsonResponse(
        { error: 'invalid_redirect_uri', error_description: result.error },
        { status: 400 },
      );
    }

    return jsonResponse(
      {
        client_id: result.clientId,
        ...(result.clientSecret ? { client_secret: result.clientSecret } : {}),
        client_id_issued_at: Math.floor(result.createdAt / 1000),
        client_secret_expires_at: 0,
        client_name: result.clientName,
        redirect_uris: result.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: result.tokenEndpointAuthMethod,
      },
      { status: 201 },
    );
  } catch (err) {
    return jsonResponse(
      {
        error: 'server_error',
        error_description: err instanceof Error ? err.message : 'Client registration failed',
      },
      { status: 500 },
    );
  }
}

async function handleOAuthAuthorizeRequest(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  const origin = getPublicOriginFromRequest(request);

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { Allow: 'GET, POST, OPTIONS', 'Cache-Control': 'no-store' },
    });
  }

  if (method === 'GET') {
    const url = new URL(request.url);
    const clientId = url.searchParams.get('client_id')?.trim() || '';
    const redirectUri = url.searchParams.get('redirect_uri')?.trim() || '';
    const responseType = url.searchParams.get('response_type')?.trim() || '';
    const scope = url.searchParams.get('scope')?.trim() || 'mcp:tools';
    const state = url.searchParams.get('state') || '';
    const codeChallenge = url.searchParams.get('code_challenge')?.trim() || '';
    const codeChallengeMethod = url.searchParams.get('code_challenge_method')?.trim() || '';
    const resource = url.searchParams.get('resource')?.trim() || '';

    const client = getOAuthClient(clientId);
    if (!client) {
      return jsonResponse(
        { error: 'invalid_client', error_description: 'Unknown OAuth client_id' },
        { status: 400 },
      );
    }
    if (!client.redirectUris.includes(redirectUri) || !isAllowedOAuthRedirectUri(redirectUri, origin)) {
      return jsonResponse(
        { error: 'invalid_request', error_description: 'redirect_uri is not registered or not allowed' },
        { status: 400 },
      );
    }

    if (responseType !== 'code') {
      const errUrl = new URL(redirectUri);
      errUrl.searchParams.set('error', 'unsupported_response_type');
      if (state) errUrl.searchParams.set('state', state);
      errUrl.searchParams.set('iss', origin);
      return redirectResponse(errUrl.toString(), 302);
    }

    if (codeChallengeMethod !== 'S256' || codeChallenge.length < 32) {
      const errUrl = new URL(redirectUri);
      errUrl.searchParams.set('error', 'invalid_request');
      errUrl.searchParams.set('error_description', 'PKCE S256 code_challenge is required');
      if (state) errUrl.searchParams.set('state', state);
      errUrl.searchParams.set('iss', origin);
      return redirectResponse(errUrl.toString(), 302);
    }

    const consentUrl = new URL('/mcp-authorize', origin);
    consentUrl.searchParams.set('client_id', client.clientId);
    consentUrl.searchParams.set('client_name', client.clientName);
    consentUrl.searchParams.set('redirect_uri', redirectUri);
    consentUrl.searchParams.set('scope', scope);
    if (state) consentUrl.searchParams.set('state', state);
    consentUrl.searchParams.set('code_challenge', codeChallenge);
    consentUrl.searchParams.set('code_challenge_method', codeChallengeMethod);
    if (resource) consentUrl.searchParams.set('resource', resource);

    return redirectResponse(consentUrl.toString(), 302);
  }

  if (method === 'POST') {
    if (!isSameOriginMutation(request)) {
      return jsonResponse(
        { ok: false, error: 'Cross-origin authorization submission blocked' },
        { status: 403 },
      );
    }
    const body = (await request.json().catch(() => null)) as {
      approved?: unknown;
      client_id?: unknown;
      redirect_uri?: unknown;
      scope?: unknown;
      state?: unknown;
      code_challenge?: unknown;
      code_challenge_method?: unknown;
      resource?: unknown;
      bridge_token?: unknown;
      firebase_id_token?: unknown;
    } | null;

    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Invalid request body' }, { status: 400 });
    }

    const clientId = typeof body.client_id === 'string' ? body.client_id.trim() : '';
    const redirectUri = typeof body.redirect_uri === 'string' ? body.redirect_uri.trim() : '';
    const state = typeof body.state === 'string' ? body.state : '';
    const scope = typeof body.scope === 'string' ? body.scope : 'mcp:tools';
    const codeChallenge = typeof body.code_challenge === 'string' ? body.code_challenge.trim() : '';
    const codeChallengeMethod =
      typeof body.code_challenge_method === 'string' ? body.code_challenge_method.trim() : '';
    const resource = typeof body.resource === 'string' ? body.resource.trim() : undefined;
    const bridgeToken = typeof body.bridge_token === 'string' ? body.bridge_token.trim() : '';
    const firebaseIdToken =
      typeof body.firebase_id_token === 'string' ? body.firebase_id_token.trim() : '';

    const client = getOAuthClient(clientId);
    if (!client || !client.redirectUris.includes(redirectUri) || !isAllowedOAuthRedirectUri(redirectUri, origin)) {
      return jsonResponse(
        { ok: false, error: 'Invalid client_id or unregistered redirect_uri' },
        { status: 400 },
      );
    }

    if (body.approved !== true) {
      const denyUrl = new URL(redirectUri);
      denyUrl.searchParams.set('error', 'access_denied');
      denyUrl.searchParams.set('error_description', 'User denied MCP authorization');
      if (state) denyUrl.searchParams.set('state', state);
      denyUrl.searchParams.set('iss', origin);
      return jsonResponse({ ok: true, redirectTo: denyUrl.toString() });
    }

    const verifiedUser = firebaseIdToken ? await verifyFirebaseIdToken(firebaseIdToken) : null;
    const ownerUid = verifiedUser?.uid ?? null;

    let bridgeSessionId: string | null = null;
    let mintedBridgeCookie: string | null = null;

    if (bridgeToken) {
      const matched = authenticateBridgeToken(bridgeToken);
      if (!matched) {
        return jsonResponse(
          {
            ok: false,
            error:
              'Studio Session Token ไม่ถูกต้องหรือหมดอายุ (สามารถเว้นว่างไว้ก่อนแล้วค่อยผูกทีหลังได้)',
          },
          { status: 400 },
        );
      }
      bridgeSessionId = matched.sessionId;
    } else {
      const registered = registerActiveTabBridgeSession({
        existingCookieToken: extractBridgeCookie(request),
        ownerUid,
        projectName: 'ESP32 Studio',
      });
      bridgeSessionId = registered.sessionId;
      mintedBridgeCookie = buildBridgeSetCookie(registered.sessionToken, origin);
    }

    const issued = issueAuthorizationCode({
      clientId: client.clientId,
      redirectUri,
      codeChallenge,
      codeChallengeMethod,
      scope,
      resource,
      bridgeSessionId,
      ownerUid,
      serverOrigin: origin,
    });

    if (!issued.ok) {
      return jsonResponse({ ok: false, error: issued.error }, { status: 400 });
    }

    const callbackUrl = new URL(redirectUri);
    callbackUrl.searchParams.set('code', issued.code);
    if (state) callbackUrl.searchParams.set('state', state);
    callbackUrl.searchParams.set('iss', origin);
    return jsonResponse(
      {
        ok: true,
        redirectTo: callbackUrl.toString(),
        autoBound: Boolean(bridgeSessionId),
        ownerUid,
      },
      mintedBridgeCookie ? { headers: { 'Set-Cookie': mintedBridgeCookie } } : {},
    );
  }

  return jsonResponse({ error: 'method_not_allowed' }, { status: 405 });
}

async function handleOAuthTokenRequest(request: Request): Promise<Response> {
  if (request.method.toUpperCase() === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { Allow: 'POST, OPTIONS', 'Cache-Control': 'no-store' },
    });
  }
  if (request.method.toUpperCase() !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, { status: 405 });
  }

  const body = await parseTokenBody(request);
  const basic = parseBasicAuth(request);

  const grantType = body.grant_type || '';
  const clientId = basic.clientId || body.client_id || '';
  const clientSecret = basic.clientSecret || body.client_secret || null;

  if (grantType === 'authorization_code') {
    const exchanged = exchangeAuthorizationCode({
      code: body.code || '',
      clientId,
      clientSecret,
      redirectUri: body.redirect_uri || '',
      codeVerifier: body.code_verifier || '',
    });
    if (!exchanged.ok) {
      return jsonResponse(
        { error: exchanged.errorCode, error_description: exchanged.error },
        { status: 400 },
      );
    }
    return jsonResponse(
      {
        access_token: exchanged.accessToken,
        token_type: 'Bearer',
        expires_in: exchanged.expiresIn,
        refresh_token: exchanged.refreshToken,
        scope: exchanged.scope,
      },
      { status: 200, headers: { Pragma: 'no-cache' } },
    );
  }

  if (grantType === 'refresh_token') {
    const refreshed = exchangeRefreshToken({
      refreshToken: body.refresh_token || '',
      clientId: clientId || null,
      clientSecret,
    });
    if (!refreshed.ok) {
      return jsonResponse(
        { error: refreshed.errorCode, error_description: refreshed.error },
        { status: 400 },
      );
    }
    return jsonResponse(
      {
        access_token: refreshed.accessToken,
        token_type: 'Bearer',
        expires_in: refreshed.expiresIn,
        refresh_token: refreshed.refreshToken,
        scope: refreshed.scope,
      },
      { status: 200, headers: { Pragma: 'no-cache' } },
    );
  }

  return jsonResponse(
    {
      error: 'unsupported_grant_type',
      error_description: 'Supported grant_types: authorization_code, refresh_token',
    },
    { status: 400 },
  );
}

export function isMcpWorkerRoute(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return (
    clean === '/api/health' ||
    clean === '/mcp' ||
    clean === '/api/mcp' ||
    clean === '/api/mcp/gemini' ||
    clean === '/api/mcp/bridge' ||
    clean === '/api/mcp/studio-key' ||
    clean.startsWith('/api/mcp/captures/') ||
    clean === '/api/mcp/oauth/register' ||
    clean === '/api/mcp/oauth/authorize' ||
    clean === '/api/mcp/oauth/token' ||
    clean === '/.well-known/oauth-authorization-server' ||
    clean === '/.well-known/openid-configuration' ||
    clean === '/.well-known/oauth-protected-resource' ||
    clean.startsWith('/.well-known/oauth-protected-resource/')
  );
}

/**
 * Framework-agnostic Web Standard router handling all MCP Streamable HTTP,
 * Permanent Studio Key issuance, OAuth 2.1 + PKCE + DCR, RFC 9728 discovery,
 * Live Browser Bridge, and hosted 3D captures.
 */
export async function handleMcpWorkerRequest(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const rawPath = url.pathname;
  const pathname = rawPath.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (pathname === '/api/health') {
    return jsonResponse({
      ok: true,
      runtime: 'cloudflare-workers-do',
      mcp: true,
      protocolVersion: MCP_PROTOCOL_VERSION,
      toolCount: MCP_TOOL_DEFINITIONS.length,
      activeBridgeSessions: getActiveBridgeCount(),
    });
  }

  if (pathname.startsWith('/api/mcp/captures/')) {
    if (method !== 'GET' && method !== 'HEAD') {
      return jsonResponse({ error: 'method_not_allowed' }, { status: 405 });
    }
    const rawId = pathname.slice('/api/mcp/captures/'.length);
    const capture = getCapturedViewportPng(rawId);
    if (!capture) {
      return jsonResponse({ ok: false, error: 'Capture not found or expired' }, { status: 404 });
    }
    const pngCopy = new Uint8Array(capture.pngBytes.byteLength);
    pngCopy.set(capture.pngBytes);
    return new Response(method === 'HEAD' ? null : new Blob([pngCopy], { type: 'image/png' }), {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Content-Length': String(pngCopy.byteLength),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (
    pathname === '/.well-known/oauth-authorization-server' ||
    pathname === '/.well-known/openid-configuration'
  ) {
    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { Allow: 'GET, OPTIONS' } });
    }
    const origin = getPublicOriginFromRequest(request);
    return jsonResponse(buildAuthorizationServerMetadata(origin));
  }

  if (pathname === '/.well-known/oauth-protected-resource') {
    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { Allow: 'GET, OPTIONS' } });
    }
    const origin = getPublicOriginFromRequest(request);
    return jsonResponse(buildProtectedResourceMetadata(origin, '/api/mcp/gemini'));
  }

  if (pathname.startsWith('/.well-known/oauth-protected-resource/')) {
    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { Allow: 'GET, OPTIONS' } });
    }
    const origin = getPublicOriginFromRequest(request);
    const suffix = pathname.slice('/.well-known/oauth-protected-resource'.length);
    const resourcePath = suffix.startsWith('/') ? suffix : `/${suffix}`;
    return jsonResponse(buildProtectedResourceMetadata(origin, resourcePath || '/api/mcp/gemini'));
  }

  if (pathname === '/api/mcp/oauth/register') {
    return handleOAuthRegisterRequest(request);
  }

  if (pathname === '/api/mcp/oauth/authorize') {
    return handleOAuthAuthorizeRequest(request);
  }

  if (pathname === '/api/mcp/oauth/token') {
    return handleOAuthTokenRequest(request);
  }

  if (pathname === '/api/mcp/studio-key') {
    return handleStudioKeyRequest(request);
  }

  if (pathname === '/api/mcp/gemini') {
    return handleGeminiMcpRequest(request);
  }

  if (pathname === '/api/mcp' || pathname === '/mcp') {
    return handleCoreMcpRequest(request);
  }

  if (pathname === '/api/mcp/bridge') {
    return handleBridgeRequest(request);
  }

  return null;
}
