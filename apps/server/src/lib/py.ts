/** Small helpers that reproduce Python semantics the original code relies on, so outputs match exactly. */

/** Python's round(x, n), exactly: rounds the true binary value of x, ties to even
 *  (round(2.675, 2) == 2.67 because 2.675 is stored slightly below; round(0.125, 2) == 0.12; round(2.5) == 2). */
export function pyRound(x: number, n = 0): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const neg = x < 0, ax = Math.abs(x);
  // exact decomposition: ax = M * 2^E with integer M
  const dv = new DataView(new ArrayBuffer(8)); dv.setFloat64(0, ax);
  const hi = dv.getUint32(0), lo = dv.getUint32(4), bexp = (hi >>> 20) & 0x7ff;
  let M = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo), E: number;
  if (bexp === 0) E = -1074; else { M |= 1n << 52n; E = bexp - 1075; }
  let q: bigint;
  if (n >= 0) {
    const N = M * 10n ** BigInt(n);
    if (E >= 0) q = N << BigInt(E);
    else { const d = 1n << BigInt(-E), r = N % d; q = N / d; const twice = 2n * r; if (twice > d || (twice === d && q % 2n === 1n)) q += 1n; }
  } else {   // negative n: round to tens, hundreds...
    const P = 10n ** BigInt(-n), N = E >= 0 ? M << BigInt(E) : M, d = E >= 0 ? P : P << BigInt(-E);
    const r = N % d; q = N / d; const twice = 2n * r; if (twice > d || (twice === d && q % 2n === 1n)) q += 1n;
    const v = Number(q * P); return neg ? -v : v;
  }
  const v = Number(`${q}e-${n}`);
  return neg ? -v : v;
}

export const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Stable sort by a key function that returns a tuple, compared element by element like Python. */
export function sortBy<T>(xs: T[], key: (x: T) => (number | string | boolean | null | undefined)[], reverse = false): T[] {
  const cmp = (a: unknown, b: unknown): number => {
    if (a === b) return 0;
    if (typeof a === "number" && typeof b === "number") return a < b ? -1 : 1;
    if (typeof a === "boolean" || typeof b === "boolean") return Number(a) - Number(b);
    return String(a) < String(b) ? -1 : 1;
  };
  return xs.map((x, i) => ({ x, i, k: key(x) })).sort((p, q) => {
    for (let j = 0; j < Math.max(p.k.length, q.k.length); j++) {
      const c = cmp(p.k[j], q.k[j]);
      if (c) return reverse ? -c : c;
    }
    return p.i - q.i;
  }).map((p) => p.x);
}

/** collections.Counter-like tally. */
export function counter<T extends string | number>(xs: Iterable<T>): Map<T, number> {
  const m = new Map<T, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}

export const truthy = (v: unknown) => !(v === undefined || v === null || v === false || v === 0 || v === "" || (Array.isArray(v) && v.length === 0) || (typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0));
