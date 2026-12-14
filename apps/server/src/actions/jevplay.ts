/** Jev playground: ask Jev typed questions about any text, like console.typesafe.ai/playground.
 *  Goes through OpenRouter's decisions endpoint with the testing key (same as the rest of the hub), or straight to
 *  Typesafe's /v1/systemone if TYPESAFE_API_KEY is set. Respects the weekly test budget. */
import type { Context } from "hono";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCK_IF_PRESENT, DATA, JEV_MODEL, OR_SITE, TEST_KEY_FILE, TYPESAFE_KEY_FILE } from "../config";
import { keyFrom } from "../lib/io";
import { who } from "../auth/routes";
import { budgetBlock, testBudget } from "./misc";

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };
type Q = { type: "noul" | "choice" | "score"; instructions: string; criteria?: Record<string, string> | string[] };
const LOG = () => join(DATA, "jev_playground.jsonl");
const TS_URL = (process.env.TYPESAFE_SITE ?? "https://api.typesafe.ai").replace(/\/$/, "") + "/v1/systemone";

/** Check and clean the questions; returns an error message or the cleaned set. */
export function clean(qs: unknown): string | Record<string, Q> {
  if (!qs || typeof qs !== "object" || Array.isArray(qs)) return "Add at least one question.";
  const out: Record<string, Q> = {}, entries = Object.entries(qs as Record<string, any>);
  if (!entries.length) return "Add at least one question.";
  if (entries.length > 10) return "Up to 10 questions at a time.";
  for (const [name, q] of entries) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(name)) return `Question name “${name}”: use lowercase letters, numbers and _ (e.g. is_urgent).`;
    const instructions = String(q?.instructions ?? "").trim().slice(0, 2000);
    if (instructions.length < 3) return `Question “${name}”: write what you want to know.`;
    if (q?.type === "noul") out[name] = { type: "noul", instructions };
    else if (q?.type === "choice") {
      const c = Object.entries(q?.criteria ?? {}).map(([k, v]) => [String(k).trim().slice(0, 60), String(v ?? "").trim().slice(0, 500)] as const).filter(([k]) => k);
      if (c.length < 2 || c.length > 30) return `Question “${name}”: give 2 to 30 options.`;
      out[name] = { type: "choice", instructions, criteria: Object.fromEntries(c.map(([k, v]) => [k, v || k])) };
    } else if (q?.type === "score") {
      const lv = (Array.isArray(q?.criteria) ? q.criteria : []).map((x: unknown) => String(x ?? "").trim().slice(0, 300)).filter(Boolean);
      if (lv.length < 2 || lv.length > 10) return `Question “${name}”: give 2 to 10 levels, lowest first.`;
      out[name] = { type: "score", instructions, criteria: lv };
    } else return `Question “${name}”: pick a type (yes/no, pick one, or score).`;
  }
  return out;
}

export class JevError extends Error { constructor(msg: string, public status = 502, public body?: unknown) { super(msg); } }
/** Ask Jev typed questions about a state. Throws JevError with a plain message. */
export async function runJev(state: unknown, qs: Record<string, Q>) {
    const tsKey = keyFrom(TYPESAFE_KEY_FILE, "TYPESAFE_API_KEY")?.trim() || null;
    const orKey = tsKey ? null : keyFrom(TEST_KEY_FILE, "OPENROUTER_API_KEY");
    if (!tsKey && !orKey) throw new JevError("No testing key is set up. An admin can add it in Admin console → OpenRouter keys.", 503);
    if (!tsKey) { const blk = await budgetBlock(); if (blk) throw new JevError(String(blk.error), 402, blk); }
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch(tsKey ? TS_URL : OR_SITE + "/api/alpha/decisions", { method: "POST", signal: AbortSignal.timeout(60_000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tsKey ?? orKey}`, "User-Agent": "champions-ai-hub/1.0" },
        body: JSON.stringify({ model: tsKey ? "jev-latest" : JEV_MODEL, state, questions: qs }) });
    } catch (e) { throw new JevError(`Couldn't reach Jev: ${String((e as Error).message ?? e).slice(0, 160)}`); }
    const text = await res.text(); let d: any; try { d = JSON.parse(text); } catch { d = null; }
    if (!res.ok || !d) {
      const msg = d?.error?.message ?? (typeof d?.detail === "string" ? d.detail : Array.isArray(d?.detail) ? d.detail.map((x: any) => x.msg).join("; ") : text.slice(0, 200));
      throw new JevError(res.status === 402 || res.status === 403 ? `The testing key was refused (${res.status}): ${msg}` : `Jev returned an error (${res.status}): ${msg}`);
    }
    if (!String(d.model ?? "").includes("jev")) throw new JevError(`Answered by ${d.model ?? "an unknown model"}, not Jev, so it isn't shown.`);
    if (!tsKey) testBudget(true).catch(() => {});
    return { model: d.model, via: tsKey ? "Typesafe API" : "OpenRouter", seconds: +((Date.now() - t0) / 1000).toFixed(2), answers: d.answers ?? {}, usage: d.usage ?? {}, questions: qs };
}

export function registerJevPlay(r: R) {
  r.post("/api/jev/play", async (c, b) => {
    const w = who(c), state = typeof b?.state === "string" ? b.state.trim().slice(0, 20000) : b?.state;
    if (!state || (typeof state === "string" && state.length < 2)) return c.json({ error: "Paste some text for Jev to look at." }, 400);
    const qs = clean(b?.questions); if (typeof qs === "string") return c.json({ error: qs }, 400);
    const flat = typeof state === "string" ? state : JSON.stringify(state);
    for (const [re, why] of BLOCK_IF_PRESENT) if (re.test(flat)) return c.json({ error: why.replace("describe the task instead", "use made-up example data instead") }, 400);
    const out = await runJev(state, qs).catch((e: JevError) => e);
    if (out instanceof JevError) return c.json(out.body ?? { error: out.message }, out.status as any);
    try { appendFileSync(LOG(), JSON.stringify({ at: new Date().toISOString().replace(/\.\d+Z$/, "Z"), user: w?.user.id, state: typeof state === "string" ? state.slice(0, 2000) : state, ...out }) + "\n", { mode: 0o600 }); } catch { /* history is optional */ }
    return out;
  });

  /** Which key Jev runs on right now, and the budget left (for the playground's status line). */
  r.get("/api/jev/play/status", async () => {
    if (keyFrom(TYPESAFE_KEY_FILE, "TYPESAFE_API_KEY")) return { via: "typesafe" };
    if (!keyFrom(TEST_KEY_FILE, "OPENROUTER_API_KEY")) return { via: "none" };
    const b = await testBudget(); return { via: "openrouter", budget: b };
  });
  r.get("/api/jev/play/history", (c) => {
    const w = who(c); if (!existsSync(LOG())) return [];
    return readFileSync(LOG(), "utf8").trim().split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((x) => x && x.user === w?.user.id).slice(-15).reverse();
  });
}
