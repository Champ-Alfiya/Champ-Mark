#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/obench.py (use-case bake-off on OpenRouter). Same commands, flags and files:
 *
 *  npx tsx src/obench.ts selftest                       # offline checks of the scorer
 *  npx tsx src/obench.ts run --runs 1 --budget 4        # run 1 of every text task on every model (skips what is done)
 *  npx tsx src/obench.ts run --runs 3 --models deepseek,glm --lanes PARSER
 *  npx tsx src/obench.ts images --budget 2              # DESIGN lane: generate images, then judge them
 *  npx tsx src/obench.ts ensemble --budget 1            # panel + chair runs for DECISION / REASONING
 *  npx tsx src/obench.ts report                         # scores, tiers, pass^k, efficient pick -> results/report.md
 *
 *  Reads/writes BENCH_DIR (default ~/llm-benchmark): pack/tasks.json, results/runlog.jsonl, results/outputs/*.md,
 *  results/images/*, results/report.md, results/scores.csv. OpenRouter host: OPENROUTER_SITE. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BENCH, CHAT_URL, GENERATION_URL, key } from "./lib/env";
import { check, finalAnswer, outfile, parseJson, scoreText } from "./lib/oscore";
import {
  appendLine, cmp, div, pyRound, strip, dumps, F, fixed, fmt, jsonl, loads, mean, median, or, readText, repr, sortedStr, str, strftime, sum, truthy, val, writeText, type Num,
} from "./lib/py";
import { pyLoads, type PyVal } from "./lib/pyjson";
import { reSearch } from "./lib/pyre";
import { decode, errStr, head, HTTPError, isMain, now, parseArgs, poolMap, print, sleep, urlopen, urlopenJson } from "./lib/runtime";

const ROOT = BENCH;
const TASKS_FILE = join(ROOT, "pack", "tasks.json");
export const TASKS: any[] = existsSync(TASKS_FILE) ? loads(readText(TASKS_FILE)) : [];
/** The same tasks as ordered Maps, for the scorer (it was verified on pyLoads values). */
const TMAP = new Map<string, Map<string, PyVal>>(
  (existsSync(TASKS_FILE) ? (pyLoads(readText(TASKS_FILE)) as Map<string, PyVal>[]) : []).map((t) => [t.get("id") as string, t]));
const RES = join(ROOT, "results");
const OUTS = join(RES, "outputs"), IMGS = join(RES, "images"), LOG = join(RES, "runlog.jsonl");
const URL = CHAT_URL;

export const CANDIDATES = ["deepseek/deepseek-v4.1-flash", "xiaomi/mimo-v2.6-flash", "z-ai/glm-5.3-flash", "qwen/qwen3.7-flash",
  "openai/gpt-4o-mini", "anthropic/claude-haiku-5.5", "google/gemma-4-31b-it", "google/gemini-3.5-flash",
  "z-ai/glm-5.3", "qwen/qwen3.8-27b", "deepseek/deepseek-v4-pro-0813", "moonshotai/kimi-k3", "z-ai/glm-5.3-prime"];
export const REFERENCES = ["anthropic/claude-opus-5.5", "openai/gpt-6.1-sol"];
const IMAGE_MODELS = ["google/gemini-3-pro-image", "openai/gpt-5.4-image-2", "google/gemini-nano-banana-2.1"];
const JUDGE = "anthropic/claude-opus-5.5";   // reads images for the DESIGN checklist
const PANELS: Record<string, string[]> = {
  "cheap-panel": ["deepseek/deepseek-v4.1-flash", "xiaomi/mimo-v2.6-flash", "qwen/qwen3.7-flash"],
  "mid-panel": ["z-ai/glm-5.3", "qwen/qwen3.8-27b", "deepseek/deepseek-v4-pro-0813"],
};
const CHAIR = "anthropic/claude-haiku-5.5";
const MAX_TOKENS = 8000;
let KEY = "";

// ---------------------------------------------------------------- plumbing
const slug = (m: string) => m.replaceAll("/", "_").replaceAll(":", "_");

/** Precision variants: "provider/model@q4" or "@q8" runs the same model, but only on providers serving that precision. */
const QUANTS: Record<string, string[]> = { q4: ["fp4", "nvfp4", "mxfp4", "int4"], q8: ["fp8", "int8", "fp6"], q16: ["bf16", "fp16"] };

function splitVariant(model: string): [string, string[] | null] {
  const at = model.indexOf("@");
  const base = at < 0 ? model : model.slice(0, at), q = at < 0 ? "" : model.slice(at + 1);
  return [base, q ? QUANTS[q] ?? null : null];
}

