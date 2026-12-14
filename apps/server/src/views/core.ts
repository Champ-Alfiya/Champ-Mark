/** Group A (core views): overview, models, market, hot, video, queue/feedback/history reads. Ported from server.py. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BENCH, CACHE, DATA, LANES, REFERENCES } from "../config";
import { jsonlRows, mtime, readJson, readText } from "../lib/io";
import { median, pyRound, sortBy } from "../lib/py";
import { get } from "../routes";
import { csvDicts, fmt2, fmtComma, pyFloatStr, pyLines, pyMean, pySum } from "./core/pyext";

type J = Record<string, any>;

const TRIED_MAX_REQUESTS = 50, TRIED_MAX_USD = 0.05;
const QUANT_BITS: Record<string, number> = { fp4: 4, nvfp4: 4, mxfp4: 4, int4: 4, fp6: 6, fp8: 8, int8: 8, bf16: 16, fp16: 16, fp32: 32 };
const MAJOR_LABS = new Set(["openai", "anthropic", "google", "deepseek", "x-ai", "z-ai", "qwen", "moonshotai", "xiaomi", "minimax",
  "meta", "meta-llama", "mistralai", "tencent", "liquid", "nvidia", "amazon", "thinkingmachines", "stepfun"]);
const SCORES_CSV = join(BENCH, "results", "scores.csv");

const nn = <T>(v: T | undefined): T | null => (v === undefined ? null : v);
const stripDate = (m: string) => m.replace(/-\d{4}$/, "");
const shortId = (mid: string) => mid.split("/").pop()!;
const cache = <T>(name: string, fb: T) => readJson<T>(join(CACHE, name), fb);
const data = <T>(name: string, fb: T) => readJson<T>(join(DATA, name), fb);
/** Python `d.get(k, default)`: the default only when the key is absent. */
const pget = (d: J | null | undefined, k: string, dflt: any = null) => (d && k in d ? d[k] : dflt);
const utcDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ------------------------------------------------------------------ benchmark
export function benchmark(): { at: string | null; lanes: Record<string, J> } {
  if (!existsSync(SCORES_CSV)) return { at: null, lanes: {} };
  const rows = csvDicts(SCORES_CSV);
  const lanes: Record<string, Record<string, J>> = {};
  for (const r of rows) {
    if (r.model!.includes("@")) continue;   // precision variants are reported by quantBench()
    const L = (lanes[r.lane!] ??= {});
    const m = (L[r.model!] ??= { model: r.model, reference: REFERENCES.has(r.model!), tiers: {}, failed: [], runs: parseInt(r.runs!, 10),
      usd_per_task: parseFloat(r.usd_per_task!), median_s: parseFloat(r.median_s!), empty: parseInt(r.empty!, 10) });
    m.tiers[r.tier!] = r.mean !== "" && r.mean !== "None" ? pyRound(parseFloat(r.mean!), 3) : null;
    if (r.pass_all_runs !== "True") m.failed.push(r.tier);
  }
  // Decision making also counts the planning decision pack (chat models only)
  const plan: Record<string, J> = {};
  for (const m of readJson<J>(join(BENCH, "results", "planning", "scores.json"), {}).models ?? []) if (m.kind === "chat") plan[m.model] = m;
  for (const [mid, m] of Object.entries(lanes.DECISION ?? {})) {
    const pm = plan[mid];
    if (!pm) continue;
    m.planning_pack = Object.fromEntries(Object.entries(pm.tiers as J).map(([k, v]: [string, any]) => [k, { mean: nn(v.mean), passk: nn(v.passk) }]));
    for (const [k, v] of Object.entries(pm.tiers as J)) {
      if (!v.passk && !m.failed.includes(k)) {
        m.failed.push(k);
        (m.failed_why ??= []).push(`tier ${k} of the planning decision pack (mean ${pyFloatStr(v.mean)})`);
      }
    }
  }
  const out: Record<string, J> = {};
  for (const [lane, L] of Object.entries(lanes)) {
    const ms = Object.values(L);
    for (const m of ms) {
      m.passed = m.failed.length === 0;
      m.lowest = Math.min(...(Object.values(m.tiers) as (number | null)[]).filter((v): v is number => v !== null));
    }
    const cands = ms.filter((m) => !m.reference);
    const passers = sortBy(cands.filter((m) => m.passed), (m) => [m.usd_per_task, m.median_s]);
    const opus = ms.find((m) => m.model === "anthropic/claude-opus-5.5");
    out[lane] = { lane, ...(LANES[lane] ?? { label: lane, about: "", examples: [] }),
      best: passers[0]?.model ?? null, runner_up: passers.length > 1 ? passers[1]!.model : null,
      passed: passers.length, tested: cands.length,
      best_usd_per_task: passers.length ? passers[0]!.usd_per_task : null,
      opus_usd_per_task: opus ? opus.usd_per_task : null,
      models: sortBy(ms, (m) => [m.reference, !m.passed, m.usd_per_task]) };
  }
  return { at: utcDate(mtime(SCORES_CSV) * 1000), lanes: out };
}

