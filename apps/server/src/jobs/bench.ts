/** Benchmark runs (port of server.py): the request queue's run/stop/run_all, the planning-pack runs and the big-plan
 *  runs. One benchmark at a time; the queue file is the shared state the pages read. Commands live in commands.ts. */
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BENCH, CACHE, DATA } from "../config";
import { nowIso } from "../lib/io";
import { pyRound } from "../lib/py";
import { benchmark } from "../views/core";
import { BP_RUN, PLAN_RUN, planProgress } from "../views/results";
import { cpSlice, pyLines, pyLoads, pyStrip, pySum, toPlain } from "../views/results/pyjson";
import { CMD, TIMEOUT } from "./commands";
import { popen, run, waitFor, type Popen } from "./proc";
import { errStr, get, readK, splitlines, writeJsonPy } from "./pyval";

type J = Record<string, any>;
const QUEUE = join(DATA, "benchmark_queue.json");
export const RUN_BUDGET_USD = 1.50;

/** model -> the benchmark process running now */
export const RUNNING = new Map<string, Popen>();
/** models a person stopped mid-run */
export const STOPPED = new Set<string>();

export const readQueue = () => readK<J[]>(QUEUE, []);
export const writeQueue = (q: J[]) => writeJsonPy(QUEUE, q);

/** Stop the running benchmark and cancel everything waiting behind it (or just one model). Finished tasks stay saved. */
export function stopBenchmarks(only: string | null = null): string[] {
  const stopped: string[] = [];
  const q = readQueue();
  for (const x of q) {
    if (get(x, "status") === "waiting" && (only === null || x.model === only)) { Object.assign(x, { status: "requested" }); stopped.push(x.model); }
  }
  writeQueue(q);
  for (const [mid, proc] of [...RUNNING]) {
    if (only !== null && mid !== only) continue;
    STOPPED.add(mid); stopped.push(mid);
    try { proc.terminate(); } catch { /* as Python */ }
  }
  return stopped;
}

export function setQueue(model: string, fields: J) {
  const q = readQueue();
  for (const x of q) if (x.model === model) Object.assign(x, fields);
  writeQueue(q);
}

export function resetStaleRuns() {
  const q = readQueue();
  for (const x of q) {
    if (["running", "waiting"].includes(get(x, "status"))) {
      Object.assign(x, { status: "failed", result: "Interrupted: the hub restarted during the run. Press run again; finished tasks are kept." });
    }
  }
  writeQueue(q);
}

const readText = (f: string) => readFileSync(f, "utf8").replace(/\r\n?/g, "\n");

/** Runs the frozen task pack on one model (3 runs, budget cap), then rebuilds the scores the hub reads. */
export async function runBenchmark(model: string) {
  const log = join(CACHE, `bench_${model.replace(/[^A-Za-z0-9_.-]/g, "_")}.log`);
  setQueue(model, { status: "running", started: nowIso(), log: log.split("/").pop() });
  try {
    let rc: number;
    const fd = openSync(log, "w");
    try {
      const proc = popen(CMD.benchRun(model, RUN_BUDGET_USD), { cwd: BENCH, stdout: fd, stderr: "stdout" });
      RUNNING.set(model, proc);
      try {
        const r = await waitFor(proc, TIMEOUT.benchRun);
        if (r === "timeout") { proc.kill(); rc = -9; } else rc = r;
      } finally {
        RUNNING.delete(model);
      }
      await run(CMD.benchReport(), { cwd: BENCH, stdout: "ignore", stderr: fd, timeout: TIMEOUT.benchReport });
    } finally {
      closeSync(fd);
    }
    const tail = splitlines(pyStrip(readText(log))).slice(-3);
    const spent = [...tail].reverse().find((l) => l.includes("Spent this session")) ?? "";
    const lanes = Object.values(benchmark().lanes).filter((L: J) => L.models.some((m: J) => m.model === model)).map((L: J) => L.label);
    if (STOPPED.has(model)) {
      STOPPED.delete(model);
      setQueue(model, { status: "stopped", finished: nowIso(), partial: true,
        result: `Stopped by a person. Finished tasks are kept; press Resume to do the rest. ${spent}` });
      return;
    }
    const ok = rc === 0 && lanes.length > 0;
    const capped = readText(log).includes("BUDGET REACHED");
    setQueue(model, { status: ok ? "done" : "failed", finished: nowIso(), partial: capped,
      result: ok ? `${capped ? "Stopped at the spending cap: " : ""}tested in ${lanes.length} jobs. ${spent}` : `Didn't complete. ${cpSlice(tail.join(" "), 0, 200)}` });
  } catch (e) {
    setQueue(model, { status: "failed", finished: nowIso(), result: cpSlice(errStr(e), 0, 200) });
  }
}

