/** Group D (results views): tests, vision, planning, bigplan, frontend, data team, jev views. Ported from server.py. */
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { BENCH, CACHE, DATA, JEV_MODEL } from "../config";
import { jsonlRows, mtime, nowIso } from "../lib/io";
import { median, pyRound } from "../lib/py";
import { get, getPrefix } from "../routes";
import {
  cmpStr, cpSlice, parsePlain, pyCmp, pyDumps, pyFloat, pyLines, pyLoads, pyStr, pySum, pyTruthy, type PyVal, readJsonPy, readTextPy, toPlain,
} from "./results/pyjson";
import { reSearch } from "./results/pyre";
import { FE_DIR, jsonlPy, PYTHON, testsDetail, testsIndex, unquote } from "./results/tests";

type Row = Record<string, any>;
const g = (r: Row | null | undefined, k: string, d: unknown = null) => (r && typeof r === "object" && k in r ? r[k] : d);
/** Python `a or b`. */
const or = <A, B>(a: A, b: B) => (pyTruthy(a) ? a : b);
/** subprocess.run(["pgrep", "-f", pattern]).returncode == 0 */
const pgrep = (pattern: string) => spawnSync("pgrep", ["-f", pattern]).status === 0;
/** [json.loads(l) for l in open(f)]: every line must parse. */
const strictJsonl = (f: string): Row[] => pyLines(f).map((l) => parsePlain(l));
const sortStrings = (xs: string[]) => [...xs].sort(cmpStr);

/** Python == for JSON values. */
function pyEq(a: unknown, b: unknown): boolean {
  if (typeof a === "boolean" || typeof b === "boolean") {
    if ((typeof a === "number" || typeof a === "boolean") && (typeof b === "number" || typeof b === "boolean")) return Number(a) === Number(b);
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => pyEq(x, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in (b as object) && pyEq((a as Row)[k], (b as Row)[k]));
  }
  return a === b;
}

// ------------------------------------------------------------------ vision benchmark (data team)
const VIS_KINDS = ["docs", "screens", "pdf", "audio", "video", "photos", "sheets"];

/** The cheapest model that passes every kind of data (same rule as the page). Logged whenever it changes. */
function visionPick(sc: Row, scPy: PyVal) {
  let best: Row | null = null, bestI = -1;
  const models: Row[] = g(sc, "models", []);
  models.forEach((m, i) => {
    if (pyTruthy(g(m, "reference")) || pyStr(g(m, "model", "")).endsWith(":free")) return;
    const T: Row = or(g(m, "tracks"), {});
    const tk = (k: string): Row => or(g(T, k), {});
    if (VIS_KINDS.every((k) => pyTruthy(g(tk(k), "basic_passk")) && pyTruthy(g(tk(k), "major_passk")) && !pyTruthy(g(tk(k), "na")))) {
      if (best === null || or(g(m, "usd_per_1k"), 9e9) < or(g(best, "usd_per_1k"), 9e9)) { best = m; bestI = i; }
    }
  });
  const pick = best ? (best as Row).model : null;
  let hist = jsonlRows("vision_picks.jsonl");
  if (!hist.length || g(hist.at(-1), "model") !== pick) {
    // the price as Python holds it (1.0 stays 1.0 in the log line)
    const usd = best ? (((scPy as Map<string, PyVal>).get("models") as Map<string, PyVal>[])[bestI]!.get("usd_per_1k") ?? null) : null;
    appendFileSync(join(DATA, "vision_picks.jsonl"),
      pyDumps(new Map<string, PyVal>([["at", nowIso()], ["model", pick], ["usd_per_1k", usd], ["was", hist.length ? g(hist.at(-1), "model") : null]])) + "\n");
    hist = jsonlRows("vision_picks.jsonl");
  }
  return hist.slice(-5).reverse();
}

export function visionView() {
  const out = join(BENCH, "results", "vision", "scores.json"), log = join(BENCH, "results", "vision", "runlog.jsonl");
  if (existsSync(log) && (!existsSync(out) || mtime(log) > mtime(out))) {   // live while a run is going
    spawnSync(PYTHON, [join(BENCH, "vision", "vbench.py"), "report"], { cwd: BENCH, timeout: 60000, stdio: "pipe" });
  }
  let scPy: PyVal;
  try { scPy = pyLoads(readTextPy(out)); } catch { scPy = new Map(); }
  const sc = toPlain(scPy) as Row;
  sc.running = existsSync(log) && Date.now() / 1000 - mtime(log) < 120;
  const pack = readJsonPy<Row>(join(BENCH, "vision", "tasks.json"), {});
  const tasks = (g(pack, "tasks", []) as Row[]).map((t) => Object.fromEntries(["id", "job", "level", "image", "prompt"].map((k) => {
    if (!(k in t)) throw new Error(`KeyError: ${k}`);
    return [k, t[k]];
  })));
  return { ...sc, tasks, jobs: g(pack, "jobs", {}), pick_history: visionPick(sc, scPy) };
}

