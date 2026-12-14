#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/frontend/febench.py: frontend design benchmark: can a model build our kind of
 *  pages, following our own skills?
 *
 *  npx tsx src/febench.ts run --budget 30      # every model x 6 pages, render + check, then two judges grade
 *  npx tsx src/febench.ts report               # -> results/frontend/scores.json
 *
 *  Rendering still uses BENCH_DIR/frontend/render.js (already JavaScript: puppeteer-core + axe-core from
 *  frontend/node_modules, Chrome at /Applications/Google Chrome.app). Scoring per page:
 *    auto (40%)   renders without script errors and is not blank (gate), no sideways scroll on a phone, no serious/critical
 *                 accessibility violations (axe, WCAG A/AA), brand colours used, no unsafe code, key interaction works
 *    judges (60%) two judges from different labs grade desktop + phone screenshots against an 8-item checklist;
 *                 an item counts 1 if both say met, 0.5 if one does
 *  A page passes at total >= 0.80 and must render. Errors and empty answers are errors, never scores. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BENCH, CHAT_URL, key } from "./lib/env";
import {
  add, appendLine, div, dumps, F, fixed, fmt, jsonl, loads, mean, median, or, readText, round, sortedBy, str, strftime, sum, truthy, val,
  writeText, PyFloat, type Num,
} from "./lib/py";
import { reFindall, reSearch, reSub } from "./lib/pyre";
import { cplen, decode, errStr, head, HTTPError, isMain, now, parseArgs, poolMap, print, sleep, tail, urlopen } from "./lib/runtime";

const HERE = join(BENCH, "frontend");
const ROOT = BENCH;
const OUT = join(ROOT, "results", "frontend");
const PAGES = join(OUT, "pages");
const LOG = join(OUT, "runlog.jsonl"), JLOG = join(OUT, "judgments.jsonl");
let KEY = "";
const PACK = loads(readText(join(HERE, "tasks.json")));
const SKILLS = join(homedir(), ".claude/skills/synced/c4eadc76-ca33-414f-964b-476ce2380985_8e093dc3-b228-4db8-b37f-2bdcf35ac880");

const CURRENT = ["google/gemini-3.5-flash", "deepseek/deepseek-v4.1-flash"];
const MODELS = ["deepseek/deepseek-v4.1-flash", "qwen/qwen3-coder-next", "mistralai/codestral-2508", "qwen/qwen3-coder", "openai/gpt-5.1-codex-mini", "deepseek/deepseek-v4-pro", "minimax/minimax-m4",
  "google/gemini-3.8-flash", "qwen/qwen4-max", "z-ai/glm-5.3-prime", "x-ai/grok-4.7", "moonshotai/kimi-k3.1-pro",
  "google/gemini-3.5-flash", "anthropic/claude-sonnet-5.5", "openai/gpt-5.1-codex-max", "openai/gpt-5.3-codex", "google/gemini-4-neon", "google/gemini-4-carbon",
  "anthropic/claude-opus-5.5", "anthropic/claude-fable-5.2", "openai/gpt-6.2-astra", "openai/gpt-6.2-astra-pro"];  // cheapest first
const JUDGES = ["anthropic/claude-sonnet-5.5", "openai/gpt-6.2-sol"];
const PASS_AT = 0.80;

function skill(name: string, ...refs: string[]): string {
  const d = join(SKILLS, name);
  let txt = readText(join(d, "SKILL.md"));
  for (const r of refs) { const f = join(d, r); if (existsSync(f)) txt += `\n\n--- ${r} ---\n` + readText(f); }
  return txt;
}

// read when the program starts, for every command (as febench.py does at import)
let FRONTEND = "", BRANDS: Record<string, string> = {};
function loadSkills() {
  FRONTEND = skill("frontend-design");
  BRANDS = { lakeb2b: skill("lakeb2b-brand-guidelines", "references/colors.md"), champions: skill("champions-group-brand") };
}

