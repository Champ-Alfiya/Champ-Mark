/** Sign-in gate + account, team, API-key and OpenRouter-key settings.
 *  Everything under /api, /vision-img and /fe needs a signed-in person (session cookie) or an API key.
 *  Set HUB_AUTH=off only for local tooling (e.g. the parity check). */
import { logCall, rateWait } from "./integrations";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { existsSync, renameSync, statSync, writeFileSync, chmodSync, unlinkSync } from "node:fs";
import { MGMT_KEY_FILE, OR, TEST_KEY_FILE, TYPESAFE_KEY_FILE } from "../config";
import { keyFrom } from "../lib/io";
import {
  apiKeys, audit, auditRows, keyExpired, touchSession, checkPassword, createSession, dummyCheck, endSessions, findApiKey, findSession, hashPassword, newApiKey, newId, normEmail, now,
  passwordProblem, publicKey, publicUser, saveApiKeys, saveUsers, sha256, type Role, type User, users, validEmail,
} from "./store";

const COOKIE = "hub_session";
const OFF = process.env.HUB_AUTH === "off";
type Who = { user: User; via: "session" | "key"; scopes: string[]; keyId?: string };
export const who = (c: Context): Who | undefined => c.get("who" as never);

const ip = (c: Context) => (c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || (c.env as any)?.incoming?.socket?.remoteAddress || "unknown") as string;
const isLocal = (c: Context) => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes((c.env as any)?.incoming?.socket?.remoteAddress ?? "");
const secure = (c: Context) => c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https:");
const PUBLIC_API = new Set(["/api/auth/state", "/api/auth/login", "/api/auth/setup", "/api/version", "/api/auth/request", "/api/auth/request/status"]);

/** The gate. Runs before every route. */
export const authGate: MiddlewareHandler = async (c, next) => {
  const p = c.req.path;
  const protectedPath = p.startsWith("/api/") || p.startsWith("/vision-img/") || p.startsWith("/fe/") || p.startsWith("/avatars/") || p === "/mcp";
  if (OFF || !protectedPath || PUBLIC_API.has(p)) return next();

  // 1) API key (scripts, connectors)
  const bearer = c.req.header("Authorization")?.match(/^Bearer\s+(hub_\S+)$/)?.[1];
  if (bearer) {
    const k = findApiKey(bearer), u = k && users().find((x) => x.id === k.user_id);
    if (!k || !u) return c.json({ error: "Unknown API key." }, 401);
    if (k.revoked_at) return c.json({ error: "This API key has been revoked." }, 401);
    if (keyExpired(k)) return c.json({ error: "This API key has expired. Create a new one in My account." }, 401);
    if (u.disabled) return c.json({ error: "The account that owns this key is disabled." }, 401);
    const scopes = k.scopes.split(" ");
    if (c.req.method !== "GET" && p !== "/mcp" && !scopes.includes("write")) return c.json({ error: "This API key is read-only." }, 403);
    if (p.startsWith("/api/admin/") || p.startsWith("/api/keys") || p.startsWith("/api/auth/")) return c.json({ error: "API keys can't manage accounts or keys. Sign in as a person." }, 403);
    if (!k.last_used_at || Date.now() - Date.parse(k.last_used_at) > 300_000) { const all = apiKeys(); const x = all.find((y) => y.id === k.id); if (x) { x.last_used_at = now(); saveApiKeys(all); } }
    c.set("who" as never, { user: u, via: "key", scopes, keyId: k.id } as never);
    const wait = rateWait(k.id);
    if (wait) { logCall({ key_id: k.id, user: u.email, via: "key", kind: p === "/mcp" ? "mcp" : "api", what: p, status: 429 });
      return c.json({ error: `Too many calls with this key. Try again in ${wait} s.` }, 429, { "Retry-After": String(wait) }); }
    const t0 = Date.now(); await next();
    if (p !== "/mcp") logCall({ key_id: k.id, user: u.email, via: "key", kind: "api", what: `${c.req.method} ${p}`, status: c.res.status, ms: Date.now() - t0 });
    return;
  }
  // 2) session cookie (people using the website)
  const tok = getCookie(c, COOKIE), s = tok ? findSession(tok) : null, u = s ? users().find((x) => x.id === s.user_id && !x.disabled) : undefined;
  if (!u) return c.json({ error: "Please sign in.", auth: "required" }, 401);
  touchSession(s!.hash);
  // changes must come from the hub's own page (blocks cross-site requests riding on the cookie)
  if (c.req.method !== "GET") {
    const origin = c.req.header("Origin"), host = c.req.header("Host");
    const site = c.req.header("Sec-Fetch-Site");
    const ok = origin ? (() => { try { return new URL(origin).host === host; } catch { return false; } })() : !site || site === "same-origin" || site === "none";
    if (!ok) return c.json({ error: "Blocked: this change didn't come from the hub's own page." }, 403);
  }
  c.set("who" as never, { user: u, via: "session", scopes: ["read", "write"] } as never);
  if (p.startsWith("/api/admin/") && u.role !== "admin") return c.json({ error: "Only admins can do this." }, 403);
  return next();
};

