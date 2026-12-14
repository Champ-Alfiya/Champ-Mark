/** Self-service access requests with admin approval by email, email settings, and per-person usage tracking.
 *  Requests: anyone can ask (name, email, password, reason); admins are emailed at once; approval creates the
 *  account with the password the person chose and signs the waiting person in automatically.
 *  Usage: signed-in pages report views, key actions and active time; only admins can see it.
 *  Where approval emails go is an admin setting (Settings → Email); without it, every admin is emailed. */
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { DATA } from "../config";
import { audit, createSession, policy, hashPassword, newId, normEmail, now, passwordProblem, publicUser, saveUsers, sha256, safeEq, users, validEmail, type Role, type User } from "./store";
import { who } from "./routes";

const file = (n: string) => join(DATA, n);
function load<T>(n: string, fb: T): T { try { return JSON.parse(readFileSync(file(n), "utf8")) as T; } catch { return fb; } }
function save(n: string, v: unknown) { const f = file(n), t = f + ".tmp"; writeFileSync(t, JSON.stringify(v, null, 1), { mode: 0o600 }); renameSync(t, f); try { chmodSync(f, 0o600); } catch { /* */ } }
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const ipOf = (c: Context) => (c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || (c.env as any)?.incoming?.socket?.remoteAddress || "unknown") as string;
const secure = (c: Context) => c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https:");

// ---------------------------------------------------------------- email settings + sending
export interface EmailCfg { host?: string; port?: number; secure?: boolean; user?: string; pass?: string; from?: string; notify_to?: string; public_url?: string }
export const emailCfg = (): EmailCfg => load<EmailCfg>("email.json", {});
const emailReady = (e = emailCfg()) => !!(e.host && e.user && e.pass);

async function sendMail(to: string, subject: string, html: string, text: string) {
  const e = emailCfg();
  if (!emailReady(e)) throw new Error("Email isn't set up yet (Settings → Email).");
  const t = nodemailer.createTransport({ host: e.host, port: e.port ?? 587, secure: e.secure ?? (e.port === 465), auth: { user: e.user, pass: e.pass }, connectionTimeout: 15000, greetingTimeout: 15000 });
  await t.sendMail({ from: e.from || `AI Model Hub <${e.user}>`, to, subject, html, text });
}
/** The approval inbox from Settings; if none is set, every active admin. */
const notifyList = () => {
  const set = (emailCfg().notify_to ?? "").split(/[,;\s]+/).map(normEmail).filter(validEmail);
  return set.length ? set : users().filter((u) => u.role === "admin" && !u.disabled).map((u) => u.email);
};
const baseUrl = (c: Context) => (emailCfg().public_url || new URL(c.req.url).origin).replace(/\/$/, "");

/** A clean, branded HTML email that also reads well as plain text. */
function mailHtml(title: string, intro: string, rows: [string, string][], button?: { label: string; href: string }, second?: { label: string; href: string }, foot = "") {
  const r = rows.map(([k, v]) => `<tr><td style="padding:6px 0;color:#6e6e73;font-size:13px;width:110px;vertical-align:top">${esc(k)}</td><td style="padding:6px 0;color:#1d1d1f;font-size:14px">${esc(v)}</td></tr>`).join("");
  const btn = (b: { label: string; href: string }, primary: boolean) => `<a href="${esc(b.href)}" style="display:inline-block;padding:12px 22px;border-radius:980px;font-weight:600;font-size:14px;text-decoration:none;${primary ? "background:#F26722;color:#ffffff" : "background:#f5f5f7;color:#1d1d1f"}">${esc(b.label)}</a>`;
  return `<!doctype html><html><body style="margin:0;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f7;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:18px;padding:32px">
<tr><td style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#F26722">Champions Group · AI Model Hub</td></tr>
<tr><td style="padding-top:10px;font-size:24px;font-weight:700;color:#1d1d1f;letter-spacing:-.02em">${esc(title)}</td></tr>
<tr><td style="padding-top:10px;font-size:15px;line-height:1.5;color:#424245">${esc(intro)}</td></tr>
${r ? `<tr><td style="padding-top:18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e8e8ed;border-bottom:1px solid #e8e8ed">${r}</table></td></tr>` : ""}
${button ? `<tr><td style="padding-top:24px">${btn(button, true)}${second ? `&nbsp;&nbsp;${btn(second, false)}` : ""}</td></tr>` : ""}
<tr><td style="padding-top:24px;font-size:12px;line-height:1.5;color:#86868b">${esc(foot)}</td></tr>
</table></td></tr></table></body></html>`;
}

