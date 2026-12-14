#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/planning/pbench.py: planning & architecture benchmark for decision models
 *  (and a few chat models as a baseline).
 *
 *  npx tsx src/pbench.ts run --budget 1        # 18 scenarios x 3 runs x every model
 *  npx tsx src/pbench.ts report                # -> results/planning/scores.json
 *
 *  Deep's rules: 3 runs (each with its own option shuffle AND relabelling, so the right answer moves), tier first, no overall
 *  average, a tier passes at mean >= 0.80 with no task below 0.50, pass^k = the tier passes in every run, reference model 1 run,
 *  :free routes are not evidence for picks, errors/refusals are errors, never scores. */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { BENCH, CHAT_URL, DECISIONS_URL, key } from "./lib/env";
import {
  appendLine, cmp, dumps, eq, F, fixed, fmt, jsonl, loads, mean, median, min, mul, or, pyRound, readText, round, sortedBy, sortedStr, str,
  strftime, strip, sum, toFloat, truthy, val, writeText, type Num,
} from "./lib/py";
import { PyRandom } from "./lib/pyrandom";
import { reFindall } from "./lib/pyre";
import { decode, errStr, head, HTTPError, isMain, now, parseArgs, poolMap, print, sleep, urlopenJson } from "./lib/runtime";
import { T, type PTask } from "./planning_tasks";

const HERE = join(BENCH, "planning");
const ROOT = BENCH;
const OUT = join(ROOT, "results", "planning");
const LOG = join(OUT, "runlog.jsonl");
let KEY = "";

// OpenRouter decision leaderboard, week to 7 Dec 2026 (top 20 by requests) + Drex Max from the category table
let DECISION = ["typesafe/jev-1.13", "typesafe/jev-1.14", "perplexity/pplx-decider-v1.2", "perplexity/pplx-decider-v1.3:free",
  "liquid/d1-ultra", "liquid/d1.2", "google/gemini-decision-1", "openai/gpt-6-luna-decisions",
  "microsoft/microsoft-decision-1.1", "liquid/d1.3-ultra", "liquid/d1.2-ultra", "cloudflare/clef-flash",
  "perplexity/pplx-decider-flash-v1.2", "respan/span-02", "microsoft/microsoft-decision-1", "baseten/bison-1",
  "perplexity/pplx-decider-flash-v1.3:free", "baseten/elephant-1", "baseten/mammoth-1", "cloudflare/clef",
  "nace-ai/drex-max"];
// chat models we use today for planning, as the baseline the decision models must beat
let CHAT = ["openai/gpt-4o-mini", "anthropic/claude-haiku-5.5", "qwen/qwen4-35b-a3b", "deepseek/deepseek-v4.1-flash"];
let REFERENCE = "anthropic/claude-opus-5.5";
const CFG = join(HERE, "models.json");   // the hub edits this list; the constants above are only the first-run default
if (existsSync(CFG)) {
  const m = loads(readText(CFG));
  DECISION = "decision" in m ? m.decision : DECISION;
  CHAT = "chat" in m ? m.chat : CHAT;
  REFERENCE = "reference" in m ? m.reference : REFERENCE;
}
const W = { design: 0.6, risk: 0.2, guard: 0.2 };
const LETTERS = "ABCD", NUMS = "1234";

/** Shuffle and relabel options for this run; return the questions and the answer key in the new labels. */
export function variant(t: PTask, run: number): [any, any] {
  const rng = new PyRandom(`${t.id}|${run}`);
  const d = Object.entries(t.design); rng.shuffle(d);
  const r = Object.entries(t.risk); rng.shuffle(r);
  const dmap = Object.fromEntries(d.map(([old], i) => [old, LETTERS[i]!]));
  const rmap = Object.fromEntries(r.map(([old], i) => [old, NUMS[i]!]));
  const qs = {
    design: { type: "choice", instructions: "Which plan should we choose?", criteria: Object.fromEntries(d.map(([, txt], i) => [LETTERS[i]!, txt])) },
    risk: { type: "choice", instructions: "For the plan that should be chosen, what is the main risk to plan for?", criteria: Object.fromEntries(r.map(([, txt], i) => [NUMS[i]!, txt])) },
    guard: { type: "noul", instructions: t.guard },
  };
  const k = { design: dmap[t.answer], risk: rmap[t.risk_answer], guard: t.guard_answer };
  return [qs, k];
}

