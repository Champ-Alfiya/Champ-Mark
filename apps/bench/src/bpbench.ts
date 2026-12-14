#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/bigplan/bpbench.py: planning & architecture benchmark for the big models
 *  (long written plans for managers, HR, leadership).
 *
 *  npx tsx src/bpbench.ts run --budget 20      # every model x 12 tasks, then two judges grade every plan
 *  npx tsx src/bpbench.ts report               # -> results/bigplan/scores.json
 *
 *  Grading: each plan is checked against the task's checklist (8 items) and hard constraints by TWO judges from
 *  different labs; an item counts 1 if both say met, 0.5 if one does. A task passes at checklist score >= 0.85
 *  (7 of 8) with no hard constraint broken (a break needs both judges to agree). Errors and empty answers are
 *  errors, never scores. The spending cap is checked before every call. */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { BENCH, CHAT_URL, key } from "./lib/env";
import {
  add, appendLine, div, dumps, F, fixed, fmt, jsonl, loads, mean, median, or, pyRound, readText, round, sortedBy, splitWs, str, strftime,
  strip, sum, truthy, val, writeText, PyFloat, type Num,
} from "./lib/py";
import { reSearch, reSub } from "./lib/pyre";
import { decode, errStr, head, HTTPError, isMain, now, parseArgs, poolMap, print, sleep, urlopen } from "./lib/runtime";

const HERE = join(BENCH, "bigplan");
const ROOT = BENCH;
const OUT = join(ROOT, "results", "bigplan");
const PLANS = join(OUT, "plans");
const LOG = join(OUT, "runlog.jsonl");
const JUDGE_LOG = join(OUT, "judgments.jsonl");
let KEY = "";
const PACK = loads(readText(join(HERE, "tasks.json")));

let MODELS = ["liquid/lfm-3-1.7b", "liquid/lfm-2.5-24b-a2b", "qwen/qwen4-max", "x-ai/grok-4.7",
  "anthropic/claude-opus-5.5", "google/gemini-4-carbon", "google/gemini-4-argon",
  "openai/gpt-6.2-astra", "openai/gpt-6.2-astra-pro"];          // cheapest first, so the cap hits the priciest last
const JUDGES = ["anthropic/claude-sonnet-5.5", "openai/gpt-6.2-sol"];
const CFG = join(HERE, "models.json");
if (existsSync(CFG)) { const m = loads(readText(CFG)); MODELS = "models" in m ? m.models : MODELS; }
const PASS_AT = 0.85;

const SYSTEM = "You are an experienced operator at a B2B data company. Write the plan the manager asked for. Be specific: use the numbers "
  + "given, show calculations where money, headcount or time is involved, and respect every limit in the brief. "
  + `Use clear headings. Keep it under ${str(PACK.word_limit)} words.`;

/** post(body): 3 attempts; returns [reply, seconds, null] or [null, 0, error]. */
async function post(body: unknown, timeout = 420): Promise<[any, Num, string | null]> {
  let err: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = now();
    try {
      const raw = await urlopen(CHAT_URL, body, { Authorization: "Bearer " + KEY, "Content-Type": "application/json" }, timeout);
      return [loads(raw.toString("utf8")), F(now() - t0), null];
    } catch (e) {
      if (e instanceof HTTPError) {
        err = `HTTP ${e.code}: ${decode(e.read().subarray(0, 200), true)}`;
        if ([400, 401, 402, 403, 404].includes(e.code)) break;
      } else err = head(errStr(e), 200);
    }
    await sleep(3 * (attempt + 1));
  }
  return [null, 0, err];
}

class Budget {
  spent: Num = F(0); stopped = false;
  constructor(public cap: Num) {}
  ok(est: number) { if (val(this.spent) + est > val(this.cap)) { this.stopped = true; return false; } return true; }
  add(c: unknown) { this.spent = add(this.spent, or(c, 0)); }
}

const rows = (p: string): any[] => jsonl(p);
const append = (p: string, r: unknown) => appendLine(p, dumps(r));
const planPath = (model: string, tid: string) => join(PLANS, reSub("[^\\w.-]", "_", model), `${tid}.md`);
const words = (text: string) => splitWs(text).length;