// ------------------------------------------------------------------ decision models leaderboard (planning pack)
const PLAN_DIR = join(BENCH, "planning");
/** Run state of a planning benchmark started from this server (runs are still started by the Python server). */
export const PLAN_RUN: Row = { running: false };
const PLAN_EST = { decision: 0.006, chat: 0.02 };
const PLAN_CAP = 0.50;

const planLineup = (): Row => readJsonPy(join(PLAN_DIR, "models.json"), { decision: [], chat: [], reference: "anthropic/claude-opus-5.5" });
const jsonlPlan = (): Row[] => { const f = join(BENCH, "results", "planning", "runlog.jsonl"); return existsSync(f) ? strictJsonl(f) : []; };

export function planProgress() {
  if (!pyTruthy(g(PLAN_RUN, "models"))) return;
  const rows = jsonlPlan().slice(g(PLAN_RUN, "start_lines", 0));
  const mine = rows.filter((r) => PLAN_RUN.models.includes(r.model));
  Object.assign(PLAN_RUN, { done_calls: mine.length, spent: pyRound(pySum(mine.map((r) => or(g(r, "cost"), 0))), 4),
    errors: mine.filter((r) => g(r, "status") !== "ok").length });
}

/** "1.2B" -> 1.2e9 (planning_view's _n). */
function tokensN(r: unknown): number {
  const m = reSearch("^([\\d.]+)\\s*([KMBT]?)", pyStr(or(r, "")));
  return m ? pyFloat(m[1]!) * ({ "": 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 } as Record<string, number>)[m[2]!]! : 0;
}

export function planningView() {
  const sc = readJsonPy<Row>(join(BENCH, "results", "planning", "scores.json"), {});
  const L = planLineup();
  const active = new Set([...g(L, "decision", []), ...g(L, "chat", []), g(L, "reference")]);
  const log = join(BENCH, "results", "planning", "runlog.jsonl");
  const last = new Map<string, string>();
  if (existsSync(log)) {
    for (const r of strictJsonl(log)) {
      const a = last.get(r.model) ?? "", b = g(r, "time", "");
      last.set(r.model, cmpStr(a, b) >= 0 ? a : b);
    }
  }
  for (const m of g(sc, "models", []) as Row[]) {
    m.in_lineup = active.has(m.model);
    m.last_tested = cpSlice(last.get(m.model) ?? "", 0, 10);
  }
  const tested = new Set((g(sc, "models", []) as Row[]).map((m) => m.model));
  const lb = readJsonPy<Row>(join(CACHE, "decision_rankings.json"), {});
  const lbModels = g(lb, "models", []) as Row[];
  const fresh = lbModels.filter((x) => !tested.has(x.model))
    .map((x) => ({ model: x.model, name: g(x, "name"), rank: g(x, "rank"), requests: g(x, "requests"), change: g(x, "change") }));
  const waiting = [...g(L, "decision", []), ...g(L, "chat", [])].filter((m) => !tested.has(m));
  const top = lbModels.map((x) => ({ rank: g(x, "rank"), model: x.model, name: g(x, "name"), requests: g(x, "requests"),
    requests_n: tokensN(g(x, "requests")), change: g(x, "change"), tested: tested.has(x.model) }));
  return { ...sc, lineup: L, leaderboard_week: g(lb, "week"), leaderboard_checked: g(lb, "at"), leaderboard_top: top,
    new_on_leaderboard: fresh, in_lineup_untested: waiting, estimate: PLAN_EST, cap: PLAN_CAP,
    run: Object.fromEntries(Object.entries(PLAN_RUN).filter(([k]) => k !== "proc")) };
}

// ------------------------------------------------------------------ planning & architecture (big models)
const BP_DIR = join(BENCH, "results", "bigplan");
export const BP_RUN: Row = { running: false };
const BP_CAP = 20.0;

