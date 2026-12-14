/** Plumbing shared by the CLIs: HTTP like urllib (HTTPError for non-2xx), a thread-pool stand-in, sleep,
 *  a small argparse, and Python-style printing. */
import { dumps, loads, toFloat } from "./py";

export const sleep = (s: number) => new Promise<void>((r) => setTimeout(r, s * 1000));
export const now = () => Date.now() / 1000;   // time.time()

const ERRNO: Record<string, string> = {
  ECONNREFUSED: "[Errno 61] Connection refused", ECONNRESET: "[Errno 54] Connection reset by peer",
  ENOTFOUND: "[Errno 8] nodename nor servname provided, or not known", ETIMEDOUT: "[Errno 60] Operation timed out",
  EHOSTUNREACH: "[Errno 65] No route to host", ENETUNREACH: "[Errno 51] Network is unreachable",
};

/** urllib.error.HTTPError */
export class HTTPError extends Error {
  constructor(public code: number, public body: Buffer) { super(`HTTP Error ${code}`); }
  read(): Buffer { return this.body; }
}

/** urllib.request.urlopen(Request(url, json body, headers), timeout) + json.load(response).
 *  Throws HTTPError on a non-2xx answer, JSONDecodeError on a non-JSON body, and other errors on network failure. */
export async function urlopenJson(url: string, body: unknown | undefined, headers: Record<string, string>, timeout: number): Promise<any> {
  const raw = await urlopen(url, body, headers, timeout);
  return loads(raw.toString("utf8"));
}
export async function urlopen(url: string, body: unknown | undefined, headers: Record<string, string>, timeout: number): Promise<Buffer> {
  let r: Response;
  try {
    r = await fetch(url, {
      method: body === undefined ? "GET" : "POST", headers,
      body: body === undefined ? undefined : dumps(body),
      signal: AbortSignal.timeout(timeout * 1000),
    });
  } catch (e: any) {
    if (e?.name === "TimeoutError") throw new Error("timed out");
    const c = e?.cause;
    const py = c?.code && c.code in ERRNO ? ERRNO[c.code] : null;   // how Python's urllib words the common ones (macOS errno)
    throw new Error(py ? `<urlopen error ${py}>` : `<urlopen error ${c?.code ? `[${c.code}] ` : ""}${c?.message ?? e?.message ?? e}>`);
  }
  let buf: Buffer;
  try { buf = Buffer.from(await r.arrayBuffer()); } catch (e: any) {
    throw new Error(e?.name === "TimeoutError" ? "timed out" : String(e?.message ?? e));
  }
  if (r.status < 200 || r.status >= 300) throw new HTTPError(r.status, buf);
  return buf;
}
/** str(e)[:n] for an exception, as the scripts log it. */
export const errStr = (e: unknown): string => (e instanceof HTTPError ? `HTTP Error ${e.code}` : e instanceof Error ? e.message : String(e));
/** bytes.decode() of a body (errors="ignore" drops bad bytes). */
export const decode = (b: Buffer, ignore = false): string => {
  if (!ignore) return new TextDecoder("utf-8", { fatal: false }).decode(b);
  return new TextDecoder("utf-8", { fatal: false }).decode(b).replace(/�/g, "");
};
/** Python str slicing by code points: s[:n] */
export const head = (s: string, n: number): string => { const a = Array.from(s); return a.length <= n ? s : a.slice(0, n).join(""); };
export const tail = (s: string, n: number): string => { const a = Array.from(s); return a.length <= n ? s : a.slice(a.length - n).join(""); };
export const cplen = (s: string): number => Array.from(s).length;

/** ThreadPoolExecutor(workers).map(fn, items): runs up to `workers` at once; `each` sees results in item order. */
export async function poolMap<T, R>(items: T[], workers: number, fn: (x: T) => Promise<R>, each?: (r: R, i: number) => void): Promise<R[]> {
  const out: R[] = new Array(items.length);
  const done: boolean[] = new Array(items.length).fill(false);
  let next = 0, emitted = 0;
  const flush = () => { while (emitted < items.length && done[emitted]) { each?.(out[emitted]!, emitted); emitted++; } };
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
      done[i] = true;
      flush();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(workers, items.length)) }, worker));
  flush();
  return out;
}
/** as_completed: `each` sees results in completion order. */
export async function poolCompleted<T, R>(items: T[], workers: number, fn: (x: T) => Promise<R>, each: (r: R) => void): Promise<void> {
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; each(await fn(items[i]!)); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(workers, items.length)) }, worker));
}

