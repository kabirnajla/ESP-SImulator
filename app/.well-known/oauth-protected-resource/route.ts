import { NextResponse } from 'next/server';
import {
  buildProtectedResourceMetadata,
  getPublicOriginFromRequest,
} from '@/lib/mcpOAuthStore';

export const runtime = 'nodejs';

export async function GET(request: Request) {
  const origin = getPublicOriginFromRequest(request);
  return NextResponse.json(buildProtectedResourceMetadata(origin, '/api/mcp'), {
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
