/** API management (usage per key, rate limits, which MCP tools are on) and Security checks (continuous checks,
 *  access review, downloadable report). Ideas from API-management and compliance-automation products. */
import type { Context } from "hono";
import { appendFileSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DATA, MGMT_KEY_FILE, TEST_KEY_FILE } from "../config";
import { apiKeys, audit, auditRows, keyExpired, policy, save, users } from "./store";
import { who } from "./routes";

// ---------------------------------------------------------------- settings
export type ToolAccess = "all" | "admins" | "off";
export interface IntegrationCfg { rate_per_min: number; tools: Record<string, ToolAccess> }
export const integrationCfg = (): IntegrationCfg => {
  try { return { rate_per_min: 120, tools: {}, ...JSON.parse(readFileSync(join(DATA, "integrations.json"), "utf8")) }; }
  catch { return { rate_per_min: 120, tools: {} }; }
};
/** May this person use this MCP tool? */
export const toolAllowed = (tool: string, role: string | undefined) => {
  const a = integrationCfg().tools[tool] ?? "all";
  return a === "all" || (a === "admins" && role === "admin");
};

// ---------------------------------------------------------------- rate limit (per key, per minute, in memory)
const hits = new Map<string, number[]>();
/** Seconds to wait, or 0 if the call may go ahead. */
export function rateWait(keyId: string) {
  const lim = integrationCfg().rate_per_min, t = Date.now(), arr = (hits.get(keyId) ?? []).filter((x) => t - x < 60_000);
  if (arr.length >= lim) { hits.set(keyId, arr); return Math.ceil((60_000 - (t - arr[0]!)) / 1000); }
  arr.push(t); hits.set(keyId, arr); return 0;
}

