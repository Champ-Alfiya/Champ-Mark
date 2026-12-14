#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/vision/vbench.py: vision benchmark for the data team; models read document
 *  images (and PDFs, audio, video, spreadsheets), answers checked against exact keys.
 *
 *  npx tsx src/vbench.ts selftest                 # scorer checks on the answer keys (offline)
 *  npx tsx src/vbench.ts run --budget 2.5         # all models x tasks; run 1 for everyone first, then 2, then 3
 *  npx tsx src/vbench.ts report                   # -> results/vision/scores.json
 *
 *  House rules as obench: temperature 0, same prompt for all, candidates 3 runs, reference 1.
 *  A level passes when its 3-run mean >= 0.80 and no run < 0.50. Cost is what OpenRouter billed. */
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BENCH, key, MODELS_URL } from "./lib/env";
import {
  appendLine, div, dumps, F, fixed, fmt, JSONDecodeError, jsonl, loads, mean, median, min, mul, or, PyFloat, rawDecode, readText, round,
  sortedBy, sortedStr, str, strftime, strip, sum, truthy, val, writeText, type Num,
} from "./lib/py";
import { pyFloat, ValueError } from "./lib/pyjson";
import { reSearch, reSub } from "./lib/pyre";
import { head, isMain, parseArgs, poolCompleted, print, tail, urlopenJson } from "./lib/runtime";
import { call, generationCost, sameModel } from "./obench";

