/** Copied from apps/server/src/views/results/obench.ts (verified there against Python on 2,800 cases).
 *  Faithful port of ~/llm-benchmark/obench.py's text scorer (score_text and what it calls) and outfile().
 *  Pure functions over a model's output text and a task's checks; values come from pyLoads so Python's
 *  int/float/str() behaviour is kept. If obench.py's scoring changes, this file must change with it. */
import { join } from "node:path";
import { BENCH } from "./env";
import { pyRound } from "./py";
import { cpLen, cpSlice, pyFloat, pyLoadsOrNull, pyNum, pyStr, pyStrip, pySplit, pySum, pyTruthy, type PyVal, ValueError } from "./pyjson";
import { reFindall, reSearch, reSub } from "./pyre";

type Dict = Map<string, PyVal>;
const isDict = (v: unknown): v is Dict => v instanceof Map;
const get = (d: PyVal | undefined, k: string): PyVal | undefined => (isDict(d) ? d.get(k) : undefined);
const S = { s: true };

const OUTS = join(BENCH, "results", "outputs");
const slug = (m: string) => m.replaceAll("/", "_").replaceAll(":", "_");
export const outfile = (taskId: string, model: string, run: unknown, kind = "text") =>
  join(OUTS, `${taskId}__${slug(model)}__${kind}r${pyStr(run)}.md`);

const stripThink = (text: string) => reSub("<think>.*?</think>", "", text, S).split("</think>").at(-1)!;

export function parseJson(text: string | null): PyVal | undefined {
  let t = stripThink(text || "");
  t = reSub("```(?:json)?", "", t);
  for (const [opener, closer] of [["{", "}"], ["[", "]"]] as const) {
    const i = t.indexOf(opener), j = t.lastIndexOf(closer);
    if (i !== -1 && j > i) {
      const v = pyLoadsOrNull(t.slice(i, j + 1));
      if (v !== undefined) return v;
    }
  }
  return undefined;   // None
}

const CITY: Record<string, string> = { bangalore: "bengaluru" };
const NULLS = new Set(["", "null", "None", "N/A", "n/a"]);
type Norm = string | number | boolean | null;

export function norm(v: PyVal | undefined, how: PyVal | undefined): Norm {
  if (how === "null") return v === null || v === undefined || (typeof v === "string" && NULLS.has(v)) ? null : "NOT-NULL";
  if (v === null || v === undefined) return null;
  if (how === "bool") {
    if (typeof v === "boolean") return v;
    return ({ true: true, yes: true, false: false, no: false } as Record<string, boolean>)[pyStrip(pyStr(v)).toLowerCase()] ?? null;
  }
  if (how === "num") {
    try { return pyRound(pyFloat(reSub("[^\\d.\\-]", "", pyStr(v))), 2); } catch (e) { if (e instanceof ValueError) return null; throw e; }
  }
  if (how === "digits") {
    const d = reSub("\\D", "", pyStr(v));
    return cpLen(d) >= 10 ? cpSlice(d, cpLen(d) - 10) : d;
  }
  let s = reSub("\\s+", " ", pyStrip(pyStr(v)).toLowerCase());
  if (how === "text") return pyStrip(reSub("\\s+", " ", reSub("[^a-z0-9@.& ]", " ", s)));
  if (how === "company") {
    s = reSub("[^a-z0-9& ]", " ", s.replaceAll(" and ", " & "));
    return pySplit(s).filter((w) => !["inc", "llc", "ltd", "corp", "co", "company"].includes(w)).join(" ");
  }
  if (how === "city") {
    s = pyStrip(reSub("[^a-z ]", "", s));
    return CITY[s] ?? s;
  }
  return s;   // lower
}

function getpath(obj: PyVal | undefined, path: string): PyVal | undefined {
  for (const part of path.split(".")) {
    if (isDict(obj)) obj = obj.get(part);
    else if (Array.isArray(obj) && /^[0-9]+$/.test(part) && Number(part) < obj.length) obj = obj[Number(part)];
    else return undefined;
  }
  return obj;
}

function records(obj: PyVal | undefined, listname = "results"): PyVal[] {
  if (Array.isArray(obj)) return obj;
  if (isDict(obj)) {
    const v = obj.get(listname);
    if (Array.isArray(v)) return v;
    for (const x of obj.values()) if (Array.isArray(x)) return x;
  }
  return [];
}

const HEAD = "\\n\\s*[#*_]*\\s*[A-Z][A-Z ]{2,}[*_]*\\s*(?::|\\n)";
const SI = { s: true, i: true };
function section(text: string, name: string): string {
  const m = reSearch(`(?m)^\\s*[#*_]*\\s*${name}[*_]*\\s*:?(.*?)(?=${HEAD}|\\Z)`, text, SI);
  return m ? (m[1] ?? "") : "";
}
const dropSection = (text: string, name: string) => reSub(`(?m)^\\s*[#*_]*\\s*${name}[*_]*\\s*:?.*?(?=${HEAD}|\\Z)`, "", text, SI);