function systemPrompt(t: any): string {
  let f = "Return ONE complete, self-contained HTML file in a single ```html code block and nothing after it. "
    + "Start the file with an HTML comment holding a short DESIGN.md (at most 30 lines) as the skill asks. "
    + "All CSS and JavaScript inline. You may load Google Fonts. No external images: use CSS or inline SVG. "
    + "Do not send data anywhere.";
  if (t.stack === "react") {
    f += "\nThis screen is React. Include exactly these tags in <head>:\n" + PACK.react_tags
      + "\nWrite the components in one <script type=\"text/babel\"> and render into <div id=\"root\"></div> with ReactDOM.createRoot.";
  }
  if (!(t.brand in BRANDS)) throw new Error(`KeyError: '${t.brand}'`);
  return `You are a senior frontend engineer at Champions Group. Follow the skills below exactly.\n\n=== SKILL: frontend-design ===\n${FRONTEND}`
    + `\n\n=== SKILL: brand ===\n${BRANDS[t.brand]}\n\n=== OUTPUT FORMAT ===\n${f}`;
}

async function post(body: unknown, timeout = 600): Promise<[any, Num, string | null]> {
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
    await sleep(4 * (attempt + 1));
  }
  return [null, 0, err];
}

class Budget {
  spent: Num = F(0);
  constructor(public cap: Num) {}
  ok(est: number) { return val(this.spent) + est <= val(this.cap); }
  add(c: unknown) { this.spent = add(this.spent, or(c, 0)); }
}

const rows = (p: string): any[] => jsonl(p);
const append = (p: string, r: unknown) => appendLine(p, dumps(r));
const pdir = (model: string, tid: string) => join(PAGES, reSub("[^\\w.-]", "_", model), tid);

export function extract(text: string): string {
  const m = reFindall("```(?:html)?\\s*\\n(.*?)```", text, { s: true }).map((x) => x[1]!);
  const code = m.length ? m.reduce((a, b) => (cplen(b) > cplen(a) ? b : a)) : text;
  return code.includes("<") && reSearch("<(html|body|div|!doctype)", code, { i: true }) ? code : "";
}