const benchIds = (bench: Record<string, J>) => new Set(Object.values(bench).flatMap((L) => L.models.map((m: J) => m.model as string)));
const passesOf = (bench: Record<string, J>, mid: string) =>
  Object.values(bench).flatMap((L) => L.models.filter((m: J) => m.model === mid && m.passed).map(() => L.lane as string));

// ------------------------------------------------------------------ our stack vs the market
/** 'openai/gpt-4o-mini' -> ['openai', 'gpt-#-mini', 4]. */
function familyKey(mid: string): [string, string, number | null] {
  const i = mid.indexOf("/");
  if (i < 0) throw new Error("not enough values to unpack");
  const prov = mid.slice(0, i);
  const name = mid.slice(i + 1).replace(/-\d{4}$/, "").replace(/:.*$/s, "");
  const toks = name.split("-");
  for (let j = 1; j < toks.length; j++) {
    const m = /^v?(\d+(?:\.\d+)?)(o)?$/.exec(toks[j]!);
    if (m) return [prov, [...toks.slice(0, j), "#", ...toks.slice(j + 1)].join("-"), parseFloat(m[1]!)];
  }
  return [prov, name, null];
}

export function frontierView() {
  const f = data<J>("frontier.json", {});
  const cat: J = cache<J>("catalog.json", {}).models ?? {};
  const used: J = cache<J>("usage.json", {}).models ?? {};
  const bench = benchmark().lanes;
  const ids = benchIds(bench);
  const rows = (f.models ?? []).map((r: J) => {
    const mid = r.model as string, c = cat[mid] ?? {};
    const fam = Object.keys(used).filter((k) => k.split(":")[0] === mid || stripDate(k) === mid);
    const u = { usd: pySum(fam.map((k) => pget(used[k], "usd", 0))), requests: pySum(fam.map((k) => pget(used[k], "requests", 0))) };
    return { ...r, name: String(pget(c, "name", mid)).split(": ").pop(), in_per_m: nn(c.in_per_m), out_per_m: nn(c.out_per_m), context: nn(c.context),
      reference: REFERENCES.has(mid), we_use: u.requests > 0, usage: u, tested: ids.has(mid), passes: passesOf(bench, mid) };
  });
  return { source: nn(f.source), source_url: nn(f.source_url), as_of: nn(f.as_of), note: nn(f.note), models: rows };
}

// ------------------------------------------------------------------ watchlist + quantization
const endpointsOf = (mid: string): J | undefined => cache<J>("endpoints.json", {}).models?.[mid];

function quantSummary(mid: string) {
  const e = endpointsOf(mid);
  if (!e) return null;
  const eps: J[] = e.endpoints.filter((x: J) => x.out_per_m > 0);
  const groups: Record<string, J[]> = {};
  for (const x of eps) {
    const b = QUANT_BITS[x.quant];
    const g = b && b <= 4 ? "4-bit" : b && b <= 8 ? "6-8-bit" : b ? "16-bit" : "not stated";
    (groups[g] ??= []).push(x);
  }
  const cheapest = Object.fromEntries(Object.entries(groups).map(([g, v]) => [g, v.reduce((a, x) => (x.out_per_m < a.out_per_m ? x : a))]));
  const stated = eps.filter((x) => x.quant !== "unknown");
  return { providers: eps.length, modalities: e.modalities, mix: Object.fromEntries(Object.entries(groups).map(([g, v]) => [g, v.length])), cheapest,
    open_weights: new Set(eps.map((x) => x.provider)).size > 2 || stated.length > 0,
    median_out: eps.length ? median(eps.map((x) => x.out_per_m)) : null };
}

