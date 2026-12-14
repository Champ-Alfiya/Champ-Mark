/** Python value semantics the results views need for exact parity: json.loads/dumps (keeping int vs float apart),
 *  str()/repr(), str.strip/split, code-point slicing and comparison, float(), and 3.12's compensated sum(). */
import { readFileSync } from "node:fs";

/** A JSON number that Python would load as float (it had a fraction or exponent), so str() prints "5.0", not "5". */
export class PyFloat {
  constructor(public v: number) {}
  valueOf(): number { return this.v; }
  toJSON(): number { return this.v; }
}
/** What pyLoads returns: dicts are Maps (insertion order kept even for integer-like keys), floats are PyFloat. */
export type PyVal = null | boolean | number | bigint | string | PyFloat | PyVal[] | Map<string, PyVal>;

const isDict = (v: unknown): v is Map<string, PyVal> => v instanceof Map;

// ---------------------------------------------------------------- json.loads
class JsonErr extends Error {}

/** json.loads with Python's grammar (NaN/Infinity accepted, strict strings, no trailing data). Throws on bad input. */
export function pyLoads(s: string): PyVal {
  if (s.startsWith("﻿")) throw new JsonErr("Unexpected UTF-8 BOM");
  let i = 0;
  const ws = () => { while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r")) i++; };
  const fail = (): never => { throw new JsonErr("bad json at " + i); };
  const str = (): string => {
    i++;   // opening quote
    let out = "";
    for (;;) {
      if (i >= s.length) fail();
      const ch = s[i]!, code = ch.charCodeAt(0);
      if (ch === '"') { i++; return out; }
      if (code < 0x20) fail();
      if (ch !== "\\") { out += ch; i++; continue; }
      const e = s[i + 1];
      const simple: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
      if (e !== undefined && e in simple) { out += simple[e]; i += 2; continue; }
      if (e === "u") {
        const h = s.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(h)) fail();
        out += String.fromCharCode(parseInt(h, 16)); i += 6; continue;
      }
      fail();
    }
  };
  const value = (): PyVal => {
    const ch = s[i];
    if (ch === "{") {
      i++; ws();
      const m = new Map<string, PyVal>();
      if (s[i] === "}") { i++; return m; }
      for (;;) {
        if (s[i] !== '"') fail();
        const k = str(); ws();
        if (s[i] !== ":") fail();
        i++; ws();
        m.set(k, value()); ws();
        if (s[i] === ",") { i++; ws(); continue; }
        if (s[i] === "}") { i++; return m; }
        fail();
      }
    }
    if (ch === "[") {
      i++; ws();
      const a: PyVal[] = [];
      if (s[i] === "]") { i++; return a; }
      for (;;) {
        a.push(value()); ws();
        if (s[i] === ",") { i++; ws(); continue; }
        if (s[i] === "]") { i++; return a; }
        fail();
      }
    }
    if (ch === '"') return str();
    for (const [lit, v] of [["null", null], ["true", true], ["false", false], ["NaN", new PyFloat(NaN)],
      ["Infinity", new PyFloat(Infinity)], ["-Infinity", new PyFloat(-Infinity)]] as [string, PyVal][]) {
      if (s.startsWith(lit, i)) { i += lit.length; return v; }
    }
    const m = /-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (!r) fail();
    i += r![0].length;
    if (r![1] || r![2]) return new PyFloat(Number(r![0]));
    const n = Number(r![0]);
    return Number.isSafeInteger(n) ? n : BigInt(r![0]);
  };
  ws();
  const v = value();
  ws();
  if (i !== s.length) fail();
  return v;
}

/** json.loads that returns null instead of raising (for "try: json.loads(...) except ValueError"). */
export function pyLoadsOrNull(s: string): PyVal | undefined {
  try { return pyLoads(s); } catch (e) { if (e instanceof JsonErr) return undefined; throw e; }
}

/** Convert a PyVal to the plain JSON value the HTTP response would carry. */
export function toPlain(v: PyVal): any {
  if (v instanceof PyFloat) return v.v;
  if (typeof v === "bigint") return Number(v);
  if (Array.isArray(v)) return v.map(toPlain);
  if (isDict(v)) { const o: Record<string, unknown> = {}; for (const [k, x] of v) o[k] = toPlain(x); return o; }
  return v;
}

/** Plain JSON parse with Python's extra literals as a fallback (a file Python can read, we can read). */
export function parsePlain(s: string): any {
  try { return JSON.parse(s); } catch { return toPlain(pyLoads(s)); }
}