export function bigplanView() {
  const sc = readJsonPy<Row>(join(BP_DIR, "scores.json"), {});
  const log = join(BP_DIR, "runlog.jsonl"), jl = join(BP_DIR, "judgments.jsonl");
  const plans = existsSync(log) ? strictJsonl(log) : [];
  const grades = existsSync(jl) ? strictJsonl(jl) : [];
  let tasks: Row[];
  try { tasks = parsePlain(readTextPy(join(BENCH, "bigplan", "tasks.json"))).tasks; if (tasks === undefined) throw 0; } catch { tasks = []; }
  let alive = false;
  try { alive = pgrep("bpbench\\.(py|ts) run"); } catch { /* as Python */ }
  let models: string[] = [];
  try {
    const m = /MODELS = (\[[\s\S]*?\])/.exec(readTextPy(join(BENCH, "bigplan", "bpbench.py")));
    models = m ? parsePlain(m[1]!.replaceAll("'", '"')) : [];
  } catch { models = []; }
  const cat = g(readJsonPy<Row>(join(CACHE, "catalog.json"), {}), "models", {}) as Row;
  return { ...sc, running: alive || g(BP_RUN, "running", false), cap: BP_CAP,
    task_areas: Object.fromEntries(tasks.map((t) => [t.id, g(t, "area", "")])),
    task_titles: or(g(sc, "task_titles"), Object.fromEntries(tasks.map((t) => [t.id, t.title]))),
    progress: { plans_done: plans.filter((r) => r.status === "ok").length, plans_total: models.length * tasks.length,
      graded: grades.filter((x) => pyTruthy(g(x, "ok"))).length, graded_total: models.length * tasks.length * 2,
      spent: pyRound(pySum(plans.map((r) => or(g(r, "cost"), 0))) + pySum(grades.map((x) => or(g(x, "cost"), 0))), 4) },
    lineup: models.map((m) => ({ model: m, in_per_m: g(or(g(cat, m), {}), "in_per_m"), out_per_m: g(or(g(cat, m), {}), "out_per_m") })) };
}

// ------------------------------------------------------------------ frontend design benchmark
export function frontendView() {
  const s = readJsonPy<Row>(join(FE_DIR, "scores.json"), {});
  const runs = jsonlPy(join(FE_DIR, "runlog.jsonl"));
  const running = pgrep("febench\\.(py|ts) run");
  const tasks = parsePlain(readTextPy(join(BENCH, "frontend", "tasks.json")));
  s.running = running;
  const m = /MODELS = \[([\s\S]*?)\]/.exec(readTextPy(join(BENCH, "frontend", "febench.py")));
  const lineup = m ? [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!) : [];
  const built = new Set(runs.filter((r) => g(r, "status") === "ok").map((r) => JSON.stringify([r.model, r.task])));
  const judgments = jsonlPy(join(FE_DIR, "judgments.jsonl"));
  s.lineup = lineup;
  s.progress = { pages_done: built.size, pages_total: lineup.length * tasks.tasks.length,
    models_built: new Set([...built].map((b) => JSON.stringify(JSON.parse(b)[0]))).size, graded: judgments.length,
    spent: pyRound(pySum(runs.map((r) => or(g(r, "cost"), 0))) + pySum(judgments.map((x) => or(g(x, "cost"), 0))), 2) };
  if (!("tasks" in s)) s.tasks = (tasks.tasks as Row[]).map((t) => ({ id: t.id, title: t.title, site: t.site, stack: t.stack }));
  return s;
}

// ------------------------------------------------------------------ data team: what they really use today
const DT_SEED = { keys: [], manual: [{ model: "openai/gpt-4o-mini", via: "ChatGPT", note: "Used in ChatGPT for documents and screenshots",
  confirmed: "2026-12-08", by: "set up in the hub" }] };

