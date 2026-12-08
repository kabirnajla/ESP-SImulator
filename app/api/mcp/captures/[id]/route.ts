import { handleMcpWorkerRequest } from '@/lib/mcpWorkerHandler';

export const runtime = 'nodejs';

async function dispatch(request: Request): Promise<Response> {
  const res = await handleMcpWorkerRequest(request);
  return res ?? new Response('Not Found', { status: 404 });
}

export async function GET(request: Request) {
  return dispatch(request);
}

export async function HEAD(request: Request) {
  return dispatch(request);
}
