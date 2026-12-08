declare module 'cloudflare:workers' {
  export interface SqlStorageCursor<T extends Record<string, unknown> = Record<string, unknown>> {
    toArray(): T[];
    one(): T;
  }

  export interface SqlStorage {
    exec<T extends Record<string, unknown> = Record<string, unknown>>(
      query: string,
      ...bindings: unknown[]
    ): SqlStorageCursor<T>;
  }

  export interface DurableObjectStorage {
    sql: SqlStorage;
  }

  export interface DurableObjectState {
    storage: DurableObjectStorage;
    blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
  }

  export abstract class DurableObject<Env = Record<string, unknown>> {
    protected readonly ctx: DurableObjectState;
    protected readonly env: Env;
    constructor(ctx: DurableObjectState, env: Env);
    fetch?(request: Request): Response | Promise<Response>;
  }
}
