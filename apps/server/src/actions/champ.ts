/** Champ, the ask-anything bot: a decision model routes the question, tools look things up, every figure in the answer
 *  is checked against the data it was given. Ported from server.py (champ_ask and everything behind it). */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADVISOR_MODEL, BENCH, CACHE, LANES, OR, OR_SITE, REFERENCES, TEST_KEY_FILE } from "../config";
import { keyFrom, nowIso } from "../lib/io";
import { pyRound } from "../lib/py";
import { post } from "../routes";
import { CHAMP_ROUTER } from "../views/basic";
import { benchmark, hotView, marketView, stackReport } from "../views/core";
import { visionView } from "../views/results";
import { cmpStr, cpLen, pyLoads, pyRepr, pyStrip, type PyVal } from "../views/results/pyjson";
import { pyRe } from "../views/results/pyre";
import { anyBlocked } from "./guard";
import { ensureFresh } from "./fresh";
import {
  appendJsonlPy, attrError, loadsSemi, cpSlice, errStr, F, fmtF, fstr, get, httpJsonPy, isDict, type J, num, or, pround, pyDumps, pyFloatOf,
  pyHandler, pyIntOf, pyIter, pyMax, pyMin, pyStr, readJsonSemi, send, sumPy, truthy,
} from "./pyhelp";
import { chatBody, chatTarget, testKey } from "../auth/userkeys";

const VIS_KINDS = ["docs", "screens", "pdf", "audio", "video", "photos", "sheets"];
const SECTIONS: Record<string, string> = { board: "Benchmark board", use_cases: "Use cases", multimodal: "Multimodal benchmark (data team)",
  market: "AI model market", hot: "Hot right now", spend: "AI spend", choose: "Help me choose",
  cost: "Cost calculator", decision: "Decision models" };
const L_ = LANES as Record<string, { label: string; about: string }>;
const shortId = (mid: string) => mid.split("/").pop()!;
const catalog = (): J => get(readJsonSemi<J>(join(CACHE, "catalog.json"), {}), "models", {});
const usageModels = (): J => get(readJsonSemi<J>(join(CACHE, "usage.json"), {}), "models", {});
const strOrErr = (v: unknown, attr: string): string => { if (typeof v !== "string") throw attrError(v, attr); return v; };

/** vision_view() (same side effects: live report rebuild, pick log), with scores.json re-read so floats stay floats. */
function visionPy(): J {
  const v = visionView() as J;
  const sc = readJsonSemi<J>(join(BENCH, "results", "vision", "scores.json"), {});
  return { ...v, ...sc };
}
/** A benchmark() model row with the values Python holds as floats marked as such. */
function benchRowPy(m: J): J {
  const out: J = {};
  for (const [k, v] of Object.entries(m)) {
    if (k === "tiers") out[k] = Object.fromEntries(Object.entries(v as J).map(([t, x]) => [t, x === null ? null : F(x as number)]));
    else if (k === "usd_per_task" || k === "median_s" || k === "lowest") out[k] = F(v as number);
    else out[k] = v;
  }
  return out;
}
/** stack_report()'s cheaper-option dict with its float fields marked. */
const cheaperPy = (c: J | null | undefined) => (c && isDict(c) ? { ...c, cost_per_1k: F(c.cost_per_1k), times: F(c.times), save_month: F(c.save_month) } : c ?? null);

// ------------------------------------------------------------------ the brief
export function champContext(): string {
  const L: string[] = [];
  const st = stackReport();
  const sm = or(get(st, "summary"), {}) as J;
  L.push(`AI SPEND LAST 30 DAYS: $${fmtF(get(sm, "spend", 0), 2)} across ${pyStr(get(sm, "models"))} models. ` +
    `Possible saving $${fmtF(get(sm, "save_month", 0), 2)}/month by switching ${pyStr(get(sm, "switch"))} models.`);
  L.push("MODELS WE PAY FOR (model | 30-day $ | share | verdict | cheaper passing option | saving/mo | text jobs passed | price in/out per 1M):");
  const cat = catalog();
  for (const r of (st.rows as J[]).slice(0, 20)) {
    const c = or(get(r, "cheaper"), {}) as J;
    const ce = or(cat[r.model], {}) as J;
    L.push(`- ${r.model} | $${fmtF(r.usd, 2)} | ${fmtF(r.share * 100, 0)}% | ${pyStr(get(r, "verdict"))} | ${pyStr(get(c, "model", "-"))} | ` +
      `$${fmtF(get(c, "save_month", 0), 2)} | ${(or(get(r, "passes"), []) as string[]).join(",") || "not tested"} | ` +
      `$${fstr(get(ce, "in_per_m"))}/$${fstr(get(ce, "out_per_m"))}`);
  }
  L.push("\nTEXT BENCHMARK (7 jobs, 3 runs each, a model passes a job only if it passes every run):");
  for (const [k, v] of Object.entries(benchmark().lanes)) {
    const ok = (v.models as J[]).filter((m) => truthy(get(m, "passed")) && !truthy(get(m, "reference")))
      .map((m, i) => ({ m, i })).sort((a, b) => { const x = num(or(a.m.usd_per_task, 9)), y = num(or(b.m.usd_per_task, 9)); return x < y ? -1 : x > y ? 1 : a.i - b.i; }).map((x) => x.m);
    L.push(`- ${k} (${(L_[k] ?? { about: "" }).about}): ${ok.length}/${v.models.length} pass. Cheapest passing: ` +
      ok.slice(0, 4).map((m) => `${m.model} ($${fmtF(num(or(m.usd_per_task, 0)) * 1000, 3)}/1k tasks)`).join(", "));
  }
  const vv = visionPy();
  if (truthy(get(vv, "models"))) {
    L.push("\nMULTIMODAL BENCHMARK FOR THE DATA TEAM (data kinds: docs, screens, pdf, audio, video, photos, sheets; " +
      "pass = basic and major tiers pass in every run; $ per 1k files):");
    for (const k of VIS_KINDS) {
      const rows: [boolean, number, string][] = [];
      for (const m of vv.models as J[]) {
        const t = get(or(get(m, "tracks"), {}), k);
        if (!truthy(t) || truthy(get(m, "reference")) || String(m.model).includes(":free")) continue;
        rows.push([truthy(get(t, "basic_passk")) && truthy(get(t, "major_passk")), num(or(get(t, "usd_major_1k"), 0)), m.model]);
      }
      const ok = rows.filter((r) => r[0]).map((r, i) => ({ r, i })).sort((a, b) => (a.r[1] < b.r[1] ? -1 : a.r[1] > b.r[1] ? 1 : a.i - b.i)).map((x) => x.r);
      const fail = rows.filter((r) => !r[0]).map((r) => r[2]);
      L.push(`- ${k}: ${ok.length}/${rows.length} pass. Cheapest: ` + ok.slice(0, 3).map(([, u, m]) => `${m} ($${fmtF(u, 2)})`).join(", ") +
        (fail.length ? `. Failed: ${fail.slice(0, 6).join(", ")}` : ""));
    }
  }
  try {
    const mk = marketView();
    const part = ["\nWORLD MARKET (OpenRouter weekly top models: rank | model | change | our 30-day $ | action):"];
    for (const r of (get(mk, "rows", []) as J[]).slice(0, 16)) {
      part.push(`- #${pyStr(or(get(r, "world_rank"), "-"))} ${r.model} | ${pyStr(or(get(r, "change"), ""))} | $${fmtF(or(get(r, "usd"), 0), 2)} | ${pyStr(get(r, "flag"))}`);
    }
    L.push(...part);
  } catch { /* skip */ }
  try {
    const hv = hotView();
    L.push("\nHOT NEW MODELS NOT YET TESTED: " + (get(hv, "models", []) as J[]).slice(0, 8).map((h) => `${h.model} ($${fstr(h.in_per_m)}/$${fstr(h.out_per_m)} per 1M; ` +
      (h.reasons as J[]).map((r) => r.text).join(", ") + ")").join("; "));
  } catch { /* skip */ }
  return cpSlice(L.join("\n"), 0, 24000);
}