function quantRoutes(mid: string, u: J | undefined, bench?: J | null) {
  const e = endpointsOf(mid);
  if (!e || !u || Object.keys(u).length === 0 || !u.in_tokens) return null;
  const eps: J[] = e.endpoints.filter((x: J) => x.out_per_m > 0);
  if (!eps.length) return null;
  const tin = u.in_tokens, tout = u.out_tokens, paid = pget(u, "usd", 0);
  const withc = eps.filter((x) => x.cache_in_per_m !== undefined && x.cache_in_per_m !== null);
  let c = 0;
  if (withc.length) {   // estimate the cached share of input from what we actually paid
    const mi = median(withc.map((x) => x.in_per_m)), mc = median(withc.map((x) => x.cache_in_per_m)), mo = median(withc.map((x) => x.out_per_m));
    if (tin * (mi - mc) > 0) c = (tin * mi + tout * mo - paid * 1e6) / (tin * (mi - mc));
    c = Math.max(0, Math.min(0.97, c));
  }
  const passed: Record<string, J> = {};
  for (const k of ["q4", "q8"]) {
    const b = (bench ?? {})[k];
    if (b && Object.keys(b).length) for (const [prov] of b.providers ?? []) passed[prov] = { jobs: b.passed.length, of: b.tested };
  }
  const routes = eps.map((x) => {
    const cacheP = x.cache_in_per_m ?? null;
    const cc = cacheP !== null ? c : 0;
    const unc = tin * (1 - cc) * x.in_per_m / 1e6, cin = tin * cc * (cacheP || 0) / 1e6, out = tout * x.out_per_m / 1e6;
    return { provider: x.provider, quant: x.quant, bits: QUANT_BITS[x.quant] ?? null, uncached: pyRound(unc, 2), cached: pyRound(cin, 2),
      output: pyRound(out, 2), total: pyRound(unc + cin + out, 2), has_cache: cacheP !== null,
      prices: [x.in_per_m, cacheP, x.out_per_m], tested: passed[x.provider] ?? null };
  });
  return { paid: pyRound(paid, 2), in_tokens: tin, out_tokens: tout, cached_share: pyRound(c, 2), routes: sortBy(routes, (r) => [r.total]) };
}

/** Same model, different precision: jobs passed, cost and speed per precision variant. */
export function quantBench(): Record<string, J> {
  if (!existsSync(SCORES_CSV)) return {};
  const rows = csvDicts(SCORES_CSV);
  const variants = new Set(rows.filter((r) => r.model!.includes("@")).map((r) => r.model!.split("@")[0]!));
  const out: Record<string, J> = {};
  for (const base of variants) {
    const V: Record<string, { lanes: Record<string, boolean>; usd: number[]; secs: number[] }> = {};
    for (const r of rows) {
      const at = r.model!.indexOf("@");
      const mb = at < 0 ? r.model! : r.model!.slice(0, at), q = at < 0 ? "" : r.model!.slice(at + 1);
      if (mb !== base) continue;
      const v = (V[q || "default"] ??= { lanes: {}, usd: [], secs: [] });
      const L = r.lane! in v.lanes ? v.lanes[r.lane!]! : (v.lanes[r.lane!] = true);
      v.lanes[r.lane!] = L && r.pass_all_runs === "True";
      v.usd.push(parseFloat(r.usd_per_task!)); v.secs.push(parseFloat(r.median_s!));
    }
    out[base] = Object.fromEntries(Object.entries(V).map(([q, v]) => [q, {
      passed: Object.entries(v.lanes).filter(([, ok]) => ok).map(([l]) => l).sort(), tested: Object.keys(v.lanes).length,
      cost_per_1k: pyRound(1000 * pyMean(v.usd), 4), median_s: pyRound(median(v.secs), 1) }]));
  }
  // which providers actually served each precision run (a bad line stops the scan, like the original's try/except)
  const prov: Record<string, Map<string, number>> = {};
  for (const line of pyLines(join(BENCH, "results", "runlog.jsonl")) ?? []) {
    if (!line.includes("@q")) continue;
    let r: J;
    try { r = JSON.parse(line); } catch { break; }
    if (r.provider) { const m = (prov[r.model] ??= new Map()); m.set(r.provider, (m.get(r.provider) ?? 0) + 1); }
  }
  for (const [base, V] of Object.entries(out)) {
    for (const q of Object.keys(V)) {
      if (q !== "default") V[q].providers = sortBy([...(prov[`${base}@${q}`] ?? new Map()).entries()], (kv) => [-kv[1]]);
    }
  }
  return out;
}

