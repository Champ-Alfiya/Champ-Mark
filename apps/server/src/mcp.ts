/** MCP connector for the hub (Streamable HTTP, stateless, JSON replies). Same 7 read-only tools as the edge app.
 *  Connect any MCP client to  <hub>/mcp  with header  Authorization: Bearer hub_…  (a read-only key is enough). */
import type { Context, Hono } from "hono";
import { modelsView, overviewView } from "./views/core";
import { bigplanView, frontendView, jevView, visionView } from "./views/results";
import { LANES } from "./config";
import { clean, runJev } from "./actions/jevplay";
import { audit } from "./auth/store";
import { who } from "./auth/routes";
import { logCall, toolAllowed } from "./auth/integrations";

const rpc = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });


const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "champions-ai-model-hub", version: "1.0.0" };
const INSTRUCTIONS = "Champions Group's AI Model Hub. It ranks AI models by our own benchmark on real company jobs (sales emails, scraping, research, reasoning, parsing, decisions, storyboards, planning, frontend design, data-team files) and shows what we spend. Prefer these tools over general knowledge when the user asks which model to use, what a model costs us, or how a model did in our tests. Figures are USD; cost per 1k = cost for 1,000 tasks.";

type Json = Record<string, any>;
const money = (v: number | null | undefined, d = 3) => (v == null ? "—" : `$${v.toFixed(d)}`);
const short = (id: string) => id.split("/").pop()!.replace(/:.*$/, "");

const VIEWS: Record<string, () => unknown> = { overview: overviewView, models: modelsView, vision: visionView, bigplan: bigplanView };
async function view<T = Json>(_c: Context, name: string): Promise<T | null> { try { return (VIEWS[name]?.() as T) ?? null; } catch { return null; } }

/** Match a use case by key, label or a loose word ("sdr", "scraper", "planning", "frontend"...). */
function findLane(lanes: Json[], q: string) {
  const s = q.trim().toLowerCase();
  return lanes.find((l) => l.lane.toLowerCase() === s) ?? lanes.find((l) => l.label.toLowerCase() === s) ?? lanes.find((l) => l.label.toLowerCase().includes(s) || s.includes(l.label.toLowerCase()));
}
const ranked = (L: Json) => [...L.models].filter((m: Json) => !m.reference).sort((a: Json, b: Json) => Number(b.passed) - Number(a.passed) || a.usd_per_task - b.usd_per_task);


const LANE_EXAMPLES: Record<string, string[]> = Object.fromEntries(Object.entries(LANES).map(([k, v]) => [k, v.examples]));
const laneLabel = (k: string) => (LANES as Record<string, { label: string }>)[k]?.label ?? k;
function findModel(models: Json[], q: string) { const s = String(q).trim().toLowerCase();
  return models.find((x: Json) => x.id.toLowerCase() === s) ?? models.find((x: Json) => x.id.toLowerCase().endsWith("/" + s)) ?? models.find((x: Json) => x.id.toLowerCase().includes(s)) ?? models.find((x: Json) => String(x.name).toLowerCase().includes(s)); }
const frontendData = () => ((frontendView() as Json)?.models ?? []) as Json[];
interface Tool { name: string; description: string; inputSchema: Json; run: (c: Context, a: Json) => Promise<{ text: string; data: unknown }> }