export function dataTeamView() {
  const cfg = or(readJsonPy<Row | null>(join(DATA, "data_team.json"), null), DT_SEED) as Row;
  const use = readJsonPy<Row>(join(CACHE, "usage.json"), {});
  const byKey: Row = or(g(use, "by_key"), {});
  const usedModels: Row = or(g(use, "models"), {});
  const names = sortStrings([...new Set<string>([...or(g(use, "key_names"), []), ...Object.keys(byKey),
    ...Object.values(usedModels).flatMap((m: Row) => g(m, "keys", []) as string[])])]);
  const live = new Map<string, Row>();
  for (const k of g(cfg, "keys", []) as string[]) {
    for (const [m, x] of Object.entries(or(g(byKey, k), {}) as Row)) {
      if (!live.has(m)) live.set(m, { model: m, usd: 0.0, requests: 0, last_seen: "", keys: [] });
      const y = live.get(m)!;
      y.usd = pyRound(y.usd + x.usd, 4); y.requests += x.requests;
      y.last_seen = cmpStr(y.last_seen, x.last_seen) >= 0 ? y.last_seen : x.last_seen; y.keys.push(k);
    }
  }
  if (pyTruthy(g(cfg, "keys")) && !pyTruthy(byKey)) {   // usage cached before per-key tracking
    for (const [m, x] of Object.entries(usedModels)) {
      const ks = (cfg.keys as string[]).filter((k) => (g(x, "keys", []) as string[]).includes(k));
      if (ks.length) live.set(m, { model: m, usd: null, requests: null, last_seen: g(x, "last_seen"), keys: ks, approx: true });
    }
  }
  return { keys: g(cfg, "keys", []), manual: g(cfg, "manual", []), live: [...live.values()].sort((a, b) => -(a.usd || 0) - -(b.usd || 0)),
    key_names: names, usage_at: g(use, "at"), per_key_tracked: pyTruthy(byKey), history: jsonlRows("data_team_log.jsonl").slice(-10).reverse() };
}

// ------------------------------------------------------------------ Jev: decision-model benchmark, routing, audit
const JEV_PACK = join(BENCH, "jev");
const TRIAGE_BUCKETS = {
  semantic_model_error: "The expected label is right under the definitions; the model misread the input.",
  ambiguous_rubric: "The option definitions overlap here, so more than one answer is reasonable.",
  questionable_gold_label: "The expected label itself looks wrong under the written definitions.",
  missing_context: "The input doesn't contain enough information to decide.",
  review: "None of these clearly fits; a person should look.",
};

/** Count like collections.Counter, keeping first-seen order. */
function tally(xs: string[]): Record<string, number> {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return Object.fromEntries(m);
}

export function jevAudit() {
  const rows = jsonlRows("advice_history.jsonl").filter((r) => pyTruthy(g(or(g(r, "result"), {}), "jev")));
  const calls: Row[] = rows.map((r) => r.result.jev);
  const ok = calls.filter((j) => pyTruthy(g(j, "choice")));
  const notJev = ok.filter((j) => pyTruthy(g(j, "model")) && !pyStr(j.model).startsWith(JEV_MODEL));
  const mism = calls.filter((j) => pyStr(g(j, "error", "")).toLowerCase().includes("mismatch"));
  const lastRow = [...rows].reverse().find((r) => pyTruthy(g(r.result.jev, "choice")));
  const last = lastRow ? { at: g(lastRow, "at"), ...Object.fromEntries(["model", "provider", "choice", "confidence", "gen_id"].map((k) => [k, g(lastRow.result.jev, k)])) } : null;
  return { asked: JEV_MODEL, calls: calls.length, answered: ok.length, failed: calls.length - ok.length,
    answered_by: tally(ok.map((j) => or(g(j, "model"), "not recorded"))),
    providers: tally(ok.map((j) => or(g(j, "provider"), "not recorded (calls before 9 Dec)"))),
    id_mismatch: mism.length + notJev.length, last };
}

/** Jev's routing judged against the job a person said was right. */
function routingScorecard() {
  const rows = jsonlRows("advice_history.jsonl").filter((r) => !pyTruthy(g(r, "blocked")) && pyTruthy(g(r, "result")));
  const days = sortStrings([...new Set(rows.map((r) => cpSlice(r.at, 0, 10)))]);
  const labelled = rows.filter((r) => pyTruthy(g(r, "human_jobs")));
  const jevRows = labelled.filter((r) => pyTruthy(g(or(g(r.result, "jev"), {}), "choice")));
  const tiers = new Map<string, { correct: number; total: number }>();
  const out: Row = { asked: rows.length, days_active: days.length, per_day: days.length ? pyRound(rows.length / days.length, 1) : 0,
    labelled: labelled.length, jev_labelled: jevRows.length, tiers: {}, high_conf_errors: [], chat: { correct: 0, total: 0 }, disagreements: 0 };
  const secs: number[] = [];
  for (const r of jevRows) {
    const res = r.result, human = [...r.human_jobs].sort(pyCmp);
    const tier = or(g(res, "tier"), "legacy");
    if (tier === "legacy") continue;
    if (!tiers.has(tier)) tiers.set(tier, { correct: 0, total: 0 });
    const t = tiers.get(tier)!;
    t.total += 1;
    const given = [...or(g(res, "jobs"), tier === "untested" ? ["OTHER"] : [])].sort(pyCmp);
    const ok = tier !== "review" && pyEq(given, human);
    t.correct += Number(ok);
    if (tier === "confident" && !ok) {
      out.high_conf_errors.push({ task: cpSlice(r.task, 0, 140), said: given, person: human, confidence: g(res, "confidence"), at: cpSlice(r.at, 0, 10) });
    }
    const cc = g(res, "chat_choice");
    if (pyTruthy(cc)) {
      out.chat.total += 1;
      out.chat.correct += Number(pyEq([cc], human));
      out.disagreements += Number(!pyEq(cc, g(or(res.jev, {}), "choice")));
    }
    if (pyTruthy(g(or(g(res, "jev"), {}), "seconds"))) secs.push(res.jev.seconds);
  }
  out.tiers = Object.fromEntries(tiers);
  out.auto = tiers.get("confident") ?? { correct: 0, total: 0 };
  out.review = tiers.get("review")?.total ?? 0;
  out.median_s = secs.length ? pyRound(median(secs), 2) : null;
  out.p95_s = secs.length ? [...secs].sort((a, b) => a - b)[Math.min(secs.length - 1, pyRound(0.95 * (secs.length - 1)))] : null;
  return out;
}

