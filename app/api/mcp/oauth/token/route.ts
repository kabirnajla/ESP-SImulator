import { NextResponse } from 'next/server';
import {
  exchangeAuthorizationCode,
  exchangeRefreshToken,
} from '@/lib/mcpOAuthStore';

export const runtime = 'nodejs';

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

export async function POST(request: Request) {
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
      return NextResponse.json(
        { error: exchanged.errorCode, error_description: exchanged.error },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return NextResponse.json(
      {
        access_token: exchanged.accessToken,
        token_type: 'Bearer',
        expires_in: exchanged.expiresIn,
        refresh_token: exchanged.refreshToken,
        scope: exchanged.scope,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
          Pragma: 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        },
      },
    );
  }

  if (grantType === 'refresh_token') {
    const refreshed = exchangeRefreshToken({
      refreshToken: body.refresh_token || '',
      clientId: clientId || null,
      clientSecret,
    });
    if (!refreshed.ok) {
      return NextResponse.json(
        { error: refreshed.errorCode, error_description: refreshed.error },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    return NextResponse.json(
      {
        access_token: refreshed.accessToken,
        token_type: 'Bearer',
        expires_in: refreshed.expiresIn,
        refresh_token: refreshed.refreshToken,
        scope: refreshed.scope,
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store',
          Pragma: 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        },
      },
    );
  }

  return NextResponse.json(
    {
      error: 'unsupported_grant_type',
      error_description: 'Supported grant_types: authorization_code, refresh_token',
    },
    { status: 400, headers: { 'Cache-Control': 'no-store' } },
  );
}