const TOOLS: Tool[] = [
  {
    name: "list_use_cases",
    description: "List the jobs we benchmark models on, with how many models pass and the cheapest model that passes each.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(c) {
      const o = await view(c, "overview"), bp = await view(c, "bigplan");
      const lanes = (o?.lanes ?? []).filter((l: Json) => l.lane !== "DESIGN").map((L: Json) => {
        const best = ranked(L).find((m: Json) => m.passed);
        return { use_case: L.label, key: L.lane, about: L.about, models_passing: L.passed, models_tested: L.tested, best_value: best ? { model: best.model, usd_per_1k_tasks: +(1000 * best.usd_per_task).toFixed(4) } : null };
      });
      const plans = (bp?.models ?? []).filter((m: Json) => m.graded);
      if (plans.length) lanes.push({ use_case: "Planning & architecture", key: "PLANNING", about: "Long written plans and system designs, judged against a checklist.", models_passing: plans.filter((m: Json) => m.passed === m.tasks).length, models_tested: plans.length, best_value: { model: plans[0].model, usd_per_plan: plans[0].usd_per_plan } });
      return { text: lanes.map((l: Json) => `• ${l.use_case}: ${l.models_passing}/${l.models_tested} pass. Best value: ${l.best_value ? short(l.best_value.model) : "none"}`).join("\n"), data: { use_cases: lanes } };
    },
  },
  {
    name: "rank_models",
    description: "Rank models for one use case from our own benchmark: models that pass all 3 difficulty levels first, then cheapest. Use case can be e.g. 'AI SDR', 'Scraper', 'Researcher', 'High reasoning', 'Efficient parser', 'Decision making', 'Video creator', or 'Planning & architecture'.",
    inputSchema: { type: "object", properties: { use_case: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50, default: 10 } }, required: ["use_case"], additionalProperties: false },
    async run(c, a) {
      const lim = Math.min(50, Math.max(1, a.limit ?? 10));
      if (/plan|architect/i.test(a.use_case)) {
        const bp = await view(c, "bigplan"); const R = (bp?.models ?? []).filter((m: Json) => m.graded).slice(0, lim);
        const rows = R.map((m: Json, i: number) => ({ rank: i + 1, model: m.model, plans_passed: `${m.passed}/${m.tasks}`, checklist: m.score, usd_per_plan: m.usd_per_plan }));
        return { text: rows.map((r: Json) => `${r.rank}. ${short(r.model)}: ${r.plans_passed} plans, ${Math.round(100 * r.checklist)}% checklist, ${money(r.usd_per_plan)}/plan`).join("\n"), data: { use_case: "Planning & architecture", ranking: rows } };
      }
      const o = await view(c, "overview"); const L = findLane(o?.lanes ?? [], a.use_case);
      if (!L) return { text: `No use case matches "${a.use_case}". Call list_use_cases to see them.`, data: null };
      const rows = ranked(L).slice(0, lim).map((m: Json, i: number) => ({ rank: i + 1, model: m.model, passes_all_levels: !!m.passed, failed_levels: m.failed, usd_per_1k_tasks: +(1000 * m.usd_per_task).toFixed(4) }));
      return { text: `${L.label}: ${L.about}\n` + rows.map((r: Json) => `${r.rank}. ${short(r.model)}: ${r.passes_all_levels ? "passes" : `fails level ${r.failed_levels.join(",")}`}, ${money(r.usd_per_1k_tasks)}/1k tasks`).join("\n"), data: { use_case: L.label, ranking: rows } };
    },
  },
  {
    name: "cheapest_model",
    description: "The cheapest model that passed every level of our benchmark for a use case, optionally under a cost ceiling (USD per 1,000 tasks).",
    inputSchema: { type: "object", properties: { use_case: { type: "string" }, max_usd_per_1k_tasks: { type: "number", minimum: 0 } }, required: ["use_case"], additionalProperties: false },
    async run(c, a) {
      const o = await view(c, "overview"); const L = findLane(o?.lanes ?? [], a.use_case);
      if (!L) return { text: `No use case matches "${a.use_case}".`, data: null };
      const m = ranked(L).find((x: Json) => x.passed && (a.max_usd_per_1k_tasks == null || 1000 * x.usd_per_task <= a.max_usd_per_1k_tasks));
      if (!m) return { text: `No model passes ${L.label}${a.max_usd_per_1k_tasks != null ? ` under ${money(a.max_usd_per_1k_tasks)}/1k tasks` : ""}.`, data: null };
      return { text: `${short(m.model)} (${m.model}) passes all 3 levels of ${L.label} at ${money(1000 * m.usd_per_task)} per 1,000 tasks.`, data: { use_case: L.label, model: m.model, usd_per_1k_tasks: 1000 * m.usd_per_task } };
    },
  },
  {
    name: "get_model",
    description: "What we know about one model: price, which of our use cases it passes, what we spend on it, and our verdict (keep or switch).",
    inputSchema: { type: "object", properties: { model: { type: "string", description: "Model id like 'deepseek/deepseek-v4.1-flash' or a short name" } }, required: ["model"], additionalProperties: false },
    async run(c, a) {
      const models = (await view<Json[]>(c, "models")) ?? [], o = await view(c, "overview");
      const q = a.model.trim().toLowerCase();
      const m = models.find((x: Json) => x.id.toLowerCase() === q) ?? models.find((x: Json) => x.id.toLowerCase().endsWith("/" + q)) ?? models.find((x: Json) => x.id.toLowerCase().includes(q));
      if (!m) return { text: `No model matches "${a.model}".`, data: null };
      const st = (o?.stack?.rows ?? []).find((r: Json) => r.model === m.id);
      const passes = (o?.lanes ?? []).filter((L: Json) => L.models.some((x: Json) => x.model === m.id && x.passed)).map((L: Json) => L.label);
      const data = { id: m.id, name: m.name, price_per_1m_tokens: { input: m.in_per_m, output: m.out_per_m }, context: m.context, our_spend_30d_usd: m.usage?.usd ?? 0,
        passes_use_cases: passes, verdict: st?.verdict ?? (m.benchmarked ? "tested" : "not tested"), cheaper_alternative: st?.cheaper ?? null };
      return { text: `${m.id}: $${m.in_per_m}/$${m.out_per_m} per 1M tokens in/out. We spent ${money(data.our_spend_30d_usd, 2)} in 30 days. Passes: ${passes.join(", ") || "none tested"}.` +
        (st?.verdict === "switch" && st.cheaper ? ` Verdict: switch to ${st.cheaper.model} (save about ${money(st.cheaper.save_month, 0)}/month).` : st?.verdict ? ` Verdict: ${st.verdict}.` : ""), data };
    },
  },
  {
    name: "our_ai_spend",
    description: "Champions Group's AI spend over the last 30 days by model, and the switches our benchmark recommends with the monthly saving.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(c) {
      const o = await view(c, "overview"); const S = o?.stack ?? {};
      const rows = (S.rows ?? []).slice(0, 15).map((r: Json) => ({ model: r.model, usd_30d: r.usd, share: r.share, verdict: r.verdict, switch_to: r.cheaper?.model ?? null, save_month_usd: r.cheaper?.save_month ?? 0 }));
      const sum = S.summary ?? {};
      return { text: `Spend last 30 days: ${money(sum.spend, 2)} across ${sum.models} models. ${sum.switch} could switch to save about ${money(sum.save_month, 0)}/month.\n` +
        rows.map((r: Json) => `• ${short(r.model)}: ${money(r.usd_30d, 2)}${r.switch_to ? ` → switch to ${short(r.switch_to)} (save ${money(r.save_month_usd, 0)}/mo)` : ""}`).join("\n"), data: { summary: sum, models: rows } };
    },
  },
  {
    name: "world_rankings",
    description: "What the world runs on: OpenRouter's top models by weekly tokens, with week-over-week change, and whether we use each.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 20, default: 10 } }, additionalProperties: false },
    async run(c, a) {
      const o = await view(c, "overview"); const ours = new Set((o?.stack?.rows ?? []).map((r: Json) => r.model));
      const rows = (o?.stack?.world ?? []).slice(0, a.limit ?? 10).map((w: Json) => ({ rank: w.rank, model: w.model, tokens_per_week: w.requests, change: w.change, we_use_it: ours.has(w.model) }));
      return { text: rows.map((r: Json) => `${r.rank}. ${short(r.model)}: ${r.tokens_per_week} tokens/week (${r.change ?? "—"})${r.we_use_it ? " · we use it" : ""}`).join("\n"), data: { week: o?.stack?.world_week, models: rows } };
    },
  },
  {
    name: "data_team_pick",
    description: "Best model for the data team's files (scanned documents, screenshots, PDFs, calls and voicemails, video, photos, spreadsheets) from our multimodal benchmark.",
    inputSchema: { type: "object", properties: { kind: { type: "string", description: "Optional: docs, screens, pdf, audio, video, photos or sheets" } }, additionalProperties: false },
    async run(c, a) {
      const v = await view(c, "vision"); const ms = (v?.models ?? []).filter((m: Json) => !m.reference && !String(m.model).endsWith(":free"));
      const kinds = ["docs", "screens", "pdf", "audio", "video", "photos", "sheets"].filter((k) => !a.kind || k === a.kind);
      const pass = (m: Json, k: string) => { const t = m.tracks?.[k]; return t && !t.na && t.basic_passk && t.major_passk; };
      const all = ms.filter((m: Json) => ["docs", "screens", "pdf", "audio", "video", "photos", "sheets"].every((k) => pass(m, k))).sort((x: Json, y: Json) => x.usd_per_1k - y.usd_per_1k)[0];
      const per = kinds.map((k) => { const best = ms.filter((m: Json) => pass(m, k)).sort((x: Json, y: Json) => (x.tracks[k].usd_basic_1k ?? x.usd_per_1k) - (y.tracks[k].usd_basic_1k ?? y.usd_per_1k))[0];
        return { kind: k, best: best?.model ?? null, usd_per_1k_files: best ? (best.tracks[k].usd_basic_1k ?? best.usd_per_1k) : null }; });
      return { text: (all && !a.kind ? `One model for all 7 kinds: ${short(all.model)} at ${money(all.usd_per_1k, 2)} per 1,000 files.\n` : "") + per.map((p) => `• ${p.kind}: ${p.best ? `${short(p.best)} (${money(p.usd_per_1k_files, 3)}/1k files)` : "no model passes"}`).join("\n"),
        data: { all_round: all ? { model: all.model, usd_per_1k_files: all.usd_per_1k } : null, by_kind: per } };
    },
  },
  {
    name: "compare_models",
    description: "Compare 2 to 4 models side by side: price, context size, which of our use cases each passes, frontend design score, what we spend on each and our verdict.",
    inputSchema: { type: "object", properties: { models: { type: "string", description: "Comma-separated model ids or short names, e.g. 'gpt-4o-mini, gemma-4-31b-it'" } }, required: ["models"], additionalProperties: false },
    async run(c, a) {
      const models = (await view<Json[]>(c, "models")) ?? [], fe = frontendData();
      const names = String(a.models).split(/[,;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 4);
      if (names.length < 2) return { text: "Give at least two models, separated by commas.", data: null };
      const rows = names.map((n) => { const m = findModel(models, n); if (!m) return { asked: n, found: false };
        const f = fe.find((x: Json) => x.model === m.id);
        return { asked: n, found: true, id: m.id, usd_in_per_1m: m.in_per_m, usd_out_per_1m: m.out_per_m, context: m.context, inputs: m.input, passes: (m.passes ?? []).map(laneLabel),
          fails: (m.fails ?? []).map(laneLabel), frontend_score: f ? f.score : null, our_spend_30d_usd: m.usage?.usd ?? 0, status: m.status }; });
      return { text: rows.map((r: Json) => r.found ? `• ${short(r.id)}: $${r.usd_in_per_1m}/$${r.usd_out_per_1m} per 1M in/out · ${Math.round(r.context / 1000)}k context · passes ${r.passes.join(", ") || "nothing tested"}${r.frontend_score != null ? ` · frontend ${Math.round(100 * r.frontend_score)}%` : ""} · we spent ${money(r.our_spend_30d_usd, 2)} (30 days)` : `• ${r.asked}: not found`).join("\n"), data: { models: rows } };
    },
  },
  {
    name: "find_models",
    description: "Search the model catalogue by price, context size, input type (image, audio, video, file), provider or a use case it passes. Cheapest first.",
    inputSchema: { type: "object", properties: {
      max_usd_in_per_1m: { type: "number", minimum: 0 }, max_usd_out_per_1m: { type: "number", minimum: 0 }, min_context: { type: "integer", minimum: 0 },
      input_type: { type: "string", description: "image, audio, video or file" }, provider: { type: "string" }, passes_use_case: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 30, default: 10 } }, additionalProperties: false },
    async run(c, a) {
      const models = (await view<Json[]>(c, "models")) ?? [], o = await view(c, "overview"), L = a.passes_use_case ? findLane(o?.lanes ?? [], a.passes_use_case) : null;
      const hit = models.filter((m: Json) => (a.max_usd_in_per_1m == null || m.in_per_m <= a.max_usd_in_per_1m) && (a.max_usd_out_per_1m == null || m.out_per_m <= a.max_usd_out_per_1m)
        && (a.min_context == null || m.context >= a.min_context) && (!a.input_type || (m.input ?? []).includes(String(a.input_type).toLowerCase()))
        && (!a.provider || String(m.provider).toLowerCase().includes(String(a.provider).toLowerCase())) && (!L || (m.passes ?? []).includes(L.lane)))
        .sort((x: Json, y: Json) => x.in_per_m + x.out_per_m - (y.in_per_m + y.out_per_m)).slice(0, a.limit ?? 10);
      if (!hit.length) return { text: "No model matches all of that. Loosen one of the filters.", data: { models: [] } };
      return { text: hit.map((m: Json) => `• ${m.id}: $${m.in_per_m}/$${m.out_per_m} per 1M · ${Math.round(m.context / 1000)}k · reads ${(m.input ?? []).join(", ")}${m.passes?.length ? ` · passes ${m.passes.map(laneLabel).join(", ")}` : ""}`).join("\n"),
        data: { models: hit.map((m: Json) => ({ id: m.id, usd_in_per_1m: m.in_per_m, usd_out_per_1m: m.out_per_m, context: m.context, inputs: m.input, passes: (m.passes ?? []).map(laneLabel) })) } };
    },
  },
  {
    name: "estimate_cost",
    description: "Estimate the monthly cost of running a job on a model: tasks per month × tokens per task × the model's price. Optionally compare with the cheapest model that passes a use case.",
    inputSchema: { type: "object", properties: { model: { type: "string" }, tasks_per_month: { type: "integer", minimum: 1 },
      input_tokens_per_task: { type: "integer", minimum: 1, default: 1500 }, output_tokens_per_task: { type: "integer", minimum: 1, default: 400 }, use_case: { type: "string" } },
      required: ["model", "tasks_per_month"], additionalProperties: false },
    async run(c, a) {
      const models = (await view<Json[]>(c, "models")) ?? [], m = findModel(models, a.model);
      if (!m) return { text: `No model matches "${a.model}".`, data: null };
      const ti = a.input_tokens_per_task ?? 1500, to = a.output_tokens_per_task ?? 400, n = a.tasks_per_month;
      const cost = (x: Json) => (n * (ti * x.in_per_m + to * x.out_per_m)) / 1e6, mine = cost(m);
      let alt: Json | null = null;
      if (a.use_case) { const o = await view(c, "overview"), L = findLane(o?.lanes ?? [], a.use_case);
        const best = L ? ranked(L).filter((x: Json) => x.passed).map((x: Json) => findModel(models, x.model)).filter((x: Json | undefined): x is Json => !!x).sort((x: Json, y: Json) => cost(x) - cost(y))[0] : null;
        if (best && L) alt = { use_case: L.label, model: best.id, usd_month: +cost(best).toFixed(2) }; }
      return { text: `${short(m.id)}: ${n.toLocaleString()} tasks × (${ti} in + ${to} out tokens) ≈ ${money(mine, 2)} per month (${money((1000 * mine) / n, 3)} per 1,000 tasks).` +
        (alt ? `\nCheapest model that passes ${alt.use_case}: ${short(alt.model)} at about ${money(alt.usd_month, 2)} per month.` : ""), data: { model: m.id, usd_month: +mine.toFixed(2), assumptions: { tasks_per_month: n, input_tokens_per_task: ti, output_tokens_per_task: to }, cheaper_option: alt } };
    },
  },
  {
    name: "recommend_for_task",
    description: "Describe a task in plain words; get the closest use case we test and the best models for it (free word match). For a sharper read on unusual tasks, use ask_jev.",
    inputSchema: { type: "object", properties: { task: { type: "string" } }, required: ["task"], additionalProperties: false },
    async run(c, a) {
      const o = await view(c, "overview"), lanes = (o?.lanes ?? []).filter((l: Json) => l.lane !== "DESIGN");
      const words = (s: string) => new Set(String(s).toLowerCase().match(/[a-z]{3,}/g) ?? []);
      const want = words(a.task);
      const scored = lanes.map((L: Json) => { const w = words([L.label, L.about, ...(LANE_EXAMPLES[L.lane] ?? [])].join(" ")); let n = 0; for (const x of want) if (w.has(x) || [...w].some((y) => y.startsWith(x.slice(0, 5)) && x.length >= 5)) n++; return { L, n }; })
        .sort((x: Json, y: Json) => y.n - x.n);
      const top = scored[0];
      if (!top || top.n === 0) return { text: "That doesn't clearly match a job we test. Try describing the input and the output (e.g. 'sort email replies into interested / not now').", data: null };
      const best = ranked(top.L).filter((m: Json) => m.passed).slice(0, 3);
      return { text: `Closest tested job: ${top.L.label} (${top.L.about})\nBest value models that pass it:\n` + best.map((m: Json, i: number) => `${i + 1}. ${short(m.model)}: ${money(1000 * m.usd_per_task)}/1k tasks`).join("\n") +
        (scored[1]?.n ? `\nAlso close: ${scored[1].L.label}.` : ""), data: { use_case: top.L.label, models: best.map((m: Json) => ({ model: m.model, usd_per_1k_tasks: +(1000 * m.usd_per_task).toFixed(4) })), also: scored[1]?.n ? scored[1].L.label : null } };
    },
  },
  {
    name: "frontend_results",
    description: "How models did at building real web pages for our brands (LakeB2B and others): score, pages passed, cost per page, time. Preliminary until every model has finished.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 30, default: 10 } }, additionalProperties: false },
    async run(_c, a) {
      const f = frontendView() as Json, ms = [...(f?.models ?? [])].filter((m: Json) => m.graded).sort((x: Json, y: Json) => y.score - x.score).slice(0, a.limit ?? 10);
      if (!ms.length) return { text: "No frontend results yet.", data: null };
      return { text: `Frontend design benchmark (${f.tasks?.length ?? 0} pages, judged by ${f.judges?.length ?? 0} models; ${ms.length < (f.models?.length ?? 0) ? "some models not finished yet" : "complete"}):\n` +
        ms.map((m: Json, i: number) => `${i + 1}. ${short(m.model)}: ${Math.round(100 * m.score)}% · ${m.passed}/${m.graded} pages passed · ${money(m.usd_per_page, 3)}/page · ~${Math.round(m.median_s)} s`).join("\n"),
        data: { tasks: f.tasks, ranking: ms.map((m: Json) => ({ model: m.model, score: m.score, passed: m.passed, graded: m.graded, usd_per_page: m.usd_per_page, median_s: m.median_s })) } };
    },
  },
  {
    name: "decision_model_results",
    description: "Our decision benchmark: how Jev, rules and ordinary models did on bounded decisions (job titles, provider specialty, reply intent, same person): accuracy, cost per decision, speed.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 40, default: 12 } }, additionalProperties: false },
    async run(_c, a) {
      const j = jevView() as Json, ms = [...(j?.methods ?? [])].filter((m: Json) => m.decisions).sort((x: Json, y: Json) => y.correct / y.decisions - x.correct / x.decisions || x.cost_per_decision - y.cost_per_decision).slice(0, a.limit ?? 12);
      if (!ms.length) return { text: "No decision results yet.", data: null };
      return { text: ms.map((m: Json, i: number) => `${i + 1}. ${short(m.method)}: ${Math.round((100 * m.correct) / m.decisions)}% right (${m.correct}/${m.decisions}) · ${money(1000 * (m.cost_per_decision ?? 0), 3)}/1k decisions · ${m.median_s ?? 0} s`).join("\n"),
        data: { methods: ms.map((m: Json) => ({ method: m.method, accuracy: +(m.correct / m.decisions).toFixed(3), decisions: m.decisions, usd_per_1k: +(1000 * (m.cost_per_decision ?? 0)).toFixed(4), median_s: m.median_s })) } };
    },
  },
  {
    name: "whats_new",
    description: "What changed lately: new models worth a look, big moves in the world rankings, and the models on the CEO's watchlist.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run(c) {
      const o = await view(c, "overview"), ch = (o?.changes ?? []).slice(0, 8), nw = (o?.new_models ?? []).slice(0, 6), wl = (o?.watch?.watch ?? []).slice(0, 6);
      return { text: [ch.length ? "Recent changes:\n" + ch.map((x: Json) => `• ${x.text}`).join("\n") : "", nw.length ? "New models:\n" + nw.map((m: Json) => `• ${m.id}: $${m.in_per_m}/$${m.out_per_m} per 1M`).join("\n") : "",
        wl.length ? "On the watchlist:\n" + wl.map((w: Json) => `• ${short(w.model)} vs ${short(w.compare)}: ${w.why}`).join("\n") : ""].filter(Boolean).join("\n\n") || "Nothing new.",
        data: { changes: ch, new_models: nw.map((m: Json) => ({ id: m.id, usd_in_per_1m: m.in_per_m, usd_out_per_1m: m.out_per_m })), watchlist: wl } };
    },
  },
  {
    name: "ask_jev",
    description: "Ask Jev (a decision model) a typed question about any text: yes/no, pick one of your options, or a score. Returns the answer with probabilities and confidence. Costs a tiny amount from the test budget; low confidence means a person should check.",
    inputSchema: { type: "object", properties: { text: { type: "string", description: "The text Jev should look at" }, question: { type: "string" },
      type: { type: "string", enum: ["yes_no", "pick_one", "score"] }, options: { type: "string", description: "For pick_one: comma-separated options. For score: comma-separated levels, lowest first." } },
      required: ["text", "question", "type"], additionalProperties: false },
    async run(_c, a) {
      const opts = String(a.options ?? "").split(",").map((x) => x.trim()).filter(Boolean);
      const q = a.type === "yes_no" ? { type: "noul", instructions: a.question } : a.type === "pick_one" ? { type: "choice", instructions: a.question, criteria: Object.fromEntries(opts.map((o) => [o.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 60) || "option", o])) }
        : { type: "score", instructions: a.question, criteria: opts };
      const qs = clean({ answer: q }); if (typeof qs === "string") return { text: qs, data: null };
      try {
        const r = await runJev(String(a.text).slice(0, 20000), qs), x = (r.answers as Json).answer ?? {};
        const txt = x.type === "noul" ? `Yes: ${Math.round(100 * x.noul)}% likely.` : x.type === "choice" ? `Answer: ${(qs.answer!.criteria as Json)[x.choice] ?? x.choice} (confidence ${Math.round(100 * (x.confidence ?? 0))}%).`
          : x.type === "score" ? `Score ${(+x.score).toFixed(2)} on 0–${opts.length - 1} (confidence ${Math.round(100 * (x.confidence ?? 0))}%).` : "Jev didn't answer.";
        const low = x.confidence != null && x.confidence < 0.6;
        return { text: txt + (low ? " Low confidence: have a person check." : "") + ` (${r.model}, ${r.seconds} s)`, data: { answer: x, model: r.model, seconds: r.seconds, needs_review: low } };
      } catch (e) { return { text: (e as Error).message, data: null }; }
    },
  },
];