export function sameModel(asked: string | null | undefined, answered: unknown): boolean {
  const b = (s: unknown) => (truthy(s) ? str(s) : "").split("@")[0]!.split(":")[0]!.toLowerCase();
  const a = b(asked), r = b(answered);
  return r === a || r.startsWith(a + "-20") || r.startsWith(a + "-0");
}

/** obench.call: one chat completion with retries; returns the reply dict (+ _secs) or {"error": ..., "_secs": ...}. */
export async function call(model: string, content: unknown, maxTokens = MAX_TOKENS, extra: Record<string, unknown> | null = null, k = KEY): Promise<any> {
  const [m, quants] = splitVariant(model);
  if (quants) extra = { ...(extra ?? {}), provider: { quantizations: quants } };
  const body = { model: m, messages: [{ role: "user", content }], temperature: 0, max_tokens: maxTokens, usage: { include: true }, ...(extra ?? {}) };
  for (let attempt = 0; attempt < 4; attempt++) {
    const t0 = now();
    try {
      const r = await urlopenJson(URL, body, { Authorization: "Bearer " + k, "Content-Type": "application/json", "X-Title": "use-case bake-off" }, 600);
      if (r === null || typeof r !== "object" || Array.isArray(r)) throw new TypeError("list indices must be integers or slices, not str");
      r._secs = F(roundSecs(now() - t0, 1));
      if ("error" in r && attempt < 3) { await sleep(3 * (attempt + 1)); continue; }
      return r;
    } catch (e) {
      if (e instanceof HTTPError) {
        const msg = head(decode(e.read()), 300);
        if ([429, 500, 502, 503, 504].includes(e.code) && attempt < 3) { await sleep(4 * (attempt + 1)); continue; }
        return { error: `HTTP ${e.code} ${msg}`, _secs: F(roundSecs(now() - t0, 1)) };
      }
      if (attempt < 3) { await sleep(4 * (attempt + 1)); continue; }
      return { error: head(errStr(e), 300), _secs: F(roundSecs(now() - t0, 1)) };
    }
  }
}
const roundSecs = (x: number, n: number) => pyRound(x, n);

/** Some providers omit usage.cost in the reply; OpenRouter's generation record has it a few seconds later. */
export async function generationCost(genId: unknown, k = KEY): Promise<any> {
  for (const wait of [2, 4, 8, 15]) {
    await sleep(wait);
    try {
      const j = await urlopenJson(`${GENERATION_URL}?id=${str(genId)}`, undefined, { Authorization: "Bearer " + k }, 30);
      const d = or(j?.data, {});
      if (truthy(d.is_byok) && d.upstream_inference_cost !== null && d.upstream_inference_cost !== undefined) return d.upstream_inference_cost;
      if (d.total_cost !== null && d.total_cost !== undefined) return d.total_cost;
    } catch { /* pass */ }
  }
  return 0;
}

function mimeOf(b: Buffer): string {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  return b.subarray(8, 12).toString("latin1") === "WEBP" ? "image/webp" : "image/png";
}

const log = (row: unknown) => appendLine(LOG, dumps(row));
const runlog = (): any[] => jsonl(LOG);

/** The reply's text: ((r.get("choices") or [{}])[0].get("message") or {}).get("content") or "" */
export const replyText = (r: any): any => or(or(or(r?.choices, [{}])[0]?.message, {}).content, "");

async function record(kind: string, taskId: string, model: string, run: number, r: any, text: string, extra: Record<string, unknown> | null = null): Promise<any> {
  const u = or(r.usage, {}), det = or(u.completion_tokens_details, {});
  const ch = or(r.choices, [{}])[0];
  const status = "error" in r ? "ERR " + head(str(r.error), 200) : !strip(text || "") ? "EMPTY"
    : !sameModel((extra ?? {}).chair as string ?? model, r.model) ? "ID_MISMATCH" : "ok";
  const row: any = {
    kind, task: taskId, model, run, answered: r.model ?? null, in_tokens: u.prompt_tokens ?? null, out_tokens: u.completion_tokens ?? null,
    reasoning_tokens: det.reasoning_tokens ?? null, cost_usd: or(u.cost, 0), seconds: r._secs ?? null, finish_reason: ch?.finish_reason ?? null,
    status, gen_id: r.id ?? null, provider: r.provider ?? null, time: strftime("%Y-%m-%d %H:%M:%S"), ...(extra ?? {}),
  };
  if (!truthy(row.cost_usd) && truthy(row.gen_id) && !("error" in r)) {
    row.cost_usd = await generationCost(row.gen_id);
    row.cost_source = "byok-or-lookup";
  }
  log(row);
  return row;
}