// ---------------------------------------------------------------- access requests
export interface AccessRequest { id: string; name: string; email: string; reason: string; pass: string; created_at: string; status: "pending" | "approved" | "denied";
  ip?: string; token_hash: string; decided_by?: string; decided_at?: string; role?: Role; user_id?: string; notified?: string; notify_error?: string }
const requests = () => load<AccessRequest[]>("access_requests.json", []);
const saveRequests = (r: AccessRequest[]) => save("access_requests.json", r);
const pubReq = (r: AccessRequest) => ({ id: r.id, name: r.name, email: r.email, reason: r.reason, created_at: r.created_at, status: r.status, decided_by: r.decided_by ?? null, decided_at: r.decided_at ?? null, role: r.role ?? null, notified: r.notified ?? null, notify_error: r.notify_error ?? null });
const REQ_COOKIE = "hub_req";
const reqHits = new Map<string, number[]>();

async function notifyAdmins(c: Context, r: AccessRequest) {
  const to = notifyList(), link = `${baseUrl(c)}/#approve/${r.id}`;
  if (!to.length) throw new Error("No approval inbox and no admins to email.");
  const html = mailHtml(`${r.name} is asking for access`, "Someone asked to use the AI Model Hub. Open the hub to approve or deny; you'll confirm while signed in as an admin.",
    [["Name", r.name], ["Email", r.email], ["Why", r.reason || "(not given)"], ["Asked", new Date(r.created_at).toUTCString()], ["From IP", r.ip ?? "unknown"]],
    { label: "Review and approve", href: link }, { label: "Deny", href: `${link}?deny=1` },
    "You get this because you're an admin of the AI Model Hub. If you didn't expect it, deny the request; nothing happens until an admin approves.");
  const text = `${r.name} <${r.email}> asked for access to the AI Model Hub.\nWhy: ${r.reason || "(not given)"}\n\nReview: ${link}\n`;
  await sendMail(to.join(", "), `Access request: ${r.name} (${r.email})`, html, text);
  return to;
}

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };

export function registerAccessRoutes(r: R) {
  // someone asks for access (public)
  r.post("/api/auth/request", async (c, b) => {
    const ip = ipOf(c), t = Date.now(), hits = (reqHits.get(ip) ?? []).filter((x) => t - x < 3600_000);
    if (hits.length >= 5) return c.json({ error: "Too many requests from this network. Try again in an hour." }, 429);
    reqHits.set(ip, [...hits, t]);
    if (!policy().allow_requests) return c.json({ error: "New access requests are switched off. Ask a hub admin to add you." }, 403);
    const name = String(b?.name ?? "").trim().slice(0, 80), email = normEmail(b?.email), reason = String(b?.reason ?? "").trim().slice(0, 400);
    if (!name || !validEmail(email)) return c.json({ error: "Enter your name and a valid work email." }, 400);
    const bad = passwordProblem(b?.password); if (bad) return c.json({ error: bad }, 400);
    if (users().some((u) => u.email === email)) return c.json({ error: "That email already has an account. Sign in instead." }, 409);
    const all = requests().filter((x) => !(x.email === email && x.status === "pending"));   // a new request replaces an older pending one
    const token = randomBytes(24).toString("base64url");
    const req: AccessRequest = { id: newId(), name, email, reason, pass: await hashPassword(b.password), created_at: now(), status: "pending", ip, token_hash: sha256(token) };
    const auto = policy().auto_approve_domains.includes(email.split("@")[1] ?? "");
    if (auto) {   // company domain on the admin's allow-list: approved straight away (admins still get an email)
      const u: User = { id: newId(), email, name, role: "member", pass: req.pass, created_at: now(), created_by: "auto-approved (company domain)" };
      saveUsers([...users(), u]); Object.assign(req, { status: "approved", decided_by: "auto (company domain)", decided_at: now(), role: "member", user_id: u.id });
    }
    saveRequests([...all, req]); audit(email, auto ? "access.auto_approved" : "access.requested", { name }, ip);
    setCookie(c, REQ_COOKIE, token, { httpOnly: true, sameSite: "Lax", secure: secure(c), path: "/", maxAge: 14 * 86400 });
    // email the admins right away, without making the person wait for the mail server
    notifyAdmins(c, req).then((to) => { const x = requests(); const y = x.find((q) => q.id === req.id); if (y) { y.notified = `${now()} to ${to.join(", ")}`; saveRequests(x); } })
      .catch((e) => { const x = requests(); const y = x.find((q) => q.id === req.id); if (y) { y.notify_error = String(e.message ?? e).slice(0, 200); saveRequests(x); } });
    return { ok: true, status: "pending" };
  });

  // the waiting screen polls this; once approved, it signs the person in
  r.get("/api/auth/request/status", (c) => {
    const tok = getCookie(c, REQ_COOKIE); if (!tok) return { status: "none" };
    const h = sha256(tok), all = requests(), q = all.find((x) => safeEq(x.token_hash, h));
    if (!q) return { status: "none" };
    if (q.status === "approved" && q.user_id) {
      const u = users().find((x) => x.id === q.user_id && !x.disabled); if (!u) return { status: "denied" };
      const { token, maxAge } = createSession(u.id, ipOf(c), c.req.header("User-Agent"));
      setCookie(c, "hub_session", token, { httpOnly: true, sameSite: "Lax", secure: secure(c), path: "/", maxAge });
      setCookie(c, REQ_COOKIE, "", { path: "/", maxAge: 0 });
      q.token_hash = "used-" + newId(); saveRequests(all);   // one automatic sign-in per approval
      audit(u.email, "signin.after_approval", {}, ipOf(c));
      return { status: "approved", user: publicUser(u) };
    }
    return { status: q.status, name: q.name, email: q.email, created_at: q.created_at };
  });

  // admins: list and decide
  r.get("/api/admin/requests", () => requests().slice().reverse().map(pubReq));
  r.post("/api/admin/requests/decide", async (c, b) => {
    const w = who(c)!, all = requests(), q = all.find((x) => x.id === b?.id);
    if (!q) return c.json({ error: "No such request." }, 404);
    if (q.status !== "pending") return c.json({ error: `Already ${q.status} by ${q.decided_by}.` }, 409);
    const decision = b?.decision === "approve" ? "approved" : b?.decision === "deny" ? "denied" : null;
    if (!decision) return c.json({ error: "Choose approve or deny." }, 400);
    if (decision === "approved" && users().some((u) => u.email === q.email)) return c.json({ error: "That email already has an account." }, 409);
    q.status = decision; q.decided_by = w.user.email; q.decided_at = now();
    if (decision === "approved") {
      const role: Role = b?.role === "admin" ? "admin" : "member";
      const u: User = { id: newId(), email: q.email, name: q.name, role, pass: q.pass, created_at: now(), created_by: `${w.user.email} (approved request)` };
      saveUsers([...users(), u]); q.role = role; q.user_id = u.id;
    }
    saveRequests(all); audit(w.user.email, `access.${decision}`, { email: q.email, role: q.role ?? null }, ipOf(c));
    const link = baseUrl(c);   // tell the person (best effort)
    const html = decision === "approved"
      ? mailHtml("You're in", `${w.user.name} approved your access to the AI Model Hub as ${q.role === "admin" ? "an admin" : "a member"}. If you're still on the waiting screen, you're already signed in.`, [], { label: "Open the hub", href: link }, undefined, "Sign in with the email and password you chose.")
      : mailHtml("Access not approved", `Your request to use the AI Model Hub wasn't approved. If you think this is a mistake, contact ${w.user.name} (${w.user.email}).`, []);
    sendMail(q.email, decision === "approved" ? "Your AI Model Hub access is approved" : "Your AI Model Hub access request", html,
      decision === "approved" ? `You're approved. Open ${link} and sign in.` : `Your access request wasn't approved. Contact ${w.user.email}.`).catch(() => {});
    return { ok: true, request: pubReq(q) };
  });

  // admins: email settings (the password is write-only)
  /** Turn mail-server errors into plain advice. */
  const mailHint = (m: string) =>
    /535|534|Invalid login|Username and Password not accepted|BadCredentials|authentication failed/i.test(m) ? "The email or app password was refused. Check the address, and use an app password (not your normal password)."
    : /Application-specific password required|InvalidSecondFactor/i.test(m) ? "This account needs an app password. Create one (link in step 2) and paste it in."
    : /ETIMEDOUT|ECONNREFUSED|ENOTFOUND|Greeting never received|Connection timeout/i.test(m) ? "Couldn't reach the mail server. Check the provider choice and your internet connection."
    : /No recipients|recipients/i.test(m) ? "No one to send to: fill in who gets approval emails."
    : `Couldn't send: ${m.slice(0, 200)}`;
  r.get("/api/admin/email", () => { const e = emailCfg(); return { host: e.host ?? "", port: e.port ?? 587, secure: e.secure ?? false, user: e.user ?? "", from: e.from ?? "", notify_to: e.notify_to ?? "", public_url: e.public_url ?? "", pass_set: !!e.pass, ready: emailReady(e) }; });
  r.post("/api/admin/email", (c, b) => {
    const w = who(c)!, cur = emailCfg();
    const nx: EmailCfg = { ...cur, host: String(b?.host ?? cur.host ?? "").trim().slice(0, 120), port: Number(b?.port ?? cur.port ?? 587) || 587, secure: typeof b?.secure === "boolean" ? b.secure : (Number(b?.port ?? cur.port) === 465),
      user: String(b?.user ?? cur.user ?? "").trim().slice(0, 160), from: String(b?.from ?? cur.from ?? "").trim().slice(0, 160),
      notify_to: String(b?.notify_to ?? cur.notify_to ?? "").trim().slice(0, 400), public_url: String(b?.public_url ?? cur.public_url ?? "").trim().slice(0, 200) };
    if (typeof b?.pass === "string" && b.pass.trim()) nx.pass = b.pass.replace(/\s+/g, "");   // app passwords are often shown with spaces
    if (nx.notify_to && !nx.notify_to.split(/[,;\s]+/).filter(Boolean).every((x) => validEmail(normEmail(x)))) return c.json({ error: "Approval emails: enter valid email addresses, separated by commas." }, 400);
    save("email.json", nx); audit(w.user.email, "settings.email_changed", { host: nx.host, password_changed: !!b?.pass }, ipOf(c));
    return { ok: true };
  });
  r.post("/api/admin/email/test", async (c) => {
    const w = who(c)!, to = notifyList();
    try {
      await sendMail(to.join(", "), "Test email from the AI Model Hub", mailHtml("Email works", `This is a test from the AI Model Hub, sent by ${w.user.name}. Access requests will arrive like this, with a button to review them.`, [["Sent to", to.join(", ")], ["Time", new Date().toUTCString()]], { label: "Open the hub", href: baseUrl(c) }), "Email works.");
      return { ok: true, to };
    } catch (e) { return c.json({ error: mailHint(String((e as Error).message ?? e)) }, 502); }
  });

  // ---------------------------------------------------------------- usage tracking
  r.post("/api/track", (c, b) => {
    const w = who(c); if (!w || w.via !== "session") return { ok: true };
    const evs = Array.isArray(b?.events) ? b.events.slice(0, 50) : [];
    const lines = evs.map((e: any) => JSON.stringify({ at: typeof e.at === "string" ? e.at.slice(0, 30) : now(), user: w.user.id, type: String(e.type ?? "").slice(0, 20),
      page: String(e.page ?? "").slice(0, 80), label: String(e.label ?? "").slice(0, 120), ms: Math.max(0, Math.min(600_000, Number(e.ms) || 0)) })).join("\n");
    if (lines) appendFileSync(file("usage_events.jsonl"), lines + "\n", { mode: 0o600 });
    return { ok: true };
  });
  const events = () => existsSync(file("usage_events.jsonl")) ? readFileSync(file("usage_events.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  r.get("/api/admin/people", () => {
    const ev = events(), weekAgo = Date.now() - 7 * 864e5;
    return users().map((u) => {
      const mine = ev.filter((e: any) => e.user === u.id), week = mine.filter((e: any) => Date.parse(e.at) > weekAgo);
      const pages = new Map<string, number>(); for (const e of week) if (e.type === "view") pages.set(e.page, (pages.get(e.page) ?? 0) + 1);
      return { ...publicUser(u), last_active: mine.at(-1)?.at ?? null, active_ms_week: week.filter((e: any) => e.type === "active").reduce((a: number, e: any) => a + e.ms, 0),
        views_week: week.filter((e: any) => e.type === "view").length, actions_week: week.filter((e: any) => e.type === "action").length,
        top_pages: [...pages.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([p, n]) => ({ page: p, n })) };
    });
  });
  r.get("/api/admin/people/events", (c) => { const id = c.req.query("id") ?? ""; return events().filter((e: any) => e.user === id && e.type !== "active").slice(-150).reverse(); });
}