async function writePlan(model: string, t: any, budget: Budget) {
  if (!budget.ok(model.includes("astra") ? 0.6 : 0.2)) return;
  const body = { model, max_tokens: 16000, usage: { include: true }, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: t.brief }] };
  const [r, secs, err] = await post(body);
  let text = "";
  const u = or(or(r, {}).usage, {});
  if (truthy(r) && truthy(r.choices)) text = or(or(r.choices[0].message, {}).content, "");
  const cost = or(u.cost, 0);
  budget.add(cost);
  const status = strip(text) ? "ok" : err ? "error" : "empty";
  if (strip(text)) { const p = planPath(model, t.id); mkdirSync(dirname(p), { recursive: true }); writeText(p, text); }
  append(LOG, {
    time: strftime("%Y-%m-%d %H:%M:%S"), model, task: t.id, status, error: err, cost, secs: round(secs, 1),
    answered: or(r, {}).model ?? null, provider: or(r, {}).provider ?? null, in: u.prompt_tokens ?? null, out: u.completion_tokens ?? null,
    words: words(text),
  });
  print(`  ${fmt(model, "34s")} ${t.id} ${fmt(status, "5s")} $${fixed(cost, 4)} ${fmt(secs, "5.1f")}s ${words(text)}w`);
}

const JUDGE_PROMPT = (brief: string, plan: string, items: string, cons: string) => `You grade a written plan against a checklist. Be strict and literal: an item is met only if the plan clearly does it.
Check arithmetic yourself where the plan states totals.

BRIEF:
${brief}

PLAN:
${plan}

CHECKLIST:
${items}

HARD CONSTRAINTS (broken = the plan violates it, by its own numbers or by clearly ignoring it):
${cons}

Reply with JSON only: {"items": [true/false for each checklist item, in order], "broken": [true/false for each hard constraint, in order], "note": "one sentence on the biggest weakness"}`;

/** len(x) as Python would take it (lists, strings, dicts); TypeError otherwise. */
function pyLen(x: unknown): number {
  if (Array.isArray(x)) return x.length;
  if (typeof x === "string") return Array.from(x).length;
  if (x && typeof x === "object" && !(x instanceof PyFloat)) return Object.keys(x).length;
  throw new TypeError("object has no len()");
}
/** for x in v */
function pyIter(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return Array.from(v);
  if (v && typeof v === "object") return Object.keys(v);
  throw new TypeError("object is not iterable");
}

async function judge(model: string, t: any, judgeModel: string, budget: Budget) {
  const p = planPath(model, t.id);
  if (!existsSync(p) || !budget.ok(0.05)) return;
  const prompt = JUDGE_PROMPT(t.brief, head(readText(p), 30000),
    t.checklist.map((x: string, i: number) => `${i + 1}. ${x}`).join("\n"),
    t.constraints.map((x: string, i: number) => `${i + 1}. ${x}`).join("\n"));
  const [r, , err] = await post({ model: judgeModel, max_tokens: 4000, temperature: 0, usage: { include: true },
    response_format: { type: "json_object" }, messages: [{ role: "user", content: prompt }] });
  const u = or(or(r, {}).usage, {});
  const cost = or(u.cost, 0);
  budget.add(cost);
  let out: any = null;
  try {
    const txt = r.choices[0].message.content;
    if (typeof txt !== "string") throw new TypeError("expected string");
    out = loads(reSearch("\\{.*\\}", txt, { s: true })![0]);
    if (!(pyLen(out.items) === t.checklist.length && pyLen(out.broken) === t.constraints.length)) throw new Error("AssertionError");
  } catch { out = null; }
  append(JUDGE_LOG, {
    time: strftime("%Y-%m-%d %H:%M:%S"), model, task: t.id, judge: judgeModel, ok: out !== null, error: err, cost,
    items: out && pyIter(out.items).map(truthy), broken: out && pyIter(out.broken).map(truthy),
    note: out && head(str("note" in out ? out.note : ""), 300),
  });
}

async function run(args: any) {
  mkdirSync(OUT, { recursive: true });
  const budget = new Budget(args.budget);
  const models: string[] = args.models ? args.models.split(",") : MODELS;
  const done = new Set(rows(LOG).filter((r) => r.status === "ok").map((r) => JSON.stringify([r.model, r.task])));
  const jobs: [string, any][] = [];
  for (const m of models) for (const t of PACK.tasks) if (args.rerun || !done.has(JSON.stringify([m, t.id]))) jobs.push([m, t]);
  print(`${jobs.length} plans to write, cap $${str(args.budget)}`);
  await poolMap(jobs, args.workers, ([m, t]) => writePlan(m, t, budget));
  const judged = new Set(rows(JUDGE_LOG).filter((r) => r.ok).map((r) => JSON.stringify([r.model, r.task, r.judge])));
  const jj: [string, any, string][] = [];
  for (const m of models) for (const t of PACK.tasks) for (const j of JUDGES) {
    if (existsSync(planPath(m, t.id)) && (args.rerun || !judged.has(JSON.stringify([m, t.id, j])))) jj.push([m, t, j]);
  }
  print(`${jj.length} gradings to do`);
  await poolMap(jj, args.workers, ([m, t, j]) => judge(m, t, j, budget));
  print(`Spent this session: $${fixed(budget.spent, 4)}` + (budget.stopped ? "  (BUDGET REACHED)" : ""));
  report();
}