/** read_json(path, default) from server.py. */
export function readJsonPy<T = any>(path: string, fallback: T): T {
  try { return parsePlain(readTextPy(path)); } catch { return fallback; }
}

/** Path.read_text(): UTF-8 with universal newlines. Throws if missing (like Python). */
export function readTextPy(path: string): string {
  return readFileSync(path, "utf8").replace(/\r\n?/g, "\n");
}

/** Lines of a file as Python's `for line in open(f)` yields them (newline kept). */
export function pyLines(path: string): string[] {
  const t = readTextPy(path);
  const out = t.split(/(?<=\n)/);
  return out.length === 1 && out[0] === "" ? [] : out;
}

// ---------------------------------------------------------------- float repr / str / repr / json.dumps
/** repr(float): shortest round-trip digits, fixed notation for 1e-4 <= |x| < 1e16, else scientific. */
export function floatRepr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const neg = x < 0;
  const [mant, expS] = Math.abs(x).toExponential().split("e") as [string, string];
  const d = mant.replace(".", ""), e = Number(expS);
  let out: string;
  if (e >= -4 && e < 16) {
    if (e >= 0) out = d.length <= e + 1 ? d + "0".repeat(e + 1 - d.length) + ".0" : d.slice(0, e + 1) + "." + d.slice(e + 1);
    else out = "0." + "0".repeat(-e - 1) + d;
  } else {
    out = d[0] + (d.length > 1 ? "." + d.slice(1) : "") + "e" + (e < 0 ? "-" : "+") + String(Math.abs(e)).padStart(2, "0");
  }
  return neg ? "-" + out : out;
}

const NONPRINT = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;
function strRepr(s: string): string {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === q) out += "\\" + q;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch !== " " && NONPRINT.test(ch)) {
      out += c < 0x100 ? "\\x" + c.toString(16).padStart(2, "0") : c < 0x10000 ? "\\u" + c.toString(16).padStart(4, "0") : "\\U" + c.toString(16).padStart(8, "0");
    } else out += ch;
  }
  return out + q;
}

/** A plain JS number as Python would print it: integers as ints, others as float repr. */
const numStr = (n: number) => (Number.isInteger(n) && Math.abs(n) < 1e16 ? String(n) : floatRepr(n));

/** repr() of a loaded value. */
export function pyRepr(v: PyVal | undefined): string {
  if (typeof v === "string") return strRepr(v);
  if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
  if (isDict(v)) return "{" + [...v].map(([k, x]) => strRepr(k) + ": " + pyRepr(x)).join(", ") + "}";
  return pyStr(v);
}

/** str() of a loaded (or plain JSON) value. */
export function pyStr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "string") return v;
  if (typeof v === "number") return numStr(v);
  if (typeof v === "bigint") return v.toString();
  if (v instanceof PyFloat) return floatRepr(v.v);
  if (Array.isArray(v) || isDict(v)) return pyRepr(v as PyVal);
  // plain object (from JSON.parse): repr as a dict
  return "{" + Object.entries(v as object).map(([k, x]) => strRepr(k) + ": " + (typeof x === "string" ? strRepr(x) : pyStr(x))).join(", ") + "}";
}

/** json.dumps(v) with Python's default separators; ensureAscii mirrors the flag. */
export function pyDumps(v: unknown, ensureAscii = true): string {
  if (v === null || v === undefined) return "null";
  if (v === true) return "true";
  if (v === false) return "false";
  if (typeof v === "string") {
    let s = JSON.stringify(v);
    if (ensureAscii) s = s.replace(/[\u007f-￿]/g, (c) => (c === "\u007f" ? c : "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
    return s;
  }
  const f = (x: number) => (Number.isNaN(x) ? "NaN" : !Number.isFinite(x) ? (x > 0 ? "Infinity" : "-Infinity") : floatRepr(x));
  if (typeof v === "number") return Number.isInteger(v) && Math.abs(v) < 1e16 ? String(v) : f(v);
  if (typeof v === "bigint") return v.toString();
  if (v instanceof PyFloat) return f(v.v);
  if (Array.isArray(v)) return "[" + v.map((x) => pyDumps(x, ensureAscii)).join(", ") + "]";
  const entries = isDict(v) ? [...v] : Object.entries(v as object);
  return "{" + entries.map(([k, x]) => pyDumps(k, ensureAscii) + ": " + pyDumps(x, ensureAscii)).join(", ") + "}";
}

/** Python truthiness for loaded and plain values. */
export function pyTruthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "" || v === 0n) return false;
  if (v instanceof PyFloat) return v.v !== 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map) return v.size > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

