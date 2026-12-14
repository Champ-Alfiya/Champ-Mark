/** "Find the right model" AI helper on the Small & multimodal page.
 *  A person describes a job in their own words; the advisor model picks from OUR tested models and the listed
 *  open-weight models only (every pick is checked against those lists, so it can't invent a model).
 *  Uses the testing key and respects the weekly test budget, like the rest of the hub. */
import type { Context } from "hono";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { ADVISOR_MODEL, BLOCK_IF_PRESENT, DATA, OR, TEST_KEY_FILE } from "../config";
import { keyFrom } from "../lib/io";
import { who } from "../auth/routes";
import { budgetBlock, testBudget } from "./misc";
import { LOCAL_MODELS, needGb, smallView, usableGb } from "../views/small";
import { chatBody, chatTarget } from "../auth/userkeys";

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };
const BITS: Record<string, number> = { Q8: 8.5, Q6: 6.6, Q5: 5.7, Q4: 4.8 };
const pct = (x: number | null | undefined) => (x == null ? "?" : Math.round(x * 100) + "%");

/** The facts the advisor may use: compact, all from our own data. */
export function advisorFacts(ram: number) {
  const d = smallView() as any, mm = d.multimodal;
  const L: string[] = [];
  if (mm) {
    const groups: Record<string, string[]> = {};
    for (const [job, g] of Object.entries<string>(mm.modality ?? {})) (groups[g] ??= []).push(job);
    L.push("OUR MEDIA TEST (36 work files, 12 jobs, 3 levels, 3 runs; accuracy = share of answers right). Per kind of input, models that can read it:");
    for (const [g, jobs] of Object.entries(groups)) {
      const rows = (mm.models as any[]).filter((m) => !m.reference).map((m) => {
        const v = jobs.map((j) => m.jobs[j]).filter(Boolean);
        return v.length === jobs.length ? { m, a: v.reduce((s: number, x: any) => s + (x.accuracy ?? 0), 0) / v.length } : null;
      }).filter(Boolean).sort((x: any, y: any) => y.a - x.a).slice(0, 8);
      L.push(`- ${g} (${jobs.map((j) => mm.jobs[j]).join("; ")}): ` + rows.map((r: any) => `${r.m.model} ${pct(r.a)} $${r.m.usd_per_1k}/1k ${r.m.median_s}s${r.m.open_weights ? " open" : ""}`).join(" | "));
    }
  }
  const q = d.quant ?? {};
  if (Object.keys(q).length) {
    L.push("OUR PRECISION TEST (use-case tests passed in all 3 runs):");
    for (const [b, V] of Object.entries<any>(q)) L.push(`- ${b}: ` + Object.entries<any>(V).map(([k, v]) => `${k} ${v.passed.length}/${v.tested} $${v.cost_per_1k}/1k`).join(", "));
  }
  L.push(`OPEN-WEIGHT MODELS THAT CAN RUN LOCALLY (not tested by us yet; this computer has ${ram} GB, about ${usableGb(ram).toFixed(1)} GB free for a model):`);
  for (const m of LOCAL_MODELS) {
    const fit = Object.entries(BITS).find(([, bits]) => needGb(m.b, bits) <= usableGb(ram))?.[0] ?? "does not fit";
    L.push(`- ${m.id} (${m.b}B${(m as any).active ? `, ${(m as any).active}B active` : ""}; reads ${m.reads.join("+")}; best precision that fits: ${fit}): ${m.good}`);
  }
  const known = new Set<string>([...((mm?.models ?? []) as any[]).map((m) => m.model), ...LOCAL_MODELS.map((m) => m.id)]);
  return { text: L.join("\n"), known };
}

const SYSTEM = `You help people at Champions Group pick an AI model for a job. Use ONLY the facts given (our own test results and the listed open-weight models). Never name a model that isn't in the facts.
Rules: prefer models that scored 90%+ on the matching kind of input; if the data must stay on our computers or the person wants it offline, pick from the open-weight local list and say which precision fits; say plainly when a local model is untested by us; keep it short and in plain words.
Reply with JSON only: {"pick":{"model":"<exact id from the facts>","where":"cloud" or "this computer","precision":"Q8|Q4|null","why":"one sentence"},"also":[{"model":"<exact id>","why":"short"}],"watch_out":"one short sentence","next_step":"one short sentence"}`;