const HERE = join(BENCH, "vision");
const RES = join(BENCH, "results");
const PACK = loads(readText(join(HERE, "tasks.json")));
const TASKS: any[] = PACK.tasks, JOBS = PACK.jobs;
const OUT = join(RES, "vision"); mkdirSync(OUT, { recursive: true });
const LOG = join(OUT, "runlog.jsonl");
const MODELS = [  // ChatGPT baselines, the team's cheap models, today's hot releases, Deep's watch pick
  "openai/gpt-4o-mini", "openai/gpt-6.2-sol", "google/gemini-4-neon", "google/gemini-3.8-flash", "anthropic/claude-haiku-5.5",
  "xiaomi/mimo-v2.6-flash", "deepseek/deepseek-v4.1-flash", "z-ai/glm-5.3-flash", "thinkingmachines/inkling-2-mini",
  "google/gemma-4-31b-it", "qwen/qwen4-35b-a3b", "tencent/hy4-flash", "meta/muse-ember",
  // added for voice: models that accept audio (OpenAI's own audio model stands in for ChatGPT voice)
  "openai/gpt-audio-mini", "qwen/qwen3.8-omni-flash", "mistralai/voxtral-small-24b-2507", "google/gemini-3.5-flash-lite",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free"];
const NEEDS: Record<string, string | null> = { png: "image", jpg: "image", wav: "audio", pdf: null, mp4: "video", csv: "text" };   // PDFs: OpenRouter parses them for any model
const REFERENCE = "anthropic/claude-opus-5.5";

const CATALOG: Record<string, any> = {};
type Caps = Record<string, any>;

async function capabilities(): Promise<Caps> {
  const d = (await urlopenJson(MODELS_URL, undefined, {}, 60)).data;
  for (const m of d) CATALOG[m.id] = m;
  return Object.fromEntries(d.map((m: any) => [m.id, m.architecture.input_modalities]));
}

const ext = (f: string) => { const i = f.lastIndexOf("."); if (i < 0) throw new Error("IndexError: list index out of range"); return f.slice(i + 1); };

function can(caps: Caps, model: string, task: any): boolean {
  const e = ext(task.image);
  if (!(e in NEEDS)) throw new Error(`KeyError: '${e}'`);
  const need = NEEDS[e];
  const mods: any[] = model in caps ? caps[model] : [];
  if (need === null) return (mods.includes("text") && mods.includes("image")) || mods.includes("file");   // skip audio-only models for PDFs
  return mods.includes(need);
}

/** Deep's eval rules, per data type (track): tier first, pass^k, gaps are N/A, ID_MISMATCH is an error.
 *  A tier passes in a run when its task mean >= 0.80 and no task < 0.50; pass^k = it passes in every run. */
function tracksFor(model: string, rows: any[], caps: Caps): Record<string, any> {
  const mod = PACK.modality ?? {};
  const trackOf = (t: any) => (t.job in mod ? mod[t.job] : t.job);
  const out: Record<string, any> = {};
  for (const track of [...new Set(TASKS.map(trackOf))]) {
    const tt = TASKS.filter((t) => trackOf(t) === track);
    if (truthy(caps) && !tt.some((t) => can(caps, model, t))) { out[track] = { na: true }; continue; }
    const tiers: Record<string, any> = {}, cost: Record<number, unknown[]> = { 1: [], 2: [], 3: [] }, secs: unknown[] = [];
    let errors = 0;
    for (const tier of [1, 2, 3]) {
      const ids = tt.filter((t) => val(t.level) === tier).map((t) => t.id);
      const runs = new Map<number, Map<string, Num>>();
      for (const r of rows) {
        if (r.model === model && ids.includes(r.task)) {
          if (r.status === "ID_MISMATCH" || r.status.startsWith("ERR")) { errors += 1; continue; }
          const k = val(r.run);
          if (!runs.has(k)) runs.set(k, new Map());
          runs.get(k)!.set(r.task, r.score);
          cost[tier]!.push(r.cost_usd); secs.push(or(r.seconds, 0));
        }
      }
      const full = [...runs.values()].filter((v) => v.size === ids.length);   // only complete runs count
      if (!full.length) continue;
      const res = full.map((v) => [mean([...v.values()]), min([...v.values()])] as [Num, Num]);
      const ok = res.map(([m, lo]) => val(m) >= 0.8 && val(lo) >= 0.5);
      tiers[String(tier)] = {
        runs: full.length, mean: round(mean(res.map(([m]) => m)), 3), min: round(min(res.map(([, lo]) => lo)), 3),
        pass_runs: ok.filter(Boolean).length, passk: ok.every(Boolean),
      };
    }
    if (!Object.keys(tiers).length) continue;
    const basic = [...cost[1]!, ...cost[2]!], major = cost[3]!;
    out[track] = {
      tiers, errors,
      basic_passk: [1, 2].every((t) => truthy(tiers[t]?.passk)) && "1" in tiers && "2" in tiers,
      major_passk: truthy(tiers["3"]?.passk),
      usd_basic_1k: basic.length ? round(mul(1000, mean(basic)), 4) : null,
      usd_major_1k: major.length ? round(mul(1000, mean(major)), 4) : null,
      median_s: secs.length ? round(median(secs), 1) : null,
    };
  }
  return out;
}

// ---------------------------------------------------------------- scoring
const MONTHS = "january february march april may june july august september october november december".split(" ");

export function norm(s: unknown): string {
  let t = str(s).normalize("NFKD").replace(/[^\x00-\x7f]/g, "");   // Tomás == Tomas
  t = reSub("[^a-z0-9@.+]", "", t.toLowerCase());
  for (const m of MONTHS) if (t === m || t === m.slice(0, 3)) return m.slice(0, 3);   // "October" == "Oct"
  return t;
}

function num(v: unknown): number | null {
  try {
    return strip(str(v)) ? pyFloat(reSub("[^\\d.\\-]", "", str(v))) : null;
  } catch (e) { if (e instanceof ValueError) return null; throw e; }
}

const isNumber = (b: unknown) => typeof b === "number" || typeof b === "boolean" || b instanceof PyFloat;

export function same(a: unknown, b: unknown, tol: unknown = null): boolean {
  if (isNumber(b)) {
    const x = num(a), bv = val(b);
    return x !== null && (truthy(tol) ? Math.abs(x - bv) <= val(tol) * Math.abs(bv) : Math.abs(x - bv) < 0.011);
  }
  if (reSearch("^(?:[+\\d ]+)$", str(b)) && !str(b).endsWith("\n")) {   // re.fullmatch: phone numbers, digits only
    return reSub("\\D", "", str(a)) === reSub("\\D", "", str(b));
  }
  return norm(a) === norm(b);
}

/** Take the last complete top-level JSON object (models sometimes correct themselves). */
export function parse(text: string | null): any {
  const t = reSub("<think>.*?</think>", "", text || "", { s: true });
  let found: any = null, i = 0;
  while (i < t.length) {
    if (t[i] === "{") {
      try {
        const [obj, end] = rawDecode(t, i);
        if (obj && typeof obj === "object" && !Array.isArray(obj) && !(obj instanceof PyFloat)) found = obj;
        i = end; continue;
      } catch (e) { if (!(e instanceof JSONDecodeError)) throw e; }
    }
    i += 1;
  }
  return found;
}

/** for x in v (lists; strings by character; dict keys). */
function pyIter(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return Array.from(v);
  if (v && typeof v === "object" && !(v instanceof PyFloat)) return Object.keys(v);
  throw new TypeError(`'${v === null ? "NoneType" : typeof v}' object is not iterable`);
}
const isDict = (v: any) => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof PyFloat);
const pyLen = (v: any) => (typeof v === "string" ? Array.from(v).length : pyIter(v).length);
const getOr = (o: any, k: string, d: unknown) => (k in o ? o[k] : d);

