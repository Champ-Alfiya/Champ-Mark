/** My account (everyone) and Admin console (admins) endpoints beyond the basics in routes.ts:
 *  profile + photo, signed-in devices, flexible API keys (expiry, rename, delete), personal activity,
 *  admin dashboard, access policy and audit export. */
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "../config";
import { apiKeys, audit, auditRows, endSessions, keyExpired, normEmail, now, policy, publicKey, publicUser, saveApiKeys, savePolicy, saveUsers, sessionsOf, sha256, users } from "./store";
import { who } from "./routes";

const AV = join(DATA, "avatars");
const ipOf = (c: Context) => (c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || (c.env as any)?.incoming?.socket?.remoteAddress || "unknown") as string;
const str = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
const events = () => existsSync(join(DATA, "usage_events.jsonl")) ? readFileSync(join(DATA, "usage_events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
/** A readable device name from a browser's user-agent string. */
function device(ua = "") {
  const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  const os = /Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows" : /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${b} on ${os}` : b;
}

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };

export function registerAccountRoutes(r: R) {
  // ---------------- profile
  r.post("/api/me/profile", (c, b) => {
    const w = who(c)!, all = users(), u = all.find((x) => x.id === w.user.id)!;
    const name = str(b?.name, 80); if (name.length < 2) return c.json({ error: "Enter your name." }, 400);
    u.name = name; u.title = str(b?.title, 80); u.department = str(b?.department, 80); u.phone = str(b?.phone, 40); u.timezone = str(b?.timezone, 60);
    const landing = ["overview", "models", "choose", "jev", "tests", "cost", "notes"].includes(b?.prefs?.landing) ? b.prefs.landing : u.prefs?.landing;
    u.prefs = { ...u.prefs, landing, email_on_requests: !!b?.prefs?.email_on_requests, email_on_new_models: !!b?.prefs?.email_on_new_models };
    saveUsers(all); audit(u.email, "account.profile_updated", {}, ipOf(c));
    return { ok: true, user: publicUser(u) };
  });

  // ---------------- photo: PNG / JPEG / WebP up to 2 MB, checked by its actual bytes
  r.post("/api/me/avatar", (c, b) => {
    const w = who(c)!, m = String(b?.data ?? "").match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
    if (!m) return c.json({ error: "Choose a PNG, JPEG or WebP picture." }, 400);
    const buf = Buffer.from(m[2]!, "base64");
    if (buf.length > 2 * 1024 * 1024) return c.json({ error: "That picture is over 2 MB. Choose a smaller one." }, 400);
    const ok = (m[1] === "png" && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) || (m[1] === "jpeg" && buf[0] === 0xff && buf[1] === 0xd8)
      || (m[1] === "webp" && buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WEBP");
    if (!ok) return c.json({ error: "That file isn't a valid picture." }, 400);
    mkdirSync(AV, { recursive: true });
    for (const ext of ["png", "jpeg", "webp"]) { const f = join(AV, `${w.user.id}.${ext}`); if (existsSync(f)) unlinkSync(f); }
    writeFileSync(join(AV, `${w.user.id}.${m[1]}`), buf, { mode: 0o600 });
    const all = users(), u = all.find((x) => x.id === w.user.id)!; u.avatar = String(Date.now()); saveUsers(all);
    audit(u.email, "account.photo_changed", {}, ipOf(c));
    return { ok: true, user: publicUser(u) };
  });
  r.post("/api/me/avatar/remove", (c) => {
    const w = who(c)!; for (const ext of ["png", "jpeg", "webp"]) { const f = join(AV, `${w.user.id}.${ext}`); if (existsSync(f)) unlinkSync(f); }
    const all = users(), u = all.find((x) => x.id === w.user.id)!; delete u.avatar; saveUsers(all);
    return { ok: true, user: publicUser(u) };
  });
  r.get("/avatars/:id", (c) => {
    const id = c.req.path.split("/").pop()!.split("?")[0]!.replace(/[^\w]/g, "");
    for (const [ext, type] of [["png", "image/png"], ["jpeg", "image/jpeg"], ["webp", "image/webp"]] as const) {
      const f = join(AV, `${id}.${ext}`);
      if (existsSync(f)) return c.body(readFileSync(f), 200, { "Content-Type": type, "Cache-Control": "private, max-age=86400" });
    }
    return c.json({ error: "No photo." }, 404);
  });

  // ---------------- signed-in devices
  r.get("/api/me/sessions", (c) => {
    const w = who(c)!, mine = getCookie(c, "hub_session"), mh = mine ? sha256(mine) : "";
    return sessionsOf(w.user.id).map((s) => ({ id: s.id, device: device(s.ua), ip: s.ip ?? null, created_at: s.created_at, last_seen: s.last_seen ?? s.created_at, expires_at: s.expires_at, current: s.hash === mh }));
  });
  r.post("/api/me/sessions/revoke", (c, b) => {
    const w = who(c)!, mine = getCookie(c, "hub_session"), mh = mine ? sha256(mine) : "";
    if (b?.all_others) endSessions((s) => s.user_id === w.user.id && s.hash !== mh);
    else endSessions((s) => s.user_id === w.user.id && s.id === b?.id && s.hash !== mh);
    audit(w.user.email, b?.all_others ? "account.signed_out_other_devices" : "account.signed_out_device", {}, ipOf(c));
    return { ok: true };
  });

  // ---------------- API keys: rename and delete (create/list/revoke are in routes.ts; create accepts an expiry)
  r.post("/api/keys/rename", (c, b) => {
    const w = who(c)!, all = apiKeys(), k = all.find((x) => x.id === b?.id), name = str(b?.name, 80);
    if (!k || (k.user_id !== w.user.id && w.user.role !== "admin")) return c.json({ error: "No such key." }, 404);
    if (name.length < 2) return c.json({ error: "Give the key a name." }, 400);
    k.name = name; saveApiKeys(all); audit(w.user.email, "apikey.rename", { id: k.id, name }, ipOf(c));
    return { ok: true, key: publicKey(k) };
  });
  r.post("/api/keys/delete", (c, b) => {
    const w = who(c)!, all = apiKeys(), k = all.find((x) => x.id === b?.id);
    if (!k || (k.user_id !== w.user.id && w.user.role !== "admin")) return c.json({ error: "No such key." }, 404);
    saveApiKeys(all.filter((x) => x.id !== k.id)); audit(w.user.email, "apikey.delete", { id: k.id, name: k.name }, ipOf(c));
    return { ok: true };
  });

  // ---------------- my activity (my own sign-ins, changes and usage)
  r.get("/api/me/activity", (c) => {
    const w = who(c)!;
    const mine = auditRows(2000).filter((a: any) => a.actor === w.user.email).slice(0, 60).map((a: any) => ({ at: a.at, kind: "account", what: a.action }));
    const use = events().filter((e: any) => e.user === w.user.id && e.type !== "active").slice(-60).reverse().map((e: any) => ({ at: e.at, kind: e.type, what: e.type === "view" ? e.page : `${e.label} (${e.page})` }));
    return [...mine, ...use].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 80);
  });

  // ---------------- admin dashboard
  r.get("/api/admin/overview", () => {
    const us = users(), ev = events(), day = 864e5, t = Date.now();
    const reqs = (() => { try { return JSON.parse(readFileSync(join(DATA, "access_requests.json"), "utf8")); } catch { return []; } })();
    const active = new Set(ev.filter((e: any) => t - Date.parse(e.at) < 7 * day).map((e: any) => e.user));
    const perDay = Array.from({ length: 14 }, (_, i) => { const d = new Date(t - (13 - i) * day).toISOString().slice(0, 10);
      return { date: d, people: new Set(ev.filter((e: any) => String(e.at).startsWith(d)).map((e: any) => e.user)).size }; });
    const pages = new Map<string, number>(); for (const e of ev) if (e.type === "view" && t - Date.parse(e.at) < 7 * day) pages.set(e.page, (pages.get(e.page) ?? 0) + 1);
    const keys = apiKeys();
    return { people: us.length, admins: us.filter((u) => u.role === "admin" && !u.disabled).length, disabled: us.filter((u) => u.disabled).length,
      active_week: active.size, pending_requests: reqs.filter((x: any) => x.status === "pending").length,
      keys_active: keys.filter((k) => !k.revoked_at && !keyExpired(k)).length, keys_total: keys.length,
      per_day: perDay, top_pages: [...pages.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([page, n]) => ({ page, n })) };
  });

  // ---------------- access policy
  r.get("/api/admin/policy", () => policy());
  r.post("/api/admin/policy", (c, b) => {
    const w = who(c)!, days = Math.round(Number(b?.session_days));
    if (!(days >= 1 && days <= 90)) return c.json({ error: "Session length: 1 to 90 days." }, 400);
    const doms = (Array.isArray(b?.auto_approve_domains) ? b.auto_approve_domains : String(b?.auto_approve_domains ?? "").split(/[,\s]+/))
      .map((d: string) => normEmail(d).replace(/^@/, "")).filter((d: string) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(d)).slice(0, 20);
    const p = { session_days: days, allow_requests: b?.allow_requests !== false, auto_approve_domains: doms };
    savePolicy(p); audit(w.user.email, "settings.policy_changed", p, ipOf(c));
    return { ok: true, policy: p };
  });

  // ---------------- audit export (CSV)
  r.get("/api/admin/activity.csv", (c) => {
    const rows = auditRows(5000), cols = ["at", "actor", "action", "ip"];
    const q = (v: unknown) => { const s = v == null ? "" : typeof v === "string" ? v : JSON.stringify(v); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${s.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : s; };
    const csv = [cols.concat("detail").join(","), ...rows.map((r: any) => { const { at, actor, action, ip, ...rest } = r; return [at, actor, action, ip, rest].map(q).join(","); })].join("\n");
    return c.body(csv, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="hub-audit-${now().slice(0, 10)}.csv"` });
  });
}
