/** Python-parity plumbing for the action routes: HTTP calls that fail with the same messages as urllib, JSON that keeps
 *  int vs float apart (PyFloat), json.dumps-identical files and responses, and small Python builtins. */
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { STATUS_CODES } from "node:http";
import { join } from "node:path";
import type { Context } from "hono";
import { DATA } from "../config";
import { pyRound } from "../lib/py";
import { cpSlice, floatRepr, pyDumps, pyFloat, pyLoads, PyFloat, type PyVal, pyStr, ValueError } from "../views/results/pyjson";
import { pyRe } from "../views/results/pyre";

export { PyFloat, pyStr, cpSlice, pyDumps };
export type J = Record<string, any>;

// ------------------------------------------------------------------ floats
/** A value Python holds as float (so json.dumps prints 1.0, not 1). */
export const F = (x: number) => new PyFloat(x);
export const isF = (v: unknown): v is PyFloat => v instanceof PyFloat;
/** Numeric value of an int/float/bool. */
export const num = (v: unknown): number => (v instanceof PyFloat ? v.v : typeof v === "bigint" ? Number(v) : typeof v === "boolean" ? Number(v) : (v as number));
/** round(v, n): a float stays a float, an int stays an int. */
export const pround = (v: unknown, n = 0): number | PyFloat => (isF(v) ? F(pyRound(v.v, n)) : pyRound(num(v), n));
/** float(v) the way Python converts: numbers, bools and numeric strings; anything else raises. */
export function pyFloatOf(v: unknown): number {
  if (v instanceof PyFloat) return v.v;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return Number(v);
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string") {
    const t = v.trim().toLowerCase().replace(/_/g, "");
    if (/^[+-]?(nan|inf|infinity)$/.test(t)) return t.includes("nan") ? NaN : t.startsWith("-") ? -Infinity : Infinity;
    return pyFloat(v);
  }
  throw new TypeError(`float() argument must be a string or a real number, not '${typeName(v)}'`);
}
/** int(v) the way Python converts (floats truncate, strings must be integer literals). */
export function pyIntOf(v: unknown): number {
  if (typeof v === "boolean") return Number(v);
  if (v instanceof PyFloat || typeof v === "number") {
    const x = num(v);
    if (Number.isNaN(x)) throw new ValueError("cannot convert float NaN to integer");
    if (!Number.isFinite(x)) throw new Error("cannot convert float infinity to integer");
    return Math.trunc(x) || 0;
  }
  if (typeof v === "string") {
    const t = v.trim();
    if (!/^[+-]?\d+(?:_\d+)*$/.test(t)) throw new ValueError(`invalid literal for int() with base 10: '${v}'`);
    return parseInt(t.replace(/_/g, ""), 10);
  }
  throw new TypeError(`int() argument must be a string, a bytes-like object or a real number, not '${typeName(v)}'`);
}
/** Python min(a, b) / max(a, b) for two numbers (NaN handling included). */
export const pyMin = (a: number, b: number) => (b < a ? b : a);
export const pyMax = (a: number, b: number) => (b > a ? b : a);
/** sum() of ints and floats: a float if any item is one. */
export function sumPy(vals: unknown[]): number | PyFloat {
  // CPython 3.12: exact int sum until the first float, then Neumaier-compensated float sum
  let i = 0, isum = 0;
  for (; i < vals.length && !isF(vals[i]); i++) isum += num(vals[i]);
  if (i === vals.length) return isum;
  let f = isum + num(vals[i]), c = 0;
  for (i++; i < vals.length; i++) {
    const x = num(vals[i]);
    if (!isF(vals[i])) { f += x; continue; }
    const t = f + x;
    if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x; else c += (x - t) + f;
    f = t;
  }
  if (c && Number.isFinite(c)) f += c;
  return F(f);
}
/** a + b with Python's int/float result type. */
export const addPy = (a: unknown, b: unknown) => (isF(a) || isF(b) ? F(num(a) + num(b)) : num(a) + num(b));

export function typeName(v: unknown): string {
  if (v === null || v === undefined) return "NoneType";
  if (typeof v === "boolean") return "bool";
  if (v instanceof PyFloat) return "float";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  if (typeof v === "string") return "str";
  if (Array.isArray(v)) return "list";
  return "dict";
}
/** AttributeError raised when Python calls a str method on a non-str value. */
export const attrError = (v: unknown, attr: string) => new Error(`'${typeName(v)}' object has no attribute '${attr}'`);

/** Python truthiness (PyFloat aware). */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (v instanceof PyFloat) return v.v !== 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}
/** Python `a or b`. */
export const or = <A, B>(a: A, b: B): A | B => (truthy(a) ? a : b);
/** dict.get(k, default) on a plain object. */
export const get = (d: unknown, k: string, dflt: any = null) => (d && typeof d === "object" && !Array.isArray(d) && k in (d as J) ? (d as J)[k] : dflt);
export const isDict = (v: unknown): v is J => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof PyFloat);

