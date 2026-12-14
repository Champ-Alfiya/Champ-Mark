/** POST endpoints for refresh and benchmark runs (port of server.py's do_POST branches). */
import type { Context } from "hono";
import { join } from "node:path";
import { CACHE } from "../config";
import { nowIso } from "../lib/io";
import { post } from "../routes";
import { cpSlice, pyStr } from "../views/results/pyjson";
import { bigplanRun, planModels, planRun, readQueue, RUN_BUDGET_USD, runAll, runBenchmark, stopBenchmarks, writeQueue } from "./bench";
import { budgetBlock } from "../actions/misc";   // Group 1 port of budget_block() (shares test_budget()'s 2-minute cache with /api/testbudget)
import { refresh } from "./refresh";
import { get, PyFloat, readK, truthy } from "./pyval";

type J = Record<string, any>;
/** Reply as JSON; PyFloat values become plain numbers. */
const send = (c: Context, obj: unknown, code = 200) =>
  c.json(JSON.parse(JSON.stringify(obj, (_k, v) => (v instanceof PyFloat ? v.v : v))), code as 200);
/** str(x or default)[:n] */
const s = (v: unknown, dflt: string, n?: number) => { const t = pyStr(truthy(v) ? v : dflt); return n === undefined ? t : cpSlice(t, 0, n); };
const catalog = (): J => get(readK<J>(join(CACHE, "catalog.json"), {}), "models", {});
const isTextModel = (m: J | undefined) => ((truthy(get(m ?? {}, "output")) ? m!.output : ["text"]) as string[]).includes("text");
/** Start a background job the way server.py starts a daemon thread: the reply does not wait. */
const background = (p: Promise<unknown>) => { p.catch((e) => console.error(JSON.stringify({ level: "error", job: true, message: String(e) }))); };

post("/api/refresh", async (c) => send(c, await refresh("manual")));

post("/api/planning/models", (c, d: J) => send(c, planModels(get(d, "action"), get(d, "model"), get(d, "kind"))));

post("/api/planning/run", async (c, d: J) => {
  const b = await budgetBlock();
  if (b) return send(c, b, 402);
  return send(c, planRun(get(d, "models"), truthy(get(d, "rerun")), s(get(d, "by"), "hub", 40)));
});

post("/api/bigplan/run", async (c, d: J) => {
  const b = await budgetBlock();
  if (b) return send(c, b, 402);
  return send(c, bigplanRun(s(get(d, "by"), "hub", 60)));
});

post("/api/queue/delete", (c, d: J) => {
  const q = readQueue();
  const match = (x: J) => x.model === get(d, "model") && get(x, "at") === get(d, "at");
  const keep = q.filter((x) => !match(x));
  if (q.filter(match).some((x) => get(x, "status") === "running")) return send(c, { error: "That benchmark is running; delete it when it finishes." }, 409);
  writeQueue(keep);
  return send(c, { deleted: q.length - keep.length });
});

post("/api/queue", (c, d: J) => {
  const mid = s(get(d, "model"), "", 120);
  const kind = get(d, "kind") === "job" ? "job" : "model";
  if (!mid) return send(c, { error: "Which model?" }, 400);
  const q = readQueue();
  if (kind === "job" || !q.filter((x) => get(x, "kind", "model") === "model").map((x) => x.model).includes(mid)) {
    q.push({ model: mid, at: nowIso(), by: s(get(d, "by"), "anonymous", 60), why: s(get(d, "why"), "Requested from the model page", 300), status: "requested", kind });
    writeQueue(q);
  }
  return send(c, { ok: true });
});

post("/api/queue/run_all", async (c, d: J) => {
  const b = await budgetBlock();
  if (b) return send(c, b, 402);
  // run several models one after another (each has its own spending cap)
  const items = ((truthy(get(d, "items")) ? d.items : []) as unknown[])
    .filter((x): x is J => typeof x === "object" && x !== null && !Array.isArray(x) && truthy(get(x, "model"))).slice(0, 10);
  if (!items.length) return send(c, { error: "Nothing to run." }, 400);
  if (readQueue().some((x) => get(x, "status") === "running")) return send(c, { error: "A benchmark is already running. Wait for it to finish." }, 409);
  const cat = catalog();
  const todo: string[] = [];
  const q = readQueue();
  for (const it of items) {
    const mid = cpSlice(pyStr(it.model), 0, 120);
    if (!Object.hasOwn(cat, mid) || !isTextModel(cat[mid])) continue;
    const hit = q.find((x) => x.model === mid && get(x, "kind", "model") === "model");
    if (!hit) q.push({ model: mid, at: nowIso(), by: s(get(d, "by"), "anonymous", 60), why: s(get(it, "why"), "Test queue", 300), status: "waiting", kind: "model" });
    else if (["requested", "failed", "stopped", null].includes(get(hit, "status"))) hit.status = "waiting";
    todo.push(mid);
  }
  writeQueue(q);
  background(runAll(todo));
  return send(c, { ok: true, models: todo, budget_each_usd: RUN_BUDGET_USD });
});

post("/api/queue/stop", (c, d: J) =>
  send(c, { ok: true, stopped: stopBenchmarks(truthy(get(d, "model")) ? cpSlice(pyStr(d.model), 0, 120) : null) }));

post("/api/queue/run", async (c, d: J) => {
  const b = await budgetBlock();
  if (b) return send(c, b, 402);
  const mid = s(get(d, "model"), "");
  const q = readQueue();
  const item = q.find((x) => x.model === mid && get(x, "kind", "model") === "model");
  if (!item) return send(c, { error: "Only model requests can run automatically. A new job needs test tasks first." }, 400);
  if (get(item, "status") === "running") return send(c, { error: "Already running." }, 409);
  if (q.some((x) => get(x, "status") === "running")) return send(c, { error: "Another benchmark is running. Try again when it finishes." }, 409);
  const cat = catalog();
  if (!isTextModel(get(cat, mid, {}))) return send(c, { error: "Only text models can run the task pack. Image models need the Designer test." }, 400);
  background(runBenchmark(mid));
  return send(c, { ok: true, budget_usd: RUN_BUDGET_USD });
});

