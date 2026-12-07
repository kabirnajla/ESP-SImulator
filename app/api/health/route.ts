import { NextResponse } from 'next/server';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  COMPILE_SERVER_BOARDS,
  COMPILE_SERVER_PROTOCOL_VERSION,
  COMPILE_SERVER_SERVICE_NAME,
  type CompileServerHealthResponse,
} from '@/lib/compileServerContract';

export const runtime = 'nodejs';

const execFileAsync = promisify(execFile);

let cachedGppCheck: { available: boolean; version?: string } | null = null;

async function checkGppAvailability(): Promise<{ available: boolean; version?: string }> {
  if (cachedGppCheck) return cachedGppCheck;
  try {
    const { stdout } = await execFileAsync('/usr/bin/g++', ['--version'], {
      timeout: 2500,
      maxBuffer: 32 * 1024,
      env: { NODE_ENV: 'production', PATH: '/usr/bin:/bin' },
    });
    const firstLine = stdout.split(/\r?\n/)[0]?.trim() || 'g++';
    cachedGppCheck = { available: true, version: firstLine };
  } catch {
    cachedGppCheck = { available: false };
  }
  return cachedGppCheck;
}

export async function GET(): Promise<NextResponse<CompileServerHealthResponse>> {
  const gpp = await checkGppAvailability();
  const payload: CompileServerHealthResponse = {
    ok: true,
    service: COMPILE_SERVER_SERVICE_NAME,
    version: COMPILE_SERVER_PROTOCOL_VERSION,
    mode: 'studio-api',
    compiler: 'g++',
    gppAvailable: gpp.available,
    gppVersion: gpp.version,
    endpoints: {
      health: '/api/health',
      compile: '/api/compile',
      compileCpp: '/api/compile-cpp',
    },
    capabilities: {
      syntaxCheck: gpp.available,
      cppHalRun: gpp.available,
      boards: COMPILE_SERVER_BOARDS,
    },
  };

  return NextResponse.json(payload, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
