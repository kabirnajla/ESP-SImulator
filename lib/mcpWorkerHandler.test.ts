import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  hydrateOAuthStore,
  resetOAuthStoreForTests,
  setOAuthPersistenceAdapter,
  type SerializedOAuthAccessToken,
  type SerializedOAuthClient,
  type SerializedOAuthRefreshToken,
} from './mcpOAuthStore';
import { handleMcpWorkerRequest, isMcpWorkerRoute } from './mcpWorkerHandler';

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
  assert.equal(isMcpWorkerRoute('/api/mcp'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/gemini'), true);
  assert.equal(isMcpWorkerRoute('/api/mcp/bridge'), true);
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

  // 9. Start live browser bridge + attach via Gemini Web + execute live tool round-trip
  const bridgeStartRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/bridge', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ action: 'start', projectName: 'Cloudflare Live Test' }),
    }),
  );
  assert.ok(bridgeStartRes);
  assert.equal(bridgeStartRes.status, 200);
  const bridgeStart = (await bridgeStartRes.json()) as {
    ok: boolean;
    sessionId: string;
    sessionToken: string;
  };
  assert.equal(bridgeStart.ok, true);
  assert.ok(bridgeStart.sessionToken.startsWith('mcp_'));

  const attachRes = await handleMcpWorkerRequest(
    makeRequest('/api/mcp/gemini', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${tokens.access_token}`,
        'mcp-session-id': mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'attach_studio_session',
          arguments: { sessionToken: bridgeStart.sessionToken },
        },
      }),
    }),
  );
  assert.ok(attachRes);
  assert.equal(attachRes.status, 200);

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
          name: 'get_workspace_state',
          arguments: {},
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
  assert.equal(pollData.command.toolName, 'get_workspace_state');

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
          toolName: 'get_workspace_state',
          mutated: false,
          summary: 'Cloudflare Live 3D State OK',
          data: { componentCount: 3 },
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
