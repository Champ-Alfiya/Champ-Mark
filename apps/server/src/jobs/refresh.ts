/** Data refresh (port of server.py's refresh family): catalog + company usage, world/decision/video rankings,
 *  provider endpoints, market change log, world history, and the two background loops (6-hourly refresh, 30-minute
 *  hot checker). Files are written exactly as server.py writes them. */
import { appendFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CACHE, DATA, EXCLUDE_KEYS, MGMT_KEY_FILE, OR, OR_SITE, REFRESH_SECONDS } from "../config";
import { HttpError, jsonlRows, keyFrom, nowIso, sleep } from "../lib/io";
import { pyRound, sortBy } from "../lib/py";
import { stackReport } from "../views/core";
import { cmpStr, cpSlice, pyFloat, pyLoads, pyStrip, pySum } from "../views/results/pyjson";
import { reFindall, reSearch, reSub } from "../views/results/pyre";
import { dumps, errStr, F, get, isFloat, item, loadsK, num, or, PyError, pyTime, readK, reEscape, truthy, writeJsonPy } from "./pyval";

type J = Record<string, any>;
const has = (o: object, k: string) => Object.hasOwn(o, k);
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const cache = (n: string) => join(CACHE, n);

/** float(v) for a string or a number. */
function toFloat(v: unknown): number {
  if (typeof v === "string") return pyFloat(v);
  if (typeof v === "number" || isFloat(v)) return num(v);
  if (typeof v === "boolean") return v ? 1 : 0;
  throw new PyError(`float() argument must be a string or a real number, not '${v === null ? "NoneType" : Array.isArray(v) ? "list" : "dict"}'`);
}

/** http_json() keeping int/float apart in the reply (same headers, retries and timeouts as io.httpJson). */
export async function httpK(url: string, key?: string | null, timeoutS = 60): Promise<any> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "champions-ai-hub/0.1" };
  if (key) headers.Authorization = "Bearer " + key;
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutS * 1000) });
      if (!r.ok) {
        const e = new HttpError(r.status, await r.text().catch(() => ""));
        if ([429, 500, 502, 503].includes(r.status) && attempt < 2) { last = e; await sleep(2000 * (attempt + 1)); continue; }
        throw e;
      }
      return loadsK(await r.text());
    } catch (e) {
      if (e instanceof HttpError) throw e;
      last = e;
      if (attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
  }
  throw last;
}

/** urllib GET of a web page with the browser-ish User-Agent, decoded as UTF-8 (errors replaced). */
async function fetchPage(url: string): Promise<string> {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (champions-ai-hub)" }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new HttpError(r.status, "");
  return new TextDecoder("utf-8").decode(await r.arrayBuffer());
}
/** _page(): the page with JSON-escaped quotes undone. */
const page = async (url: string) => (await fetchPage(url)).replaceAll('\\"', '"');

/** One catalog entry as refresh() stores it. */
function catalogEntry(m: J): J {
  const p = or(get(m, "pricing"), {}), a = or(get(m, "architecture"), {});
  const f = (v: unknown) => (v === null || v === undefined || v === "" ? null : F(pyRound(toFloat(v) * 1e6, 4)));
  const id = item(m, "id");
  return { id, name: or(get(m, "name"), id), description: cpSlice(or(get(m, "description"), "") as string, 0, 900),
    in_per_m: f(get(p, "prompt")), out_per_m: f(get(p, "completion")), context: get(m, "context_length"),
    input: or(get(a, "input_modalities"), []), output: or(get(a, "output_modalities"), []), created: get(m, "created"),
    hugging_face_id: or(get(m, "hugging_face_id"), null),
    reasoning: ((get(m, "supported_parameters") ?? []) as unknown[]).includes("reasoning") };
}

/** A Python number while summing: its value and whether Python holds it as a float. */
interface N { v: number; f: boolean }
const addN = (a: N, b: unknown, sign = 1): N => ({ v: a.v + sign * num(b), f: a.f || isFloat(b) });
const outN = (n: N) => (n.f ? F(n.v) : n.v);
/** `r.get(k) or 0` */
const or0 = (r: J, k: string) => or(get(r, k), 0);

