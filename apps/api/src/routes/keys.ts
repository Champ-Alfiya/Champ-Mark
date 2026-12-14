import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AppEnv } from "../lib/env";
import { audit, id, now } from "../lib/db";
import { newKey, peopleOnly, prefixOf, sha256Hex } from "../lib/apikeys";

/** Create, list and revoke API keys. People only; the secret is returned once, at creation. */
export const keys = new Hono<AppEnv>();
keys.use("*", peopleOnly);

const KeyIn = z.object({ name: z.string().trim().min(2).max(80), scopes: z.enum(["read", "read write"]).default("read") });

keys.post("/", zValidator("json", KeyIn), async (c) => {
  const { name, scopes } = c.req.valid("json");
  const key = newKey(), row = { id: id(), name, prefix: prefixOf(key), scopes, created_by: c.get("actor"), created_at: now() };
  await c.env.DB.prepare("INSERT INTO api_keys (id, name, prefix, hash, scopes, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(row.id, row.name, row.prefix, await sha256Hex(key), row.scopes, row.created_by, row.created_at).run();
  await audit(c.env.DB, c.get("actor"), "apikey.create", { id: row.id, name, scopes });
  return c.json({ ...row, key, note: "Copy this key now. It is not stored and can't be shown again." }, 201);
});

keys.get("/", async (c) => {
  const r = await c.env.DB.prepare("SELECT id, name, prefix, scopes, created_by, created_at, last_used_at, revoked_at FROM api_keys ORDER BY created_at DESC").all();
  return c.json(r.results.map((k) => ({ ...k, display: `hub_${(k as { prefix: string }).prefix}…` })));
});

keys.delete("/:id", async (c) => {
  const r = await c.env.DB.prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(now(), c.req.param("id")).run();
  if (!r.meta.changes) throw new HTTPException(404, { message: "No active key with that id." });
  await audit(c.env.DB, c.get("actor"), "apikey.revoke", { id: c.req.param("id") });
  return c.json({ ok: true });
});