function report() {
  const plans = new Map<string, any[]>(), planModels: string[] = [];
  for (const r of rows(LOG)) {
    const k = JSON.stringify([r.model, r.task]);
    if (!plans.has(k)) { plans.set(k, []); planModels.push(r.model); }
    plans.get(k)!.push(r);
  }
  const grades = new Map<string, Record<string, any>>();
  for (const r of rows(JUDGE_LOG)) {
    if (truthy(r.ok)) {
      const k = JSON.stringify([r.model, r.task]);
      if (!grades.has(k)) grades.set(k, {});
      grades.get(k)![r.judge] = r;   // latest per judge wins
    }
  }
  const out: any[] = [];
  const models = [...new Set(planModels)];
  for (const m of models) {
    const per: any[] = [], secs: unknown[] = [], wordsL: unknown[] = [];
    let cost: Num = F(0), errs = 0;
    for (const t of PACK.tasks) {
      const pr = plans.get(JSON.stringify([m, t.id])) ?? [];
      const ok = pr.filter((x) => x.status === "ok");
      cost = add(cost, sum(pr.map((x) => or(x.cost, 0))));
      if (!ok.length) {
        errs += pr.length ? 1 : 0;
        per.push({ task: t.id, status: pr.length ? "error" : "missing" });
        continue;
      }
      const last = ok.at(-1); secs.push(last.secs); wordsL.push(last.words);
      const g = grades.get(JSON.stringify([m, t.id])) ?? {};
      const gv = Object.values(g);
      if (gv.length < JUDGES.length) { per.push({ task: t.id, status: "ungraded" }); continue; }
      const items = t.checklist.map((_: unknown, i: number) => div(sum(gv.map((j) => j.items[i])), gv.length));
      const broken = t.constraints.map((_: unknown, i: number) => gv.every((j) => truthy(j.broken[i])));
      const score = div(sum(items), items.length);
      per.push({
        task: t.id, status: "graded", score: round(score, 3), broken: t.constraints.filter((_: unknown, i: number) => broken[i]),
        passed: val(score) >= PASS_AT && !broken.some(Boolean), words: last.words,
        missed: t.checklist.filter((_: unknown, i: number) => val(items[i]) < 1),
        notes: gv.filter((j) => truthy(j.note)).map((j) => j.note),
      });
      cost = add(cost, 0 * val(sum(gv.map((j) => or(j.cost, 0)))));   // judge cost is reported separately
    }
    const gr = per.filter((p) => p.status === "graded");
    out.push({
      model: m, graded: gr.length, tasks: PACK.tasks.length, errors: errs,
      passed: gr.filter((p) => p.passed).length, score: gr.length ? round(mean(gr.map((p) => p.score)), 3) : null,
      broken: gr.filter((p) => p.broken.length > 0).length,
      usd_per_plan: round(div(cost, Math.max(1, per.filter((p) => p.status !== "missing").length)), 4),
      usd_total: round(cost, 4), median_s: secs.length ? round(median(secs), 1) : null,
      median_words: wordsL.length ? Math.trunc(val(median(wordsL))) : null, per_task: per,
    });
  }
  const sortedOut = sortedBy(out, (x) => [-val(or(x.passed, 0)), -val(or(x.score, 0)), x.usd_per_plan]);
  const jc = sum(rows(JUDGE_LOG).map((r) => or(r.cost, 0)));
  const res = {
    updated: strftime("%Y-%m-%d %H:%M"), tasks: PACK.tasks.length, judges: JUDGES, pass_at: PASS_AT,
    rules: "2 judges from different labs grade an 8-item checklist per plan; task passes at >= 85% (7 of 8) with no hard limit broken",
    spent_plans: round(sum(rows(LOG).map((r) => or(r.cost, 0))), 4), spent_judges: round(jc, 4),
    task_titles: Object.fromEntries(PACK.tasks.map((t: any) => [t.id, `${t.area}: ${t.title}`])), models: sortedOut,
  };
  writeText(join(OUT, "scores.json"), dumps(res, { indent: 1 }));
  for (const x of sortedOut) {
    print(`${fmt(x.model, "34s")} passed ${x.passed}/${x.graded} score ${str(x.score)} broken ${x.broken} $${str(x.usd_per_plan)}/plan ${str(x.median_s)}s`);
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2), {
    sub: { run: { budget: { type: "float", default: 20 }, models: { default: "" }, workers: { type: "int", default: 8 }, rerun: { flag: true } }, report: {} },
  }, "bpbench.ts");
  KEY = key();   // bpbench.py reads the key at import, for every command
  if (a.cmd === "run") await run(a); else report();
}

if (isMain(import.meta.url)) main().catch((e) => { process.stderr.write((e?.stack ?? String(e)) + "\n"); process.exit(1); });