// ------------------------------------------------------------------ refresh()
/** Pull catalog + company usage into cache/. Returns a status dict; never raises (except where server.py would). */
export async function refresh(reason = "scheduled"): Promise<J> {
  const status: J = { at: nowIso(), reason, catalog: "skipped", usage: "skipped" };
  try {
    const cat = item(await httpK(`${OR}/models`), "data") as J[];
    const models: J = {};
    for (const m of cat) models[item(m, "id")] = catalogEntry(m);
    writeJsonPy(cache("catalog.json"), { at: nowIso(), models });
    status.catalog = `ok (${Object.keys(models).length} models)`;
  } catch (e) {
    status.catalog = `error: ${cpSlice(errStr(e), 0, 120)}`;
  }

  const mk = keyFrom(MGMT_KEY_FILE, "OPENROUTER_MGMT_KEY");
  if (!mk) status.usage = "no management key";
  else {
    try {
      const activity = item(await httpK(`${OR}/activity`, mk), "data") as J[];
      const keys = item(await httpK(`${OR}/keys`, mk), "data") as J[];
      const credits = get(await httpK(`${OR}/credits`, mk), "data", {});
      const prev = readK<J>(cache("usage.json"), {});
      const firstSeen: J = get(prev, "first_seen", {});
      interface PM { usd: N; requests: number; in_tokens: number; out_tokens: number; days: Set<string>; keys: Set<string>; by_day: Map<string, N> }
      const perModel = new Map<string, PM>(), daily = new Map<string, N>();
      const day = (r: J) => cpSlice(item(r, "date"), 0, 10);
      const bump = (m: Map<string, N>, d: string, v: unknown, sign = 1) => m.set(d, addN(m.get(d) ?? { v: 0, f: false }, v, sign));
      for (const r of activity) {
        const m = item(r, "model");
        if (!perModel.has(m)) perModel.set(m, { usd: { v: 0, f: true }, requests: 0, in_tokens: 0, out_tokens: 0, days: new Set(), keys: new Set(), by_day: new Map() });
        const x = perModel.get(m)!;
        x.usd = addN(x.usd, or0(r, "usage"));
        x.requests += num(or0(r, "requests"));
        x.in_tokens += num(or0(r, "prompt_tokens"));
        x.out_tokens += num(or0(r, "completion_tokens"));
        x.days.add(day(r));
        bump(x.by_day, day(r), or0(r, "usage"));
        bump(daily, day(r), or0(r, "usage"));
      }
      // which team keys use which model (one call per key with recent spend)
      const excludedRows: J[] = [], byKey: J = {};
      for (const k of keys) {
        if (!(truthy(get(k, "usage_monthly")) || truthy(get(k, "usage_weekly")) || truthy(get(k, "usage_daily")))) {
          const u = get(k, "usage", 0);
          if (u === null) throw new PyError("'<=' not supported between instances of 'NoneType' and 'int'");
          if (num(u) <= 0) continue;
        }
        let rows: J[];
        try { rows = item(await httpK(`${OR}/activity?api_key_hash=${item(k, "hash")}`, mk), "data"); } catch { continue; }
        const name = item(k, "name") as string;
        if (EXCLUDE_KEYS.some((p) => p.test(name))) excludedRows.push(...rows);
        else {
          for (const r of rows) {
            if (perModel.has(item(r, "model"))) perModel.get(r.model)!.keys.add(pyStrip(name));
            const kn = pyStrip(name);
            byKey[kn] ??= {};
            byKey[kn][r.model] ??= { usd: F(0), requests: 0, last_seen: "" };
            const bk = byKey[kn][r.model];
            bk.usd = F(pyRound(num(bk.usd) + num(or0(r, "usage")), 4));
            bk.requests += num(or0(r, "requests"));
            const d = day(r);
            bk.last_seen = cmpStr(bk.last_seen, d) >= 0 ? bk.last_seen : d;
          }
        }
        await sleep(300);
      }
      let excludedUsd = 0;
      for (const r of excludedRows) {   // take benchmark/test traffic back out
        const x = perModel.get(item(r, "model"));
        if (!x) continue;
        x.usd = addN(x.usd, or0(r, "usage"), -1);
        x.requests -= num(or0(r, "requests"));
        x.in_tokens -= num(or0(r, "prompt_tokens"));
        x.out_tokens -= num(or0(r, "completion_tokens"));
        bump(x.by_day, day(r), or0(r, "usage"), -1);
        bump(daily, day(r), or0(r, "usage"), -1);
        excludedUsd += num(or0(r, "usage"));
      }
      for (const [m, x] of [...perModel]) if (!(x.requests > 0)) perModel.delete(m);
      const today = new Date().toISOString().slice(0, 10);
      const sortS = (xs: Iterable<string>) => [...xs].sort(cmpStr);
      const out: J = {};
      for (const [m, x] of perModel) {
        const days = sortS(x.days);
        if (!has(firstSeen, m)) firstSeen[m] = !truthy(prev) ? days[0] : today;
        out[m] = { usd: F(pyRound(x.usd.v, 4)), requests: x.requests, in_tokens: x.in_tokens, out_tokens: x.out_tokens,
          last_seen: days[days.length - 1], active_days: x.days.size, keys: sortS(x.keys), first_seen: firstSeen[m],
          avg_in_tokens: x.requests ? pyRound(x.in_tokens / x.requests) : 0,
          avg_out_tokens: x.requests ? pyRound(x.out_tokens / x.requests) : 0,
          by_day: Object.fromEntries([...x.by_day].sort((a, b) => cmpStr(a[0], b[0]))
            .map(([d, v]) => [d, v.v >= 0 ? outN({ v: pyRound(v.v, 4), f: v.f }) : 0])) };
      }
      const usds = Object.values(out).map((v: J) => num(v.usd));
      writeJsonPy(cache("usage.json"), {
        at: nowIso(), window: "last 30 days", models: out, first_seen: firstSeen,
        daily: [...daily].sort((a, b) => cmpStr(a[0], b[0])).map(([d, v]) => ({ date: d, usd: outN({ v: pyRound(v.v, 4), f: v.f }) })),
        total_usd: usds.length ? F(pyRound(pySum(usds, () => true), 2)) : 0,
        total_requests: Object.values(out).reduce((s: number, v: J) => s + v.requests, 0),
        credits: { total: get(credits, "total_credits"), used: get(credits, "total_usage") },
        team_keys: keys.length, excluded_test_usd: F(pyRound(excludedUsd, 2)), by_key: byKey,
        key_names: sortS(keys.map((k) => pyStrip(item(k, "name")))) });
      status.usage = `ok (${Object.keys(out).length} models in use)`;
    } catch (e) {
      status.usage = `error: ${cpSlice(errStr(e), 0, 120)}`;
    }
  }
  status.rankings = await refreshRankings(); recordWorldHistory();
  try { status.endpoints = await refreshEndpoints(); } catch (e) { status.endpoints = { error: cpSlice(errStr(e), 0, 200) }; }
  try { status.changes = marketChanges(); } catch (e) { status.changes = { error: cpSlice(errStr(e), 0, 200) }; }
  const hist = readK<J[]>(cache("refresh_log.json"), []);
  writeJsonPy(cache("refresh_log.json"), [...hist, status].slice(-50));
  console.log("refresh:", JSON.stringify(status));
  return status;
}