async function handle(c: Context, msg: Json): Promise<Json | null> {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcErr(msg?.id, -32600, "Invalid Request");
  const isNote = msg.id === undefined;
  switch (msg.method) {
    case "initialize": {
      const want = msg.params?.protocolVersion;
      return rpc(msg.id, { protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    }
    case "ping": return rpc(msg.id, {});
    case "tools/list": return rpc(msg.id, { tools: TOOLS.filter((x) => toolAllowed(x.name, who(c)?.user.role ?? "admin")).map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: name === "ask_jev" } })) });
    case "tools/call": {
      const t = TOOLS.find((x) => x.name === msg.params?.name && toolAllowed(x.name, who(c)?.user.role ?? "admin"));
      if (!t) return rpcErr(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
      const args = msg.params?.arguments ?? {};
      for (const req of t.inputSchema.required ?? []) if (args[req] == null) return rpc(msg.id, { content: [{ type: "text", text: `Missing required argument: ${req}` }], isError: true });
      try {
        const out = await t.run(c, args);
        return rpc(msg.id, { content: [{ type: "text", text: out.text }], structuredContent: out.data ?? undefined, isError: false });
      } catch (e) {
        console.error(JSON.stringify({ level: "error", where: "mcp", tool: t.name, message: String(e) }));
        return rpc(msg.id, { content: [{ type: "text", text: "The hub couldn't answer that right now." }], isError: true });
      }
    }
    default:
      if (isNote) return null;   // notifications (e.g. notifications/initialized) need no reply
      return rpcErr(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}


export function registerMcp(app: Hono) {
  app.post("/mcp", async (c) => {
    const w = who(c);
    if (!w && process.env.HUB_AUTH !== "off") return c.json(rpcErr(null, -32001, "Send an API key: Authorization: Bearer hub_… (create one in My account → API keys)."), 401, { "WWW-Authenticate": 'Bearer realm="ai-model-hub"' });
    const origin = c.req.header("Origin");
    if (origin) { try { if (new URL(origin).host !== c.req.header("Host")) return c.json(rpcErr(null, -32600, "Origin not allowed"), 403); } catch { return c.json(rpcErr(null, -32600, "Origin not allowed"), 403); } }
    const body = await c.req.json().catch(() => undefined);
    if (body === undefined) return c.json(rpcErr(null, -32700, "Parse error"), 400);
    const msgs = Array.isArray(body) ? body : [body];
    for (const m of msgs) if (m?.method === "tools/call" && w) audit(w.user.email, "mcp.tool_call", { tool: m.params?.name, via: w.via });
    const t0 = Date.now(), all = await Promise.all(msgs.map((m) => handle(c, m)));
    if (w) msgs.forEach((m, i) => { if (m?.method === "tools/call") { const r = all[i] as Json | null;
      logCall({ key_id: w.keyId, user: w.user.email, via: w.via, kind: "mcp", what: String(m.params?.name ?? "?"), status: r?.error ? 404 : r?.result?.isError ? 400 : 200, ms: Date.now() - t0 }); } });
    const res = all.filter((x): x is Json => x !== null);
    if (!res.length) return c.body(null, 202);
    return c.json(Array.isArray(body) ? res : res[0]);
  });
  app.get("/mcp", (c) => c.json(rpcErr(null, -32000, "Use POST. This MCP server is stateless and does not open an event stream."), 405, { Allow: "POST" }));
  app.delete("/mcp", (c) => c.body(null, 405, { Allow: "POST" }));
}

export const TOOL_NAMES = () => TOOLS.map((t) => t.name);
