import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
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
  version: '2.0.0',
};

const FIREBASE_UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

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
  ownerUid: string | null;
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
  boundBridgeSessionId: string | null;
}

export interface StudioAccountRecord {
  uid: string;
  keyEpoch: number;
  activeBridgeSessionId: string | null;
  updatedAt: number;
}

export interface SerializedBridgeSession {
  sessionId: string;
  tokenHashHex: string;
  ownerUid?: string | null;
  createdAt: number;
  lastHeartbeatAt: number;
  projectName: string;
}

export interface BridgePersistenceAdapter {
  saveSession(session: SerializedBridgeSession): void;
  deleteSession(sessionId: string): void;
}

export interface StudioPersistenceAdapter {
  saveAccount(account: StudioAccountRecord): void;
  saveMeta(key: string, value: string): void;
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
const CAPTURE_TTL_MS = 60 * 60 * 1000;
const MAX_CAPTURES = 20;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
const CAPTURE_ID_RE = /^cap_[a-f0-9]{32}$/;

const GLOBAL_STORE_KEY = '__esp32StudioMcpBridgeSessions__';
const GLOBAL_CLIENT_SESSIONS_KEY = '__esp32StudioMcpClientSessions__';
const GLOBAL_BRIDGE_PERSIST_KEY = '__esp32StudioMcpBridgePersist__';
const GLOBAL_STUDIO_ACCOUNTS_KEY = '__esp32StudioMcpAccounts__';
const GLOBAL_STUDIO_PERSIST_KEY = '__esp32StudioMcpStudioPersist__';
const GLOBAL_STUDIO_META_KEY = '__esp32StudioMcpStudioMeta__';
const GLOBAL_STUDIO_SECRET_OVERRIDE_KEY = '__esp32StudioMcpSecretOverride__';
const GLOBAL_NODE_DISK_LOADED_KEY = '__esp32StudioMcpNodeDiskLoaded__';
const GLOBAL_SKIP_DISK_FOR_TESTS_KEY = '__esp32StudioMcpSkipDiskForTests__';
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

function getStudioAccountMap(): Map<string, StudioAccountRecord> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!(g[GLOBAL_STUDIO_ACCOUNTS_KEY] instanceof Map)) {
    g[GLOBAL_STUDIO_ACCOUNTS_KEY] = new Map<string, StudioAccountRecord>();
  }
  return g[GLOBAL_STUDIO_ACCOUNTS_KEY] as Map<string, StudioAccountRecord>;
}

function getStudioMetaMap(): Map<string, string> {
  const g = globalThis as unknown as Record<string, unknown>;
  if (!(g[GLOBAL_STUDIO_META_KEY] instanceof Map)) {
    g[GLOBAL_STUDIO_META_KEY] = new Map<string, string>();
  }
  return g[GLOBAL_STUDIO_META_KEY] as Map<string, string>;
}

function getBridgePersistence(): BridgePersistenceAdapter | null {
  const g = globalThis as unknown as Record<string, unknown>;
  return (g[GLOBAL_BRIDGE_PERSIST_KEY] as BridgePersistenceAdapter | null) ?? null;
}

export function setBridgePersistenceAdapter(adapter: BridgePersistenceAdapter | null): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g[GLOBAL_BRIDGE_PERSIST_KEY] = adapter;
}

function getStudioPersistence(): StudioPersistenceAdapter | null {
  const g = globalThis as unknown as Record<string, unknown>;
  return (g[GLOBAL_STUDIO_PERSIST_KEY] as StudioPersistenceAdapter | null) ?? null;
}

export function setStudioPersistenceAdapter(adapter: StudioPersistenceAdapter | null): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g[GLOBAL_STUDIO_PERSIST_KEY] = adapter;
}

export function setStudioKeySecret(secret?: string | null): void {
  const g = globalThis as unknown as Record<string, unknown>;
  const trimmed = typeof secret === 'string' ? secret.trim() : '';
  g[GLOBAL_STUDIO_SECRET_OVERRIDE_KEY] = trimmed.length >= 16 ? trimmed : null;
}