class Budget {
  spent: Num = F(0);
  constructor(public limit: Num | null) {}
  add(c: unknown) { this.spent = sum([this.spent, or(c, 0)]); }
  over() { return this.limit !== null && val(this.spent) >= val(this.limit); }
}

// ---------------------------------------------------------------- scoring helpers not in oscore
export function decision(text: string | null): string | null {
  const m = reSearch("DECISION:\\s*\\**\\s*([A-D])\\b", text || "", { i: true });
  return m ? m[1]!.toUpperCase() : null;
}
const scoreOf = (tid: string, text: string): Num => F(scoreText(TMAP.get(tid)!, text)[0]);
const taskMap = (tid: string) => { const t = TMAP.get(tid); if (!t) throw new Error(`KeyError: '${tid}'`); return t; };
const readOr = (f: string) => (existsSync(f) ? readText(f) : "");

// ---------------------------------------------------------------- commands
async function cmdRun(a: any) {
  let tasks = TASKS.filter((t) => t.kind !== "image" && (!a.lanes || a.lanes.toUpperCase().split(",").includes(t.lane)));
  if (a.tasks) tasks = tasks.filter((t) => a.tasks.toUpperCase().split(",").includes(t.id));
  const all = [...CANDIDATES, ...REFERENCES];
  const models = all.filter((m) => !a.models || a.models.split(",").some((s: string) => m.includes(s)));
  const extraModels = ((a.models as string | null) || "").split(",").filter((s) => s.includes("/") && !models.includes(strip(s)) && !all.includes(strip(s))).map((s) => strip(s));
  models.push(...extraModels);
  const done = new Set(runlog().filter((r) => r.kind === "text" && ["ok", "EMPTY"].includes(r.status)).map((r) => JSON.stringify([r.task, r.model, val(r.run)])));
  const jobs: [any, string, number][] = [];
  for (let run = 1; run <= a.runs; run++) {
    for (const m of models) {
      if (run > 1 && REFERENCES.includes(m)) continue;   // references: 1 run
      for (const t of tasks) if (!done.has(JSON.stringify([t.id, m, run]))) jobs.push([t, m, run]);
    }
  }
  print(`${jobs.length} calls to make (${tasks.length} tasks x ${models.length} models, runs<= ${a.runs}); budget $${str(a.budget)}`);
  const B = new Budget(a.budget);
  const work = async ([t, m, run]: [any, string, number]) => {
    if (B.over()) return null;
    const r = await call(m, t.prompt);
    const text = replyText(r);
    const row = await record("text", t.id, m, run, r, text);
    B.add(row.cost_usd);
    if (["ok", "EMPTY"].includes(row.status)) writeText(outfile(t.id, m, run), text);
    return row;
  };
  await poolMap(jobs, a.workers, work, (row, i) => {
    if (row) print(`[${i + 1}/${jobs.length}] ${fmt(row.task, "3")} r${str(row.run)} ${fmt(head(row.model, 34), "34")} ${fmt(head(row.status, 40), "40")} `
      + `$${fixed(row.cost_usd, 4)} ${str(row.seconds)}s  (spent $${fixed(B.spent, 3)})`);
  });
  print(`\nSpent this session: $${fixed(B.spent, 3)}` + (B.over() ? "  (BUDGET REACHED - re-run to continue)" : ""));
}

async function judgeImage(task: any, imgPath: string): Promise<[any, string]> {
  const bytes = readFileSync(imgPath);
  const b64 = bytes.toString("base64");
  const qs = task.checks.map((c: any, i: number) => `${i + 1}. ${c.q}`).join("\n");
  const prompt = `You are checking a generated image against a design brief.\nBrief: ${task.prompt}\n\n`
    + `Answer each question strictly YES or NO.\n${qs}\n\n`
    + `Output only JSON: {"answers": ["YES" or "NO", ...]} with ${task.checks.length} answers in order.`;
  const mime = mimeOf(bytes);
  const r = await call(JUDGE, [{ type: "text", text: prompt }, { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } }], 2000);
  return [r, replyText(r)];
}