// ------------------------------------------------------------------ rankings pages
export const RANKINGS_URL = OR_SITE + "/rankings/decisions";
export const VIDEO_URL = OR_SITE + "/rankings/video";

/** OpenRouter's leaderboard pages: slugs from the page's JSON-LD, request counts from its table. */
export function parseDecisionRankings(html: string): J {
  const t = html.replaceAll('\\"', '"');
  const items = reFindall('"position":(\\d+),"name":"([^"]+)","item":"https://openrouter.ai/([^"]+)"', t);
  const week = reSearch("week beginning ([A-Z][a-z]{2} \\d{1,2}, \\d{4})", t);
  const start = t.indexOf("Model rankings by");
  let text = reSub("<[^>]+>", " ", start >= 0 ? t.slice(start) : t);
  text = reSub("\\s+", " ", text);
  const rows: J[] = [], seen = new Set<number>();
  for (const [, pos, name, slug] of items) {
    const n = Number.parseInt(pos!, 10);
    if (!slug!.includes("/") || slug!.startsWith("rankings") || seen.has(n)) continue;   // breadcrumbs and the repeated list
    seen.add(n);
    const m = reSearch(`\\b${pos} ${reEscape(name!)} \\S+ ([\\d.]+[KMBT]?) (?:requests|tokens)(?: processed)? ([+-]?\\d+%|new)`, text);
    rows.push({ rank: n, name, model: slug, requests: m ? m[1] : null, change: m ? m[2] : null });
  }
  return { at: nowIso(), week: week ? week[1] : null, source: RANKINGS_URL, models: rows };
}

