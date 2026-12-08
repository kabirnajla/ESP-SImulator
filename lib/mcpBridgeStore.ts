import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  executeStudioCommand,
  MCP_TOOL_DEFINITIONS,
  type StudioCommandResult,
  type StudioWorkspaceSnapshot,
} from './studioCommandBus';
import { DEFAULT_ENCLOSURE_CONFIG } from './enclosureBuilder';
import { createInitialSimulationState } from './simulatorEngine';
import { DEFAULT_FREEFORM_CODE } from './templates';
import {
  authenticateOAuthAccessToken,
  bindOAuthAccessTokenToBridge,
  revokeBridgeFromOAuthTokens,
} from './mcpOAuthStore';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

export const MCP_SERVER_INFO = {
  name: 'esp32-studio-mcp',
  version: '1.1.0',
};

export interface PendingBridgeCommand {
  commandId: string;
  toolName: string;
  args: Record<string, unknown>;
  createdAt: number;
  resolve: (result: StudioCommandResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface BridgeSessionRecord {
  sessionId: string;
  tokenHash: Buffer;
  createdAt: number;
  lastHeartbeatAt: number;
  projectName: string;
  queue: PendingBridgeCommand[];
  inFlight: Map<string, PendingBridgeCommand>;
  waiters: Array<(cmd: PendingBridgeCommand | null) => void>;
}

interface McpClientSessionRecord {
  mcpSessionId: string;
  protocolVersion: string;
  createdAt: number;
  lastSeenAt: number;
  /** Optional bound Studio bridge sessionId (set via attach_studio_session or Bearer header) */
  boundBridgeSessionId: string | null;
  failedAttachAttempts: number;
}

export interface SerializedBridgeSession {
  sessionId: string;
  tokenHashHex: string;
  createdAt: number;
  lastHeartbeatAt: number;
  projectName: string;
}

export interface BridgePersistenceAdapter {
  saveSession(session: SerializedBridgeSession): void;
  deleteSession(sessionId: string): void;
}

export interface StoredViewportCapture {
  captureId: string;
  pngBytes: Uint8Array;
  createdAt: number;
  expiresAt: number;
}

export interface CapturePersistenceAdapter {
  saveCapture(capture: StoredViewportCapture): void;
  deleteCapture(captureId: string): void;
  getCapture(captureId: string): StoredViewportCapture | null;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const COMMAND_TIMEOUT_MS = 22 * 1000;
const MAX_FAILED_ATTACH_ATTEMPTS = 8;
const CAPTURE_TTL_MS = 60 * 60 * 1000;
const MAX_CAPTURES = 20;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
const CAPTURE_ID_RE = /^cap_[a-f0-9]{32}$/;

const GLOBAL_STORE_KEY = '__esp32StudioMcpBridgeSessions__';
const GLOBAL_CLIENT_SESSIONS_KEY = '__esp32StudioMcpClientSessions__';
const GLOBAL_BRIDGE_PERSIST_KEY = '__esp32StudioMcpBridgePersist__';
const GLOBAL_CAPTURES_KEY = '__esp32StudioMcpViewportCaptures__';
const GLOBAL_CAPTURE_PERSIST_KEY = '__esp32StudioMcpCapturePersist__';

function getSessionMap(): Map<string, BridgeSessionRecord> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!(g[GLOBAL_STORE_KEY] instanceof Map)) {
    g[GLOBAL_STORE_KEY] = new Map<string, BridgeSessionRecord>();
  }
  return g[GLOBAL_STORE_KEY] as Map<string, BridgeSessionRecord>;
}

function getClientSessionMap(): Map<string, McpClientSessionRecord> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!(g[GLOBAL_CLIENT_SESSIONS_KEY] instanceof Map)) {
    g[GLOBAL_CLIENT_SESSIONS_KEY] = new Map<string, McpClientSessionRecord>();
  }
  return g[GLOBAL_CLIENT_SESSIONS_KEY] as Map<string, McpClientSessionRecord>;
}

