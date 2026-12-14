#!/usr/bin/env -S npx tsx
/** TypeScript port of ~/llm-benchmark/jev/jev_bench.py: Jev decision benchmark: Jev vs a simple rule vs ordinary
 *  LLMs on the same fixed-choice decisions.
 *
 *  npx tsx src/build_jev_pack.ts          # questions.json / goldens.json / policy.json (kept separate)
 *  npx tsx src/jev_bench.ts run --budget 1
 *  npx tsx src/jev_bench.ts report        # -> results/jev/summary.json + report.md
 *
 *  Each record is asked once per method per option order ("original" and "shuffled"). Models never see the
 *  answer key. Metrics are computed here in code: per-class counts, high-confidence errors, review load under
 *  policy.json, agreement across option orders, measured cost and latency. */
import { mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BENCH, CHAT_URL, DECISIONS_URL, keysIn, key as envKey } from "./lib/env";
import {
  appendLine, cmpCp, div, dumps, eq, F, fixed, fmt, JSONDecodeError, jsonl, loads, median, or, pyRound, readText, round, round0, sortedStr, str,
  splitWs, strftime, strip, sum, toFloat, truthy, val, writeText, type Num,
} from "./lib/py";
import { PyRandom } from "./lib/pyrandom";
import { reSearch, reSub } from "./lib/pyre";
import { decode, errStr, head, HTTPError, isMain, now, parseArgs, poolMap, print, sleep, urlopenJson } from "./lib/runtime";

const HERE = join(BENCH, "jev");
const ROOT = BENCH;
const OUT = join(ROOT, "results", "jev");
const LOG = join(OUT, "runlog.jsonl");
const PACK = loads(readText(join(HERE, "questions.json")));
const GOLD = loads(readText(join(HERE, "goldens.json")));
const POLICY = loads(readText(join(HERE, "policy.json")));
const JEV = "typesafe/jev-1.14";
// The rest of OpenRouter's decision-model leaderboard (openrouter.ai/rankings/decisions, week of 30 Nov 2026).
// Same Decisions API and same questions as Jev, so they are compared like for like.
const DECISION_MODELS = ["typesafe/jev-1.13", "perplexity/pplx-decider-v1.2", "perplexity/pplx-decider-v1.3:free",
  "liquid/d1-ultra", "liquid/d1.2", "google/gemini-decision-1", "openai/gpt-6-luna-decisions",
  "microsoft/microsoft-decision-1.1", "liquid/d1.3-ultra",
  // 8 Dec 2026: the rest of the decisions page that the API serves (for the data team)
  "baseten/mammoth-1", "cloudflare/clef", "cloudflare/clef-flash", "cloudflare/clef-omni",
  "nace-ai/drex-max", "nace-ai/drex-v2.0", "nace-ai/drex-v1.5", "liquid/d1.2-ultra",
  "microsoft/microsoft-decision-1", "perplexity/pplx-decider-flash-v1.3:free",
  "perplexity/pplx-decider-flash-v1.2", "baseten/joey-1", "baseten/bison-1", "baseten/elephant-1",
  "heygen/heygen-decision-1", "scaledown/classify-1", "respan/span-02", "respan/span-01-lite"];
// ordinary chat models answering the same questions; GPT models stand in for the ChatGPT the data team uses today
const LLMS = ["anthropic/claude-haiku-5.5", "z-ai/glm-5.3-flash", "openai/gpt-4o-mini", "openai/gpt-6.1-sol", "liquid/lfm-2.5-24b-a2b"];
export const METHODS = ["rule", "jev", ...DECISION_MODELS.map((m) => `dm:${m}`), ...LLMS.map((m) => `llm:${m}`)];
const ORDERS = ["original", "shuffled"];
let KEY = "";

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

/** The question with its options in the original or a seeded shuffled order. */
export function ordered(recId: string, order: string, qdef: any): any {
  const q = loads(dumps(qdef));
  if (order === "shuffled" && truthy(q.criteria)) {
    const items = Object.entries(q.criteria);
    new PyRandom(recId + "|" + order).shuffle(items);
    q.criteria = Object.fromEntries(items);
  }
  return q;
}

