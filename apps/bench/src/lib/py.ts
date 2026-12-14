/** Python semantics the benchmark scripts rely on, so the TS ports write byte-identical files.
 *
 *  Numbers: a Python int is a plain JS number; a Python float is a plain JS number when it has a fraction and a
 *  PyFloat box when it is integral (1.0, 0.0), so json.dumps / str() print "1.0", not "1". `loads` produces that
 *  representation from JSON text, `F()` makes a computed value a float, and the helpers below (sum, mean, median,
 *  round, division) return the type Python would. */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { floatRepr, PyFloat, pySplit } from "./pyjson";

export { PyFloat };
export type Num = number | PyFloat;

// ---------------------------------------------------------------- number model
/** True when the value is a Python float. */
export const isF = (x: unknown): boolean => x instanceof PyFloat || (typeof x === "number" && !Number.isInteger(x));
/** The numeric value (bools count as 0/1, like Python). */
export const val = (x: unknown): number => (x instanceof PyFloat ? x.v : typeof x === "boolean" ? Number(x) : (x as number));
/** Make a float: box it when integral so it prints as "N.0". */
export const F = (x: number | PyFloat): Num => (x instanceof PyFloat ? x : Number.isInteger(x) ? new PyFloat(x) : x);
/** Python truthiness. */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (v instanceof PyFloat) return v.v !== 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map || v instanceof Set) return v.size > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  if (typeof v === "number") return !Number.isNaN(v) ? v !== 0 : true;
  return true;
}
/** `a or b` */
export const or = <A, B>(a: A, b: B): A | B => (truthy(a) ? a : b);

/** Python ==, for loaded values (True == 1, 1 == 1.0, deep for lists and dicts). */
export function eq(a: unknown, b: unknown): boolean {
  const isNum = (x: unknown) => typeof x === "number" || typeof x === "boolean" || x instanceof PyFloat;
  if (isNum(a) && isNum(b)) return val(a) === val(b);
  if (a === null || a === undefined) return b === null || b === undefined;
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => eq(x, b[i]));
  if (typeof a === "object" && typeof b === "object" && b !== null && !Array.isArray(b)) {
    const ka = Object.keys(a as object), kb = Object.keys(b as object);
    return ka.length === kb.length && ka.every((k) => k in (b as object) && eq((a as any)[k], (b as any)[k]));
  }
  return a === b;
}

// ---- exact arithmetic on doubles (for statistics.mean, round, format)
function decompose(x: number): [bigint, number] {   // |x| = M * 2^E exactly
  const dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, Math.abs(x));
  const hi = dv.getUint32(0), lo = dv.getUint32(4), bexp = (hi >>> 20) & 0x7ff;
  let M = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  if (bexp === 0) return [M, -1074];
  M |= 1n << 52n;
  return [M, bexp - 1075];
}
const bitlen = (n: bigint) => (n === 0n ? 0 : n.toString(2).length);
/** Correctly rounded num/den (both > 0) as a double, ties to even (what int/int and float(Fraction) do). */
export function fracToDouble(num: bigint, den: bigint): number {
  if (num === 0n) return 0;
  const neg = (num < 0n) !== (den < 0n);
  let N = num < 0n ? -num : num, D = den < 0n ? -den : den;
  const shift = 55 - (bitlen(N) - bitlen(D));
  if (shift > 0) N <<= BigInt(shift); else D <<= BigInt(-shift);
  let q = N / D;
  const sticky = N % D !== 0n;
  let extra = bitlen(q) - 53, exp = -shift;
  if (extra > 0) {
    const mask = (1n << BigInt(extra)) - 1n, rem = q & mask, half = 1n << BigInt(extra - 1);
    q >>= BigInt(extra);
    if (rem > half || (rem === half && (sticky || (q & 1n) === 1n))) q += 1n;
    exp += extra;
  }
  const v = Number(q) * 2 ** exp;
  return neg ? -v : v;
}
/** An exact rational for a list of doubles' sum: [numerator, log2 denominator]. */
function exactSum(xs: number[]): [bigint, number] {
  let minE = 0;
  const parts = xs.map((x) => { const [m, e] = decompose(x); if (e < minE) minE = e; return [x < 0 ? -m : m, e] as [bigint, number]; });
  let N = 0n;
  for (const [m, e] of parts) N += m << BigInt(e - minE);
  return [N, -minE];
}