// ------------------------------------------------------------------ tools
function allIds(): string[] {
  const ids = new Set<string>([...Object.keys(catalog()), ...Object.keys(usageModels())]);
  for (const L of Object.values(benchmark().lanes)) for (const m of L.models) ids.add(m.model);
  for (const m of (get(visionPy(), "models", []) as J[])) ids.add(m.model);
  return [...ids];
}

/** Fuzzy match 'gpt 4o mini' / 'gpt-4o-mini' / 'openai/gpt-4o-mini' to one id. Models we use or tested win ties. */
export function findModel(qIn: unknown): string | null {
  if (truthy(qIn) && typeof qIn !== "string") throw attrError(qIn, "lower");
  const q = pyStrip(((or(qIn, "") as string)).toLowerCase());
  if (!q) return null;
  const ids = allIds();
  if (ids.includes(q)) return q;
  const key = (x: string) => x.toLowerCase().replace(/[^a-z0-9.]/g, "");
  const qk = key(q);
  const used = new Set(Object.keys(usageModels()));
  const tested = new Set<string>();
  for (const L of Object.values(benchmark().lanes)) for (const m of L.models) tested.add(m.model);
  let hits = ids.filter((i) => key(i.split("/").pop()!.split(":")[0]!) === qk || key(i) === qk);
  if (!hits.length) hits = ids.filter((i) => qk && key(i).includes(qk));
  const k = (i: string) => [Number(!used.has(i)), Number(!tested.has(i)), Number(i.includes(":")), cpLen(i)];
  hits = hits.map((i, n) => ({ i, n, k: k(i) })).sort((a, b) => { for (let j = 0; j < 4; j++) if (a.k[j] !== b.k[j]) return a.k[j]! - b.k[j]!; return a.n - b.n; }).map((x) => x.i);
  return hits[0] ?? null;
}

function tGetModel(model: unknown): J {
  const mid = findModel(model);
  if (!mid) return { error: `No model matching '${pyStr(model)}'. Try the vendor name too, e.g. 'openai/gpt-4o-mini'.` };
  const cat = get(catalog(), mid, {}) as J;
  const u = get(usageModels(), mid);
  const out: J = { model: mid, price_per_1M_tokens: { input: get(cat, "in_per_m"), output: get(cat, "out_per_m") },
    can_read: or(get(cat, "input"), ["text"]), context_tokens: get(cat, "context"),
    open_weights: truthy(get(cat, "hugging_face_id")), reference_model: REFERENCES.has(mid) };
  if (truthy(u)) {
    out.our_usage_30_days = { usd: pround(u.usd, 2), requests: u.requests, avg_input_tokens: get(u, "avg_in_tokens"),
      avg_output_tokens: get(u, "avg_out_tokens"), active_days: get(u, "active_days"), used_by_keys: get(u, "keys") };
  } else out.our_usage_30_days = "we don't use it";
  const jobs: J = {};
  for (const [k, L] of Object.entries(benchmark().lanes)) {
    const m = (L.models as J[]).find((x) => x.model === mid);
    if (m) {
      jobs[k] = { job: L.label, passed_every_run: m.passed, failed_levels: m.failed, score_by_level: benchRowPy(m).tiers,
        runs: m.runs, usd_per_1k_tasks: F(pyRound(m.usd_per_task * 1000, 3)), median_seconds: F(m.median_s),
        is_cheapest_passing: L.best === mid };
    }
  }
  out.text_benchmark = Object.keys(jobs).length ? jobs : "not tested on the 7 text jobs";
  const vm = (get(visionPy(), "models", []) as J[]).find((m) => m.model === mid);
  if (vm) {
    const vk: J = {};
    for (const k of VIS_KINDS) {
      const t = get(or(get(vm, "tracks"), {}), k);
      if (!truthy(t)) { vk[k] = "cannot read this kind of data (N/A)"; continue; }
      vk[k] = { passed_basic_every_run: get(t, "basic_passk"), passed_major_every_run: get(t, "major_passk"),
        mean_by_tier: Object.fromEntries(Object.entries(or(get(t, "tiers"), {}) as J).map(([tt, v]) => [tt, get(v, "mean")])),
        usd_per_1k_files: get(t, "usd_major_1k"), median_seconds: get(t, "median_s"), errors: get(t, "errors") };
    }
    out.multimodal_benchmark = vk;
  }
  const row = (stackReport().rows as J[]).find((r) => r.model === mid);
  if (row) out.verdict = { verdict: get(row, "verdict"), why: get(row, "why"), cheaper_option: cheaperPy(get(row, "cheaper")) };
  const w = (get(marketView(), "rows", []) as J[]).find((r) => String(r.model).split(":")[0] === mid);
  if (w && truthy(get(w, "world_rank"))) out.world = { openrouter_rank: w.world_rank, weekly_change: get(w, "change"), market_action: get(w, "flag") };
  return out;
}

const tCompare = (models: unknown) => ({ models: (pyIter(or(models, [])) as unknown[]).slice(0, 4).map(tGetModel) });

function taskCost(mid: string, job: unknown, dataKind: unknown): [number | null, string | null] {
  if (truthy(job)) {
    const L = benchmark().lanes[strOrErr(job, "upper").toUpperCase()];
    const m = L ? (L.models as J[]).find((x) => x.model === mid) : undefined;
    if (m) return [m.usd_per_task, `measured in our ${L!.label} test`];
  }
  if (truthy(dataKind)) {
    const vm = (get(visionPy(), "models", []) as J[]).find((m) => m.model === mid);
    const t = vm ? get(or(get(vm, "tracks"), {}), dataKind as string) : null;
    if (truthy(t) && get(t, "usd_major_1k") !== null) return [num(t.usd_major_1k) / 1000, `measured in our ${pyStr(dataKind)} multimodal test`];
  }
  const cat = get(catalog(), mid, {}) as J;
  const u = or(get(usageModels(), mid), {}) as J;
  if (get(cat, "in_per_m") === null) return [null, null];
  const tin = or(get(u, "avg_in_tokens"), 1500), tout = or(get(u, "avg_out_tokens"), 300);
  return [(num(tin) * num(cat.in_per_m) + num(tout) * num(cat.out_per_m)) / 1e6,
    `list price x ${pyStr(tin)} input + ${pyStr(tout)} output tokens per task` + (truthy(u) ? " (our real average)" : " (typical)")];
}