// ------------------------------------------------------------------ methods
async function askJev(rec: any, order: string, model = JEV): Promise<any> {
  const qs = Object.fromEntries(rec.questions.map((qid: string) => [qid, ordered(rec.id, order, PACK.questions[qid])]));
  let [r, secs, err] = await post(DECISIONS_URL, { model, state: rec.state, questions: qs });
  if (err && err.includes("state must be a string")) {   // some providers only take text input: send the same record as JSON text
    [r, secs, err] = await post(DECISIONS_URL, { model, state: dumps(rec.state, { ensureAscii: false }), questions: qs });
  }
  if (err) return { error: err, seconds: secs };
  const out: any = {};
  for (const qid of rec.questions) {
    const a = or(or(r.answers, {})[qid], {});
    if (a.type === "choice") out[qid] = { answer: a.choice ?? null, confidence: a.confidence ?? null, probabilities: a.probabilities ?? null };
    else if (a.type === "noul") {
      const p = toFloat(a.noul);
      const pv = val(p), q1 = F(1 - pv);
      out[qid] = { answer: pv >= 0.5, confidence: "confidence" in a ? a.confidence : (val(q1) > pv ? q1 : p), p_true: p };
    } else out[qid] = { answer: null, refused: true };
  }
  const u = or(r.usage, {});
  return { answers: out, answered: r.model ?? null, cost: u.cost ?? null, in_tokens: u.input_tokens ?? null, out_tokens: u.output_tokens ?? null, seconds: secs };
}

async function askLlm(model: string, rec: any, order: string): Promise<any> {
  const lines: string[] = [];
  for (const qid of rec.questions) {
    const q = ordered(rec.id, order, PACK.questions[qid]);
    if (q.type === "noul") lines.push(`"${qid}": ${q.instructions} Answer true or false.`);
    else {
      const opts = Object.entries(q.criteria).map(([k, v]) => `${k} = ${str(v)}`).join("; ");
      lines.push(`"${qid}": ${q.instructions} Options: ${opts}. Answer with one option key exactly.`);
    }
  }
  const prompt = `State:\n${dumps(rec.state, { ensureAscii: false })}\n\nQuestions:\n` + lines.join("\n")
    + "\n\nOutput only a JSON object mapping each question id to its answer.";
  const [r, secs, err] = await post(CHAT_URL, { model, temperature: 0, max_tokens: 3000, usage: { include: true }, messages: [{ role: "user", content: prompt }] });
  if (err) return { error: err, seconds: secs };
  const text = or(or(or(r.choices, [{}])[0]?.message, {}).content, "");
  const m = reSearch("\\{.*\\}", text, { s: true });
  let j: any;
  try { j = m ? loads(m[0], false) : {}; } catch (e) { if (!(e instanceof JSONDecodeError)) throw e; j = {}; }
  const out: any = {};
  for (const qid of rec.questions) {
    let v = qid in j ? j[qid] : null;
    if (PACK.questions[qid].type === "noul") {
      v = typeof v !== "boolean" ? ({ true: true, false: false, yes: true, no: false } as Record<string, boolean>)[strip(str(v)).toLowerCase()] ?? null : v;
    }
    out[qid] = { answer: v, confidence: null };
  }
  const u = or(r.usage, {});
  return { answers: out, answered: r.model ?? null, cost: u.cost ?? null, in_tokens: u.prompt_tokens ?? null, out_tokens: u.completion_tokens ?? null, seconds: secs };
}

const has = (p: string, t: string) => reSearch(p, t) !== null;

