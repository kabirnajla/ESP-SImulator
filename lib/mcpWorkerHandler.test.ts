import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import {
  hydrateOAuthStore,
  resetOAuthStoreForTests,
  setOAuthPersistenceAdapter,
  type SerializedOAuthAccessToken,
  type SerializedOAuthClient,
  type SerializedOAuthRefreshToken,
} from './mcpOAuthStore';
import { handleMcpWorkerRequest, isMcpWorkerRoute } from './mcpWorkerHandler';
import {
  hydrateBridgeSessions,
  resetBridgeStoreForTests,
  setBridgePersistenceAdapter,
  setCapturePersistenceAdapter,
  type SerializedBridgeSession,
  type StoredViewportCapture,
} from './mcpBridgeStore';

const ORIGIN = 'https://esp-simulator.kabirsugoi123.workers.dev';
const GEMINI_REDIRECT =
  'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-6fcb9ff3e69a55451ce22e45';

function makeRequest(path: string, init?: RequestInit): Request {
  return new Request(`${ORIGIN}${path}`, {
    ...init,
    headers: {
      host: 'esp-simulator.kabirsugoi123.workers.dev',
      'x-forwarded-proto': 'https',
      ...(init?.headers ?? {}),
    },
  });
}

function sha256Base64Url(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('base64url');
}

test('isMcpWorkerRoute matches MCP/OAuth/discovery routes and lets frontend routes pass to ASSETS', async () => {
  assert.equal(isMcpWorkerRoute('/mcp'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/gemini'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/bridge'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/studio-key'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/oauth/register'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/oauth/authorize'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/oauth/token'), true);
  assert.equal(isMcpWorkerRoute('/.well-known/oauth-authorization-server'), true);
  assert.equal(isMcpWorkerRoute('/.well-known/oauth-protected-resource/api/mcp/gemini'), true);
  assert.equal(isMcpWorkerRoute('/.well-known/openid-configuration'), true);
  assert.equal(isMcpWorkerRoute('/api/health'), true);

  assert.equal(isMcpWorkerRoute('/'), false);
  assert.equal(isMcpWorkerRoute('/mcp-authorize'), false);
  assert.equal(isMcpWorkerRoute('/_next/static/chunks/main.js'), false);

  const passthrough = await handleMcpWorkerRequest(makeRequest('/mcp-authorize?client_id=abc'));
  assert.equal(passthrough, null);
});