function tCostCalc(model: unknown, tasksPerMonth: unknown, job: unknown, dataKind: unknown, compareTo: unknown): J {
  const out: J[] = [];
  for (const m of [model, ...(truthy(compareTo) ? [compareTo] : [])]) {
    const mid = findModel(m);
    if (!mid) { out.push({ model: m ?? null, error: "not found" }); continue; }
    const [per, basis] = taskCost(mid, job, dataKind);
    if (per === null) { out.push({ model: mid, error: "no price known" }); continue; }
    const n = pyMax(0, pyIntOf(or(tasksPerMonth, 0)));
    out.push({ model: mid, usd_per_task: F(pyRound(per, 6)), usd_per_1k_tasks: F(pyRound(per * 1000, 3)),
      tasks_per_month: n, usd_per_month: F(pyRound(per * n, 2)), usd_per_year: F(pyRound(per * n * 12, 2)), basis });
  }
  if (out.length === 2 && "usd_per_month" in out[0]! && "usd_per_month" in out[1]!) {
    const [a, b] = out as [J, J];
    const am = num(a.usd_per_month), bm = num(b.usd_per_month), at = num(a.usd_per_task), bt = num(b.usd_per_task);
    out.push({ difference_usd_per_month: F(pyRound(bm - am, 2)), difference_usd_per_year: F(pyRound((bm - am) * 12, 2)),
      cheaper_model: at < bt ? a.model : b.model,
      times_cheaper: F(pyRound(pyMax(at, bt) / pyMax(1e-12, pyMin(at, bt)), 1)) });
  }
  return { results: out };
}

function tBestFor(needIn: unknown, maxUsd: unknown = null, openOnly = false, limit = 6): J {
  if (truthy(needIn) && typeof needIn !== "string") throw attrError(needIn, "lower");
  const need = ((or(needIn, "") as string)).toLowerCase();
  const cat = catalog();
  const lanes = benchmark().lanes;
  const lane = Object.entries(lanes).find(([k, L]) => need === k.toLowerCase() || need === String(L.label).toLowerCase() || String(L.about).toLowerCase().includes(need))?.[0] ?? null;
  const rows: J[] = [];
  let unit: string;
  if (VIS_KINDS.includes(need)) {
    for (const m of (get(visionPy(), "models", []) as J[])) {
      const t = get(or(get(m, "tracks"), {}), need);
      if (!truthy(t) || truthy(get(m, "reference")) || String(m.model).includes(":free")) continue;
      rows.push({ model: m.model, passed: truthy(get(t, "basic_passk")) && truthy(get(t, "major_passk")), usd_per_1k: get(t, "usd_major_1k"),
        median_seconds: get(t, "median_s"), open_weights: truthy(get(m, "open_weights")) });
    }
    unit = "files";
  } else if (lane) {
    for (const m of lanes[lane]!.models as J[]) {
      if (m.reference) continue;
      rows.push({ model: m.model, passed: m.passed, usd_per_1k: F(pyRound(m.usd_per_task * 1000, 3)),
        median_seconds: F(m.median_s), open_weights: truthy(get(get(cat, m.model, {}), "hugging_face_id")) });
    }
    unit = "tasks";
  } else {
    return { error: "Unknown need. Use a text job (" + Object.entries(lanes).map(([k, L]) => `${k}=${L.label}`).join(", ") +
      ") or a data kind (" + VIS_KINDS.join(", ") + ")." };
  }
  const passed = rows.filter((r) => truthy(r.passed) && (maxUsd === null || maxUsd === undefined || num(or(r.usd_per_1k, 0)) <= num(maxUsd))
    && (!openOnly || r.open_weights))
    .map((r, i) => ({ r, i, a: num(or(r.usd_per_1k, 9e9)), b: num(or(r.median_seconds, 99)) }))
    .sort((x, y) => (x.a !== y.a ? (x.a < y.a ? -1 : 1) : x.b !== y.b ? (x.b < y.b ? -1 : 1) : x.i - y.i)).map((x) => x.r);
  const used = usageModels();
  for (const r of passed) r.we_use_it = r.model in used;
  return { need: lane || need, unit: `USD per 1,000 ${unit}`, tested: rows.length, passed_count: rows.filter((r) => truthy(r.passed)).length,
    cheapest_passing: passed.slice(0, limit), failed: rows.filter((r) => !truthy(r.passed)).map((r) => r.model).slice(0, 12),
    rule: "pass = every level passes in every one of 3 runs; reference and :free models excluded" };
}

/** vbench.score(task, answer) for many answers at once, run by the benchmark's own Python scorer. */
function visionScores(pairs: [string, string][]): unknown[] {
  if (!pairs.length) return [];
  const code = "import json, sys\nsys.path.insert(0, sys.argv[1])\nimport vbench as vb\n" +
    "pack = json.load(open(sys.argv[2]))\ntasks = {t['id']: t for t in pack.get('tasks', [])}\n" +
    "pairs = json.load(sys.stdin)\nsys.stdout.write(json.dumps([vb.score(tasks[t], a) for t, a in pairs]))";
  const out = execFileSync(process.env.PYTHON ?? "python3", ["-c", code, join(BENCH, "vision"), join(BENCH, "vision", "tasks.json")],
    { cwd: BENCH, input: JSON.stringify(pairs), encoding: "utf8", timeout: 60000, maxBuffer: 64 << 20 });
  return (pyLoads(out) as PyVal[]).map((x) => (typeof x === "bigint" ? Number(x) : x));   // ints stay ints, floats stay PyFloat
}

