/** Smaller actions: Jev triage + review, market board actions, data team save, model video links, test budget. Ported from server.py. */
import { join } from "node:path";
import { DATA, JEV_MODEL, OR, OR_SITE, BENCH, TEST_KEY_FILE } from "../config";
import { keyFrom, nowIso } from "../lib/io";
import { pyRound } from "../lib/py";
import { get as getRoute, post } from "../routes";
import { dataTeamView, jevView } from "../views/results";
import { cmpStr, pyDumps, pyStrip } from "../views/results/pyjson";
import { pyRe } from "../views/results/pyre";
import { dmIdentity } from "./advise";
import {
  appendJsonlPy, cpSlice, errStr, F, fmtF, fmtG, get, httpJsonPy, isDict, type J, jsonlRowsPy, jsonlUpdate, loadsSemi, or, pyFloatOf, pyHandler,
  pyIter, pyMax, pyStr, readJsonSemi, send, strCut, truthy, uuid12, writeJsonPy,
} from "./pyhelp";
import { testKey } from "../auth/userkeys";

// ------------------------------------------------------------------ Jev triage
const JEV_PACK = join(BENCH, "jev");
const TRIAGE_BUCKETS: J = {
  semantic_model_error: "The expected label is right under the definitions; the model misread the input.",
  ambiguous_rubric: "The option definitions overlap here, so more than one answer is reasonable.",
  questionable_gold_label: "The expected label itself looks wrong under the written definitions.",
  missing_context: "The input doesn't contain enough information to decide.",
  review: "None of these clearly fits; a person should look.",
};

/** Retrospective triage of one failed case: a suggestion for a person; it never changes a label or a score. */
export async function jevTriage(record: string, question: string): Promise<J> {
  const pack = readJsonSemi<J>(join(JEV_PACK, "questions.json"), {});
  const rec = (get(pack, "records", []) as J[]).find((r) => r.id === record) ?? null;
  const qdef = get(or(get(pack, "questions"), {}), question);
  const g = readJsonSemi<J[]>(join(JEV_PACK, "goldens.json"), []).find((x) => x.record === record && x.question === question) ?? null;
  // jev_view() reads triage.jsonl and advice_history.jsonl through jsonl_rows (which can raise; see jsonlRowsPy)
  if (truthy(get(readJsonSemi<J>(join(BENCH, "results", "jev", "summary.json"), {}), "methods"))) { jsonlRowsPy("triage.jsonl"); jsonlRowsPy("advice_history.jsonl"); }
  const caseRow = ((or(get(jevView(), "cases"), []) as J[])).find((c) => c.record === record && c.question === question) ?? null;
  if (!(truthy(rec) && truthy(qdef) && truthy(g) && truthy(caseRow))) return { error: "That case isn't in the current Jev results." };
  const k = testKey();
  if (!k) return { error: "No testing key found." };
  const answers = [...new Set((caseRow!.wrong as J[]).map((w) => pyDumps(w.pred)))].sort(cmpStr);   // which model said it is left out on purpose
  const state = { input: rec!.state, question: qdef.instructions,
    options: or(get(qdef, "criteria"), { true: "yes", false: "no" }),
    expected_label: g!.label, expected_label_reason: or(get(g, "reason"), "(no reason written)"),
    wrong_answers_given: answers.map((a) => loadsSemi(a)) };
  const t0 = Date.now();
  const r = await httpJsonPy(OR_SITE + "/api/alpha/decisions", k, { model: JEV_MODEL, state, questions: {
    bucket: { type: "choice", instructions: "A model's answer did not match the expected label. Which investigation bucket best describes this mismatch?",
      criteria: TRIAGE_BUCKETS } } }, 60);
  try { dmIdentity(r, JEV_MODEL); } catch (e) { return { error: `${errStr(e)}. Not shown as Jev's answer; this goes to a person.` }; }
  const a = or(get(or(get(r, "answers"), {}), "bucket"), {}) as J;
  if (get(a, "type") !== "choice") return { error: "Jev didn't answer, so this goes to a person." };
  const probs: J = {};
  for (const [kk, v] of Object.entries(or(get(a, "probabilities"), {}) as J)) probs[kk] = F(pyRound(pyFloatOf(v), 3));
  const row = { id: uuid12(), at: nowIso(), record, question,
    suggestion: a.choice, confidence: F(pyRound(pyFloatOf(or(get(a, "confidence"), 0)), 3)),
    probabilities: probs, seconds: F(pyRound((Date.now() - t0) / 1000, 2)), cost: get(or(get(r, "usage"), {}), "cost"), model: get(r, "model"),
    human: null };
  appendJsonlPy("triage.jsonl", row);
  return row;
}