/** Deterministic baselines, only where a simple rule is a fair first attempt. */
export function rule(rec: any, _order: string): any {
  const s = rec.state, out: any = {};
  for (const qid of rec.questions) {
    let a: unknown = null;
    if (qid === "reply_intent") {
      const t = s.reply.toLowerCase();
      a = has("unsubscribe|remove me|stop emailing", t) ? "UNSUBSCRIBE"
        : has("out of (the )?office", t) ? "OUT_OF_OFFICE"
          : has("right person|@", t) ? "REFERRAL"
            : has("check back|later|budget freeze|\\bq[1-4]\\b", t) ? "NOT_NOW"
              : has("not for us|signed|no need", t) ? "NOT_INTERESTED"
                : has("pricing|chat|book|times|works\\?|call", t) ? "INTERESTED" : "REVIEW";
    } else if (qid === "credential") {
      const t = s.listing;
      a = has("\\bPA(-C)?\\b", t) ? "PA" : has("\\b(F|PMH)?NP(-BC)?\\b", t) ? "NP" : has("\\bD\\.?O\\.?\\b", t) ? "DO" : has("\\bMD\\b", t) ? "MD" : null;
    } else if (qid === "title_seniority") {
      const t = s.job_title.toLowerCase();
      a = has("\\bchief\\b|\\bc[efortsi]o\\b|ciso|co-founder", t) ? "C-Level"
        : has("\\b(s|a)?vp\\b|vice president", t) ? "VP"
          : has("\\bdir\\b|director|head of", t) ? "Director"
            : has("manager|\\bmgr\\b|lead\\b|supervisor|controller", t) ? "Manager" : "Individual Contributor";
    } else if (qid === "same_person") {
      const parts = (x: string): [string, string, string] => {
        const f = x.split("|").map(strip);
        const email = f.length > 3 ? f[3]!.toLowerCase() : "";
        const phone = f.length > 4 ? Array.from(reSub("\\D", "", f[4]!)).slice(-10).join("") : "";
        const w = splitWs(f[0]!);
        const last = w.length ? w.at(-1)!.toLowerCase() : "";
        return [email, phone, last];
      };
      const [ea, pa, la] = parts(s.record_a), [eb, pb, lb] = parts(s.record_b);
      a = !!(ea && ea === eb) || !!(pa && pa === pb && la === lb);
    }
    if (a !== null) out[qid] = { answer: a, confidence: null };
  }
  return Object.keys(out).length ? { answers: out, answered: "rule", cost: 0, seconds: F(0) } : null;
}

// ------------------------------------------------------------------ run
const runlog = (): any[] => jsonl(LOG);

async function cmdRun(a: any) {
  KEY = a.key_file ? (keysIn(readFileSync(a.key_file.replace(/^~(?=\/|$)/, homedir()), "utf8"))[0] ?? die("IndexError: list index out of range")) : envKey();
  mkdirSync(OUT, { recursive: true });
  const done = new Set(runlog().filter((r) => !truthy(r.error)).map((r) => JSON.stringify([r.method, r.order, r.record])));
  const methods = METHODS.filter((m) => !a.methods || a.methods.split(",").some((x: string) => m.includes(x)));
  const jobs: [string, string, any][] = [];
  for (const m of methods) for (const o of ORDERS) for (const rec of PACK.records) if (!done.has(JSON.stringify([m, o, rec.id]))) jobs.push([m, o, rec]);
  let spent: Num = F(0);
  print(`${jobs.length} requests to make; budget $${str(a.budget)}`);
  const work = async ([m, o, rec]: [string, string, any]) => {
    if (m !== "rule" && val(spent) >= val(a.budget)) return null;
    const res = m === "rule" ? rule(rec, o) : m === "jev" ? await askJev(rec, o) : m.startsWith("dm:") ? await askJev(rec, o, m.slice(3)) : await askLlm(m.slice(4), rec, o);
    if (res === null) return null;
    const row = { method: m, order: o, record: rec.id, family: rec.family, ...res, time: strftime("%H:%M:%S") };
    spent = sum([spent, or(res.cost, 0)]);
    appendLine(LOG, dumps(row));
    return row;
  };
  await poolMap(jobs, a.workers, work, (row: any, i) => {
    const n = i + 1;
    if (row && (n % 25 === 0 || truthy(row.error))) {
      print(`[${n}/${jobs.length}] ${fmt(head(row.method, 30), "30")} ${fmt(row.order, "8")} ${fmt(row.record, "12")} `
        + `${head("error" in row ? row.error : "ok", 60)}  spent $${fixed(spent, 4)}`);
    }
  });
  print(`Spent: $${fixed(spent, 4)}`);
}
function die(m: string): never { throw new Error(m); }

