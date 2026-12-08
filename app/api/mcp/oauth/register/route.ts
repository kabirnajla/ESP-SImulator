import { NextResponse } from 'next/server';
import {
  getPublicOriginFromRequest,
  registerOAuthClient,
} from '@/lib/mcpOAuthStore';

export const runtime = 'nodejs';

/**
 * RFC 7591 Dynamic Client Registration (DCR) endpoint for Gemini Web & remote MCP clients,
 * also used by the Studio MCP Drawer to generate manual Client ID & Client Secret credentials.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as {
      client_name?: unknown;
      redirect_uris?: unknown;
      token_endpoint_auth_method?: unknown;
      grant_types?: unknown;
      response_types?: unknown;
    } | null;

    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'invalid_client_metadata', error_description: 'Invalid JSON request body' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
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
      return NextResponse.json(
        { error: 'invalid_redirect_uri', error_description: result.error },
        { status: 400, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    return NextResponse.json(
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
      {
        status: 201,
        headers: {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      },
    );
  } catch (err) {
    return NextResponse.json(
      {
        error: 'server_error',
        error_description: err instanceof Error ? err.message : 'Client registration failed',
      },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
