/** Help me choose: advise() with guardrails, the chat advisor + Jev routing, recommendations and the history file;
 *  plus history labels/deletes and model feedback. Ported from server.py. */
import { ADVISOR_MODEL, JEV_MODEL, LANES, OR, OR_SITE, TEST_KEY_FILE } from "../config";
import { keyFrom, nowIso } from "../lib/io";
import { pyRound } from "../lib/py";
import { post } from "../routes";
import { benchmark } from "../views/core";
import { pyMean } from "../views/core/pyext";
import { cmpStr, cpLen, pyStrip } from "../views/results/pyjson";
import { pyRe } from "../views/results/pyre";
import { blockedBy, cautionsFor } from "./guard";
import {
  addPy, appendJsonlPy, attrError, cpSlice, errStr, F, get, httpJsonPy, isDict, isF, type J, jsonlDelete, jsonlUpdate, loadsLoose, num, or,
  pround, pyFloatOf, pyHandler, pyIntOf, pyIter, pyMax, pyMin, pyStr, send, strCut, sumPy, truthy, uuid12,
} from "./pyhelp";

// ------------------------------------------------------------------ recommendations
function allRounders(bench: Record<string, J>): string[] {
  const text = Object.entries(bench).filter(([k]) => k !== "DESIGN").map(([, L]) => L);
  const scores = new Map<string, [boolean, number][]>();
  for (const L of text) for (const m of L.models) if (!m.reference) {
    if (!scores.has(m.model)) scores.set(m.model, []);
    scores.get(m.model)!.push([m.passed, m.usd_per_task]);
  }
  const ok: [number, string][] = [];
  for (const [mid, v] of scores) if (v.length === text.length && v.every(([p]) => p)) ok.push([pyMean(v.map(([, c]) => c)), mid]);
  ok.sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : cmpStr(a[1], b[1])));
  return ok.map(([, mid]) => mid);
}

function watchOuts(bench: Record<string, J>, model: string): string[] {
  const out: string[] = [];
  for (const L of Object.values(bench)) for (const m of L.models) {
    if (m.model === model && !m.passed) out.push(`Failed the ${L.label} test (level ${m.failed.join(", ")}).`);
    if (m.model === model && m.empty) out.push(`Returned ${m.empty} empty answer(s) in ${L.label}: it spent its whole budget thinking.`);
  }
  return out;
}

function laneRec(bench: Record<string, J>, laneId: string, vol: number) {
  const L = bench[laneId];
  if (!L || !L.best) return null;
  const best = L.models.find((x: J) => x.model === L.best);
  return { job: laneId, job_label: L.label, model: L.best, basis: "tested",
    why: `Cheapest model that passed every level of our ${L.label} test in all 3 runs.`,
    runner_up: L.runner_up, usd_per_task: F(best.usd_per_task),
    monthly_usd: F(pyRound(best.usd_per_task * vol, 2)),
    opus_monthly_usd: L.opus_usd_per_task ? F(pyRound(L.opus_usd_per_task * vol, 2)) : 0, volume: vol,
    watch_outs: watchOuts(bench, L.best) };
}

function generalRec(bench: Record<string, J>, vol: number, why: string) {
  const general = allRounders(bench);
  const pick = general[0] ?? null;
  if (!pick) return null;
  const textL = Object.values(bench).filter((L) => L.lane !== "DESIGN");
  const costs = textL.flatMap((L) => L.models.filter((m: J) => m.model === pick).map((m: J) => m.usd_per_task as number));
  const opus = textL.filter((L) => L.opus_usd_per_task).map((L) => L.opus_usd_per_task as number);
  return { job: null, job_label: null, model: pick, basis: "general", why,
    runner_up: general.length > 1 ? general[1] : null,
    usd_per_task: costs.length ? F(pyMean(costs)) : null,
    monthly_usd: costs.length ? F(pyRound(pyMean(costs) * vol, 2)) : null,
    opus_monthly_usd: opus.length ? F(pyRound(pyMean(opus) * vol, 2)) : null, volume: vol,
    watch_outs: watchOuts(bench, pick) };
}

// ------------------------------------------------------------------ the models
/** Ask the chat advisor for JSON; thinking shares the budget, so retry once with more room if it was cut off. */
async function chatJson(key: string, prompt: string): Promise<[J, unknown, unknown]> {
  for (const maxTokens of [2500, 5000]) {
    const r = await httpJsonPy(`${OR}/chat/completions`, key, { model: ADVISOR_MODEL, temperature: 0, max_tokens: maxTokens,
      messages: [{ role: "user", content: prompt }], usage: { include: true } }, 120);
    const ch = (or(get(r, "choices"), [{}]) as J[])[0];
    const text = or(get(or(get(ch, "message"), {}), "content"), "");
    const m = typeof text === "string" ? pyRe("\\{.*\\}", { s: true }).exec(text) : null;
    if (m) {
      try {
        const parsed = loadsLoose(m[0]);
        return [parsed, or(get(r, "model"), ADVISOR_MODEL), get(or(get(r, "usage"), {}), "cost")];
      } catch { /* try again */ }
    }
  }
  throw new Error("the advisor's answer was cut off or wasn't valid JSON");
}