/** Numeric value of a loaded number (int, float or bool). */
export function pyNum(v: PyVal | undefined): number {
  if (v instanceof PyFloat) return v.v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "boolean") return Number(v);
  if (typeof v === "number") return v;
  throw new TypeError("not a number: " + pyRepr(v ?? null));
}

// ---------------------------------------------------------------- strings
/** Characters str.isspace() accepts (also what \s matches in a str pattern). */
export const PY_WS = "\\t\\n\\x0b\\x0c\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const STRIP_RE = new RegExp(`^[${PY_WS}]+|[${PY_WS}]+$`, "gu");
const SPLIT_RE = new RegExp(`[${PY_WS}]+`, "u");
export const pyStrip = (s: string) => s.replace(STRIP_RE, "");
export const pySplit = (s: string) => pyStrip(s).split(SPLIT_RE).filter((x) => x !== "");

const HAS_SURROGATE = /[\ud800-\udfff]/;
/** len(s) in code points. */
export const cpLen = (s: string) => (HAS_SURROGATE.test(s) ? Array.from(s).length : s.length);
/** s[a:b] in code points (non-negative a; b may be negative, like Python). */
export function cpSlice(s: string, a: number, b?: number): string {
  if (!HAS_SURROGATE.test(s)) return s.slice(a, b);
  return Array.from(s).slice(a, b).join("");
}

/** Python string comparison (by code point). */
export function cmpStr(a: string, b: string): number {
  if (a === b) return 0;
  if (!HAS_SURROGATE.test(a) && !HAS_SURROGATE.test(b)) return a < b ? -1 : 1;
  const A = Array.from(a), B = Array.from(b);
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const d = A[i]!.codePointAt(0)! - B[i]!.codePointAt(0)!;
    if (d) return d < 0 ? -1 : 1;
  }
  return A.length - B.length < 0 ? -1 : A.length === B.length ? 0 : 1;
}

/** Python comparison of two values (numbers, strings, bools, None-free tuples). Mixed types throw, like Python. */
export function pyCmp(a: unknown, b: unknown): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = pyCmp(a[i], b[i]); if (c) return c; }
    return a.length - b.length < 0 ? -1 : a.length === b.length ? 0 : 1;
  }
  const num = (x: unknown) => (typeof x === "boolean" ? Number(x) : x);
  const x = num(a), y = num(b);
  if (typeof x === "number" && typeof y === "number") return x < y ? -1 : x > y ? 1 : 0;
  if (typeof x === "string" && typeof y === "string") return cmpStr(x, y);
  throw new TypeError("'<' not supported between these types");
}

/** Digit value of a Unicode decimal digit (Nd blocks are runs of 0-9). */
function digitValue(s: string, ch: string): string {
  if (ch >= "0" && ch <= "9") return ch;
  let c = ch.codePointAt(0)!, start = c;
  while (/\p{Nd}/u.test(String.fromCodePoint(start - 1))) start--;
  return String((c - start) % 10);
}

/** float(s) for the strings these views feed it (digits, '.', '-', optional exponent). Throws ValueError-like. */
export function pyFloat(s: string): number {
  const t = pyStrip(s).replace(/\p{Nd}/gu, (ch) => digitValue(s, ch));
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(t)) throw new ValueError(`could not convert string to float: '${s}'`);
  return Number(t);
}
export class ValueError extends Error {}

/** sum() of numbers as CPython 3.12 does it: exact ints until the first float, then Neumaier-compensated floats.
 *  `isFloat` says which items Python holds as float (JSON loses 1.0 vs 1; default: non-integers). */
export function pySum(xs: number[], isFloat: (x: number) => boolean = (x) => !Number.isInteger(x)): number {
  let i = 0, isum = 0;
  for (; i < xs.length && !isFloat(xs[i]!); i++) isum += xs[i]!;
  if (i === xs.length) return isum;
  let f = isum + xs[i]!, c = 0;   // the first float is added plainly (int + float), compensation starts after it
  for (i++; i < xs.length; i++) {
    const x = xs[i]!;
    if (!isFloat(x)) { f += x; continue; }   // ints in the float phase: no compensation
    const t = f + x;
    if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x; else c += (x - t) + f;
    f = t;
  }
  if (c && Number.isFinite(c)) f += c;
  return f;
}