/** sum(xs): int while all items are ints/bools, then CPython 3.12's compensated float sum. */
export function sum(xs: unknown[]): Num {
  let i = 0, isum = 0;
  for (; i < xs.length && !isF(xs[i]); i++) isum += val(xs[i]);
  if (i === xs.length) return isum;
  let f = isum + val(xs[i]), c = 0;
  for (i++; i < xs.length; i++) {
    const x = val(xs[i]);
    if (!isF(xs[i])) { f += x; continue; }
    const t = f + x;
    if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x; else c += (x - t) + f;
    f = t;
  }
  if (c && Number.isFinite(c)) f += c;
  return F(f);
}

/** statistics.mean: exact, int if every item is an int/bool and the mean is whole, else a correctly rounded float. */
export function mean(xs: unknown[]): Num {
  if (!xs.length) throw new Error("StatisticsError: mean requires at least one data point");
  const anyF = xs.some(isF);
  const [N, k] = exactSum(xs.map(val));
  const den = (1n << BigInt(k)) * BigInt(xs.length);
  if (!anyF && N % den === 0n) return Number(N / den);
  return F(fracToDouble(N, den));
}

/** statistics.median: middle item (its own type) or the float average of the two middle items. */
export function median(xs: unknown[]): Num {
  if (!xs.length) throw new Error("StatisticsError: no median for empty data");
  const s = [...xs].sort((a, b) => val(a) - val(b));   // stable, like sorted()
  const n = s.length, m = n >> 1;
  if (n % 2) { const x = s[m]; return typeof x === "boolean" ? x as unknown as Num : (x as Num); }
  return F((val(s[m - 1]) + val(s[m])) / 2);
}

/** Python round(x, n) for n given: keeps int as int; floats rounded on their exact value, ties to even. */
export function round(x: unknown, n: number): Num {
  if (!isF(x)) return val(x);
  return F(pyRound(val(x), n));
}
/** round(x) with no ndigits: an int. */
export const round0 = (x: unknown): number => pyRound(val(x), 0);
/** a / b (true division): always a float. */
export const div = (a: unknown, b: unknown): Num => {
  if (val(b) === 0) throw new Error("ZeroDivisionError: division by zero");
  if (!isF(a) && !isF(b) && Number.isSafeInteger(val(a)) && Number.isSafeInteger(val(b)))
    return F(fracToDouble(BigInt(val(a)), BigInt(val(b))));
  return F(val(a) / val(b));
};
/** min()/max() of numbers: the first winning item itself. */
export function min<T>(xs: T[]): T {
  if (!xs.length) throw new Error("ValueError: min() arg is an empty sequence");
  return xs.reduce((a, b) => (val(b) < val(a) ? b : a));
}
export function max<T>(xs: T[]): T {
  if (!xs.length) throw new Error("ValueError: max() arg is an empty sequence");
  return xs.reduce((a, b) => (val(b) > val(a) ? b : a));
}

/** Python's round(x, n), exactly (ties to even on the true binary value). */
export function pyRound(x: number, n = 0): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const neg = x < 0;
  const [M, E] = decompose(x);
  let q: bigint;
  if (n >= 0) {
    const N = M * 10n ** BigInt(n);
    if (E >= 0) q = N << BigInt(E);
    else { const d = 1n << BigInt(-E), r = N % d; q = N / d; const twice = 2n * r; if (twice > d || (twice === d && q % 2n === 1n)) q += 1n; }
  } else {
    const P = 10n ** BigInt(-n), N = E >= 0 ? M << BigInt(E) : M, d = E >= 0 ? P : P << BigInt(-E);
    const r = N % d; q = N / d; const twice = 2n * r; if (twice > d || (twice === d && q % 2n === 1n)) q += 1n;
    const v = Number(q * P); return neg ? -v : v;
  }
  const v = Number(`${q}e-${n}`);
  return neg ? -v : v;
}

