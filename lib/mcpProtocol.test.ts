import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import {
  closeBridgeSession,
  completeBridgeCommand,
  createBridgeSession,
  deleteMcpClientSession,
  getOrCreateStudioKeyForUser,
  handleMcpJsonRpcWithContext,
  pollBridgeCommand,
  resetBridgeStoreForTests,
  rotateStudioKeyForUser,
  setActiveBridgeForUser,
  verifyPermanentStudioKey,
} from './mcpBridgeStore';
import { verifyFirebaseIdToken, type FirebaseJwk } from './firebaseAuthVerify';
import {
  authenticateOAuthAccessToken,
  buildAuthorizationServerMetadata,
  buildProtectedResourceMetadata,
  exchangeAuthorizationCode,
  exchangeRefreshToken,
  isAllowedOAuthRedirectUri,
  issueAuthorizationCode,
  registerOAuthClient,
} from './mcpOAuthStore';

async function signTestFirebaseJwt(params: {
  privateKey: webcrypto.CryptoKey;
  kid: string;
  aud: string;
  iss: string;
  sub: string;
  exp: number;
  iat: number;
}): Promise<string> {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: 'RS256', kid: params.kid, typ: 'JWT' }),
    'utf8',
  ).toString('base64url');
  const payloadB64 = Buffer.from(
    JSON.stringify({
      aud: params.aud,
      iss: params.iss,
      sub: params.sub,
      exp: params.exp,
      iat: params.iat,
      auth_time: params.iat,
      email: 'maker@example.com',
      email_verified: true,
    }),
    'utf8',
  ).toString('base64url');
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const sigBuf = await webcrypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    params.privateKey,
    signingInput,
  );
  const sigB64 = Buffer.from(sigBuf).toString('base64url');
  return `${headerB64}.${payloadB64}.${sigB64}`;
}

test('Gemini Web Streamable HTTP MCP handshake negotiates version, exposes 2 gateway tools, and reads resources', async () => {
  const init = await handleMcpJsonRpcWithContext({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'gemini-web', version: '1.0' },
      capabilities: {},
    },
  });

  assert.ok(init.mcpSessionId?.startsWith('mcpsess_'), 'must issue cryptographic Mcp-Session-Id');
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.equal(init.response?.id, 1);
  const initResult = init.response?.result as {
    protocolVersion: string;
    capabilities: { tools: unknown; resources: unknown; prompts: unknown };
  };
  assert.equal(initResult.protocolVersion, '2025-06-18');
  assert.ok(initResult.capabilities.tools);
  assert.ok(initResult.capabilities.resources);
  assert.ok(initResult.capabilities.prompts);

  // Notification without `id` MUST yield response: null so route returns HTTP 202 Accepted
  const notif = await handleMcpJsonRpcWithContext(
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { mcpSessionId: init.mcpSessionId },
  );
  assert.equal(notif.response, null);
  assert.equal(notif.isNotification, true);

  // Discovery endpoints expose strictly 2 gateway tools (studio_inspect, studio_execute)
  const toolsList = await handleMcpJsonRpcWithContext(
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { mcpSessionId: init.mcpSessionId },
  );
  const tools = (toolsList.response?.result as { tools: Array<{ name: string }> }).tools;
  assert.equal(tools.length, 2);
  assert.deepEqual(tools.map((t) => t.name).sort(), ['studio_execute', 'studio_inspect']);

  // Catalog resource reads via unified studio_inspect
  const catalogRead = await handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 20,
      method: 'resources/read',
      params: { uri: 'esp32studio://catalog/hardware' },
    },
    { mcpSessionId: init.mcpSessionId },
  );
  const contents = (
    catalogRead.response?.result as { contents: Array<{ uri: string; text: string }> }
  ).contents;
  assert.equal(contents.length, 1);
  assert.match(contents[0].text, /"items"/);

  const promptsList = await handleMcpJsonRpcWithContext(
    { jsonrpc: '2.0', id: 3, method: 'prompts/list' },
    { mcpSessionId: init.mcpSessionId },
  );
  assert.ok(Array.isArray((promptsList.response?.result as { prompts: unknown[] }).prompts));

  const tmplList = await handleMcpJsonRpcWithContext(
    { jsonrpc: '2.0', id: 4, method: 'resources/templates/list' },
    { mcpSessionId: init.mcpSessionId },
  );
  assert.ok(
    Array.isArray(
      (tmplList.response?.result as { resourceTemplates: unknown[] }).resourceTemplates,
    ),
  );

  assert.equal(deleteMcpClientSession(init.mcpSessionId), true);
});