function getBridgePersistence(): BridgePersistenceAdapter | null {
  const g = globalThis as unknown as Record<string, unknown>;
  return (g[GLOBAL_BRIDGE_PERSIST_KEY] as BridgePersistenceAdapter | null) ?? null;
}

export function setBridgePersistenceAdapter(adapter: BridgePersistenceAdapter | null): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g[GLOBAL_BRIDGE_PERSIST_KEY] = adapter;
}

export function hydrateBridgeSessions(sessions: SerializedBridgeSession[]): void {
  const map = getSessionMap();
  const now = Date.now();
  for (const s of sessions) {
    if (now - s.lastHeartbeatAt > SESSION_TTL_MS) continue;
    if (map.has(s.sessionId)) continue;
    map.set(s.sessionId, {
      sessionId: s.sessionId,
      tokenHash: Buffer.from(s.tokenHashHex, 'hex'),
      createdAt: s.createdAt,
      lastHeartbeatAt: s.lastHeartbeatAt,
      projectName: s.projectName.slice(0, 120),
      queue: [],
      inFlight: new Map(),
      waiters: [],
    });
  }
}

function getCaptureMap(): Map<string, StoredViewportCapture> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!(g[GLOBAL_CAPTURES_KEY] instanceof Map)) {
    g[GLOBAL_CAPTURES_KEY] = new Map<string, StoredViewportCapture>();
  }
  return g[GLOBAL_CAPTURES_KEY] as Map<string, StoredViewportCapture>;
}

function getCapturePersistence(): CapturePersistenceAdapter | null {
  const g = globalThis as unknown as Record<string, unknown>;
  return (g[GLOBAL_CAPTURE_PERSIST_KEY] as CapturePersistenceAdapter | null) ?? null;
}

export function setCapturePersistenceAdapter(adapter: CapturePersistenceAdapter | null): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g[GLOBAL_CAPTURE_PERSIST_KEY] = adapter;
}

function pruneExpiredCaptures(): void {
  const map = getCaptureMap();
  const persist = getCapturePersistence();
  const now = Date.now();
  for (const [id, rec] of map.entries()) {
    if (rec.expiresAt <= now) {
      map.delete(id);
      persist?.deleteCapture(id);
    }
  }
}

export function saveCapturedViewportPng(dataUrl: string): {
  captureId: string;
  byteLength: number;
} | null {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) {
    return null;
  }
  const base64 = dataUrl.slice('data:image/png;base64,'.length).trim();
  if (!base64 || base64.length > Math.ceil((MAX_CAPTURE_BYTES * 4) / 3) + 16) {
    return null;
  }
  const buf = Buffer.from(base64, 'base64');
  // Verify PNG magic signature (89 50 4E 47 0D 0A 1A 0A)
  if (
    buf.byteLength < 16 ||
    buf.byteLength > MAX_CAPTURE_BYTES ||
    buf[0] !== 0x89 ||
    buf[1] !== 0x50 ||
    buf[2] !== 0x4e ||
    buf[3] !== 0x47
  ) {
    return null;
  }

  pruneExpiredCaptures();
  const map = getCaptureMap();
  const persist = getCapturePersistence();
  while (map.size >= MAX_CAPTURES) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
    persist?.deleteCapture(oldest);
  }

  const now = Date.now();
  const captureId = `cap_${randomBytes(16).toString('hex')}`;
  const rec: StoredViewportCapture = {
    captureId,
    pngBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    createdAt: now,
    expiresAt: now + CAPTURE_TTL_MS,
  };
  map.set(captureId, rec);
  persist?.saveCapture(rec);
  return { captureId, byteLength: buf.byteLength };
}

export function getCapturedViewportPng(rawId: string): StoredViewportCapture | null {
  const normalized = rawId.trim().replace(/\.png$/i, '');
  if (!CAPTURE_ID_RE.test(normalized)) return null;
  pruneExpiredCaptures();
  const map = getCaptureMap();
  const inMem = map.get(normalized);
  if (inMem) {
    if (inMem.expiresAt <= Date.now()) {
      map.delete(normalized);
      getCapturePersistence()?.deleteCapture(normalized);
      return null;
    }
    return inMem;
  }
  const persisted = getCapturePersistence()?.getCapture(normalized) ?? null;
  if (!persisted) return null;
  if (persisted.expiresAt <= Date.now()) {
    getCapturePersistence()?.deleteCapture(normalized);
    return null;
  }
  map.set(normalized, persisted);
  return persisted;
}

