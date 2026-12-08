import { NextResponse } from 'next/server';
import {
  DELETE as handleMcpDelete,
  GET as handleMcpGet,
  OPTIONS as handleMcpOptions,
  POST as handleMcpPost,
} from '@/app/api/mcp/route';
import { authenticateBridgeToken, MCP_PROTOCOL_VERSION } from '@/lib/mcpBridgeStore';
import {
  authenticateOAuthAccessToken,
  getPublicOriginFromRequest,
} from '@/lib/mcpOAuthStore';

export const runtime = 'nodejs';

function extractBearer(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim() || null;
  }
  return request.headers.get('x-mcp-session-token')?.trim() || null;
}

function isAuthorizedForGeminiMcp(request: Request): boolean {
  const token = extractBearer(request);
  if (!token) return false;
  return Boolean(authenticateOAuthAccessToken(token) || authenticateBridgeToken(token));
}

function buildUnauthorizedChallenge(request: Request): NextResponse {
  const origin = getPublicOriginFromRequest(request);
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource/api/mcp/gemini`;
  return NextResponse.json(
    {
      error: 'unauthorized',
      error_description: 'OAuth 2.1 Bearer token required for Gemini Web MCP endpoint',
    },
    {
      status: 401,
      headers: {
        'WWW-Authenticate': `Bearer realm="esp32-studio-mcp", resource_metadata="${metadataUrl}", scope="mcp:tools"`,
        'Cache-Control': 'no-store',
        'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
      },
    },
  );
}

export async function OPTIONS() {
  return handleMcpOptions();
}

export async function GET(request: Request) {
  if (!isAuthorizedForGeminiMcp(request)) {
    return buildUnauthorizedChallenge(request);
  }
  return handleMcpGet(request);
}

export async function POST(request: Request) {
  if (!isAuthorizedForGeminiMcp(request)) {
    return buildUnauthorizedChallenge(request);
  }
  return handleMcpPost(request);
}

export async function DELETE(request: Request) {
  if (!isAuthorizedForGeminiMcp(request)) {
    return buildUnauthorizedChallenge(request);
  }
  return handleMcpDelete(request);
}