test('Permanent Studio Key authenticates statelessly, tracks active user tab, and immediately revokes old key on rotation', async () => {
  resetBridgeStoreForTests();
  const uid = 'firebase_user_abc_123';

  const issued1 = getOrCreateStudioKeyForUser(uid);
  assert.ok(issued1.key.startsWith('esp32k_'));
  assert.equal(issued1.keyEpoch, 1);
  assert.deepEqual(verifyPermanentStudioKey(issued1.key), { uid, keyEpoch: 1 });

  // Open Tab A for user
  const tabA = createBridgeSession('Tab A', uid);
  setActiveBridgeForUser(uid, tabA.sessionId);

  const pollPromise = pollBridgeCommand(tabA.sessionToken, 2000);
  const callPromise = handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
    },
    { sessionToken: issued1.key },
  );

  const polled = await pollPromise;
  assert.ok(polled);
  assert.equal(polled.toolName, 'studio_inspect');
  completeBridgeCommand(tabA.sessionToken, polled.commandId, {
    ok: true,
    toolName: 'studio_inspect',
    mutated: false,
    summary: 'Tab A inspected',
    data: { workspace: { projectName: 'Tab A' } },
  });

  const callOut = await callPromise;
  assert.equal((callOut.response?.result as { isError: boolean }).isError, false);

  // Rotate key -> old key is IMMEDIATELY invalid even while Tab A is open
  const issued2 = rotateStudioKeyForUser(uid);
  assert.equal(issued2.keyEpoch, 2);
  assert.notEqual(issued2.key, issued1.key);
  assert.equal(verifyPermanentStudioKey(issued1.key), null);
  assert.deepEqual(verifyPermanentStudioKey(issued2.key), { uid, keyEpoch: 2 });

  const oldKeyAttempt = await handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
    },
    { sessionToken: issued1.key },
  );
  assert.equal((oldKeyAttempt.response?.result as { isError: boolean }).isError, true);

  // Closing the active bridge causes clean disconnected-tab error for permanent key
  closeBridgeSession(tabA.sessionToken);
  const afterClose = await handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'studio_inspect', arguments: { include: ['workspace'] } },
    },
    { sessionToken: issued2.key },
  );
  assert.equal((afterClose.response?.result as { isError: boolean }).isError, true);
});

test('verifyFirebaseIdToken validates RS256 signature, issuer, audience, and expiration cleanly', async () => {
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
  const pubJwk = (await webcrypto.subtle.exportKey('jwk', keyPair.publicKey)) as FirebaseJwk;
  pubJwk.kid = 'test_kid_1';
  pubJwk.alg = 'RS256';
  pubJwk.use = 'sig';

  const nowSec = 1_800_000_000;
  const projectId = 'gen-lang-client-0188073913';
  const jwksFetcher = async () => [pubJwk];

  const validJwt = await signTestFirebaseJwt({
    privateKey: keyPair.privateKey,
    kid: 'test_kid_1',
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'uid_verified_99',
    exp: nowSec + 3600,
    iat: nowSec - 60,
  });

  const verified = await verifyFirebaseIdToken(validJwt, { projectId, nowSec, jwksFetcher });
  assert.deepEqual(verified, {
    uid: 'uid_verified_99',
    email: 'maker@example.com',
    emailVerified: true,
  });

  // Expired token rejected
  const expiredJwt = await signTestFirebaseJwt({
    privateKey: keyPair.privateKey,
    kid: 'test_kid_1',
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'uid_verified_99',
    exp: nowSec - 120,
    iat: nowSec - 3600,
  });
  assert.equal(await verifyFirebaseIdToken(expiredJwt, { projectId, nowSec, jwksFetcher }), null);

  // Wrong audience rejected
  const wrongAudJwt = await signTestFirebaseJwt({
    privateKey: keyPair.privateKey,
    kid: 'test_kid_1',
    aud: 'wrong-project',
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'uid_verified_99',
    exp: nowSec + 3600,
    iat: nowSec - 60,
  });
  assert.equal(await verifyFirebaseIdToken(wrongAudJwt, { projectId, nowSec, jwksFetcher }), null);

  // Tampered payload rejected
  const parts = validJwt.split('.');
  const tamperedJwt = `${parts[0]}.${parts[1]}A.${parts[2]}`;
  assert.equal(await verifyFirebaseIdToken(tamperedJwt, { projectId, nowSec, jwksFetcher }), null);
});