export async function refreshRankings(): Promise<string> {
  const out: string[] = [];
  for (const [url, fname, what] of [[RANKINGS_URL, "decision_rankings.json", "decision models"],
    [OR_SITE + "/rankings", "world_rankings.json", "models worldwide"]] as const) {
    try {
      const data = parseDecisionRankings(await fetchPage(url));
      data.source = url;
      if (data.models.length) {
        writeJsonPy(cache(fname), data);
        out.push(`ok (${data.models.length} ${what})`);
      } else out.push(`${what}: page layout changed, kept the last copy`);
    } catch (e) {
      out.push(`${what}: error ${cpSlice(errStr(e), 0, 80)}`);
    }
  }
  return out.join("; ");
}

// ------------------------------------------------------------------ video generation: live ranking + per-second prices
/** json.JSONDecoder().raw_decode(s[idx:]): one JSON value at idx, trailing text ignored. Throws (ValueError) if invalid. */
export function rawDecode(s: string, idx: number): any {
  let i = idx;
  const c = s[i];
  if (c === "{" || c === "[") {
    let depth = 0;
    for (; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++; continue; }
      if (ch === "{" || ch === "[") depth++;
      else if (ch === "}" || ch === "]") { depth--; if (depth === 0) { i++; break; } }
    }
  } else if (c === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") i++; i++; }
  else { const m = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null|NaN|-?Infinity/y; m.lastIndex = i; const r = m.exec(s); if (!r) throw new PyError("Expecting value"); i += r[0].length; }
  pyLoads(s.slice(idx, i));   // validates with Python's grammar (throws on bad JSON)
  return loadsK(s.slice(idx, i));
}

