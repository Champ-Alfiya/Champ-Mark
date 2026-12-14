/** API keys: "hub_" + 40 random base62 characters. Stored as a SHA-256 hash (keys are long and random, so a fast
 *  hash is appropriate); looked up by an 8-character prefix, then compared in constant time. */
import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "./env";
import { safeEqual } from "./security";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const KEY_RE = /^hub_[A-Za-z0-9]{40}$/;

export function newKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(40));
  // rejection-free enough for 62 symbols: 256 % 62 bias is tiny, but avoid it anyway by re-drawing high values
  let s = "";
  for (let i = 0; s.length < 40; i++) {
    const b = i < bytes.length ? bytes[i]! : crypto.getRandomValues(new Uint8Array(1))[0]!;
    if (b < 248) s += ALPHABET[b % 62];
  }
  return "hub_" + s;
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const prefixOf = (key: string) => key.slice(4, 12);

export interface KeyRow { id: string; name: string; scopes: string; revoked_at: string | null; last_used_at: string | null; hash: string }

/** If the request carries "Authorization: Bearer hub_…", check it and identify the caller as that key.
 *  Bad, unknown or revoked keys are rejected (never silently treated as anonymous). */
export const apiKeyAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = c.req.header("Authorization") ?? "";
  const m = auth.match(/^Bearer\s+(hub_\S+)$/i);
  if (!m) return next();
  const key = m[1]!;
  if (!KEY_RE.test(key)) throw new HTTPException(401, { message: "Malformed API key." });
  const row = await c.env.DB.prepare("SELECT id, name, scopes, revoked_at, last_used_at, hash FROM api_keys WHERE prefix = ?").bind(prefixOf(key)).first<KeyRow>();
  if (!row || !safeEqual(row.hash, await sha256Hex(key))) throw new HTTPException(401, { message: "Unknown API key." });
  if (row.revoked_at) throw new HTTPException(401, { message: "This API key has been revoked." });
  c.set("actor", `key:${row.name}`);
  c.set("keyId", row.id);
  c.set("scopes", row.scopes.split(/\s+/));
  // record last use at most every 5 minutes, so busy keys don't write on every request
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 300_000) {
    c.executionCtx.waitUntil(c.env.DB.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(new Date().toISOString(), row.id).run());
  }
  await next();
};

/** Writes need a person (Access / local) or a key with the "write" scope. */
export const requireWrite: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.get("keyId") && !c.get("scopes")?.includes("write")) {
    throw new HTTPException(403, { message: "This API key is read-only." });
  }
  await next();
};

/** Managing keys is for people only, never for another key. */
export const peopleOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("keyId")) throw new HTTPException(403, { message: "API keys can't manage API keys. Sign in as a person." });
  await next();
};