function setf1(got: unknown, want: unknown[]): Num {
  const g = new Set(pyIter(or(got, [])).filter((x) => strip(str(x))).map(norm)), w = new Set(want.map(norm));
  if (!g.size && !w.size) return F(1);
  const tp = [...g].filter((x) => w.has(x)).length;
  return !tp ? F(0) : div(2 * tp, g.size + w.size);
}

/** Share of the answer key the model got exactly right (0..1). */
export function score(task: any, text: string): Num {
  const j = parse(text), A = task.answer, k = task.kind;
  if (!isDict(j)) return F(0);
  if (k === "rows") {
    const want = A.rows, got = or(getOr(j, "rows", null), []);
    let hits = 0;
    for (const w of want) for (const g of pyIter(got)) if (isDict(g) && Object.keys(w).every((f) => same(getOr(g, f, null), w[f]))) hits++;
    const h = div(hits, want.length);
    const first = val(h) < 1 ? h : F(1);   // min(1.0, h)
    return F(val(first) * (pyLen(got) <= want.length ? 1 : val(div(want.length, pyLen(got)))));
  }
  if (["set", "emails", "set_field"].includes(k)) { const key0 = Object.keys(A)[0]!; return setf1(getOr(j, key0, null), A[key0]); }
  if (k === "invoice_items") {
    const parts = [same(getOr(j, "currency", null), A.currency), same(getOr(j, "date", null), A.date), same(getOr(j, "total", null), A.total)];
    const got = or(getOr(j, "items", null), []);
    for (const w of A.items) parts.push(pyIter(got).some((g) => isDict(g) && same(getOr(g, "qty", null), w.qty) && same(getOr(g, "unit_price", null), w.unit_price)));
    return div(sum(parts), parts.length);
  }
  const ok: boolean[] = [], loose = new Set(getOr(task, "loose", []));
  for (const [f, w] of Object.entries(A) as [string, any][]) {
    const g = getOr(j, f, null);
    if (loose.has(f)) {   // free-form answer: right if it contains the expected value(s)
      if (Array.isArray(w)) {
        const items = (Array.isArray(g) ? g : [g]).filter(truthy).map(norm);
        ok.push(items.length === w.length && w.every((e) => items.some((it) => it.includes(norm(e)))));
      } else ok.push(norm(or(g, "")).includes(norm(w)));
      continue;
    }
    if (Array.isArray(w)) ok.push(val(setf1(g, w)) === 1.0);
    else ok.push(same(g, w, getOr(task, "tol", null)));
  }
  return div(sum(ok), ok.length);
}

// ---------------------------------------------------------------- running
const runlog = (): any[] => jsonl(LOG);

function content(task: any): unknown {
  const raw = readFileSync(join(HERE, "img", task.image));
  const b64 = raw.toString("base64"), e = ext(task.image);
  if (truthy(task.inline)) return task.prompt + "\n\n" + task.inline;   // spreadsheets: the CSV goes in the message, as people paste it
  let part: unknown;
  if (e === "mp4") part = { type: "video_url", video_url: { url: `data:video/mp4;base64,${b64}` } };
  else if (e === "wav") part = { type: "input_audio", input_audio: { data: b64, format: "wav" } };
  else if (e === "pdf") part = { type: "file", file: { filename: task.image, file_data: `data:application/pdf;base64,${b64}` } };
  else part = { type: "image_url", image_url: { url: `data:image/${e === "jpg" ? "jpeg" : "png"};base64,${b64}` } };
  return [{ type: "text", text: task.prompt }, part];
}

class Budget { spent: Num = F(0); constructor(public limit: Num | null) {} }