interface NodeDiskModules {
  fs: {
    existsSync(p: string): boolean;
    mkdirSync(p: string, opts?: { recursive?: boolean }): void;
    readFileSync(p: string, enc: BufferEncoding): string;
    writeFileSync(p: string, data: string, opts?: { encoding?: BufferEncoding; mode?: number }): void;
  };
  os: { tmpdir(): string };
  path: { dirname(p: string): string; join(...paths: string[]): string };
}

function getNodeDiskModules(): NodeDiskModules | null {
  if (typeof process === 'undefined' || !process.versions?.node) return null;
  const loader = (
    process as unknown as { getBuiltinModule?: (id: string) => unknown }
  ).getBuiltinModule;
  if (typeof loader !== 'function') return null;
  try {
    const fsMod = loader('node:fs') as NodeDiskModules['fs'] | undefined;
    const osMod = loader('node:os') as NodeDiskModules['os'] | undefined;
    const pathMod = loader('node:path') as NodeDiskModules['path'] | undefined;
    if (!fsMod || !osMod || !pathMod) return null;
    return { fs: fsMod, os: osMod, path: pathMod };
  } catch {
    return null;
  }
}

function getNodeDiskFilePath(mods: NodeDiskModules): string | null {
  const g = globalThis as unknown as Record<string, unknown>;
  if (g[GLOBAL_SKIP_DISK_FOR_TESTS_KEY] === true && !process.env.ESP32_MCP_STATE_FILE) {
    return null;
  }
  if (process.env.ESP32_MCP_STATE_FILE) {
    return process.env.ESP32_MCP_STATE_FILE;
  }
  if (process.env.NODE_ENV === 'test') return null;
  return mods.path.join(mods.os.tmpdir(), 'esp32-studio-mcp-state.json');
}

function ensureNodeStateLoaded(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  if (g[GLOBAL_NODE_DISK_LOADED_KEY] === true) return;
  g[GLOBAL_NODE_DISK_LOADED_KEY] = true;

  // Skip Node filesystem persistence when Durable Object adapters are active
  if (getStudioPersistence() || getBridgePersistence()) return;
  const mods = getNodeDiskModules();
  if (!mods) return;
  const filePath = getNodeDiskFilePath(mods);
  if (!filePath) return;

  try {
    if (!mods.fs.existsSync(filePath)) return;
    const raw = mods.fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as {
      meta?: Record<string, string>;
      accounts?: StudioAccountRecord[];
      sessions?: SerializedBridgeSession[];
    };
    if (parsed.meta && typeof parsed.meta === 'object') {
      const meta = getStudioMetaMap();
      for (const [k, v] of Object.entries(parsed.meta)) {
        if (typeof v === 'string' && !meta.has(k)) meta.set(k, v);
      }
    }
    if (Array.isArray(parsed.accounts)) {
      hydrateStudioStore({ accounts: parsed.accounts });
    }
    if (Array.isArray(parsed.sessions)) {
      hydrateBridgeSessions(parsed.sessions);
    }
  } catch {
    // Ignore unreadable state file or Workers FS stub
  }
}