// ---------------------------------------------------------------- str / format
/** str(x) for numbers, bools, None and strings. Lists and dicts use repr(). */
export function str(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "string") return v;
  if (v instanceof PyFloat) return floatRepr(v.v);
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : floatRepr(v);
  return repr(v);
}
export function repr(v: unknown): string {
  if (typeof v === "string") return strRepr(v);
  if (Array.isArray(v)) return "[" + v.map(repr).join(", ") + "]";
  if (v && typeof v === "object" && !(v instanceof PyFloat)) return "{" + Object.entries(v).map(([k, x]) => strRepr(k) + ": " + repr(x)).join(", ") + "}";
  return str(v);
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
    else if (ch !== " " && NONPRINT.test(ch)) out += c < 0x100 ? "\\x" + c.toString(16).padStart(2, "0") : c < 0x10000 ? "\\u" + c.toString(16).padStart(4, "0") : "\\U" + c.toString(16).padStart(8, "0");
    else out += ch;
  }
  return out + q;
}

/** format(x, ".{n}f") exactly (decimal expansion of the binary value, ties to even). */
export function fixed(x: unknown, n: number): string {
  const v = val(x);
  if (Number.isNaN(v)) return "nan";
  if (!Number.isFinite(v)) return v > 0 ? "inf" : "-inf";
  const neg = v < 0 || Object.is(v, -0);
  let q: bigint;
  if (v === 0) q = 0n;
  else {
    const [M, E] = decompose(v), N = M * 10n ** BigInt(n);
    if (E >= 0) q = N << BigInt(E);
    else { const d = 1n << BigInt(-E), r = N % d; q = N / d; const twice = 2n * r; if (twice > d || (twice === d && q % 2n === 1n)) q += 1n; }
  }
  let s = q.toString().padStart(n + 1, "0");
  if (n > 0) s = s.slice(0, -n) + "." + s.slice(-n);
  return (neg ? "-" : "") + s;
}

/** format(value, spec) for the specs the scripts use: [[fill]align][width][,][.precision][type] with type f, d, s or none. */
export function fmt(v: unknown, spec: string): string {
  const m = /^(?:(.)?([<>^]))?(\d+)?(,)?(?:\.(\d+))?([fds%]?)$/.exec(spec);
  if (!m) throw new Error("unsupported format spec " + spec);
  const [, fill = " ", align, width, comma, prec, type] = m;
  let s: string, defAlign = ">";
  const isNum = typeof v === "number" || typeof v === "boolean" || v instanceof PyFloat;
  if (type === "f") s = fixed(v, prec === undefined ? 6 : Number(prec));
  else if (type === "%") s = fixed(val(v) * 100, prec === undefined ? 6 : Number(prec)) + "%";
  else if (type === "d") s = String(val(v));
  else if (isNum) s = typeof v === "boolean" && (width || align) ? String(Number(v)) : str(v);
  else { if (v === null || v === undefined) { if (spec) throw new TypeError("unsupported format string passed to NoneType.__format__"); return "None"; }
    s = str(v); if (prec !== undefined) s = [...s].slice(0, Number(prec)).join(""); defAlign = "<"; }
  if (comma && isNum) {
    const [ip, fp] = s.replace("-", "").split(".");
    s = (s.startsWith("-") ? "-" : "") + ip!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fp !== undefined ? "." + fp : "");
  }
  const w = width ? Number(width) : 0, len = [...s].length;
  if (len >= w) return s;
  const pad = w - len, a = align ?? defAlign;
  if (a === "<") return s + fill.repeat(pad);
  if (a === ">") return fill.repeat(pad) + s;
  const l = pad >> 1;
  return fill.repeat(l) + s + fill.repeat(pad - l);
}

/** time.strftime for %Y %m %d %H %M %S (local time). */
export function strftime(f: string, d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return f.replace(/%([YmdHMS])/g, (_, c: string) =>
    c === "Y" ? String(d.getFullYear()) : c === "m" ? p(d.getMonth() + 1) : c === "d" ? p(d.getDate()) :
    c === "H" ? p(d.getHours()) : c === "M" ? p(d.getMinutes()) : p(d.getSeconds()));
}

// ---------------------------------------------------------------- json
class JsonErr extends Error {}
export class JSONDecodeError extends Error {}

/** json.loads to plain JS values: dicts are objects (key order checked), integral floats are PyFloat boxes.
 *  strict=false lets control characters through inside strings (json.loads(..., strict=False)). */
