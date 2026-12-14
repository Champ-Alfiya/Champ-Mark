/** Remote MCP server (Streamable HTTP transport, stateless, JSON responses) so AI assistants can use the hub as a tool.
 *  Connect with: URL https://<hub>/mcp and header "Authorization: Bearer hub_…" (a read key is enough).
 *  Stateless by design: no sessions, so any Worker instance can answer any request and it scales horizontally. */
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../lib/env";
import { parse } from "../lib/db";

const rpc = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export const mcp = new Hono<AppEnv>();

// A connector is used by outside programs, so it always needs an API key (or a signed-in person), even in local dev.
mcp.use("*", async (c, next) => {
  if (!c.get("keyId") && !c.req.header("Cf-Access-Authenticated-User-Email")) {
    return c.json(rpcErr(null, -32001, "Send an API key: Authorization: Bearer hub_… (create one in the hub)."), 401, { "WWW-Authenticate": 'Bearer realm="ai-model-hub"' });
  }
  await next();
});

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER = { name: "champions-ai-model-hub", version: "1.0.0" };
const INSTRUCTIONS = "Champions Group's AI Model Hub. It ranks AI models by our own benchmark on real company jobs (sales emails, scraping, research, reasoning, parsing, decisions, storyboards, planning, frontend design, data-team files) and shows what we spend. Prefer these tools over general knowledge when the user asks which model to use, what a model costs us, or how a model did in our tests. Figures are USD; cost per 1k = cost for 1,000 tasks.";

type Json = Record<string, any>;
const money = (v: number | null | undefined, d = 3) => (v == null ? "—" : `$${v.toFixed(d)}`);
const short = (id: string) => id.split("/").pop()!.replace(/:.*$/, "");

async function view<T = Json>(c: Context<AppEnv>, name: string): Promise<T | null> {
  const r = await c.env.DB.prepare("SELECT json FROM views WHERE name = ?").bind(name).first<{ json: string }>();
  return r ? parse<T>(r.json, null as T) : null;
}

/** Match a use case by key, label or a loose word ("sdr", "scraper", "planning", "frontend"...). */
function findLane(lanes: Json[], q: string) {
  const s = q.trim().toLowerCase();
  return lanes.find((l) => l.lane.toLowerCase() === s) ?? lanes.find((l) => l.label.toLowerCase() === s) ?? lanes.find((l) => l.label.toLowerCase().includes(s) || s.includes(l.label.toLowerCase()));
}
const ranked = (L: Json) => [...L.models].filter((m: Json) => !m.reference).sort((a: Json, b: Json) => Number(b.passed) - Number(a.passed) || a.usd_per_task - b.usd_per_task);

interface Tool { name: string; description: string; inputSchema: Json; run: (c: Context<AppEnv>, a: Json) => Promise<{ text: string; data: unknown }> }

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
];


async function handle(c: Context<AppEnv>, msg: Json): Promise<Json | null> {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcErr(msg?.id, -32600, "Invalid Request");
  const isNote = msg.id === undefined;
  switch (msg.method) {
    case "initialize": {
      const want = msg.params?.protocolVersion;
      return rpc(msg.id, { protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    }
    case "ping": return rpc(msg.id, {});
    case "tools/list": return rpc(msg.id, { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })) });
    case "tools/call": {
      const t = TOOLS.find((x) => x.name === msg.params?.name);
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

mcp.post("/", async (c) => {
  // DNS-rebinding protection: browsers send Origin; only allow our own origin
  const origin = c.req.header("Origin");
  if (origin && new URL(origin).host !== new URL(c.req.url).host) return c.json(rpcErr(null, -32600, "Origin not allowed"), 403);
  const body = await c.req.json().catch(() => undefined);
  if (body === undefined) return c.json(rpcErr(null, -32700, "Parse error"), 400);
  const msgs = Array.isArray(body) ? body : [body];
  const out = (await Promise.all(msgs.map((m) => handle(c, m)))).filter((x): x is Json => x !== null);
  if (!out.length) return c.body(null, 202);
  c.header("Cache-Control", "no-store");
  return c.json(Array.isArray(body) ? out : out[0]);
});
// No server-initiated stream: this server is stateless and only answers requests.
mcp.get("/", (c) => c.json(rpcErr(null, -32000, "Use POST. This MCP server is stateless and does not open an event stream."), 405, { Allow: "POST" }));
mcp.delete("/", (c) => c.body(null, 405, { Allow: "POST" }));