// ------------------------------------------------------------------ report
function tier(conf: unknown): string {
  for (const t of POLICY.tiers) if (conf !== null && conf !== undefined && val(conf) >= val(t.min_confidence)) return t.name;
  return "review (low)";
}

function pct(x: unknown[], q: number): unknown {
  const s = [...x].sort((a, b) => val(a) - val(b));
  return s.length ? s[Math.min(s.length - 1, Math.trunc(round0(q * (s.length - 1))))] : null;
}

function cmdReport(_a: any) {
  const gold = new Map<string, unknown>(GOLD.map((g: any) => [JSON.stringify([g.record, g.question]), g.label]));
  const famOf = new Map<string, string>(PACK.records.map((r: any) => [r.id, r.family]));
  const latest = new Map<string, any>(), keys = new Map<string, [string, string, string]>();
  const all = runlog();
  for (const r of all) if (!truthy(r.error)) { const k = JSON.stringify([r.method, r.order, r.record]); latest.set(k, r); keys.set(k, [r.method, r.order, r.record]); }
  const errors = new Map<string, number>();
  for (const r of all) if (truthy(r.error)) errors.set(r.method, (errors.get(r.method) ?? 0) + 1);
  const methods = METHODS.filter((m) => [...keys.values()].some((k) => k[0] === m));
  const summary: any = {
    methods: [], families: sortedStr(new Set(famOf.values())),
    labels_note: "Synthetic records labelled by one person; not yet independently reviewed. Treat as a smoke test.",
    policy_note: POLICY.note,
  };
  for (const m of methods) {
    const dec: any[] = [];   // one row per decision
    for (const [k, r] of latest) {
      const [mm, o, rid] = keys.get(k)!;
      if (mm !== m) continue;
      for (const [qid, ans] of Object.entries(or(r.answers, {})) as [string, any][]) {
        const gk = JSON.stringify([rid, qid]);
        if (!gold.has(gk) || gold.get(gk) === null) continue;
        const g = gold.get(gk);
        if (!famOf.has(rid)) throw new Error(`KeyError: '${rid}'`);
        dec.push({ order: o, record: rid, q: qid, family: famOf.get(rid), gold: g, pred: ans.answer ?? null, conf: ans.confidence ?? null, ok: eq(ans.answer ?? null, g) });
      }
    }
    if (!dec.length) continue;
    const reqs = [...latest].filter(([k]) => keys.get(k)![0] === m).map(([, r]) => r);
    const nDec = dec.length;
    const fam: Record<string, any> = {};
    for (const f of summary.families) {
      const d = dec.filter((x) => x.family === f);
      if (d.length) fam[f] = { correct: d.filter((x) => x.ok).length, total: d.length };
    }
    const perClass = new Map<string, [number, number]>();
    for (const x of dec) {
      const k = `${x.q}=${str(x.gold)}`;
      if (!perClass.has(k)) perClass.set(k, [0, 0]);
      perClass.get(k)![1] += 1;
      perClass.get(k)![0] += Number(x.ok);
    }
    // agreement across option orders
    const by = new Map<string, Record<string, unknown>>();
    for (const x of dec) { const k = JSON.stringify([x.record, x.q]); if (!by.has(k)) by.set(k, {}); by.get(k)![x.order] = x.pred; }
    const pairs = [...by.values()].filter((v) => Object.keys(v).length === 2);
    const agree = pairs.filter((v) => eq(v.original, v.shuffled)).length;
    const costSum = sum(reqs.map((r) => or(r.cost, 0)));
    const row: any = {
      method: m, decisions: nDec, correct: dec.filter((x) => x.ok).length, families: fam,
      per_class: Object.fromEntries([...perClass].sort((a, b) => cmpCp(a[0], b[0])).map(([k, v]) => [k, { correct: v[0], total: v[1] }])),
      order_agreement: { same: agree, pairs: pairs.length },
      requests: reqs.length, errors: errors.get(m) ?? 0,
      cost_usd: round(costSum, 6),
      cost_per_decision: nDec ? div(costSum, nDec) : null,
      median_s: reqs.length ? median(reqs.map((r) => r.seconds)) : null,
      p95_s: pct(reqs.map((r) => r.seconds), 0.95),
      missing: dec.filter((x) => x.pred === null).length,
    };
    if (dec.some((x) => x.conf !== null)) {   // confidence-based policy (Jev)
      const always = POLICY.always_review_labels;
      for (const x of dec) x.tier = ((x.q in always ? always[x.q] : []) as unknown[]).some((l) => eq(x.pred, l)) ? "review" : tier(x.conf);
      const auto = dec.filter((x) => x.tier === "auto-suggest");
      row.policy = {
        auto: { correct: auto.filter((x) => x.ok).length, total: auto.length },
        review: dec.filter((x) => x.tier !== "auto-suggest").length,
        high_conf_errors: dec.filter((x) => !x.ok && x.conf !== null && val(x.conf) >= 0.9)
          .map((x) => ({ record: x.record, question: x.q, gold: x.gold, pred: x.pred, confidence: round(x.conf, 3), order: x.order })),
      };
    }
    row.wrong = dec.filter((x) => !x.ok).map((x) => ({ record: x.record, question: x.q, gold: x.gold, pred: x.pred,
      conf: x.conf === null ? null : round(x.conf, 3), order: x.order })).slice(0, 60);
    summary.methods.push(row);
  }
  summary.at = strftime("%Y-%m-%d %H:%M");
  writeText(join(OUT, "summary.json"), dumps(summary, { indent: 1 }));
  const L: string[] = [`# Jev decision benchmark — ${summary.at}`, "", summary.labels_note, summary.policy_note, "",
    "| Method | Correct / decisions | Same answer when options shuffled | Missing | $ per decision | Median s | p95 s |",
    "|---|---|---|---|---|---|---|"];
  for (const r of summary.methods) {
    const oa = r.order_agreement;
    L.push(`| ${r.method} | ${r.correct}/${r.decisions} | ${oa.same}/${oa.pairs} | ${r.missing} | `
      + `$${fixed(or(r.cost_per_decision, 0), 6)} | ${str(r.median_s)} | ${str(r.p95_s)} |`);
  }
  L.push("", "## By decision family (correct / total)", "", "| Family | " + summary.methods.map((r: any) => r.method).join(" | ") + " |",
    "|---|" + "---|".repeat(summary.methods.length));
  for (const f of summary.families) {
    L.push(`| ${f} | ` + summary.methods.map((r: any) => (f in r.families ? `${r.families[f].correct}/${r.families[f].total}` : "—")).join(" | ") + " |");
  }
  for (const r of summary.methods) {
    if ("policy" in r) {
      const p = r.policy;
      L.push("", `## Review policy for ${r.method}`, "",
        `- Auto-suggest tier (confidence ≥ 0.90): ${p.auto.correct}/${p.auto.total} correct`,
        `- Sent to review: ${p.review} of ${r.decisions} decisions`,
        `- High-confidence errors (wrong at ≥ 0.90): ${p.high_conf_errors.length}`);
      L.push(...p.high_conf_errors.map((e: any) => `  - ${e.record} ${e.question}: said ${str(e.pred)} at ${str(e.confidence)}, label ${str(e.gold)} (${e.order})`));
    }
  }
  writeText(join(OUT, "report.md"), L.join("\n") + "\n");
  print(L.join("\n"));
}

async function main() {
  const a = parseArgs(process.argv.slice(2), {
    positional: { name: "cmd", choices: ["run", "report"] },
    opts: { budget: { type: "float", default: F(1) }, methods: {}, workers: { type: "int", default: 6 }, "key-file": {} },
  }, "jev_bench.ts");
  await ({ run: cmdRun, report: cmdReport } as Record<string, (a: any) => unknown>)[a.cmd]!(a);
}

if (isMain(import.meta.url)) main().catch((e) => { process.stderr.write((e?.stack ?? String(e)) + "\n"); process.exit(1); });