export function loads(s: string, strict = true): any {
  const [v, end] = rawDecode(s, ws(s, 0), strict);
  if (ws(s, end) !== s.length) throw new JSONDecodeError("Extra data");
  return v;
}
function ws(s: string, i: number): number {
  while (i < s.length && (s[i] === " " || s[i] === "\t" || s[i] === "\n" || s[i] === "\r")) i++;
  return i;
}
/** json.JSONDecoder().raw_decode(s, i): [value, end index]. Throws JSONDecodeError. */
export function rawDecode(s: string, start: number, strict = true): [any, number] {
  let i = start;
  const fail = (): never => { throw new JSONDecodeError("bad json at " + i); };
  const str = (): string => {
    i++;
    let out = "";
    for (;;) {
      if (i >= s.length) fail();
      const ch = s[i]!, code = ch.charCodeAt(0);
      if (ch === '"') { i++; return out; }
      if (code < 0x20 && strict) fail();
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
  const value = (): any => {
    const ch = s[i];
    if (ch === "{") {
      i = ws(s, i + 1);
      const o: Record<string, any> = {}, order: string[] = [];
      if (s[i] === "}") { i++; return o; }
      for (;;) {
        if (s[i] !== '"') fail();
        const k = str(); i = ws(s, i);
        if (s[i] !== ":") fail();
        i = ws(s, i + 1);
        if (!(k in o)) order.push(k);
        o[k] = value(); i = ws(s, i);
        if (s[i] === ",") { i = ws(s, i + 1); continue; }
        if (s[i] === "}") {
          i++;
          const keys = Object.keys(o);
          if (keys.some((x, n) => x !== order[n])) return dictObj(order, o);
          return o;
        }
        fail();
      }
    }
    if (ch === "[") {
      i = ws(s, i + 1);
      const a: any[] = [];
      if (s[i] === "]") { i++; return a; }
      for (;;) {
        a.push(value()); i = ws(s, i);
        if (s[i] === ",") { i = ws(s, i + 1); continue; }
        if (s[i] === "]") { i++; return a; }
        fail();
      }
    }
    if (ch === '"') return str();
    for (const [lit, v] of [["null", null], ["true", true], ["false", false], ["NaN", NaN], ["Infinity", Infinity], ["-Infinity", -Infinity]] as [string, any][]) {
      if (s.startsWith(lit, i)) { i += lit.length; return v; }
    }
    const m = /-?(?:0|[1-9][0-9]*)(\.[0-9]+)?([eE][-+]?[0-9]+)?/y;
    m.lastIndex = i;
    const r = m.exec(s);
    if (!r) fail();
    i += r![0].length;
    const n = Number(r![0]);
    return r![1] || r![2] ? F(n) : n;
  };
  const v = value();
  return [v, i];
}
/** A dict whose keys JS would reorder (integer-like keys). Lookups still work; only the key order differs from
 *  Python's. None of the files these tools re-write carry such dicts; BENCH_STRICT_ORDER=1 makes it an error. */
function dictObj(order: string[], o: Record<string, any>): Record<string, any> {
  if (process.env.BENCH_STRICT_ORDER === "1") throw new Error(`dict with integer-like keys changes order in JS: ${order.slice(0, 5).join(",")}`);
  return o;
}

/** json.dumps(v) (ensure_ascii, default separators) or json.dumps(v, indent=n). */
export function dumps(v: unknown, opts: { indent?: number; ensureAscii?: boolean } = {}): string {
  const ea = opts.ensureAscii ?? true, ind = opts.indent;
  const enc = (x: unknown, lvl: number): string => {
    if (x === null || x === undefined) return "null";
    if (x === true) return "true";
    if (x === false) return "false";
    if (typeof x === "string") {
      let s = JSON.stringify(x);
      // JSON.stringify escapes lone surrogates as \udXXX (like Python) and leaves U+2028/9 raw; ensure_ascii escapes all non-ASCII
      if (ea) s = s.replace(/[\u007f-￿]/g, (c) => (c === "\u007f" ? c : "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")));
      return s;
    }
    if (x instanceof PyFloat || typeof x === "number") {
      const n = val(x);
      if (Number.isNaN(n)) return "NaN";
      if (!Number.isFinite(n)) return n > 0 ? "Infinity" : "-Infinity";
      return x instanceof PyFloat || !Number.isInteger(n) ? floatRepr(n) : String(n);
    }
    if (typeof x === "bigint") return x.toString();
    const nl = ind === undefined ? "" : "\n" + " ".repeat(ind * (lvl + 1)), end = ind === undefined ? "" : "\n" + " ".repeat(ind * lvl);
    const sep = ind === undefined ? ", " : ",";
    if (Array.isArray(x)) return x.length ? "[" + nl + x.map((e) => enc(e, lvl + 1)).join(sep + nl) + end + "]" : "[]";
    const ent = x instanceof Map ? [...x] : Object.entries(x as object);
    return ent.length ? "{" + nl + ent.map(([k, e]) => enc(keyStr(k), lvl + 1) + ": " + enc(e, lvl + 1)).join(sep + nl) + end + "}" : "{}";
  };
  return enc(v, 0);
}
const keyStr = (k: unknown) => (typeof k === "string" ? k : k === true ? "true" : k === false ? "false" : k === null ? "null" : str(k));

// ---------------------------------------------------------------- files
/** Path.read_text(): UTF-8 with universal newlines. */
export const readText = (p: string): string => readFileSync(p, "utf8").replace(/\r\n?/g, "\n");
/** Path.write_text(s) */
export const writeText = (p: string, s: string): void => writeFileSync(p, s, "utf8");
/** [json.loads(l) for l in open(p)] if p.exists() else [] */
export function jsonl(p: string): any[] {
  if (!existsSync(p)) return [];
  const t = readText(p);
  const lines = t.split(/(?<=\n)/).filter((l) => l !== "");
  return lines.map((l) => loads(l));
}
export const appendLine = (p: string, line: string): void => appendFileSync(p, line + "\n", "utf8");

/** str.split() with no arguments. */
export const splitWs = (s: string): string[] => pySplit(s);
/** sorted() of strings (code-point order). */
export const sortedStr = (xs: Iterable<string>): string[] => [...xs].sort((a, b) => cmpCp(a, b));
export function cmpCp(a: string, b: string): number {
  if (a === b) return 0;
  const A = [...a], B = [...b];
  for (let i = 0; i < Math.min(A.length, B.length); i++) {
    const d = A[i]!.codePointAt(0)! - B[i]!.codePointAt(0)!;
    if (d) return d < 0 ? -1 : 1;
  }
  return A.length < B.length ? -1 : A.length > B.length ? 1 : 0;
}
/** Python ordering for sort keys: numbers, bools, strings, None-free tuples. */
export function cmp(a: unknown, b: unknown): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) { const c = cmp(a[i], b[i]); if (c) return c; }
    return a.length - b.length < 0 ? -1 : a.length === b.length ? 0 : 1;
  }
  if (typeof a === "string" && typeof b === "string") return cmpCp(a, b);
  const isNum = (x: unknown) => typeof x === "number" || typeof x === "boolean" || x instanceof PyFloat;
  if (isNum(a) && isNum(b)) { const x = val(a), y = val(b); return x < y ? -1 : x > y ? 1 : 0; }
  throw new TypeError(`'<' not supported between ${typeof a} and ${typeof b}`);
}
/** sorted(xs, key=...) (stable). */
export const sortedBy = <T>(xs: T[], key: (x: T) => unknown): T[] =>
  xs.map((x, i) => ({ x, i, k: key(x) })).sort((p, q) => cmp(p.k, q.k) || p.i - q.i).map((p) => p.x);

/** a * b with Python's result type (float if either is a float). */
export const mul = (a: unknown, b: unknown): Num => (isF(a) || isF(b) ? F(val(a) * val(b)) : val(a) * val(b));
/** a + b with Python's result type. */
export const add = (a: unknown, b: unknown): Num => (isF(a) || isF(b) ? F(val(a) + val(b)) : val(a) + val(b));
/** -x keeping the type. */
export const neg = (a: unknown): Num => (isF(a) ? F(-val(a)) : -val(a));
/** float(x) for a loaded value (number or numeric string). */
export function toFloat(x: unknown): Num {
  if (typeof x === "string") {
    const t = x.trim().toLowerCase().replaceAll("_", "");
    if (/^[+-]?(inf|infinity)$/.test(t)) return t.startsWith("-") ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(t)) return NaN;
    if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(t)) throw new Error(`ValueError: could not convert string to float: ${repr(x)}`);
    return F(Number(t));
  }
  if (x === null || x === undefined || typeof x === "object" && !(x instanceof PyFloat)) throw new TypeError("float() argument must be a string or a real number");
  return F(val(x));
}
/** str.strip() (Python's whitespace set). */
export { pyStrip as strip } from "./pyjson";