post("/api/jev/triage", pyHandler(async (_c, d: J) => send(await jevTriage(pyStr(get(d, "record")), pyStr(get(d, "question"))))));
post("/api/jev/triage/review", pyHandler((_c, d: J) => {
  const b = pyStr(or(get(d, "bucket"), ""));
  if (!(b in TRIAGE_BUCKETS)) return send({ error: "Pick a bucket." }, 400);
  const ok = jsonlUpdate("triage.jsonl", pyStr(get(d, "id")), { human: b, human_by: strCut(or(get(d, "by"), "anonymous"), 60), human_at: nowIso() });
  return send({ ok });
}));

// ------------------------------------------------------------------ market board
/** Latest state per model: switch requested / done, or on the watchlist (floats kept as Python wrote them). */
export function marketActionsPy(): J {
  const st: J = {};
  for (const r of jsonlRowsPy("market_actions.jsonl")) {
    if (r.action === "cancel") delete st[r.model]; else st[r.model] = r;
  }
  return st;
}

post("/api/market/action", pyHandler((_c, d: J) => {
  const act = get(d, "action");
  if (!["switch", "watch", "done", "cancel"].includes(act as string) || typeof act !== "string" || !truthy(get(d, "model"))) return send({ error: "bad action" }, 400);
  const row = { at: nowIso(), model: strCut(d.model, 120), action: act, to: strCut(or(get(d, "to"), ""), 120) || null,
    save_month: get(d, "save_month"), by: strCut(or(get(d, "by"), ""), 60) || null };
  appendJsonlPy("market_actions.jsonl", row);
  return send({ ok: true, actions: marketActionsPy() });
}));

// ------------------------------------------------------------------ data team
post("/api/datateam", pyHandler((_c, d: J) => {
  const keys = (pyIter(or(get(d, "keys"), [])) as unknown[]).map((k) => strCut(k, 120)).slice(0, 20);
  const manual: J[] = [];
  const ms = or(get(d, "manual"), []);
  for (const m of (Array.isArray(ms) ? ms : pyIter(ms)).slice(0, 10) as J[]) {
    if (!isDict(m)) throw new Error(`'${typeof m}' object has no attribute 'get'`);
    const midRaw = or(get(m, "model"), "");
    const mid = cpSlice(pyStrip(pyStr(midRaw)), 0, 120);
    if (fullmatch(mid)) {
      manual.push({ model: mid, via: strCut(or(get(m, "via"), ""), 60), note: strCut(or(get(m, "note"), ""), 200),
        confirmed: or(get(m, "confirmed"), new Date().toISOString().slice(0, 10)), by: strCut(or(get(m, "by"), ""), 60) });
    }
  }
  writeJsonPy(join(DATA, "data_team.json"), { keys, manual });
  appendJsonlPy("data_team_log.jsonl", { at: nowIso(), by: strCut(or(get(d, "by"), ""), 60), keys, manual: manual.map((m) => m.model) });
  return send(dataTeamView());
}));
/** re.fullmatch(r"[\w.\-]+/[\w.\-:]+", mid) */
const fullmatch = (s: string) => { const m = pyRe("[\\w.\\-]+/[\\w.\\-:]+").exec(s); return !!m && m.index === 0 && m[0].length === s.length; };