// ------------------------------------------------------------------ hot topics
export function hotView() {
  const catAll = cache<J>("catalog.json", {});
  const cat: J = catAll.models ?? {};
  const used: J = cache<J>("usage.json", {}).models ?? {};
  const tested = benchIds(benchmark().lanes);
  const now = Date.now() / 1000;
  const H: Record<string, J> = {};
  const add = (mid0: string, score: number, kind: string, text: string) => {
    const mid = mid0.split(":")[0]!;
    if (tested.has(mid) || !(mid in cat) || !(cat[mid].output?.length ? cat[mid].output : ["text"]).includes("text")) return;
    const c = cat[mid];
    const h = (H[mid] ??= { model: mid, name: String(c.name).split(": ").pop(), score: 0, reasons: [], in_per_m: nn(c.in_per_m), out_per_m: nn(c.out_per_m),
      created: nn(c.created), we_use: mid in used, input: c.input?.length ? c.input : ["text"], open: Boolean(c.hugging_face_id) });
    h.score += score;
    h.reasons.push({ kind, text });
  };
  // 1. brand-new releases from major labs
  for (const [mid, c] of Object.entries<J>(cat)) {
    if (mid.includes(":") || !c.created || !MAJOR_LABS.has(mid.split("/")[0]!)) continue;
    const days = (now - c.created) / 86400, lab = mid.split("/")[0];
    if (days >= 0 && days <= 14 && (c.in_per_m || 0) >= 0) {
      const d = Math.trunc(days);
      add(mid, 60 - 3 * days, "new", days >= 1 ? `Released ${d} day${d !== 1 ? "s" : ""} ago by ${lab}` : `Released today by ${lab}`);
    }
  }
  // 2. the world's most-used models, especially rising ones
  for (const w of cache<J>("world_rankings.json", {}).models ?? []) {
    const ch: string = w.change || "";
    const rise = /^\+\d+%$/.test(ch) ? parseInt(ch.replace(/^[%+]+|[%+]+$/g, ""), 10) : 0;
    add(w.model, 25 + (11 - w.rank) * 2 + Math.min(rise, 100) / 2, rise >= 10 || ch === "new" ? "rising" : "market",
      `World #${w.rank} on OpenRouter` + (rise ? `, up ${rise}% this week` : ch === "new" ? " (new this week)" : ""));
  }
  // 3. newer versions of models we pay for
  for (const r of stackReport().rows) {
    if (r.newer) add(r.newer.model, 35 + Math.min(r.usd, 50) / 2, "newer", `Newer version of ${shortId(r.model)}, which we spend $${fmt2(r.usd)}/month on`);
  }
  // 4. leadership watchlist and explicit requests
  for (const w of data<J[]>("watchlist.json", [])) add(w.model, 50, "watch", `On ${w.by}'s watchlist`);
  for (const q of data<J[]>("benchmark_queue.json", [])) {
    if (pget(q, "kind", "model") === "model") add(q.model, 20, "asked", `Asked for by ${q.by || "someone"}`);
  }
  // 5. models the team really uses with no results
  for (const [mid, u] of Object.entries<J>(used)) {
    const usd = pget(u, "usd", 0), req = pget(u, "requests", 0);
    if (usd >= 0.05 || req >= 50) add(mid, 10 + Math.min(usd * 20, 30), "team", `Team uses it: ${fmtComma(u.requests)} requests, $${fmt2(u.usd)} in 30 days`);
  }
  const hot = sortBy(Object.values(H), (h) => [-h.score]);
  return { checked: catAll.hot_checked || catAll.at || null, models: hot.slice(0, 24) };
}

export function benchStats() {
  let calls = 0, spent = 0;
  const models = new Set<string>(), tasks = new Set<unknown>();
  for (const f of [join(BENCH, "results", "runlog.jsonl"), join(BENCH, "results", "jev", "runlog.jsonl"), join(BENCH, "results", "vision", "runlog.jsonl")]) {
    for (const line of pyLines(f) ?? []) {
      const r: J = JSON.parse(line);
      const st = pget(r, "status", "ok");
      if (r.error || String(st === null ? "None" : st).startsWith("ERR")) continue;
      calls += 1;
      spent += r.cost_usd || r.cost || 0;
      const mm: string = r.model || pget(r, "method", "");
      models.add(mm.split("@")[0]!.replaceAll("dm:", "").replaceAll("llm:", ""));
      tasks.add(r.task || nn(r.record));
    }
  }
  for (const x of ["rule", "jev", ""]) models.delete(x);
  return { calls, models: models.size, tasks: tasks.size, spent: pyRound(spent, 2) };
}

// ------------------------------------------------------------------ market
function tokensNum(v: unknown) {
  const m = /^([\d.]+)\s*([KMBT]?)/.exec(String(v || ""));
  return m ? parseFloat(m[1]!) * ({ "": 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 } as Record<string, number>)[m[2]!]! : 0;
}
function pctNum(v: unknown) {
  const m = /^([+-]?\d+)%/.exec(String(v || ""));
  return m ? parseInt(m[1]!, 10) : null;
}

export function marketActions() {
  const st: Record<string, J> = {};
  for (const r of jsonlRows("market_actions.jsonl")) {
    if (r.action === "cancel") delete st[r.model]; else st[r.model] = r;
  }
  return st;
}

