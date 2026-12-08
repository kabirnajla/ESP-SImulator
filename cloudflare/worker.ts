import { DurableObject } from 'cloudflare:workers';
import {
  hydrateBridgeSessions,
  hydrateStudioStore,
  setBridgePersistenceAdapter,
  setCapturePersistenceAdapter,
  setStudioKeySecret,
  setStudioPersistenceAdapter,
  type SerializedBridgeSession,
  type StoredViewportCapture,
  type StudioAccountRecord,
} from '../lib/mcpBridgeStore';
import {
  hydrateOAuthStore,
  setOAuthPersistenceAdapter,
  type SerializedOAuthAccessToken,
  type SerializedOAuthClient,
  type SerializedOAuthRefreshToken,
} from '../lib/mcpOAuthStore';
import { handleMcpWorkerRequest, isMcpWorkerRoute } from '../lib/mcpWorkerHandler';

interface CloudflareFetcher {
  fetch(request: Request): Promise<Response>;
}

interface CloudflareDurableObjectId {
  toString(): string;
}

interface CloudflareDurableObjectStub {
  fetch(request: Request): Promise<Response>;
}

interface CloudflareDurableObjectNamespace {
  idFromName(name: string): CloudflareDurableObjectId;
  get(id: CloudflareDurableObjectId): CloudflareDurableObjectStub;
}

export interface CloudflareEnv {
  ASSETS: CloudflareFetcher;
  MCP_HUB: CloudflareDurableObjectNamespace;
  MCP_KEY_SECRET?: string;
}

const SINGLETON_HUB_NAME = 'esp32-studio-mcp-hub-v1';

interface ClientRow extends Record<string, unknown> {
  client_id: string;
  client_secret_hash_hex: string | null;
  client_name: string;
  redirect_uris_json: string;
  token_endpoint_auth_method: 'none' | 'client_secret_post' | 'client_secret_basic';
  created_at: number;
}

interface AccessTokenRow extends Record<string, unknown> {
  token_hash_hex: string;
  token_id: string;
  client_id: string;
  scope: string;
  bound_bridge_session_id: string | null;
  owner_uid?: string | null;
  expires_at: number;
}

interface RefreshTokenRow extends Record<string, unknown> {
  token_hash_hex: string;
  client_id: string;
  scope: string;
  bound_bridge_session_id: string | null;
  owner_uid?: string | null;
  expires_at: number;
}

interface BridgeSessionRow extends Record<string, unknown> {
  session_id: string;
  token_hash_hex: string;
  owner_uid?: string | null;
  created_at: number;
  last_heartbeat_at: number;
  project_name: string;
}

interface StudioAccountRow extends Record<string, unknown> {
  uid: string;
  key_epoch: number;
  active_bridge_session_id: string | null;
  updated_at: number;
}

interface StudioMetaRow extends Record<string, unknown> {
  key: string;
  value: string;
}

interface CaptureRow extends Record<string, unknown> {
  capture_id: string;
  png_base64: string;
  created_at: number;
  expires_at: number;
}

/**
 * SQLite-backed Durable Object (Cloudflare Workers Free Plan compatible)
 * hosting the shared MCP 2025-03-26 Streamable HTTP server, OAuth 2.1 + PKCE + DCR store,
 * persistent live browser bridge sessions, and hosted 3D viewport PNG captures.
 */
export class McpHubDurableObject extends DurableObject<CloudflareEnv> {
  private initialized = false;

  constructor(ctx: ConstructorParameters<typeof DurableObject<CloudflareEnv>>[0], env: CloudflareEnv) {
    super(ctx, env);
    void this.ctx.blockConcurrencyWhile(async () => {
      this.ensureInitialized();
    });
  }