// ------------------------------------------------------------------ model video links
function videosAllPy(): J {
  const v = readJsonSemi<J>(join(DATA, "videos.json"), {});
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? x : [{ ...x, status: "checked" }]]));
}

post("/api/video", pyHandler((_c, d: J) => {
  // actions: add (a person pasted it, so it counts as checked), check (approve a suggested one), remove
  const mid = pyStr(or(get(d, "model"), "")), url = pyStrip(pyStr(or(get(d, "url"), ""))), act = pyStr(or(get(d, "action"), "add"));
  if (!pyRe("^https://(www\\.)?(youtube\\.com/watch\\?v=|youtu\\.be/)[\\w-]{6,}").test(url)) {
    return send({ error: "Paste a YouTube link (youtube.com/watch?v=… or youtu.be/…)." }, 400);
  }
  const v = videosAllPy();
  if (!(mid in v)) v[mid] = [];
  const lst = v[mid] as J[];
  const hit = lst.find((x) => { if (!("url" in x)) throw new Error("'url'"); return x.url === url; }) ?? null;
  const by = strCut(or(get(d, "by"), "anonymous"), 60);
  if (act === "remove") v[mid] = lst.filter((x) => x.url !== url);
  else if (act === "check" && hit) Object.assign(hit, { status: "checked", checked_by: by, checked_at: nowIso() });
  else if (act === "add" && !hit) lst.unshift({ url, title: strCut(or(get(d, "title"), ""), 160), channel: "", status: "checked", by, at: nowIso() });
  writeJsonPy(join(DATA, "videos.json"), Object.fromEntries(Object.entries(v).filter(([, x]) => truthy(x))));
  return send({ ok: true });
}));

// ------------------------------------------------------------------ test budget
const BUDGETS = new Map<string, { at: number; val: J | null }>();   // per key: a personal key has its own budget

/** Limit and what's left on the testing key, checked at most every 2 minutes (a free, read-only call). */
export async function testBudget(force = false): Promise<J> {
  const k = testKey();
  const BUDGET = BUDGETS.get(k ?? "") ?? { at: 0, val: null }; BUDGETS.set(k ?? "", BUDGET);
  if (!force && BUDGET.val !== null && Date.now() / 1000 - BUDGET.at < 120) return BUDGET.val;
  let val: J = { known: false };
  if (k) {
    try {
      const d = or(get(await httpJsonPy(`${OR}/key`, k, undefined, 15), "data"), {}) as J;
      const now = new Date();
      const wd = (now.getUTCDay() + 6) % 7;   // Monday = 0
      const nxt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 7 - wd));
      const lim = get(d, "limit"), left = get(d, "limit_remaining");
      val = { known: true, limit: lim, left: left === null ? null : F(pyRound(pyMax(0.0, pyFloatOf(left)), 2)),
        used_week: F(pyRound(pyFloatOf(or(get(d, "usage_weekly"), 0)), 2)), reset: get(d, "limit_reset"),
        resets_at: get(d, "limit_reset") === "weekly" ? nxt.toISOString().replace(/\.\d{3}Z$/, "Z") : null,
        blocked: lim !== null && left !== null && pyFloatOf(left) < 0.05 };
    } catch (e) {
      val = { known: false, error: cpSlice(errStr(e), 0, 120) };
    }
  }
  BUDGET.at = Date.now() / 1000; BUDGET.val = val;
  return val;
}

/** An error reply when a paid test can't run because the testing key has no budget left this week (send it with status 402). */
export async function budgetBlock(): Promise<J | null> {
  const b = await testBudget();
  if (truthy(get(b, "blocked"))) {
    const when = pyStr(or(get(b, "resets_at"), "the next reset"));
    return { error: `The test budget is used up for this week ($${fmtF(b.used_week, 2)} spent of the $${fmtG(b.limit)} weekly limit on the testing key). ` +
      `Nothing was started. It resets ${cpSlice(when, 0, 10)}; or raise the key's weekly limit on OpenRouter to test now.`, budget: b };
  }
  return null;
}

getRoute("/api/testbudget", async () => send(await testBudget()));