/** Every 'share of spend' category block on the page (visual style AND domain). */
function spendCategories(html: string): J[] {
  const out: J[] = [], seen = new Set<string>();
  for (const m of html.matchAll(/"spend":\{"windowDays"/g)) {
    let obj: J;
    try { obj = rawDecode(html, m.index! + '"spend":'.length); } catch { continue; }
    for (const c of get(obj, "categories", []) as J[]) {
      if (seen.has(item(c, "value"))) continue;
      seen.add(c.value);
      out.push({ value: c.value, label: item(c, "label"), share: get(c, "shareOfTotal"),
        models: (get(c, "models", []) as J[]).map((x) => ({ model: reSub("-\\d{8}$", "", item(x, "model")), share: item(x, "share"), delta: get(x, "deltaPp") })) });
    }
  }
  return out;
}

/** Per-second price by resolution, from the model page's displayPricing (the API reports 0 for video models). */
async function videoPrice(mid: string): Promise<J | null> {
  const html = await page(`${OR_SITE}/${mid}`);
  const i = html.indexOf('"displayPricing":');
  if (i < 0) return null;
  let dp: any;
  try { dp = rawDecode(html, i + '"displayPricing":'.length); } catch { return null; }
  for (const e of (Array.isArray(dp) ? dp : Object.keys(dp ?? {})) as J[]) {
    if (typeof e !== "object" || e === null) throw new PyError("'str' object has no attribute 'get'");
    if (get(e, "unitLabel") === "/second") {
      const per: J = {};
      for (const t of or(get(e, "tiers"), []) as J[]) per[item(t, "sku_label")] = F(toFloat(item(t, "price")));
      return Object.keys(per).length ? per : { any: F(toFloat(item(e, "price"))) };
    }
  }
  return null;
}

export async function refreshVideo(forcePrices = false): Promise<J> {
  const html = await page(VIDEO_URL);
  const data = parseDecisionRankings(html);
  const cats = spendCategories(html);
  const old = readK<J>(cache("video_rankings.json"), {});
  const prices: J = get(old, "prices", {});
  const stale = forcePrices || pyTime() - num(or(get(old, "prices_ts"), 0)) > 6 * 3600;
  const ids = uniq([...(data.models as J[]).map((x) => x.model as string), ...cats.flatMap((c) => c.models.map((m: J) => m.model as string))]);
  for (const mid of ids) {
    if (stale || !has(prices, mid)) {
      try { prices[mid] = await videoPrice(mid); } catch { if (!has(prices, mid)) prices[mid] = null; }
    }
  }
  const out = { at: nowIso(), week: get(data, "week"), models: get(data, "models", []), categories: cats,
    prices, prices_ts: stale ? F(pyTime()) : get(old, "prices_ts"), source: VIDEO_URL };
  if (out.models.length) writeJsonPy(cache("video_rankings.json"), out);
  return { models: out.models.length, categories: cats.length };
}

// ------------------------------------------------------------------ provider endpoints (price, quantization)
/** Per-provider endpoints for the team's top models and the watchlist. Public API, no key. */
export async function refreshEndpoints(): Promise<J> {
  const used: J = get(readK<J>(cache("usage.json"), {}), "models", {});
  const ids: string[] = sortBy(Object.entries(used), ([, v]) => [-num(get(v, "usd", 0))]).map(([m]) => m).filter((m) => !m.includes(":"));
  const watch = readK<J[]>(join(DATA, "watchlist.json"), []);
  ids.push(...watch.map((w) => item(w, "model")));
  ids.push(...watch.filter((w) => truthy(get(w, "compare"))).map((w) => get(w, "compare")));
  const out: J = {};
  for (const mid of uniq(ids)) {
    const base = reSub("-\\d{4}$", "", mid);
    for (const cand of uniq([mid, base])) {
      let d: J;
      try { d = or(get(await httpK(`${OR}/models/${cand}/endpoints`, null, 30), "data"), {}); } catch { continue; }
      const eps = (get(d, "endpoints", []) as J[]).map((e) => {
        const pr = or(get(e, "pricing"), {});
        return { provider: get(e, "provider_name"), quant: (or(get(e, "quantization"), "unknown") as string).toLowerCase(),
          in_per_m: F(pyRound(toFloat(or(get(pr, "prompt"), 0)) * 1e6, 4)),
          out_per_m: F(pyRound(toFloat(or(get(pr, "completion"), 0)) * 1e6, 4)),
          cache_in_per_m: truthy(get(pr, "input_cache_read")) ? F(pyRound(toFloat(get(pr, "input_cache_read")) * 1e6, 4)) : null,
          context: get(e, "context_length"), uptime: get(e, "uptime_last_30m") };
      });
      if (eps.length) {
        out[mid] = { modalities: or(get(or(get(d, "architecture"), {}), "input_modalities"), []), endpoints: eps };
        break;
      }
    }
  }
  writeJsonPy(cache("endpoints.json"), { at: nowIso(), models: out });
  return { models: Object.keys(out).length };
}

// ------------------------------------------------------------------ market change log + world history
const shortId = (mid: string) => mid.split("/").pop()!;
const floatStr = (x: number) => dumps(F(x));   // str(float)

/** Compare this refresh with the last one and log what moved: market top 10, team stack, newer releases. */
export function marketChanges(): J {
  const st = stackReport() as J;
  const snap: J = { at: nowIso(),
    world: Object.fromEntries((st.world as J[]).map((w) => [w.model.split(":")[0], { rank: w.rank, name: w.name, we_use: w.we_use }])),
    team: Object.fromEntries((st.rows as J[]).slice(0, 10).map((r) => [r.model, F(pyRound(r.usd, 2))])),
    newer: Object.fromEntries((st.rows as J[]).filter((r) => truthy(r.newer)).map((r) => [r.model, r.newer.model])) };
  const prev = readK<J | null>(cache("market_snapshot.json"), null);
  writeJsonPy(cache("market_snapshot.json"), snap);
  if (!truthy(prev)) return { events: 0, note: "first snapshot" };
  const p = prev as J, ev: J[] = [];
  for (const [mid, w] of Object.entries(snap.world) as [string, J][]) {
    if (!has(item(p, "world"), mid)) ev.push({ type: "market_new", model: mid, text: `${w.name} entered the world top 10 at #${w.rank}` + (w.we_use ? "" : "; we don't use it") });
    else if (num(p.world[mid].rank) - w.rank >= 2) ev.push({ type: "market_up", model: mid, text: `${w.name} climbed to #${w.rank} worldwide (was #${dumps(p.world[mid].rank)})` });
  }
  for (const [mid, w] of Object.entries(p.world) as [string, J][]) {
    if (!has(snap.world, mid)) ev.push({ type: "market_out", model: mid, text: `${w.name} dropped out of the world top 10` + (truthy(w.we_use) ? " (we still use it)" : "") });
  }
  for (const mid of Object.keys(snap.team)) {
    if (!has(item(p, "team"), mid)) ev.push({ type: "team_new", model: mid, text: `${shortId(mid)} is now one of the team's 10 biggest models ($${floatStr(num(snap.team[mid]))} in 30 days)` });
  }
  for (const [mid, nid] of Object.entries(snap.newer) as [string, string][]) {
    if (get(item(p, "newer"), mid) !== nid) ev.push({ type: "newer", model: mid, text: `A newer version of ${shortId(mid)} is out: ${shortId(nid)}` });
  }
  appendFileSync(join(DATA, "market_changes.jsonl"), ev.map((e) => dumps({ at: snap.at, ...e }) + "\n").join(""));
  return { events: ev.length };
}

const plainNums = (v: unknown): unknown => (Array.isArray(v) ? v.map(plainNums) : isFloat(v) ? num(v) : v);

/** Keep every distinct world top-10 we see, so rank movement can be shown over time. */
export function recordWorldHistory() {
  const w = readK<J>(cache("world_rankings.json"), {});
  const snap = (get(w, "models", []) as J[]).map((r) => [item(r, "rank"), item(r, "model"), get(r, "requests"), get(r, "change")]);
  if (!snap.length) return;
  const hist = jsonlRows("world_history.jsonl");
  if (hist.length && JSON.stringify(plainNums(get(hist[hist.length - 1], "top"))) === JSON.stringify(plainNums(snap))) return;
  appendFileSync(join(DATA, "world_history.jsonl"), dumps({ at: nowIso(), week: get(w, "week"), top: snap }) + "\n");
}

// ------------------------------------------------------------------ hot topics: cheap catalog check + live rankings
export const HOT_CHECK_SECONDS = 30 * 60;

/** Cheap, free check for new releases between the 6-hourly full refreshes. */
export async function refreshCatalogOnly(): Promise<J> {
  let cat: J[];
  try { cat = item(await httpK(`${OR}/models`, null, 60), "data"); } catch (e) { return { error: cpSlice(errStr(e), 0, 200) }; }
  const old = readK<J>(cache("catalog.json"), {});
  const models: J = get(old, "models", {});
  let added = 0;
  for (const m of cat) {
    if (has(models, item(m, "id"))) continue;
    models[m.id] = catalogEntry(m);
    added += 1;
  }
  writeJsonPy(cache("catalog.json"), { ...old, models, hot_checked: nowIso() });
  return { added };
}

export async function hotChecker() {
  // first check right away if the world data is older than the interval (a restart shouldn't leave it stale)
  let age: number;
  try { age = pyTime() - statSync(cache("world_rankings.json")).mtimeMs / 1000; } catch { age = 1e9; }
  await sleep((age > HOT_CHECK_SECONDS ? 5 : HOT_CHECK_SECONDS - age) * 1000);
  for (;;) {
    await refreshCatalogOnly();
    try { await refreshRankings(); recordWorldHistory(); } catch (e) { console.log("rankings check failed:", errStr(e)); }
    try { await refreshVideo(); } catch (e) { console.log("video ranking check failed:", errStr(e)); }
    try { await refreshEndpoints(); } catch (e) { console.log("provider price check failed:", errStr(e)); }
    await sleep(HOT_CHECK_SECONDS * 1000);
  }
}

export async function refresher() {
  for (;;) {
    await sleep(REFRESH_SECONDS * 1000);
    await refresh("scheduled");
  }
}
