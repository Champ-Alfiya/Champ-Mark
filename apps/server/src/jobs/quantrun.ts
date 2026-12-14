/** Live precision test on the Multimodal page: run one model at Q8 and Q4 (and its normal route if it was never
 *  tested) on our use-case pack, then rebuild the results. Same runner, spending cap and weekly budget as the other
 *  benchmarks; one benchmark at a time across the hub. */
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "hono";
import { BENCH, CACHE } from "../config";
import { nowIso, readJson } from "../lib/io";
import { budgetBlock, testBudget } from "../actions/misc";
import { who } from "../auth/routes";
import { quantBench, benchmark } from "../views/core";
import { CMD, TIMEOUT } from "./commands";
import { popen, run, waitFor, type Popen } from "./proc";
import { RUN_BUDGET_USD, RUNNING, readQueue } from "./bench";

type R = { get: (p: string, h: (c: Context) => any) => void; post: (p: string, h: (c: Context, b: any) => any) => void };
const Q4 = ["fp4", "nvfp4", "mxfp4", "int4"], Q8 = ["fp8", "int8", "fp6"];
type QRun = { model: string; by: string; started: string; status: "running" | "done" | "failed" | "stopped"; log: string; finished?: string; result?: string };
let CUR: QRun | null = null, PROC: Popen | null = null;

/** Models we could precision-test: text models with at least one 8-bit and one 4-bit provider, not tested yet. */
export function quantOptions() {
  const eps = readJson<any>(join(CACHE, "endpoints.json"), {}), cat = readJson<any>(join(CACHE, "catalog.json"), {}).models ?? {};
  const done = new Set(Object.keys(quantBench()));
  const out: any[] = [];
  for (const [id, m] of Object.entries<any>(eps.models ?? {})) {
    if (done.has(id) || !(cat[id]?.output ?? ["text"]).includes("text")) continue;
    const e: any[] = m.endpoints ?? [];
    const q8 = e.filter((x) => Q8.includes(x.quant)), q4 = e.filter((x) => Q4.includes(x.quant));
    if (q8.length && q4.length) out.push({ model: id, q8: q8.map((x) => x.provider), q4: q4.map((x) => x.provider), providers: e.length });
  }
  return out.sort((a, b) => b.providers - a.providers || a.model.localeCompare(b.model));
}

function progress(log: string) {
  if (!existsSync(log)) return { done: 0, total: 0, spent: 0 };
  const t = readFileSync(log, "utf8");
  const total = +(t.match(/^(\d+) calls to make/m)?.[1] ?? 0);
  const steps = [...t.matchAll(/^\[(\d+)\/(\d+)\]/gm)], spent = [...t.matchAll(/spent \$([\d.]+)\)/g)];
  return { done: steps.length ? +steps.at(-1)![1]! : 0, total: total || (steps.length ? +steps.at(-1)![2]! : 0), spent: spent.length ? +spent.at(-1)![1]! : 0 };
}

async function runQuant(model: string, log: string) {
  const tested = Object.values(benchmark().lanes).some((L: any) => L.models.some((m: any) => m.model === model));
  const models = [`${model}@q8`, `${model}@q4`, ...(tested ? [] : [model])].join(",");
  const fd = openSync(log, "w");
  try {
    PROC = popen(CMD.benchRun(models, RUN_BUDGET_USD), { cwd: BENCH, stdout: fd, stderr: "stdout" });
    RUNNING.set(`${model}@quant`, PROC);
    const r = await waitFor(PROC, TIMEOUT.benchRun);
    if (r === "timeout") PROC.kill();
    RUNNING.delete(`${model}@quant`);
    await run(CMD.benchReport(), { cwd: BENCH, stdout: "ignore", stderr: fd, timeout: TIMEOUT.benchReport });
    if (CUR && CUR.status === "running") {
      const p = progress(log);
      CUR = { ...CUR, status: r === 0 ? "done" : "failed", finished: nowIso(), result: r === 0 ? `Finished: ${p.done} answers, $${p.spent.toFixed(3)} spent.` : `Didn't complete (exit ${r}).` };
    }
  } catch (e) {
    if (CUR) CUR = { ...CUR, status: "failed", finished: nowIso(), result: String((e as Error).message ?? e).slice(0, 200) };
  } finally {
    closeSync(fd); PROC = null; testBudget(true).catch(() => {});
  }
}

export function registerQuantRun(r: R) {
  r.get("/api/small/quant/options", () => ({ models: quantOptions(), budget_usd: RUN_BUDGET_USD }));
  r.get("/api/small/quant/status", () => (CUR ? { ...CUR, log: undefined, ...progress(CUR.log) } : { status: "idle" }));
  r.post("/api/small/quant/run", async (c, b) => {
    const w = who(c), model = typeof b?.model === "string" ? b.model.trim() : "";
    if (!quantOptions().some((o) => o.model === model)) return c.json({ error: "Pick a model from the list: it needs 8-bit and 4-bit providers and no results yet." }, 400);
    if (CUR?.status === "running" || RUNNING.size || readQueue().some((x) => x.status === "running")) return c.json({ error: "Another benchmark is running. Try again when it finishes." }, 409);
    const blk = await budgetBlock(); if (blk) return c.json(blk, 402);
    const log = join(CACHE, `quant_${model.replace(/[^A-Za-z0-9_.-]/g, "_")}.log`);
    CUR = { model, by: w?.user.name ?? "someone", started: nowIso(), status: "running", log };
    runQuant(model, log);   // in the background; the page polls /status
    return { ok: true, model, budget_usd: RUN_BUDGET_USD };
  });
  r.post("/api/small/quant/stop", () => {
    if (CUR?.status !== "running" || !PROC) return { ok: false };
    CUR = { ...CUR, status: "stopped", finished: nowIso(), result: "Stopped by a person. Finished answers are kept." };
    PROC.kill();
    return { ok: true };
  });
}
