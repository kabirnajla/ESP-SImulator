import { NextResponse } from 'next/server';
import {
  authenticateBridgeToken,
  closeBridgeSession,
  completeBridgeCommand,
  createBridgeSession,
  pollBridgeCommand,
} from '@/lib/mcpBridgeStore';
import type { StudioCommandResult } from '@/lib/studioCommandBus';

export const runtime = 'nodejs';

function extractToken(request: Request): string | null {
  const auth = request.headers.get('authorization');
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim() || null;
  }
  return null;
}

function isSameOriginMutation(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (!host) return false;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host === host;
  } catch {
    return false;
  }
}

/**
 * Long-poll endpoint used by the live Studio browser tab to receive queued MCP commands.
 */
export async function GET(request: Request) {
  const token = extractToken(request);
  const sess = authenticateBridgeToken(token);
  if (!sess || !token) {
    return NextResponse.json(
      { ok: false, error: 'Unauthorized or expired MCP bridge session' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  const url = new URL(request.url);
  const waitMs = Math.max(500, Math.min(18000, Number(url.searchParams.get('waitMs') || 12000)));
  const command = await pollBridgeCommand(token, waitMs);

  return NextResponse.json(
    {
      ok: true,
      sessionId: sess.sessionId,
      command,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * POST /api/mcp/bridge
 *   - action: "start" -> creates a new ephemeral authenticated browser bridge session
 *   - action: "result" -> submits a command execution result back to waiting MCP caller
 */
export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json(
      { ok: false, error: 'Cross-origin bridge request blocked' },
      { status: 403 },
    );
  }

  const body = (await request.json().catch(() => null)) as
    | {
        action?: unknown;
        projectName?: unknown;
        commandId?: unknown;
        result?: unknown;
      }
    | null;

  if (!body || typeof body !== 'object') {
    return NextResponse.json({ ok: false, error: 'Invalid JSON payload' }, { status: 400 });
  }

  if (body.action === 'start') {
    const projectName =
      typeof body.projectName === 'string' ? body.projectName.slice(0, 120) : 'ESP32 Studio';
    const created = createBridgeSession(projectName);
    return NextResponse.json(
      {
        ok: true,
        ...created,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }

  if (body.action === 'result') {
    const token = extractToken(request);
    if (!token || !authenticateBridgeToken(token)) {
      return NextResponse.json({ ok: false, error: 'Unauthorized bridge token' }, { status: 401 });
    }
    const commandId = typeof body.commandId === 'string' ? body.commandId : '';
    const result = body.result as StudioCommandResult | undefined;
    if (!commandId || !result || typeof result !== 'object') {
      return NextResponse.json({ ok: false, error: 'Missing commandId or result' }, { status: 400 });
    }
    const completed = completeBridgeCommand(token, commandId, result);
    return NextResponse.json(
      { ok: completed },
      { status: completed ? 200 : 404, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  return NextResponse.json({ ok: false, error: 'Unsupported bridge action' }, { status: 400 });
}

export async function DELETE(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json(
      { ok: false, error: 'Cross-origin bridge request blocked' },
      { status: 403 },
    );
  }
  const token = extractToken(request);
  if (!token) {
    return NextResponse.json({ ok: false, error: 'Missing Authorization token' }, { status: 401 });
  }
  const closed = closeBridgeSession(token);
  return NextResponse.json({ ok: closed }, { headers: { 'Cache-Control': 'no-store' } });
}
