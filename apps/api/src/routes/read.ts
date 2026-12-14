import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { SUITE_INFO, SUITES, Suite, ViewName, type TestsIndex } from "@hub/shared";
import type { AppEnv } from "../lib/env";
import { parse } from "../lib/db";

/** Read-only API: engine views, test cases and every model answer, plus people-written lists. */
export const read = new Hono<AppEnv>();

// One materialized view. ETag = last publish time, so browsers revalidate cheaply.
read.get("/views/:name", async (c) => {
  const name = ViewName.safeParse(c.req.param("name"));
  if (!name.success) throw new HTTPException(404, { message: "No such view." });
  const row = await c.env.DB.prepare("SELECT json, updated_at FROM views WHERE name = ?").bind(name.data).first<{ json: string; updated_at: string }>();
  if (!row) throw new HTTPException(404, { message: "Not published yet. Run the engine once." });
  const etag = `"${row.updated_at}"`;
  if (c.req.header("If-None-Match") === etag) return c.body(null, 304);
  c.header("ETag", etag);
  c.header("Cache-Control", "private, no-cache");
  c.header("X-Updated-At", row.updated_at);
  return c.body(row.json, 200, { "Content-Type": "application/json; charset=utf-8" });
});

read.get("/tests", async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT t.suite, t.id, t.title, t.grp, t.tier,
            (SELECT COUNT(*) FROM runs r WHERE r.suite = t.suite AND r.task = t.id AND r.status = 'ok') AS outputs
       FROM tasks t ORDER BY t.suite, t.rowid`).all<{ suite: Suite; id: string; title: string; grp: string; tier: string; outputs: number }>();
  const out: TestsIndex = { suites: SUITES.map((s) => ({ id: s, ...SUITE_INFO[s], tasks: rows.results.filter((r) => r.suite === s) })).filter((s) => s.tasks.length) };
  return c.json(out);
});

read.get("/tests/:suite/:task", async (c) => {
  const suite = Suite.safeParse(c.req.param("suite"));
  if (!suite.success) throw new HTTPException(404, { message: "Unknown test suite." });
  const taskId = c.req.param("task").slice(0, 40);
  const t = await c.env.DB.prepare("SELECT * FROM tasks WHERE suite = ? AND id = ?").bind(suite.data, taskId).first<Record<string, string>>();
  if (!t) throw new HTTPException(404, { message: "No such test." });
  const runs = await c.env.DB.prepare("SELECT * FROM runs WHERE suite = ? AND task = ? ORDER BY model, run").bind(suite.data, taskId).all<Record<string, unknown>>();
  return c.json({
    suite: suite.data,
    task: { ...t, body: parse(t.body, {}) },
    runs: runs.results.map((r) => ({ ...r, payload: parse(r.payload as string, {}) })),
  });
});

read.get("/notes", async (c) => {
  const model = c.req.query("model");
  const q = model ? c.env.DB.prepare("SELECT * FROM notes WHERE model = ? ORDER BY at DESC LIMIT 200").bind(model)
                  : c.env.DB.prepare("SELECT * FROM notes ORDER BY at DESC LIMIT 200");
  return c.json((await q.all()).results);
});

read.get("/queue", async (c) => c.json((await c.env.DB.prepare("SELECT * FROM queue ORDER BY at DESC LIMIT 200").all()).results));

read.get("/market/actions", async (c) => {
  // latest decision per model
  const r = await c.env.DB.prepare(
    `SELECT a.* FROM market_actions a JOIN (SELECT model, MAX(id) AS id FROM market_actions GROUP BY model) l ON a.id = l.id WHERE a.action != 'cancel'`).all();
  return c.json(r.results);
});

read.get("/datateam", async (c) => {
  const row = await c.env.DB.prepare("SELECT json, at, by FROM data_team WHERE id = 1").first<{ json: string; at: string; by: string }>();
  const usage = parse<Record<string, unknown>>((await c.env.DB.prepare("SELECT json FROM views WHERE name = 'usage_models'").first<{ json: string }>())?.json, {});
  return c.json({ ...parse(row?.json, { keys: [], manual: [] }), at: row?.at ?? null, by: row?.by ?? null, usage });
});

read.get("/jobs", async (c) => c.json((await c.env.DB.prepare("SELECT * FROM jobs ORDER BY at DESC LIMIT 50").all()).results));

read.get("/me", (c) => c.json({ actor: c.get("actor"), environment: c.env.ENVIRONMENT }));
