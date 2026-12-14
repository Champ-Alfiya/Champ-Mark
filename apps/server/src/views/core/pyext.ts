/** Extra Python-parity helpers used by the core views (kept here so src/lib stays untouched). */
import { readFileSync } from "node:fs";
import { readText } from "../../lib/io";
import { pyRound } from "../../lib/py";

/** Exact decomposition of a finite double: |x| = M * 2^E. */
function decompose(x: number): { neg: boolean; M: bigint; E: number } {
  const dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, x);
  const hi = dv.getUint32(0), lo = dv.getUint32(4), bexp = (hi >>> 20) & 0x7ff;
  let M = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo), E: number;
  if (bexp === 0) E = -1074; else { M |= 1n << 52n; E = bexp - 1075; }
  return { neg: (hi >>> 31) === 1, M, E };
}

const bitLen = (n: bigint) => n.toString(2).length;

/** float(Fraction(N, D)) for D > 0: correctly rounded, ties to even (normal range). */
function fracToDouble(N: bigint, D: bigint): number {
  if (N === 0n) return 0;
  const neg = N < 0n; if (neg) N = -N;
  const k = 55 + bitLen(D) - bitLen(N);           // scale so the quotient has 55-56 bits
  const num = k >= 0 ? N << BigInt(k) : N, den = k >= 0 ? D : D << BigInt(-k);
  let q = num / den; const sticky = num % den !== 0n;
  const drop = bitLen(q) - 53;
  const half = 1n << BigInt(drop - 1), rem = q & ((1n << BigInt(drop)) - 1n);
  q >>= BigInt(drop);
  if (rem > half || (rem === half && (sticky || (q & 1n) === 1n))) q += 1n;
  // value = q * 2^(drop - k); apply the power of two in steps to avoid intermediate overflow/underflow
  let v = Number(q), e = drop - k;
  while (e > 1000) { v *= 2 ** 1000; e -= 1000; }
  while (e < -1000) { v *= 2 ** -1000; e += 1000; }
  v *= 2 ** e;
  return neg ? -v : v;
}

/** statistics.mean(): exact rational sum, one correctly rounded division. */
export function pyMean(xs: number[]): number {
  if (!xs.length) throw new Error("mean requires at least one data point");
  let S = 0n;
  for (const x of xs) {
    const { neg, M, E } = decompose(x);
    const t = M << BigInt(E + 1074);
    S += neg ? -t : t;
  }
  return fracToDouble(S, BigInt(xs.length) << 1074n);
}

/** Python 3.12+ sum() of floats (Neumaier compensated summation). */
export function pySum(xs: Iterable<number>): number {
  let f = 0, c = 0;
  for (const x of xs) {
    const t = f + x;
    if (Math.abs(f) >= Math.abs(x)) c += (f - t) + x; else c += (x - t) + f;
    f = t;
  }
  if (c && Number.isFinite(c)) f += c;
  return f;
}

/** repr() of a Python float (assumes the value was a float, not an int). */
export function pyFloatStr(x: number | null | undefined): string {
  if (x === null || x === undefined) return "None";
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  const a = Math.abs(x);
  if (a !== 0 && (a < 1e-4 || a >= 1e16)) {
    const [m, e] = x.toExponential().split("e");
    const n = Number(e);
    return `${m}e${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}`;
  }
  return Number.isInteger(x) ? `${x}.0` : String(x);
}

/** f"{x:.2f}" */
export const fmt2 = (x: number) => pyRound(x, 2).toFixed(2);
/** f"{n:,}" for an int */
export const fmtComma = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** csv.DictReader over a whole file (handles quoted fields). */
export function csvDicts(path: string): Record<string, string>[] {
  const text = readText(path);
  const rows: string[][] = [];
  let row: string[] = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0] === ""));   // DictReader skips blank rows
  const [head, ...body] = nonEmpty;
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? (null as unknown as string)])));
}

/** Lines of a file the way Python's text-mode iteration yields them (universal newlines). */
export function pyLines(path: string): string[] | null {
  let t: string;
  try { t = readFileSync(path, "utf8"); } catch { return null; }
  const out = t.split(/\r\n|\r|\n/);
  if (out[out.length - 1] === "") out.pop();
  return out;
}