// ------------------------------------------------------------------ JSON
/** Loaded JSON as plain objects/arrays, but floats kept as PyFloat (ints stay numbers). */
export function toSemi(v: PyVal): any {
  if (v instanceof PyFloat) return v;
  if (typeof v === "bigint") return Number(v);
  if (Array.isArray(v)) return v.map(toSemi);
  if (v instanceof Map) { const o: J = {}; for (const [k, x] of v) o[k] = toSemi(x); return o; }
  return v;
}
/** json.loads keeping floats. */
export const loadsSemi = (s: string) => toSemi(pyLoads(s));
/** json.loads(s, strict=False): control characters are allowed inside strings. */
export function loadsLoose(s: string) {
  let out = "", inStr = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!, c = ch.charCodeAt(0);
    if (inStr) {
      if (ch === "\\") { out += ch + (s[i + 1] ?? ""); i++; continue; }
      if (ch === '"') inStr = false;
      else if (c < 0x20) { out += "\\u" + c.toString(16).padStart(4, "0"); continue; }
    } else if (ch === '"') inStr = true;
    out += ch;
  }
  return loadsSemi(out);
}
/** read_json(path, default) keeping floats. */
export function readJsonSemi<T = any>(path: string, fallback: T): T {
  try { return loadsSemi(readFileSync(path, "utf8").replace(/\r\n?/g, "\n")) as T; } catch { return fallback; }
}

/** json.dumps(obj, indent=1). */
export function dumpsIndent1(v: unknown, level = 0): string {
  const pad = (n: number) => "\n" + " ".repeat(n);
  if (Array.isArray(v)) {
    if (!v.length) return "[]";
    return "[" + v.map((x) => pad(level + 1) + dumpsIndent1(x, level + 1)).join(",") + pad(level) + "]";
  }
  if (v && typeof v === "object" && !(v instanceof PyFloat) && !(v instanceof Map)) {
    const es = Object.entries(v as object);
    if (!es.length) return "{}";
    return "{" + es.map(([k, x]) => pad(level + 1) + pyDumps(k) + ": " + dumpsIndent1(x, level + 1)).join(",") + pad(level) + "}";
  }
  return pyDumps(v);
}
/** write_json(path, obj): temp file + rename, same bytes as server.py. */
export function writeJsonPy(path: string, obj: unknown) {
  const tmp = path.replace(/\.[^./]+$/, "") + ".tmp";
  writeFileSync(tmp, dumpsIndent1(obj));
  renameSync(tmp, path);
}
/** Append one json.dumps line to data/<name>. */
export const appendJsonlPy = (name: string, row: unknown) => appendFileSync(join(DATA, name), pyDumps(row) + "\n");

/** jsonl_rows(name) keeping floats; older rows get a derived id (appended last, like setdefault). */
export function jsonlRowsPy(name: string): J[] {
  const f = join(DATA, name);
  if (!existsSync(f)) return [];
  const rows = readFileSync(f, "utf8").replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim()).map((l) => loadsSemi(l) as J);
  for (const r of rows) {
    // Only derive an id when it's missing, and tolerate null at/model (blocked or empty answers).
    // (Fixed in server.py too: it used to build the default eagerly and crash on a null model.)
    if ("id" in r) continue;
    const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
    r.id = str(get(r, "at", "")).replace(pyRe("\\W", {}, true), "") + "-" + cpSlice(str(get(r, "model", "")).replace(pyRe("\\W", {}, true), ""), 0, 20);
  }
  return rows;
}
const writeRows = (name: string, rows: J[]) => writeFileSync(join(DATA, name), rows.map((r) => pyDumps(r) + "\n").join(""));

/** Python == between two JSON-ish scalars (1 == 1.0 == True). */
function pyEqScalar(a: unknown, b: unknown) {
  const n = (x: unknown) => (typeof x === "boolean" || x instanceof PyFloat || typeof x === "number" ? num(x) : x);
  return n(a) === n(b);
}
/** Iterate like Python's `for x in v` (str -> chars, dict -> keys). */
export function pyIter(v: unknown): unknown[] {
  if (typeof v === "string") return Array.from(v);
  if (Array.isArray(v)) return v;
  if (isDict(v)) return Object.keys(v);
  throw new TypeError(`'${typeName(v)}' object is not iterable`);
}

/** jsonl_update(name, row_id, fields): rewrites the file (with derived ids), True if a row matched. */
export function jsonlUpdate(name: string, rowId: string, fields: J): boolean {
  const rows = jsonlRowsPy(name);
  let hit = false;
  for (const r of rows) if (pyEqScalar(r.id, rowId)) { Object.assign(r, fields); hit = true; }
  writeRows(name, rows);
  return hit;
}

/** jsonl_delete(name, ids, everything): rewrites the file, returns how many rows went. */
export function jsonlDelete(name: string, ids: unknown, everything = false): number {
  const rows = jsonlRowsPy(name);
  let keep: J[] = [];
  if (!everything) {
    const del = truthy(ids) ? pyIter(ids) : [];
    keep = rows.filter((r) => !del.some((x) => pyEqScalar(r.id, x)));
  }
  writeRows(name, keep);
  return rows.length - keep.length;
}