// ---------------------------------------------------------------- call log (API-key and MCP calls)
const LOG = () => join(DATA, "api_calls.jsonl");
export function logCall(e: { key_id?: string; user: string; via: string; kind: "api" | "mcp"; what: string; status: number; ms?: number }) {
  try { appendFileSync(LOG(), JSON.stringify({ at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), ...e }) + "\n", { mode: 0o600 }); } catch { /* logging must never break a call */ }
}
const calls = () => existsSync(LOG()) ? readFileSync(LOG(), "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };
const DAY = 864e5;

export function registerIntegrationRoutes(r: R, toolNames: () => string[]) {
  r.get("/api/admin/integrations", () => {
    const cs = calls(), t = Date.now(), wk = cs.filter((c: any) => t - Date.parse(c.at) < 7 * DAY), us = users(), keys = apiKeys();
    const byKey = keys.map((k) => { const mine = wk.filter((c: any) => c.key_id === k.id), owner = us.find((u) => u.id === k.user_id);
      const tools = new Map<string, number>(); for (const c of mine) if (c.kind === "mcp") tools.set(c.what, (tools.get(c.what) ?? 0) + 1);
      return { id: k.id, name: k.name, owner: owner?.name ?? "removed", calls_week: mine.length, errors_week: mine.filter((c: any) => c.status >= 400).length,
        mcp_week: mine.filter((c: any) => c.kind === "mcp").length, last_used_at: k.last_used_at ?? null, active: !k.revoked_at && !keyExpired(k),
        top_tools: [...tools.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([tool, n]) => ({ tool, n })) }; })
      .sort((a, b) => b.calls_week - a.calls_week);
    const perDay = Array.from({ length: 14 }, (_, i) => { const d = new Date(t - (13 - i) * DAY).toISOString().slice(0, 10), day = cs.filter((c: any) => String(c.at).startsWith(d));
      return { date: d, api: day.filter((c: any) => c.kind === "api").length, mcp: day.filter((c: any) => c.kind === "mcp").length }; });
    const toolUse = new Map<string, number>(); for (const c of wk) if (c.kind === "mcp") toolUse.set(c.what, (toolUse.get(c.what) ?? 0) + 1);
    const cfg = integrationCfg();
    return { settings: { rate_per_min: cfg.rate_per_min, tools: Object.fromEntries(toolNames().map((n) => [n, cfg.tools[n] ?? "all"])) },
      totals: { calls_week: wk.length, mcp_week: wk.filter((c: any) => c.kind === "mcp").length, errors_week: wk.filter((c: any) => c.status >= 400).length, limited_week: wk.filter((c: any) => c.status === 429).length },
      per_day: perDay, tools: toolNames().map((n) => ({ tool: n, calls_week: toolUse.get(n) ?? 0 })), keys: byKey,
      recent: cs.slice(-40).reverse() };
  });
  r.post("/api/admin/integrations", (c, b) => {
    const w = who(c)!, cur = integrationCfg(), rate = Math.round(Number(b?.rate_per_min ?? cur.rate_per_min));
    if (!(rate >= 5 && rate <= 6000)) return c.json({ error: "Speed limit: 5 to 6,000 calls per minute per key." }, 400);
    const tools: Record<string, ToolAccess> = { ...cur.tools };
    for (const [k, v] of Object.entries(b?.tools ?? {})) if (toolNames().includes(k) && ["all", "admins", "off"].includes(String(v))) tools[k] = v as ToolAccess;
    const nx = { rate_per_min: rate, tools }; save("integrations.json", nx); audit(w.user.email, "settings.integrations_changed", nx);
    return { ok: true };
  });

  // ---------------------------------------------------------------- security checks
  r.get("/api/admin/security", (c) => {
    const us = users(), keys = apiKeys(), t = Date.now(), pol = policy(), audits = auditRows(5000);
    const active = us.filter((u) => !u.disabled), admins = active.filter((u) => u.role === "admin");
    const liveKeys = keys.filter((k) => !k.revoked_at && !keyExpired(k));
    const owner = (id: string) => us.find((u) => u.id === id)?.name ?? "removed";
    const email = (() => { try { const e = JSON.parse(readFileSync(join(DATA, "email.json"), "utf8")); return !!(e.host && e.user && e.pass); } catch { return false; } })();
    const reqs = (() => { try { return JSON.parse(readFileSync(join(DATA, "access_requests.json"), "utf8")); } catch { return []; } })();
    const mode = (f: string) => { try { return statSync(f).mode & 0o777; } catch { return null; } };
    const leaky = ["users.json", "sessions.json", "api_keys.json", "email.json"].filter((f) => { const m = mode(join(DATA, f)); return m !== null && (m & 0o077) !== 0; });
    const orKeys = [MGMT_KEY_FILE, TEST_KEY_FILE].map(mode), orLeaky = orKeys.some((m) => m !== null && (m & 0o077) !== 0);
    const failed24 = audits.filter((a: any) => a.action === "signin.failed" && t - Date.parse(a.at) < DAY).length;
    const neverExp = liveKeys.filter((k) => !k.expires_at), stale = liveKeys.filter((k) => (k.last_used_at ? t - Date.parse(k.last_used_at) > 30 * DAY : t - Date.parse(k.created_at) > 14 * DAY));
    const inactive = active.filter((u) => u.last_login ? t - Date.parse(u.last_login) > 30 * DAY : t - Date.parse(u.created_at) > 14 * DAY);
    const oldReqs = reqs.filter((x: any) => x.status === "pending" && t - Date.parse(x.created_at) > 2 * DAY);
    const pub = (() => { try { return JSON.parse(readFileSync(join(DATA, "email.json"), "utf8")).public_url ?? ""; } catch { return ""; } })() || new URL(c.req.url).origin;
    type Check = { id: string; area: string; title: string; status: "pass" | "warn" | "fail"; detail: string; fix?: string; items?: { id: string; label: string; kind: "key" | "user" }[] };
    const checks: Check[] = [
      { id: "auth", area: "Access", title: "Sign-in is required", status: process.env.HUB_AUTH === "off" ? "fail" : "pass", detail: process.env.HUB_AUTH === "off" ? "The hub is open to anyone who can reach it (HUB_AUTH=off)." : "Every page and API call needs a signed-in person or an API key." },
      { id: "admins", area: "Access", title: "More than one admin", status: admins.length >= 2 ? "pass" : "warn", detail: admins.length >= 2 ? `${admins.length} admins.` : "Only one admin. If they lose access, nobody can manage the hub. Make a trusted person an admin.", fix: "#admin/people" },
      { id: "inactive", area: "Access review", title: "Everyone with access still uses it", status: inactive.length ? "warn" : "pass", detail: inactive.length ? `${inactive.length} ${inactive.length === 1 ? "person hasn't" : "people haven't"} signed in for 30 days (or never). Disable access they no longer need.` : "Everyone has signed in within 30 days.", fix: "#admin/people", items: inactive.map((u) => ({ id: u.id, label: `${u.name} · ${u.last_login ? "last signed in " + u.last_login.slice(0, 10) : "never signed in"}`, kind: "user" as const })) },
      { id: "stale_keys", area: "Access review", title: "No forgotten API keys", status: stale.length ? "warn" : "pass", detail: stale.length ? `${stale.length} key${stale.length === 1 ? "" : "s"} unused for 30 days (or never used). Unused keys are risk with no benefit.` : "Every active key is in use.", fix: "#admin/allkeys", items: stale.map((k) => ({ id: k.id, label: `${k.name} · ${owner(k.user_id)} · ${k.last_used_at ? "last used " + k.last_used_at.slice(0, 10) : "never used"}`, kind: "key" as const })) },
      { id: "key_expiry", area: "Keys", title: "API keys expire", status: neverExp.length ? "warn" : "pass", detail: neverExp.length ? `${neverExp.length} key${neverExp.length === 1 ? " never expires" : "s never expire"}. Keys with an end date limit the damage if one leaks.` : "Every active key has an end date.", fix: "#admin/allkeys", items: neverExp.map((k) => ({ id: k.id, label: `${k.name} · ${owner(k.user_id)}`, kind: "key" as const })) },
      { id: "files", area: "Data", title: "Account files are private", status: leaky.length ? "fail" : "pass", detail: leaky.length ? `Readable by other users on this computer: ${leaky.join(", ")}.` : "Accounts, sessions, keys and email settings are readable only by the hub." },
      { id: "or_keys", area: "Data", title: "OpenRouter keys are private", status: orKeys.every((m) => m === null) ? "warn" : orLeaky ? "fail" : "pass", detail: orKeys.every((m) => m === null) ? "No OpenRouter key files found (keys may come from the environment)." : orLeaky ? "A key file can be read by other users on this computer." : "Key files are readable only by their owner and never shown in full.", fix: "#admin/openrouter" },
      { id: "session", area: "Access", title: "Sign-ins don't last too long", status: pol.session_days <= 30 ? "pass" : "warn", detail: `People stay signed in for ${pol.session_days} days.`, fix: "#admin/policy" },
      { id: "failed", area: "Monitoring", title: "No password guessing", status: failed24 > 20 ? "warn" : "pass", detail: `${failed24} failed sign-in${failed24 === 1 ? "" : "s"} in the last 24 hours. Repeated tries are slowed down automatically.`, fix: "#admin/audit" },
      { id: "requests", area: "Access", title: "Requests are answered quickly", status: oldReqs.length ? "warn" : "pass", detail: oldReqs.length ? `${oldReqs.length} request${oldReqs.length === 1 ? " has" : "s have"} waited more than 2 days.` : "No request has waited more than 2 days.", fix: "#admin/requests" },
      { id: "email", area: "Monitoring", title: "Admins get alerts by email", status: email ? "pass" : "warn", detail: email ? "Access requests are emailed to admins." : "Email isn't set up, so admins only see requests inside the hub.", fix: "#admin/email" },
      { id: "https", area: "Network", title: "Encrypted connection (HTTPS)", status: pub.startsWith("https://") ? "pass" : /localhost|127\.0\.0\.1/.test(pub) ? "warn" : "fail", detail: pub.startsWith("https://") ? `The hub's address uses HTTPS (${pub}).` : /localhost|127\.0\.0\.1/.test(pub) ? "Fine while the hub is only used on this computer. Use an https:// address before sharing it." : `The shared address ${pub} isn't encrypted. Put it behind HTTPS.` },
      { id: "auto", area: "Access", title: "Who gets in automatically", status: "pass", detail: pol.auto_approve_domains.length ? `Auto-approved: ${pol.auto_approve_domains.join(", ")}. Everyone else waits for an admin.` : pol.allow_requests ? "Every new person waits for an admin's approval." : "Only admins can add people.", fix: "#admin/policy" },
    ];
    const score = Math.round((100 * checks.filter((x) => x.status === "pass").length) / checks.length);
    return { checked_at: new Date().toISOString(), score, checks, summary: { people: active.length, admins: admins.length, keys_active: liveKeys.length } };
  });
}