  private ensureInitialized(): void {
    if (this.initialized) return;
    const sql = this.ctx.storage.sql;

    sql.exec(`
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        client_secret_hash_hex TEXT,
        client_name TEXT NOT NULL,
        redirect_uris_json TEXT NOT NULL,
        token_endpoint_auth_method TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);

    sql.exec(`
      CREATE TABLE IF NOT EXISTS oauth_access_tokens (
        token_hash_hex TEXT PRIMARY KEY,
        token_id TEXT NOT NULL,
        client_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        bound_bridge_session_id TEXT,
        owner_uid TEXT,
        expires_at INTEGER NOT NULL
      );
    `);

    sql.exec(`
      CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
        token_hash_hex TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        bound_bridge_session_id TEXT,
        owner_uid TEXT,
        expires_at INTEGER NOT NULL
      );
    `);

    sql.exec(`
      CREATE TABLE IF NOT EXISTS bridge_sessions (
        session_id TEXT PRIMARY KEY,
        token_hash_hex TEXT NOT NULL,
        owner_uid TEXT,
        created_at INTEGER NOT NULL,
        last_heartbeat_at INTEGER NOT NULL,
        project_name TEXT NOT NULL
      );
    `);

    sql.exec(`
      CREATE TABLE IF NOT EXISTS studio_accounts (
        uid TEXT PRIMARY KEY,
        key_epoch INTEGER NOT NULL,
        active_bridge_session_id TEXT,
        updated_at INTEGER NOT NULL
      );
    `);

    sql.exec(`
      CREATE TABLE IF NOT EXISTS studio_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    // Backfill owner_uid columns on pre-existing Durable Object SQLite tables safely
    for (const stmt of [
      'ALTER TABLE oauth_access_tokens ADD COLUMN owner_uid TEXT',
      'ALTER TABLE oauth_refresh_tokens ADD COLUMN owner_uid TEXT',
      'ALTER TABLE bridge_sessions ADD COLUMN owner_uid TEXT',
    ]) {
      try {
        sql.exec(stmt);
      } catch {
        // Column already exists
      }
    }

    sql.exec(`
      CREATE TABLE IF NOT EXISTS mcp_captures (
        capture_id TEXT PRIMARY KEY,
        png_base64 TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);

    setStudioKeySecret(this.env.MCP_KEY_SECRET);

    const now = Date.now();
    sql.exec('DELETE FROM oauth_access_tokens WHERE expires_at <= ?', now);
    sql.exec('DELETE FROM oauth_refresh_tokens WHERE expires_at <= ?', now);
    sql.exec('DELETE FROM bridge_sessions WHERE last_heartbeat_at <= ?', now - 24 * 60 * 60 * 1000);
    sql.exec('DELETE FROM mcp_captures WHERE expires_at <= ?', now);

    const clientRows = sql.exec<ClientRow>('SELECT * FROM oauth_clients').toArray();
    const accessRows = sql.exec<AccessTokenRow>('SELECT * FROM oauth_access_tokens').toArray();
    const refreshRows = sql.exec<RefreshTokenRow>('SELECT * FROM oauth_refresh_tokens').toArray();
    const bridgeRows = sql.exec<BridgeSessionRow>('SELECT * FROM bridge_sessions').toArray();
    const accountRows = sql.exec<StudioAccountRow>('SELECT * FROM studio_accounts').toArray();
    const metaRows = sql.exec<StudioMetaRow>('SELECT * FROM studio_meta').toArray();

    const clients: SerializedOAuthClient[] = clientRows.map((r) => {
      let redirectUris: string[] = [];
      try {
        const parsed = JSON.parse(r.redirect_uris_json);
        if (Array.isArray(parsed)) {
          redirectUris = parsed.filter((u): u is string => typeof u === 'string');
        }
      } catch {
        redirectUris = [];
      }
      return {
        clientId: r.client_id,
        clientSecretHashHex: r.client_secret_hash_hex ?? null,
        clientName: r.client_name,
        redirectUris,
        tokenEndpointAuthMethod: r.token_endpoint_auth_method,
        createdAt: Number(r.created_at),
      };
    });

    const accessTokens: SerializedOAuthAccessToken[] = accessRows.map((r) => ({
      tokenHashHex: r.token_hash_hex,
      tokenId: r.token_id,
      clientId: r.client_id,
      scope: r.scope,
      boundBridgeSessionId: r.bound_bridge_session_id ?? null,
      ownerUid: r.owner_uid ?? null,
      expiresAt: Number(r.expires_at),
    }));

    const refreshTokens: SerializedOAuthRefreshToken[] = refreshRows.map((r) => ({
      tokenHashHex: r.token_hash_hex,
      clientId: r.client_id,
      scope: r.scope,
      boundBridgeSessionId: r.bound_bridge_session_id ?? null,
      ownerUid: r.owner_uid ?? null,
      expiresAt: Number(r.expires_at),
    }));

    const bridgeSessions: SerializedBridgeSession[] = bridgeRows.map((r) => ({
      sessionId: r.session_id,
      tokenHashHex: r.token_hash_hex,
      ownerUid: r.owner_uid ?? null,
      createdAt: Number(r.created_at),
      lastHeartbeatAt: Number(r.last_heartbeat_at),
      projectName: r.project_name,
    }));

    const studioMeta: Record<string, string> = {};
    for (const row of metaRows) {
      studioMeta[row.key] = row.value;
    }
    const studioAccounts: StudioAccountRecord[] = accountRows.map((r) => ({
      uid: r.uid,
      keyEpoch: Number(r.key_epoch) || 1,
      activeBridgeSessionId: r.active_bridge_session_id ?? null,
      updatedAt: Number(r.updated_at) || now,
    }));

    setOAuthPersistenceAdapter({
      saveClient(client) {
        sql.exec(
          `INSERT OR REPLACE INTO oauth_clients
            (client_id, client_secret_hash_hex, client_name, redirect_uris_json, token_endpoint_auth_method, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          client.clientId,
          client.clientSecretHashHex,
          client.clientName,
          JSON.stringify(client.redirectUris),
          client.tokenEndpointAuthMethod,
          client.createdAt,
        );
      },
      deleteClient(clientId) {
        sql.exec('DELETE FROM oauth_clients WHERE client_id = ?', clientId);
      },
      saveAccessToken(token) {
        sql.exec(
          `INSERT OR REPLACE INTO oauth_access_tokens
            (token_hash_hex, token_id, client_id, scope, bound_bridge_session_id, owner_uid, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          token.tokenHashHex,
          token.tokenId,
          token.clientId,
          token.scope,
          token.boundBridgeSessionId,
          token.ownerUid ?? null,
          token.expiresAt,
        );
      },
      deleteAccessToken(tokenHashHex) {
        sql.exec('DELETE FROM oauth_access_tokens WHERE token_hash_hex = ?', tokenHashHex);
      },
      saveRefreshToken(token) {
        sql.exec(
          `INSERT OR REPLACE INTO oauth_refresh_tokens
            (token_hash_hex, client_id, scope, bound_bridge_session_id, owner_uid, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          token.tokenHashHex,
          token.clientId,
          token.scope,
          token.boundBridgeSessionId,
          token.ownerUid ?? null,
          token.expiresAt,
        );
      },
      deleteRefreshToken(tokenHashHex) {
        sql.exec('DELETE FROM oauth_refresh_tokens WHERE token_hash_hex = ?', tokenHashHex);
      },
      clearBridgeBindings(bridgeSessionId) {
        sql.exec(
          'UPDATE oauth_access_tokens SET bound_bridge_session_id = NULL WHERE bound_bridge_session_id = ?',
          bridgeSessionId,
        );
        sql.exec(
          'UPDATE oauth_refresh_tokens SET bound_bridge_session_id = NULL WHERE bound_bridge_session_id = ?',
          bridgeSessionId,
        );
      },
    });