export function registerSmallAdvisor(r: R) {
  r.post("/api/small/advise", async (c, b) => {
    const w = who(c), qtext = typeof b?.question === "string" ? b.question.trim().slice(0, 800) : "";
    if (qtext.length < 8) return c.json({ error: "Describe the job in a sentence, e.g. \"read invoices on my laptop, cheap\"." }, 400);
    for (const [re, why] of BLOCK_IF_PRESENT) if (re.test(qtext)) return c.json({ error: why }, 400);
    const ram = [8, 16, 24, 32, 48, 64, 128].includes(+b?.ram_gb) ? +b.ram_gb : 8;
    // only the KIND of a dropped file is sent (never the file or its name)
    const kind = ["image", "file", "audio", "video"].includes(b?.file_kind) ? b.file_kind : null;
    const kindNote = kind ? `\n(The person dropped a ${kind === "file" ? "PDF/spreadsheet" : kind} file to show what the model must read.)` : "";
    const ct = chatTarget(ADVISOR_MODEL), key = ct.key;
    if (!key) return c.json({ error: "No testing key is set up. An admin can add it in Admin console → Model keys." }, 503);
    if (ct.via === "shared") { const blk = await budgetBlock(); if (blk) return c.json(blk, 402); }
    const facts = advisorFacts(ram), t0 = Date.now();
    let d: any;
    try {
      const res = await fetch(ct.url, { method: "POST", signal: AbortSignal.timeout(60_000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "X-Title": "AI Model Hub" },
        body: JSON.stringify(chatBody(ct, { model: ADVISOR_MODEL, temperature: 0, max_tokens: 600, usage: { include: true },
          messages: [{ role: "system", content: SYSTEM }, { role: "user", content: `FACTS\n${facts.text}\n\nTHE JOB\n${qtext}${kindNote}` }] })) });
      d = await res.json().catch(() => null);
      if (!res.ok || !d) return c.json({ error: `The AI didn't answer (${res.status}): ${String(d?.error?.message ?? "").slice(0, 160)}` }, 502);
    } catch (e) { return c.json({ error: `Couldn't reach the AI: ${String((e as Error).message ?? e).slice(0, 120)}` }, 502); }
    const raw = String(d.choices?.[0]?.message?.content ?? "");
    let a: any = null;
    try { a = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { a = null; }
    if (!a?.pick?.model) return c.json({ error: "The AI's answer couldn't be read. Try rephrasing." }, 502);
    // Grounding: drop anything that isn't one of our models.
    const ok = (m: any) => m && typeof m.model === "string" && facts.known.has(m.model);
    if (!ok(a.pick)) return c.json({ error: "The AI suggested a model we haven't tested or listed, so it isn't shown. Try rephrasing." }, 502);
    const out = {
      pick: { model: a.pick.model, where: a.pick.where === "this computer" ? "this computer" : "cloud", precision: a.pick.precision && a.pick.precision !== "null" ? String(a.pick.precision).slice(0, 8) : null, why: String(a.pick.why ?? "").slice(0, 300) },
      also: (Array.isArray(a.also) ? a.also : []).filter(ok).slice(0, 3).map((x: any) => ({ model: x.model, why: String(x.why ?? "").slice(0, 200) })),
      watch_out: String(a.watch_out ?? "").slice(0, 240), next_step: String(a.next_step ?? "").slice(0, 240),
      ai: ADVISOR_MODEL, cost: +(d.usage?.cost ?? 0), seconds: +((Date.now() - t0) / 1000).toFixed(1), ram_gb: ram,
    };
    testBudget(true).catch(() => {});
    try { appendFileSync(join(DATA, "small_advisor.jsonl"), JSON.stringify({ at: new Date().toISOString(), user: w?.user.id, question: qtext, ...out }) + "\n", { mode: 0o600 }); } catch { /* optional */ }
    return out;
  });
}
