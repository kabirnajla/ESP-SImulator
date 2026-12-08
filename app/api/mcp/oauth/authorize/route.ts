import { NextResponse } from 'next/server';
import { authenticateBridgeToken } from '@/lib/mcpBridgeStore';
import {
  getOAuthClient,
  getPublicOriginFromRequest,
  isAllowedOAuthRedirectUri,
  issueAuthorizationCode,
} from '@/lib/mcpOAuthStore';

export const runtime = 'nodejs';

function isSameOriginPost(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function GET(request: Request) {
  const origin = getPublicOriginFromRequest(request);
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
    return NextResponse.json(
      { error: 'invalid_client', error_description: 'Unknown OAuth client_id' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (!client.redirectUris.includes(redirectUri) || !isAllowedOAuthRedirectUri(redirectUri, origin)) {
    return NextResponse.json(
      { error: 'invalid_request', error_description: 'redirect_uri is not registered or not allowed' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (responseType !== 'code') {
    const errUrl = new URL(redirectUri);
    errUrl.searchParams.set('error', 'unsupported_response_type');
    if (state) errUrl.searchParams.set('state', state);
    errUrl.searchParams.set('iss', origin);
    return NextResponse.redirect(errUrl.toString(), { status: 302 });
  }

  if (codeChallengeMethod !== 'S256' || codeChallenge.length < 32) {
    const errUrl = new URL(redirectUri);
    errUrl.searchParams.set('error', 'invalid_request');
    errUrl.searchParams.set('error_description', 'PKCE S256 code_challenge is required');
    if (state) errUrl.searchParams.set('state', state);
    errUrl.searchParams.set('iss', origin);
    return NextResponse.redirect(errUrl.toString(), { status: 302 });
  }

  // Redirect user browser to interactive consent screen
  const consentUrl = new URL('/mcp-authorize', origin);
  consentUrl.searchParams.set('client_id', client.clientId);
  consentUrl.searchParams.set('client_name', client.clientName);
  consentUrl.searchParams.set('redirect_uri', redirectUri);
  consentUrl.searchParams.set('scope', scope);
  if (state) consentUrl.searchParams.set('state', state);
  consentUrl.searchParams.set('code_challenge', codeChallenge);
  consentUrl.searchParams.set('code_challenge_method', codeChallengeMethod);
  if (resource) consentUrl.searchParams.set('resource', resource);

  return NextResponse.redirect(consentUrl.toString(), { status: 302 });
}

export async function POST(request: Request) {
  if (!isSameOriginPost(request)) {
    return NextResponse.json(
      { ok: false, error: 'Cross-origin authorization submission blocked' },
      { status: 403 },
    );
  }

  const origin = getPublicOriginFromRequest(request);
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
  } | null;

  if (!body || typeof body !== 'object') {
    return NextResponse.json({ ok: false, error: 'Invalid request body' }, { status: 400 });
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

  const client = getOAuthClient(clientId);
  if (!client || !client.redirectUris.includes(redirectUri) || !isAllowedOAuthRedirectUri(redirectUri, origin)) {
    return NextResponse.json(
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
    return NextResponse.json({ ok: true, redirectTo: denyUrl.toString() });
  }

  let bridgeSessionId: string | null = null;
  if (bridgeToken) {
    const matched = authenticateBridgeToken(bridgeToken);
    if (!matched) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Studio Session Token ไม่ถูกต้องหรือหมดอายุ (สามารถเว้นว่างไว้ก่อนแล้วค่อยผูกทีหลังได้)',
        },
        { status: 400 },
      );
    }
    bridgeSessionId = matched.sessionId;
  }

  const issued = issueAuthorizationCode({
    clientId: client.clientId,
    redirectUri,
    codeChallenge,
    codeChallengeMethod,
    scope,
    resource,
    bridgeSessionId,
    serverOrigin: origin,
  });

  if (!issued.ok) {
    return NextResponse.json({ ok: false, error: issued.error }, { status: 400 });
  }

  const callbackUrl = new URL(redirectUri);
  callbackUrl.searchParams.set('code', issued.code);
  if (state) callbackUrl.searchParams.set('state', state);
  // RFC 9207 issuer identification parameter (checked by Gemini Web)
  callbackUrl.searchParams.set('iss', origin);

  return NextResponse.json(
    { ok: true, redirectTo: callbackUrl.toString() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