/** Iterate a value as Python's `for x in v` would (lists, strings by character, dict keys). */
function pyIter(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return Array.from(v);
  if (v instanceof Map) return [...v.keys()];
  if (v && typeof v === "object") return Object.keys(v);
  throw new TypeError(`'${typeof v}' object is not iterable`);
}
/** (parse_json(text) or {}).get("answers") or [] */
function judgeAnswers(text: string): any[] {
  const j = parseJson(text);
  if (j === undefined || j === null || !truthyPy(j)) return [];
  if (!(j instanceof Map)) throw new TypeError("'list' object has no attribute 'get'");
  const a = j.get("answers");
  return truthyPy(a) ? pyIter(a) : [];
}
const truthyPy = (v: any) => (v instanceof Map ? v.size > 0 : truthy(v));

async function cmdImages(a: any) {
  const tasks = TASKS.filter((t) => t.kind === "image");
  const rl = runlog();
  const done = new Set(rl.filter((r) => r.kind === "image" && r.status === "ok").map((r) => JSON.stringify([r.task, r.model, val(r.run)])));
  const judged = new Set(rl.filter((r) => r.kind === "judge" && r.status === "ok").map((r) => JSON.stringify([r.task, r.of_model, val(r.run)])));
  const B = new Budget(a.budget);
  for (let run = 1; run <= a.runs; run++) {
    for (const m of IMAGE_MODELS) {
      for (const t of tasks) {
        if (B.over()) { print("BUDGET REACHED"); return; }
        const stem = `${t.id}__${slug(m)}__r${run}`;
        const found = readdirSync(IMGS).find((f) => f.startsWith(stem + ".") && !f.startsWith("."));
        let img = found ? join(IMGS, found) : join(IMGS, stem + ".png");
        if (!done.has(JSON.stringify([t.id, m, run]))) {
          const r = await call(m, t.prompt, 4000, { modalities: ["image", "text"] });
          const msg = or(or(r.choices, [{}])[0]?.message, {});
          const urls = (or(msg.images, []) as any[]).map((i) => { const iu = "image_url" in i ? i.image_url : {}; return "url" in iu ? iu.url : ""; });
          const u0 = urls.find((u: string) => u.startsWith("data:image"));
          const data = u0 === undefined ? null : u0.split(",").slice(1).join(",");
          if (data !== null && data !== undefined) {
            const raw = Buffer.from(data, "base64");
            img = join(IMGS, stem + (({ "image/jpeg": ".jpg", "image/webp": ".webp" } as Record<string, string>)[mimeOf(raw)] ?? ".png"));
            writeFileSync(img, raw);
          }
          const row = await record("image", t.id, m, run, r, truthy(data) ? "image" : "");
          B.add(row.cost_usd);
          print(`image ${t.id} ${m} r${run}: ${row.status} $${fixed(row.cost_usd, 4)} ${str(row.seconds)}s`);
        }
        if (existsSync(img) && !judged.has(JSON.stringify([t.id, m, run]))) {
          const [r, text] = await judgeImage(t, img);
          const ans = judgeAnswers(text);
          const res = ans.map((x) => strip(str(x)).toUpperCase().startsWith("Y")).slice(0, t.checks.length);
          const ok = res.length === t.checks.length;
          const row = await record("judge", t.id, JUDGE, run, r, ok ? text : "",
            { of_model: m, checks: res, score: ok ? div(sum(res), t.checks.length) : null });
          B.add(row.cost_usd);
          print(`  judged: ${repr(res)} $${fixed(row.cost_usd, 4)}`);
        }
      }
    }
  }
  print(`Spent this session: $${fixed(B.spent, 3)}`);
}

async function cmdEnsemble(a: any) {
  const tasks = TASKS.filter((t) => ["DECISION", "REASONING"].includes(t.lane));
  const done = new Set(runlog().filter((r) => r.kind === "chair" && r.status === "ok").map((r) => JSON.stringify([r.task, r.model])));
  const B = new Budget(a.budget);
  for (const [pname, members] of Object.entries(PANELS)) {
    for (const t of tasks) {
      if (done.has(JSON.stringify([t.id, `chair:${pname}`])) || B.over()) continue;
      const answers: string[] = [];
      for (const m of members) {
        const f = outfile(t.id, m, 1);
        if (!existsSync(f)) break;
        const txt = readText(f);
        answers.push(Array.from(txt).slice(-3000).join(""));
      }
      if (answers.length < members.length) { print(`skip ${pname} ${t.id}: run 1 missing for a member`); continue; }
      const prompt = `${t.prompt}\n\nThree analysts answered this independently:\n\n`
        + answers.map((x, i) => `--- Analyst ${i + 1} ---\n${x}`).join("\n\n")
        + "\n\nCheck their work, resolve any disagreement, and give the single best final answer in exactly the required format.";
      const r = await call(CHAIR, prompt);
      const text = replyText(r);
      const row = await record("chair", t.id, `chair:${pname}`, 1, r, text, { chair: CHAIR, panel: members });
      row.model = `chair:${pname}`;
      B.add(row.cost_usd);
      if (["ok", "ID_MISMATCH"].includes(row.status) && strip(text)) writeText(outfile(t.id, `chair:${pname}`, 1), text);
      print(`chair ${pname} ${t.id}: ${row.status} $${fixed(row.cost_usd, 4)}`);
    }
  }
  print(`Spent this session: $${fixed(B.spent, 3)}`);
}