export function resetBridgeStoreForTests(): void {
  const map = getSessionMap();
  for (const sess of map.values()) {
    for (const cmd of sess.queue) clearTimeout(cmd.timer);
    for (const cmd of sess.inFlight.values()) clearTimeout(cmd.timer);
  }
  map.clear();
  getClientSessionMap().clear();
  getCaptureMap().clear();
  setBridgePersistenceAdapter(null);
  setCapturePersistenceAdapter(null);
}

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

function pruneExpiredSessions(): void {
  const map = getSessionMap();
  const clientMap = getClientSessionMap();
  const now = Date.now();
  for (const [id, sess] of map.entries()) {
    if (now - sess.lastHeartbeatAt > SESSION_TTL_MS) {
      for (const cmd of sess.queue) {
        clearTimeout(cmd.timer);
        cmd.reject(new Error('MCP Studio bridge session expired'));
      }
      for (const cmd of sess.inFlight.values()) {
        clearTimeout(cmd.timer);
        cmd.reject(new Error('MCP Studio bridge session expired'));
      }
      for (const w of sess.waiters) w(null);
      map.delete(id);
      getBridgePersistence()?.deleteSession(id);
      for (const client of clientMap.values()) {
        if (client.boundBridgeSessionId === id) {
          client.boundBridgeSessionId = null;
        }
      }
      revokeBridgeFromOAuthTokens(id);
    }
  }
  for (const [mcpId, client] of clientMap.entries()) {
    if (now - client.lastSeenAt > SESSION_TTL_MS) {
      clientMap.delete(mcpId);
    }
  }
}

