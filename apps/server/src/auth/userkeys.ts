/** Personal provider keys: a person connects their own OpenRouter / Typesafe (Jev) key in My account → API keys.
 *  Their own AI requests (Champ, Help me choose, Ask AI, the Jev playground) then use their key and their billing;
 *  everyone else keeps using the shared testing key. Benchmarks always use the shared key.
 *  Keys are stored per person in data/user_keys/<id>.json (mode 0600), never sent back in full, never logged. */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "hono";
import { DATA, OR, TEST_KEY_FILE, TYPESAFE_KEY_FILE } from "../config";
import { keyFrom } from "../lib/io";
import { audit, users } from "./store";
import { who } from "./routes";

type Prov = "openrouter" | "typesafe" | "gemini";
type Saved = { key: string; added: string; checked?: string; ok?: boolean; model?: string; used?: string };
const PROVS: Record<Prov, { name: string; re: RegExp; hint: string }> = {
  openrouter: { name: "OpenRouter", re: /^sk-or-v1-[A-Za-z0-9]{20,200}$/, hint: "OpenRouter keys start with sk-or-v1-" },
  typesafe: { name: "Typesafe (Jev)", re: /^[A-Za-z0-9_\-.]{20,300}$/, hint: "Paste the key exactly as Typesafe shows it" },
  gemini: { name: "Google Gemini", re: /^AIza[0-9A-Za-z_\-]{30,45}$/, hint: "Gemini keys start with AIza" },
};
const GEM = (process.env.GEMINI_SITE ?? "https://generativelanguage.googleapis.com").replace(/\/$/, "");
const TS = (process.env.TYPESAFE_SITE ?? "https://api.typesafe.ai").replace(/\/$/, "");

const als = new AsyncLocalStorage<{ uid?: string }>();
/** Run a request "as" a person so the key helpers below can find their personal key. */
export const runAs = <T>(uid: string | undefined, fn: () => T) => als.run({ uid }, fn);