// ---------------------------------------------------------------- report
const tierPass = (scores: Num[]) => scores.length > 0 && val(mean(scores)) >= 0.80 && Math.min(...scores.map(val)) >= 0.50;
const K = (...a: unknown[]) => JSON.stringify(a.map((x) => (typeof x === "string" ? x : val(x))));

/** csv.writer row (QUOTE_MINIMAL, \r\n). */
function csvRow(xs: unknown[]): string {
  return xs.map((x) => {
    const s = x === null || x === undefined ? "" : str(x);
    return /[",\r\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
  }).join(",") + "\r\n";
}

/** Counter(xs).most_common(1)[0] (first-seen wins ties), or undefined. */
function mostCommon<T>(xs: T[]): [T, number] | undefined {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  let best: [T, number] | undefined;
  for (const [k, n] of m) if (!best || n > best[1]) best = [k, n];
  return best;
}

function cmdReport(_a: any) {
  const rows = runlog();
  const tasks = new Map(TASKS.map((t) => [t.id, t]));
  const textRows = rows.filter((r) => r.kind === "text");
  const latest = new Map<string, any>();   // latest row per (task, model, run)
  const keyParts = new Map<string, [string, string, number]>();
  const setLatest = (t: string, m: string, run: unknown, r: any) => { const k = K(t, m, run); latest.set(k, r); keyParts.set(k, [t, m, val(run)]); };
  for (const r of textRows) setLatest(r.task, r.model, r.run, r);
  const S = new Map<string, Num>();
  const sParts = new Map<string, [string, string, number]>();
  const setS = (t: string, m: string, run: unknown, v: Num) => { const k = K(t, m, run); S.set(k, v); sParts.set(k, [t, m, val(run)]); };
  for (const [k, r] of [...latest]) {
    const [tid, m, run] = keyParts.get(k)!;
    if (r.status.startsWith("ERR") || r.status === "ID_MISMATCH") continue;
    const f = outfile(tid, m, run);
    taskMap(tid);
    setS(tid, m, run, r.status === "ok" ? scoreOf(tid, readOr(f)) : F(0));
  }
  for (const r of rows) {
    if (r.kind === "judge" && r.score !== null && r.score !== undefined) {
      setS(r.task, r.of_model, r.run, r.score);
      setLatest(r.task, r.of_model, r.run, { ...r, model: r.of_model });
    }
  }
  for (const r of rows) {
    if (r.kind === "image") {
      const k = K(r.task, r.model, r.run);
      if (latest.has(k)) latest.set(k, { ...latest.get(k), seconds: r.seconds, gen_cost: r.cost_usd });
    }
  }
  const chairRows = rows.filter((r) => r.kind === "chair");
  for (const r of chairRows) {
    const f = outfile(r.task, r.model, 1);
    taskMap(r.task);
    setS(r.task, r.model, 1, scoreOf(r.task, readOr(f)));
  }
  const Sget = (t: string, m: string, run: number) => S.get(K(t, m, run));
  const sKeys = () => [...sParts.values()];

  const lanes = new Map<string, any[]>();
  for (const t of TASKS) { if (!lanes.has(t.lane)) lanes.set(t.lane, []); lanes.get(t.lane)!.push(t); }
  const L: string[] = [`# Use-case bake-off report — ${strftime("%Y-%m-%d %H:%M")}`, "",
    "Synthetic tasks, temperature 0, OpenRouter. Score = checks passed / checks. A tier passes when its mean >= 0.80 and "
    + "no task < 0.50. **pass^k** = passed that tier in every run. Efficient pick = passes every run, then cheapest, then fastest. "
    + "References (ref) run once and are shown for comparison only.", ""];
  const csvRows: unknown[][] = [];
  for (const [lane, lts] of lanes) {
    const ids = lts.map((t) => t.id);
    const tiers = [...new Set(lts.map((t) => val(t.tier)))].sort((x, y) => x - y);
    const models = sortedStr(new Set(sKeys().filter(([tid, m]) => ids.includes(tid) && !m.startsWith("chair:")).map(([, m]) => m)));
    if (!models.length) continue;
    L.push(`## ${lane}`, "", "| Model | Runs | " + tiers.map((x) => `Tier ${x} mean`).join(" | ") + " | "
      + tiers.map((x) => `T${x} pass^k`).join(" | ") + " | $/task | $/1k tasks | Median s | Empty | Errors |",
    "|" + "---|".repeat(6 + 2 * tiers.length));
    const laneStats: [string, boolean, Map<number, Num | null>, Map<number, [boolean | null, number]>, Num, Num, number][] = [];
    for (const m of models) {
      const runs = [...new Set(sKeys().filter(([tid, mm]) => mm === m && ids.includes(tid)).map(([, , run]) => run))].sort((x, y) => x - y);
      const tierMeans = new Map<number, Num | null>(), tierPk = new Map<number, [boolean | null, number]>();
      for (const x of tiers) {
        const tids = lts.filter((t) => val(t.tier) === x).map((t) => t.id);
        const perRun: Num[][] = [];
        for (const run of runs) {
          const sc = tids.map((tid) => Sget(tid, m, run));
          if (sc.some((s) => s === undefined)) continue;
          perRun.push(sc as Num[]);
        }
        tierMeans.set(x, perRun.length ? mean(perRun.map((sc) => mean(sc))) : null);
        tierPk.set(x, perRun.length ? [perRun.every((sc) => tierPass(sc)), perRun.length] : [null, 0]);
      }
      const lr = [...latest.entries()].filter(([k]) => { const p = keyParts.get(k)!; return p[1] === m && ids.includes(p[0]); }).map(([, r]) => r);
      let costs = lr.filter((r) => ["ok", "EMPTY"].includes(r.status)).map((r) => or(r.cost_usd, 0));
      if (lane === "DESIGN") costs = lr.map((r) => ("gen_cost" in r ? r.gen_cost : 0));
      const secs = lr.filter((r) => ["ok", "EMPTY"].includes(r.status)).map((r) => or(r.seconds, 0));
      const empty = lr.filter((r) => r.status === "EMPTY").length;
      const errs = lr.filter((r) => r.status.startsWith("ERR") || r.status === "ID_MISMATCH").length;
      const c: Num = costs.length ? mean(costs) : 0;
      const s_: Num = secs.length ? median(secs) : 0;
      const ref = REFERENCES.includes(m);
      const name = ref ? `${m} (ref)` : m;
      const f2 = (v: Num | null) => (v === null ? "—" : fixed(v, 2));
      const pkf = (p: [boolean | null, number]) => (p[0] === null ? "—" : p[0] ? `✅ ${p[1]}/${p[1]}` : `❌ (${p[1]} runs)`);
      L.push(`| ${name} | ${runs.length} | ` + tiers.map((x) => f2(tierMeans.get(x)!)).join(" | ") + " | "
        + tiers.map((x) => pkf(tierPk.get(x)!)).join(" | ") + ` | $${fixed(c, 5)} | $${fixed(val(c) * 1000, 2)} | ${fixed(s_, 1)} | ${empty} | ${errs} |`);
      laneStats.push([m, ref, tierMeans, tierPk, c, s_, runs.length]);
      for (const x of tiers) csvRows.push([lane, m, x, tierMeans.get(x), tierPk.get(x)![0], tierPk.get(x)![1], c, s_, empty, errs]);
    }
    L.push("");
    for (const x of tiers) {
      const ok = laneStats.filter(([, ref, , pk]) => !ref && pk.get(x)![0]).map(([m, , , , c, s_, n]) => [c, s_, m, n] as [Num, Num, string, number]);
      if (ok.length) {
        const [c, s_, m, n] = ok.reduce((a, b) => (cmp(b, a) < 0 ? b : a));
        const note = n >= 3 ? "" : ` (only ${n} run${n > 1 ? "s" : ""} so far: needs 3 to confirm)`;
        L.push(`- **Tier ${x} efficient pick:** ${m} — $${fixed(val(c) * 1000, 2)} per 1k tasks, median ${fixed(s_, 1)}s${note}`);
      } else {
        const cands = laneStats.filter(([, ref]) => !ref).map(([m, , tm]) => [or(tm.get(x), 0), m] as [Num, string]);
        const best = cands.length ? cands.reduce((a, b) => (cmp(b, a) > 0 ? b : a)) : [0, "-"] as [Num, string];
        L.push(`- **Tier ${x}:** no candidate passes every run (best mean ${fixed(best[0], 2)}, ${best[1]})`);
      }
    }
    L.push("");
  }
  // ensembles
  const ensTasks = TASKS.filter((t) => ["DECISION", "REASONING"].includes(t.lane));
  if (ensTasks.length) {
    L.push("## Ensembles (DECISION + REASONING, run 1)", "",
      "Core = the decision letter / final number is right. Vote = majority of the panel's own run-1 answers (no extra cost). "
      + "Chair = a separate model reads the panel's answers and writes the final one.", "",
      "| Setup | Core correct | Full score | $ per task |", "|---|---|---|---|");
    const coreOk = (t: any, text: string): boolean =>
      t.lane === "DECISION" ? decision(text) === t.core : check((taskMap(t.id).get("checks") as Map<string, PyVal>[])[0]!, text, undefined);
    const costOf = (m: string, tid: string, run = 1): unknown => { const r = latest.get(K(tid, m, run)); return or((r ?? {}).cost_usd, 0); };
    const ensIds = ensTasks.map((t) => t.id);
    const setups: [string, [boolean, Num, Num][]][] = [];
    for (const m of sortedStr(new Set(sKeys().filter(([tid, m, run]) => ensIds.includes(tid) && run === 1 && !m.startsWith("chair:")).map(([, m]) => m)))) {
      const got = ensTasks.map((t) => [coreOk(t, readOr(outfile(t.id, m, 1))), Sget(t.id, m, 1) ?? 0, costOf(m, t.id)] as [boolean, Num, Num]);
      setups.push([`single: ${m}`, got]);
    }
    for (const m of sortedStr(new Set(sKeys().filter(([tid, m, run]) => run === 3 && ensIds.includes(tid) && !m.startsWith("chair:")).map(([, m]) => m)))) {
      const got: [boolean, Num, Num][] = [];
      for (const t of ensTasks) {
        const outs = [1, 2, 3].map((k) => readOr(outfile(t.id, m, k)));
        const vals = outs.map((o) => (t.lane === "DECISION" ? decision(o) : finalAnswer(o)));
        const mc = vals.some((v) => v !== null) ? mostCommon(vals.filter((v) => v !== null))! : [null, 0] as [null, number];
        const [top, n] = mc;
        const pick = n >= 2 ? outs[vals.indexOf(top)]! : "";
        got.push([coreOk(t, pick), scoreOf(t.id, pick), sum([1, 2, 3].map((k) => costOf(m, t.id, k)))]);
      }
      setups.push([`self-consistency x3: ${m}`, got]);
    }
    for (const [pname, members] of Object.entries(PANELS)) {
      const got: [boolean, Num, Num][] = [];
      for (const t of ensTasks) {
        const outs = members.map((m) => readOr(outfile(t.id, m, 1)));
        const vals = outs.map((o) => (t.lane === "DECISION" ? decision(o) : finalAnswer(o)));
        const cnt = mostCommon(vals.filter((v) => v !== null));
        const pick = cnt && cnt[1] >= 2 ? outs[vals.indexOf(cnt[0])]! : "";
        got.push([coreOk(t, pick), scoreOf(t.id, pick), sum(members.map((m) => costOf(m, t.id)))]);
      }
      setups.push([`vote: ${pname} (${members.map((x) => x.split("/")[1]).join(", ")})`, got]);
      const ch = ensTasks.map((t) => [t, [...chairRows].reverse().find((r) => r.task === t.id && r.model === `chair:${pname}`) ?? null] as [any, any]);
      if (ch.every(([, c]) => truthy(c))) {
        const got2: [boolean, Num, Num][] = [];
        ch.forEach(([t, c], i) => {
          const pc = got[i]![2];
          const txt = readOr(outfile(t.id, `chair:${pname}`, 1));
          got2.push([coreOk(t, txt), scoreOf(t.id, txt), sum([pc, or(c.cost_usd, 0)])]);
        });
        setups.push([`panel + chair (${CHAIR.split("/")[1]}): ${pname}`, got2]);
      }
    }
    for (const [name, got] of setups) {
      if (got.length === ensTasks.length) {
        L.push(`| ${name} | ${got.filter((g) => g[0]).length}/${got.length} | ${fixed(mean(got.map((g) => g[1])), 2)} | $${fixed(mean(got.map((g) => g[2])), 5)} |`);
      }
    }
    L.push("");
  }
  const total = sum(rows.map((r) => or(r.cost_usd, 0)));
  L.push(`_Total spend logged: $${fixed(total, 2)} across ${rows.length} calls._`, "");
  writeText(join(RES, "report.md"), L.join("\n"));
  writeFileSync(join(RES, "scores.csv"), csvRow(["lane", "model", "tier", "mean", "pass_all_runs", "runs", "usd_per_task", "median_s", "empty", "errors"])
    + csvRows.map(csvRow).join(""), "utf8");
  print(L.join("\n"));
}

// ---------------------------------------------------------------- selftest
function assert(c: unknown, what: unknown = "") { if (!c) throw new Error("AssertionError: " + (typeof what === "string" ? what : repr(what))); }

function cmdSelftest(_a: any) {
  const by = (id: string) => taskMap(id);
  const good: Record<string, string> = {
    S1: dumps({ results: ["INTERESTED", "UNSUBSCRIBE", "OUT_OF_OFFICE", "REFERRAL", "NOT_INTERESTED", "NOT_NOW", "INTERESTED", "UNSUBSCRIBE"].map((l, i) => ({ id: String(i + 1), label: l })) }),
    X5: '```json\n{"plans":[{"name":"Starter","usd_per_month":49,"contacts_per_month":1000},{"name":"Growth","usd_per_month":99,'
      + '"contacts_per_month":5000},{"name":"Scale","usd_per_month":299,"contacts_per_month":20000},{"name":"Enterprise","usd_per_month":null,"contacts_per_month":null}]}\n```',
    H6: "<think>bayes</think>P = 0.114/0.1492.\nANSWER: 76.4",
    D4: "DECISION: A\nWHY: The team knows PostgreSQL; pgvector keeps it simple.\nRISKS: index size.",
    V2: dumps({ scenes: [{ scene: 1, seconds: 3, on_screen_text: "Free 500-record sample", voiceover: "Try it." },
      { scene: 2, seconds: 4, on_screen_text: "Verified physicians", voiceover: "Verified data." },
      { scene: 3, seconds: 4, on_screen_text: "Matched to your list", voiceover: "Your targets." },
      { scene: 4, seconds: 4, on_screen_text: "Northstar Data northstardata.example", voiceover: "Get yours." }] }),
    R2: '{"employees": 1400, "source_id": "S4", "has_india_office": true, "india_city": "Bangalore"}',
  };
  for (const [tid, ans] of Object.entries(good)) {
    const [s, res] = scoreText(by(tid), ans);
    assert(s === 1.0, [tid, res]);
  }
  assert(scoreText(by("H6"), "ANSWER: 76.0")[0] === 0);
  assert(scoreText(by("D4"), "DECISION: B\nWHY: x\nRISKS: y")[0] < 0.5);
  assert(scoreText(by("S1"), "")[0] === 0);
  assert(sameModel("qwen/qwen3.8-27b", "qwen/qwen3.8-27b-20261001") && !sameModel("z-ai/glm-5.3", "z-ai/glm-5.3-prime"));
  for (const t of TASKS) for (const c of t.checks) assert(["json", "json_len", "rec", "rec_by", "re", "count", "words_max", "num", "fn", "judge"].includes(c.t), c);
  print(`selftest ok: ${TASKS.length} tasks, ${Object.keys(good).length} reference answers score 1.00, wrong answers score low`);
}

// ---------------------------------------------------------------- main
async function main() {
  const a = parseArgs(process.argv.slice(2), {
    positional: { name: "cmd", choices: ["run", "images", "ensemble", "report", "selftest"] },
    opts: { runs: { type: "int", default: 1 }, models: {}, lanes: {}, tasks: {}, budget: { type: "float", default: null }, workers: { type: "int", default: 6 } },
  }, "obench.ts");
  for (const d of [RES, OUTS, IMGS]) mkdirSync(d, { recursive: true });
  if (["run", "images", "ensemble"].includes(a.cmd)) KEY = key();
  const cmds: Record<string, (a: any) => unknown> = { run: cmdRun, images: cmdImages, ensemble: cmdEnsemble, report: cmdReport, selftest: cmdSelftest };
  await cmds[a.cmd]!(a);
}

if (isMain(import.meta.url)) {
  main().catch((e) => { process.stderr.write((e?.stack ?? String(e)) + "\n"); process.exit(1); });
}
