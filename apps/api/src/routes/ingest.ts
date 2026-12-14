import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { HTTPException } from "hono/http-exception";
import { IngestBatch } from "@hub/shared";
import type { AppEnv } from "../lib/env";
import { audit, batched, now, parse } from "../lib/db";
import { engineOnly } from "../lib/security";

/** Engine -> edge. Token-protected. The engine computes; the edge stores and serves. */
export const ingest = new Hono<AppEnv>();
ingest.use("*", engineOnly);

ingest.post("/batch", zValidator("json", IngestBatch), async (c) => {
  const b = c.req.valid("json"), db = c.env.DB, at = now(), st: D1PreparedStatement[] = [];
  for (const [name, v] of Object.entries(b.views ?? {})) {
    st.push(db.prepare("INSERT INTO views (name, json, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at").bind(name, JSON.stringify(v), at));
  }
  if (b.replaceSuite) st.push(db.prepare("DELETE FROM tasks WHERE suite = ?").bind(b.replaceSuite));
  for (const t of b.tasks ?? []) {
    st.push(db.prepare("INSERT INTO tasks (suite, id, title, grp, tier, body) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(suite, id) DO UPDATE SET title = excluded.title, grp = excluded.grp, tier = excluded.tier, body = excluded.body")
      .bind(t.suite, t.id, t.title, t.grp, t.tier, JSON.stringify(t.body)));
  }
  for (const r of b.runs ?? []) {
    st.push(db.prepare(`INSERT INTO runs (suite, task, model, run, status, answered, provider, cost, secs, score, at, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(suite, task, model, run) DO UPDATE SET status = excluded.status, answered = excluded.answered, provider = excluded.provider, cost = excluded.cost,
      secs = excluded.secs, score = excluded.score, at = excluded.at, payload = excluded.payload`)
      .bind(r.suite, r.task, r.model, r.run, r.status, r.answered ?? null, r.provider ?? null, r.cost ?? null, r.secs ?? null, r.score ?? null, r.at ?? null, JSON.stringify(r.payload)));
  }
  await batched(db, st);
  return c.json({ ok: true, views: Object.keys(b.views ?? {}).length, tasks: b.tasks?.length ?? 0, runs: b.runs?.length ?? 0 });
});

// Artifacts (plans, generated pages, screenshots, model outputs) go to R2.
ingest.put("/files/*", async (c) => {
  const key = decodeURIComponent(c.req.path.replace(/^\/ingest\/files\//, ""));
  if (!/^[\w./-]{1,300}$/.test(key) || key.includes("..")) throw new HTTPException(400, { message: "Bad file key." });
  const type = c.req.header("Content-Type") ?? "application/octet-stream";
  await c.env.FILES.put(key, c.req.raw.body, { httpMetadata: { contentType: type } });
  return c.json({ ok: true, key });
});

// What people decided since the last sync: the engine reads this before computing.
ingest.get("/state", async (c) => {
  const db = c.env.DB;
  const [queue, actions, team, labels, notes] = await Promise.all([
    db.prepare("SELECT * FROM queue ORDER BY at").all(),
    db.prepare("SELECT * FROM market_actions ORDER BY id").all(),
    db.prepare("SELECT json, at, by FROM data_team WHERE id = 1").first<{ json: string; at: string; by: string }>(),
    db.prepare("SELECT * FROM labels").all(),
    db.prepare("SELECT * FROM notes ORDER BY at").all(),
  ]);
  return c.json({ queue: queue.results, market_actions: actions.results, data_team: team ? { ...parse(team.json, {}), at: team.at, by: team.by } : null, labels: labels.results, notes: notes.results });
});

// Job queue: the engine claims one job at a time and reports back.
ingest.post("/jobs/claim", async (c) => {
  const j = await c.env.DB.prepare("UPDATE jobs SET status = 'claimed', claimed_at = ? WHERE id = (SELECT id FROM jobs WHERE status = 'queued' ORDER BY at LIMIT 1) RETURNING *").bind(now()).first();
  return c.json(j ?? null);
});

ingest.post("/jobs/:id/done", async (c) => {
  const body = await c.req.json<{ ok: boolean; result?: string }>().catch(() => ({ ok: false, result: "bad body" }));
  await c.env.DB.prepare("UPDATE jobs SET status = ?, done_at = ?, result = ? WHERE id = ?").bind(body.ok ? "done" : "failed", now(), (body.result ?? "").slice(0, 2000), c.req.param("id")).run();
  await audit(c.env.DB, "engine", "job.done", { id: c.req.param("id"), ok: body.ok });
  return c.json({ ok: true });
});

ingest.post("/queue/:id", async (c) => {
  const body = await c.req.json<{ status: string; result?: string }>();
  if (!["waiting", "running", "done", "stopped", "failed"].includes(body.status)) throw new HTTPException(400, { message: "Bad status." });
  await c.env.DB.prepare("UPDATE queue SET status = ?, result = ? WHERE id = ?").bind(body.status, body.result ?? null, c.req.param("id")).run();
  return c.json({ ok: true });
});