const DIR = () => join(DATA, "user_keys");
const fileOf = (uid: string) => (/^[A-Za-z0-9_-]{1,64}$/.test(uid) ? join(DIR(), `${uid}.json`) : null);
function load(uid: string | undefined): Partial<Record<Prov, Saved>> {
  const f = uid ? fileOf(uid) : null;
  if (!f || !existsSync(f)) return {};
  try { return JSON.parse(readFileSync(f, "utf8")); } catch { return {}; }
}
function save(uid: string, v: Partial<Record<Prov, Saved>>) {
  const f = fileOf(uid); if (!f) return;
  if (!Object.keys(v).length) { try { unlinkSync(f); } catch { /* already gone */ } return; }
  mkdirSync(DIR(), { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify(v), { mode: 0o600 });
}
/** Note that a personal key was used (at most once a minute, so busy pages don't rewrite the file). */
function touch(uid: string | undefined, p: Prov) {
  if (!uid) return; const v = load(uid), s = v[p]; if (!s) return;
  if (s.used && Date.now() - Date.parse(s.used) < 60_000) return;
  s.used = new Date().toISOString(); save(uid, v);
}
const mask = (k: string) => `${k.slice(0, k.startsWith("sk-or-") ? 9 : 4)}…${k.slice(-3)}`;

/** The OpenRouter key for this request: the person's own if connected, otherwise the shared testing key. */
export function testKey(): string | null {
  const uid = als.getStore()?.uid, mine = load(uid).openrouter?.key; if (mine) { touch(uid, "openrouter"); return mine; }
  return load(uid).openrouter?.key ?? keyFrom(TEST_KEY_FILE, "OPENROUTER_API_KEY");
}
/** The Typesafe (Jev) key for this request: the person's own, otherwise the shared one (or none). */
export function jevKey(): string | null {
  const uid = als.getStore()?.uid, mine = load(uid).typesafe?.key; if (mine) { touch(uid, "typesafe"); return mine; }
  return load(uid).typesafe?.key ?? (keyFrom(TYPESAFE_KEY_FILE, "TYPESAFE_API_KEY")?.trim() || null);
}
/** Whose key this request's chat calls use. */
export const keySource = (): "personal" | "gemini" | "shared" => chatTarget("").via;

/** Where a chat call goes: the person's OpenRouter key, else their Gemini key (Google's OpenAI-style endpoint), else the shared key. */
export function chatTarget(model: string): { url: string; key: string | null; model: string; via: "personal" | "gemini" | "shared" } {
  const v = load(als.getStore()?.uid);
  if (v.openrouter) return { url: `${OR}/chat/completions`, key: v.openrouter.key, model, via: "personal" };
  if (v.gemini) touch(als.getStore()?.uid, "gemini");
  if (v.gemini) return { url: `${GEM}/v1beta/openai/chat/completions`, key: v.gemini.key, model: v.gemini.model ?? "gemini-2.5-flash", via: "gemini" };
  return { url: `${OR}/chat/completions`, key: keyFrom(TEST_KEY_FILE, "OPENROUTER_API_KEY"), model, via: "shared" };
}
/** Shape a chat body for its target (Gemini doesn't take OpenRouter's extra fields; its thinking needs more room). */
export function chatBody(t: ReturnType<typeof chatTarget>, body: Record<string, unknown>): Record<string, unknown> {
  if (t.via !== "gemini") return { ...body, model: t.model };
  const { usage: _u, reasoning, ...rest } = body as any;
  return { ...rest, model: t.model, max_tokens: Math.max(Number(body.max_tokens) || 0, 4000), ...(reasoning?.effort ? { reasoning_effort: reasoning.effort } : {}) };
}

/** Pick the newest "flash" Gemini model this key can use (fast and cheap), falling back to a known one. */
function pickGemini(names: string[]): string {
  const flash = names.map((n) => n.replace(/^models\//, "")).filter((n) => /^gemini-\d+(\.\d+)?-flash$/.test(n));
  flash.sort((a, b) => parseFloat(b.slice(7)) - parseFloat(a.slice(7)));
  return flash[0] ?? "gemini-2.5-flash";
}

async function verify(p: Prov, key: string): Promise<{ ok: boolean; note: string; model?: string }> {
  try {
    const url = p === "openrouter" ? `${OR}/key` : p === "gemini" ? `${GEM}/v1beta/models?pageSize=200` : `${TS}/v1/models`;
    // Gemini takes its key in a header (never in the URL, so it can't end up in logs)
    const headers: Record<string, string> = p === "gemini" ? { "x-goog-api-key": key } : { Authorization: `Bearer ${key}` };
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (p === "gemini" && r.status === 400) return { ok: false, note: "Google refused this key." };
    if (r.status === 401 || r.status === 403) return { ok: false, note: `${PROVS[p].name} refused this key.` };
    if (!r.ok) return { ok: false, note: `${PROVS[p].name} answered ${r.status}. Try again in a minute.` };
    if (p === "openrouter") {
      const d: any = ((await r.json().catch(() => ({}))) as any)?.data ?? {};
      const left = d.limit_remaining;
      return { ok: true, note: left == null ? "Works. No spending limit set on this key." : `Works. $${Number(left).toFixed(2)} left on this key's limit.` };
    }
    if (p === "gemini") {
      const d: any = ((await r.json().catch(() => ({}))) as any) ?? {};
      const model = pickGemini((d.models ?? []).map((m: any) => String(m.name ?? "")));
      return { ok: true, note: `Works. Champ, Ask AI and Help me choose will use ${model}.`, model };
    }
    return { ok: true, note: "Works." };
  } catch (e) { return { ok: false, note: `Couldn't reach ${PROVS[p].name}: ${String((e as Error).message ?? e).slice(0, 80)}` }; }
}

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };
export function registerUserKeyRoutes(r: R) {
  const view = (uid: string) => {
    const v = load(uid);
    return { providers: (Object.keys(PROVS) as Prov[]).map((p) => ({ id: p, name: PROVS[p].name, connected: !!v[p], masked: v[p] ? mask(v[p]!.key) : null,
      added: v[p]?.added ?? null, checked: v[p]?.checked ?? null, ok: v[p]?.ok ?? null, model: v[p]?.model ?? null, used: v[p]?.used ?? null })) };
  };
  r.get("/api/me/provider-keys", (c) => { const w = who(c); if (!w) return c.json({ error: "Sign in first." }, 401); return view(w.user.id); });
  r.post("/api/me/provider-keys", async (c, b) => {
    const w = who(c); if (!w) return c.json({ error: "Sign in first." }, 401);
    const p = b?.provider as Prov, key = typeof b?.key === "string" ? b.key.trim() : "";
    if (!(p in PROVS)) return c.json({ error: "Pick OpenRouter, Typesafe (Jev) or Google Gemini." }, 400);
    if (!PROVS[p].re.test(key)) return c.json({ error: `That doesn't look like a valid ${PROVS[p].name} key. ${PROVS[p].hint}.` }, 400);
    const t = await verify(p, key);
    if (!t.ok) return c.json({ error: t.note }, 400);
    const v = load(w.user.id); v[p] = { key, added: new Date().toISOString(), checked: new Date().toISOString(), ok: true, ...(t.model ? { model: t.model } : {}) }; save(w.user.id, v);
    audit(w.user.email, "personal_key.connected", { provider: p, key: mask(key) });
    return { ok: true, note: t.note, ...view(w.user.id) };
  });
  r.post("/api/me/provider-keys/check", async (c, b) => {
    const w = who(c); if (!w) return c.json({ error: "Sign in first." }, 401);
    const p = b?.provider as Prov, v = load(w.user.id);
    if (!(p in PROVS) || !v[p]) return c.json({ error: "No key connected for that provider." }, 400);
    const t = await verify(p, v[p]!.key); v[p]!.checked = new Date().toISOString(); v[p]!.ok = t.ok; save(w.user.id, v);
    return { ok: t.ok, note: t.note, ...view(w.user.id) };
  });
  // admin: every connected AI key in the hub (masked), and removing one
  r.get("/api/admin/provider-keys", () => {
    let files: string[] = []; try { files = readdirSync(DIR()).filter((f) => f.endsWith(".json")); } catch { /* none yet */ }
    const ppl = new Map(users().map((u: any) => [u.id, u]));
    return files.flatMap((f) => { const uid = f.slice(0, -5), v = load(uid), u: any = ppl.get(uid);
      return (Object.keys(v) as Prov[]).filter((p) => p in PROVS).map((p) => ({ user_id: uid, owner: u ? { name: u.name, email: u.email } : { name: "(deleted person)" },
        provider: p, name: PROVS[p].name, masked: mask(v[p]!.key), added: v[p]!.added, checked: v[p]!.checked ?? null, ok: v[p]!.ok ?? null, used: v[p]!.used ?? null, model: v[p]!.model ?? null })); })
      .sort((a, b) => String(b.used ?? b.added).localeCompare(String(a.used ?? a.added)));
  });
  r.post("/api/admin/provider-keys/remove", (c, b) => {
    const w = who(c); if (!w) return c.json({ error: "Sign in first." }, 401);
    const uid = String(b?.user_id ?? ""), p = b?.provider as Prov, v = load(uid);
    if (!(p in PROVS) || !v[p]) return c.json({ error: "No such key." }, 404);
    const m = mask(v[p]!.key); delete v[p]; save(uid, v);
    audit(w.user.email, "personal_key.removed_by_admin", { user_id: uid, provider: p, key: m });
    return { ok: true };
  });
  r.post("/api/me/provider-keys/remove", (c, b) => {
    const w = who(c); if (!w) return c.json({ error: "Sign in first." }, 401);
    const p = b?.provider as Prov, v = load(w.user.id);
    if (!(p in PROVS) || !v[p]) return { ok: true, ...view(w.user.id) };
    const m = mask(v[p]!.key); delete v[p]; save(w.user.id, v);
    audit(w.user.email, "personal_key.removed", { provider: p, key: m });
    return { ok: true, ...view(w.user.id) };
  });
}
