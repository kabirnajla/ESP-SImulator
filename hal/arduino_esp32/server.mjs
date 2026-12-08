#!/usr/bin/env node
/**
 * ESP32 Studio — Production External Compile Server (Zero-Dependency Node 20)
 *
 * Implements the 100% identical Request/Response JSON contract as AI Studio's Next.js routes:
 *   GET  /health        (alias: /api/health)      -> CompileServerHealthResponse
 *   POST /compile       (alias: /api/compile)     -> CompileResult (8-board g++ -fsyntax-only)
 *   POST /compile-cpp   (alias: /api/compile-cpp) -> CppCompileResult (g++ + sim_host.cpp HAL trace)
 *
 * Environment Variables:
 *   PORT                    (default: 8080)
 *   ALLOWED_ORIGINS         (comma-separated origins, e.g. "https://my-app.pages.dev,http://localhost:3000"; default: "*")
 *   COMPILE_TIMEOUT_MS      (default: 6000)
 *   RUN_TIMEOUT_MS          (default: 2200)
 *   MAX_CONCURRENT_COMPILES (default: 4)
 */

import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const MAX_BODY_BYTES = 128 * 1024;
const MAX_CODE_BYTES = 64 * 1024;
const MAX_STDOUT_BYTES = 512 * 1024;
const CACHE_LIMIT = 64;

const SERVICE_NAME = 'esp-simulator-compile-server';
const PROTOCOL_VERSION = '2.0.0';