/** The background loop behind /api/queue/run_all: each model in turn, skipping any stopped while it waited. */
export async function runAll(todo: string[]) {
  for (const mid of todo) {
    const cur = readQueue().find((x) => x.model === mid && get(x, "kind", "model") === "model") ?? {};
    if (get(cur, "status") !== "waiting") continue;   // stopped while waiting
    await runBenchmark(mid);
  }
}

// ------------------------------------------------------------------ decision models leaderboard (planning pack)
const PLAN_DIR = join(BENCH, "planning");
const PLAN_LOG = join(BENCH, "results", "planning", "runlog.jsonl");
export const PLAN_EST: Record<string, number> = { decision: 0.006, chat: 0.02 };
export const PLAN_CAP = 0.50;

export const planLineup = (): J => readK(join(PLAN_DIR, "models.json"), { decision: [], chat: [], reference: "anthropic/claude-opus-5.5" });
/** [json.loads(l) for l in open(log)]: raises on a bad or blank line, like Python. */
const jsonlPlan = (): J[] => (existsSync(PLAN_LOG) ? pyLines(PLAN_LOG).map((l) => toPlain(pyLoads(l.replace(/\n$/, "")))) : []);

export function planModels(action: unknown, modelIn: unknown, kindIn: unknown): J {
  const model = pyStrip(typeof modelIn === "string" ? modelIn : modelIn ? String(modelIn) : "");
  if (!/^[a-z0-9][\p{L}\p{N}_.-]*\/[\p{L}\p{N}_.:-]+$/u.test(model)) return { error: "Use an OpenRouter model id like liquid/d1-ultra." };
  const kind = kindIn === "chat" ? "chat" : "decision";
  const L = planLineup();
  for (const k of ["decision", "chat"]) L[k] = (get(L, k, []) as string[]).filter((m) => m !== model);
  if (action === "add") L[kind].push(model);
  writeJsonPy(join(PLAN_DIR, "models.json"), L);
  return { ok: true, lineup: L };
}

export function planRun(modelsIn: unknown, rerun = false, by = "hub"): J {
  if (get(PLAN_RUN, "running")) return { error: "A planning benchmark is already running." };
  const L = planLineup();
  const chat: string[] = get(L, "chat", []);
  const allm = [...get(L, "decision", []), ...chat];
  const models = ((modelsIn || []) as unknown[]).filter((m) => allm.includes(m) || m === get(L, "reference")) as string[];
  if (!models.length) return { error: "Add the model to the lineup first." };
  const est = pySum(models.map((m) => PLAN_EST[chat.includes(m) ? "chat" : "decision"]!), () => true);
  const groups: Record<string, string[]> = { decision: models.filter((m) => !chat.includes(m)), chat: models.filter((m) => chat.includes(m)) };
  const startLines = existsSync(PLAN_LOG) ? pyLines(PLAN_LOG).length : 0;
  Object.assign(PLAN_RUN, { running: true, models, started: nowIso(), by, estimate: pyRound(est, 3), total_calls: models.length * 90,
    start_lines: startLines, done_calls: 0, spent: 0.0, error: null, finished: null });
  (async () => {
    try {
      for (const [kind, ms] of Object.entries(groups)) {
        if (!ms.length) continue;
        const budget = PLAN_CAP + pySum(jsonlPlan().map((r) => get(r, "cost") || 0));
        await run(CMD.planRun(ms, kind, budget, rerun), { cwd: BENCH, stdout: "pipe", stderr: "pipe", timeout: TIMEOUT.planRun });
      }
      await run(CMD.planReport(), { cwd: BENCH, stdout: "pipe", stderr: "pipe", timeout: TIMEOUT.planReport });
    } catch (e) {
      PLAN_RUN.error = cpSlice(errStr(e), 0, 160);
    } finally {
      Object.assign(PLAN_RUN, { running: false, finished: nowIso() });
      planProgress();
    }
  })().catch((e) => console.error("plan run:", e));
  return { ok: true, estimate: pyRound(est, 3), models };
}

// ------------------------------------------------------------------ planning & architecture (big models)
const BP_DIR = join(BENCH, "results", "bigplan");
export const BP_CAP = 20.0;

export function bigplanRun(by = "hub"): J {
  if (get(BP_RUN, "running")) return { error: "Already running." };
  Object.assign(BP_RUN, { running: true, by, started: nowIso() });
  (async () => {
    try {
      const fd = openSync(join(BP_DIR, "run.log"), "a");
      try { await run(CMD.bigplanRun(BP_CAP), { cwd: BENCH, stdout: fd, stderr: "stdout", timeout: TIMEOUT.bigplanRun }); }
      finally { closeSync(fd); }
    } finally {
      Object.assign(BP_RUN, { running: false, finished: nowIso() });
    }
  })().catch((e) => console.error("bigplan run failed:", errStr(e)));   // Python: the thread dies with a traceback
  return { ok: true, cap: BP_CAP };
}