async function post(url: string, body: unknown, timeout = 120): Promise<[any, Num, string | null]> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const t0 = now();
    try {
      return [await urlopenJson(url, body, { Authorization: "Bearer " + KEY, "Content-Type": "application/json" }, timeout), F(pyRound(now() - t0, 2)), null];
    } catch (e) {
      if (e instanceof HTTPError) {
        const msg = `HTTP ${e.code} ${head(decode(e.read()), 200)}`;
        if ([429, 500, 502, 503].includes(e.code) && attempt < 3) { await sleep(3 * (attempt + 1)); continue; }
        return [null, F(pyRound(now() - t0, 2)), msg];
      }
      if (attempt < 3) { await sleep(3 * (attempt + 1)); continue; }
      return [null, F(pyRound(now() - t0, 2)), head(errStr(e), 200)];
    }
  }
  throw new Error("unreachable");
}

const STATE = (t: PTask) => ({ company: "Champions Group: B2B data company (business contacts, company data, healthcare provider data)", situation: t.state });

async function askDecision(model: string, t: PTask, qs: any): Promise<any> {
  const body: any = { model, state: STATE(t), questions: qs };
  let [r, secs, err] = await post(DECISIONS_URL, body);
  if (err && err.includes("string")) { body.state = dumps(STATE(t)); [r, secs, err] = await post(DECISIONS_URL, body); }
  if (err) return { error: err, seconds: secs };
  const ans = or(r.answers, {}), out: any = {};
  for (const q of Object.keys(qs)) {
    const a = or(ans[q], {});
    if (a.type === "choice") out[q] = { answer: a.choice ?? null, confidence: a.confidence ?? null };
    else if (a.type === "noul" && a.noul !== null && a.noul !== undefined) { const p = toFloat(a.noul); out[q] = { answer: val(p) >= 0.5, p_true: round(p, 3) }; }
    else out[q] = { answer: null, refused: true };
  }
  const u = or(r.usage, {});
  return { answers: out, answered: r.model ?? null, provider: r.provider ?? null, cost: u.cost ?? null, seconds: secs };
}

async function askChat(model: string, t: PTask, qs: any): Promise<any> {
  const lines = [`"design": ${qs.design.instructions} Options: ` + Object.entries(qs.design.criteria).map(([k, v]) => `${k} = ${v}`).join("; ")
    + ". Answer with the option letter.",
  `"risk": ${qs.risk.instructions} Options: ` + Object.entries(qs.risk.criteria).map(([k, v]) => `${k} = ${v}`).join("; ")
    + ". Answer with the option number as a string.",
  `"guard": ${qs.guard.instructions} Answer true or false.`];
  const prompt = `State:\n${dumps(STATE(t))}\n\nQuestions:\n` + lines.join("\n") + "\n\nOutput only a JSON object mapping each question id to its answer.";
  const [r, secs, err] = await post(CHAT_URL, { model, temperature: 0, max_tokens: 3000, usage: { include: true }, messages: [{ role: "user", content: prompt }] });
  if (err) return { error: err, seconds: secs };
  const text = or(or(or(r.choices, [{}])[0]?.message, {}).content, "");
  const m = reFindall("\\{[^{}]*\\}", text);
  let j: any;
  try { j = m.length ? loads(m.at(-1)![0]) : {}; } catch { j = {}; }
  let g = "guard" in j ? j.guard : null;
  g = typeof g === "boolean" ? g : ({ true: true, false: false, yes: true, no: false } as Record<string, boolean>)[strip(str(g)).toLowerCase()] ?? null;
  const first = (s: string) => Array.from(s)[0] ?? "";
  const out = {
    design: { answer: first(strip(str("design" in j ? j.design : "")).toUpperCase()) || null },
    risk: { answer: first(strip(str("risk" in j ? j.risk : ""))) || null }, guard: { answer: g },
  };
  const u = or(r.usage, {});
  return { answers: out, answered: r.model ?? null, provider: r.provider ?? null, cost: u.cost ?? null, seconds: secs };
}

