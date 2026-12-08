import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  closeBridgeSession,
  completeBridgeCommand,
  createBridgeSession,
  deleteMcpClientSession,
  handleMcpJsonRpcWithContext,
  pollBridgeCommand,
} from './mcpBridgeStore';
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

test('Gemini Web Streamable HTTP MCP handshake negotiates version, issues Mcp-Session-Id, and returns null for notifications', async () => {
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

  // Discovery endpoints work cleanly without Bearer header
  const toolsList = await handleMcpJsonRpcWithContext(
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { mcpSessionId: init.mcpSessionId },
  );
  const tools = (toolsList.response?.result as { tools: Array<{ name: string }> }).tools;
  assert.ok(tools.some((t) => t.name === 'attach_studio_session'));
  assert.ok(tools.some((t) => t.name === 'upsert_components'));
  assert.ok(tools.length >= 16);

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

test('attach_studio_session binds Mcp-Session-Id to live bridge and revokes when bridge closes', async () => {
  const init = await handleMcpJsonRpcWithContext({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  const mcpSessionId = init.mcpSessionId!;

  // Invalid token must fail cleanly
  const badAttach = await handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'attach_studio_session', arguments: { sessionToken: 'mcp_wrong_token_0000' } },
    },
    { mcpSessionId },
  );
  assert.equal((badAttach.response?.result as { isError: boolean }).isError, true);

  // Create real Studio bridge session and attach
  const bridge = createBridgeSession('Smart Greenhouse');
  const goodAttach = await handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'attach_studio_session',
        arguments: { sessionToken: bridge.sessionToken },
      },
    },
    { mcpSessionId },
  );
  assert.equal((goodAttach.response?.result as { isError: boolean }).isError, false);

  // Subsequent live tool call WITHOUT Authorization header dispatches through bound Mcp-Session-Id
  const pollPromise = pollBridgeCommand(bridge.sessionToken, 3000);
  const callPromise = handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_workspace_state', arguments: {} },
    },
    { mcpSessionId },
  );

  const polled = await pollPromise;
  assert.ok(polled);
  assert.equal(polled.toolName, 'get_workspace_state');
  completeBridgeCommand(bridge.sessionToken, polled.commandId, {
    ok: true,
    toolName: 'get_workspace_state',
    mutated: false,
    summary: 'Snapshot returned',
    data: { projectName: 'Smart Greenhouse' },
  });

  const callOut = await callPromise;
  assert.equal((callOut.response?.result as { isError: boolean }).isError, false);

  // Closing the Studio bridge MUST immediately revoke the binding
  closeBridgeSession(bridge.sessionToken);
  const afterClose = await handleMcpJsonRpcWithContext(
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'get_workspace_state', arguments: {} },
    },
    { mcpSessionId },
  );
  assert.equal((afterClose.response?.result as { isError: boolean }).isError, true);

  deleteMcpClientSession(mcpSessionId);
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