function tTestDetails(model: unknown, needIn: unknown): J {
  const mid = findModel(model);
  if (!mid) return { error: `No model matching '${pyStr(model)}'.` };
  if (truthy(needIn) && typeof needIn !== "string") throw attrError(needIn, "lower");
  const need = ((or(needIn, "") as string)).toLowerCase();
  if (VIS_KINDS.includes(need)) {
    const packPy = pyLoads(readFileUtf8(join(BENCH, "vision", "tasks.json"))) as Map<string, PyVal>;
    const pack = readJsonSemi<J>(join(BENCH, "vision", "tasks.json"), {});
    const modality = or(get(pack, "modality"), {}) as J;
    let jobs = Object.entries(modality).filter(([, k]) => k === need).map(([j]) => j);
    if (!jobs.length) jobs = [need];
    const taskPy = new Map<string, Map<string, PyVal>>();
    for (const t of ((packPy.get("tasks") ?? []) as Map<string, PyVal>[])) taskPy.set(t.get("id") as string, t);
    const tasks = new Map<string, J>();
    for (const t of get(pack, "tasks", []) as J[]) if (jobs.includes(t.job)) tasks.set(t.id, t);
    const lines = readFileUtf8(join(BENCH, "results", "vision", "runlog.jsonl")).split(/(?<=\n)/).filter((l) => l !== "");
    const keep: J[] = [];
    for (const line of lines) {
      const r = JSON.parse(line) as J;
      if (get(r, "model") !== mid || !tasks.has(get(r, "task")) || get(r, "status") !== "ok") continue;
      keep.push(r);
    }
    const scores = visionScores(keep.map((r) => [r.task, or(get(r, "answer"), "")] as [string, string]));
    const per = new Map<string, J>();
    keep.forEach((r, i) => {
      const sc = scores[i];
      if (!per.has(r.task)) per.set(r.task, { task: r.task, level: tasks.get(r.task)!.level, scores: [], worst_answer: null, _w: 2 });
      const d = per.get(r.task)!;
      d.scores.push(pround(sc, 3));
      if (num(sc) < d._w) { d._w = num(sc); d.worst_answer = cpSlice(or(get(r, "answer"), "") as string, 0, 400); }
    });
    const out: J[] = [];
    for (const tid of [...per.keys()].sort(cmpStr)) {
      const d = per.get(tid)!;
      delete d._w;
      const t = tasks.get(tid)!;
      d.question = cpSlice(t.prompt, 0, 300);
      const ans = taskPy.get(tid)!.get("answer");
      d.expected = cpSlice(typeof ans === "string" ? ans : pyRepr(ans ?? null), 0, 400);
      if (Math.min(...d.scores.map(num)) >= 1) delete d.worst_answer;
      out.push(d);
    }
    return { model: mid, data_kind: need, tasks: out.length ? out : "not tested on this kind of data",
      note: "score 1.0 = exact match with the answer key; a level passes at mean >= 0.80 with no task below 0.50" };
  }
  const lanes = benchmark().lanes;
  const lane = Object.entries(lanes).find(([k, L]) => need === k.toLowerCase() || need === String(L.label).toLowerCase())?.[0] ?? null;
  if (lane) {
    const m = (lanes[lane]!.models as J[]).find((x) => x.model === mid);
    return { model: mid, job: lane, result: m ? benchRowPy(m) : "not tested on this job",
      note: "per-task answers for text jobs aren't stored; this is the per-level score (1 = basic, 2 = medium, 3 = hard)" };
  }
  return { error: "Use a data kind (" + VIS_KINDS.join(", ") + ") or a text job id." };
}
const readFileUtf8 = (p: string) => readFileSync(p, "utf8").replace(/\r\n?/g, "\n");

function tSpend(daysIn: unknown = 30, model: unknown = null): J {
  const use = readJsonSemi<J>(join(CACHE, "usage.json"), {});
  const days = pyMax(1, pyMin(30, pyIntOf(or(daysIn, 30))));
  const now = new Date();
  const todayOrd = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 86400000);
  const cut = todayOrd - days;
  const rows: J[] = [];
  for (const [mid, u] of Object.entries(get(use, "models", {}) as J)) {
    if (truthy(model) && mid !== findModel(model)) continue;
    const vals: unknown[] = [];
    for (const [d, v] of Object.entries(or(get(u, "by_day"), {}) as J)) {
      const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(d);
      if (!m) throw new Error(`time data '${d}' does not match format '%Y-%m-%d'`);
      if (Math.floor(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!) / 86400000) > cut) vals.push(v);
    }
    const s = sumPy(vals);
    if (num(s) > 0) rows.push({ model: mid, usd: pround(s, 2), keys: get(u, "keys") });
  }
  const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => (-num(a.r.usd)) - (-num(b.r.usd)) || a.i - b.i).map((x) => x.r);
  const tot = sumPy(sorted.map((r) => r.usd));
  return { days, total_usd: pround(tot, 2), models: sorted.slice(0, 15), models_with_spend: sorted.length,
    note: "spend by API key name isn't split per key, only which keys used each model" };
}

const tOverview = () => ({ brief: champContext() });
const tHot = () => ({ hot_untested: (get(hotView(), "models", []) as J[]).slice(0, 10).map((h) => ({
  model: h.model, in_per_m: h.in_per_m === null ? null : F(h.in_per_m), out_per_m: h.out_per_m === null ? null : F(h.out_per_m), input: h.input, we_use: h.we_use,
  why: (h.reasons as J[]).map((r) => r.text) })) });

function tMarket(): J {
  const mk = marketView();
  return { world_week_rows: (get(mk, "rows", []) as J[]).slice(0, 16).map((r) => {
    const o: J = {};
    for (const k of ["model", "world_rank", "world_share", "change", "usd", "flag", "save_month", "cheaper"]) o[k] = get(r, k);
    // floats in market_view(): world_share for world rows (ours-only rows default to int 0), usd for our rows, save_month
    if (typeof o.world_share === "number" && r.world_rank !== null && r.world_rank !== undefined) o.world_share = F(o.world_share);
    if (typeof o.usd === "number" && "verdict" in r) o.usd = F(o.usd);
    if (typeof o.save_month === "number") o.save_month = F(o.save_month);
    return o;
  }),
  aligned_share: typeof get(mk, "aligned_share") === "number" ? F(mk.aligned_share) : get(mk, "aligned_share"),
  waste_usd: (get(mk, "rows", []) as J[]).some((x) => x.flag === "waste" && truthy(x.save_month)) ? F(mk.waste_usd) : get(mk, "waste_usd"),
  flags: "waste=we pay for it but a cheaper passing model exists (SWITCH); missing=world top 10 we haven't benchmarked (BENCHMARK); aligned/ours=OPEN; world=WATCH" };
}

