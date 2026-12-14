export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  ENVIRONMENT: "local" | "staging" | "production";
  /** Shared secret the engine uses for /ingest. Set with `wrangler secret put INGEST_TOKEN` (or .dev.vars locally). */
  INGEST_TOKEN?: string;
}

export interface Vars {
  actor: string;
  requestId: string;
  /** set when the caller authenticated with an API key */
  keyId?: string;
  scopes?: string[];
}

export type AppEnv = { Bindings: Env; Variables: Vars };
