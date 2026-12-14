/** File and network helpers, matching server.py's behaviour (same files, same defaults, same retries). */
import { existsSync, readFileSync, renameSync, writeFileSync, appendFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DATA } from "../config";

export function readJson<T>(path: string, fallback: T): T {
  try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return fallback; }
}

/** Atomic write: write a temp file, then rename over the target. */
export function writeJson(path: string, obj: unknown) {
  const tmp = path.replace(/\.[^./]+$/, "") + ".tmp";
  writeFileSync(tmp, JSON.stringify(obj, null, 1));
  renameSync(tmp, path);
}

export const readText = (path: string, fallback = "") => { try { return readFileSync(path, "utf8"); } catch { return fallback; } };
export const exists = (path: string) => existsSync(path);
export const mtime = (path: string) => { try { return statSync(path).mtimeMs / 1000; } catch { return 0; } };

/** Rows of a JSONL file. Lines that are not valid JSON are skipped. */
export function jsonlFile<T = Record<string, unknown>>(path: string): T[] {
  const out: T[] = [];
  for (const line of readText(path).split("\n")) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as T); } catch { /* skip */ }
  }
  return out;
}

/** Rows of data/<name>.jsonl; older rows get a derived id, exactly like jsonl_rows() in server.py. */
export function jsonlRows(name: string): Record<string, any>[] {
  const f = join(DATA, name);
  if (!existsSync(f)) return [];
  const rows = readText(f).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as Record<string, any>);
  for (const r of rows) {
    if (r.id === undefined) r.id = String(r.at ?? "").replace(/\W/g, "") + "-" + String(r.model ?? "").replace(/\W/g, "").slice(0, 20);
  }
  return rows;
}

export function appendJsonl(name: string, row: unknown) {
  appendFileSync(join(DATA, name), JSON.stringify(row) + "\n");
}

/** UTC timestamp like 2026-12-11T13:36:31Z (no milliseconds), as server.py writes it. */
export const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

/** Key from an environment variable first (containers), else from a KEY=value line in a file. */
export function keyFrom(path: string, name: string): string | null {
  if (process.env[name]) return process.env[name]!;
  const m = readText(path).match(new RegExp(`${name}=(\\S+)`));
  return m ? m[1]! : null;
}

export class HttpError extends Error {
  constructor(public code: number, public body: string) { super(`HTTP Error ${code}: ${body.slice(0, 200)}`); }
}

/** JSON over HTTP with server.py's retry rules: 429/5xx and network errors retry twice (2 s, 4 s). */
export async function httpJson<T = any>(url: string, key?: string | null, body?: unknown, timeoutS = 60): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "champions-ai-hub/0.1" };
  if (key) headers.Authorization = "Bearer " + key;
  let last: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch(url, { method: body !== undefined ? "POST" : "GET", headers, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutS * 1000) });
      if (!r.ok) {
        const e = new HttpError(r.status, await r.text().catch(() => ""));
        if ([429, 500, 502, 503].includes(r.status) && attempt < 2) { last = e; await sleep(2000 * (attempt + 1)); continue; }
        throw e;
      }
      return (await r.json()) as T;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      last = e;
      if (attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
  }
  throw last;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
