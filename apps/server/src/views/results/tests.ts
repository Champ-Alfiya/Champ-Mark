/** /api/tests and /api/tests/<suite>/<task>: every test case and every model's actual output (tests_index, tests_detail). */
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { BENCH } from "../../config";
import { pyRound } from "../../lib/py";
import { outfile, scoreText } from "./obench";
import {
  cpLen, cpSlice, parsePlain, pyDumps, pyLines, pyLoads, pyStr, pyStrip, pySum, pyTruthy, type PyVal, readJsonPy, readTextPy, toPlain,
} from "./pyjson";
import { reSearch, reSub } from "./pyre";

export const PYTHON = process.env.PYTHON ?? "python3";
export const FE_DIR = join(BENCH, "results", "frontend");
type Row = Record<string, any>;
type Dict = Map<string, PyVal>;

const sig = (paths: string[]) => paths.map((p) => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return "0"; } }).join("|");
const CACHE = new Map<string, [string, unknown]>();
/** Rebuild a value only when one of its source files changed (like _cached in server.py). */
function cached<T>(key: string, paths: string[], build: () => T): T {
  const s = sig(paths), hit = CACHE.get(key);
  if (hit && hit[0] === s) return hit[1] as T;
  const v = build();
  CACHE.set(key, [s, v]);
  return v;
}

/** _jsonl(path): rows of a JSONL file, skipping lines that are not JSON. */
export function jsonlPy(path: string): Row[] {
  if (!existsSync(path)) return [];
  const out: Row[] = [];
  for (const line of pyLines(path)) { try { out.push(parsePlain(line)); } catch { /* skip */ } }
  return out;
}

/** planning/tasks.py builds its task list in Python; run it once per file change and keep the list. */
function decisionTasks(): Row[] {
  const f = join(BENCH, "planning", "tasks.py");
  return cached("dtasks", [f], () => {
    const code = "import importlib.util, json, sys\n" +
      "spec = importlib.util.spec_from_file_location('dtasks_ro', sys.argv[1])\n" +
      "mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)\n" +
      "sys.stdout.write(json.dumps(mod.T))";
    return parsePlain(execFileSync(PYTHON, ["-c", code, f], { cwd: BENCH, encoding: "utf8", timeout: 30000 })) as Row[];
  });
}

/** pack/tasks.json loaded the Python way (Maps, ints vs floats kept) for the scorer. */
const packTasks = () => { const f = join(BENCH, "pack", "tasks.json"); return cached("pack", [f], () => pyLoads(readTextPy(f)) as Dict[]); };
const readJsonFile = (p: string) => parsePlain(readTextPy(p));

function first(text: unknown, n = 90): string {
  const s = pyStrip(pyStr(text));
  const m = reSearch("(?<=[.!?])\\s", s);
  const t = m ? s.slice(0, m.index) : s;
  return cpLen(t) <= n ? t : cpSlice(t, 0, n - 1) + "…";
}

function checkTxt(c: Dict): string {
  const t = c.has("t") ? c.get("t") : "check";
  return `${pyStr(t)}: ` + [...c].filter(([k]) => k !== "t").map(([k, v]) => `${k}=${pyStr(v)}`).join(", ");
}

const LANE_NAME: Record<string, string> = { SDR: "AI SDR", SCRAPER: "Scraper", RESEARCH: "Researcher", REASONING: "High reasoning", PARSER: "Efficient parser",
  DECISION: "Decision making", VIDEO: "Video creator", DESIGN: "Designer" };
const lane = (l: unknown) => LANE_NAME[l as string] ?? l;

/** Counter(r["task"] for r in rows if ...).get(id, 0) */
function countBy(rows: Row[], keep: (r: Row) => boolean): Map<unknown, number> {
  const n = new Map<unknown, number>();
  for (const r of rows) if (keep(r)) n.set(r.task, (n.get(r.task) ?? 0) + 1);
  return n;
}
const ok = (r: Row) => r.status === "ok";

