/** Python value semantics the jobs need so the files they write are byte-for-byte what server.py writes:
 *  json.loads that keeps "1.0" a float, json.dumps(indent=1) with ensure_ascii, str(exception) wording, splitlines. */
import { STATUS_CODES } from "node:http";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { floatRepr, PyFloat, pyLoads, type PyVal } from "../views/results/pyjson";
import { HttpError } from "../lib/io";

export { PyFloat };

/** A float whose value is integral is kept as a PyFloat so it is written back as "3.0"; other numbers stay plain
 *  (a non-integral JS number is always a Python float, an integral one an int). */
export const F = (x: number) => (Number.isInteger(x) ? new PyFloat(x) : x);
export const num = (v: unknown): number => (v instanceof PyFloat ? v.v : (v as number));
export const isFloat = (v: unknown) => v instanceof PyFloat || (typeof v === "number" && !Number.isInteger(v));
/** Python truthiness (PyFloat-aware). */
export function truthy(v: unknown): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (v instanceof PyFloat) return v.v !== 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}
/** `a or b` */
export const or = <T, U>(a: T, b: U): T | U => (truthy(a) ? a : b);
/** dict.get(k, default): the default only when the key is absent. */
export const get = (d: any, k: string, dflt: any = null) => (d !== null && typeof d === "object" && !Array.isArray(d) && k in d ? d[k] : dflt);

function plainK(v: PyVal): any {
  if (v instanceof PyFloat) return F(v.v);
  if (typeof v === "bigint") return Number(v);
  if (Array.isArray(v)) return v.map(plainK);
  if (v instanceof Map) { const o: Record<string, unknown> = {}; for (const [k, x] of v) o[k] = plainK(x); return o; }
  return v;
}
/** json.loads keeping int/float apart (see F). */
export const loadsK = (s: string): any => plainK(pyLoads(s));
/** read_json(path, default) keeping int/float apart. */
export function readK<T = any>(path: string, fallback: T): T {
  try { return loadsK(readFileSync(path, "utf8").replace(/\r\n?/g, "\n")); } catch { return fallback; }
}

// ---------------------------------------------------------------- json.dumps
function str(s: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += "\\\\";
    else if (c === 0x0a) out += "\\n";
    else if (c === 0x0d) out += "\\r";
    else if (c === 0x09) out += "\\t";
    else if (c === 0x08) out += "\\b";
    else if (c === 0x0c) out += "\\f";
    else if (c >= 0x20 && c <= 0x7e) out += s[i];
    else out += "\\u" + c.toString(16).padStart(4, "0");   // ensure_ascii: UTF-16 units, so astral chars become surrogate pairs
  }
  return out + '"';
}
function numStr(v: number | PyFloat): string {
  const x = num(v), fl = isFloat(v);
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "Infinity" : "-Infinity";
  return fl || Math.abs(x) >= 1e16 ? floatRepr(x) : String(x);
}
/** json.dumps(v) (indent undefined: ", " / ": " separators) or json.dumps(v, indent=n) ("," / ": "). */
export function dumps(v: unknown, indent?: number, level = 0): string {
  if (v === null || v === undefined) return "null";
  if (v === true) return "true";
  if (v === false) return "false";
  if (typeof v === "string") return str(v);
  if (typeof v === "number" || v instanceof PyFloat) return numStr(v);
  if (typeof v === "bigint") return v.toString();
  const items: string[] = Array.isArray(v) ? v.map((x) => dumps(x, indent, level + 1))
    : Object.entries(v as object).filter(([, x]) => x !== undefined).map(([k, x]) => str(k) + ": " + dumps(x, indent, level + 1));
  const [open, close] = Array.isArray(v) ? ["[", "]"] : ["{", "}"];
  if (!items.length) return open + close;
  if (indent === undefined) return open + items.join(", ") + close;
  const nl = "\n" + " ".repeat(indent * (level + 1));
  return open + nl + items.join("," + nl) + "\n" + " ".repeat(indent * level) + close;
}
/** write_json(path, obj) from server.py: json.dumps(indent=1) to path.with_suffix(".tmp"), then replace. */
export function writeJsonPy(path: string, obj: unknown) {
  const tmp = path.replace(/\.[^./]*$/, "") + ".tmp";
  writeFileSync(tmp, dumps(obj, 1));
  renameSync(tmp, path);
}

// ---------------------------------------------------------------- exceptions as Python prints them
/** An error whose message is exactly what str(e) is in Python. */
export class PyError extends Error {}
/** Python's KeyError for d[k] on a dict (str(KeyError('data')) == "'data'"). */
export const keyError = (k: string) => new PyError(`'${k}'`);
/** d[k] with Python's KeyError. */
export function item(d: any, k: string): any {
  if (d === null || typeof d !== "object") throw new PyError(d === null ? "'NoneType' object is not subscriptable" : `'${typeof d}' object is not subscriptable`);
  if (Array.isArray(d)) throw new PyError("list indices must be integers or slices, not str");
  if (!(k in d)) throw keyError(k);
  return d[k];
}
/** str(e) for an error raised by urllib / json / our helpers. */
export function errStr(e: unknown): string {
  if (e instanceof PyError) return e.message;
  if (e instanceof HttpError) return `HTTP Error ${e.code}: ${STATUS_CODES[e.code] ?? ""}`;
  const any = e as any;
  const code = any?.cause?.code ?? any?.code;
  if (code === "ECONNREFUSED") return "<urlopen error [Errno 61] Connection refused>";
  if (code === "ENOTFOUND") return "<urlopen error [Errno 8] nodename nor servname provided, or not known>";
  if (any?.name === "TimeoutError" || code === "UND_ERR_HEADERS_TIMEOUT") return "timed out";
  if (any?.code === "ENOENT" && any?.path) return `[Errno 2] No such file or directory: '${any.path}'`;
  return String(any?.message ?? e);
}

/** str.splitlines() */
export const splitlines = (s: string) => {
  const out = s.split(/\r\n|[\n\r\x0b\x0c\x1c\x1d\x1e\x85\u2028\u2029]/);
  if (out.length && out[out.length - 1] === "") out.pop();
  return out;
};
/** Python re.escape (3.7+): escapes the special characters only. */
export const reEscape = (s: string) => s.replace(/[()[\]{}?*+\-|^$\\.&~# \t\n\r\v\f]/g, (c) => "\\" + c);
/** time.time() */
export const pyTime = () => Date.now() / 1000;