const CHAMP_TOOLS: [string, string, J, string[]][] = [
  ["get_model", "Full detail for ONE model: price, what it can read, our 30-day usage, every text-benchmark job result, every multimodal data-kind result, verdict and cheaper option, world rank.",
    { model: { type: "string", description: "model id or name, e.g. 'gpt-4o-mini'" } }, ["model"]],
  ["compare", "Side-by-side detail for 2-4 models.", { models: { type: "array", items: { type: "string" } } }, ["models"]],
  ["cost_calc", "Exact monthly/yearly cost for a volume of tasks, optionally vs another model. Use this for ANY cost maths; never calculate yourself.",
    { model: { type: "string" }, tasks_per_month: { type: "integer" },
      job: { type: "string", description: "text job id: SDR, SCRAPER, RESEARCH, REASONING, PARSER, DECISION, VIDEO, DESIGN" },
      data_kind: { type: "string", enum: [...VIS_KINDS] }, compare_to: { type: "string" } }, ["model", "tasks_per_month"]],
  ["best_for", "Ranked cheapest models that PASSED a text job or a data kind, with filters.",
    { need: { type: "string", description: "text job id/label (e.g. SDR, PARSER) or data kind (docs, screens, pdf, audio, video, photos, sheets)" },
      max_usd_per_1k: { type: "number" }, open_weights_only: { type: "boolean" } }, ["need"]],
  ["test_details", "Why a model passed or failed: per-task scores, the question, expected answer and the model's worst answer (multimodal), or per-level scores (text jobs).",
    { model: { type: "string" }, need: { type: "string" } }, ["model", "need"]],
  ["spend", "Our AI spend for the last N days (1-30), total and per model, optionally one model.",
    { days: { type: "integer" }, model: { type: "string" } }, []],
  ["hot_models", "New and trending models we haven't tested yet, with prices and reasons.", {}, []],
  ["market", "This week's world ranking of models on OpenRouter vs what we use: rank, change, our spend, action.", {}, []],
  ["overview", "Summary of everything: spend, verdicts, all benchmark winners, world market, hot models.", {}, []],
  ["show_on_page", "Add a button that takes the user to a page section or opens a model's detail panel.",
    { section: { type: "string", enum: Object.keys(SECTIONS) }, model: { type: "string" } }, ["section"]],
  ["propose_benchmark", "Add a button to benchmark an untested model (the user confirms and sees the cost first).",
    { model: { type: "string" }, why: { type: "string" } }, ["model"]],
  ["propose_switch", "Add a button to log a switch request on the market board (user confirms). Only when the target passed the same jobs.",
    { model: { type: "string", description: "model we use now" }, to: { type: "string" } }, ["model", "to"]],
];

const CHAMP_INTENTS: J = {
  new_models: "Asks about new, latest, trending or upcoming models, or what to test next.",
  pick_model: "Asks which model to use for a task, job or kind of data.",
  why_result: "Asks why a model passed or failed, or how good a model is.",
  compare: "Compares two or more specific models.",
  spend_saving: "Asks about our AI spend, waste, savings or which model to switch.",
  cost_estimate: "Asks what something would cost at a volume, per month or year.",
  data_team: "Asks about audio, video, PDFs, images, screenshots, spreadsheets or the data team's multimodal needs.",
  market: "Asks what the world or other companies use, popularity, rankings.",
  how_it_works: "Asks how the benchmark, the site or the rules work.",
  other: "Anything else.",
};
const INTENT_PREFETCH: Record<string, string[]> = { new_models: ["hot_models"], spend_saving: ["spend"], market: ["market"], data_team: [], pick_model: [],
  why_result: [], compare: [], cost_estimate: [], how_it_works: [], other: [] };

function champTool(name: unknown, args: J, actions: J[]): J {
  const a = (k: string) => { if (!isDict(args)) throw attrError(args, "get"); return get(args, k); };
  switch (name) {
    case "get_model": return tGetModel(a("model"));
    case "compare": return tCompare(a("models"));
    case "cost_calc": return tCostCalc(a("model"), a("tasks_per_month"), a("job"), a("data_kind"), a("compare_to"));
    case "best_for": return tBestFor(a("need"), a("max_usd_per_1k"), truthy(a("open_weights_only")));
    case "test_details": return tTestDetails(a("model"), a("need"));
    case "spend": return tSpend(or(a("days"), 30), a("model"));
    case "hot_models": return tHot();
    case "overview": return tOverview();
    case "market": return tMarket();
    case "show_on_page": {
      const sec = typeof a("section") === "string" && a("section") in SECTIONS ? a("section") as string : "board";
      const mid = truthy(a("model")) ? findModel(a("model")) : null;
      actions.push({ type: "show", section: sec, model: mid, label: mid ? `Open ${shortId(mid)}` : `Go to ${SECTIONS[sec]}` });
      return { ok: true, button_added: true };
    }
    case "propose_benchmark": {
      const mid = findModel(a("model"));
      if (!mid) return { error: "model not found" };
      const why = or(a("why"), "Asked via Champ");
      actions.push({ type: "benchmark", model: mid, why: typeof why === "string" ? cpSlice(why, 0, 200) : why, label: `Benchmark ${shortId(mid)}` });
      return { ok: true, button_added: true, note: "the user sees the estimated cost and confirms before it runs" };
    }
    case "propose_switch": {
      const x = findModel(a("model")), y = findModel(a("to"));
      if (!(x && y)) return { error: "model not found" };
      const row = (stackReport().rows as J[]).find((r) => r.model === x) ?? {};
      const ch = or(get(row, "cheaper"), {}) as J;
      const save = get(ch, "model") === y ? (typeof get(ch, "save_month") === "number" ? F(ch.save_month) : get(ch, "save_month")) : null;
      actions.push({ type: "switch", model: x, to: y, save_month: save, label: `Request switch ${shortId(x)} → ${shortId(y)}` });
      return { ok: true, button_added: true, save_month_if_known: save };
    }
  }
  return { error: "unknown tool" };
}

// ------------------------------------------------------------------ number check
const NUM_SRC = "(?<![\\w.])\\$?\\d[\\d,]*(?:\\.\\d+)?%?";
function nums(text: string): [string, number][] {
  const out: [string, number][] = [];
  for (const m of text.matchAll(pyRe(NUM_SRC, {}, true))) {
    const t = m[0];
    try { out.push([t, pyFloatOf(t.replace(/^[$%]+|[$%]+$/g, "").replaceAll(",", ""))]); } catch { /* skip */ }
  }
  return out;
}

export function unverifiedFigures(answer: string, sources: string): string[] {
  const src = nums(sources).map(([, v]) => v);
  const srcset = new Set(src);
  const bad: string[] = [];
  const year = pyRe("20\\d\\d");
  for (const [tok, v] of nums(answer)) {
    const isMoney = tok.startsWith("$"), isPct = tok.endsWith("%");
    if (!(isMoney || isPct || tok.includes(".") || v >= 100)) continue;   // small counts like "3 runs", "7 jobs" are not checked
    const ym = year.exec(tok);
    if (ym && ym.index === 0 && ym[0].length === tok.length) continue;   // years
    const cands = [v, ...(isPct ? [v / 100] : [])];
    const close = (c: number) => {
      if (srcset.has(c)) return true;
      for (const s of src) {
        if (s === 0) continue;
        if (Math.abs(c - s) / Math.abs(s) <= 0.02 || pyRound(s) === c || pyRound(s, 1) === c || pyRound(s, 2) === c) return true;
        if (isPct && Math.abs(c * 100 - s * 100) <= 1.0 && s <= 1) return true;
      }
      return false;
    };
    if (!cands.some(close)) bad.push(tok);
  }
  return [...new Set(bad)];
}