/** Proof of who answered; anything but the model we asked for is an error. */
export function dmIdentity(r: J, asked: string) {
  const got = pyStr(or(get(r, "model"), ""));
  const base = asked.split(":")[0]!;
  if (!got.startsWith(base)) throw new Error(`ID mismatch: asked ${asked}, answered by ${got || "unknown"}`);
  return { model: got, provider: get(r, "provider"), gen_id: get(r, "id") };
}

async function jevRoute(key: string, task: string): Promise<J> {
  const criteria: J = Object.fromEntries(Object.entries(LANES).map(([k, v]) => [k, v.about]));
  criteria.OTHER = "A clear task, but none of these jobs is close to it.";
  criteria.REVIEW = "Too vague to place, or it clearly needs two or more of these jobs.";
  const t0 = Date.now();
  const r = await httpJsonPy(OR_SITE + "/api/alpha/decisions", key, {
    model: JEV_MODEL,
    state: { company: "B2B data company: business contacts, company data, healthcare provider data (doctors, hospitals, NPI, claims)", task },
    questions: {
      job: { type: "choice", instructions: "Which tested job is closest to this task?", criteria },
      multi: { type: "noul", instructions: "Does this task clearly need two or more different jobs from the list " +
        "(for example, collecting data and then writing emails)?" } } }, 60);
  const who = dmIdentity(r, JEV_MODEL);
  const ans = or(get(r, "answers"), {});
  const a = isDict(ans) ? get(ans, "job") : (pyIter(ans) as J[]).find((x) => get(x, "key") === "job" || get(x, "type") === "choice") ?? null;
  if (!truthy(a) || get(a, "type") === "refusal" || !truthy(get(a, "choice"))) throw new Error("Jev declined to answer");
  const mu = isDict(ans) ? get(ans, "multi") : null;
  const multi = truthy(mu) && get(mu, "type") === "noul" && get(mu, "noul") !== null ? F(pyFloatOf(mu.noul)) : null;
  const choice = a.choice;
  if (typeof choice !== "string") throw attrError(choice, "upper");
  const probs: J = {};
  for (const [k, v] of Object.entries(or(get(a, "probabilities"), {}) as J)) probs[k.toUpperCase()] = F(pyRound(pyFloatOf(v), 3));
  return { choice: choice.toUpperCase(), confidence: F(pyFloatOf(or(get(a, "confidence"), 0))), probabilities: probs,
    multi, cost: get(or(get(r, "usage"), {}), "cost"), model: who.model, provider: who.provider,
    gen_id: who.gen_id, asked: JEV_MODEL, seconds: F(pyRound((Date.now() - t0) / 1000, 2)) };
}

/** Review policy (workshop's illustrative tiers). Code decides; Jev's confidence only says how concentrated its answer was. */
const P = { confident: 0.9, check: 0.6, multi: 0.5, split_share: 0.2, second_share: 0.15 };
const L_ = LANES as Record<string, { label: string }>;

function routeDecision(jev: J | null, chatChoice: string | null, chatConf: number): J {
  if (jev && "choice" in jev) {
    const probs = jev.probabilities as J;
    const lanes = Object.entries(probs).filter(([k]) => k in LANES).map(([k, v]) => [k, num(v)] as [string, number])
      .map((kv, i) => ({ kv, i })).sort((a, b) => (-a.kv[1]) - (-b.kv[1]) || a.i - b.i).map((x) => x.kv);
    const top: string = jev.choice, conf = num(jev.confidence);
    let d: J;
    if (num(or(jev.multi, 0)) >= P.multi && lanes.length > 1 && lanes[0]![1] >= P.split_share && lanes[1]![1] >= P.split_share) {
      d = { tier: "split", jobs: [lanes[0]![0], lanes[1]![0]], why: "Jev says this task needs two tested jobs, so each step gets its own model." };
    } else if (top === "REVIEW" || conf < P.check) {
      d = { tier: "review", jobs: [], why: "Jev wasn't sure which job this is, so a person should decide. Add detail and ask again, or pick the job yourself." };
    } else if (top === "OTHER") {
      d = { tier: "untested", jobs: [], why: "Jev is fairly sure this isn't one of the jobs we've tested." };
    } else if (conf >= P.confident) {
      d = { tier: "confident", jobs: [top], why: `Jev is ${pyRound(conf * 100)}% sure this is the ${L_[top]!.label} job.` };
    } else {
      d = { tier: "check", jobs: [top], why: `Jev leans to ${L_[top]!.label} (${pyRound(conf * 100)}%). Check the job matches before relying on it.` };
    }
    const second = lanes.find(([k, v]) => !d.jobs.includes(k) && v >= P.second_share)?.[0] ?? null;
    if (chatChoice && chatChoice in LANES && d.tier === "confident" && chatChoice !== top) {
      d.tier = "check";
      d.why = d.why + ` The second model read it as ${L_[chatChoice]!.label}, so check which fits.`;
    }
    d.second = second;
    d.router = "jev";
    return d;
  }
  if (chatChoice !== null && chatChoice in LANES && chatConf >= P.check) {
    return { tier: "check", jobs: [chatChoice], second: null, router: "chat",
      why: `Matched to ${L_[chatChoice]!.label} by an ordinary model (no confidence signal). Check it fits.` };
  }
  if (chatChoice === "OTHER" && chatConf >= P.check) return { tier: "untested", jobs: [], second: null, router: "chat", why: "Not close to any job we've tested." };
  return { tier: "review", jobs: [], second: null, router: "chat", why: "Not sure which job this is. Add detail or pick the job yourself." };
}