export function marketView() {
  const S = stackReport();
  const rows: J[] = S.rows ?? [], world: J[] = S.world ?? [];
  const wtot = pySum(world.map((w) => tokensNum(w.requests))) || 1;
  const spend = pySum(rows.map((r) => r.usd)) || 1;
  const hist = jsonlRows("world_history.jsonl");
  const prev: Record<string, number> = {};
  for (const [rk, m] of hist.length >= 2 ? hist[hist.length - 2]!.top : []) prev[m] = rk;
  const trail: Record<string, number[]> = {};
  for (const h of hist.slice(-12)) for (const [rk, m] of h.top) (trail[m] ??= []).push(rk);
  const base = (m: string) => stripDate(m.split(":")[0]!);
  const ours: Record<string, J> = Object.fromEntries(rows.map((r) => [r.model, r]));
  const items: Record<string, J> = {};
  for (const w of world) {
    const r = ours[w.model] || ours[base(w.model)];
    const key = r ? r.model : w.model;
    items[key] = { model: key, world_name: w.name, world_rank: w.rank, world_share: tokensNum(w.requests) / wtot,
      world_tokens: nn(w.requests), change: pctNum(w.change), prev_rank: prev[w.model] ?? null,
      trail: trail[w.model] ?? [], tested: nn(w.tested), passes: (w.passes || []).length,
      in_per_m: nn((w.catalog || {}).in_per_m), out_per_m: nn((w.catalog || {}).out_per_m) };
  }
  for (const r of [...sortBy(rows, (r) => [-r.usd]).slice(0, 6), ...rows.filter((r) => r.model in items)]) {
    const it = (items[r.model] ??= { model: r.model, world_rank: null, world_share: 0, change: null });
    const ch = r.cheaper || {};
    Object.assign(it, { usd: pyRound(r.usd, 2), our_share: r.usd / spend, verdict: nn(r.verdict), save_month: nn(ch.save_month), cheaper: nn(ch.model),
      fails: (r.fails || []).length,
      newer: r.newer !== null && typeof r.newer === "object" && !Array.isArray(r.newer) ? nn(r.newer.model) : nn(r.newer) });
  }
  for (const it of Object.values(items)) {
    if (!("usd" in it)) it.usd = 0;
    if (!("our_share" in it)) it.our_share = 0;
    const ch = it.change, mine = it.usd > 0;
    if (mine && ((it.save_month || 0) >= 1 || (ch !== null && ch !== undefined && ch <= -15))) it.flag = "waste";
    else if (!mine && ((ch !== null && ch !== undefined && ch >= 5) || (it.prev_rank && it.prev_rank > it.world_rank))) it.flag = "missing";
    else if (mine && it.world_rank) it.flag = "aligned";
    else it.flag = mine ? "ours" : "world";
  }
  const lst = sortBy(Object.values(items), (x) => [x.world_rank || 99, -x.usd]);
  const aligned = pySum(lst.filter((x) => x.usd && x.world_rank).map((x) => x.usd));
  const waste = lst.filter((x) => x.flag === "waste");
  return { checked_at: nn(cache<J>("world_rankings.json", {}).at), week: nn(S.world_week), source: nn(S.world_source), spend: pyRound(spend, 2), rows: lst,
    snapshots: hist.length, aligned_share: aligned / spend, waste_usd: pyRound(pySum(waste.map((x) => x.save_month || 0)), 2),
    waste_spend: pyRound(pySum(waste.map((x) => x.usd)), 2), missing: lst.filter((x) => x.flag === "missing").map((x) => x.model),
    summary: S.summary ?? {}, changes: jsonlRows("market_changes.jsonl").slice(-12).reverse(), actions: marketActions(),
    history: hist.slice(-8).map((h) => ({ at: h.at, week: nn(h.week), top: h.top })) };
}

export function watchView() {
  const cat: J = cache<J>("catalog.json", {}).models ?? {};
  const used: J = cache<J>("usage.json", {}).models ?? {};
  const front: J = Object.fromEntries((data<J>("frontier.json", {}).models ?? []).map((r: J) => [r.model, r]));
  const bench = benchmark().lanes;
  const ids = benchIds(bench);
  const queue = new Set(data<J[]>("benchmark_queue.json", []).map((q) => q.model));
  const card = (mid: string) => {
    const c = cat[mid] ?? {};
    return { model: mid, name: String(pget(c, "name", mid)).split(": ").pop(), in_per_m: nn(c.in_per_m), out_per_m: nn(c.out_per_m),
      context: nn(c.context), input: pget(c, "input", []), created: nn(c.created), external: front[mid] ?? null,
      usage: used[mid] ?? null, tested: ids.has(mid), passes: passesOf(bench, mid), queued: queue.has(mid), quant: quantSummary(mid) };
  };
  const watch = data<J[]>("watchlist.json", []).map((w) => ({ ...w, a: card(w.model), b: w.compare ? card(w.compare) : null }));
  const quant: J[] = [], qb = quantBench();
  for (const [mid, u] of sortBy(Object.entries<J>(used), (kv) => [-pget(kv[1], "usd", 0)])) {
    const q = quantSummary(mid);
    // open-weight models only: closed models cost the same list price at every host
    if (q && q.providers >= 2 && ["4-bit", "6-8-bit", "16-bit"].some((g) => g in q.mix)) {
      quant.push({ model: mid, usd: pget(u, "usd", 0), requests: pget(u, "requests", 0), ...q, bench: qb[mid] ?? null, routes: quantRoutes(mid, u, qb[mid]) });
    }
  }
  return { watch, quant: quant.filter((x) => x.routes), endpoints_at: nn(cache<J>("endpoints.json", {}).at) };
}