const PSEUDO_SRC = "\\[?\\b(propose_benchmark|propose_switch|show_on_page)\\b[:(\\s]*([^\\]\\n)]*)[\\])]?";
function cleanPseudoCalls(textIn: string, actions: J[]): [string, J[]] {
  const text = textIn || "";
  for (const m of text.matchAll(pyRe(PSEUDO_SRC, {}, true))) {
    const name = m[1]!, arg = m[2]!;
    const ids = [...arg.matchAll(pyRe("[a-z0-9-]+/[a-z0-9.\\-:]+", {}, true))].map((x) => x[0]);
    try {
      if (name === "propose_benchmark" && ids.length && !actions.some((a) => get(a, "model") === findModel(ids[0]))) champTool(name, { model: ids[0] }, actions);
      else if (name === "propose_switch" && ids.length >= 2) champTool(name, { model: ids[0], to: ids[1] }, actions);
    } catch { /* ignore */ }
  }
  let t = text.replace(pyRe(PSEUDO_SRC, {}, true), "");
  t = t.replace(pyRe("`([^`]+)`", {}, true), (_m, g1: string) => `**${g1}**`);   // inline code -> bold, the chat shows no code style
  return [pyStrip(t.replace(pyRe("\\n{3,}", {}, true), "\n\n")), actions];
}

// ------------------------------------------------------------------ what "this" means
function champFocus(pg: J): string {
  if (!truthy(pg)) return "";
  const bits = [`tab: ${pyStr(get(pg, "tab"))}`];
  if (truthy(get(pg, "selected_text"))) {
    const s = pg.selected_text;
    return `I highlighted this text: "${typeof s === "string" ? cpSlice(s, 0, 300) : pyStr(Array.isArray(s) ? s.slice(0, 300) : s)}" (on the ${pyStr(get(pg, "tab"))} tab)`;
  }
  const a = get(pg, "last_help_me_choose");
  if (truthy(a) && get(pg, "tab") === "Help me choose") {
    if (!isDict(a)) throw attrError(a, "get");
    const j = or(get(a, "jev"), {}) as J;
    if (truthy(j) && !isDict(j)) throw attrError(j, "get");
    const jv = truthy(j) ? `the decision model ${pyStr(or(get(a, "decided_by"), "Jev"))} picked job ${pyStr(get(j, "choice"))} with confidence ${pyStr(get(j, "confidence"))}, ` +
      `chance it needs two jobs ${pyStr(get(j, "two_jobs_chance"))}, top options ${pyStr(get(j, "top"))}; ` : "";
    return `the Help-me-choose answer for my task "${pyStr(get(a, "task"))}": ${jv}the second model (${pyStr(or(get(a, "written_by"), "chat model"))}) read it as ` +
      `${pyStr(get(a, "second_model_read"))}; outcome '${pyStr(get(a, "outcome"))}'; hub's reason: ${pyStr(get(a, "why"))}; recommended: ${pyStr(get(a, "recommended"))}. ` +
      "Explain this decision (which models made it and why) unless I clearly ask about something else.";
  }
  if (truthy(get(pg, "model_open"))) return `the details panel for model ${pyStr(pg.model_open)} (on the ${pyStr(get(pg, "tab"))} tab)`;
  if (truthy(get(pg, "board_ranked_by")) && get(pg, "tab") === "Overview") bits.push(`benchmark board ranked by ${pyStr(pg.board_ranked_by)}`);
  if (truthy(get(pg, "section_in_view"))) bits.push(`section in view: ${pyStr(pg.section_in_view)}`);
  const ra = or(get(pg, "recent_actions"), []);
  const last = Array.isArray(ra) ? ra.slice(-1) : [];
  if (last.length) bits.push(`last action: ${pyStr(get(last[0], "what"))}`);
  return bits.join("; ");
}

// ------------------------------------------------------------------ router + ask
async function champRoute(key: string, q: string): Promise<J> {
  const t0 = Date.now();
  const r = await httpJsonPy(OR_SITE + "/api/alpha/decisions", key, {
    model: CHAMP_ROUTER,
    state: { site: "Internal AI Model Hub of a B2B data company: model benchmarks, AI spend, model market", question: q },
    questions: {
      intent: { type: "choice", instructions: "What is this question mainly about?", criteria: CHAMP_INTENTS },
      fresh: { type: "noul", instructions: "Does a good answer depend on the very latest data (this week's releases, " +
        "current world rankings, today's prices)?" } } }, 25);
  const ans = or(get(r, "answers"), {});
  const a = or(get(ans, "intent"), {}) as J, f = or(get(ans, "fresh"), {}) as J;
  if (get(a, "type") !== "choice" || !(typeof get(a, "choice") === "string" && a.choice in CHAMP_INTENTS)) throw new Error("router declined");
  return { intent: a.choice, confidence: F(pyRound(pyFloatOf(or(get(a, "confidence"), 0)), 2)),
    fresh: get(f, "type") === "noul" && get(f, "noul") !== null ? F(pyFloatOf(f.noul)) : null,
    cost: F(pyFloatOf(or(get(or(get(r, "usage"), {}), "cost"), 0))), seconds: F(pyRound((Date.now() - t0) / 1000, 2)), model: CHAMP_ROUTER };
}