    setBridgePersistenceAdapter({
      saveSession(session) {
        sql.exec(
          `INSERT OR REPLACE INTO bridge_sessions
            (session_id, token_hash_hex, owner_uid, created_at, last_heartbeat_at, project_name)
           VALUES (?, ?, ?, ?, ?, ?)`,
          session.sessionId,
          session.tokenHashHex,
          session.ownerUid ?? null,
          session.createdAt,
          session.lastHeartbeatAt,
          session.projectName,
        );
      },
      deleteSession(sessionId) {
        sql.exec('DELETE FROM bridge_sessions WHERE session_id = ?', sessionId);
      },
    });

    setStudioPersistenceAdapter({
      saveAccount(account) {
        sql.exec(
          `INSERT OR REPLACE INTO studio_accounts
            (uid, key_epoch, active_bridge_session_id, updated_at)
           VALUES (?, ?, ?, ?)`,
          account.uid,
          account.keyEpoch,
          account.activeBridgeSessionId,
          account.updatedAt,
        );
      },
      saveMeta(key, value) {
        sql.exec(
          `INSERT OR REPLACE INTO studio_meta (key, value) VALUES (?, ?)`,
          key,
          value,
        );
      },
    });

    hydrateOAuthStore({ clients, accessTokens, refreshTokens });
    hydrateStudioStore({ meta: studioMeta, accounts: studioAccounts });
    hydrateBridgeSessions(bridgeSessions);

    setCapturePersistenceAdapter({
      saveCapture(capture) {
        const pngBase64 = Buffer.from(
          capture.pngBytes.buffer,
          capture.pngBytes.byteOffset,
          capture.pngBytes.byteLength,
        ).toString('base64');
        sql.exec(
          `INSERT OR REPLACE INTO mcp_captures
            (capture_id, png_base64, created_at, expires_at)
           VALUES (?, ?, ?, ?)`,
          capture.captureId,
          pngBase64,
          capture.createdAt,
          capture.expiresAt,
        );
        // Keep SQLite capture table compact (max 20 newest captures)
        sql.exec(
          `DELETE FROM mcp_captures
           WHERE capture_id NOT IN (
             SELECT capture_id FROM mcp_captures ORDER BY created_at DESC LIMIT 20
           )`,
        );
      },
      deleteCapture(captureId) {
        sql.exec('DELETE FROM mcp_captures WHERE capture_id = ?', captureId);
      },
      getCapture(captureId): StoredViewportCapture | null {
        const rows = sql
          .exec<CaptureRow>('SELECT * FROM mcp_captures WHERE capture_id = ? LIMIT 1', captureId)
          .toArray();
        const row = rows[0];
        if (!row) return null;
        const buf = Buffer.from(row.png_base64, 'base64');
        return {
          captureId: row.capture_id,
          pngBytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
          createdAt: Number(row.created_at),
          expiresAt: Number(row.expires_at),
        };
      },
    });

    this.initialized = true;
  }

  async fetch(request: Request): Promise<Response> {
    this.ensureInitialized();
    const res = await handleMcpWorkerRequest(request);
    if (res) return res;
    return new Response(JSON.stringify({ ok: false, error: 'Not Found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}

const worker = {
  async fetch(request: Request, env: CloudflareEnv): Promise<Response> {
    const url = new URL(request.url);
    if (isMcpWorkerRoute(url.pathname)) {
      const id = env.MCP_HUB.idFromName(SINGLETON_HUB_NAME);
      const stub = env.MCP_HUB.get(id);
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

export default worker;