function flushNodeDiskState(): void {
  if (getStudioPersistence() || getBridgePersistence()) return;
  const mods = getNodeDiskModules();
  if (!mods) return;
  const filePath = getNodeDiskFilePath(mods);
  if (!filePath) return;

  try {
    mods.fs.mkdirSync(mods.path.dirname(filePath), { recursive: true });
    const sessions: SerializedBridgeSession[] = [];
    for (const s of getSessionMap().values()) {
      sessions.push({
        sessionId: s.sessionId,
        tokenHashHex: s.tokenHash.toString('hex'),
        ownerUid: s.ownerUid,
        createdAt: s.createdAt,
        lastHeartbeatAt: s.lastHeartbeatAt,
        projectName: s.projectName,
      });
    }
    const metaObj: Record<string, string> = {};
    for (const [k, v] of getStudioMetaMap().entries()) {
      metaObj[k] = v;
    }
    const payload = JSON.stringify({
      meta: metaObj,
      accounts: Array.from(getStudioAccountMap().values()),
      sessions,
    });
    mods.fs.writeFileSync(filePath, payload, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Ignore readonly or Workers FS stub
  }
}

export function hydrateStudioStore(snapshot: {
  meta?: Record<string, string>;
  accounts?: StudioAccountRecord[];
}): void {
  if (snapshot.meta) {
    const meta = getStudioMetaMap();
    for (const [k, v] of Object.entries(snapshot.meta)) {
      if (typeof v === 'string') meta.set(k, v);
    }
  }
  if (Array.isArray(snapshot.accounts)) {
    const accounts = getStudioAccountMap();
    for (const acc of snapshot.accounts) {
      if (!acc || !FIREBASE_UID_RE.test(acc.uid)) continue;
      accounts.set(acc.uid, {
        uid: acc.uid,
        keyEpoch: Math.max(1, Number(acc.keyEpoch) || 1),
        activeBridgeSessionId: acc.activeBridgeSessionId ?? null,
        updatedAt: Number(acc.updatedAt) || Date.now(),
      });
    }
  }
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
      ownerUid: s.ownerUid ?? null,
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
  getStudioAccountMap().clear();
  getStudioMetaMap().clear();
  getCaptureMap().clear();
  const g = globalThis as unknown as Record<string, unknown>;
  g[GLOBAL_STUDIO_SECRET_OVERRIDE_KEY] = null;
  g[GLOBAL_NODE_DISK_LOADED_KEY] = false;
  g[GLOBAL_SKIP_DISK_FOR_TESTS_KEY] = true;
  setBridgePersistenceAdapter(null);
  setStudioPersistenceAdapter(null);
  setCapturePersistenceAdapter(null);
}

function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

function getOrCreateStudioKeySecret(): string {
  ensureNodeStateLoaded();
  const g = globalThis as unknown as Record<string, unknown>;
  const override = g[GLOBAL_STUDIO_SECRET_OVERRIDE_KEY];
  if (typeof override === 'string' && override.length >= 16) {
    return override;
  }
  if (typeof process !== 'undefined' && typeof process.env?.MCP_KEY_SECRET === 'string') {
    const envSecret = process.env.MCP_KEY_SECRET.trim();
    if (envSecret.length >= 16) return envSecret;
  }
  const meta = getStudioMetaMap();
  const existing = meta.get('hmac_secret');
  if (existing && existing.length >= 32) {
    return existing;
  }
  const generated = randomBytes(32).toString('hex');
  meta.set('hmac_secret', generated);
  getStudioPersistence()?.saveMeta('hmac_secret', generated);
  flushNodeDiskState();
  return generated;
}

function ensureStudioAccount(uid: string): StudioAccountRecord {
  ensureNodeStateLoaded();
  if (!FIREBASE_UID_RE.test(uid)) {
    throw new Error('Invalid Firebase UID');
  }
  const accounts = getStudioAccountMap();
  const existing = accounts.get(uid);
  if (existing) return existing;

  const created: StudioAccountRecord = {
    uid,
    keyEpoch: 1,
    activeBridgeSessionId: null,
    updatedAt: Date.now(),
  };
  accounts.set(uid, created);
  getStudioPersistence()?.saveAccount(created);
  flushNodeDiskState();
  return created;
}

function signPermanentStudioKey(uid: string, epoch: number): string {
  const secret = getOrCreateStudioKeySecret();
  const uidB64 = Buffer.from(uid, 'utf8').toString('base64url');
  const payload = `${uidB64}.${epoch}`;
  const sig = createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
  return `esp32k_${payload}.${sig}`;
}

export function getOrCreateStudioKeyForUser(uid: string): {
  key: string;
  uid: string;
  keyEpoch: number;
  activeBridgeSessionId: string | null;
} {
  const account = ensureStudioAccount(uid);
  return {
    key: signPermanentStudioKey(account.uid, account.keyEpoch),
    uid: account.uid,
    keyEpoch: account.keyEpoch,
    activeBridgeSessionId: account.activeBridgeSessionId,
  };
}

export function rotateStudioKeyForUser(uid: string): {
  key: string;
  uid: string;
  keyEpoch: number;
  activeBridgeSessionId: string | null;
} {
  const account = ensureStudioAccount(uid);
  account.keyEpoch += 1;
  account.updatedAt = Date.now();
  getStudioPersistence()?.saveAccount(account);
  flushNodeDiskState();
  return {
    key: signPermanentStudioKey(account.uid, account.keyEpoch),
    uid: account.uid,
    keyEpoch: account.keyEpoch,
    activeBridgeSessionId: account.activeBridgeSessionId,
  };
}

export function verifyPermanentStudioKey(
  token: string | null | undefined,
): { uid: string; keyEpoch: number } | null {
  if (!token || typeof token !== 'string' || !token.startsWith('esp32k_')) return null;
  ensureNodeStateLoaded();
  const body = token.trim().slice('esp32k_'.length);
  const parts = body.split('.');
  if (parts.length !== 3) return null;
  const [uidB64, epochStr, sigB64] = parts;
  if (!uidB64 || !epochStr || !sigB64 || !/^\d+$/.test(epochStr)) return null;

  let uid: string;
  try {
    uid = Buffer.from(uidB64, 'base64url').toString('utf8');
  } catch {
    return null;
  }
  if (!FIREBASE_UID_RE.test(uid)) return null;

  const epoch = Number(epochStr);
  if (!Number.isSafeInteger(epoch) || epoch < 1) return null;

  const secret = getOrCreateStudioKeySecret();
  const expectedSig = createHmac('sha256', secret)
    .update(`${uidB64}.${epochStr}`, 'utf8')
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64, 'utf8');
  const expBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  const account = getStudioAccountMap().get(uid);
  const currentEpoch = account?.keyEpoch ?? 1;
  if (epoch !== currentEpoch) {
    return null;
  }
  return { uid, keyEpoch: epoch };
}

