import { NextResponse } from 'next/server';
import {
  buildProtectedResourceMetadata,
  getPublicOriginFromRequest,
} from '@/lib/mcpOAuthStore';

export const runtime = 'nodejs';

export async function GET(
  request: Request,
  context: { params: Promise<{ resourcePath?: string[] }> },
) {
  const origin = getPublicOriginFromRequest(request);
  const { resourcePath } = await context.params;
  const joined =
    Array.isArray(resourcePath) && resourcePath.length > 0
      ? `/${resourcePath.join('/')}`
      : '/api/mcp';
  const safePath = joined === '/api/mcp/gemini' || joined === '/api/mcp' ? joined : '/api/mcp';

  return NextResponse.json(buildProtectedResourceMetadata(origin, safePath), {
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