async function one(model: string, task: any, run: number, budget: Budget, k: string): Promise<any> {
  const r = await call(model, content(task), 6000, null, k);
  const ch = or(r.choices, [{}])[0];
  const text = or(or(ch.message, {}).content, "");
  const u = or(r.usage, {});
  let cost = or(u.cost, 0);
  if (!truthy(cost) && truthy(r.id) && !("error" in r)) cost = or(await generationCost(r.id, k), 0);
  const status = "error" in r ? "ERR " + head(str(r.error), 160) : !strip(text) ? "EMPTY" : !sameModel(model, r.model) ? "ID_MISMATCH" : "ok";
  const row = {
    task: task.id, job: task.job, level: task.level, model, run, status,
    score: status === "ok" ? score(task, text) : F(0), cost_usd: cost, seconds: r._secs ?? null,
    in_tokens: u.prompt_tokens ?? null, out_tokens: u.completion_tokens ?? null, provider: r.provider ?? null, answered: r.model ?? null,
    answer: tail(text, 1500), time: strftime("%Y-%m-%d %H:%M:%S"),
  };
  appendLine(LOG, dumps(row));
  budget.spent = sum([budget.spent, cost]);
  return row;
}

async function cmdRun(a: any) {
  const k = key();
  const budget = new Budget(a.budget);
  const done = new Set(runlog().filter((r) => r.status === "ok").map((r) => JSON.stringify([r.task, r.model, val(r.run)])));
  const models = [...MODELS, REFERENCE].filter((m) => !a.models || a.models.split(",").some((s: string) => m.includes(s)));
  const caps = await capabilities();
  const tasks = TASKS.filter((t) => !a.jobs || a.jobs.split(",").includes(t.job));
  const over = () => val(budget.spent) >= val(budget.limit);
  for (let run = 1; run <= a.runs; run++) {
    const jobs: [string, any, number][] = [];
    for (const m of models) for (const t of tasks) {
      if (!done.has(JSON.stringify([t.id, m, run])) && (run === 1 || m !== REFERENCE) && can(caps, m, t)) jobs.push([m, t, run]);
    }
    print(`run ${run}: ${jobs.length} calls to make`);
    await poolCompleted(jobs, a.workers, async (j) => (over() ? null : one(j[0], j[1], j[2], budget, k)), (row) => {
      if (row) print(`r${row.run} ${fmt(row.model, "36")} ${fmt(row.task, "10")} ${fmt(head(row.status, 30), "30")} ${fixed(row.score, 2)} $${fixed(budget.spent, 3)}`);
    });
    if (over()) { print(`BUDGET REACHED at $${fixed(budget.spent, 2)}`); break; }
  }
  print(`spent $${fixed(budget.spent, 3)}`);
}

