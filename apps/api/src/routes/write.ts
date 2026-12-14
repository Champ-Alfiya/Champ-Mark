import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { HTTPException } from "hono/http-exception";
import { DataTeamIn, JobIn, LabelIn, MarketActionIn, NoteIn, QueueIn } from "@hub/shared";
import type { AppEnv } from "../lib/env";
import { audit, id, now } from "../lib/db";
import { limit } from "../lib/security";

/** Everything a person can change. Each write is validated, attributed to the signed-in person, and audited. */
export const write = new Hono<AppEnv>();
write.use("*", limit(30));

const by = (c: { get: (k: "actor") => string }, typed: string) => (c.get("actor") !== "local" ? c.get("actor") : typed || "local");

write.post("/notes", zValidator("json", NoteIn), async (c) => {
  const n = c.req.valid("json"), row = { id: id(), at: now(), ...n, by: by(c, n.by) };
  await c.env.DB.prepare("INSERT INTO notes (id, at, by, model, lane, text, rating) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(row.id, row.at, row.by, row.model, row.lane, row.text, row.rating ?? null).run();
  await audit(c.env.DB, c.get("actor"), "note.add", { id: row.id, model: row.model });
  return c.json(row, 201);
});

write.delete("/notes/:id", async (c) => {
  const r = await c.env.DB.prepare("DELETE FROM notes WHERE id = ?").bind(c.req.param("id")).run();
  if (!r.meta.changes) throw new HTTPException(404, { message: "No such note." });
  await audit(c.env.DB, c.get("actor"), "note.delete", { id: c.req.param("id") });
  return c.json({ ok: true });
});

write.post("/queue", zValidator("json", QueueIn), async (c) => {
  const q = c.req.valid("json");
  const dup = await c.env.DB.prepare("SELECT id FROM queue WHERE model = ? AND kind = ? AND status IN ('waiting','running')").bind(q.model, q.kind).first();
  if (dup && q.kind === "model") return c.json({ ...dup, duplicate: true });
  const row = { id: id(), at: now(), ...q, by: by(c, q.by), status: "waiting" };
  await c.env.DB.prepare("INSERT INTO queue (id, at, kind, model, by, why, status) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(row.id, row.at, row.kind, row.model, row.by, row.why, row.status).run();
  await audit(c.env.DB, c.get("actor"), "queue.add", { model: q.model, kind: q.kind });
  return c.json(row, 201);
});

write.delete("/queue/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM queue WHERE id = ? AND status != 'running'").bind(c.req.param("id")).run();
  await audit(c.env.DB, c.get("actor"), "queue.delete", { id: c.req.param("id") });
  return c.json({ ok: true });
});

write.post("/market/actions", zValidator("json", MarketActionIn), async (c) => {
  const a = c.req.valid("json");
  await c.env.DB.prepare('INSERT INTO market_actions (at, model, action, "to", by, why) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(now(), a.model, a.action, a.to ?? null, by(c, a.by), a.why).run();
  await audit(c.env.DB, c.get("actor"), "market." + a.action, { model: a.model, to: a.to });
  return c.json({ ok: true }, 201);
});

write.put("/datateam", zValidator("json", DataTeamIn), async (c) => {
  const d = c.req.valid("json"), at = now(), who = by(c, d.by);
  const manual = d.manual.map((m) => ({ ...m, confirmed: at.slice(0, 10), by: who }));
  await c.env.DB.prepare("INSERT INTO data_team (id, json, at, by) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, at = excluded.at, by = excluded.by")
    .bind(JSON.stringify({ keys: d.keys, manual }), at, who).run();
  await audit(c.env.DB, c.get("actor"), "datateam.update", { keys: d.keys, manual: manual.map((m) => m.model) });
  return c.json({ keys: d.keys, manual, at, by: who });
});

write.post("/labels", zValidator("json", LabelIn), async (c) => {
  const l = c.req.valid("json");
  await c.env.DB.prepare("INSERT INTO labels (id, job, by, at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET job = excluded.job, by = excluded.by, at = excluded.at")
    .bind(l.id, l.job, by(c, l.by), now()).run();
  await audit(c.env.DB, c.get("actor"), "label.set", l);
  return c.json({ ok: true });
});

// Work for the engine (benchmarks spend money: a person asks, the engine does it, capped by its budget).
write.post("/jobs", zValidator("json", JobIn), async (c) => {
  const j = c.req.valid("json"), row = { id: id(), at: now(), ...j, by: by(c, j.by), status: "queued" };
  await c.env.DB.prepare("INSERT INTO jobs (id, at, kind, model, by, budget, status) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(row.id, row.at, row.kind, row.model ?? null, row.by, row.budget ?? null, row.status).run();
  await audit(c.env.DB, c.get("actor"), "job." + j.kind, { model: j.model, budget: j.budget });
  return c.json(row, 201);
});
