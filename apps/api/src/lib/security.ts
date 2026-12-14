import type { MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "./env";

/** Who is making the request. Behind Cloudflare Access the verified email header is set by Cloudflare;
 *  locally there is no Access, so writes are attributed to "local". */
export const identify: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set("requestId", c.req.header("Cf-Ray") ?? crypto.randomUUID());
  if (c.get("keyId")) return next();   // already identified by an API key (apiKeyAuth)
  const email = c.req.header("Cf-Access-Authenticated-User-Email");
  if (!email && c.env.ENVIRONMENT !== "local" && !c.req.path.startsWith("/ingest/") && c.req.path !== "/healthz") {
    throw new HTTPException(401, { message: "Sign in through Cloudflare Access, or send an API key (Authorization: Bearer hub_…)." });
  }
  c.set("actor", email ?? "local");
  await next();
};

/** Security headers for every response the Worker builds. */
export const secureHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const h = c.res.headers;
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "strict-origin-when-cross-origin");
  h.set("X-Request-Id", c.get("requestId") ?? "");
  if (!h.has("Content-Security-Policy")) h.set("X-Frame-Options", "DENY");
  if (c.req.path.startsWith("/api/") && !h.has("Cache-Control")) h.set("Cache-Control", "no-store");
};

/** Constant-time compare, so the ingest token can't be guessed byte by byte from timing. */
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/** Only the engine may call /ingest: bearer token from the INGEST_TOKEN secret. */
export const engineOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  const want = c.env.INGEST_TOKEN;
  const got = (c.req.header("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!want || want.length < 24) throw new HTTPException(503, { message: "INGEST_TOKEN is not configured." });
  if (!safeEqual(got, want)) throw new HTTPException(401, { message: "Bad engine token." });
  c.set("actor", "engine");
  await next();
};

/** Small fixed-window limiter for routes that spend money (LLM calls) or write. Per worker isolate; Cloudflare's
 *  rate-limiting rules are the real fence in staging/production. */
const hits = new Map<string, { n: number; t: number }>();
export function limit(perMinute: number): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = `${c.req.path}:${c.get("actor")}:${c.req.header("Cf-Connecting-Ip") ?? "local"}`;
    const now = Date.now(), w = hits.get(key);
    if (!w || now - w.t > 60_000) hits.set(key, { n: 1, t: now });
    else if (++w.n > perMinute) throw new HTTPException(429, { message: "Too many requests, try again in a minute." });
    await next();
  };
}