export async function champAsk(question: unknown, history: unknown, pageIn: unknown = null): Promise<J> {
  if (truthy(question) && typeof question !== "string") throw attrError(question, "strip");
  const q = cpSlice(pyStrip(or(question, "") as string), 0, 1500);
  if (cpLen(q) < 2) return { error: "Ask me something about our AI models." };
  let pageObj: J = isDict(pageIn) ? pageIn : {};
  let page = truthy(pageIn) ? cpSlice(pyDumps(pageIn, false), 0, 3500) : "";
  if (page && anyBlocked(page)) { page = ""; pageObj = {}; }   // never forward sensitive text the user typed elsewhere on the page
  if (anyBlocked(q)) return { answer: "That message looks like it contains sensitive data, so I didn't send it anywhere. Ask without the personal details.", blocked: true };
  const k = testKey();
  const ct = chatTarget(ADVISOR_MODEL);
  if (!ct.key) return { error: "No testing key found, so Champ can't answer right now." };
  let route: J;
  try { if (!k) throw new Error("no OpenRouter key"); route = await champRoute(k, q + (page ? `\n(User is looking at: ${cpSlice(page, 0, 600)})` : "")); }
  catch (e) { route = { intent: "other", confidence: 0, error: cpSlice(errStr(e), 0, 80) }; }
  const fresh = num(or(get(route, "fresh"), 0)) >= 0.5 || ["new_models", "market"].includes(route.intent) ? await ensureFresh() : null;
  const brief = champContext();
  const sysPrompt =
    "You are Champ, the assistant on Champions Group's internal AI Model Hub. Staff ask which AI model to use, what we spend, " +
    "where we waste money, and what our benchmarks show.\n" +
    "RULES:\n- Every fact and number must come from the BRIEF below or a tool result. Never use outside knowledge about models or prices.\n" +
    "- Use tools for detail: get_model for one model, compare for several, best_for for 'which model for X', test_details for 'why did X fail', " +
    "spend for money questions, cost_calc for ANY cost maths (never do arithmetic yourself).\n" +
    "- When useful, add buttons: show_on_page (point to where it's shown), propose_benchmark (for untested models), propose_switch " +
    "(only when the target passed the same jobs). Don't describe the buttons in text beyond one short mention.\n" +
    "- Your final message must be the complete answer to the latest question. Never write tool names or brackets in the text; call the tool instead.\n" +
    "- The user may say 'this', 'that', 'here', 'why?' without details: resolve it from WHAT THE USER IS DOING below " +
    "(the last item they opened, selected or clicked). Don't ask them to explain what they're looking at.\n" +
    "- If the data doesn't cover it, say so plainly.\n- Be short: 2-5 sentences or a few bullets. Name exact models and figures. Plain words, no jargon.\n" +
    "- Text jobs: SDR (sales emails), SCRAPER, RESEARCH, REASONING, PARSER, DECISION, VIDEO, DESIGN. Data kinds for the data team: " +
    VIS_KINDS.join(", ") + ".\n\n" +
    (page ? "WHAT THE USER IS DOING ON THE HUB RIGHT NOW (most recent last):\n" + page + "\n\n" : "") +
    "BRIEF (live, " + nowIso().slice(0, 16) + "):\n" + brief;
  const msgs: J[] = [{ role: "system", content: sysPrompt }];
  for (const h of (Array.isArray(history) ? history : truthy(history) ? pyIter(history) : []).slice(-6) as J[]) {
    if (!isDict(h)) throw attrError(h, "get");
    if ((h.role === "user" || h.role === "assistant") && typeof get(h, "content") === "string") msgs.push({ role: h.role, content: cpSlice(h.content, 0, 1500) });
  }
  const focus = champFocus(pageObj);
  msgs.push({ role: "user", content: (focus ? `[What I'm looking at on the hub: ${focus}]\n\n` : "") + q });
  const preActions: J[] = [];
  const pre: [string, J][] = (INTENT_PREFETCH[route.intent] ?? []).map((n) => [n, champTool(n, {}, preActions)]);
  if (pre.length || fresh) {
    msgs[0]!.content += "\n\nROUTER (" + CHAMP_ROUTER + "): this question is about '" + route.intent + "'." +
      (fresh && fresh.refreshed.length ? ` Data refreshed just now: ${fresh.refreshed.join(", ")}.` : fresh ? ` Catalog last checked ${pyStr(fresh.catalog_checked)}.` : "") +
      pre.map(([n, v]) => `\nPRE-FETCHED ${n}: ` + cpSlice(pyDumps(v), 0, 9000)).join("");
  }
  const tools = CHAMP_TOOLS.map(([n, d, p, r]) => ({ type: "function", function: { name: n, description: d, parameters: { type: "object", properties: p, required: r } } }));
  const t0 = Date.now();
  let cost = pyFloatOf(or(get(route, "cost"), 0));
  const used: unknown[] = pre.map(([n]) => n);
  let actions: J[] = [];
  const sources: string[] = [brief, q, msgs[0]!.content];
  let text = "";
  const partial: string[] = [];

  const call = async (messages: J[], withTools = true): Promise<J> => {
    const body: J = { model: ADVISOR_MODEL, temperature: F(0.1), max_tokens: 3000, messages, usage: { include: true } };
    if (withTools) body.tools = tools;
    const r = await httpJsonPy(ct.url, ct.key, chatBody(ct, body), 90);
    cost += pyFloatOf(or(get(or(get(r, "usage"), {}), "cost"), 0));
    return or(get((or(get(r, "choices"), [{}]) as J[])[0], "message"), {}) as J;
  };
  const content = (m: J) => { const c = or(get(m, "content"), ""); return pyStrip(strOrErr(c, "strip")); };

  let broke = false;
  for (let round = 0; round < 6; round++) {   // tool rounds
    const m = await call(msgs);
    const calls = or(get(m, "tool_calls"), []) as J[];
    if (!truthy(calls)) { text = content(m); broke = true; break; }
    if (content(m)) partial.push(content(m));
    msgs.push({ role: "assistant", content: or(get(m, "content"), ""), tool_calls: calls });
    for (const c of calls) {
      const fn = or(get(c, "function"), {}) as J;
      let args: J;
      const raw = or(get(fn, "arguments"), "{}");
      if (typeof raw !== "string") throw new TypeError(`the JSON object must be str, bytes or bytearray, not ${raw === null ? "NoneType" : Array.isArray(raw) ? "list" : "dict"}`);
      try { args = loadsSemiSafe(raw); } catch { args = {}; }
      let res: J;
      try { res = champTool(get(fn, "name"), args, actions); }
      catch (e) { res = { error: `tool failed: ${cpSlice(errStr(e), 0, 120)}` }; }
      used.push(get(fn, "name"));
      const out = cpSlice(pyDumps(res), 0, 14000);
      sources.push(out);
      msgs.push({ role: "tool", tool_call_id: get(c, "id"), content: out });
    }
  }
  if (!broke) text = content(await call([...msgs, { role: "user", content: "Answer now with what you have." }], false));

  if (partial.length && (!text || cpLen(text) < 0.6 * cpLen(partial[partial.length - 1]!))) {
    text = content(await call([...msgs, { role: "assistant", content: text || "" }, { role: "user", content:
      "Write ONE complete final answer to my last question, using everything you found. Answer only." }], false)) || [...partial, text].join("\n\n");
  }
  if (!text) text = content(await call([...msgs, { role: "user", content: "Give your answer to my question now, from the data above." }], false));
  [text, actions] = cleanPseudoCalls(text, actions);
  // number check: one retry if any figure isn't in the data, then flag whatever is left
  let bad = unverifiedFigures(text, sources.join("\n"));
  if (bad.length && text) {
    msgs.push({ role: "assistant", content: text });
    msgs.push({ role: "user", content: "CHECK FAILED: these figures are not in the data or tool results: " + bad.join(", ") +
      ". Rewrite the answer using only figures that appear in the data (use cost_calc for maths), or drop them. Reply with the answer only." });
    const fixed = content(await call(msgs, false));
    if (fixed) text = fixed;
    bad = unverifiedFigures(text, sources.join("\n"));
    [text, actions] = cleanPseudoCalls(text, actions);
  }
  const checked = { figures: nums(text).filter(([tok, v]) => tok.startsWith("$") || tok.endsWith("%") || tok.includes(".") || v >= 100).length, unverified: bad };
  appendJsonlPy("champ_log.jsonl", { at: nowIso(), cost: F(pyRound(cost, 6)), secs: F(pyRound((Date.now() - t0) / 1000, 1)), tools: used,   // cost tracking only; questions are not stored
    unverified: bad.length, intent: get(route, "intent"), fresh: !!(fresh && fresh.refreshed.length) });
  return { answer: text || "I couldn't get an answer just now. Try again.", cost: F(pyRound(cost, 6)), tools: used,
    actions: actions.slice(0, 4), check: checked, model: ADVISOR_MODEL,
    route: Object.fromEntries(["intent", "confidence", "fresh", "model"].map((k2) => [k2, get(route, k2)])), focus,
    fresh };
}
const loadsSemiSafe = (s: string) => loadsSemi(s);

/** When the AI can't be reached (no OpenRouter credit, network down), answer common questions straight from our data.
 *  Every figure comes from the benchmark files and usage cache, so nothing is made up. */