test('Gemini Web OAuth 2.1 enforces redirect allowlist, DCR, PKCE S256, single-use codes, and refresh rotation', async () => {
  const geminiRedirect =
    'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-6fcb9ff3e69a55451ce22e45';
  assert.equal(isAllowedOAuthRedirectUri(geminiRedirect), true);
  assert.equal(isAllowedOAuthRedirectUri('https://evil.example/steal'), false);
  assert.equal(isAllowedOAuthRedirectUri('javascript:alert(1)'), false);

  const prm = buildProtectedResourceMetadata('https://esp32.example.run.app', '/api/mcp/gemini');
  assert.equal(prm.resource, 'https://esp32.example.run.app/api/mcp/gemini');
  assert.deepEqual(prm.authorization_servers, ['https://esp32.example.run.app']);

  const asm = buildAuthorizationServerMetadata('https://esp32.example.run.app');
  assert.equal(asm.authorization_response_iss_parameter_supported, true);
  assert.deepEqual(asm.code_challenge_methods_supported, ['S256']);

  // Register client with Gemini redirect URI
  const reg = registerOAuthClient({
    clientName: 'Gemini Web',
    redirectUris: [geminiRedirect],
    tokenEndpointAuthMethod: 'client_secret_post',
  });
  assert.equal(reg.ok, true);
  if (!reg.ok) return;
  assert.ok(reg.clientId.startsWith('esp32mcp_'));
  assert.ok(reg.clientSecret?.startsWith('esp32sec_'));

  // PKCE S256 verifier & challenge
  const verifier = 'gemini_pkce_verifier_secret_string_with_sufficient_entropy_123456';
  const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');

  const issued = issueAuthorizationCode({
    clientId: reg.clientId,
    redirectUri: geminiRedirect,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    scope: 'mcp:tools',
  });
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  // Wrong PKCE verifier must fail AND consume single-use code
  const wrongPkce = exchangeAuthorizationCode({
    code: issued.code,
    clientId: reg.clientId,
    clientSecret: reg.clientSecret,
    redirectUri: geminiRedirect,
    codeVerifier: 'wrong_verifier_string_with_sufficient_length_0000000000',
  });
  assert.equal(wrongPkce.ok, false);

  // Issue fresh code & verify full token exchange + refresh rotation
  const issued2 = issueAuthorizationCode({
    clientId: reg.clientId,
    redirectUri: geminiRedirect,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    scope: 'mcp:tools',
  });
  assert.equal(issued2.ok, true);
  if (!issued2.ok) return;

  const exchanged = exchangeAuthorizationCode({
    code: issued2.code,
    clientId: reg.clientId,
    clientSecret: reg.clientSecret,
    redirectUri: geminiRedirect,
    codeVerifier: verifier,
  });
  assert.equal(exchanged.ok, true);
  if (!exchanged.ok) return;
  assert.ok(exchanged.accessToken.startsWith('mcpoa_'));
  assert.ok(exchanged.refreshToken.startsWith('mcprt_'));
  assert.ok(authenticateOAuthAccessToken(exchanged.accessToken));

  // Replay of same auth code must fail
  const replay = exchangeAuthorizationCode({
    code: issued2.code,
    clientId: reg.clientId,
    clientSecret: reg.clientSecret,
    redirectUri: geminiRedirect,
    codeVerifier: verifier,
  });
  assert.equal(replay.ok, false);

  // Refresh token rotates cleanly
  const refreshed = exchangeRefreshToken({
    refreshToken: exchanged.refreshToken,
    clientId: reg.clientId,
    clientSecret: reg.clientSecret,
  });
  assert.equal(refreshed.ok, true);
});

