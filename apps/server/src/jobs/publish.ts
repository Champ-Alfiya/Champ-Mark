/** Engine -> edge publisher (port of engine/publish.py). Builds the page views, tests and runs with the TypeScript
 *  view functions and sends them to the edge app's token-protected /ingest API; uploads changed artifacts.
 *
 *  Config (env vars):
 *    EDGE_URL          edge app base URL                 (default http://localhost:8788)
 *    INGEST_TOKEN      engine token (or engine/.ingest_token, never committed)
 *    ENGINE_STATE_DIR  upload manifest folder            (default engine/.state)
 *  The views read the hub's data the usual way (HUB_STATE_DIR, BENCH_DIR; see config.ts). */
import { existsSync, mkdirSync, opendirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH } from "../config";
import { metaView, usageModelsView } from "../views/basic";
import { hotView, marketView, modelsView, overviewView, videoView } from "../views/core";
import { bigplanView, frontendView, jevAudit, jevView, planningView, visionView } from "../views/results";
import { FE_DIR, testsDetail, testsIndex } from "../views/results/tests";
import { cpSlice, pyStr } from "../views/results/pyjson";
import { dumps } from "./pyval";

type J = Record<string, any>;
const ENGINE_DIR = fileURLToPath(new URL("../../../../engine/", import.meta.url));
export const EDGE = (process.env.EDGE_URL || "http://localhost:8788").replace(/\/+$/, "");
export const STATE = process.env.ENGINE_STATE_DIR || join(ENGINE_DIR, ".state");
const TOKEN_FILE = join(ENGINE_DIR, ".ingest_token");
export const TOKEN = process.env.INGEST_TOKEN || (existsSync(TOKEN_FILE) ? readFileSync(TOKEN_FILE, "utf8").trim() : "");

/** Same as Python's SystemExit(msg): stop the publisher with a message. */
export class Exit extends Error {}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One /ingest call: 4 attempts, 2/4/6/8 s apart on 5xx or network errors; 4xx stops at once. */
export async function call(method: string, path: string, body?: unknown, ctype = "application/json", raw = false): Promise<any> {
  const data = raw ? (body as Buffer) : body !== undefined ? JSON.stringify(body) : undefined;
  let err = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(EDGE + path, { method, body: data, headers: { Authorization: "Bearer " + TOKEN, "Content-Type": ctype }, signal: AbortSignal.timeout(120_000) });
      if (r.ok) { const t = await r.text(); return JSON.parse(t || "null"); }
      const msg = (await r.text().catch(() => "")).slice(0, 300);
      if (r.status < 500) throw new Exit(`${method} ${path} -> HTTP ${r.status}: ${msg}`);
      err = `HTTP ${r.status}: ${msg}`;
    } catch (e) {
      if (e instanceof Exit) throw e;
      err = String((e as Error)?.message ?? e);
    }
    await sleep(2000 * (attempt + 1));
  }
  throw new Exit(`${method} ${path} failed: ${err}`);
}

export const VIEW_FUNCS: Record<string, () => unknown> = {
  overview: overviewView, models: modelsView, market: marketView, vision: visionView, planning: planningView, bigplan: bigplanView,
  frontend: frontendView, video: videoView, hot: hotView, jev: jevView, meta: metaView, usage_models: usageModelsView, jev_audit: jevAudit,
};

export async function publishViews() {
  const views: J = {}, failed: string[] = [];
  for (const [name, fn] of Object.entries(VIEW_FUNCS)) {
    try { views[name] = await fn(); } catch (e) { failed.push(`${name}: ${(e as Error)?.message ?? e}`); }   // one broken view must not block the others
  }
  const r = await call("POST", "/ingest/batch", { views });
  console.log(`views: ${r.views} published` + (failed.length ? `, ${failed.length} failed: ${JSON.stringify(failed)}` : ""));
}

const KEEP_TOP = new Set(["suite", "task", "model", "run", "status", "answered", "provider", "cost", "secs", "score", "time"]);

export function runRow(suite: string, task: string, r: J): J {
  const payload: J = Object.fromEntries(Object.entries(r).filter(([k]) => !KEEP_TOP.has(k)));
  const fe = payload.fe;
  if (fe && typeof fe === "object" && fe.slug) fe.base = `/files/frontend/${fe.slug}/${task}/`;
  let status = pyStr(r.status || "?");
  if ([...status].length > 30 || status.startsWith("ERR")) {   // e.g. "ERR HTTP 429: ...": keep the short status, the detail goes in the payload
    payload.error_detail = status;
    status = "error";
  }
  const run = r.run || 1;
  return { suite, task, model: r.model || "?", run: typeof run === "number" ? Math.trunc(run) : Number.parseInt(String(run).trim(), 10), status,
    answered: r.answered ?? null, provider: r.provider ?? null, cost: r.cost ?? null, secs: r.secs ?? null,
    score: typeof r.score === "number" || typeof r.score === "boolean" ? r.score : null, at: r.time ?? null, payload };
}