export function testsIndex() {
  const p = {
    pack: join(BENCH, "pack", "tasks.json"), runs: join(BENCH, "results", "runlog.jsonl"), dr: join(BENCH, "results", "planning", "runlog.jsonl"),
    bp: join(BENCH, "bigplan", "tasks.json"), br: join(BENCH, "results", "bigplan", "runlog.jsonl"), vt: join(BENCH, "vision", "tasks.json"),
    vr: join(BENCH, "results", "vision", "runlog.jsonl"), ft: join(BENCH, "frontend", "tasks.json"), fr: join(FE_DIR, "runlog.jsonl"),
    dtasks: join(BENCH, "planning", "tasks.py"),
  };
  return cached("index", Object.values(p), () => {
    const suites: Row[] = [];
    const pack = toPlain(packTasks() as PyVal) as Row[];
    let n = countBy(jsonlPy(p.runs), ok);
    suites.push({ id: "usecases", name: "Use cases", about: "The 7 everyday jobs (sales replies, scraping, research, maths, parsing, decisions, storyboards). Exact answer keys, scored by code.",
      tasks: pack.filter((t) => t.kind !== "image").map((t) => ({ id: t.id, title: first(t.prompt), group: lane(t.lane), tier: pyStr("tier" in t ? t.tier : ""), outputs: n.get(t.id) ?? 0 })) });
    n = countBy(jsonlPy(p.dr), () => true);
    suites.push({ id: "decision", name: "Decision models", about: "One choice with a known right answer: pick the design, name the main risk, check a hard limit. Options are shuffled each run.",
      tasks: decisionTasks().map((t) => ({ id: t.id, title: first(t.state), group: `Tier ${pyStr(t.tier)}`, tier: pyStr(t.tier), outputs: n.get(t.id) ?? 0 })) });
    const bp = readJsonFile(p.bp);
    n = countBy(jsonlPy(p.br), ok);
    suites.push({ id: "planning", name: "Planning & architecture", about: "Long written plans and system designs. Two judges from different labs check an 8-point checklist and hard limits.",
      tasks: (bp.tasks as Row[]).map((t) => ({ id: t.id, title: t.title, group: t.area, tier: "", outputs: n.get(t.id) ?? 0 })) });
    const vt = readJsonFile(p.vt);
    n = countBy(jsonlPy(p.vr), ok);
    suites.push({ id: "datateam", name: "Data team (files)", about: "Scans, screenshots, PDFs, calls, video, photos and spreadsheets. Answers checked field by field against exact keys.",
      tasks: (vt.tasks as Row[]).map((t) => ({ id: t.id, title: first(t.prompt), group: "job" in t ? t.job : "", tier: pyStr("level" in t ? t.level : ""), outputs: n.get(t.id) ?? 0 })) });
    const ft = readJsonFile(p.ft);
    n = countBy(jsonlPy(p.fr), ok);
    suites.push({ id: "frontend", name: "Frontend design", about: "Pages built from our frontend-design and brand skills (LakeB2B, Lakestream, ESS portal). Rendered on desktop and phone, checked by code, graded by two judges from screenshots.",
      tasks: (ft.tasks as Row[]).map((t) => ({ id: t.id, title: t.title, group: t.site, tier: "", outputs: n.get(t.id) ?? 0 })) });
    return { suites };
  });
}

const g = (r: Row, k: string, d: unknown = null) => (k in r ? r[k] : d);
function runRow(r: Row, extra: Row) {
  return { model: g(r, "model"), run: g(r, "run", 1), answered: g(r, "answered"), provider: g(r, "provider"), status: g(r, "status"),
    cost: g(r, "cost_usd", g(r, "cost")), secs: g(r, "seconds", g(r, "secs")), time: g(r, "time"), ...extra };
}
const fileSlug = (m: string) => reSub("[^\\w.-]", "_", m);
const readIf = (f: string) => (existsSync(f) ? readTextPy(f) : "");
const byId = <T>(xs: T[], id: (t: T) => unknown) => { const m = new Map<unknown, T>(); for (const t of xs) m.set(id(t), t); return m; };

