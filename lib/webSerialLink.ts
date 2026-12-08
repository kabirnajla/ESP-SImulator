import {
  CanonicalBoardModelId,
  DetectedHardwareBoard,
  identifyHardwareFromHandshake,
} from './hardwareLink';
import { resolveCompileServerEndpoints } from './compileServerContract';

interface WebSerialPortLike {
  getInfo: () => { usbVendorId?: number; usbProductId?: number };
  open: (options: { baudRate: number }) => Promise<void>;
  close: () => Promise<void>;
  setSignals?: (signals: { dataTerminalReady?: boolean; requestToSend?: boolean }) => Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
}

interface NavigatorSerialLike {
  requestPort: (options?: { filters?: Array<{ usbVendorId?: number; usbProductId?: number }> }) => Promise<WebSerialPortLike>;
  getPorts: () => Promise<WebSerialPortLike[]>;
}

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && 'serial' in navigator;
}

function getSerialApi(): NavigatorSerialLike | null {
  if (!isWebSerialSupported()) return null;
  return (navigator as unknown as { serial: NavigatorSerialLike }).serial;
}

export interface LiveSerialSession {
  portKey: string;
  baudRate: number;
  detected: DetectedHardwareBoard;
  sendLine: (line: string) => Promise<void>;
  probeHandshake: () => Promise<void>;
  close: () => Promise<void>;
}

let serialSessionCounter = 0;

/**
 * Prompts the user via Chrome/Edge Web Serial picker, opens the port, triggers a safe
 * `@@ESPSTUDIO_PING` + optional DTR/RTS pulse to identify the real MCU chip, and streams
 * incoming lines back to the Studio.
 */
export async function openWebSerialPort(params: {
  baudRate?: number;
  onLine: (line: string) => void;
  onDetectedUpdate: (detected: DetectedHardwareBoard) => void;
  onDisconnect: (reason?: string) => void;
}): Promise<LiveSerialSession> {
  const api = getSerialApi();
  if (!api) {
    throw new Error(
      'Web Serial API is not supported in this browser. Please use desktop Chrome or Edge.',
    );
  }

  const baudRate = params.baudRate ?? 115200;
  const port = await api.requestPort();
  const info = port.getInfo ? port.getInfo() : {};
  const portKey = `serial_${++serialSessionCounter}_${info.usbVendorId ?? 'x'}_${info.usbProductId ?? 'x'}`;

  await port.open({ baudRate });

  let currentDetected = identifyHardwareFromHandshake({
    portKey,
    usbInfo: info,
    rawHandshakeText: '',
  });
  params.onDetectedUpdate(currentDetected);

  let closed = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const sendLine = async (line: string): Promise<void> => {
    if (closed || !port.writable) return;
    const writer = port.writable.getWriter();
    try {
      const payload = line.endsWith('\n') ? line : `${line}\n`;
      await writer.write(encoder.encode(payload));
    } finally {
      writer.releaseLock();
    }
  };

  const probeHandshake = async (): Promise<void> => {
    try {
      await sendLine('@@ESPSTUDIO_PING');
    } catch {
      // ignore transient write errors during probe
    }
  };

  // Start background line reader
  void (async () => {
    if (!port.readable) return;
    reader = port.readable.getReader();
    let buffer = '';
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        if (!value) continue;
        buffer += decoder.decode(value, { stream: true });
        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          const line = buffer.slice(0, nlIdx).replace(/\r$/, '');
          buffer = buffer.slice(nlIdx + 1);
          if (line.length > 0) {
            if (currentDetected.confidence !== 'verified_chip') {
              const recheck = identifyHardwareFromHandshake({
                portKey,
                usbInfo: info,
                rawHandshakeText: line,
              });
              if (recheck.detectedModelId && recheck.confidence === 'verified_chip') {
                currentDetected = recheck;
                params.onDetectedUpdate(currentDetected);
              }
            }
            params.onLine(line);
          }
          nlIdx = buffer.indexOf('\n');
        }
      }
    } catch (err) {
      if (!closed) {
        params.onDisconnect(err instanceof Error ? err.message : 'Serial stream closed');
      }
    } finally {
      try {
        reader?.releaseLock();
      } catch {
        // ignore
      }
    }
  })();

  // Send initial handshake ping right after port opens
  void probeHandshake();

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await reader?.cancel();
    } catch {
      // ignore
    }
    try {
      await port.close();
    } catch {
      // ignore
    }
    params.onDisconnect();
  };

  return {
    portKey,
    baudRate,
    detected: currentDetected,
    sendLine,
    probeHandshake,
    close,
  };
}

export interface BinaryCompileResponse {
  ok: boolean;
  board: CanonicalBoardModelId;
  fqbn?: string;
  format?: 'bin' | 'hex' | 'uf2';
  binaryBase64?: string;
  sizeBytes?: number;
  message: string;
  rawLog?: string;
}

/**
 * Requests a flashable firmware binary (`.bin` / `.hex`) from the External Compile Server
 * (`POST /compile-bin`) when configured. Falls back cleanly with actionable instructions
 * when running in browser-only or syntax-only mode.
 */
export async function requestFirmwareBinaryBuild(params: {
  code: string;
  modelId: CanonicalBoardModelId;
}): Promise<BinaryCompileResponse> {
  const endpoints = resolveCompileServerEndpoints();
  if (!endpoints.baseUrl && endpoints.isStaticExport) {
    return {
      ok: false,
      board: params.modelId,
      message:
        'Static Cloudflare mode does not include a server-side binary builder. Configure NEXT_PUBLIC_COMPILE_SERVER_URL with arduino-cli, or download the .ino + Twin Shim sketch to flash via Arduino IDE.',
    };
  }

  const binUrl = endpoints.baseUrl ? `${endpoints.baseUrl}/compile-bin` : '/api/compile-bin';
  try {
    const res = await fetch(binUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: params.code, board: params.modelId }),
    });
    const data = (await res.json().catch(() => null)) as Partial<BinaryCompileResponse> | null;
    if (!res.ok || !data?.ok) {
      return {
        ok: false,
        board: params.modelId,
        message:
          data?.message ||
          `Binary compiler returned HTTP ${res.status}. You can still link live Serial Twin or export the .ino + Twin Shim sketch.`,
        rawLog: data?.rawLog,
      };
    }
    return {
      ok: true,
      board: params.modelId,
      fqbn: data.fqbn,
      format: data.format,
      binaryBase64: data.binaryBase64,
      sizeBytes: data.sizeBytes,
      message: data.message || 'Firmware binary compiled successfully.',
      rawLog: data.rawLog,
    };
  } catch {
    return {
      ok: false,
      board: params.modelId,
      message:
        'External arduino-cli binary server is offline. Use the exported .ino + Twin Shim sketch or start the Docker compile server with arduino-cli.',
    };
  }
}
