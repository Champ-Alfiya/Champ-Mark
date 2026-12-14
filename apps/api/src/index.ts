import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv, Env } from "./lib/env";
import { identify, secureHeaders } from "./lib/security";
import { apiKeyAuth, requireWrite } from "./lib/apikeys";
import { keys } from "./routes/keys";
import { mcp } from "./routes/mcp";
import { read } from "./routes/read";
import { write } from "./routes/write";
import { ingest } from "./routes/ingest";
import { files } from "./routes/files";

export const app = new Hono<AppEnv>();

app.use("*", apiKeyAuth, identify, secureHeaders);
app.use("/api/*", requireWrite);

app.get("/healthz", async (c) => {
  const db = await c.env.DB.prepare("SELECT COUNT(*) AS n, MAX(updated_at) AS last FROM views").first<{ n: number; last: string | null }>();
  return c.json({ ok: true, environment: c.env.ENVIRONMENT, views: db?.n ?? 0, last_publish: db?.last ?? null });
});

app.route("/api/keys", keys);
app.route("/mcp", mcp);
app.route("/api", read);
app.route("/api", write);
app.route("/ingest", ingest);
app.route("/files", files);

app.notFound((c) => (c.req.path.startsWith("/api/") || c.req.path.startsWith("/ingest/") ? c.json({ error: "Not found" }, 404) : c.env.ASSETS.fetch(c.req.raw)));

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  console.error(JSON.stringify({ level: "error", requestId: c.get("requestId"), path: c.req.path, message: String(err) }));
  return c.json({ error: "Something went wrong on our side.", requestId: c.get("requestId") }, 500);
});

export default {
  fetch: app.fetch,
  // Every 15 minutes: free engine jobs that were claimed but never finished (engine crashed or lost its connection).
  async scheduled(_e: ScheduledController, env: Env) {
    await env.DB.prepare("UPDATE jobs SET status = 'queued', claimed_at = NULL WHERE status = 'claimed' AND claimed_at < ?")
      .bind(new Date(Date.now() - 3 * 3600_000).toISOString()).run();
  },
} satisfies ExportedHandler<Env>;