export function jevView() {
  const s = readJsonPy<Row>(join(BENCH, "results", "jev", "summary.json"), {});
  if (!pyTruthy(g(s, "methods"))) {
    s.rankings = readJsonPy(join(CACHE, "decision_rankings.json"), {});
    return s;
  }
  const pack = readJsonPy<Row>(join(JEV_PACK, "questions.json"), {});
  const recs = new Map<unknown, Row>((g(pack, "records", []) as Row[]).map((r) => [r.id, r]));
  const goldKey = (a: unknown, b: unknown) => JSON.stringify([a, b]);
  const gold = new Map<string, Row>((readJsonPy<Row[]>(join(JEV_PACK, "goldens.json"), [])).map((x) => [goldKey(x.record, x.question), x]));
  const cases = new Map<string, Row>();
  for (const m of s.methods as Row[]) {
    for (const w of g(m, "wrong", []) as Row[]) {
      const key = `${pyStr(w.record)}|${pyStr(w.question)}`;
      if (!cases.has(key)) {
        const rec = or(recs.get(w.record), {}) as Row;
        cases.set(key, { record: w.record, question: w.question, gold: w.gold, family: g(rec, "family"), input: g(rec, "state"),
          gold_reason: or(g(or(gold.get(goldKey(w.record, w.question)), {}), "reason"), ""), wrong: [] });
      }
      cases.get(key)!.wrong.push({ method: m.method, pred: w.pred, conf: w.conf, order: w.order });
    }
  }
  const nMethods = (s.methods as Row[]).filter((m) => m.method !== "rule").length;
  for (const c of cases.values()) {
    c.methods_wrong = new Set(c.wrong.map((w: Row) => w.method)).size;
    c.n_methods = nMethods;
    c.shared = c.methods_wrong >= Math.max(2, Math.floor((nMethods + 1) / 2));   // most methods missed it: check the answer key
  }
  const tri = new Map<string, Row>();
  for (const t of jsonlRows("triage.jsonl")) tri.set(`${pyStr(t.record)}|${pyStr(t.question)}`, t);
  for (const [key, c] of cases) c.triage = tri.get(key) ?? null;
  s.cases = [...cases.values()].sort((a, b) => pyCmp([-a.methods_wrong, a.record], [-b.methods_wrong, b.record]));
  s.buckets = TRIAGE_BUCKETS;
  s.rankings = readJsonPy(join(CACHE, "decision_rankings.json"), {});
  s.routing = routingScorecard();
  return s;
}

// ------------------------------------------------------------------ routes
get("/api/tests", () => testsIndex());
getPrefix("/api/tests/", (c) => {
  // server.py splits the raw (still percent-encoded) path and needs exactly 5 parts
  const parts = new URL(c.req.url).pathname.split("/");
  if (parts.length !== 5) return c.json({ error: "not found" }, 404);
  return testsDetail(parts[3]!, unquote(parts[4]!));
});
get("/api/vision", () => visionView());
get("/api/planning", () => { planProgress(); return planningView(); });
get("/api/bigplan", () => bigplanView());
get("/api/frontend", () => frontendView());
get("/api/datateam", () => dataTeamView());
get("/api/jev", () => jevView());
get("/api/jev/audit", () => jevAudit());