/** print(*args) */
export const print = (...a: string[]) => { process.stdout.write(a.join(" ") + "\n"); };

// ---------------------------------------------------------------- argparse (the subset the scripts use)
export interface Opt { type?: "int" | "float" | "str"; default?: unknown; choices?: string[]; flag?: boolean }
export interface Spec { positional?: { name: string; choices: string[] }; sub?: Record<string, Record<string, Opt>>; opts?: Record<string, Opt> }

export function parseArgs(argv: string[], spec: Spec, prog: string): Record<string, any> {
  const usage = (msg: string): never => {
    process.stderr.write(`usage: ${prog} [-h] ...\n${prog}: error: ${msg}\n`);
    process.exit(2);
  };
  const out: Record<string, any> = {};
  let opts: Record<string, Opt> = { ...(spec.opts ?? {}) };
  const rest: string[] = [];
  let cmdSeen = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-h" || a === "--help") { process.stdout.write(`usage: ${prog} ${spec.sub ? "{" + Object.keys(spec.sub).join(",") + "}" : "{" + spec.positional!.choices.join(",") + "}"} [options]\n`); process.exit(0); }
    if (a.startsWith("--")) {
      let [name, v] = a.slice(2).split(/=(.*)/s) as [string, string | undefined];
      const matches = Object.keys(opts).filter((k) => k === name || k.startsWith(name!));
      const k = matches.includes(name!) ? name! : matches.length === 1 ? matches[0]! : usage(matches.length ? `ambiguous option: --${name}` : `unrecognized arguments: ${a}`);
      const o = opts[k]!;
      if (o.flag) { out[attr(k)] = true; continue; }
      if (v === undefined) { v = argv[++i]; if (v === undefined) usage(`argument --${k}: expected one argument`); }
      out[attr(k)] = conv(v!, o, k, usage);
      continue;
    }
    if (!cmdSeen) {
      cmdSeen = true;
      const choices = spec.sub ? Object.keys(spec.sub) : spec.positional!.choices;
      if (!choices.includes(a)) usage(`argument cmd: invalid choice: '${a}' (choose from ${choices.map((c) => `'${c}'`).join(", ")})`);
      out.cmd = a;
      if (spec.sub) opts = { ...opts, ...spec.sub[a] };
      continue;
    }
    rest.push(a);
  }
  if (!cmdSeen) usage("the following arguments are required: cmd");
  if (rest.length) usage(`unrecognized arguments: ${rest.join(" ")}`);
  for (const [k, o] of Object.entries(opts)) if (!(attr(k) in out)) out[attr(k)] = o.flag ? false : o.default ?? null;
  return out;
}
const attr = (k: string) => k.replaceAll("-", "_");
function conv(v: string, o: Opt, k: string, usage: (m: string) => never): unknown {
  if (o.choices && !o.choices.includes(v)) usage(`argument --${k}: invalid choice: '${v}'`);
  if (o.type === "int") { if (!/^\s*[-+]?\d+\s*$/.test(v)) usage(`argument --${k}: invalid int value: '${v}'`); return parseInt(v, 10); }
  if (o.type === "float") { try { return toFloat(v); } catch { return usage(`argument --${k}: invalid float value: '${v}'`); } }
  return v;
}

/** True when this module is the script being run (so tests can import a CLI without running it). */
export function isMain(url: string): boolean {
  const a = process.argv[1];
  return !!a && (url === pathToFileURL(resolvePath(a)).href || url === pathToFileURL(resolvePath(a + ".ts")).href);
}
import { pathToFileURL } from "node:url";
import { resolve as resolvePath } from "node:path";