export function negotiateProtocolVersion(requested?: unknown): string {
  if (
    typeof requested === 'string' &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  return MCP_PROTOCOL_VERSION;
}

export function createMcpClientSession(
  protocolVersion: string,
  boundBridgeSessionId: string | null = null,
): McpClientSessionRecord {
  pruneExpiredSessions();
  const now = Date.now();
  const record: McpClientSessionRecord = {
    mcpSessionId: `mcpsess_${randomBytes(16).toString('hex')}`,
    protocolVersion,
    createdAt: now,
    lastSeenAt: now,
    boundBridgeSessionId,
    failedAttachAttempts: 0,
  };
  getClientSessionMap().set(record.mcpSessionId, record);
  return record;
}

export function getMcpClientSession(mcpSessionId?: string | null): McpClientSessionRecord | null {
  if (!mcpSessionId || typeof mcpSessionId !== 'string') return null;
  pruneExpiredSessions();
  const rec = getClientSessionMap().get(mcpSessionId.trim()) ?? null;
  if (rec) {
    rec.lastSeenAt = Date.now();
  }
  return rec;
}

export function deleteMcpClientSession(mcpSessionId?: string | null): boolean {
  if (!mcpSessionId || typeof mcpSessionId !== 'string') return false;
  return getClientSessionMap().delete(mcpSessionId.trim());
}

export function createBridgeSession(projectName = 'ESP32 Studio'): {
  sessionId: string;
  sessionToken: string;
  createdAt: number;
} {
  pruneExpiredSessions();
  const sessionId = `sess_${randomBytes(10).toString('hex')}`;
  const sessionToken = `mcp_${randomBytes(24).toString('hex')}`;
  const now = Date.now();

  const tokenHash = hashToken(sessionToken);
  const cleanProjectName = projectName.slice(0, 120);

  getSessionMap().set(sessionId, {
    sessionId,
    tokenHash,
    createdAt: now,
    lastHeartbeatAt: now,
    projectName: cleanProjectName,
    queue: [],
    inFlight: new Map(),
    waiters: [],
  });

  getBridgePersistence()?.saveSession({
    sessionId,
    tokenHashHex: tokenHash.toString('hex'),
    createdAt: now,
    lastHeartbeatAt: now,
    projectName: cleanProjectName,
  });

  return { sessionId, sessionToken, createdAt: now };
}

export function touchBridgeSession(sess: BridgeSessionRecord): void {
  const now = Date.now();
  const shouldPersist = now - sess.lastHeartbeatAt > 60_000;
  sess.lastHeartbeatAt = now;
  if (shouldPersist) {
    getBridgePersistence()?.saveSession({
      sessionId: sess.sessionId,
      tokenHashHex: sess.tokenHash.toString('hex'),
      createdAt: sess.createdAt,
      lastHeartbeatAt: sess.lastHeartbeatAt,
      projectName: sess.projectName,
    });
  }
}

export function authenticateBridgeToken(token: string | null | undefined): BridgeSessionRecord | null {
  if (!token || typeof token !== 'string' || token.length < 16) return null;
  pruneExpiredSessions();
  const candidateHash = hashToken(token.trim());
  for (const sess of getSessionMap().values()) {
    if (
      sess.tokenHash.length === candidateHash.length &&
      timingSafeEqual(sess.tokenHash, candidateHash)
    ) {
      return sess;
    }
  }
  return null;
}

export function closeBridgeSession(token: string): boolean {
  const sess = authenticateBridgeToken(token);
  if (!sess) return false;
  for (const cmd of sess.queue) {
    clearTimeout(cmd.timer);
    cmd.reject(new Error('Studio disconnected MCP bridge'));
  }
  for (const cmd of sess.inFlight.values()) {
    clearTimeout(cmd.timer);
    cmd.reject(new Error('Studio disconnected MCP bridge'));
  }
  for (const w of sess.waiters) w(null);
  getSessionMap().delete(sess.sessionId);
  getBridgePersistence()?.deleteSession(sess.sessionId);
  for (const client of getClientSessionMap().values()) {
    if (client.boundBridgeSessionId === sess.sessionId) {
      client.boundBridgeSessionId = null;
    }
  }
  revokeBridgeFromOAuthTokens(sess.sessionId);
  return true;
}

function dispatchToolToBridgeRecord(
  sess: BridgeSessionRecord,
  toolName: string,
  args: Record<string, unknown>,
): Promise<StudioCommandResult> {
  return new Promise<StudioCommandResult>((resolve, reject) => {
    const commandId = `cmd_${randomBytes(8).toString('hex')}`;
    const timer = setTimeout(() => {
      sess.inFlight.delete(commandId);
      const qIdx = sess.queue.findIndex((c) => c.commandId === commandId);
      if (qIdx >= 0) sess.queue.splice(qIdx, 1);
      reject(new Error(`Timed out waiting for Studio browser tab to execute "${toolName}"`));
    }, COMMAND_TIMEOUT_MS);

    const cmd: PendingBridgeCommand = {
      commandId,
      toolName,
      args,
      createdAt: Date.now(),
      resolve,
      reject,
      timer,
    };

    const waiter = sess.waiters.shift();
    if (waiter) {
      sess.inFlight.set(commandId, cmd);
      waiter(cmd);
    } else {
      sess.queue.push(cmd);
    }
  });
}

export function dispatchToolToBridge(
  sessionToken: string,
  toolName: string,
  args: Record<string, unknown>,
): Promise<StudioCommandResult> {
  const sess = authenticateBridgeToken(sessionToken);
  if (!sess) {
    return Promise.reject(new Error('Invalid or expired MCP session token'));
  }
  return dispatchToolToBridgeRecord(sess, toolName, args);
}

export function pollBridgeCommand(
  sessionToken: string,
  waitMs = 15000,
): Promise<{ commandId: string; toolName: string; args: Record<string, unknown> } | null> {
  const sess = authenticateBridgeToken(sessionToken);
  if (!sess) return Promise.resolve(null);
  touchBridgeSession(sess);

  const next = sess.queue.shift();
  if (next) {
    sess.inFlight.set(next.commandId, next);
    return Promise.resolve({
      commandId: next.commandId,
      toolName: next.toolName,
      args: next.args,
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const onCmd = (cmd: PendingBridgeCommand | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (!cmd) {
        resolve(null);
      } else {
        resolve({
          commandId: cmd.commandId,
          toolName: cmd.toolName,
          args: cmd.args,
        });
      }
    };
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      const idx = sess.waiters.indexOf(onCmd);
      if (idx >= 0) sess.waiters.splice(idx, 1);
      resolve(null);
    }, Math.max(500, Math.min(20000, waitMs)));

    sess.waiters.push(onCmd);
  });
}

