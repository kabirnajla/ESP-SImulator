import { NextResponse } from 'next/server';
import {
  deleteMcpClientSession,
  getActiveBridgeCount,
  handleMcpJsonRpcWithContext,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_INFO,
  SUPPORTED_MCP_PROTOCOL_VERSIONS,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from '@/lib/mcpBridgeStore';
import { getPublicOriginFromRequest } from '@/lib/mcpOAuthStore';
import { MCP_TOOL_DEFINITIONS } from '@/lib/studioCommandBus';

export const runtime = 'nodejs';

const MAX_MCP_BODY_BYTES = 256 * 1024;
const MAX_BATCH_SIZE = 20;

function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get('authorization');
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim() || null;
  }
  const alt = request.headers.get('x-mcp-session-token');
  return alt?.trim() || null;
}

function buildMcpHeaders(options?: {
  mcpSessionId?: string;
  protocolVersion?: string;
  contentType?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'MCP-Protocol-Version': options?.protocolVersion || MCP_PROTOCOL_VERSION,
  };
  if (options?.mcpSessionId) {
    headers['Mcp-Session-Id'] = options.mcpSessionId;
  }
  if (options?.contentType) {
    headers['Content-Type'] = options.contentType;
  }
  return headers;
}

function prefersSseOnly(request: Request): boolean {
  const accept = (request.headers.get('accept') || '').toLowerCase();
  return accept.includes('text/event-stream') && !accept.includes('application/json');
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      Allow: 'GET, POST, DELETE, OPTIONS',
      'Cache-Control': 'no-store',
      'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
    },
  });
}

export async function GET(request: Request) {
  const mcpSessionId = request.headers.get('mcp-session-id')?.trim() || undefined;

  // Per MCP Streamable HTTP 2025-03-26: when a client opens a GET SSE stream explicitly,
  // respond with a valid text/event-stream channel rather than a JSON payload.
  if (prefersSseOnly(request)) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(': esp32-studio-mcp streamable-http ready\n\n'));
        controller.close();
      },
    });
    return new NextResponse(stream, {
      status: 200,
      headers: {
        ...buildMcpHeaders({ mcpSessionId }),
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  }

  return NextResponse.json(
    {
      ok: true,
      protocol: 'model-context-protocol',
      protocolVersion: MCP_PROTOCOL_VERSION,
      supportedProtocolVersions: SUPPORTED_MCP_PROTOCOL_VERSIONS,
      serverInfo: MCP_SERVER_INFO,
      transport: 'streamable-http',
      toolCount: MCP_TOOL_DEFINITIONS.length + 1,
      activeBridgeSessions: getActiveBridgeCount(),
      tools: [
        { name: 'attach_studio_session', category: 'session', mutatesWorkspace: false },
        ...MCP_TOOL_DEFINITIONS.map((t) => ({
          name: t.name,
          category: t.category,
          mutatesWorkspace: t.mutatesWorkspace,
        })),
      ],
    },
    {
      headers: buildMcpHeaders({ mcpSessionId }),
    },
  );
}

export async function DELETE(request: Request) {
  const mcpSessionId = request.headers.get('mcp-session-id')?.trim();
  if (mcpSessionId) {
    deleteMcpClientSession(mcpSessionId);
  }
  return new NextResponse(null, {
    status: 204,
    headers: buildMcpHeaders(),
  });
}

export async function POST(request: Request) {
  try {
    const rawText = await request.text();
    if (Buffer.byteLength(rawText, 'utf8') > MAX_MCP_BODY_BYTES) {
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Request payload exceeds 256 KB limit' },
        },
        { status: 413, headers: buildMcpHeaders() },
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON' },
        },
        { status: 400, headers: buildMcpHeaders() },
      );
    }

    const token = extractBearerToken(request);
    const incomingMcpSessionId = request.headers.get('mcp-session-id')?.trim() || null;
    const publicOrigin = getPublicOriginFromRequest(request);

    // JSON-RPC 2.0 batch support (required by Streamable HTTP 2025-03-26)
    if (Array.isArray(parsed)) {
      if (parsed.length === 0 || parsed.length > MAX_BATCH_SIZE) {
        return NextResponse.json(
          {
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid JSON-RPC batch size' },
          },
          { status: 400, headers: buildMcpHeaders() },
        );
      }

      const responses: JsonRpcResponse[] = [];
      let resolvedSessionId = incomingMcpSessionId ?? undefined;
      let resolvedProtocolVersion = MCP_PROTOCOL_VERSION;

      for (const item of parsed) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          responses.push({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32600, message: 'Invalid JSON-RPC request in batch' },
          });
          continue;
        }
        const outcome = await handleMcpJsonRpcWithContext(item as JsonRpcRequest, {
          sessionToken: token,
          mcpSessionId: resolvedSessionId ?? null,
          publicOrigin,
        });
        if (outcome.mcpSessionId) resolvedSessionId = outcome.mcpSessionId;
        if (outcome.protocolVersion) resolvedProtocolVersion = outcome.protocolVersion;
        if (outcome.response) responses.push(outcome.response);
      }

      const headers = buildMcpHeaders({
        mcpSessionId: resolvedSessionId,
        protocolVersion: resolvedProtocolVersion,
      });

      if (responses.length === 0) {
        return new NextResponse(null, { status: 202, headers });
      }
      return NextResponse.json(responses, { status: 200, headers });
    }

    if (!parsed || typeof parsed !== 'object') {
      return NextResponse.json(
        {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request object' },
        },
        { status: 400, headers: buildMcpHeaders() },
      );
    }

    const outcome = await handleMcpJsonRpcWithContext(parsed as JsonRpcRequest, {
      sessionToken: token,
      mcpSessionId: incomingMcpSessionId,
      publicOrigin,
    });

    const headers = buildMcpHeaders({
      mcpSessionId: outcome.mcpSessionId ?? incomingMcpSessionId ?? undefined,
      protocolVersion: outcome.protocolVersion,
    });

    // Strict MCP Streamable HTTP 2025-03-26: notifications (no `id`) MUST return 202 Accepted with no body
    if (!outcome.response) {
      return new NextResponse(null, { status: 202, headers });
    }

    // If caller strictly accepts only SSE, wrap JSON-RPC response in an SSE message event
    if (prefersSseOnly(request)) {
      const ssePayload = `event: message\ndata: ${JSON.stringify(outcome.response)}\n\n`;
      return new NextResponse(ssePayload, {
        status: 200,
        headers: {
          ...headers,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
        },
      });
    }

    const status = outcome.response.error?.code === -32001 ? 401 : 200;
    return NextResponse.json(outcome.response, {
      status,
      headers,
    });
  } catch (err) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal MCP server error',
        },
      },
      { status: 500, headers: buildMcpHeaders() },
    );
  }
}