export function stackReport() {
  const cat: J = cache<J>("catalog.json", {}).models ?? {};
  const world = cache<J>("world_rankings.json", {});
  const models = modelsView();
  const bench = benchmark().lanes;
  const textLanes = Object.keys(bench).filter((k) => k !== "DESIGN");
  // per benchmarked candidate: lane -> [usd_per_task, passed, reference]
  const cost: Record<string, Record<string, [number, boolean, boolean]>> = {};
  for (const L of Object.values(bench)) for (const m of L.models) (cost[m.model] ??= {})[L.lane] = [m.usd_per_task, m.passed, m.reference];
  const worldRank: Record<string, J> = {};
  for (const r of world.models ?? []) { const k = stripDate(r.model.split(":")[0]); if (!(k in worldRank)) worldRank[k] = r; }
  const famIndex = new Map<string, [number, number, string][]>();
  for (const [cid, c] of Object.entries<J>(cat)) {
    if (cid.includes(":")) continue;   // ":batch", ":free" are billing variants, not newer models
    const [prov, fam, ver] = familyKey(cid);
    if (ver !== null) { const k = prov + "\0" + fam; if (!famIndex.has(k)) famIndex.set(k, []); famIndex.get(k)!.push([ver, c.created || 0, cid]); }
  }
  const now = Date.now() / 1000;
  const rows: J[] = [];
  const used = models.filter((m) => m.usage && Object.keys(m.usage).length && m.usage.usd >= TRIED_MAX_USD && (m.status === "tested" || m.status === "needs"));
  const total = pySum(models.filter((m) => m.usage && Object.keys(m.usage).length).map((m) => m.usage.usd)) || 1;
  for (const m of used) {
    const mid: string = m.id, usd: number = m.usage.usd;
    const c = cat[mid] || cat[stripDate(mid)] || {};
    const created = c.created ?? null;
    const row: J = { model: mid, usd, share: usd / total, requests: m.usage.requests,
      age_days: created ? Math.trunc((now - created) / 86400) : null,
      best_for: m.best_for, passes: m.passes, fails: m.fails.map((f: J) => f.lane), benchmarked: m.benchmarked, world: worldRank[stripDate(mid)] ?? null };
    // newer version in the same family, released later
    const [prov, fam, ver] = familyKey(mid);
    const newer = (famIndex.get(prov + "\0" + fam) ?? []).filter((x) => ver !== null && x[0] > ver && x[1] > (created || 0));
    if (newer.length) {
      const [, cr, nid] = newer.reduce((a, x) => (cmpTuple(x, a) > 0 ? x : a));
      row.newer = { model: nid, age_days: cr ? Math.trunc((now - cr) / 86400) : null, tested: nid in cost,
        passes: Object.entries(cost[nid] ?? {}).filter(([, v]) => v[1]).map(([l]) => l) };
    }
    // cheapest benchmarked model that passed every job this one passed, for less
    const own = cost[mid] ?? {};
    const need = textLanes.filter((l) => (own[l] ?? [0, false, false])[1]);
    const avgIn = m.usage.avg_in_tokens || 0;
    if (need.length) {
      const mine = pyMean(need.map((l) => own[l]![0]));
      let best: [string, number] | null = null;
      for (const [cid, cl] of Object.entries(cost)) {
        if (cid === mid || Object.values(cl).some((v) => v[2])) continue;
        const ctx = (cat[cid] || {}).context || 0;
        if (ctx && ctx < 2 * avgIn) continue;   // can't read the team's real request size with room to spare
        if (need.every((l) => (cl[l] ?? [0, false])[1])) {
          const theirs = pyMean(need.map((l) => cl[l]![0]));
          if (theirs < mine && (best === null || theirs < best[1])) best = [cid, theirs];
        }
      }
      row.own_cost_per_1k = pyRound(mine * 1000, 4);
      if (best && mine / best[1] >= 1.5) {
        row.cheaper = { model: best[0], cost_per_1k: pyRound(best[1] * 1000, 4), times: pyRound(mine / best[1], 1), jobs: need,
          save_month: pyRound(usd * (1 - best[1] / mine), 2) };
      }
    }
    // verdict: code decides, from the evidence above
    const bestFor = m.best_for.length > 0;
    if (!m.benchmarked) { row.verdict = "test"; row.why = "The team pays for it but we have no test results."; }
    else if (row.cheaper && !bestFor) {
      row.verdict = "switch";
      row.why = `${shortId(row.cheaper.model)} passed every job this one passed, about ${pyFloatStr(row.cheaper.times)}× cheaper per task. Try it on real work before switching.`;
    } else if (row.newer && !bestFor) { row.verdict = "upgrade"; row.why = `A newer version, ${shortId(row.newer.model)}, is out.`; }
    else if (bestFor) { row.verdict = "keep"; row.why = "Best value in our tests for " + m.best_for.map((l: string) => LANES[l]!.label).join(", ") + "."; }
    else if (row.cheaper) { row.verdict = "switch"; row.why = "A cheaper model passed the same jobs."; }
    else { row.verdict = "keep"; row.why = "No cheaper model passed the same jobs in our tests."; }
    rows.push(row);
  }
  const withUsage = models.filter((m) => m.usage && Object.keys(m.usage).length);
  const ours = new Set([...withUsage.map((m) => stripDate(m.id)), ...withUsage.map((m) => m.id as string)]);
  const tested = benchIds(bench);
  const worldRows: J[] = (world.models ?? []).map((r: J) => {
    const base: string = r.model.split(":")[0];
    const cc = cat[base] || cat[stripDate(base)] || {};
    return { ...r, we_use: ours.has(base) || ours.has(stripDate(base)), tested: tested.has(base),
      passes: Object.entries(cost[base] ?? {}).filter(([, v]) => v[1]).map(([l]) => l),
      catalog: Object.fromEntries(["description", "in_per_m", "out_per_m", "context", "created", "input"].map((k) => [k, cc[k] ?? null])) };
  });
  const sw = rows.filter((r) => r.verdict === "switch");
  return { rows, world: worldRows, world_week: nn(world.week), world_source: nn(world.source),
    summary: { models: rows.length, spend: pyRound(pySum(rows.map((r) => r.usd)), 2), switch: sw.length,
      switch_usd: pyRound(pySum(sw.map((r) => r.usd)), 2), save_month: pyRound(pySum(sw.map((r) => pget(r.cheaper, "save_month", 0))), 2),
      outdated: rows.filter((r) => r.newer).length, outdated_usd: pyRound(pySum(rows.filter((r) => r.newer).map((r) => r.usd)), 2),
      untested: rows.filter((r) => r.verdict === "test").length, world_missing: worldRows.filter((w) => !w.we_use).length } };
}