/** subprocess.run([...], capture_output=True, text=True, timeout=180, cwd=HERE) -> stderr */
function runRender(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("node", args, { cwd: HERE, stdio: ["ignore", "pipe", "pipe"] });
    let errOut = "";
    p.stdout.on("data", () => {});
    p.stderr.on("data", (c) => { errOut += c.toString(); });
    const timer = setTimeout(() => { p.kill("SIGKILL"); reject(new Error(`Command '${JSON.stringify(["node", ...args])}' timed out after 180 seconds`)); }, 180000);
    p.on("close", () => { clearTimeout(timer); resolve(errOut); });
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

async function build(model: string, t: any, budget: Budget) {
  if (!budget.ok(["astra", "fable"].some((k) => model.includes(k)) ? 1.2 : 0.5)) { print(`  cap reached, skip ${model} ${t.id}`); return; }
  const body: any = { model, max_tokens: 48000, reasoning: { max_tokens: 16000 }, usage: { include: true },
    messages: [{ role: "system", content: systemPrompt(t) }, { role: "user", content: t.brief }] };
  let [r, secs, err] = await post(body);
  if (!truthy(r) && err && reSearch("max_tokens|maximum|too large|exceed", err, { i: true })) {   // model allows less output: retry at 32k
    body.max_tokens = 32000;
    [r, secs, err] = await post(body);
  }
  const u = or(or(r, {}).usage, {});
  const ch0 = () => or(or(r, {}).choices, [{}])[0];
  const msg = () => { const c = ch0(); return "message" in c ? c.message : {}; };
  const text: string = truthy(r) ? or(msg().content, "") : "";
  const cost = or(u.cost, 0);
  budget.add(cost);
  const finish = truthy(r) ? or(ch0().finish_reason, "") : "";
  const code = !text.includes("```") || reSearch("```(?:html)?\\s*\\n.*?```", text, { s: true }) ? extract(text) : "";
  const answered = or(or(r, {}).model, "");
  let status = err && !text ? "error" : finish === "length" || (text.includes("```") && !code) ? "truncated" : !code ? "empty" : "ok";
  if (answered && !answered.startsWith(model.split(":")[0])) status = "id_mismatch";
  const d = pdir(model, t.id); mkdirSync(d, { recursive: true });
  if (code) writeText(join(d, "page.html"), code);
  let checks: any = null;
  if (status === "ok") {
    const probe = "probe" in t ? t.probe : "";
    const stderr = await runRender([join(HERE, "render.js"), join(d, "page.html"), d, probe, t.brand]);
    checks = existsSync(join(d, "checks.json")) ? loads(readText(join(d, "checks.json"))) : { render_error: tail(stderr, 300) };
  }
  append(LOG, {
    time: strftime("%Y-%m-%d %H:%M:%S"), model, task: t.id, status, error: err, cost, secs: round(secs, 1), answered,
    provider: or(r, {}).provider ?? null, in: u.prompt_tokens ?? null, out: u.completion_tokens ?? null, bytes: cplen(code), finish,
    text_chars: cplen(text), reasoning: or(u.completion_tokens_details, {}).reasoning_tokens ?? null,
  });
  const ck = !truthy(checks) ? "" : dumps(Object.fromEntries(["blank", "phone_overflow", "axe_serious"].map((k) => [k, checks[k] ?? null])));
  print(`  ${fmt(model, "34s")} ${t.id} ${fmt(status, "5s")} $${fixed(cost, 4)} ${fmt(secs, "5.1f")}s ${cplen(code)}B ${ck}`);
}

const JUDGE_PROMPT = (brief: string, items: string) => `You are a strict senior product designer reviewing a page a developer built from this brief.
You see screenshots: DESKTOP (1440px wide), PHONE (390px wide), and for some pages a third one taken after an interaction. Judge only what is visible.

BRIEF:
${brief}

CHECKLIST:
${items}

Reply with JSON only: {"items": [true/false for each checklist item, in order], "note": "one sentence on the biggest weakness"}`;

const img = (p: string) => ({ type: "image_url", image_url: { url: "data:image/jpeg;base64," + readFileSync(p).toString("base64") } });

/** str(e) of the exception Python would raise in judge()'s try block. */
async function judge(model: string, t: any, jm: string, budget: Budget) {
  const d = pdir(model, t.id);
  if (!existsSync(join(d, "desk.jpg")) || !budget.ok(0.08)) return;
  const prompt = JUDGE_PROMPT(t.brief, t.checklist.map((x: string, i: number) => `${i + 1}. ${x}`).join("\n"));
  const content: any[] = [{ type: "text", text: prompt }, { type: "text", text: "DESKTOP:" }, img(join(d, "desk.jpg")), { type: "text", text: "PHONE:" }, img(join(d, "phone.jpg"))];
  if (existsSync(join(d, "after.jpg"))) {
    const what = ({ form: "after clicking Submit with the form left EMPTY", accordion: "after opening the first FAQ question" } as Record<string, string>)[t.probe] ?? "after clicking the main action button";
    content.push({ type: "text", text: `DESKTOP, ${what}:` }, img(join(d, "after.jpg")));
  }
  let [r, , err] = await post({ model: jm, max_tokens: 4000, temperature: 0, usage: { include: true },
    response_format: { type: "json_object" }, messages: [{ role: "user", content }] });
  const cost = or(or(or(r, {}).usage, {}).cost, 0);
  budget.add(cost);
  let out: any = null;
  try {
    if (r === null || r === undefined) throw new Error("'NoneType' object is not subscriptable");
    if (!("choices" in r)) throw new Error("'choices'");
    const txt = r.choices[0].message.content;
    if (typeof txt !== "string") throw new Error("expected string or bytes-like object, got 'NoneType'");
    const m = reSearch("\\{.*\\}", txt, { s: true });
    if (!m) throw new Error("'NoneType' object has no attribute 'group'");
    out = loads(m[0]);
    if (!("items" in out)) throw new Error("'items'");
    const len = Array.isArray(out.items) || typeof out.items === "string" ? cplenAny(out.items) : out.items && typeof out.items === "object" && !(out.items instanceof PyFloat) ? Object.keys(out.items).length : NaN;
    if (Number.isNaN(len)) throw new Error(`object of type '${typeof out.items}' has no len()`);
    if (len !== t.checklist.length) throw new Error("");
  } catch (e) {
    err = err || `bad judge reply: ${e instanceof Error ? e.message : String(e)}`;
    out = null;
  }
  const iter = (v: any) => (Array.isArray(v) ? v : typeof v === "string" ? Array.from(v) : Object.keys(v));
  append(JLOG, {
    time: strftime("%Y-%m-%d %H:%M:%S"), model, task: t.id, judge: jm, ok: out !== null,
    items: truthy(out) ? iter(out.items).map(truthy) : null, note: truthy(out) ? out.note ?? null : null, error: err, cost,
  });
}
const cplenAny = (v: any) => (typeof v === "string" ? cplen(v) : v.length);

const probeOk = (p: any) => ("ok" in p ? p.ok : true);
export function autoScore(c: any, probe: unknown): [Num, any] {
  if (!truthy(c) || truthy(c.render_error) || truthy(c.blank) || truthy(c.page_errors)) return [F(0), { renders: false }];
  const axe = "axe_serious" in c ? c.axe_serious : 9;
  if (axe === null || typeof axe === "string") throw new TypeError("'<=' not supported between instances of 'NoneType' and 'int'");
  const parts: Record<string, unknown> = {
    renders: true,
    phone_fits: val(or(c.phone_overflow, 0)) <= 4,
    accessible: val(axe) === 0 ? F(1) : val(axe) <= 2 ? F(0.5) : F(0),
    brand: truthy(c.brand_ok),
    safe: !truthy(c.unsafe),
    interaction: truthy(probe) ? truthy(probeOk(or(c.probe, {}))) : true,
  };
  const vals = Object.entries(parts).filter(([k]) => k !== "renders").map(([, v]) => F(val(v)));
  return [round(div(sum(vals), vals.length), 3), parts];
}

function report() {
  const runs = new Map<string, any>(), runModels: string[] = [];
  for (const r of rows(LOG)) { const k = JSON.stringify([r.model, r.task]); if (!runs.has(k)) runModels.push(r.model); runs.set(k, r); }
  const grades = new Map<string, Record<string, any>>();
  for (const g of rows(JLOG)) {
    if (truthy(g.ok)) { const k = JSON.stringify([g.model, g.task]); if (!grades.has(k)) grades.set(k, {}); grades.get(k)![g.judge] = g; }
  }
  const T: [string, any][] = PACK.tasks.map((t: any) => [t.id, t]);
  const out: any[] = [];
  for (const m of [...new Set(runModels)]) {
    const per: any[] = [];
    for (const [tid, t] of T) {
      const r = runs.get(JSON.stringify([m, tid]));
      if (!truthy(r)) { per.push({ task: tid, status: "not run" }); continue; }
      if (r.status !== "ok") { per.push({ task: tid, status: r.status, error: r.error ?? null }); continue; }
      const d = pdir(m, tid);
      const c = existsSync(join(d, "checks.json")) ? loads(readText(join(d, "checks.json"))) : null;
      const [a, parts] = autoScore(c, t.probe ?? null);
      const g = Object.values(grades.get(JSON.stringify([m, tid])) ?? {});
      const items: Num[] = g.length ? t.checklist.map((_: unknown, i: number) => div(sum(g.map((j) => j.items[i])), g.length)) : [];
      const chk = items.length ? div(sum(items), items.length) : null;
      const total = chk !== null && parts.renders ? round(F(0.6 * val(chk) + 0.4 * val(a)), 3) : !parts.renders ? F(0) : null;
      const cc = or(c, {});
      per.push({
        task: tid, status: chk !== null ? "graded" : "ungraded", score: total, checklist: chk !== null ? round(chk, 3) : null,
        auto: a, parts, passed: total !== null && val(total) >= PASS_AT && truthy(parts.renders),
        missed: t.checklist.filter((_: unknown, i: number) => val(items[i]) < 1), notes: g.map((j) => j.note ?? null),
        probe: cc.probe ?? null, axe_serious: cc.axe_serious ?? null, overflow: cc.phone_overflow ?? null,
        page_errors: cc.page_errors ?? null, cost: r.cost ?? null, secs: r.secs ?? null,
      });
    }
    const sc = per.filter((p) => p.score !== null && p.score !== undefined).map((p) => p.score);
    const costs = per.filter((p) => truthy(p.cost)).map((p) => p.cost);
    const secs = per.filter((p) => truthy(p.secs)).map((p) => p.secs);
    out.push({
      model: m, current: CURRENT.includes(m), tasks: T.length, passed: per.filter((p) => truthy(p.passed)).length,
      score: sc.length ? round(mean(sc), 3) : null, graded: per.filter((p) => p.status === "graded").length,
      usd_per_page: costs.length ? round(mean(costs), 4) : null,
      median_s: secs.length ? round(median(secs), 1) : null, per_task: per,
    });
  }
  const sortedOut = sortedBy(out, (x) => [-x.passed, -val(or(x.score, 0)), or(x.usd_per_page, 9)]);
  const spent = add(sum(rows(LOG).map((r) => or(r.cost, 0))), sum(rows(JLOG).map((g) => or(g.cost, 0))));
  const res = {
    at: strftime("%Y-%m-%d %H:%M:%S"), pass_at: PASS_AT, judges: JUDGES, spent: round(spent, 2),
    tasks: PACK.tasks.map((t: any) => ({ id: t.id, title: t.title, site: t.site, stack: t.stack })), note: PACK.note, models: sortedOut,
  };
  writeText(join(OUT, "scores.json"), dumps(res, { indent: 1 }));
  for (const m of sortedOut) print(`${fmt(m.model, "34s")} ${m.passed}/${m.tasks}  score ${str(m.score)}  $${str(m.usd_per_page)}/page`);
  print(`spent $${fixed(spent, 2)}`);
}

async function main() {
  const a = parseArgs(process.argv.slice(2), {
    positional: { name: "cmd", choices: ["run", "report", "smoke"] },
    opts: { budget: { type: "float", default: 30 }, models: { default: "" }, tasks: { default: "" }, workers: { type: "int", default: 6 } },
  }, "febench.ts");
  KEY = key();      // febench.py reads the key and the skills at import, for every command
  loadSkills();
  mkdirSync(OUT, { recursive: true });
  if (a.cmd === "report") return report();
  const models = MODELS.filter((m) => !a.models || a.models.split(",").some((s: string) => m.includes(s)));
  const tasks = PACK.tasks.filter((t: any) => !a.tasks || a.tasks.split(",").includes(t.id));
  const done = new Set(rows(LOG).filter((r) => r.status === "ok").map((r) => JSON.stringify([r.model, r.task])));
  const budget = new Budget(a.budget);
  budget.spent = F(0);
  const jobs: [string, any][] = [];
  for (const m of models) for (const t of tasks) if (!done.has(JSON.stringify([m, t.id]))) jobs.push([m, t]);
  print(`building ${jobs.length} pages, cap $${str(a.budget)}`);
  await poolMap(jobs, a.workers, ([m, t]) => build(m, t, budget));
  const judged = new Set(rows(JLOG).filter((g) => truthy(g.ok)).map((g) => JSON.stringify([g.model, g.task, g.judge])));
  const jj: [string, any, string][] = [];
  for (const m of models) for (const t of tasks) for (const jm of JUDGES) {
    if (!judged.has(JSON.stringify([m, t.id, jm])) && existsSync(join(pdir(m, t.id), "desk.jpg"))) jj.push([m, t, jm]);
  }
  print(`judging ${jj.length} pages x judges, spent so far $${fixed(budget.spent, 2)}`);
  await poolMap(jj, a.workers, ([m, t, jm]) => judge(m, t, jm, budget));
  print(`done, spent $${fixed(budget.spent, 2)}`);
  report();
}

if (isMain(import.meta.url)) main().catch((e) => { process.stderr.write((e?.stack ?? String(e)) + "\n"); process.exit(1); });
