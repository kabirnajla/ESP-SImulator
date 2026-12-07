import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { HalTraceEvent } from './cppTraceRuntime';

const execFileAsync = promisify(execFile);

const MAX_CODE_BYTES = 64 * 1024;
const CACHE_LIMIT = 64;

const ALLOWED_SYSTEM_HEADERS = new Set([
  'Arduino.h',
  'Wire.h',
  'Servo.h',
  'ESP32Servo.h',
  'LiquidCrystal_I2C.h',
  'Adafruit_SSD1306.h',
  'Adafruit_GFX.h',
  'DHT.h',
  'math.h',
  'cmath',
  'stdint.h',
  'cstdint',
  'stddef.h',
  'cstddef',
  'stdio.h',
  'cstdio',
  'stdlib.h',
  'cstdlib',
  'string.h',
  'cstring',
  'limits.h',
  'climits',
  'stdbool.h',
  'algorithm',
  'array',
  'vector',
  'string',
  'numeric',
  'utility',
]);

const FORBIDDEN_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\0/, reason: 'Null bytes are not allowed in source code' },
  { re: /^\s*#\s*(?:embed|line|include_next)\b/m, reason: 'Directive #embed / #line / #include_next is blocked' },
  { re: /\b(?:system|popen|fork|vfork|dlopen|fopen|freopen|open|openat)\s*\(/, reason: 'Blocked OS/file API call in sandbox' },
  { re: /\b(?:execve|execl|execlp|execle|execv|execvp)\s*\(/, reason: 'Blocked process execution API in sandbox' },
  { re: /(?:__asm__|__asm\b|\basm\s*\()/, reason: 'Inline assembly is disabled in sandbox' },
];

export interface HalSimConfigInput {
  temperatureC?: number;
  humidityPct?: number;
  distanceCm?: number;
  lightLux?: number;
  i2cAckAddrs?: number[];
  analogValues?: number[];
  digitalValues?: number[];
}

export interface CppCompileResult {
  ok: boolean;
  engine: 'gcc-cpp-hal' | 'wasm-remote-hal';
  events: HalTraceEvent[];
  compileMs: number;
  cached?: boolean;
  error?: string;
  diagnostics?: string[];
}

const compileCache = new Map<string, CppCompileResult>();

export function validateSketchSafety(code: string): string | null {
  if (typeof code !== 'string' || code.trim().length === 0) {
    return 'Sketch source code is empty';
  }
  if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
    return 'Sketch exceeds 64 KB maximum size';
  }

  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(code)) {
      return rule.reason;
    }
  }

  const lines = code.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('#')) continue;
    const incMatch = line.match(/^#\s*include\s*(.+)$/);
    if (!incMatch) continue;
    const target = incMatch[1].trim();
    if (target.startsWith('"')) {
      return `Line ${i + 1}: Quoted local #include ${target} is not allowed in sandbox`;
    }
    const ang = target.match(/^<([^>]+)>/);
    if (!ang) {
      return `Line ${i + 1}: Invalid #include syntax`;
    }
    const header = ang[1].trim();
    if (header.includes('..') || header.includes('/') || header.includes('\\')) {
      return `Line ${i + 1}: Path traversal in #include <${header}> is blocked`;
    }
    if (!ALLOWED_SYSTEM_HEADERS.has(header)) {
      return `Line ${i + 1}: Header <${header}> is not in the Arduino/ESP32 HAL allowlist`;
    }
  }

  return null;
}

function formatGccDiagnostics(stderr: string, tmpDir: string): string[] {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.split(tmpDir + path.sep).join(''))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 14);
}

function runBinaryWithStdin(
  binPath: string,
  cwd: string,
  stdinPayload: string,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binPath, [], {
      cwd,
      env: { NODE_ENV: 'production' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error('Compiled sketch timed out (infinite loop or >2s execution)'));
    }, 2200);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > 512 * 1024 && !settled) {
        settled = true;
        clearTimeout(timer);
        child.kill('SIGKILL');
        reject(new Error('Compiled sketch output exceeded 512 KB limit'));
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.length > 64 * 1024) stderr = stderr.slice(0, 64 * 1024);
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (exitCode !== 0) {
        reject(new Error(`Compiled sketch exited with code ${exitCode}: ${stderr.slice(0, 240)}`));
        return;
      }
      resolve({ stdout, stderr });
    });

    child.stdin.write(stdinPayload);
    child.stdin.end();
  });
}