// ---------- sign-in rate limit: 5 failures per email+IP and 20 per IP, per 15 minutes
const fails = new Map<string, { n: number; t: number }>();
const tooMany = (k: string, max: number) => { const f = fails.get(k); return !!f && Date.now() - f.t < 900_000 && f.n >= max; };
const fail = (k: string) => { const f = fails.get(k); if (!f || Date.now() - f.t > 900_000) fails.set(k, { n: 1, t: Date.now() }); else f.n++; };

function startSession(c: Context, u: User) {
  const { token, maxAge } = createSession(u.id, ip(c), c.req.header("User-Agent"));
  setCookie(c, COOKIE, token, { httpOnly: true, sameSite: "Lax", secure: secure(c), path: "/", maxAge });
}

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };

export function registerAuthRoutes(r: R) {
  // who am I / does the hub need its first admin?
  r.get("/api/auth/state", (c) => {
    const list = users(), w = (() => { const t = getCookie(c, COOKIE), s = t ? findSession(t) : null; return s ? list.find((x) => x.id === s.user_id && !x.disabled) : undefined; })();
    return { setup_needed: list.length === 0, setup_allowed_here: list.length === 0 && isLocal(c), user: w ? publicUser(w) : null, auth: OFF ? "off" : "on" };
  });

  // first run: create the first admin (only from this computer, only while there are no accounts)
  r.post("/api/auth/setup", async (c, b) => {
    if (users().length) return c.json({ error: "The hub already has accounts. Sign in instead." }, 409);
    if (!isLocal(c)) return c.json({ error: "The first admin can only be created on the computer running the hub." }, 403);
    const email = normEmail(b?.email), name = String(b?.name ?? "").trim().slice(0, 80);
    if (!name || !validEmail(email)) return c.json({ error: "Enter your name and a valid email." }, 400);
    const bad = passwordProblem(b?.password); if (bad) return c.json({ error: bad }, 400);
    const u: User = { id: newId(), email, name, role: "admin", pass: await hashPassword(b.password), created_at: now(), created_by: "setup" };
    saveUsers([u]); audit(email, "account.setup_admin", {}, ip(c)); startSession(c, u);
    return { ok: true, user: publicUser(u) };
  });

  r.post("/api/auth/login", async (c, b) => {
    const email = normEmail(b?.email), addr = ip(c);
    if (tooMany(`${addr}|${email}`, 5) || tooMany(addr, 20)) return c.json({ error: "Too many attempts. Wait 15 minutes and try again." }, 429);
    const u = users().find((x) => x.email === email);
    const ok = u && !u.disabled ? await checkPassword(String(b?.password ?? ""), u.pass) : (await dummyCheck(String(b?.password ?? "")), false);
    if (!ok) { fail(`${addr}|${email}`); fail(addr); audit(email || "(blank)", "signin.failed", {}, addr); return c.json({ error: "Wrong email or password." }, 401); }
    const all = users(); const me = all.find((x) => x.id === u!.id)!; me.last_login = now(); saveUsers(all);
    startSession(c, me); audit(email, "signin.ok", {}, addr);
    return { ok: true, user: publicUser(me) };
  });

  r.post("/api/auth/logout", (c) => {
    const t = getCookie(c, COOKIE); if (t) { const h = sha256(t); endSessions((s) => s.hash === h); }
    deleteCookie(c, COOKIE, { path: "/" }); const w = who(c); if (w) audit(w.user.email, "signout", {}, ip(c));
    return { ok: true };
  });

  r.get("/api/auth/me", (c) => { const w = who(c); return w ? { user: publicUser(w.user), via: w.via } : { user: null }; });

  r.post("/api/auth/password", async (c, b) => {
    const w = who(c)!; if (w.via !== "session") return c.json({ error: "Sign in to change your password." }, 403);
    if (!(await checkPassword(String(b?.current ?? ""), w.user.pass))) return c.json({ error: "Your current password is wrong." }, 400);
    const bad = passwordProblem(b?.new); if (bad) return c.json({ error: bad }, 400);
    const all = users(); all.find((x) => x.id === w.user.id)!.pass = await hashPassword(b.new); saveUsers(all);
    const keep = getCookie(c, COOKIE); const kh = keep ? sha256(keep) : "";
    endSessions((s) => s.user_id === w.user.id && s.hash !== kh);   // sign out everywhere else
    audit(w.user.email, "account.password_changed", {}, ip(c));
    return { ok: true };
  });

  // ---------- team (admins)
  r.get("/api/admin/users", () => users().map(publicUser));
  r.post("/api/admin/users", async (c, b) => {
    const w = who(c)!, email = normEmail(b?.email), name = String(b?.name ?? "").trim().slice(0, 80), role: Role = b?.role === "admin" ? "admin" : "member";
    if (!name || !validEmail(email)) return c.json({ error: "Enter a name and a valid email." }, 400);
    if (users().some((x) => x.email === email)) return c.json({ error: "Someone with that email already has an account." }, 409);
    const bad = passwordProblem(b?.password); if (bad) return c.json({ error: `Starting password: ${bad}` }, 400);
    const u: User = { id: newId(), email, name, role, pass: await hashPassword(b.password), created_at: now(), created_by: w.user.email };
    saveUsers([...users(), u]); audit(w.user.email, "team.add", { email, role }, ip(c));
    return { ok: true, user: publicUser(u) };
  });
  r.post("/api/admin/users/update", async (c, b) => {
    const w = who(c)!, all = users(), u = all.find((x) => x.id === b?.id);
    if (!u) return c.json({ error: "No such account." }, 404);
    const admins = () => all.filter((x) => x.role === "admin" && !x.disabled).length;
    if (b.role && b.role !== u.role) {
      if (u.role === "admin" && admins() <= 1) return c.json({ error: "There must always be at least one admin." }, 400);
      u.role = b.role === "admin" ? "admin" : "member";
    }
    if (typeof b.disabled === "boolean" && b.disabled !== !!u.disabled) {
      if (u.id === w.user.id) return c.json({ error: "You can't disable your own account." }, 400);
      if (b.disabled && u.role === "admin" && admins() <= 1) return c.json({ error: "There must always be at least one admin." }, 400);
      u.disabled = b.disabled; if (b.disabled) endSessions((s) => s.user_id === u.id);
    }
    if (b.password) { const bad = passwordProblem(b.password); if (bad) return c.json({ error: bad }, 400); u.pass = await hashPassword(b.password); endSessions((s) => s.user_id === u.id); }
    if (b.signout) endSessions((s) => s.user_id === u.id);
    saveUsers(all); audit(w.user.email, "team.update", { email: u.email, role: u.role, disabled: !!u.disabled, password_reset: !!b.password, signed_out: !!b.signout }, ip(c));
    return { ok: true, user: publicUser(u) };
  });
  r.post("/api/admin/users/delete", (c, b) => {
    const w = who(c)!, all = users(), u = all.find((x) => x.id === b?.id);
    if (!u) return c.json({ error: "No such account." }, 404);
    if (u.id === w.user.id) return c.json({ error: "You can't remove your own account." }, 400);
    if (u.role === "admin" && all.filter((x) => x.role === "admin" && !x.disabled).length <= 1) return c.json({ error: "There must always be at least one admin." }, 400);
    saveUsers(all.filter((x) => x.id !== u.id)); endSessions((s) => s.user_id === u.id);
    saveApiKeys(apiKeys().map((k) => (k.user_id === u.id && !k.revoked_at ? { ...k, revoked_at: now() } : k)));   // their keys stop working too
    audit(w.user.email, "team.remove", { email: u.email }, ip(c));
    return { ok: true };
  });

  // ---------- API keys (everyone: their own; admins: everyone's)
  r.get("/api/keys", (c) => {
    const w = who(c)!, us = users();
    return apiKeys().filter((k) => w.user.role === "admin" || k.user_id === w.user.id).map((k) => publicKey(k, us.find((u) => u.id === k.user_id))).reverse();
  });
  r.post("/api/keys", (c, b) => {
    const w = who(c)!, name = String(b?.name ?? "").trim().slice(0, 80), scopes = b?.scopes === "read write" ? "read write" : "read";
    if (name.length < 2) return c.json({ error: "Give the key a name, e.g. \"Claude connector\"." }, 400);
    const days = [7, 30, 90, 365].includes(Number(b?.expires_days)) ? Number(b.expires_days) : null;
    const key = newApiKey(), row = { id: newId(), name, prefix: key.slice(4, 12), hash: sha256(key), scopes, user_id: w.user.id, created_at: now(), expires_at: days ? new Date(Date.now() + days * 864e5).toISOString() : null };
    saveApiKeys([...apiKeys(), row]); audit(w.user.email, "apikey.create", { name, scopes, id: row.id }, ip(c));
    return { ...publicKey(row, w.user), key, note: "Copy this key now. It isn't stored and can't be shown again." };
  });
  r.post("/api/keys/revoke", (c, b) => {
    const w = who(c)!, all = apiKeys(), k = all.find((x) => x.id === b?.id);
    if (!k || (k.user_id !== w.user.id && w.user.role !== "admin")) return c.json({ error: "No such key." }, 404);
    if (k.revoked_at) return { ok: true };
    k.revoked_at = now(); saveApiKeys(all); audit(w.user.email, "apikey.revoke", { name: k.name, id: k.id }, ip(c));
    return { ok: true };
  });

  // ---------- OpenRouter keys (admins). Written to the same files the benchmark scripts read; never sent back.
  const OR_KEYS = { management: { file: MGMT_KEY_FILE, var: "OPENROUTER_MGMT_KEY", label: "Management key", use: "Reads the company's usage, spend and keys (no model calls)." },
                    testing: { file: TEST_KEY_FILE, var: "OPENROUTER_API_KEY", label: "Testing key", use: "Runs benchmarks, Help me choose and Champ. Its weekly limit is the test budget." },
                    typesafe: { file: TYPESAFE_KEY_FILE, var: "TYPESAFE_API_KEY", label: "Typesafe key (Jev)", use: "Optional. When set, Jev (playground, Ask Jev) runs on Typesafe directly with its own billing, not the OpenRouter test budget." } } as const;
  const mask = (k: string | null) => (k ? `${k.slice(0, 9)}…${k.slice(-4)}` : null);
  r.get("/api/admin/openrouter", () => Object.fromEntries(Object.entries(OR_KEYS).map(([id, d]) => {
    const fromEnv = !!process.env[d.var], k = keyFrom(d.file, d.var);
    return [id, { label: d.label, use: d.use, set: !!k, masked: mask(k), source: fromEnv ? "environment" : k ? "file" : null, updated_at: !fromEnv && existsSync(d.file) ? new Date(statSync(d.file).mtimeMs).toISOString() : null }];
  })));
  r.post("/api/admin/openrouter", (c, b) => {
    const w = who(c)!, d = OR_KEYS[b?.which as keyof typeof OR_KEYS];
    if (!d) return c.json({ error: "Choose the management or testing key." }, 400);
    if (process.env[d.var]) return c.json({ error: `${d.label} is set by the server's environment (${d.var}); change it there.` }, 409);
    const key = String(b?.key ?? "").trim();
    if (b.which === "typesafe" ? !/^[A-Za-z0-9_.\-]{20,300}$/.test(key) : !/^sk-or-[A-Za-z0-9_-]{20,200}$/.test(key))
      return c.json({ error: b.which === "typesafe" ? "That doesn't look like a Typesafe API key. Copy it again from console.typesafe.ai/keys." : "That doesn't look like an OpenRouter key (it should start with sk-or-)." }, 400);
    const tmp = d.file + ".tmp"; writeFileSync(tmp, `${d.var}=${key}\n`, { mode: 0o600 }); renameSync(tmp, d.file); try { chmodSync(d.file, 0o600); } catch { /* */ }
    audit(w.user.email, "openrouter.key_set", { which: b.which, masked: mask(key) }, ip(c));
    return { ok: true, masked: mask(key) };
  });
  r.post("/api/admin/openrouter/remove", (c, b) => {
    const w = who(c)!, d = OR_KEYS[b?.which as keyof typeof OR_KEYS]; if (!d) return c.json({ error: "Choose a key." }, 400);
    if (process.env[d.var]) return c.json({ error: `${d.label} is set by the server's environment (${d.var}); remove it there.` }, 409);
    if (existsSync(d.file)) unlinkSync(d.file);
    audit(w.user.email, "openrouter.key_removed", { which: b.which }, ip(c));
    return { ok: true };
  });
  r.post("/api/admin/openrouter/check", async (c, b) => {
    const d = OR_KEYS[b?.which as keyof typeof OR_KEYS]; if (!d) return c.json({ error: "Choose the management or testing key." }, 400);
    const k = keyFrom(d.file, d.var); if (!k) return { ok: false, error: "Not set." };
    if (b.which === "typesafe") {
      try { const r3 = await fetch((process.env.TYPESAFE_SITE ?? "https://api.typesafe.ai").replace(/\/$/, "") + "/v1/models", { headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(15000) });
        const j: any = await r3.json().catch(() => ({}));
        if (!r3.ok) return { ok: false, error: typeof j?.detail === "string" ? j.detail : `Typesafe said ${r3.status}` };
        const ids = (j.data ?? j.models ?? []).map((m: any) => m.id ?? m).filter(Boolean);
        return { ok: true, label: "Typesafe", models: ids.slice(0, 6) };
      } catch (e) { return { ok: false, error: `Couldn't reach Typesafe: ${String(e).slice(0, 120)}` }; }
    }
    try {
      const r2 = await fetch(`${OR}/key`, { headers: { Authorization: `Bearer ${k}` }, signal: AbortSignal.timeout(15000) });
      const j: any = await r2.json().catch(() => ({}));
      if (!r2.ok) return { ok: false, error: j?.error?.message ?? `OpenRouter said ${r2.status}` };
      const x = j.data ?? {};
      return { ok: true, label: x.label, limit: x.limit, left: x.limit_remaining, reset: x.limit_reset, used_week: x.usage_weekly, used_month: x.usage_monthly, free_tier: x.is_free_tier };
    } catch (e) { return { ok: false, error: `Couldn't reach OpenRouter: ${String(e).slice(0, 120)}` }; }
  });

  r.get("/api/admin/activity", () => auditRows(200));
}
