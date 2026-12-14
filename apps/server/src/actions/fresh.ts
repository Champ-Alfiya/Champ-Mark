/** ensure_fresh() for Champ: re-pull the OpenRouter catalog and world rankings when older than 30 minutes.
 *  The catalog/rankings refreshers are ported here from server.py (refresh_catalog_only, refresh_rankings,
 *  parse_decision_rankings, record_world_history) so Champ doesn't depend on the jobs module. */
import { join } from "node:path";
import { CACHE, DATA, OR, OR_SITE } from "../config";
import { nowIso } from "../lib/io";
import { pyRound } from "../lib/py";
import { cpSlice, pyDumps } from "../views/results/pyjson";
import { pyRe } from "../views/results/pyre";
import { appendJsonlPy, errStr, F, fetchPage, get, httpJsonPy, type J, jsonlRowsPy, or, pyFloatOf, readJsonSemi, truthy, writeJsonPy } from "./pyhelp";

const catalogEntry = (m: J) => {
  const p = or(get(m, "pricing"), {}) as J, a = or(get(m, "architecture"), {}) as J;
  const f = (v: unknown) => (v !== null && v !== "" && v !== undefined ? F(pyRound(pyFloatOf(v) * 1e6, 4)) : null);
  return { id: m.id, name: or(get(m, "name"), m.id), description: cpSlice(or(get(m, "description"), "") as string, 0, 900),
    in_per_m: f(get(p, "prompt")), out_per_m: f(get(p, "completion")), context: get(m, "context_length"),
    input: or(get(a, "input_modalities"), []), output: or(get(a, "output_modalities"), []), created: get(m, "created"),
    hugging_face_id: or(get(m, "hugging_face_id"), null),
    reasoning: ((get(m, "supported_parameters") ?? []) as unknown[]).includes("reasoning") };
};

/** Cheap, free check for new releases between the 6-hourly full refreshes. */
export async function refreshCatalogOnly(): Promise<J> {
  let cat: J[];
  try { cat = (await httpJsonPy(`${OR}/models`, null, undefined, 60)).data; if (cat === undefined) throw new Error("'data'"); }
  catch (e) { return { error: cpSlice(errStr(e), 0, 200) }; }
  const old = readJsonSemi<J>(join(CACHE, "catalog.json"), {});
  const models: J = get(old, "models", {});
  let added = 0;
  for (const m of cat) {
    if (m.id in models) continue;
    models[m.id] = catalogEntry(m);
    added += 1;
  }
  writeJsonPy(join(CACHE, "catalog.json"), { ...old, models, hot_checked: nowIso() });
  return { added };
}

export const RANKINGS_URL = OR_SITE + "/rankings/decisions";
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** OpenRouter's leaderboard page: slugs from the page's JSON-LD, request counts from its table. */
export function parseDecisionRankings(html: string): J {
  const t = html.replaceAll('\\"', '"');
  const items = [...t.matchAll(pyRe('"position":(\\d+),"name":"([^"]+)","item":"https://openrouter.ai/([^"]+)"', {}, true))];
  const week = pyRe("week beginning ([A-Z][a-z]{2} \\d{1,2}, \\d{4})").exec(t);
  const start = t.indexOf("Model rankings by");
  let text = (start >= 0 ? t.slice(start) : t).replace(pyRe("<[^>]+>", {}, true), " ");
  text = text.replace(pyRe("\\s+", {}, true), " ");
  const rows: J[] = [], seen = new Set<number>();
  for (const [, pos, name, slug] of items) {
    const p = parseInt(pos!, 10);
    if (!slug!.includes("/") || slug!.startsWith("rankings") || seen.has(p)) continue;
    seen.add(p);
    // re.escape output only adds backslashes before punctuation, which the translator accepts
    const m = pyRe(`\\b${pos} ${esc(name!)} \\S+ ([\\d.]+[KMBT]?) (?:requests|tokens)(?: processed)? ([+-]?\\d+%|new)`).exec(text);
    rows.push({ rank: p, name, model: slug, requests: m ? m[1] : null, change: m ? m[2] : null });
  }
  return { at: nowIso(), week: week ? week[1] : null, source: RANKINGS_URL, models: rows };
}

export async function refreshRankings(): Promise<string> {
  const out: string[] = [];
  for (const [url, fname, what] of [[RANKINGS_URL, "decision_rankings.json", "decision models"], [OR_SITE + "/rankings", "world_rankings.json", "models worldwide"]] as const) {
    try {
      const data = parseDecisionRankings(await fetchPage(url, "Mozilla/5.0 (champions-ai-hub)", 60));
      data.source = url;
      if (data.models.length) { writeJsonPy(join(CACHE, fname), data); out.push(`ok (${data.models.length} ${what})`); }
      else out.push(`${what}: page layout changed, kept the last copy`);
    } catch (e) {
      out.push(`${what}: error ${cpSlice(errStr(e), 0, 80)}`);
    }
  }
  return out.join("; ");
}

/** Keep every distinct world top-10 we see, so rank movement can be shown over time. */
export function recordWorldHistory() {
  const w = readJsonSemi<J>(join(CACHE, "world_rankings.json"), {});
  const snap = (get(w, "models", []) as J[]).map((r) => [r.rank, r.model, get(r, "requests"), get(r, "change")]);
  if (!snap.length) return;
  const hist = jsonlRowsPy("world_history.jsonl");
  if (hist.length && pyDumps(get(hist[hist.length - 1], "top")) === pyDumps(snap)) return;
  appendJsonlPy("world_history.jsonl", { at: nowIso(), week: get(w, "week"), top: snap });
}

/** Age in minutes of an ISO timestamp with a zone ("Z" or +hh:mm); naive or bad values count as very old (1e9). */
function ageMin(ts: unknown): number {
  if (!truthy(ts) || typeof ts !== "string") return 1e9;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)(Z|[+-]\d{2}:?\d{2})$/.exec(ts.trim() === ts ? ts : "");
  if (!m) return 1e9;
  const t = Date.parse(`${m[1]}T${m[2]}${m[3] === "Z" ? "Z" : m[3]}`);
  return Number.isNaN(t) ? 1e9 : (Date.now() - t) / 60000;
}

/** Re-pull the catalog (new releases, prices) and world rankings if they're older than maxAgeMin. */
export async function ensureFresh(maxAgeMin = 30): Promise<J> {
  const done: string[] = [];
  let cat = readJsonSemi<J>(join(CACHE, "catalog.json"), {});
  const age = ageMin(or(get(cat, "hot_checked"), get(cat, "at")));
  if (age > maxAgeMin) {
    try { await refreshCatalogOnly(); done.push("catalog"); } catch { /* ignore */ }
    try { await refreshRankings(); recordWorldHistory(); done.push("world rankings"); } catch { /* ignore */ }
  }
  cat = readJsonSemi<J>(join(CACHE, "catalog.json"), {});
  return { refreshed: done, catalog_checked: or(get(cat, "hot_checked"), get(cat, "at")) };
}
void DATA;