export function completeBridgeCommand(
  sessionToken: string,
  commandId: string,
  result: StudioCommandResult,
): boolean {
  const sess = authenticateBridgeToken(sessionToken);
  if (!sess) return false;
  touchBridgeSession(sess);

  const pending = sess.inFlight.get(commandId);
  if (!pending) return false;
  sess.inFlight.delete(commandId);
  clearTimeout(pending.timer);
  pending.resolve(result);
  return true;
}

export function getActiveBridgeCount(): number {
  pruneExpiredSessions();
  return getSessionMap().size;
}

// ---------------------------------------------------------------------------
// MCP JSON-RPC 2.0 Request Processor
// ---------------------------------------------------------------------------

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const STATELESS_FALLBACK_TOOLS = new Set([
  'list_catalog_and_pinouts',
  'compile_firmware',
  'run_test_scenario',
  'link_hardware_board',
]);

function buildStatelessDefaultSnapshot(): StudioWorkspaceSnapshot {
  return {
    projectName: 'Stateless MCP Sandbox',
    boardPresent: true,
    boardPose: { xMm: 0, zMm: 0, rotationDeg: 0 },
    code: DEFAULT_FREEFORM_CODE,
    boardCodes: {},
    components: [],
    extraWires: [],
    enclosureConfig: { ...DEFAULT_ENCLOSURE_CONFIG },
    showEnclosureInSim: false,
    enclosureMetrics: null,
    engineMode: 'cpp_interpret',
    envInputs: {
      temperatureC: 27.5,
      humidityPct: 62,
      distanceCm: 35,
      lightLux: 450,
      motionDetected: false,
      potValues: {},
      buttonStates: {},
    },
    simState: createInitialSimulationState(),
    hardwareLinks: [],
  };
}

export interface McpJsonRpcContext {
  sessionToken?: string | null;
  mcpSessionId?: string | null;
  publicOrigin?: string | null;
}

export interface McpJsonRpcOutcome {
  response: JsonRpcResponse | null;
  mcpSessionId?: string;
  protocolVersion?: string;
  isNotification?: boolean;
}

const ATTACH_STUDIO_SESSION_TOOL = {
  name: 'attach_studio_session',
  description:
    'Bind this MCP client session (such as Gemini Web) to a live ESP32 Studio browser tab using the ephemeral Session Token shown inside the Studio MCP AI drawer.',
  inputSchema: {
    type: 'object',
    properties: {
      sessionToken: {
        type: 'string',
        description: 'Ephemeral session token copied from the ESP32 Studio MCP Bridge drawer (starts with mcp_).',
      },
    },
    required: ['sessionToken'],
  },
} as const;

const MCP_PROMPTS = [
  {
    name: 'design_esp32_project',
    description:
      'Design a complete 3D ESP32 circuit, wire connections, Arduino C++ firmware, simulation verification, and 3D-printable STL enclosure inside ESP32 Studio.',
    arguments: [
      {
        name: 'goal',
        description: 'What hardware project to build (e.g., Smart Greenhouse with DHT22, OLED, and Relay)',
        required: true,
      },
    ],
  },
] as const;

function resolveActiveBridgeSession(
  ctx: McpJsonRpcContext,
  argToken?: unknown,
): BridgeSessionRecord | null {
  if (typeof argToken === 'string' && argToken.trim().length >= 16) {
    const byArg = authenticateBridgeToken(argToken);
    if (byArg) return byArg;
  }
  const byHeader = authenticateBridgeToken(ctx.sessionToken);
  if (byHeader) return byHeader;
  const oauthRec = authenticateOAuthAccessToken(ctx.sessionToken);
  if (oauthRec?.boundBridgeSessionId) {
    const byOAuth = getSessionMap().get(oauthRec.boundBridgeSessionId);
    if (byOAuth) return byOAuth;
  }
  const clientSess = getMcpClientSession(ctx.mcpSessionId);
  if (clientSess?.boundBridgeSessionId) {
    return getSessionMap().get(clientSess.boundBridgeSessionId) ?? null;
  }
  return null;
}