export async function compileAndRunCppHal(
  code: string,
  simConfig: HalSimConfigInput = {},
): Promise<CppCompileResult> {
  const safetyErr = validateSketchSafety(code);
  if (safetyErr) {
    return {
      ok: false,
      engine: 'gcc-cpp-hal',
      events: [],
      compileMs: 0,
      error: safetyErr,
      diagnostics: [safetyErr],
    };
  }

  const normalizedCfg: Required<HalSimConfigInput> = {
    temperatureC: Number.isFinite(simConfig.temperatureC) ? Number(simConfig.temperatureC) : 27.5,
    humidityPct: Number.isFinite(simConfig.humidityPct) ? Number(simConfig.humidityPct) : 62,
    distanceCm: Number.isFinite(simConfig.distanceCm) ? Number(simConfig.distanceCm) : 35,
    lightLux: Number.isFinite(simConfig.lightLux) ? Number(simConfig.lightLux) : 450,
    i2cAckAddrs: Array.isArray(simConfig.i2cAckAddrs)
      ? simConfig.i2cAckAddrs.filter((n) => Number.isInteger(n) && n >= 0 && n <= 127)
      : [],
    analogValues: Array.isArray(simConfig.analogValues)
      ? simConfig.analogValues.slice(0, 48).map((n) => Math.max(0, Math.min(4095, Math.round(Number(n) || 0))))
      : [],
    digitalValues: Array.isArray(simConfig.digitalValues)
      ? simConfig.digitalValues.slice(0, 48).map((n) => (n ? 1 : 0))
      : [],
  };

  const hash = createHash('sha256')
    .update(code)
    .update('|')
    .update(JSON.stringify(normalizedCfg))
    .digest('hex');

  const cached = compileCache.get(hash);
  if (cached) {
    return { ...cached, cached: true };
  }

  const t0 = Date.now();
  const halDir = path.resolve(process.cwd(), 'hal', 'arduino_esp32');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'esp32-cpp-'));

  try {
    const sketchPath = path.resolve(tmpDir, 'sketch.cpp');
    const hostPath = path.resolve(halDir, 'sim_host.cpp');
    const outBin = path.resolve(tmpDir, 'sim_runner');

    if (!sketchPath.startsWith(tmpDir + path.sep) || !outBin.startsWith(tmpDir + path.sep)) {
      throw new Error('Sandbox path confinement check failed');
    }

    await fs.writeFile(sketchPath, code, 'utf8');

    try {
      await execFileAsync(
        '/usr/bin/g++',
        [
          '-std=c++17',
          '-O1',
          '-fno-exceptions',
          '-Wall',
          '-Wextra',
          '-Wno-unused-parameter',
          '-Wno-unused-variable',
          '-include',
          'Arduino.h',
          `-I${halDir}`,
          sketchPath,
          hostPath,
          '-o',
          outBin,
        ],
        {
          timeout: 6000,
          maxBuffer: 256 * 1024,
          env: { NODE_ENV: 'production', PATH: '/usr/bin:/bin' },
        },
      );
    } catch (compileErr: unknown) {
      const stderr =
        compileErr && typeof compileErr === 'object' && 'stderr' in compileErr
          ? String((compileErr as { stderr?: unknown }).stderr ?? '')
          : compileErr instanceof Error
            ? compileErr.message
            : 'C++ compilation failed';
      const diagnostics = formatGccDiagnostics(stderr, tmpDir);
      return {
        ok: false,
        engine: 'gcc-cpp-hal',
        events: [],
        compileMs: Date.now() - t0,
        error: diagnostics[0] || 'C++ compilation failed',
        diagnostics,
      };
    }

    const { stdout } = await runBinaryWithStdin(outBin, tmpDir, JSON.stringify(normalizedCfg));
    const parsed = JSON.parse(stdout) as { events?: HalTraceEvent[] };
    const events = Array.isArray(parsed.events) ? parsed.events : [];

    const result: CppCompileResult = {
      ok: true,
      engine: 'gcc-cpp-hal',
      events,
      compileMs: Date.now() - t0,
    };

    if (compileCache.size >= CACHE_LIMIT) {
      const oldestKey = compileCache.keys().next().value;
      if (oldestKey) compileCache.delete(oldestKey);
    }
    compileCache.set(hash, result);
    return result;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unexpected compiler error';
    return {
      ok: false,
      engine: 'gcc-cpp-hal',
      events: [],
      compileMs: Date.now() - t0,
      error: message,
      diagnostics: [message],
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