test('full Cloudflare Worker Gemini Web OAuth 2.1 + PKCE + SQLite persistence + Live Bridge round-trip', async () => {
  resetOAuthStoreForTests();

  // Simulated Durable Object SQLite tables
  const persistedClients = new Map<string, SerializedOAuthClient>();
  const persistedAccess = new Map<string, SerializedOAuthAccessToken>();
  const persistedRefresh = new Map<string, SerializedOAuthRefreshToken>();

  const attachFakeSql = () => {
    setOAuthPersistenceAdapter({
      saveClient: (c) => void persistedClients.set(c.clientId, c),
      deleteClient: (id) => void persistedClients.delete(id),
      saveAccessToken: (t) => void persistedAccess.set(t.tokenHashHex, t),
      deleteAccessToken: (h) => void persistedAccess.delete(h),
      saveRefreshToken: (r) => void persistedRefresh.set(r.tokenHashHex, r),
      deleteRefreshToken: (h) => void persistedRefresh.delete(h),
      clearBridgeBindings: (bridgeId) => {
        for (const t of persistedAccess.values()) {
          if (t.boundBridgeSessionId === bridgeId) t.boundBridgeSessionId = null;
        }
        for (const r of persistedRefresh.values()) {
          if (r.boundBridgeSessionId === bridgeId) r.boundBridgeSessionId = null;
        }
      },
    });
  };
  attachFakeSql();

  // 1. Unauthenticated /api/mcp/gemini returns 401 + RFC 9728 resource_metadata
  const unauthRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/gemini', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    }),
  );
  assert.ok(unauthRes);
  assert.equal(unauthRes.status, 401);
  const wwwAuth = unauthRes.headers.get('www-authenticate') || '';
  assert.match(
    wwwAuth,
    /resource_metadata="https:\/\/esp-simulator\.kabirsugoi123\.workers\.dev\/\.well-known\/oauth-protected-resource\/api\/mcp\/gemini"/,
  );

  // 2. Protected resource & authorization server discovery
  const prmRes = await handleMcpWorkerRequest(
    makeRequest('/.well-known/oauth-protected-resource/api/mcp/gemini'),
  );
  assert.ok(prmRes);
  assert.equal(prmRes.status, 200);
  const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
  assert.equal(prm.resource, `${ORIGIN}/api/mcp/gemini`);
  assert.deepEqual(prm.authorization_servers, [ORIGIN]);

  const asmRes = await handleMcpWorkerRequest(makeRequest('/.well-known/oauth-authorization-server'));
  assert.ok(asmRes);
  assert.equal(asmRes.status, 200);
  const asm = (await asmRes.json()) as {
    issuer: string;
    registration_endpoint: string;
    authorization_endpoint: string;
    token_endpoint: string;
  };
  assert.equal(asm.issuer, ORIGIN);
  assert.equal(asm.registration_endpoint, `${ORIGIN}/api/mcp/oauth/register`);

  // 3. Dynamic Client Registration (DCR)
  const regRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini Web',
        redirect_uris: [GEMINI_REDIRECT],
        token_endpoint_auth_method: 'client_secret_post',
      }),
    }),
  );
  assert.ok(regRes);
  assert.equal(regRes.status, 201);
  const reg = (await regRes.json()) as { client_id: string; client_secret: string };
  assert.ok(reg.client_id.startsWith('esp32mcp_'));
  assert.ok(reg.client_secret.startsWith('esp32sec_'));
  assert.equal(persistedClients.size, 1);

  // 4. GET /api/mcp/oauth/authorize redirects to /mcp-authorize consent screen
  const codeVerifier = 'esp32_studio_pkce_verifier_secret_value_0123456789abcdef';
  const codeChallenge = sha256Base64Url(codeVerifier);
  const authGetUrl =
    `/api/mcp/oauth/authorize?response_type=code` +
    `&client_id=${encodeURIComponent(reg.client_id)}` +
    `&redirect_uri=${encodeURIComponent(GEMINI_REDIRECT)}` +
    `&code_challenge=${encodeURIComponent(codeChallenge)}` +
    `&code_challenge_method=S256` +
    `&state=xyz123`;
  const authGetRes = await handleMcpWorkerRequest(makeRequest(authGetUrl));
  assert.ok(authGetRes);
  assert.equal(authGetRes.status, 302);
  const consentLocation = authGetRes.headers.get('location') || '';
  assert.ok(consentLocation.startsWith(`${ORIGIN}/mcp-authorize?`));

  // 5. POST /api/mcp/oauth/authorize approves and issues authorization code
  const approveRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/authorize', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
      },
      body: JSON.stringify({
        approved: true,
        client_id: reg.client_id,
        redirect_uri: GEMINI_REDIRECT,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state: 'xyz123',
      }),
    }),
  );
  assert.ok(approveRes);
  assert.equal(approveRes.status, 200);
  const approveCookie = (approveRes.headers.get('set-cookie') || '').split(';')[0];
  assert.match(approveCookie, /^esp32_mcp_bridge=mcp_/);
  const approveBody = (await approveRes.json()) as { ok: boolean; redirectTo: string };
  assert.equal(approveBody.ok, true);
  const callbackParsed = new URL(approveBody.redirectTo);
  const authCode = callbackParsed.searchParams.get('code') || '';
  assert.ok(authCode.startsWith('mcpa_'));
  assert.equal(callbackParsed.searchParams.get('iss'), ORIGIN);
  assert.equal(callbackParsed.searchParams.get('state'), 'xyz123');

  // 6. Exchange authorization_code for Bearer access_token + refresh_token
  const tokenRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: reg.client_id,
        client_secret: reg.client_secret,
        redirect_uri: GEMINI_REDIRECT,
        code_verifier: codeVerifier,
      }).toString(),
    }),
  );
  assert.ok(tokenRes);
  assert.equal(tokenRes.status, 200);
  const tokens = (await tokenRes.json()) as {
    access_token: string;
    refresh_token: string;
    token_type: string;
  };
  assert.equal(tokens.token_type, 'Bearer');
  assert.ok(tokens.access_token.startsWith('mcpoa_'));
  assert.ok(tokens.refresh_token.startsWith('mcprt_'));

  // 7. Replay of consumed authorization code MUST fail
  const replayRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: reg.client_id,
        client_secret: reg.client_secret,
        redirect_uri: GEMINI_REDIRECT,
        code_verifier: codeVerifier,
      }).toString(),
    }),
  );
  assert.ok(replayRes);
  assert.equal(replayRes.status, 400);

  // 8. Simulate Durable Object hibernation/cold restart -> hydrate from SQLite -> token STILL works!
  resetOAuthStoreForTests();
  hydrateOAuthStore({
    clients: [...persistedClients.values()],
    accessTokens: [...persistedAccess.values()],
    refreshTokens: [...persistedRefresh.values()],
  });
  attachFakeSql();

  const initRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/gemini', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26' },
      }),
    }),
  );
  assert.ok(initRes);
  assert.equal(initRes.status, 200);
  const mcpSessionId = initRes.headers.get('mcp-session-id') || '';
  assert.ok(mcpSessionId.startsWith('mcpsess_'));

  // 9. Resume browser bridge via HttpOnly cookie & execute studio_inspect round-trip (NO attach_studio_session needed)
  const bridgeStartRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: approveCookie },
      body: JSON.stringify({ action: 'start', projectName: 'Cloudflare Live Test' }),
    }),
  );
  assert.ok(bridgeStartRes);
  assert.equal(bridgeStartRes.status, 200);
  const bridgeStart = (await bridgeStartRes.json()) as {
    ok: boolean;
    sessionId: string;
    sessionToken: string;
    resumed?: boolean;
  };
  assert.equal(bridgeStart.ok, true);
  assert.equal(bridgeStart.resumed, true);
  assert.ok(bridgeStart.sessionToken.startsWith('mcp_'));

  // Start browser long-poll concurrently with Gemini tool call
  const pollPromise = handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge?waitMs=2000', {
      method: 'GET',
      headers: { authorization: `Bearer ${bridgeStart.sessionToken}` },
    }),
  );

  const toolCallPromise = handleMcpWorkerRequest(
    makeRequest('/api/mcp/gemini', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens.access_token}`,
        'mcp-session-id': mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'studio_inspect',
          arguments: { include: ['workspace'] },
        },
      }),
    }),
  );

  const pollRes = await pollPromise;
  assert.ok(pollRes);
  assert.equal(pollRes.status, 200);
  const pollData = (await pollRes.json()) as {
    ok: boolean;
    command: { commandId: string; toolName: string } | null;
  };
  assert.ok(pollData.command);
  assert.equal(pollData.command.toolName, 'studio_inspect');

  const completeRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        authorization: `Bearer ${bridgeStart.sessionToken}`,
      },
      body: JSON.stringify({
        action: 'result',
        commandId: pollData.command.commandId,
        result: {
          ok: true,
          toolName: 'studio_inspect',
          mutated: false,
          summary: 'Cloudflare Live 3D State OK',
          data: { workspace: { componentCount: 3 } },
        },
      }),
    }),
  );
  assert.ok(completeRes);
  assert.equal(completeRes.status, 200);

  const toolCallRes = await toolCallPromise;
  assert.ok(toolCallRes);
  assert.equal(toolCallRes.status, 200);
  const toolRpc = (await toolCallRes.json()) as {
    result: { content: Array<{ text: string }>; isError: boolean };
  };
  assert.equal(toolRpc.result.isError, false);
  assert.match(toolRpc.result.content[0].text, /Cloudflare Live 3D State OK/);

  // 10. Clean up bridge session
  const delRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'DELETE',
      headers: { origin: ORIGIN, authorization: `Bearer ${bridgeStart.sessionToken}` },
    }),
  );
  assert.ok(delRes);
  assert.equal(delRes.status, 200);
});

test('security guards block untrusted redirect_uris and cross-origin mutations', async () => {
  resetOAuthStoreForTests();

  const badReg = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Evil Client',
        redirect_uris: ['https://evil.example/steal', 'javascript:alert(1)'],
      }),
    }),
  );
  assert.ok(badReg);
  assert.equal(badReg.status, 400);

  const crossOriginBridge = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://attacker.example',
      },
      body: JSON.stringify({ action: 'start' }),
    }),
  );
  assert.ok(crossOriginBridge);
  assert.equal(crossOriginBridge.status, 403);

  const crossOriginApprove = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/authorize', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://attacker.example',
      },
      body: JSON.stringify({ approved: true }),
    }),
  );
  assert.ok(crossOriginApprove);
  assert.equal(crossOriginApprove.status, 403);
});

test('HttpOnly bridge cookie preserves sessionId across page reloads and Cloudflare DO cold restarts', async () => {
  resetOAuthStoreForTests();
  resetBridgeStoreForTests();

  const persistedSessions = new Map<string, SerializedBridgeSession>();
  const attachBridgeSql = () => {
    setBridgePersistenceAdapter({
      saveSession: (s) => void persistedSessions.set(s.sessionId, s),
      deleteSession: (sessionId) => void persistedSessions.delete(sessionId),
    });
  };
  attachBridgeSql();

  // 1. Initial visit auto-starts bridge and sets HttpOnly cookie
  const firstStart = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ action: 'start', projectName: 'Reload Test' }),
    }),
  );
  assert.ok(firstStart);
  assert.equal(firstStart.status, 200);
  const setCookie = firstStart.headers.get('set-cookie') || '';
  assert.match(setCookie, /esp32_mcp_bridge=mcp_/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  const cookiePair = setCookie.split(';')[0];

  const firstBody = (await firstStart.json()) as {
    ok: boolean;
    sessionId: string;
    sessionToken: string;
    reused?: boolean;
  };
  assert.equal(firstBody.ok, true);
  assert.equal(persistedSessions.size, 1);

  // 2. Simulate Cloudflare Durable Object cold restart + page reload with cookie
  resetBridgeStoreForTests();
  hydrateBridgeSessions([...persistedSessions.values()]);
  attachBridgeSql();

  const statusRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge?action=status', {
      method: 'GET',
      headers: { cookie: cookiePair },
    }),
  );
  assert.ok(statusRes);
  assert.equal(statusRes.status, 200);
  const statusBody = (await statusRes.json()) as {
    ok: boolean;
    active: boolean;
    sessionId: string;
    sessionToken: string;
  };
  assert.equal(statusBody.active, true);
  assert.equal(statusBody.sessionId, firstBody.sessionId);
  assert.equal(statusBody.sessionToken, firstBody.sessionToken);

  const reloadStart = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: cookiePair },
      body: JSON.stringify({ action: 'start' }),
    }),
  );
  assert.ok(reloadStart);
  assert.equal(reloadStart.status, 200);
  const reloadBody = (await reloadStart.json()) as {
    ok: boolean;
    sessionId: string;
    sessionToken: string;
    resumed?: boolean;
  };
  assert.equal(reloadBody.sessionId, firstBody.sessionId);
  assert.equal(reloadBody.sessionToken, firstBody.sessionToken);
  assert.equal(reloadBody.resumed, true);

  // 3. Explicit Stop Bridge clears session + expires HttpOnly cookie
  const stopRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'DELETE',
      headers: { origin: ORIGIN, cookie: cookiePair },
    }),
  );
  assert.ok(stopRes);
  assert.equal(stopRes.status, 200);
  const clearedCookie = stopRes.headers.get('set-cookie') || '';
  assert.match(clearedCookie, /esp32_mcp_bridge=;/);
  assert.match(clearedCookie, /Max-Age=0/i);
  assert.equal(persistedSessions.size, 0);
});

test('OAuth consent auto-binds Gemini Web to browser bridge cookie and capture_3d_viewport serves hosted PNG URL', async () => {
  resetOAuthStoreForTests();
  resetBridgeStoreForTests();

  const persistedCaptures = new Map<string, StoredViewportCapture>();
  const attachCaptureSql = () => {
    setCapturePersistenceAdapter({
      saveCapture: (c) => void persistedCaptures.set(c.captureId, c),
      getCapture: (captureId) => persistedCaptures.get(captureId) ?? null,
      deleteCapture: (captureId) => void persistedCaptures.delete(captureId),
    });
  };
  attachCaptureSql();

  assert.equal(isMcpWorkerRoute('/api/mcp/captures/cap_0123456789abcdef0123456789abcdef.png'), true);

  // 1. Register OAuth client
  const regRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Gemini Web AutoBind',
        redirect_uris: [GEMINI_REDIRECT],
        token_endpoint_auth_method: 'client_secret_post',
      }),
    }),
  );
  assert.ok(regRes);
  assert.equal(regRes.status, 201);
  const reg = (await regRes.json()) as { client_id: string; client_secret: string };

  // 2. Approve OAuth consent WITHOUT any existing cookie or bridge_token -> pre-creates bridge & sets cookie
  const codeVerifier = 'esp32_autobind_pkce_verifier_secret_value_0123456789abcdef';
  const codeChallenge = sha256Base64Url(codeVerifier);
  const approveRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        approved: true,
        client_id: reg.client_id,
        redirect_uri: GEMINI_REDIRECT,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        state: 'auto1',
      }),
    }),
  );
  assert.ok(approveRes);
  assert.equal(approveRes.status, 200);
  const autoCookieHeader = approveRes.headers.get('set-cookie') || '';
  assert.match(autoCookieHeader, /esp32_mcp_bridge=mcp_/);
  const browserCookie = autoCookieHeader.split(';')[0];

  const approveJson = (await approveRes.json()) as {
    ok: boolean;
    redirectTo: string;
    autoBound: boolean;
  };
  assert.equal(approveJson.autoBound, true);
  const authCode = new URL(approveJson.redirectTo).searchParams.get('code') || '';

  // 3. Exchange auth code for Bearer token (already bound to the pre-created bridge session!)
  const tokenRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: authCode,
        client_id: reg.client_id,
        client_secret: reg.client_secret,
        redirect_uri: GEMINI_REDIRECT,
        code_verifier: codeVerifier,
      }).toString(),
    }),
  );
  assert.ok(tokenRes);
  assert.equal(tokenRes.status, 200);
  const tokens = (await tokenRes.json()) as { access_token: string };

  // 4. Browser opens ESP32 Studio in the same browser -> auto-resumes the exact pre-bound session via cookie
  const studioStart = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: browserCookie },
      body: JSON.stringify({ action: 'start' }),
    }),
  );
  assert.ok(studioStart);
  assert.equal(studioStart.status, 200);
  const studioData = (await studioStart.json()) as {
    ok: boolean;
    sessionId: string;
    sessionToken: string;
    resumed?: boolean;
  };
  assert.equal(studioData.resumed, true);

  // 5. Gemini Web calls studio_execute capture_3d_viewport DIRECTLY (NO attach_studio_session needed!)
  // Minimal valid 1x1 transparent PNG
  const pngBase64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const pngDataUrl = `data:image/png;base64,${pngBase64}`;

  const pollPromise = handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge?waitMs=2000', {
      method: 'GET',
      headers: { authorization: `Bearer ${studioData.sessionToken}` },
    }),
  );

  const captureCallPromise = handleMcpWorkerRequest(
    makeRequest('/api/mcp/gemini', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 10,
        method: 'tools/call',
        params: {
          name: 'studio_execute',
          arguments: {
            actions: [{ action: 'capture_3d_viewport', cameraPreset: 'iso' }],
          },
        },
      }),
    }),
  );

  const pollRes = await pollPromise;
  assert.ok(pollRes);
  const pollPayload = (await pollRes.json()) as {
    command: { commandId: string; toolName: string } | null;
  };
  assert.ok(pollPayload.command);
  assert.equal(pollPayload.command.toolName, 'studio_execute');

  await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        authorization: `Bearer ${studioData.sessionToken}`,
      },
      body: JSON.stringify({
        action: 'result',
        commandId: pollPayload.command.commandId,
        result: {
          ok: true,
          toolName: 'studio_execute',
          mutated: false,
          summary: 'Executed 1 action(s) (1/1 succeeded)',
          data: {
            totalSteps: 1,
            succeededSteps: 1,
            steps: [{ step: 1, action: 'capture_3d_viewport', ok: true, mutated: false }],
            cameraPreset: 'iso',
            imageDataUrl: pngDataUrl,
            approxBytes: 68,
          },
        },
      }),
    }),
  );

  const captureRpcRes = await captureCallPromise;
  assert.ok(captureRpcRes);
  assert.equal(captureRpcRes.status, 200);
  const captureRpc = (await captureRpcRes.json()) as {
    result: {
      isError: boolean;
      content: Array<{ type: string; text?: string; mimeType?: string; data?: string }>;
    };
  };
  assert.equal(captureRpc.result.isError, false);
  const textBlock = captureRpc.result.content.find((c) => c.type === 'text');
  const imageBlock = captureRpc.result.content.find((c) => c.type === 'image');
  assert.ok(textBlock?.text);
  assert.ok(imageBlock);
  assert.equal(imageBlock.mimeType, 'image/png');
  assert.equal(imageBlock.data, pngBase64);

  const parsedText = JSON.parse(textBlock.text) as {
    data: {
      captureId: string;
      imageUrl: string;
      markdownImage: string;
      imageDataUrl?: string;
    };
  };
  assert.equal(parsedText.data.imageDataUrl, undefined);
  assert.match(parsedText.data.captureId, /^cap_[0-9a-f]{32}$/);
  assert.equal(
    parsedText.data.imageUrl,
    `${ORIGIN}/api/mcp/captures/${parsedText.data.captureId}.png`,
  );
  assert.match(parsedText.data.markdownImage, /^!\[ESP32 Studio 3D Viewport\]\(https:\/\//);

  // 6. Simulate DO restart (clear in-memory capture map) -> GET /api/mcp/captures/:id.png still serves PNG via SQLite adapter
  resetBridgeStoreForTests();
  attachCaptureSql();

  const imgPath = new URL(parsedText.data.imageUrl).pathname;
  const imgRes = await handleMcpWorkerRequest(makeRequest(imgPath, { method: 'GET' }));
  assert.ok(imgRes);
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/png');
  assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');
  const imgBytes = new Uint8Array(await imgRes.arrayBuffer());
  assert.deepEqual(imgBytes, new Uint8Array(Buffer.from(pngBase64, 'base64')));

  // Invalid / traversal capture IDs must return 404
  const badCapture = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/captures/..%2Fsecret.png', { method: 'GET' }),
  );
  assert.ok(badCapture);
  assert.equal(badCapture.status, 404);
});

async function createSignedFirebaseTestToken(
  privateKey: webcrypto.CryptoKey,
  kid: string,
  uid: string,
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const projectId = 'gen-lang-client-0188073913';
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }),
    'utf8',
  ).toString('base64url');
  const payloadB64 = Buffer.from(
    JSON.stringify({
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: uid,
      exp: nowSec + 3600,
      iat: nowSec - 30,
      auth_time: nowSec - 30,
      email: 'studio-owner@example.com',
      email_verified: true,
    }),
    'utf8',
  ).toString('base64url');
  const sigBuf = await webcrypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  );
  return `${headerB64}.${payloadB64}.${Buffer.from(sigBuf).toString('base64url')}`;
}

test('Permanent Studio Key + Auto-Register latest tab + Key Rotation + Signed-In OAuth multi-tab switching', async () => {
  resetOAuthStoreForTests();
  resetBridgeStoreForTests();

  const keyPair = await webcrypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const pubJwk = (await webcrypto.subtle.exportKey('jwk', keyPair.publicKey)) as Record<
    string,
    unknown
  >;
  pubJwk.kid = 'studio_worker_kid';
  pubJwk.alg = 'RS256';
  pubJwk.use = 'sig';

  const g = globalThis as unknown as Record<string, unknown>;
  g.__esp32StudioFirebaseJwksCache__ = {
    keys: [pubJwk],
    expiresAtMs: Date.now() + 60_000,
  };

  try {
    const uid = 'uid_permanent_worker_1';
    const firebaseIdToken = await createSignedFirebaseTestToken(
      keyPair.privateKey,
      'studio_worker_kid',
      uid,
    );

    // 1. Unauthenticated /api/mcp/studio-key returns 401
    const unauthKeyRes = await handleMcpWorkerRequest(makeRequest('/api/mcp/studio-key'));
    assert.ok(unauthKeyRes);
    assert.equal(unauthKeyRes.status, 401);

    // 2. Authenticated GET /api/mcp/studio-key mints deterministic Permanent Studio Key (keyEpoch: 1)
    const getKeyRes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/studio-key', {
        method: 'GET',
        headers: { authorization: `Bearer ${firebaseIdToken}` },
      }),
    );
    assert.ok(getKeyRes);
    assert.equal(getKeyRes.status, 200);
    const keyPayload = (await getKeyRes.json()) as {
      ok: boolean;
      key: string;
      keyEpoch: number;
      uid: string;
    };
    assert.equal(keyPayload.ok, true);
    assert.equal(keyPayload.uid, uid);
    assert.equal(keyPayload.keyEpoch, 1);
    assert.ok(keyPayload.key.startsWith('esp32k_'));
    const permanentKey = keyPayload.key;

    // 3. Tab A starts bridge with Firebase ID Token -> auto-registers Tab A for uid
    const tabARes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          action: 'start',
          projectName: 'Tab A Rig',
          firebaseIdToken,
        }),
      }),
    );
    assert.ok(tabARes);
    assert.equal(tabARes.status, 200);
    const tabA = (await tabARes.json()) as { sessionId: string; sessionToken: string };

    // 4. Send studio_inspect via /mcp?key=<PERMANENT_KEY> -> routes to Tab A
    const pollAPromise = handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge?waitMs=2000', {
        method: 'GET',
        headers: { authorization: `Bearer ${tabA.sessionToken}` },
      }),
    );
    const callAPromise = handleMcpWorkerRequest(
      makeRequest(`/mcp?key=${encodeURIComponent(permanentKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
        }),
      }),
    );
    const pollA = (await (await pollAPromise)!.json()) as {
      command: { commandId: string; toolName: string } | null;
    };
    assert.ok(pollA.command);
    assert.equal(pollA.command.toolName, 'studio_inspect');
    await handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          authorization: `Bearer ${tabA.sessionToken}`,
        },
        body: JSON.stringify({
          action: 'result',
          commandId: pollA.command.commandId,
          result: {
            ok: true,
            toolName: 'studio_inspect',
            mutated: false,
            summary: 'From Tab A',
            data: { workspace: { projectName: 'Tab A Rig' } },
          },
        }),
      }),
    );
    const resA = (await (await callAPromise)!.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    assert.equal(resA.result.isError, false);
    assert.match(resA.result.content[0].text, /From Tab A/);

    // 5. Register signed-in OAuth client + approve with firebase_id_token (ownerUid bound!)
    const regRes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Gemini Signed-In',
          redirect_uris: [GEMINI_REDIRECT],
          token_endpoint_auth_method: 'client_secret_post',
        }),
      }),
    );
    const reg = (await regRes!.json()) as { client_id: string; client_secret: string };
    const verifier = 'signed_in_oauth_verifier_secret_string_0123456789';
    const challenge = sha256Base64Url(verifier);
    const authRes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/oauth/authorize', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          approved: true,
          client_id: reg.client_id,
          redirect_uri: GEMINI_REDIRECT,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          firebase_id_token: firebaseIdToken,
        }),
      }),
    );
    const authJson = (await authRes!.json()) as { redirectTo: string; ownerUid: string | null };
    assert.equal(authJson.ownerUid, uid);
    const code = new URL(authJson.redirectTo).searchParams.get('code') || '';
    const tokRes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: reg.client_id,
          client_secret: reg.client_secret,
          redirect_uri: GEMINI_REDIRECT,
          code_verifier: verifier,
        }).toString(),
      }),
    );
    const oauthTokens = (await tokRes!.json()) as { access_token: string };

    // 6. Tab B opens/refreshes with forceNew: true & same Firebase ID Token -> auto-switches BOTH Permanent Key AND signed-in OAuth to Tab B!
    const tabBRes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({
          action: 'start',
          projectName: 'Tab B Refreshed',
          forceNew: true,
          firebaseIdToken,
        }),
      }),
    );
    const tabB = (await tabBRes!.json()) as { sessionId: string; sessionToken: string };
    assert.notEqual(tabB.sessionId, tabA.sessionId);

    // 6a. Same Permanent Key via Bearer header on /api/mcp/gemini now hits Tab B automatically
    const pollB1Promise = handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge?waitMs=2000', {
        method: 'GET',
        headers: { authorization: `Bearer ${tabB.sessionToken}` },
      }),
    );
    const callB1Promise = handleMcpWorkerRequest(
      makeRequest('/api/mcp/gemini', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${permanentKey}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
        }),
      }),
    );
    const pollB1 = (await (await pollB1Promise)!.json()) as {
      command: { commandId: string } | null;
    };
    assert.ok(pollB1.command);
    await handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          authorization: `Bearer ${tabB.sessionToken}`,
        },
        body: JSON.stringify({
          action: 'result',
          commandId: pollB1.command.commandId,
          result: {
            ok: true,
            toolName: 'studio_inspect',
            mutated: false,
            summary: 'From Tab B via Permanent Key',
            data: {},
          },
        }),
      }),
    );
    const resB1 = (await (await callB1Promise)!.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    assert.equal(resB1.result.isError, false);
    assert.match(resB1.result.content[0].text, /From Tab B via Permanent Key/);

    // 6b. Signed-in OAuth token ALSO follows Tab B automatically without re-auth!
    const pollB2Promise = handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge?waitMs=2000', {
        method: 'GET',
        headers: { authorization: `Bearer ${tabB.sessionToken}` },
      }),
    );
    const callB2Promise = handleMcpWorkerRequest(
      makeRequest('/api/mcp/gemini', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${oauthTokens.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
        }),
      }),
    );
    const pollB2 = (await (await pollB2Promise)!.json()) as {
      command: { commandId: string } | null;
    };
    assert.ok(pollB2.command);
    await handleMcpWorkerRequest(
      makeRequest('/api/mcp/bridge', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          authorization: `Bearer ${tabB.sessionToken}`,
        },
        body: JSON.stringify({
          action: 'result',
          commandId: pollB2.command.commandId,
          result: {
            ok: true,
            toolName: 'studio_inspect',
            mutated: false,
            summary: 'From Tab B via Signed-In OAuth',
            data: {},
          },
        }),
      }),
    );
    const resB2 = (await (await callB2Promise)!.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    assert.equal(resB2.result.isError, false);
    assert.match(resB2.result.content[0].text, /From Tab B via Signed-In OAuth/);

    // 7. Rotate Permanent Studio Key -> old key fails cleanly, new key routes to Tab B immediately
    const rotateRes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/studio-key', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          authorization: `Bearer ${firebaseIdToken}`,
        },
        body: JSON.stringify({ action: 'rotate' }),
      }),
    );
    const rotated = (await rotateRes!.json()) as { key: string; keyEpoch: number; rotated: boolean };
    assert.equal(rotated.rotated, true);
    assert.equal(rotated.keyEpoch, 2);
    assert.notEqual(rotated.key, permanentKey);

    // Old key on /api/mcp/gemini now returns HTTP 401
    const oldGeminiRes = await handleMcpWorkerRequest(
      makeRequest('/api/mcp/gemini', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${permanentKey}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
        }),
      }),
    );
    assert.equal(oldGeminiRes!.status, 401);

    // Old key on /mcp returns clear JSON-RPC isError message
    const oldCoreRes = await handleMcpWorkerRequest(
      makeRequest(`/mcp?key=${encodeURIComponent(permanentKey)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
        }),
      }),
    );
    const oldCoreJson = (await oldCoreRes!.json()) as {
      result: { isError: boolean; content: Array<{ text: string }> };
    };
    assert.equal(oldCoreJson.result.isError, true);
    assert.match(oldCoreJson.result.content[0].text, /Invalid or rotated Permanent Studio Key/);
  } finally {
    delete g.__esp32StudioFirebaseJwksCache__;
  }
});