export const BOARD_TARGETS = {
  esp32_devkit_v1: {
    id: 'esp32_devkit_v1',
    label: 'ESP32 DevKit V1 (DOIT)',
    fqbn: 'esp32:esp32:esp32doit-devkit-v1',
    defineMacro: 'ARDUINO_ESP32_DEV',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: true,
  },
  esp32_s3: {
    id: 'esp32_s3',
    label: 'ESP32-S3 DevKitC',
    fqbn: 'esp32:esp32:esp32s3',
    defineMacro: 'ARDUINO_ESP32S3_DEV',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  esp32_c3: {
    id: 'esp32_c3',
    label: 'ESP32-C3 SuperMini',
    fqbn: 'esp32:esp32:esp32c3',
    defineMacro: 'ARDUINO_ESP32C3_DEV',
    arch: 'esp32',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  arduino_uno: {
    id: 'arduino_uno',
    label: 'Arduino Uno R3 (ATmega328P)',
    fqbn: 'arduino:avr:uno',
    defineMacro: 'ARDUINO_AVR_UNO',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  arduino_mega: {
    id: 'arduino_mega',
    label: 'Arduino Mega 2560',
    fqbn: 'arduino:avr:mega',
    defineMacro: 'ARDUINO_AVR_MEGA2560',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  arduino_nano: {
    id: 'arduino_nano',
    label: 'Arduino Nano',
    fqbn: 'arduino:avr:nano',
    defineMacro: 'ARDUINO_AVR_NANO',
    arch: 'avr',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
  rpi_pico_w: {
    id: 'rpi_pico_w',
    label: 'Raspberry Pi Pico W (RP2040)',
    fqbn: 'rp2040:rp2040:rpipicow',
    defineMacro: 'ARDUINO_RASPBERRY_PI_PICO_W',
    arch: 'rp2040',
    hasWifi: true,
    esp32InputOnlyCheck: false,
  },
  stm32_bluepill: {
    id: 'stm32_bluepill',
    label: 'STM32F103 Blue Pill',
    fqbn: 'STMicroelectronics:stm32:GenF1',
    defineMacro: 'ARDUINO_BLUEPILL_F103C8',
    arch: 'stm32',
    hasWifi: false,
    esp32InputOnlyCheck: false,
  },
};

const ALLOWED_HAL_HEADERS = new Set([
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

const ALLOWED_SYNTAX_HEADERS = new Set([
  ...ALLOWED_HAL_HEADERS,
  'SPI.h',
  'SD.h',
  'FS.h',
  'Adafruit_NeoPixel.h',
  'Adafruit_INA219.h',
  'WiFi.h',
  'esp_now.h',
  'esp_wifi.h',
]);

const FORBIDDEN_PATTERNS = [
  { re: /\0/, reason: 'Null bytes are not allowed in source code' },
  { re: /^\s*#\s*(?:embed|line|include_next)\b/m, reason: 'Directive #embed / #line / #include_next is blocked' },
  { re: /\b(?:system|popen|fork|vfork|dlopen|fopen|freopen|open|openat)\s*\(/, reason: 'Blocked OS/file API call in sandbox' },
  { re: /\b(?:execve|execl|execlp|execle|execv|execvp)\s*\(/, reason: 'Blocked process execution API in sandbox' },
  { re: /(?:__asm__|__asm\b|\basm\s*\()/, reason: 'Inline assembly is disabled in sandbox' },
];

export function validateSketchSafety(code, mode = 'hal') {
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

  const allowlist = mode === 'syntax' ? ALLOWED_SYNTAX_HEADERS : ALLOWED_HAL_HEADERS;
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
    if (!allowlist.has(header)) {
      return `Line ${i + 1}: Header <${header}> is not in the Arduino/ESP32 HAL allowlist`;
    }
  }

  return null;
}

const SYNTAX_EXTRA_SHIMS = {
  'SPI.h': `#pragma once\n#include "Arduino.h"\nstruct SPISettings { SPISettings(uint32_t=1000000, uint8_t=1, uint8_t=0) {} };\nclass SPIClass { public: void begin(int=-1,int=-1,int=-1,int=-1){} void end(){} void beginTransaction(SPISettings){} void endTransaction(){} uint8_t transfer(uint8_t d){return d;} };\nstatic SPIClass SPI;\n`,
  'FS.h': `#pragma once\n#include "Arduino.h"\n#ifndef FILE_READ\n#define FILE_READ "r"\n#endif\n#ifndef FILE_WRITE\n#define FILE_WRITE "w"\n#endif\n#ifndef FILE_APPEND\n#define FILE_APPEND "a"\n#endif\nclass File { public: operator bool() const { return true; } void close(){} size_t println(const String&){return 1;} size_t println(const char*){return 1;} size_t print(const String&){return 1;} size_t print(const char*){return 1;} int available(){return 0;} int read(){return -1;} String readString(){return String();} };\n`,
  'SD.h': `#pragma once\n#include "FS.h"\nclass SDClass { public: bool begin(uint8_t=5){return true;} bool exists(const char*){return false;} bool remove(const char*){return true;} File open(const char*, const char*=FILE_READ){return File();} };\nstatic SDClass SD;\n`,
  'Adafruit_NeoPixel.h': `#pragma once\n#include "Arduino.h"\n#define NEO_GRB 0x06\n#define NEO_KHZ800 0x00\nclass Adafruit_NeoPixel { public: Adafruit_NeoPixel(uint16_t=1, int16_t=6, uint16_t=NEO_GRB+NEO_KHZ800){} void begin(){} void show(){} void clear(){} void setBrightness(uint8_t){} void setPixelColor(uint16_t, uint32_t){} void setPixelColor(uint16_t, uint8_t, uint8_t, uint8_t){} static uint32_t Color(uint8_t r, uint8_t g, uint8_t b){ return ((uint32_t)r<<16)|((uint32_t)g<<8)|b; } };\n`,
  'Adafruit_INA219.h': `#pragma once\n#include "Wire.h"\nclass Adafruit_INA219 { public: Adafruit_INA219(uint8_t=0x40){} bool begin(){return true;} float getBusVoltage_V(){return 5.0f;} float getShuntVoltage_mV(){return 1.2f;} float getCurrent_mA(){return 45.0f;} float getPower_mW(){return 225.0f;} };\n`,
  'WiFi.h': `#pragma once\n#include "Arduino.h"\n#define WL_CONNECTED 3\n#define WIFI_STA 1\n#define WIFI_AP 2\n#define WIFI_AP_STA 3\nclass IPAddress { public: IPAddress(uint8_t=0,uint8_t=0,uint8_t=0,uint8_t=0){} String toString() const { return String("192.168.4.1"); } };\nclass WiFiClass { public: void mode(int){} void begin(const char*, const char*=""){ } int status(){return WL_CONNECTED;} IPAddress localIP(){return IPAddress(192,168,1,42);} bool softAP(const char*, const char*=""){return true;} IPAddress softAPIP(){return IPAddress(192,168,4,1);} String macAddress(){return String("24:0A:C4:00:00:01");} };\nstatic WiFiClass WiFi;\n`,
  'esp_wifi.h': `#pragma once\n#include "Arduino.h"\n`,
  'esp_now.h': `#pragma once\n#include "Arduino.h"\n#define ESP_OK 0\ntypedef int esp_err_t;\ntypedef struct esp_now_peer_info { uint8_t peer_addr[6]; uint8_t channel; bool encrypt; } esp_now_peer_info_t;\ntypedef enum { ESP_NOW_SEND_SUCCESS = 0, ESP_NOW_SEND_FAIL } esp_now_send_status_t;\ntypedef void (*esp_now_recv_cb_t)(const uint8_t*, const uint8_t*, int);\ntypedef void (*esp_now_send_cb_t)(const uint8_t*, esp_now_send_status_t);\ninline esp_err_t esp_now_init(){return ESP_OK;}\ninline esp_err_t esp_now_register_recv_cb(esp_now_recv_cb_t){return ESP_OK;}\ninline esp_err_t esp_now_register_send_cb(esp_now_send_cb_t){return ESP_OK;}\ninline esp_err_t esp_now_add_peer(const esp_now_peer_info_t*){return ESP_OK;}\ninline esp_err_t esp_now_send(const uint8_t*, const uint8_t*, size_t){return ESP_OK;}\n`,
};

function extractArduinoFunctionPrototypes(code) {
  const protos = [];
  const seen = new Set(['setup', 'loop']);
  const re = /^[ \t]*(?:static[ \t]+|inline[ \t]+)?(?:void|bool|boolean|int|long|unsigned[ \t]+long|float|double|String|char|byte|uint8_t|uint16_t|uint32_t|int16_t|int32_t)[ \t]+([A-Za-z_][A-Za-z0-9_]*)[ \t]*\(([^;{}]*)\)[ \t]*\{/gm;
  let m;
  while ((m = re.exec(code)) !== null) {
    const fnName = m[1];
    if (seen.has(fnName)) continue;
    seen.add(fnName);
    const sig = m[0].replace(/\{$/, '').trim();
    protos.push(`${sig};`);
  }
  return protos;
}

function runBoardHardwareChecks(code, target) {
  const diagnostics = [];
  const lines = code.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;

    if (target.esp32InputOnlyCheck) {
      const mOut = /\bpinMode\s*\(\s*(34|35|36|39)\s*,\s*(OUTPUT|INPUT_PULLUP)\s*\)/.exec(line);
      if (mOut) {
        diagnostics.push({
          severity: 'error',
          line: lineNo,
          col: mOut.index + 1,
          source: 'board_check',
          message: `GPIO ${mOut[1]} on ${target.label} is input-only (cannot use ${mOut[2]}).`,
        });
      }
      const mWrite = /\bdigitalWrite\s*\(\s*(34|35|36|39)\s*,/.exec(line);
      if (mWrite) {
        diagnostics.push({
          severity: 'error',
          line: lineNo,
          col: mWrite.index + 1,
          source: 'board_check',
          message: `GPIO ${mWrite[1]} on ${target.label} is input-only (digitalWrite has no output driver).`,
        });
      }
    }

    if (!target.hasWifi && /#\s*include\s*<\s*(?:WiFi|esp_now|esp_wifi)\.h\s*>/.test(line)) {
      diagnostics.push({
        severity: 'error',
        line: lineNo,
        col: 1,
        source: 'board_check',
        message: `${target.label} does not have built-in WiFi / ESP-NOW hardware.`,
      });
    }
  }

  return diagnostics;
}

function parseGccDiagnostics(stderr, tmpDir) {
  const cleanLog = stderr
    .split(/\r?\n/)
    .map((l) => l.split(tmpDir + path.sep).join(''))
    .join('\n')
    .trim();

  const diagnostics = [];
  const lineRe = /^(?:sketch\.ino|sketch\.cpp):(\d+):(\d+):\s*(fatal error|error|warning):\s*(.+)$/;
  for (const rawLine of cleanLog.split(/\r?\n/)) {
    const m = lineRe.exec(rawLine.trim());
    if (!m) continue;
    diagnostics.push({
      line: Number(m[1]),
      col: Number(m[2]),
      severity: m[3] === 'warning' ? 'warning' : 'error',
      source: 'compiler',
      message: m[4].trim(),
    });
  }
  return { diagnostics, cleanLog };
}

function formatGccLines(stderr, tmpDir) {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.split(tmpDir + path.sep).join(''))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 14);
}

function parseAllowedOrigins(raw) {
  if (!raw || raw.trim() === '' || raw.trim() === '*') {
    return { allowAll: true, list: [] };
  }
  const list = raw
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return { allowAll: list.includes('*'), list };
}

function resolveCorsHeader(reqOrigin, allowedConfig) {
  if (!reqOrigin) {
    return { allowed: true, headerValue: allowedConfig.allowAll ? '*' : null };
  }
  const normalized = reqOrigin.trim().replace(/\/+$/, '');
  if (allowedConfig.allowAll) {
    return { allowed: true, headerValue: '*' };
  }
  if (allowedConfig.list.includes(normalized)) {
    return { allowed: true, headerValue: normalized };
  }
  return { allowed: false, headerValue: null };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        aborted = true;
        reject(Object.assign(new Error('Request body exceeds 128 KB limit'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(raw);
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON request body'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (!aborted) reject(err);
    });
  });
}

function runBinaryWithStdin(binPath, cwd, stdinPayload, runTimeoutMs) {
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
    }, runTimeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      if (stdout.length > MAX_STDOUT_BYTES && !settled) {
        settled = true;
        clearTimeout(timer);
        child.kill('SIGKILL');
        reject(new Error('Compiled sketch output exceeded 512 KB limit'));
      }
    });

    child.stderr.on('data', (chunk) => {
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

export function createCompileServer(options = {}) {
  const halDir = path.resolve(options.halDir || __dirname);
  const allowedOrigins = parseAllowedOrigins(
    options.allowedOrigins !== undefined ? options.allowedOrigins : process.env.ALLOWED_ORIGINS,
  );
  const compileTimeoutMs = Number(options.compileTimeoutMs || process.env.COMPILE_TIMEOUT_MS || 6000);
  const runTimeoutMs = Number(options.runTimeoutMs || process.env.RUN_TIMEOUT_MS || 2200);
  const maxConcurrent = Math.max(
    1,
    Number(options.maxConcurrent || process.env.MAX_CONCURRENT_COMPILES || 4),
  );

  let activeJobs = 0;
  let cachedGpp = null;
  const cppCache = new Map();

  async function getGppStatus() {
    if (cachedGpp) return cachedGpp;
    try {
      const { stdout } = await execFileAsync('/usr/bin/g++', ['--version'], {
        timeout: 2500,
        maxBuffer: 32 * 1024,
        env: { NODE_ENV: 'production', PATH: '/usr/bin:/bin' },
      });
      cachedGpp = { available: true, version: stdout.split(/\r?\n/)[0]?.trim() || 'g++' };
    } catch {
      cachedGpp = { available: false, version: undefined };
    }
    return cachedGpp;
  }

  async function handleSyntaxCompile(code, board) {
    const startedAt = Date.now();
    const boardId = typeof board === 'string' && board in BOARD_TARGETS ? board : 'esp32_devkit_v1';
    const target = BOARD_TARGETS[boardId];

    const safetyErr = validateSketchSafety(code, 'syntax');
    const boardDiagnostics = runBoardHardwareChecks(code, target);

    if (safetyErr) {
      return {
        status: 200,
        payload: {
          ok: false,
          compilerEngine: 'g++',
          board: target.id,
          boardLabel: target.label,
          fqbn: target.fqbn,
          durationMs: Date.now() - startedAt,
          diagnostics: [
            {
              severity: 'error',
              line: 1,
              col: 1,
              source: 'compiler',
              message: safetyErr,
            },
            ...boardDiagnostics,
          ],
          rawLog: `sketch.ino:1:1: error: ${safetyErr}`,
        },
      };
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'esp32-ext-syn-'));
    try {
      await Promise.all(
        Object.entries(SYNTAX_EXTRA_SHIMS).map(([fname, content]) =>
          fs.writeFile(path.resolve(tmpDir, fname), content, 'utf8'),
        ),
      );

      const protos = extractArduinoFunctionPrototypes(code);
      const wrappedCpp = [
        `#define ${target.defineMacro} 1`,
        '#include "Arduino.h"',
        ...protos,
        '#line 1 "sketch.ino"',
        code,
        '',
      ].join('\n');

      const sketchPath = path.resolve(tmpDir, 'sketch.cpp');
      if (!sketchPath.startsWith(tmpDir + path.sep)) {
        throw new Error('Sandbox path confinement check failed');
      }
      await fs.writeFile(sketchPath, wrappedCpp, 'utf8');

      let gccStderr = '';
      let compilerFailed = false;
      try {
        const out = await execFileAsync(
          '/usr/bin/g++',
          [
            '-fsyntax-only',
            '-std=gnu++17',
            '-Wall',
            '-Wextra',
            '-Wno-unused-parameter',
            '-Wno-unused-variable',
            '-fno-diagnostics-color',
            `-I${halDir}`,
            `-I${tmpDir}`,
            sketchPath,
          ],
          {
            timeout: compileTimeoutMs,
            maxBuffer: MAX_STDOUT_BYTES,
            env: { NODE_ENV: 'production', PATH: '/usr/bin:/bin' },
          },
        );
        gccStderr = out.stderr || '';
      } catch (err) {
        compilerFailed = true;
        gccStderr = typeof err?.stderr === 'string' ? err.stderr : String(err?.message || 'Compiler error');
      }

      const { diagnostics: gccDiags, cleanLog } = parseGccDiagnostics(gccStderr, tmpDir);
      const allDiagnostics = [...gccDiags, ...boardDiagnostics];
      const hasErrors = compilerFailed || allDiagnostics.some((d) => d.severity === 'error');
      if (compilerFailed && gccDiags.filter((d) => d.severity === 'error').length === 0) {
        allDiagnostics.unshift({
          line: 1,
          col: 1,
          severity: 'error',
          source: 'compiler',
          message: cleanLog.split('\n')[0] || 'C++ syntax compilation failed.',
        });
      }

      return {
        status: 200,
        payload: {
          ok: !hasErrors,
          compilerEngine: 'g++',
          board: target.id,
          boardLabel: target.label,
          fqbn: target.fqbn,
          durationMs: Date.now() - startedAt,
          diagnostics: allDiagnostics,
          rawLog: cleanLog,
        },
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function handleCppHalRun(code, simConfig = {}) {
    const safetyErr = validateSketchSafety(code, 'hal');
    if (safetyErr) {
      return {
        status: 422,
        payload: {
          ok: false,
          engine: 'gcc-cpp-hal',
          events: [],
          compileMs: 0,
          error: safetyErr,
          diagnostics: [safetyErr],
        },
      };
    }

    const normalizedCfg = {
      temperatureC: Number.isFinite(simConfig?.temperatureC) ? Number(simConfig.temperatureC) : 27.5,
      humidityPct: Number.isFinite(simConfig?.humidityPct) ? Number(simConfig.humidityPct) : 62,
      distanceCm: Number.isFinite(simConfig?.distanceCm) ? Number(simConfig.distanceCm) : 35,
      lightLux: Number.isFinite(simConfig?.lightLux) ? Number(simConfig.lightLux) : 450,
      i2cAckAddrs: Array.isArray(simConfig?.i2cAckAddrs)
        ? simConfig.i2cAckAddrs.filter((n) => Number.isInteger(n) && n >= 0 && n <= 127)
        : [],
      analogValues: Array.isArray(simConfig?.analogValues)
        ? simConfig.analogValues
            .slice(0, 48)
            .map((n) => Math.max(0, Math.min(4095, Math.round(Number(n) || 0))))
        : [],
      digitalValues: Array.isArray(simConfig?.digitalValues)
        ? simConfig.digitalValues.slice(0, 48).map((n) => (n ? 1 : 0))
        : [],
    };

    const hash = createHash('sha256')
      .update(code)
      .update('|')
      .update(JSON.stringify(normalizedCfg))
      .digest('hex');

    const cached = cppCache.get(hash);
    if (cached) {
      return { status: 200, payload: { ...cached, cached: true } };
    }

    const t0 = Date.now();
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'esp32-ext-cpp-'));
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
            timeout: compileTimeoutMs,
            maxBuffer: 256 * 1024,
            env: { NODE_ENV: 'production', PATH: '/usr/bin:/bin' },
          },
        );
      } catch (compileErr) {
        const stderr =
          compileErr && typeof compileErr === 'object' && 'stderr' in compileErr
            ? String(compileErr.stderr || '')
            : compileErr instanceof Error
              ? compileErr.message
              : 'C++ compilation failed';
        const diagnostics = formatGccLines(stderr, tmpDir);
        return {
          status: 422,
          payload: {
            ok: false,
            engine: 'gcc-cpp-hal',
            events: [],
            compileMs: Date.now() - t0,
            error: diagnostics[0] || 'C++ compilation failed',
            diagnostics,
          },
        };
      }

      const { stdout } = await runBinaryWithStdin(
        outBin,
        tmpDir,
        JSON.stringify(normalizedCfg),
        runTimeoutMs,
      );
      const parsed = JSON.parse(stdout);
      const events = Array.isArray(parsed?.events) ? parsed.events : [];

      const result = {
        ok: true,
        engine: 'gcc-cpp-hal',
        events,
        compileMs: Date.now() - t0,
      };

      if (cppCache.size >= CACHE_LIMIT) {
        const oldestKey = cppCache.keys().next().value;
        if (oldestKey) cppCache.delete(oldestKey);
      }
      cppCache.set(hash, result);
      return { status: 200, payload: result };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unexpected compiler error';
      return {
        status: 422,
        payload: {
          ok: false,
          engine: 'gcc-cpp-hal',
          events: [],
          compileMs: Date.now() - t0,
          error: message,
          diagnostics: [message],
        },
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function handleBinaryBuild(code, board) {
    const boardId = typeof board === 'string' && board in BOARD_TARGETS ? board : 'esp32_devkit_v1';
    const target = BOARD_TARGETS[boardId];
    const safetyErr = validateSketchSafety(code, 'syntax');
    if (safetyErr) {
      return {
        status: 422,
        payload: { ok: false, board: target.id, fqbn: target.fqbn, message: safetyErr },
      };
    }

    let arduinoCliAvailable = false;
    try {
      await execFileAsync('arduino-cli', ['version'], {
        timeout: 2500,
        env: { NODE_ENV: 'production', PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' },
      });
      arduinoCliAvailable = true;
    } catch {
      arduinoCliAvailable = false;
    }

    if (!arduinoCliAvailable) {
      return {
        status: 501,
        payload: {
          ok: false,
          board: target.id,
          fqbn: target.fqbn,
          message:
            'arduino-cli is not installed on this compile server instance. Install arduino-cli + board core in Docker to enable direct browser binary flashing, or export the .ino + Twin Shim sketch.',
        },
      };
    }

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'esp32-bin-'));
    const sketchDir = path.join(tmpDir, 'sketch');
    const buildDir = path.join(tmpDir, 'build');
    try {
      await fs.mkdir(sketchDir, { recursive: true });
      await fs.mkdir(buildDir, { recursive: true });
      await fs.writeFile(path.join(sketchDir, 'sketch.ino'), code, 'utf8');

      const { stdout, stderr } = await execFileAsync(
        'arduino-cli',
        ['compile', '--fqbn', target.fqbn, '--output-dir', buildDir, sketchDir],
        {
          timeout: Math.max(compileTimeoutMs, 25000),
          maxBuffer: 512 * 1024,
          env: { NODE_ENV: 'production', PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin' },
        },
      );

      const files = await fs.readdir(buildDir);
      const binFile =
        files.find((f) => f.endsWith('.merged.bin')) ||
        files.find((f) => f.endsWith('.ino.bin')) ||
        files.find((f) => f.endsWith('.ino.hex')) ||
        files.find((f) => f.endsWith('.uf2'));

      if (!binFile) {
        return {
          status: 500,
          payload: {
            ok: false,
            board: target.id,
            fqbn: target.fqbn,
            message: 'Compilation succeeded but no firmware binary artifact was produced.',
            rawLog: `${stdout}\n${stderr}`.trim(),
          },
        };
      }

      const buf = await fs.readFile(path.join(buildDir, binFile));
      const format = binFile.endsWith('.hex') ? 'hex' : binFile.endsWith('.uf2') ? 'uf2' : 'bin';
      return {
        status: 200,
        payload: {
          ok: true,
          board: target.id,
          fqbn: target.fqbn,
          format,
          sizeBytes: buf.length,
          binaryBase64: buf.toString('base64'),
          message: `Built ${binFile} (${Math.round(buf.length / 1024)} KB) for ${target.label}`,
          rawLog: `${stdout}\n${stderr}`.trim(),
        },
      };
    } catch (err) {
      const stderr =
        err && typeof err === 'object' && 'stderr' in err
          ? String(err.stderr || '')
          : err instanceof Error
            ? err.message
            : 'arduino-cli build failed';
      return {
        status: 422,
        payload: {
          ok: false,
          board: target.id,
          fqbn: target.fqbn,
          message: stderr.split(/\r?\n/)[0] || 'Firmware binary compilation failed',
          rawLog: stderr.slice(0, 4000),
        },
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  function sendJson(res, status, payload, corsHeaderValue) {
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      Vary: 'Origin',
    };
    if (corsHeaderValue) {
      headers['Access-Control-Allow-Origin'] = corsHeaderValue;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Accept';
      headers['Access-Control-Max-Age'] = '600';
    }
    res.writeHead(status, headers);
    res.end(JSON.stringify(payload));
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';
    const cors = resolveCorsHeader(req.headers.origin, allowedOrigins);

    if (method === 'OPTIONS') {
      if (!cors.allowed) {
        sendJson(res, 403, { ok: false, error: 'Origin not allowed by CORS policy' }, null);
        return;
      }
      const headers = {
        Vary: 'Origin',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept',
        'Access-Control-Max-Age': '600',
      };
      if (cors.headerValue) headers['Access-Control-Allow-Origin'] = cors.headerValue;
      res.writeHead(204, headers);
      res.end();
      return;
    }

    if (!cors.allowed) {
      sendJson(res, 403, { ok: false, error: 'Origin not allowed by CORS policy' }, null);
      return;
    }

    if (method === 'GET' && (pathname === '/health' || pathname === '/api/health' || pathname === '/')) {
      const gpp = await getGppStatus();
      sendJson(
        res,
        200,
        {
          ok: true,
          service: SERVICE_NAME,
          version: PROTOCOL_VERSION,
          mode: 'external-server',
          compiler: 'g++',
          gppAvailable: gpp.available,
          gppVersion: gpp.version,
          endpoints: {
            health: '/health',
            compile: '/compile',
            compileCpp: '/compile-cpp',
            compileBin: '/compile-bin',
          },
          capabilities: {
            syntaxCheck: gpp.available,
            cppHalRun: gpp.available,
            boards: Object.keys(BOARD_TARGETS),
          },
        },
        cors.headerValue,
      );
      return;
    }

    if (
      method === 'POST' &&
      (pathname === '/compile' ||
        pathname === '/api/compile' ||
        pathname === '/compile-cpp' ||
        pathname === '/api/compile-cpp' ||
        pathname === '/compile-bin' ||
        pathname === '/api/compile-bin' ||
        pathname === '/')
    ) {
      if (activeJobs >= maxConcurrent) {
        sendJson(
          res,
          429,
          { ok: false, error: 'Compile server busy. Please retry in a moment.' },
          cors.headerValue,
        );
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        const status = Number(err?.statusCode) || 400;
        sendJson(res, status, { ok: false, error: err?.message || 'Bad request' }, cors.headerValue);
        return;
      }

      if (!body || typeof body !== 'object' || typeof body.code !== 'string') {
        sendJson(res, 400, { ok: false, error: 'Missing valid C++ sketch source code' }, cors.headerValue);
        return;
      }

      activeJobs++;
      try {
        if (pathname === '/compile' || pathname === '/api/compile') {
          const { status, payload } = await handleSyntaxCompile(body.code, body.board);
          sendJson(res, status, payload, cors.headerValue);
        } else if (pathname === '/compile-bin' || pathname === '/api/compile-bin') {
          const { status, payload } = await handleBinaryBuild(body.code, body.board);
          sendJson(res, status, payload, cors.headerValue);
        } else {
          const simConfig = body.simConfig && typeof body.simConfig === 'object' ? body.simConfig : {};
          const { status, payload } = await handleCppHalRun(body.code, simConfig);
          sendJson(res, status, payload, cors.headerValue);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Internal compile server error';
        sendJson(res, 500, { ok: false, error: message }, cors.headerValue);
      } finally {
        activeJobs--;
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: `Unknown route: ${method} ${pathname}` }, cors.headerValue);
  });

  return server;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const port = Number(process.env.PORT || 8080);
  const server = createCompileServer();
  server.listen(port, '0.0.0.0', () => {
    console.log(`[esp-simulator-compile-server] listening on http://0.0.0.0:${port}`);
  });
}