/** Python tuple comparison for (float, int, str). */
function cmpTuple(a: [number, number, string], b: [number, number, string]) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

// ------------------------------------------------------------------ merged views
function benchStatus(mid: string, c: J, u: J | undefined, benchmarked: boolean) {
  if (benchmarked) return "tested";
  if (mid.startsWith("typesafe/jev")) return "na_decision";
  if (mid.includes("embedding")) return "na_embedding";
  const out = c.output || [];
  if (out.length && !out.includes("text")) return "na_media";
  if (!Object.keys(c).length) return "unlisted";
  if (u && Object.keys(u).length && (u.requests >= TRIED_MAX_REQUESTS || u.usd >= TRIED_MAX_USD)) return "needs";
  return "tried";
}

function videosAll(): Record<string, J[]> {
  const v = data<J>("videos.json", {});
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? x : [{ ...x, status: "checked" }]]));
}

export function decisionScores() {
  const s = readJson<J>(join(BENCH, "results", "jev", "summary.json"), {});
  const out: Record<string, J> = {};
  for (const m of s.methods ?? []) {
    const mid = m.method === "jev" ? "typesafe/jev-1.14" : m.method.startsWith("dm:") ? m.method.slice(3) : null;
    if (mid) {
      const p = m.policy || {};
      out[mid] = { correct: m.correct, decisions: m.decisions, confident_mistakes: Object.keys(p).length ? (p.high_conf_errors ?? []).length : null };
    }
  }
  return out;
}

export const feedbackRows = () => jsonlRows("feedback.jsonl");

export function modelsView(): J[] {
  const cat: J = cache<J>("catalog.json", {}).models ?? {};
  const used: J = cache<J>("usage.json", {}).models ?? {};
  const bench = benchmark().lanes;
  const videos = videosAll(), dscores = decisionScores(), fb = feedbackRows();
  const queue = new Set(data<J[]>("benchmark_queue.json", []).map((q) => q.model));
  const ids = new Set([...Object.keys(used), ...benchIds(bench)]);
  const today = Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  const out: J[] = [];
  for (const mid of ids) {
    const c: J = cat[mid] || cat[stripDate(mid)] || {};
    const Ls = Object.values(bench);
    const u: J | undefined = used[mid];
    const first = (u || {}).first_seen;
    const benchmarked = Ls.some((L) => L.models.some((m: J) => m.model === mid));
    const mf = fb.filter((r) => r.model === mid);
    out.push({ id: mid, name: pget(c, "name", mid), provider: mid.split("/")[0], in_per_m: nn(c.in_per_m), out_per_m: nn(c.out_per_m), context: nn(c.context),
      input: pget(c, "input", []), output: pget(c, "output", []), description: pget(c, "description", ""),
      usage: u ?? null, benchmarked, reference: REFERENCES.has(mid),
      status: mid.startsWith("fish-audio/") && !benchmarked ? "na_media" : benchStatus(mid, c, u, benchmarked),
      best_for: Ls.filter((L) => L.best === mid).map((L) => L.lane),
      passes: passesOf(bench, mid),
      fails: Ls.flatMap((L) => L.models.filter((m: J) => m.model === mid && !m.passed).map((m: J) => ({ lane: L.lane, tiers: m.failed }))),
      new: Boolean(first) && (today - Date.parse(first + "T00:00:00Z")) / 86400000 <= 7,
      videos: videos[mid] ?? [], decision: dscores[mid] ?? null, queued: queue.has(mid),
      feedback: { count: mf.length, avg: mf.length ? pyRound(pyMean(mf.map((r) => r.rating)), 2) : null } });
  }
  return sortBy(out, (m) => [-pget(m.usage || {}, "usd", 0), m.id]);
}