// ------------------------------------------------------------------ misc
export const uuid12 = () => randomUUID().replace(/-/g, "").slice(0, 12);
/** str(x)[:n] */
export const strCut = (v: unknown, n: number) => cpSlice(pyStr(v), 0, n);
/** f"{x:.Nf}" for a float. */
export const fmtF = (x: unknown, n: number) => {
  const v = num(x);
  if (!Number.isFinite(v)) return Number.isNaN(v) ? "nan" : v > 0 ? "inf" : "-inf";
  const s = pyRound(v, n).toFixed(n);
  return s;
};
/** f"{x:g}" */
export function fmtG(x: unknown): string {
  const v = num(x);
  if (Number.isNaN(v)) return "nan";
  if (!Number.isFinite(v)) return v > 0 ? "inf" : "-inf";
  if (v === 0) return Object.is(v, -0) ? "-0" : "0";
  const [mant, es] = v.toExponential(5).split("e") as [string, string];
  const e = Number(es);
  if (e >= -4 && e < 6) return v.toFixed(Math.max(0, 5 - e)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  return mant.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") + "e" + (e < 0 ? "-" : "+") + String(Math.abs(e)).padStart(2, "0");
}
/** str(float) for a value Python holds as float (None -> "None"). */
export const fstr = (v: unknown) => (v === null || v === undefined ? "None" : isF(v) ? floatRepr(v.v) : typeof v === "number" ? floatRepr(v) : pyStr(v));

/** Send like server.py's H.send: json.dumps body, given status. */
export const send = (obj: unknown, code = 200) => new Response(pyDumps(obj), { status: code, headers: { "Content-Type": "application/json" } });

/** A handler that, like server.py, drops the connection when it raises (BaseHTTPRequestHandler sends no reply). */
export const pyHandler = (h: (c: Context, body: any) => Promise<unknown> | unknown) => async (c: Context, body: any) => {
  try {
    return await h(c, body);
  } catch (e) {
    console.error(JSON.stringify({ level: "error", path: c.req.path, message: String(e), stack: (e as Error).stack?.split("\n").slice(0, 4) }));
    const sock = (c.env as any)?.incoming?.socket;
    if (sock) { sock.destroy(); return new Response(null, { status: 500 }); }
    throw e;
  }
};

// ------------------------------------------------------------------ HTTP like urllib + http_json
export class PyHTTPError extends Error {
  constructor(public code: number, reason: string) { super(`HTTP Error ${code}: ${reason}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One urllib-style request; errors carry Python's str(e). */
async function urlopen(url: string, init: RequestInit, timeoutS: number): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutS * 1000) });
  } catch (e: any) {
    if (e?.name === "TimeoutError" || e?.name === "AbortError") throw new Error("<urlopen error timed out>");
    const code = e?.cause?.code as string | undefined;
    if (code === "ECONNREFUSED") throw new Error("<urlopen error [Errno 61] Connection refused>");
    if (code === "ENOTFOUND") throw new Error("<urlopen error [Errno 8] nodename nor servname provided, or not known>");
    throw new Error(`<urlopen error ${e?.cause?.message ?? e?.message ?? e}>`);
  }
  if (r.status >= 400) {
    await r.arrayBuffer().catch(() => null);
    throw new PyHTTPError(r.status, r.statusText || STATUS_CODES[r.status] || "");
  }
  return r;
}

async function readBody(r: Response, timeoutS: number): Promise<string> {
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([r.text(), new Promise<string>((_, rej) => { t = setTimeout(() => rej(new Error("timed out")), timeoutS * 1000); })]);
  } finally { clearTimeout(t); }
}

/** http_json(url, key, body, timeout): same headers, same JSON bytes, same retries (429/5xx and other errors: 2 s, 4 s). */
export async function httpJsonPy(url: string, key?: string | null, body?: unknown, timeoutS = 60): Promise<any> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "champions-ai-hub/0.1" };
  if (key) headers.Authorization = "Bearer " + key;
  const init: RequestInit = { method: body !== undefined && body !== null ? "POST" : "GET", headers, body: body !== undefined && body !== null ? pyDumps(body) : undefined };
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await urlopen(url, init, timeoutS);
      const text = await readBody(r, timeoutS);
      try { return loadsSemi(text); } catch { throw new Error(text.trim() ? "Extra data or invalid JSON" : "Expecting value: line 1 column 1 (char 0)"); }
    } catch (e) {
      last = e;
      if (e instanceof PyHTTPError) {
        if ([429, 500, 502, 503].includes(e.code) && attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
        throw e;
      }
      if (attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
  }
  throw last;
}

/** urllib.request.urlopen(Request(url, headers={"User-Agent": ua}), timeout).read().decode("utf-8", "replace") */
export async function fetchPage(url: string, ua: string, timeoutS = 60): Promise<string> {
  const r = await urlopen(url, { headers: { "User-Agent": ua } }, timeoutS);
  return Buffer.from(await r.arrayBuffer()).toString("utf8");
}

/** str(e) of an exception we raised or got. */
export const errStr = (e: unknown) => (e instanceof Error ? e.message : String(e));