// ------------------------------------------------------------------ advise
export async function advise(taskIn: unknown, volume: unknown, useJev: boolean): Promise<J> {
  if (truthy(taskIn) && typeof taskIn !== "string") throw attrError(taskIn, "strip");
  const task = cpSlice(pyStrip((or(taskIn, "") as string)), 0, 2000);
  if (cpLen(task) < 8) return { error: "Describe the task in a sentence or two." };
  const blocked = blockedBy(task);
  if (blocked.length) return { blocked: true, warnings: blocked };   // real sensitive data was pasted: nothing leaves this machine
  const cautions = cautionsFor(task);
  const bench = benchmark().lanes;
  const options = Object.entries(LANES).map(([k, v]) => `- ${k}: ${v.about}`).join("\n");
  const prompt = "You help staff at a B2B data company (business contacts, company data, and healthcare provider data such as " +
    "doctors, hospitals, NPI numbers and claims) pick an AI model. Talking about healthcare business data is normal.\n" +
    `Match the task to the closest tested job:\n${options}\n- OTHER: none of these is close.\n\n` +
    `Task: """${task}"""\n\n` +
    'Output only JSON: {"choice": "<job id>", "confidence": <0 to 1>, "second": "<job id or null>", ' +
    '"reason": "<one short sentence>", "starter_prompt": "<a reusable prompt template for this task, under 70 words, ' +
    'asking for JSON output where that fits>", "tips": "<one practical tip for doing this task with an AI model>"}';
  const k = keyFrom(TEST_KEY_FILE, "OPENROUTER_API_KEY");
  if (!k) return { error: "No testing key found, so the advisor can't run." };
  const t0 = Date.now();
  // Jev makes the decision; the chat model writes the starter prompt. They run at the same time.
  const res: J = {};
  const runChat = async () => { try { res.chat = await chatJson(k, prompt); } catch (e) { res.chat_error = cpSlice(errStr(e), 0, 150); } };
  const runJev = async () => { try { res.jev = await jevRoute(k, task); } catch (e) { res.jev = { error: cpSlice(errStr(e), 0, 160) }; } };
  await Promise.all([runChat(), ...(useJev ? [runJev()] : [])]);
  const jev: J | null = res.jev ?? null;
  const jevOk = !!jev && "choice" in jev;
  if (!("chat" in res) && !jevOk) return { error: `The advisor call failed: ${res.chat_error ?? "no answer"}` };
  const [parsed, usedModel, cost0] = (res.chat ?? [{}, null, 0]) as [J, unknown, unknown];
  let cost: unknown = cost0;
  const rawChoice = get(parsed, "choice");
  const chatChoice = pyStr(or(rawChoice, "")).toUpperCase() || null;
  let chatConf: number;
  try { chatConf = pyMax(0.0, pyMin(1.0, pyFloatOf(or(get(parsed, "confidence"), 0)))); } catch { chatConf = 0.0; }
  const d = routeDecision(jev, chatChoice, chatConf);
  const vol = pyMax(0, pyIntOf(or(volume, 0)));
  let recs = (d.jobs as string[]).map((j) => laneRec(bench, j, vol)).filter((r): r is NonNullable<typeof r> => !!r) as J[];
  if (d.tier === "untested") {
    const g = generalRec(bench, vol, "Not one of our tested jobs, so this is the cheapest model that passed all 7 text jobs in every run. Try it on a few real examples first.");
    recs = g ? [g] : [];
  } else if (d.tier === "review") {
    const g = generalRec(bench, vol, "Only if you need to start now: the cheapest model that passed all 7 text jobs. Better: say more about the task, or pick the job below.");
    recs = g ? [g] : [];
  }
  if (jevOk) {
    cost = addPy(or(cost, 0), or(jev!.cost, 0));
    jev!.chat_choice = chatChoice;
  }
  const conf = jevOk ? jev!.confidence : F(chatConf);
  const choice = d.jobs.length ? d.jobs[0] : d.tier === "untested" ? "OTHER" : "REVIEW";
  const label = d.jobs.length ? (d.jobs as string[]).map((j) => L_[j]!.label).join(" + ") : d.tier === "untested" ? "Not a tested job" : "Needs a person to decide";
  return { choice, jobs: d.jobs, tier: d.tier, router: d.router, decision_why: d.why,
    label, confidence: pround(conf, 2),
    second: d.second, second_label: d.second ? (L_[d.second]?.label ?? null) : null,
    reason: strCut(or(get(parsed, "reason"), ""), 300),
    recommendation: recs.length ? recs[0] : null, recommendations: recs,
    monthly_total_usd: recs.length ? pround(sumPy(recs.map((r) => or(r.monthly_usd, 0))), 2) : null,
    cautions, chat_choice: chatChoice,
    starter_prompt: strCut(or(get(parsed, "starter_prompt"), ""), 700), tips: strCut(or(get(parsed, "tips"), ""), 300),
    advisor_model: jevOk ? `${JEV_MODEL} (decision) + ${pyStr(usedModel)} (prompt)` : (truthy(usedModel) ? usedModel : "none"),
    advisor_cost_usd: cost, jev, seconds: F(pyRound((Date.now() - t0) / 1000, 1)),
    jobs_all: Object.fromEntries(Object.entries(LANES).map(([kk, v]) => [kk, v.label])) };
}