export function videoView() {
  const V = cache<J>("video_rankings.json", {});
  const cats: Record<string, J> = Object.fromEntries((V.categories ?? []).map((c: J) => [c.value, c]));
  const share = (cat: string, mid: string) => {
    const c = cats[cat] || Object.values(cats).find((x) => String(x.label).toLowerCase().startsWith(cat));
    return ((c || {}).models ?? []).find((m: J) => m.model === mid)?.share ?? null;
  };
  const rows = (V.models ?? []).map((x: J) => {
    const pr: Record<string, number> = (V.prices || {})[x.model] || {};
    const vals = Object.values(pr);
    const p720 = pr["720p"] || pr["768p"] || pr.any || (vals.length ? Math.min(...vals) : null);
    return { ...x, price_720p_s: p720, prices: pr, clip_10s: p720 ? pyRound(p720 * 10, 2) : null,
      marketing_share: share("marketing", x.model), photoreal_share: share("photoreal", x.model) };
  });
  return { at: nn(V.at), week: nn(V.week), rows, source: nn(V.source), categories: (V.categories ?? []).map((c: J) => ({ label: c.label, share: c.share })) };
}

export function overviewView() {
  const use = cache<J>("usage.json", {});
  const b = benchmark();
  const models = modelsView();
  const log = cache<J[] | null>("refresh_log.json", []);
  return { benchmark_at: b.at, lanes: Object.values(b.lanes),
    usage: Object.fromEntries(["at", "window", "total_usd", "total_requests", "credits", "daily", "team_keys", "excluded_test_usd"].map((k) => [k, use[k] ?? null])),
    new_models: models.filter((m) => m.status === "needs"),
    decision_rankings: cache<J>("decision_rankings.json", {}), decision_scores: decisionScores(),
    stack: stackReport(), frontier: frontierView(), watch: watchView(), bench_stats: benchStats(),
    changes: jsonlRows("market_changes.jsonl").slice(-15).reverse(), last_refresh: nn(cache<J>("market_snapshot.json", {}).at),
    refresh: (log && log.length ? log : [null])[(log && log.length ? log : [null]).length - 1] };
}

// ------------------------------------------------------------------ queue
const pad = (n: number) => String(n).padStart(2, "0");

/** Live progress of a running benchmark: calls finished, calls planned, money spent so far. */
function benchProgress(item: J) {
  let total: number | null = null;
  const m = /^(\d+) calls to make/m.exec(readText(join(CACHE, item.log ?? "")));
  if (m) total = parseInt(m[1]!, 10);
  // the run log stamps local time; the queue stamps UTC
  let started = "";
  const s = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/.exec(String(item.started ?? ""));
  if (s) {
    const d = new Date(Date.UTC(+s[1]!, +s[2]! - 1, +s[3]!, +s[4]!, +s[5]!, +s[6]!));
    started = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  let done = 0, spent = 0;
  for (const line of pyLines(join(BENCH, "results", "runlog.jsonl")) ?? []) {
    if (!line.includes(item.model)) continue;
    let r: J;
    try { r = JSON.parse(line); } catch { break; }
    if (r.model === item.model && pget(r, "time", "") >= started) { done += 1; spent += r.cost_usd || 0; }
  }
  return { done, total, spent: pyRound(spent, 4) };
}

export function queueView() {
  const q = data<J[]>("benchmark_queue.json", []);
  const tested = benchIds(benchmark().lanes);
  for (const x of q) {   // older entries: infer the kind
    if (!("kind" in x)) x.kind = String(pget(x, "why", "") ?? "None").startsWith("Requested from advisor") ? "job" : "model";
    x.already_tested = x.kind === "model" && tested.has(x.model) && x.status !== "done";
    if (x.status === "running") x.progress = benchProgress(x);
  }
  return q;
}

get("/api/overview", () => overviewView());
get("/api/models", () => modelsView());
get("/api/market", () => marketView());
get("/api/hot", () => hotView());
get("/api/video", () => videoView());
get("/api/feedback", () => feedbackRows().slice(-200));
get("/api/history", () => jsonlRows("advice_history.jsonl").slice(-200));
get("/api/queue", () => queueView());
