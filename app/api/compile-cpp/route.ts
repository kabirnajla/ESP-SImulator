import { NextResponse } from 'next/server';
import { compileAndRunCppHal, HalSimConfigInput } from '@/lib/cppHalCompiler';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as
      | { code?: unknown; simConfig?: unknown }
      | null;

    if (!body || typeof body.code !== 'string') {
      return NextResponse.json(
        { ok: false, error: 'Missing valid C++ sketch source code' },
        { status: 400 },
      );
    }

    const simConfig =
      body.simConfig && typeof body.simConfig === 'object'
        ? (body.simConfig as HalSimConfigInput)
        : {};

    const result = await compileAndRunCppHal(body.code, simConfig);
    return NextResponse.json(result, { status: result.ok ? 200 : 422 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Compile endpoint error';
    return NextResponse.json(
      { ok: false, engine: 'gcc-cpp-hal', events: [], compileMs: 0, error: message },
      { status: 500 },
    );
  }
}
