import { Hono } from "hono";
import type { AppEnv } from "../lib/env";

/** Serves benchmark artifacts from R2. Model-written HTML is sandboxed: it runs in an opaque origin
 *  and can never call the hub's API or read its cookies. */
export const files = new Hono<AppEnv>();

files.get("/*", async (c) => {
  const key = decodeURIComponent(c.req.path.replace(/^\/files\//, ""));
  if (!/^[\w./-]{1,300}$/.test(key) || key.includes("..")) return c.text("Not found", 404);
  const obj = await c.env.FILES.get(key);
  if (!obj) return c.text("Not found", 404);
  const h = new Headers();
  obj.writeHttpMetadata(h);
  h.set("ETag", obj.httpEtag);
  h.set("Cache-Control", "private, max-age=300");
  if (key.endsWith(".html")) {
    h.set("Content-Security-Policy", "sandbox allow-scripts allow-forms");
    h.set("Content-Type", "text/html; charset=utf-8");
  }
  return new Response(obj.body, { headers: h });
});