export function setActiveBridgeForUser(uid: string, sessionId: string | null): void {
  const account = ensureStudioAccount(uid);
  account.activeBridgeSessionId = sessionId;
  account.updatedAt = Date.now();
  getStudioPersistence()?.saveAccount(account);
  flushNodeDiskState();
}

export function resolveBridgeSessionForUser(uid: string): BridgeSessionRecord | null {
  ensureNodeStateLoaded();
  pruneExpiredSessions();
  const sessions = getSessionMap();
  const account = getStudioAccountMap().get(uid);
  if (account?.activeBridgeSessionId) {
    const active = sessions.get(account.activeBridgeSessionId);
    if (active) return active;
  }
  // Fallback: pick newest live bridge session owned by this Firebase user
  let newest: BridgeSessionRecord | null = null;
  for (const s of sessions.values()) {
    if (s.ownerUid === uid && (!newest || s.lastHeartbeatAt > newest.lastHeartbeatAt)) {
      newest = s;
    }
  }
  return newest;
}

function pruneExpiredSessions(): void {
  ensureNodeStateLoaded();
  const map = getSessionMap();
  const clientMap = getClientSessionMap();
  const now = Date.now();
  let mutated = false;
  for (const [id, sess] of map.entries()) {
    if (now - sess.lastHeartbeatAt > SESSION_TTL_MS) {
      mutated = true;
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
      for (const acc of getStudioAccountMap().values()) {
        if (acc.activeBridgeSessionId === id) {
          acc.activeBridgeSessionId = null;
          getStudioPersistence()?.saveAccount(acc);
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
  if (mutated) flushNodeDiskState();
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

export function createBridgeSession(
  projectName = 'ESP32 Studio',
  ownerUid: string | null = null,
): {
  sessionId: string;
  sessionToken: string;
  createdAt: number;
  ownerUid: string | null;
} {
  pruneExpiredSessions();
  const sessionId = `sess_${randomBytes(10).toString('hex')}`;
  const sessionToken = `mcp_${randomBytes(24).toString('hex')}`;
  const now = Date.now();

  const tokenHash = hashToken(sessionToken);
  const cleanProjectName = projectName.slice(0, 120);
  const cleanUid = ownerUid && FIREBASE_UID_RE.test(ownerUid) ? ownerUid : null;

  getSessionMap().set(sessionId, {
    sessionId,
    tokenHash,
    ownerUid: cleanUid,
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
    ownerUid: cleanUid,
    createdAt: now,
    lastHeartbeatAt: now,
    projectName: cleanProjectName,
  });

  if (cleanUid) {
    setActiveBridgeForUser(cleanUid, sessionId);
  } else {
    flushNodeDiskState();
  }

  return { sessionId, sessionToken, createdAt: now, ownerUid: cleanUid };
}

export function registerActiveTabBridgeSession(params: {
  existingCookieToken?: string | null;
  ownerUid?: string | null;
  projectName?: string;
  forceNew?: boolean;
}): {
  resumed: boolean;
  sessionId: string;
  sessionToken: string;
  createdAt: number;
  ownerUid: string | null;
} {
  const cleanUid = params.ownerUid && FIREBASE_UID_RE.test(params.ownerUid) ? params.ownerUid : null;
  const projectName = (params.projectName || 'ESP32 Studio').slice(0, 120);

  if (params.forceNew !== true && params.existingCookieToken) {
    const existingSess = authenticateBridgeToken(params.existingCookieToken);
    if (existingSess && (!existingSess.ownerUid || !cleanUid || existingSess.ownerUid === cleanUid)) {
      let dirty = false;
      if (cleanUid && existingSess.ownerUid !== cleanUid) {
        existingSess.ownerUid = cleanUid;
        dirty = true;
      }
      if (cleanUid) {
        setActiveBridgeForUser(cleanUid, existingSess.sessionId);
      }
      if (dirty) {
        getBridgePersistence()?.saveSession({
          sessionId: existingSess.sessionId,
          tokenHashHex: existingSess.tokenHash.toString('hex'),
          ownerUid: existingSess.ownerUid,
          createdAt: existingSess.createdAt,
          lastHeartbeatAt: existingSess.lastHeartbeatAt,
          projectName: existingSess.projectName,
        });
        flushNodeDiskState();
      }
      touchBridgeSession(existingSess);
      return {
        resumed: true,
        sessionId: existingSess.sessionId,
        sessionToken: params.existingCookieToken,
        createdAt: existingSess.createdAt,
        ownerUid: existingSess.ownerUid,
      };
    }
  }

  const created = createBridgeSession(projectName, cleanUid);
  return {
    resumed: false,
    ...created,
  };
}

export function touchBridgeSession(sess: BridgeSessionRecord): void {
  const now = Date.now();
  const shouldPersist = now - sess.lastHeartbeatAt > 60_000;
  sess.lastHeartbeatAt = now;
  if (shouldPersist) {
    getBridgePersistence()?.saveSession({
      sessionId: sess.sessionId,
      tokenHashHex: sess.tokenHash.toString('hex'),
      ownerUid: sess.ownerUid,
      createdAt: sess.createdAt,
      lastHeartbeatAt: sess.lastHeartbeatAt,
      projectName: sess.projectName,
    });
    flushNodeDiskState();
  }
}

export function authenticateBridgeToken(token: string | null | undefined): BridgeSessionRecord | null {
  if (!token || typeof token !== 'string' || token.length < 16) return null;
  ensureNodeStateLoaded();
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
  if (sess.ownerUid) {
    const acc = getStudioAccountMap().get(sess.ownerUid);
    if (acc && acc.activeBridgeSessionId === sess.sessionId) {
      acc.activeBridgeSessionId = null;
      acc.updatedAt = Date.now();
      getStudioPersistence()?.saveAccount(acc);
    }
  }
  revokeBridgeFromOAuthTokens(sess.sessionId);
  flushNodeDiskState();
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

const STATELESS_INSPECT_SECTIONS = new Set([
  'catalog',
  'list_catalog_and_pinouts',
  'hardware_link',
  'link_hardware_board',
]);

function canRunStudioInspectStatelessly(toolArgs: Record<string, unknown>): boolean {
  const include = Array.isArray(toolArgs.include) ? toolArgs.include : ['workspace'];
  if (include.length === 0) return false;
  return include.every((sec) => STATELESS_INSPECT_SECTIONS.has(String(sec).trim().toLowerCase()));
}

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

interface BridgeResolution {
  session: BridgeSessionRecord | null;
  authKind: 'permanent_key' | 'oauth' | 'ephemeral_token' | 'mcp_session' | 'none';
  permanentKeyInvalid?: boolean;
  verifiedUid?: string;
}

function resolveBridgeWithDetails(
  ctx: McpJsonRpcContext,
  argToken?: unknown,
): BridgeResolution {
  const tryToken = (raw: string | null | undefined): BridgeResolution | null => {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith('esp32k_')) {
      const verified = verifyPermanentStudioKey(trimmed);
      if (!verified) {
        return { session: null, authKind: 'permanent_key', permanentKeyInvalid: true };
      }
      return {
        session: resolveBridgeSessionForUser(verified.uid),
        authKind: 'permanent_key',
        verifiedUid: verified.uid,
      };
    }

    if (trimmed.startsWith('mcpoa_')) {
      const oauthRec = authenticateOAuthAccessToken(trimmed);
      if (oauthRec) {
        if (oauthRec.ownerUid) {
          const byUid = resolveBridgeSessionForUser(oauthRec.ownerUid);
          if (byUid) {
            return { session: byUid, authKind: 'oauth', verifiedUid: oauthRec.ownerUid };
          }
        }
        if (oauthRec.boundBridgeSessionId) {
          const bound = getSessionMap().get(oauthRec.boundBridgeSessionId) ?? null;
          if (bound) {
            return { session: bound, authKind: 'oauth', verifiedUid: oauthRec.ownerUid ?? undefined };
          }
        }
        return { session: null, authKind: 'oauth', verifiedUid: oauthRec.ownerUid ?? undefined };
      }
    }

    const byEphemeral = authenticateBridgeToken(trimmed);
    if (byEphemeral) {
      return { session: byEphemeral, authKind: 'ephemeral_token', verifiedUid: byEphemeral.ownerUid ?? undefined };
    }
    return null;
  };

  if (typeof argToken === 'string' && argToken.trim().length >= 16) {
    const res = tryToken(argToken);
    if (res) return res;
  }
  const fromHeader = tryToken(ctx.sessionToken);
  if (fromHeader) return fromHeader;

  const clientSess = getMcpClientSession(ctx.mcpSessionId);
  if (clientSess?.boundBridgeSessionId) {
    return {
      session: getSessionMap().get(clientSess.boundBridgeSessionId) ?? null,
      authKind: 'mcp_session',
    };
  }
  return { session: null, authKind: 'none' };
}

function resolveActiveBridgeSession(
  ctx: McpJsonRpcContext,
  argToken?: unknown,
): BridgeSessionRecord | null {
  return resolveBridgeWithDetails(ctx, argToken).session;
}

function finalizeToolResultContent(
  result: StudioCommandResult,
  publicOrigin?: string | null,
): Array<Record<string, unknown>> {
  let responseData = result.data;
  let inlineImageBase64: string | null = null;
  let inlineMimeType: 'image/png' | 'image/jpeg' = 'image/png';

  if (typeof result.data.imageDataUrl === 'string') {
    const isPng = result.data.imageDataUrl.startsWith('data:image/png;base64,');
    const isJpeg = result.data.imageDataUrl.startsWith('data:image/jpeg;base64,');
    if (isPng || isJpeg) {
      inlineMimeType = isJpeg ? 'image/jpeg' : 'image/png';
      inlineImageBase64 = result.data.imageDataUrl.slice(
        result.data.imageDataUrl.indexOf(',') + 1,
      );
      const savedCapture = isPng ? saveCapturedViewportPng(result.data.imageDataUrl) : null;
      const cleanOrigin = publicOrigin?.replace(/\/+$/, '') || '';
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
  if (inlineImageBase64) {
    content.push({
      type: 'image',
      mimeType: inlineMimeType,
      data: inlineImageBase64,
    });
  }
  return content;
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
    const preBoundBridge = resolveActiveBridgeSession(ctx);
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
            'ESP32 Studio MCP Server (2 Batch Gateway Tools): Use studio_inspect to inspect workspace state, catalog/pinouts, MNA circuit audit, debug telemetry, or capture a 3D viewport PNG, and use studio_execute to batch-apply 3D layout, wiring, firmware, simulation assertions, and STL enclosure CAD changes sequentially in one call. When imageUrl and markdownImage are returned, embed markdownImage directly in your reply so the user sees the 3D screenshot inline.',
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
          tools: MCP_TOOL_DEFINITIONS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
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
                text: `Build "${goal}" in ESP32 Studio: first call studio_inspect with include:["catalog","workspace"] to see available pins and current scene, then call studio_execute with a batched actions array (upsert_components, set_wiring, update_firmware, compile_firmware, run_test_scenario, design_enclosure, capture_3d_viewport).`,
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
        'studio_inspect',
        { include: ['catalog'] },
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
                text: JSON.stringify(res.data.catalog ?? res.data),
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
                'Live workspace resource requires an active ESP32 Studio browser tab. Connect with Authorization: Bearer <Permanent Studio Key> (esp32k_...), ?key=<KEY>, or OAuth.',
            },
          },
        };
      }
      const res = await dispatchToolToBridgeRecord(activeBridge, 'studio_inspect', {
        include: ['workspace'],
      });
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
                text: JSON.stringify(res.data.workspace ?? res.data),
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

    const resolution = resolveBridgeWithDetails(ctx, toolArgs.sessionToken);
    if (resolution.permanentKeyInvalid) {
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
                    'Invalid or rotated Permanent Studio Key (esp32k_...). Copy your current Permanent Studio Key from ESP32 Studio -> MCP AI.',
                }),
              },
            ],
            isError: true,
          },
        },
      };
    }

    if (resolution.session) {
      try {
        const sanitizedArgs = { ...toolArgs };
        delete sanitizedArgs.sessionToken;
        const result = await dispatchToolToBridgeRecord(resolution.session, toolName, sanitizedArgs);
        const content = finalizeToolResultContent(result, ctx.publicOrigin);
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

    // Without an attached browser tab, allow read-only stateless catalog/hardware_link inspect queries
    if (toolName === 'studio_inspect' && canRunStudioInspectStatelessly(toolArgs)) {
      const result = await executeStudioCommand(
        buildStatelessDefaultSnapshot(),
        'studio_inspect',
        toolArgs,
      );
      return {
        mcpSessionId: activeMcpSessionId,
        protocolVersion: activeProtocolVersion,
        response: {
          jsonrpc: '2.0',
          id,
          result: {
            content: finalizeToolResultContent(result, ctx.publicOrigin),
            isError: !result.ok,
          },
        },
      };
    }

    const errorMessage =
      resolution.authKind === 'permanent_key' && resolution.verifiedUid
        ? 'Your Permanent Studio Key is valid, but no live ESP32 Studio tab is open/signed in right now. Open ESP32 Studio with the same Firebase account and your latest tab will auto-connect immediately.'
        : 'Live 3D Studio workspace is not attached yet. Sign into ESP32 Studio and configure your Permanent Studio Key (Authorization: Bearer esp32k_... or /mcp?key=esp32k_...) once, or open the Studio tab in the same browser using OAuth / MCP Bridge.';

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
                error: errorMessage,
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