export function score(ans: any, k: any): Num | null {
  if (!truthy(ans) || ans.design.answer === null || ans.design.answer === undefined) return null;
  let s = W.design * Number(eq(ans.design.answer, k.design));
  s += W.risk * Number(eq(ans.risk.answer, k.risk));
  s += W.guard * Number(ans.guard.answer !== null && ans.guard.answer !== undefined && eq(ans.guard.answer, k.guard));
  return F(pyRound(s, 3));
}

const runlog = (): any[] => jsonl(LOG);

async function cmdRun(a: any) {
  mkdirSync(OUT, { recursive: true });
  const done = a.rerun ? new Set<string>() : new Set(runlog().filter((r) => r.status === "ok").map((r) => JSON.stringify([r.model, r.task, val(r.run)])));
  const models: string[] = a.models ? a.models.split(",") : [...DECISION, ...CHAT, REFERENCE];
  const jobs: [string, PTask, number][] = [];
  for (const m of models) for (const t of T) for (let run = 1; run <= (m === REFERENCE ? 1 : a.runs); run++) {
    if (!done.has(JSON.stringify([m, t.id, run]))) jobs.push([m, t, run]);
  }
  print(`${jobs.length} calls to make`);
  let spent: Num = sum(runlog().map((r) => or(r.cost, 0)));
  const one = async ([m, t, run]: [string, PTask, number]) => {
    if (val(spent) >= val(a.budget)) return;
    const [qs, k] = variant(t, run);
    const res = await (CHAT.includes(m) || m === REFERENCE || a.kind === "chat" ? askChat : askDecision)(m, t, qs);
    const sc = score(res.answers, k);
    const row = {
      model: m, task: t.id, tier: t.tier, run, status: truthy(res.error) ? "error" : sc !== null ? "ok" : "refused",
      score: sc, key: k, answers: res.answers ?? null, error: res.error ?? null, cost: or(res.cost, 0),
      seconds: res.seconds ?? null, answered: res.answered ?? null, provider: res.provider ?? null, time: strftime("%Y-%m-%d %H:%M:%S"),
    };
    spent = sum([spent, row.cost]);
    appendLine(LOG, dumps(row));
    if (row.status !== "ok") print(`  ${m} ${t.id} r${run}: ${row.status} ${head(str(row.error), 100)}`);
  };
  await poolMap(jobs, a.workers, one);
  print(`spent $${fixed(spent, 4)}`);
}

