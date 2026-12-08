import { DurableObject } from 'cloudflare:workers';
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
  expires_at: number;
}

interface RefreshTokenRow extends Record<string, unknown> {
  token_hash_hex: string;
  client_id: string;
  scope: string;
  bound_bridge_session_id: string | null;
  expires_at: number;
}

/**
 * SQLite-backed Durable Object (Cloudflare Workers Free Plan compatible)
 * hosting the shared MCP 2025-03-26 Streamable HTTP server, OAuth 2.1 + PKCE + DCR store,
 * and live browser bridge long-poll coordinator.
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
        expires_at INTEGER NOT NULL
      );
    `);

    sql.exec(`
      CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
        token_hash_hex TEXT PRIMARY KEY,
        client_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        bound_bridge_session_id TEXT,
        expires_at INTEGER NOT NULL
      );
    `);

    const now = Date.now();
    sql.exec('DELETE FROM oauth_access_tokens WHERE expires_at <= ?', now);
    sql.exec('DELETE FROM oauth_refresh_tokens WHERE expires_at <= ?', now);

    const clientRows = sql.exec<ClientRow>('SELECT * FROM oauth_clients').toArray();
    const accessRows = sql.exec<AccessTokenRow>('SELECT * FROM oauth_access_tokens').toArray();
    const refreshRows = sql.exec<RefreshTokenRow>('SELECT * FROM oauth_refresh_tokens').toArray();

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
      expiresAt: Number(r.expires_at),
    }));

    const refreshTokens: SerializedOAuthRefreshToken[] = refreshRows.map((r) => ({
      tokenHashHex: r.token_hash_hex,
      clientId: r.client_id,
      scope: r.scope,
      boundBridgeSessionId: r.bound_bridge_session_id ?? null,
      expiresAt: Number(r.expires_at),
    }));

    hydrateOAuthStore({ clients, accessTokens, refreshTokens });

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
            (token_hash_hex, token_id, client_id, scope, bound_bridge_session_id, expires_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          token.tokenHashHex,
          token.tokenId,
          token.clientId,
          token.scope,
          token.boundBridgeSessionId,
          token.expiresAt,
        );
      },
      deleteAccessToken(tokenHashHex) {
        sql.exec('DELETE FROM oauth_access_tokens WHERE token_hash_hex = ?', tokenHashHex);
      },
      saveRefreshToken(token) {
        sql.exec(
          `INSERT OR REPLACE INTO oauth_refresh_tokens
            (token_hash_hex, client_id, scope, bound_bridge_session_id, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
          token.tokenHashHex,
          token.clientId,
          token.scope,
          token.boundBridgeSessionId,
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