export function finalAnswer(text: string | null): number | null {
  const m = reFindall("ANSWER:\\s*\\**\\s*\\$?\\s*(-?[\\d,]*\\.?\\d+)", text || "", { i: true });
  if (!m.length) return null;
  try { return pyFloat(m.at(-1)![1]!.replaceAll(",", "")); } catch (e) { if (e instanceof ValueError) return null; throw e; }
}

export function scenes(text: string): Dict[] {
  return records(parseJson(text), "scenes").filter(isDict);
}

function words(s: PyVal | undefined): number {
  if (!pyTruthy(s)) return 0;   // `s or ""`
  if (typeof s !== "string") throw new TypeError("expected string or bytes-like object");
  return reFindall("\\b[\\w'#@.+-]+\\b", s).length;
}

function sbFn(name: string, c: Dict, sc: Dict[]): boolean {
  if (!sc.length) return false;
  const secs = sc.map((x) => { const n = norm(x.get("seconds"), "num"); return n ? (n as number) : 0; });
  const n = (k: string) => pyNum(c.get(k));
  if (name === "sb_total") return Math.abs(pySum(secs) - n("eq")) < 0.01;
  if (name === "sb_min_scene") return Math.min(...secs) >= n("min");
  if (name === "sb_count") return n("min") <= sc.length && sc.length <= n("max");
  if (name === "sb_text_words") return sc.every((x) => words(x.get("on_screen_text")) <= n("max"));
  if (name === "sb_vo_words") return pySum(sc.map((x) => words(x.get("voiceover")))) <= n("max");
  if (name === "sb_any_text") return sc.some((x) => reSearch(c.get("p") as string, pyStr(x.get("on_screen_text")), { i: true }) !== null);
  if (name === "sb_final") {
    const last = pyStr(sc.at(-1)!.has("on_screen_text") ? sc.at(-1)!.get("on_screen_text") : "").toLowerCase();
    return (c.get("need") as PyVal[]).every((p) => reSearch(p as string, last, { i: true }) !== null);
  }
  throw new ValueError(name);
}

/** Python `a == b` for a bool result against a task value (True == 1). */
const eqBool = (found: boolean, want: PyVal | undefined) =>
  typeof want === "boolean" || typeof want === "number" || typeof want === "bigint" ? Number(found) === Number(want) : false;

export function check(c: Dict, text: string, j: PyVal | undefined): boolean {
  const t = c.get("t");
  if (t === "json") return j !== undefined ? norm(getpath(j, c.get("path") as string), c.get("norm")) === norm(c.get("eq"), c.get("norm")) : false;
  if (t === "json_len") {
    const v = j !== undefined ? getpath(j, c.get("path") as string) : undefined;
    return Array.isArray(v) && v.length === pyNum(c.get("eq"));
  }
  if (t === "rec") {
    for (const r of records(j)) {
      if (isDict(r) && pyStrip(pyStr(r.get("id"))) === c.get("id")) return norm(r.get(c.get("field") as string), c.get("norm")) === norm(c.get("eq"), c.get("norm"));
    }
    return false;
  }
  if (t === "rec_by") {
    for (const r of records(j, c.get("list") as string)) {
      if (isDict(r) && norm(r.get(c.get("key") as string), "lower") === (c.get("val") as string).toLowerCase()) {
        return norm(r.get(c.get("field") as string), c.get("norm")) === norm(c.get("eq"), c.get("norm"));
      }
    }
    return false;
  }
  if (t === "re") {
    let hay = c.get("sec") ? section(text, c.get("sec") as string) : text;
    if (c.get("excl_sec")) hay = dropSection(hay, c.get("excl_sec") as string);
    if (c.get("norm") === "digits") hay = reSub("\\D", "", hay);
    const found = reSearch(c.get("p") as string, hay, { i: true, m: true }) !== null;
    return eqBool(found, c.get("want"));
  }
  if (t === "count") return reFindall(c.get("p") as string, text).length === pyNum(c.get("eq"));
  if (t === "words_max") return words(reSub("(?im)^\\s*subject:.*$", "", text)) <= pyNum(c.get("n"));
  if (t === "num") {
    const v = finalAnswer(text);
    return v !== null && Math.abs(v - pyNum(c.get("eq"))) <= pyNum(c.get("tol"));
  }
  if (t === "fn") return sbFn(c.get("name") as string, c, scenes(text));
  throw new ValueError(String(t));
}

/** score_text(task, text) -> [score, per-check results]. */
export function scoreText(task: Dict, text: string): [number, boolean[]] {
  if (!pyStrip(text || "")) return [0.0, []];
  const clean = pyStrip(stripThink(text));
  const j = parseJson(clean);
  const res = (task.get("checks") as PyVal[]).map((c) => !!check(c as Dict, clean, j));
  return [res.filter(Boolean).length / res.length, res];
}
