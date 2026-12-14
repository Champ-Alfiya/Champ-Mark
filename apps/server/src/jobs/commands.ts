/** Every benchmark command the hub starts, in one place. The runners are TypeScript (apps/bench), run with the
 *  workspace's tsx; each entry is [executable, ...args] and runs with cwd = BENCH (results are written there).
 *  Set BENCH_RUNTIME=python to fall back to the original Python scripts. */
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BENCH } from "../config";
import { floatRepr } from "../views/results/pyjson";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../..");     // ai-model-hub/
const TSX = process.env.TSX ?? join(ROOT, "node_modules", ".bin", "tsx");
const SRC = join(ROOT, "apps", "bench", "src");
export const PYTHON = process.env.PYTHON ?? "python3";
const PY = process.env.BENCH_RUNTIME === "python";
/** str(float) as Python prints it in a command line (1.5 -> "1.5", 20.0 -> "20.0"); both runtimes parse it the same. */
const f = (x: number) => floatRepr(x);
const tool = (ts: string, py: string) => (PY ? [PYTHON, join(BENCH, py)] : [TSX, join(SRC, ts)]);

export const CMD = {
  /** run_benchmark: the frozen task pack on one model, 3 runs, budget cap. */
  benchRun: (model: string, budgetUsd: number) =>
    [...tool("obench.ts", "obench.py"), "run", "--runs", "3", "--models", model, "--budget", f(budgetUsd), "--workers", "6"],
  /** run_benchmark: rebuild results/scores.csv afterwards. */
  benchReport: () => [...tool("obench.ts", "obench.py"), "report"],
  /** plan_run: one call per kind (decision / chat). */
  planRun: (models: string[], kind: string, budget: number, rerun: boolean) =>
    [...tool("pbench.ts", "planning/pbench.py"), "run", "--models", models.join(","), "--kind", kind,
      "--budget", f(budget), "--workers", "10", ...(rerun ? ["--rerun"] : [])],
  planReport: () => [...tool("pbench.ts", "planning/pbench.py"), "report"],
  /** bigplan_run */
  bigplanRun: (cap: number) => [...tool("bpbench.ts", "bigplan/bpbench.py"), "run", "--budget", f(cap)],
};

/** Timeouts (seconds), as in server.py. */
export const TIMEOUT = { benchRun: 3600, benchReport: 600, planRun: 1800, planReport: 120, bigplanRun: 7200 };