// ------------------------------------------------------------------ routes
const JOB_OK = (j: unknown) => (typeof j === "string" && (j in LANES || j === "OTHER"));

post("/api/advise", pyHandler(async (_c, d: J) => {
  const r = await advise(get(d, "task"), get(d, "volume"), truthy(get(d, "jev")));
  if (!truthy(get(r, "error"))) {
    const rec = or(get(r, "recommendation"), {}) as J;
    const row = { id: uuid12(), at: nowIso(),
      task: !truthy(get(r, "blocked")) ? strCut(or(get(d, "task"), ""), 500) : "(not saved: it contained sensitive data)",
      volume: get(d, "volume"), jev: truthy(get(d, "jev")), blocked: truthy(get(r, "blocked")),
      job: get(r, "label"), confidence: get(r, "confidence"), model: get(rec, "model"),
      monthly_usd: get(rec, "monthly_usd"), result: r };
    appendJsonlPy("advice_history.jsonl", row);
    r.history_id = row.id;
  }
  return send(r);
}));

post("/api/history/label", pyHandler((_c, d: J) => {
  const jobs = (pyIter(or(get(d, "jobs"), [])) as unknown[]).filter(JOB_OK) as string[];
  if (!jobs.length) return send({ error: "Pick the right job (or 'Not a tested job')." }, 400);
  const ok = jsonlUpdate("advice_history.jsonl", pyStr(get(d, "id")), { human_jobs: [...new Set(jobs)].sort(cmpStr),
    labelled_by: strCut(or(get(d, "by"), "anonymous"), 60), labelled_at: nowIso() });
  if (!ok) return send({ error: "That question isn't in the history any more." }, 404);
  return send({ ok: true });
}));

post("/api/history/delete", pyHandler((_c, d: J) => send({ deleted: jsonlDelete("advice_history.jsonl", get(d, "ids"), truthy(get(d, "all"))) })));
post("/api/feedback/delete", pyHandler((_c, d: J) => send({ deleted: jsonlDelete("feedback.jsonl", get(d, "ids")) })));

post("/api/feedback", pyHandler((_c, d: J) => {
  let row: J;
  try {
    if (!isDict(d) || !("model" in d)) throw new KeyErr();
    const model = strCut(d.model, 120), lane = strCut(or(get(d, "lane"), ""), 40);
    if (!("rating" in d)) throw new KeyErr();
    let rating: number;
    try { rating = pyIntOf(d.rating); } catch (e) { if (e instanceof TypeError) throw e; throw new KeyErr(); }
    row = { id: uuid12(), at: nowIso(), model, lane, rating: pyMax(1, pyMin(5, rating)),
      note: strCut(or(get(d, "note"), ""), 600), by: strCut(or(get(d, "by"), "anonymous"), 60) };
  } catch (e) {
    if (e instanceof KeyErr) return send({ error: "Pick a model and a rating from 1 to 5." }, 400);
    throw e;
  }
  appendJsonlPy("feedback.jsonl", row);
  return send({ ok: true, row });
}));
class KeyErr extends Error {}

export { isF };