async function cmdReport(_a: any) {
  const tasks = new Map(TASKS.map((t) => [t.id, t]));
  const allrows = runlog();
  for (const r of allrows) {   // re-score from the stored answer, so key fixes apply to past runs
    if (r.status === "ok") {
      if (!tasks.has(r.task)) throw new Error(`KeyError: '${r.task}'`);
      r.score = score(tasks.get(r.task), r.answer);
    }
  }
  const rows = allrows.filter((r) => !r.status.startsWith("ERR") && r.status !== "ID_MISMATCH");
  const by = new Map<string, any[]>();
  for (const r of rows) { const k = JSON.stringify([r.model, r.task]); if (!by.has(k)) by.set(k, []); by.get(k)!.push(r); }
  let caps: Caps;
  try { caps = await capabilities(); } catch { caps = {}; }
  const out: any = {
    rules: "Deep's Eval Sequence: tier first; a tier passes at mean >= 0.80 with no task < 0.50; pass^k over 3 runs; gaps N/A; ID_MISMATCH is an error",
    jobs: JOBS, modality: PACK.modality ?? {}, reference: REFERENCE, updated: strftime("%Y-%m-%d %H:%M"), models: [],
  };
  for (const m of [...MODELS, REFERENCE]) {
    const jobs: Record<string, any[]> = {}, costs: unknown[] = [], secs: unknown[] = [], jc: Record<string, unknown[]> = {}, js: Record<string, unknown[]> = {};
    let n = 0;
    for (const t of TASKS) {
      const rs = by.get(JSON.stringify([m, t.id])) ?? [];
      if (!rs.length) continue;
      const sc = rs.map((r) => r.score); n += rs.length;
      costs.push(...rs.map((r) => r.cost_usd)); secs.push(...rs.filter((r) => truthy(r.seconds)).map((r) => r.seconds));
      (jc[t.job] ??= []).push(...rs.map((r) => r.cost_usd));
      (js[t.job] ??= []).push(...rs.filter((r) => truthy(r.seconds)).map((r) => r.seconds));
      const lv = {
        level: t.level, runs: rs.length, mean: round(mean(sc), 3), min: round(min(sc), 3),
        passed: val(mean(sc)) >= 0.8 && val(min(sc)) >= 0.5, empty: rs.filter((r) => r.status === "EMPTY").length,
      };
      (jobs[t.job] ??= []).push(lv);
    }
    if (!Object.keys(jobs).length) continue;
    for (const j of Object.keys(jobs)) jobs[j] = sortedBy(jobs[j]!, (x) => x.level);
    const cant = sortedStr(new Set(TASKS.filter((t) => truthy(caps) && !can(caps, m, t)).map((t) => t.job)));
    const c = CATALOG[m] ?? {}, pr = "pricing" in c ? c.pricing : {};
    const lp = truthy(pr) ? (3 * val(toFloatLoose(getOr(pr, "prompt", 0))) + val(toFloatLoose(getOr(pr, "completion", 0)))) * 1e6 / 4 : null;
    out.models.push({
      model: m, reference: m === REFERENCE, calls: n, cannot: cant, inputs: m in caps ? caps[m] : [],
      tracks: tracksFor(m, allrows, caps), open_weights: truthy(c.hugging_face_id),
      list_price: lp !== null ? round(F(lp), 4) : null,
      jobs: Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, {
        levels: v, passed: v.length === 3 && v.every((x) => x.passed), levels_passed: v.filter((x) => x.passed).length,
        accuracy: round(mean(v.map((x) => x.mean)), 3),
        usd_per_1k: truthy(jc[k]) ? round(mul(1000, mean(jc[k]!)), 4) : null,
        median_s: truthy(js[k]) ? round(median(js[k]!), 1) : null,
      }])),
      accuracy: round(mean(Object.values(jobs).flatMap((v) => v.map((x) => x.mean))), 3),
      usd_per_1k: costs.length ? round(mul(1000, mean(costs)), 4) : null,
      median_s: secs.length ? round(median(secs), 1) : null,
    });
  }
  writeText(join(OUT, "scores.json"), dumps(out, { indent: 1 }));
  for (const m of sortedBy(out.models as any[], (x) => -val(x.accuracy))) {
    print(`${fmt(m.model, "38")} acc ${fixed(m.accuracy, 2)}  jobs ${Object.values(m.jobs).filter((j: any) => j.passed).length}/${Object.keys(m.jobs).length}  `
      + `$${fixed(or(m.usd_per_1k, 0), 3)}/1k  ${str(m.median_s)}s  calls ${m.calls}`);
  }
}
/** float(x) for catalog pricing values (strings or numbers). */
function toFloatLoose(x: unknown): Num {
  if (typeof x === "string") { const v = pyFloat(x); return F(v); }
  return F(val(x));
}

function cmdSelftest(_a: any) {
  let bad = 0;
  for (const t of TASKS) {
    const s = score(t, dumps(t.answer));
    if (val(s) !== 1.0) { print("KEY FAILS ITSELF", t.id, str(s)); bad++; }
    if (val(score(t, "no json here")) !== 0) { print("NON-JSON SCORED", t.id); bad++; }
  }
  print("selftest", !bad ? "OK" : `${bad} problems`);
}

async function main() {
  const a = parseArgs(process.argv.slice(2), {
    positional: { name: "cmd", choices: ["run", "report", "selftest"] },
    opts: { budget: { type: "float", default: F(2.5) }, runs: { type: "int", default: 3 }, workers: { type: "int", default: 8 }, models: { default: "" }, jobs: { default: "" } },
  }, "vbench.ts");
  await ({ run: cmdRun, report: cmdReport, selftest: cmdSelftest } as Record<string, (a: any) => unknown>)[a.cmd]!(a);
}

if (isMain(import.meta.url)) main().catch((e) => { process.stderr.write((e?.stack ?? String(e)) + "\n"); process.exit(1); });