export async function handleMcpJsonRpcWithContext(
  req: JsonRpcRequest,
  ctx: McpJsonRpcContext = {},
): Promise<McpJsonRpcOutcome> {
  const isNotification = req.id === undefined;
  const id = req.id !== undefined ? req.id : null;
  const method = typeof req.method === 'string' ? req.method : '';

  if (method === 'initialize') {
    const negotiatedVersion = negotiateProtocolVersion(req.params?.protocolVersion);
    const preBoundBridge = authenticateBridgeToken(ctx.sessionToken);
    const clientSess = createMcpClientSession(
      negotiatedVersion,
      preBoundBridge?.sessionId ?? null,
    );
    return {
      mcpSessionId: clientSess.mcpSessionId,
      protocolVersion: negotiatedVersion,
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: negotiatedVersion,
          serverInfo: MCP_SERVER_INFO,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          instructions:
            'ESP32 Studio MCP Server: Design 3D circuits, connect wires, edit and compile ESP32 firmware, run simulations, and configure 3D-printable STL enclosures. When capture_3d_viewport returns an imageUrl and markdownImage, embed markdownImage directly in your reply so the user sees the 3D screenshot inline in chat. If a workspace is not attached yet, ask the user for their mcp_ Session Token from ESP32 Studio and call attach_studio_session once.',
        },
      },
    };
  }

  if (method.startsWith('notifications/')) {
    const clientSess = getMcpClientSession(ctx.mcpSessionId);
    return {
      isNotification: true,
      mcpSessionId: clientSess?.mcpSessionId,
      protocolVersion: clientSess?.protocolVersion ?? MCP_PROTOCOL_VERSION,
      response: isNotification ? null : { jsonrpc: '2.0', id, result: {} },
    };
  }

  const clientSess = getMcpClientSession(ctx.mcpSessionId);
  const activeProtocolVersion = clientSess?.protocolVersion ?? MCP_PROTOCOL_VERSION;
  const activeMcpSessionId = clientSess?.mcpSessionId;

  if (method === 'ping') {
    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: { jsonrpc: '2.0', id, result: {} },
    };
  }

  if (method === 'tools/list') {
    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            ATTACH_STUDIO_SESSION_TOOL,
            ...MCP_TOOL_DEFINITIONS.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
            })),
          ],
        },
      },
    };
  }

  if (method === 'prompts/list') {
    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: {
        jsonrpc: '2.0',
        id,
        result: { prompts: MCP_PROMPTS },
      },
    };
  }

  if (method === 'prompts/get') {
    const name = typeof req.params?.name === 'string' ? req.params.name : '';
    const prompt = MCP_PROMPTS.find((p) => p.name === name);
    if (!prompt) {
      return {
        mcpSessionId: activeMcpSessionId,
        protocolVersion: activeProtocolVersion,
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown prompt: ${name}` },
        },
      };
    }
    const goal =
      req.params?.arguments &&
      typeof req.params.arguments === 'object' &&
      typeof (req.params.arguments as Record<string, unknown>).goal === 'string'
        ? String((req.params.arguments as Record<string, unknown>).goal).slice(0, 400)
        : 'ESP32 interactive hardware project';
    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          description: prompt.description,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: `Build "${goal}" in ESP32 Studio: first inspect hardware pinouts with list_catalog_and_pinouts, place components with upsert_components, wire pins with connect_wires, write firmware with set_firmware_code, verify with compile_firmware & run_test_scenario, and size the 3D case with configure_enclosure.`,
              },
            },
          ],
        },
      },
    };
  }

  if (method === 'resources/list') {
    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          resources: [
            {
              uri: 'esp32studio://catalog/hardware',
              name: 'ESP32 Studio Hardware Catalog & Pinouts',
              mimeType: 'application/json',
            },
            {
              uri: 'esp32studio://workspace/live',
              name: 'Live 3D Studio Workspace Snapshot',
              mimeType: 'application/json',
            },
          ],
        },
      },
    };
  }

  if (method === 'resources/templates/list') {
    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: {
        jsonrpc: '2.0',
        id,
        result: { resourceTemplates: [] },
      },
    };
  }

  if (method === 'resources/read') {
    const uri = typeof req.params?.uri === 'string' ? req.params.uri : '';
    if (uri === 'esp32studio://catalog/hardware') {
      const res = await executeStudioCommand(
        buildStatelessDefaultSnapshot(),
        'list_catalog_and_pinouts',
      );
      return {
        mcpSessionId: activeMcpSessionId,
        protocolVersion: activeProtocolVersion,
        response: {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(res.data),
              },
            ],
          },
        },
      };
    }
    if (uri === 'esp32studio://workspace/live') {
      const activeBridge = resolveActiveBridgeSession(ctx);
      if (!activeBridge) {
        return {
          mcpSessionId: activeMcpSessionId,
          protocolVersion: activeProtocolVersion,
          response: {
            jsonrpc: '2.0',
            id,
            error: {
              code: -32001,
              message:
                'Live workspace resource requires an attached Studio session. Send Authorization: Bearer <token> or call attach_studio_session first.',
            },
          },
        };
      }
      const res = await dispatchToolToBridgeRecord(activeBridge, 'get_workspace_state', {});
      return {
        mcpSessionId: activeMcpSessionId,
        protocolVersion: activeProtocolVersion,
        response: {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: 'application/json',
                text: JSON.stringify(res.data),
              },
            ],
          },
        },
      };
    }
    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource URI: ${uri}` },
      },
    };
  }

  if (method === 'tools/call') {
    const toolName = typeof req.params?.name === 'string' ? req.params.name : '';
    const toolArgs =
      req.params?.arguments && typeof req.params.arguments === 'object'
        ? (req.params.arguments as Record<string, unknown>)
        : {};

    if (toolName === 'attach_studio_session') {
      const rawToken = typeof toolArgs.sessionToken === 'string' ? toolArgs.sessionToken.trim() : '';
      const targetClient = clientSess ?? createMcpClientSession(activeProtocolVersion, null);
      if (targetClient.failedAttachAttempts >= MAX_FAILED_ATTACH_ATTEMPTS) {
        return {
          mcpSessionId: targetClient.mcpSessionId,
          protocolVersion: targetClient.protocolVersion,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    ok: false,
                    error: 'Too many invalid attach attempts for this MCP session. Please reconnect.',
                  }),
                },
              ],
              isError: true,
            },
          },
        };
      }
      const matchedBridge = authenticateBridgeToken(rawToken);
      if (!matchedBridge) {
        targetClient.failedAttachAttempts += 1;
        return {
          mcpSessionId: targetClient.mcpSessionId,
          protocolVersion: targetClient.protocolVersion,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    ok: false,
                    error:
                      'Invalid or expired Studio Session Token. Start the MCP Bridge inside ESP32 Studio and copy the latest mcp_ token.',
                  }),
                },
              ],
              isError: true,
            },
          },
        };
      }
      targetClient.boundBridgeSessionId = matchedBridge.sessionId;
      targetClient.failedAttachAttempts = 0;
      if (ctx.sessionToken) {
        bindOAuthAccessTokenToBridge(ctx.sessionToken, matchedBridge.sessionId);
      }
      return {
        mcpSessionId: targetClient.mcpSessionId,
        protocolVersion: targetClient.protocolVersion,
        response: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    ok: true,
                    summary: `Connected to live ESP32 Studio workspace "${matchedBridge.projectName}" (${matchedBridge.sessionId}).`,
                    data: {
                      studioSessionId: matchedBridge.sessionId,
                      projectName: matchedBridge.projectName,
                      mcpSessionId: targetClient.mcpSessionId,
                    },
                  },
                  null,
                  2,
                ),
              },
            ],
            isError: false,
          },
        },
      };
    }

    const def = MCP_TOOL_DEFINITIONS.find((t) => t.name === toolName);
    if (!def) {
      return {
        mcpSessionId: activeMcpSessionId,
        protocolVersion: activeProtocolVersion,
        response: {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown tool: ${toolName}` },
        },
      };
    }

    const activeBridge = resolveActiveBridgeSession(ctx, toolArgs.sessionToken);
    if (activeBridge) {
      try {
        const sanitizedArgs = { ...toolArgs };
        delete sanitizedArgs.sessionToken;
        const result = await dispatchToolToBridgeRecord(activeBridge, toolName, sanitizedArgs);
        let responseData = result.data;
        let inlinePngBase64: string | null = null;

        if (
          toolName === 'capture_3d_viewport' &&
          typeof result.data.imageDataUrl === 'string' &&
          result.data.imageDataUrl.startsWith('data:image/png;base64,')
        ) {
          inlinePngBase64 = result.data.imageDataUrl.replace('data:image/png;base64,', '');
          const savedCapture = saveCapturedViewportPng(result.data.imageDataUrl);
          const cleanOrigin = ctx.publicOrigin?.replace(/\/+$/, '') || '';
          const imageUrl =
            savedCapture && cleanOrigin
              ? `${cleanOrigin}/api/mcp/captures/${savedCapture.captureId}.png`
              : null;
          const restData = { ...result.data };
          delete restData.imageDataUrl;
          responseData = {
            ...restData,
            ...(savedCapture
              ? {
                  captureId: savedCapture.captureId,
                  imageBytes: savedCapture.byteLength,
                }
              : {}),
            ...(imageUrl
              ? {
                  imageUrl,
                  markdownImage: `![ESP32 Studio 3D Viewport](${imageUrl})`,
                }
              : {}),
          };
        }

        const content: Array<Record<string, unknown>> = [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: result.ok,
                summary: result.summary,
                data: responseData,
                error: result.error,
              },
              null,
              2,
            ),
          },
        ];
        if (inlinePngBase64) {
          content.push({
            type: 'image',
            mimeType: 'image/png',
            data: inlinePngBase64,
          });
        }
        return {
          mcpSessionId: activeMcpSessionId,
          protocolVersion: activeProtocolVersion,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              content,
              isError: !result.ok,
            },
          },
        };
      } catch (err) {
        return {
          mcpSessionId: activeMcpSessionId,
          protocolVersion: activeProtocolVersion,
          response: {
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: err instanceof Error ? err.message : 'Bridge execution failed',
                },
              ],
              isError: true,
            },
          },
        };
      }
    }

    // Without an attached browser session, allow strictly stateless read/check tools
    if (STATELESS_FALLBACK_TOOLS.has(toolName)) {
      const result = await executeStudioCommand(
        buildStatelessDefaultSnapshot(),
        toolName,
        toolArgs,
      );
      return {
        mcpSessionId: activeMcpSessionId,
        protocolVersion: activeProtocolVersion,
        response: {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  { ok: result.ok, summary: result.summary, data: result.data, error: result.error },
                  null,
                  2,
                ),
              },
            ],
            isError: !result.ok,
          },
        },
      };
    }

    return {
      mcpSessionId: activeMcpSessionId,
      protocolVersion: activeProtocolVersion,
      response: {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ok: false,
                error:
                  'Live 3D Studio workspace is not attached yet. Start the MCP Bridge inside ESP32 Studio, copy the ephemeral Session Token (mcp_...), and call attach_studio_session (or send Authorization: Bearer <token>).',
              }),
            },
          ],
          isError: true,
        },
      },
    };
  }

  return {
    mcpSessionId: activeMcpSessionId,
    protocolVersion: activeProtocolVersion,
    response: {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    },
  };
}

export async function handleMcpJsonRpc(
  req: JsonRpcRequest,
  sessionToken?: string | null,
): Promise<JsonRpcResponse> {
  const outcome = await handleMcpJsonRpcWithContext(req, { sessionToken });
  return outcome.response ?? { jsonrpc: '2.0', id: req.id ?? null, result: {} };
}