export async function publishTests(only?: string | null) {
  const idx = testsIndex() as J;
  for (const s of idx.suites as J[]) {
    if (only && s.id !== only) continue;
    const tasks: J[] = [];
    let runs: J[] = [];
    for (const t of s.tasks as J[]) {
      const d = testsDetail(s.id, t.id) as J;
      if (d.error) continue;
      const body = Object.fromEntries(Object.entries(d.task as J).filter(([k]) => !["id", "title", "group", "tier"].includes(k)));
      tasks.push({ suite: s.id, id: t.id, title: cpSlice(t.title, 0, 300), grp: cpSlice(pyStr(t.group || ""), 0, 80), tier: cpSlice(pyStr(t.tier || ""), 0, 10), body });
      const seen = new Set<string>();
      for (const r of d.runs as J[]) {
        const row = runRow(s.id, t.id, r);
        const k = JSON.stringify([row.model, row.run]);
        if (seen.has(k)) runs = runs.filter((x) => !(x.task === t.id && JSON.stringify([x.model, x.run]) === k));   // same model+run twice: the later attempt wins
        seen.add(k);
        runs.push(row);
      }
    }
    await call("POST", "/ingest/batch", { replaceSuite: s.id, tasks });
    for (let i = 0; i < runs.length; i += 150) await call("POST", "/ingest/batch", { runs: runs.slice(i, i + 150) });
    console.log(`tests: ${s.id}: ${tasks.length} cases, ${runs.length} answers`);
  }
}

const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".png": "image/png", ".html": "text/html; charset=utf-8", ".wav": "audio/wav", ".mp4": "video/mp4", ".pdf": "application/pdf", ".csv": "text/plain; charset=utf-8" };
/** Path.glob("*"): entries of a folder, hidden ones skipped (as glob does). */
const visible = (dir: string) => { try { return rawDir(dir).filter((n) => !n.startsWith(".")).map((n) => join(dir, n)); } catch { return []; } };
/** os.listdir / os.scandir order (readdirSync sorts; Python doesn't), so uploads and the manifest come out in the same order. */
function rawDir(dir: string): string[] {
  const d = opendirSync(dir), out: string[] = [];
  try { for (let e; (e = d.readSync()); ) out.push(e.name); } finally { d.closeSync(); }
  return out;
}
const isDir = (p: string) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** Upload changed artifacts to R2 (screenshots, generated pages, test images). A local manifest skips unchanged files. */
export async function publishFiles() {
  if (!existsSync(STATE)) mkdirSync(STATE);   // exist_ok, no parents (as Python)
  const manF = join(STATE, "uploaded.json");
  const man: Record<string, string> = existsSync(manF) ? JSON.parse(readFileSync(manF, "utf8")) : {};
  const jobs: [string, string][] = [];
  const fe = join(FE_DIR, "pages");
  if (existsSync(fe)) {
    for (const a of visible(fe)) for (const b of visible(a)) for (const f of visible(b)) {
      if (["desk.jpg", "phone.jpg", "after.jpg", "page.html"].includes(basename(f))) jobs.push([f, `frontend/${basename(a)}/${basename(b)}/${basename(f)}`]);
    }
  }
  const img = join(BENCH, "vision", "img");
  if (existsSync(img)) {
    for (const n of rawDir(img)) {
      const f = join(img, n), ext = n.startsWith(".") && n.indexOf(".", 1) < 0 ? "" : extname(n);
      if (!isDir(f) && existsSync(f) && [".png", ".jpg", ".wav", ".mp4", ".pdf", ".csv"].includes(ext)) jobs.push([f, `vision-img/${n}`]);
    }
  }
  let sent = 0;
  for (const [f, key] of jobs) {
    const st = statSync(f);
    const sig = `${st.size}:${Math.trunc(st.mtimeMs / 1000)}`;
    if (man[key] === sig) continue;
    await call("PUT", "/ingest/files/" + key, readFileSync(f), TYPES[extname(f)] ?? "application/octet-stream", true);
    man[key] = sig;
    sent += 1;
    if (sent % 50 === 0) writeFileSync(manF, dumps(man));
  }
  writeFileSync(manF, dumps(man));
  console.log(`files: ${sent} uploaded, ${jobs.length - sent} unchanged`);
}

export interface PublishOpts { viewsOnly?: boolean; suite?: string | null; every?: number }

/** publish.py main(): once, or every N seconds. */
export async function publish(o: PublishOpts = {}) {
  if (TOKEN.length < 24) throw new Exit("Set INGEST_TOKEN (24+ chars) or write it to engine/.ingest_token");
  for (;;) {
    const t0 = Date.now();
    await publishViews();
    if (!o.viewsOnly) {
      await publishTests(o.suite);
      await publishFiles();
    }
    console.log(`published in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (!o.every) break;
    await sleep(o.every * 1000);
  }
}