function champOffline(qIn: unknown, why: string): J {
  const q = String(qIn ?? "").toLowerCase();
  const money3 = (v: number) => "$" + (v >= 1 ? v.toFixed(2) : v.toFixed(3));
  const lines: string[] = [];
  const lanes = benchmark().lanes as Record<string, J>;
  const W = (re: RegExp) => re.test(q);
  const laneOf = W(/\b(e-?mails?|sdr|sales|prospects?|replies|reply|outreach)\b/) ? "SDR" : W(/\b(scrap\w*|web ?pages?)\b/) ? "SCRAPER"
    : W(/\b(research\w*|sources?|briefs?)\b/) ? "RESEARCH" : W(/\b(maths?|reasoning|calculat\w*|ltv|cac)\b/) ? "REASONING"
      : W(/\b(pars\w*|clean\w*|titles?|normali\w*|tag\w*|dedup\w*|signatures?)\b/) ? "PARSER" : W(/\b(decisions?|decide|architecture|system design)\b/) ? "DECISION" : null;
  const kind = W(/\b(video|videos|webinars?|screen ?recordings?|clips?)\b/) ? "video"
    : W(/\b(voice ?mails?|voices?|calls?|audio|recordings?|transcri\w*|meetings?|podcasts?)\b/) ? "audio"
    : W(/\bpdfs?\b/) ? "pdf" : W(/\b(screenshots?|websites?|dashboards?)\b/) ? "screens" : W(/\b(photos?|badges?|whiteboards?|signs?)\b/) ? "photos"
      : W(/\b(spreadsheets?|csv|excel|sheets?)\b/) ? "sheets" : W(/\b(images?|scans?|scanned|cards?|invoices?|charts?|forms?|documents?)\b/) ? "docs" : null;
  const qt = q.replace(/[^a-z0-9 ]+/g, " ").trim();
  const TRY = "Try: \"Which is the best model?\", \"Best model for voicemails\", \"Cheapest model for sales emails\" or \"What did we spend?\"";
  if (/^(hi+|hey+|hello+|hii+|yo|good (morning|afternoon|evening)|namaste|hola)( champ)?$/.test(qt)) {
    return { answer: `Hi! 👋 I'm Champ. My AI is switched off right now (the OpenRouter account has no credit), but I can still answer from our test results.\n${TRY}`, offline: true, cost: 0, tools: [], actions: [], model: "hub data" };
  }
  if (/^(thanks?|thank you|thx|ok(ay)?|cool|great|nice|bye)( champ)?$/.test(qt)) {
    return { answer: "You're welcome! Ask me any time.", offline: true, cost: 0, tools: [], actions: [], model: "hub data" };
  }
  const isBest = /\b(best|top|which model|what model|recommend|good model|rank|leader|number one|no 1|cheapest|fastest)\b/.test(qt);
  if (/spen[dt]|bill|cost us|overspend|budget|how much (do|did) we/.test(q)) {
    const s = tSpend(30);
    lines.push(`Our AI spend over the last ${s.days} days: ${money3(num(s.total_usd))} across ${s.models_with_spend} models.`, "Biggest items:");
    for (const m of (s.models as J[]).slice(0, 5)) lines.push(`• ${m.model}: ${money3(num(m.usd))}`);
  } else if (kind && VIS_KINDS.includes(kind)) {
    const b = tBestFor(kind, null, false, 4);
    if (b.error) lines.push(String(b.error));
    else {
      lines.push(`Best models for ${({ docs: "documents & images", screens: "screenshots", photos: "photos", sheets: "spreadsheets", pdf: "PDFs", audio: "audio", video: "video" } as J)[kind] ?? kind} on our tests (passed every level, every run; cheapest first):`);
      for (const r of b.cheapest_passing as J[]) lines.push(`• ${r.model}: ${money3(num(r.usd_per_1k))} per 1,000 files, ~${num(r.median_seconds)}s${r.we_use_it ? " (we use it)" : ""}`);
      lines.push(`${b.passed_count} of ${b.tested} tested models passed.`);
    }
  } else if (laneOf) {
    const b = tBestFor(laneOf, null, false, 4);
    lines.push(`Best models for ${lanes[laneOf]?.label ?? laneOf} on our tests (cheapest first):`);
    for (const r of (b.cheapest_passing ?? []) as J[]) lines.push(`• ${r.model}: ${money3(num(r.usd_per_1k))} per 1,000 tasks, ~${num(r.median_seconds)}s${r.we_use_it ? " (we use it)" : ""}`);
  } else if (!isBest) {
    lines.push("I can't answer that one without my AI, which is switched off right now (the OpenRouter account has no credit).", TRY);
    return { answer: lines.join("\n"), offline: true, cost: 0, tools: [], actions: [], model: "hub data" };
  } else {
    // overall: models that passed every job, cheapest first
    const agg: Record<string, { pass: number; n: number; usd: number[]; s: number[] }> = {};
    for (const L of Object.values(lanes)) for (const m of L.models as J[]) {
      if (m.reference || String(m.model).includes(":free")) continue;
      const a = (agg[m.model] ??= { pass: 0, n: 0, usd: [], s: [] });
      a.n++; if (m.passed) a.pass++; a.usd.push(m.usd_per_task * 1000); a.s.push(m.median_s);
    }
    const all = Object.entries(agg).filter(([, a]) => a.n >= 5);
    const maxN = Math.max(...all.map(([, a]) => a.n));
    const best = all.filter(([, a]) => a.pass === a.n && a.n === maxN).map(([m, a]) => ({ m, usd: a.usd.reduce((x, y) => x + y, 0) / a.usd.length, s: a.s.sort((x, y) => x - y)[Math.floor(a.s.length / 2)] }))
      .sort((x, y) => x.usd - y.usd);
    lines.push(`${best.length} models passed all ${maxN} of our jobs. Best value first:`);
    for (const b of best.slice(0, 6)) lines.push(`• ${b.m}: ${money3(b.usd)} per 1,000 tasks, ~${b.s}s`);
    lines.push("All of these did the work right every time; the difference is price and speed. Ask about a specific job (emails, parsing, images, audio…) for a narrower pick.");
  }
  lines.push("", `(${why} This answer comes straight from our test results.)`);
  return { answer: lines.join("\n"), offline: true, cost: 0, tools: [], actions: [], model: "hub data" };
}

post("/api/champ", pyHandler(async (_c, d: J) => {
  try {
    return send(await champAsk(get(d, "q"), get(d, "history"), get(d, "page")));
  } catch (e) {
    const msg = errStr(e);
    const why = /402|payment required|insufficient credit/i.test(msg) ? "The AI is off: the OpenRouter account has no credit left."
      : /401|403/.test(msg) ? "The AI key was refused." : "The AI couldn't be reached just now.";
    try { return send(champOffline(get(d, "q"), why)); }
    catch { return send({ error: `Champ couldn't reach the model: ${cpSlice(msg, 0, 120)}` }, 502); }
  }
}));