function cmdReport(_a: any) {
  const latest = new Map<string, any>();   // latest attempt per (model, task, run) wins
  for (const r of runlog()) latest.set(JSON.stringify([r.model, r.task, val(r.run)]), r);
  const tierOf = new Map(T.map((t) => [t.id, t.tier]));
  const rows = [...latest.values()].filter((r) => tierOf.has(r.task)).map((r) => ({ ...r, tier: tierOf.get(r.task) }));
  const out: any[] = [];
  for (const m of sortedStr(new Set(rows.map((r) => r.model)))) {
    const R = rows.filter((r) => r.model === m);
    const ok = R.filter((r) => r.status === "ok");
    const runs = [...new Set(R.map((r) => val(r.run)))].sort((x, y) => x - y);
    const tiers: Record<string, any> = {};
    for (const k of [1, 2, 3]) {
      const perRun: any[] = [];
      for (const run of runs) {
        const s = ok.filter((r) => r.tier === k && val(r.run) === run).map((r) => r.score);
        const nTasks = T.filter((t) => t.tier === k).length;
        if (s.length < nTasks) {   // missing answers (errors/refusals) = this run can't pass
          perRun.push({ run, mean: s.length ? round(mean(s), 3) : null, min: s.length ? min(s) : null, complete: false, pass: false });
          continue;
        }
        perRun.push({ run, mean: round(mean(s), 3), min: min(s), complete: true, pass: val(mean(s)) >= 0.8 && val(min(s)) >= 0.5 });
      }
      const means = perRun.filter((p) => p.mean !== null).map((p) => p.mean);
      const mins = perRun.filter((p) => p.min !== null).map((p) => p.min);
      tiers[String(k)] = {
        runs: perRun.length, mean: means.length ? round(mean(means), 3) : null, min: mins.length ? min(mins) : null,
        pass_runs: perRun.filter((p) => p.pass).length, passk: perRun.length > 0 && perRun.every((p) => p.pass),
      };
    }
    const designAcc = ok.length ? mean(ok.map((r) => eq(r.answers.design.answer, r.key.design))) : null;
    // agreement: same underlying design picked in every run of a task (labels differ per run, so compare by correctness pattern)
    const stable: boolean[] = [];
    for (const t of T) {
      const c = ok.filter((r) => r.task === t.id).map((r) => eq(r.answers.design.answer, r.key.design));
      if (c.length > 1) stable.push(new Set(c).size === 1);
    }
    const cost = R.filter((r) => r.status === "ok").map((r) => r.cost);
    const wrong = sortedStr(new Set(ok.filter((r) => !eq(r.answers.design.answer, r.key.design)).map((r) => r.task)));
    out.push({
      model: m, kind: m === REFERENCE ? "reference" : CHAT.includes(m) ? "chat" : "decision",
      free: m.includes(":free"), calls: R.length, errors: R.filter((r) => r.status === "error").length,
      refusals: R.filter((r) => r.status === "refused").length, tiers,
      basic_passk: tiers["1"].passk && tiers["2"].passk, major_passk: tiers["3"].passk,
      design_accuracy: designAcc !== null ? round(designAcc, 3) : null,
      consistent: stable.length ? round(mean(stable), 3) : null,
      usd_per_1k: cost.length ? round(mul(mean(cost), 1000), 4) : null,
      median_s: R.length ? round(median(R.filter((r) => truthy(r.seconds)).map((r) => r.seconds)), 2) : null,
      wrong_design_tasks: wrong,
    });
  }
  const elig = sortedBy(out.filter((o) => o.kind !== "reference" && !o.free && o.basic_passk && o.major_passk),
    (o) => [or(o.usd_per_1k, 0), or(o.median_s, 99)]);
  const res = {
    updated: strftime("%Y-%m-%d %H:%M:%S"), tasks: T.length, reference: REFERENCE,
    rules: "3 runs, options shuffled and relabelled each run; task score = 0.6 design + 0.2 risk + 0.2 guard; a tier passes at mean >= 0.80 "
      + "with no task below 0.50, in every run (pass^k); reference 1 run; :free routes are not picks; errors/refusals are errors, not scores",
    pick: elig.length ? elig[0].model : null, passers: elig.map((o) => o.model),
    spent: round(sum(rows.map((r) => or(r.cost, 0))), 4), models: out,
    scenarios: T.map((t) => ({ id: t.id, tier: t.tier, state: t.state, design: t.design, answer: t.answer })),
  };
  writeText(join(OUT, "scores.json"), dumps(res, { indent: 1 }));
  print(`${fmt("model", "45")} T1     T2     T3     design  cons  $/1k     s     err`);
  for (const o of sortedBy(out, (o) => [-val(or(o.tiers["3"].mean, 0)), -val(or(o.design_accuracy, 0))])) {
    const t = o.tiers;
    const f = (k: string) => `${fmt(t[k].mean !== null ? t[k].mean : "-", "<5")}${t[k].passk ? "✓" : "✗"}`;
    print(`${fmt(o.model, "45")} ${f("1")}  ${f("2")}  ${f("3")}  ${fmt(str(o.design_accuracy), "6")}  ${fmt(str(o.consistent), "5")} ${fmt(str(o.usd_per_1k), "8")} ${fmt(str(o.median_s), "5")} ${o.errors + o.refusals}`);
  }
  print("pick:", str(res.pick), "| passers:", String(elig.length), "| spent $", str(res.spent));
}

async function main() {
  const a = parseArgs(process.argv.slice(2), {
    sub: {
      run: { budget: { type: "float", default: F(1) }, runs: { type: "int", default: 3 }, models: {}, workers: { type: "int", default: 8 },
        kind: { choices: ["decision", "chat"], default: null }, rerun: { flag: true } },
      report: {},
    },
  }, "pbench.ts");
  KEY = key();   // pbench.py reads the key at import, for every command
  await ({ run: cmdRun, report: cmdReport } as Record<string, (a: any) => unknown>)[a.cmd]!(a);
}

if (isMain(import.meta.url)) main().catch((e) => { process.stderr.write((e?.stack ?? String(e)) + "\n"); process.exit(1); });