export function testsDetail(suite: string, tidIn: string): Row {
  const tid = cpSlice(tidIn, 0, 40);
  if (suite === "usecases") {
    const t = byId(packTasks(), (t) => t.get("id")).get(tid);
    if (!t) return { error: "No such test." };
    const out: Row[] = [];
    for (const r of jsonlPy(join(BENCH, "results", "runlog.jsonl"))) {
      if (g(r, "task") !== tid || g(r, "kind", "text") !== "text") continue;
      const text = readIf(outfile(tid, r.model, g(r, "run", 1)));
      const [sc, res] = g(r, "status") === "ok" ? scoreText(t, text) : [null, []];
      out.push(runRow(r, { score: sc, checks: res, output: cpSlice(text, 0, 20000),
        id_ok: String(g(r, "answered") || "").startsWith(r.model.split(":")[0].split("@")[0]) }));
    }
    const prompt = t.get("prompt") as string, input = t.get("input");
    return { suite, task: { id: tid, title: first(prompt), group: lane(t.get("lane")), tier: toPlain(t.get("tier") ?? null),
      prompt: prompt + (typeof input === "string" ? "\n\n" + input : ""),
      expected: ((t.get("checks") ?? []) as Dict[]).map(checkTxt) }, runs: out };
  }
  if (suite === "decision") {
    const t = byId(decisionTasks(), (t) => t.id).get(tid);
    if (!t) return { error: "No such test." };
    const out = jsonlPy(join(BENCH, "results", "planning", "runlog.jsonl")).filter((r) => g(r, "task") === tid)
      .map((r) => runRow(r, { score: g(r, "score"), answers: g(r, "answers"), key: g(r, "key"), error: g(r, "error"),
        id_ok: String(g(r, "answered") || "").startsWith(r.model.split(":")[0]) }));
    return { suite, task: { id: tid, title: first(t.state), group: `Tier ${pyStr(t.tier)}`, tier: t.tier,
      prompt: t.state, options: { design: t.design, risk: t.risk, guard: t.guard },
      expected: [`design: ${pyStr(t.answer)}  (${pyStr(t.design[t.answer])})`, `risk: ${pyStr(t.risk_answer)}  (${pyStr(t.risk[t.risk_answer])})`,
        `guard: ${pyTruthy(t.guard_answer) ? "yes" : "no"}  (${pyStr(t.guard)})`],
      note: "Each run shuffles and relabels the options, so the letter that is right moves; each run row shows its own key." }, runs: out };
  }
  if (suite === "planning") {
    const t = byId(readJsonFile(join(BENCH, "bigplan", "tasks.json")).tasks as Row[], (t) => t.id).get(tid);
    if (!t) return { error: "No such test." };
    const grades = new Map<string, Map<string, Row>>();
    for (const x of jsonlPy(join(BENCH, "results", "bigplan", "judgments.jsonl"))) {
      if (g(x, "task") === tid && pyTruthy(g(x, "ok"))) {
        if (!grades.has(x.model)) grades.set(x.model, new Map());
        grades.get(x.model)!.set(x.judge, x);
      }
    }
    const out: Row[] = [];
    for (const r of jsonlPy(join(BENCH, "results", "bigplan", "runlog.jsonl"))) {
      if (g(r, "task") !== tid) continue;
      const f = join(BENCH, "results", "bigplan", "plans", fileSlug(r.model), `${tid}.md`);
      const gm = grades.get(r.model) ?? new Map<string, Row>();
      const js = [...gm.values()];
      const items = gm.size ? (t.checklist as unknown[]).map((_, i) => pySum(js.map((j) => Number(j.items[i]))) / gm.size) : [];
      out.push(runRow(r, { score: items.length ? pyRound(pySum(items, () => true) / items.length, 3) : null,
        output: existsSync(f) && g(r, "status") === "ok" ? cpSlice(readTextPy(f), 0, 30000) : "",
        checks: items, judges: [...gm].map(([k, v]) => ({ judge: k, note: g(v, "note"), broken: g(v, "broken") })), id_ok: null }));
    }
    return { suite, task: { id: tid, title: t.title, group: t.area, prompt: t.brief, expected: t.checklist, constraints: t.constraints }, runs: out };
  }
  if (suite === "datateam") {
    const vtPy = pyLoads(readTextPy(join(BENCH, "vision", "tasks.json"))) as Dict;
    const tp = byId(vtPy.get("tasks") as Dict[], (t) => t.get("id")).get(tid);
    if (!tp) return { error: "No such test." };
    const t = toPlain(tp) as Row;
    const out = jsonlPy(join(BENCH, "results", "vision", "runlog.jsonl")).filter((r) => g(r, "task") === tid)
      .map((r) => runRow(r, { score: g(r, "score"), output: cpSlice(pyStr(pyTruthy(g(r, "answer")) ? r.answer : ""), 0, 20000), id_ok: null }));
    return { suite, task: { id: tid, title: first(t.prompt), group: g(t, "job"), tier: g(t, "level"), prompt: t.prompt,
      file: pyTruthy(g(t, "image")) ? t.image : g(t, "file"), expected: [cpSlice(pyDumps(tp.get("answer") ?? null, false), 0, 4000)] }, runs: out };
  }
  if (suite === "frontend") {
    const t = byId(readJsonFile(join(BENCH, "frontend", "tasks.json")).tasks as Row[], (t) => t.id).get(tid);
    if (!t) return { error: "No such test." };
    const sc = new Map<string, Row>();
    for (const m of (readJsonPy<Row>(join(FE_DIR, "scores.json"), {}).models ?? []) as Row[]) {
      sc.set(m.model, (m.per_task as Row[]).find((x) => x.task === tid) ?? {});
    }
    const last = new Map<string, Row>();
    for (const r of jsonlPy(join(FE_DIR, "runlog.jsonl"))) if (g(r, "task") === tid) last.set(r.model, r);
    const out: Row[] = [];
    for (const [m, r] of last) {
      const slug = fileSlug(m), x = sc.get(m) ?? {}, d = join(FE_DIR, "pages", slug, tid);
      out.push(runRow(r, { score: g(x, "score"), id_ok: null, fe: { slug, has_after: existsSync(join(d, "after.jpg")), has_shots: existsSync(join(d, "desk.jpg")),
        parts: g(x, "parts"), missed: g(x, "missed"), notes: g(x, "notes"), probe: g(x, "probe"), axe: g(x, "axe_serious"),
        overflow: g(x, "overflow"), errors: g(x, "page_errors"), checklist: g(x, "checklist"), auto: g(x, "auto"), passed: g(x, "passed") },
        output: g(r, "status") === "ok" ? "" : `(no page: ${pyStr(g(r, "status"))})` }));
    }
    return { suite, task: { id: tid, title: t.title, group: t.site, prompt: t.brief, expected: t.checklist,
      note: "The same system prompt for every model: our frontend-design skill + the site's brand skill." }, runs: out };
  }
  return { error: "Unknown test suite." };
}

/** urllib.parse.unquote: %XX runs decoded as UTF-8, bad bytes become U+FFFD, malformed escapes left alone. */
export function unquote(s: string): string {
  return s.replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => new TextDecoder("utf-8").decode(Uint8Array.from(run.slice(1).split("%").map((h) => parseInt(h, 16)))));
}
