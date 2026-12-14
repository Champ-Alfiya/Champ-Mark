/** Accounts, sessions, API keys and the activity log, stored as small JSON files in the hub's data/ folder.
 *  Passwords: scrypt (N=2^15). Session tokens and API keys: only their SHA-256 hash is stored. */
import { createHash, randomBytes, randomUUID, scrypt as _scrypt, timingSafeEqual } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { DATA } from "../config";

const scrypt = promisify(_scrypt) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export type Role = "admin" | "member";
export interface Prefs { landing?: string; email_on_new_models?: boolean; email_on_requests?: boolean }
export interface User { id: string; email: string; name: string; role: Role; pass: string; created_at: string; created_by: string; disabled?: boolean; last_login?: string;
  title?: string; department?: string; phone?: string; timezone?: string; avatar?: string; prefs?: Prefs }
export interface Session { id?: string; hash: string; user_id: string; created_at: string; expires_at: string; ip?: string; ua?: string; last_seen?: string }
export interface ApiKey { id: string; name: string; prefix: string; hash: string; scopes: string; user_id: string; created_at: string; last_used_at?: string; revoked_at?: string; expires_at?: string | null }

const file = (n: string) => join(DATA, n);
function load<T>(n: string, fallback: T): T { try { return JSON.parse(readFileSync(file(n), "utf8")) as T; } catch { return fallback; } }
export function save(n: string, v: unknown) {
  const f = file(n), tmp = f + ".tmp";
  writeFileSync(tmp, JSON.stringify(v, null, 1), { mode: 0o600 });
  renameSync(tmp, f);
  try { chmodSync(f, 0o600); } catch { /* best effort */ }
}

export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export function safeEq(a: string, b: string) { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }

// ---------- passwords
export async function hashPassword(pw: string) {
  const salt = randomBytes(16), dk = await scrypt(pw, salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${dk.toString("base64")}`;
}
export async function checkPassword(pw: string, stored: string) {
  const [alg, N, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const dk = await scrypt(pw, Buffer.from(salt, "base64"), 32, { N: +N!, r: +r!, p: +p!, maxmem: 64 * 1024 * 1024 });
  const want = Buffer.from(hash, "base64");
  return dk.length === want.length && timingSafeEqual(dk, want);
}
/** A dummy hash so a login for an unknown email costs the same time as a real one (no account enumeration by timing). */
let DUMMY: string | null = null;
export async function dummyCheck(pw: string) { DUMMY ??= await hashPassword(randomBytes(12).toString("hex")); await checkPassword(pw, DUMMY); }
export function passwordProblem(pw: unknown): string | null {
  if (typeof pw !== "string" || pw.length < 10) return "Use at least 10 characters.";
  if (pw.length > 200) return "That password is too long.";
  if (/^(.)\1+$/.test(pw) || /^(password|1234567890|qwertyuiop)/i.test(pw)) return "Choose a less guessable password.";
  return null;
}

// ---------- users
export const users = () => load<User[]>("users.json", []);
export const saveUsers = (u: User[]) => save("users.json", u);
export const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, role: u.role, created_at: u.created_at, created_by: u.created_by, disabled: !!u.disabled, last_login: u.last_login ?? null,
  title: u.title ?? "", department: u.department ?? "", phone: u.phone ?? "", timezone: u.timezone ?? "", avatar: u.avatar ? `/avatars/${u.id}?v=${u.avatar}` : null, prefs: u.prefs ?? {} });
export const newId = () => randomUUID().replace(/-/g, "").slice(0, 16);
export const normEmail = (e: unknown) => String(e ?? "").trim().toLowerCase();
export const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 160;

// ---------- sessions (7 days, sliding is not used: re-login weekly)
// ---------- access policy (admins edit it in the console)
export interface Policy { session_days: number; allow_requests: boolean; auto_approve_domains: string[] }
export const policy = (): Policy => ({ session_days: 7, allow_requests: true, auto_approve_domains: [], ...load<Partial<Policy>>("policy.json", {}) });
export const savePolicy = (p: Policy) => save("policy.json", p);

export function createSession(user_id: string, ip?: string, ua?: string) {
  const token = randomBytes(32).toString("base64url"), days = policy().session_days;
  const list = load<Session[]>("sessions.json", []).filter((s) => Date.parse(s.expires_at) > Date.now());
  list.push({ id: newId(), hash: sha256(token), user_id, created_at: now(), expires_at: new Date(Date.now() + days * 864e5).toISOString(), ip, ua: ua?.slice(0, 160), last_seen: now() });
  save("sessions.json", list);
  return { token, maxAge: days * 86400 };
}
/** A person's live sessions (devices), newest first; ids are filled in for older rows. */
export function sessionsOf(user_id: string) {
  const all = load<Session[]>("sessions.json", []); let changed = false;
  for (const x of all) if (!x.id) { x.id = newId(); changed = true; }
  if (changed) save("sessions.json", all);
  return all.filter((x) => x.user_id === user_id && Date.parse(x.expires_at) > Date.now()).reverse();
}
/** Note when a session was last used (at most once a minute). */
export function touchSession(hash: string) {
  const all = load<Session[]>("sessions.json", []), x = all.find((y) => y.hash === hash);
  if (x && (!x.last_seen || Date.now() - Date.parse(x.last_seen) > 60_000)) { x.last_seen = now(); save("sessions.json", all); }
}
export function findSession(token: string): Session | null {
  const h = sha256(token);
  return load<Session[]>("sessions.json", []).find((s) => safeEq(s.hash, h) && Date.parse(s.expires_at) > Date.now()) ?? null;
}
export function endSessions(pred: (s: Session) => boolean) { save("sessions.json", load<Session[]>("sessions.json", []).filter((s) => !pred(s))); }

// ---------- API keys (same format as the edge app: hub_ + 40 base62)
const B62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function newApiKey() {
  let s = "";
  while (s.length < 40) for (const b of randomBytes(48)) { if (b < 248 && s.length < 40) s += B62[b % 62]; }
  return "hub_" + s;
}
export const apiKeys = () => load<ApiKey[]>("api_keys.json", []);
export const saveApiKeys = (k: ApiKey[]) => save("api_keys.json", k);
export const keyExpired = (k: ApiKey) => !!k.expires_at && Date.parse(k.expires_at) < Date.now();
export function findApiKey(key: string): ApiKey | null {
  if (!/^hub_[A-Za-z0-9]{40}$/.test(key)) return null;
  const k = apiKeys().find((x) => x.prefix === key.slice(4, 12));
  return k && safeEq(k.hash, sha256(key)) ? k : null;
}
export const publicKey = (k: ApiKey, owner?: User) => ({ id: k.id, name: k.name, display: `hub_${k.prefix}…`, scopes: k.scopes, owner: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
  created_at: k.created_at, last_used_at: k.last_used_at ?? null, revoked_at: k.revoked_at ?? null, expires_at: k.expires_at ?? null, expired: keyExpired(k) });

// ---------- activity log
export function audit(actor: string, action: string, detail: Record<string, unknown> = {}, ip?: string) {
  appendFileSync(file("audit.jsonl"), JSON.stringify({ at: now(), actor, action, ip, ...detail }) + "\n", { mode: 0o600 });
}
export function auditRows(limit = 200) {
  if (!existsSync(file("audit.jsonl"))) return [];
  return readFileSync(file("audit.jsonl"), "utf8").trim().split("\n").filter(Boolean).slice(-limit).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}
