/** AI Model Hub backend (TypeScript). Serves the hub's static UI and /api.
 *  Ported routes run here; the rest are proxied to the Python server until they are ported. */
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { PY_URL, STATIC } from "./config";
import { GET, GET_PREFIX, POST } from "./routes";
import "./views/index";   // registers every ported route
import { authGate, registerAuthRoutes } from "./auth/routes";
import { registerAccessRoutes } from "./auth/access";
import { registerAccountRoutes } from "./auth/account";
import { registerMcp, TOOL_NAMES } from "./mcp";
import { registerIntegrationRoutes } from "./auth/integrations";
import { registerJevPlay } from "./actions/jevplay";
import { registerSmallAdvisor } from "./actions/smalladvisor";
import { registerQuantRun } from "./jobs/quantrun";
import { registerCirro } from "./actions/cirro";
import { registerUserKeyRoutes, runAs } from "./auth/userkeys";
import { who } from "./auth/routes";

const app = new Hono();
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png" };

app.use("*", async (c, next) => {
  await next();
  c.res.headers.set("Cache-Control", "no-store");
  c.res.headers.set("X-Content-Type-Options", "nosniff");
  c.res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (c.req.path.startsWith("/api/cirro/dig/")) c.res.headers.set("X-Frame-Options", "SAMEORIGIN");   // Cirrologix dig-mode diagrams open inside the page
  else if (!c.req.path.startsWith("/fe/")) c.res.headers.set("X-Frame-Options", "DENY");   // generated pages are opened in a new tab, never framed
});
// sign-in gate: every /api, /vision-img and /fe request needs a signed-in person or an API key
app.use("*", authGate);
// personal keys: AI requests made by a signed-in person can use their own connected key
app.use("*", (c, next) => runAs(who(c)?.user.id, next));
registerAuthRoutes({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });
registerAccessRoutes({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });
registerAccountRoutes({ get: (path, h) => (path.includes(":") ? GET_PREFIX.push([path.split(":")[0]!, (c) => h(c)]) : GET.set(path, (c) => h(c))), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });
registerIntegrationRoutes({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) }, TOOL_NAMES);
registerJevPlay({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });
registerUserKeyRoutes({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });
registerCirro({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });
registerQuantRun({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });
registerSmallAdvisor({ get: (path, h) => GET.set(path, (c) => h(c)), post: (path, h) => POST.set(path, (c, b) => h(c, b)) });

async function proxy(c: any) {
  const url = PY_URL + c.req.path + (new URL(c.req.url).search || "");
  const init: RequestInit = { method: c.req.method, headers: { "Content-Type": c.req.header("Content-Type") ?? "application/json" } };
  if (c.req.method !== "GET" && c.req.method !== "HEAD") init.body = await c.req.arrayBuffer();
  const r = await fetch(url, init);
  const h = new Headers(r.headers); h.set("X-Served-By", "python");
  return new Response(r.body, { status: r.status, headers: h });
}

registerMcp(app as any);

app.get("*", async (c) => {
  const p = c.req.path;
  const h = GET.get(p) ?? GET_PREFIX.find(([pre]) => p.startsWith(pre))?.[1];
  if (h) { const out = await h(c, null); return out instanceof Response ? out : c.json(out as object); }
  if (p.startsWith("/api/")) return proxy(c);
  // static UI
  const f = resolve(STATIC, p === "/" || p === "" ? "index.html" : p.replace(/^\//, ""));
  if (f.startsWith(resolve(STATIC) + sep)) {
    try { return c.body(await readFile(f), 200, { "Content-Type": TYPES[extname(f)] ?? "application/octet-stream",
      // pages and scripts change with every update: browsers must check for a newer copy (images can be cached)
      "Cache-Control": /\.(html|js|css)$/.test(f) ? "no-cache" : "public, max-age=86400" }); } catch { /* fall through */ }
  }
  return c.json({ error: "not found" }, 404);
});

app.post("*", async (c) => {
  const h = POST.get(c.req.path);
  if (!h) return proxy(c);
  const body = await c.req.json().catch(() => ({}));
  const out = await h(c, body);
  return out instanceof Response ? out : c.json(out as object);
});

app.onError((err, c) => { console.error(JSON.stringify({ level: "error", path: c.req.path, message: String(err), stack: err.stack?.split("\n").slice(0, 4) })); return c.json({ error: String(err).slice(0, 300) }, 500); });

const port = Number(process.argv[process.argv.indexOf("--port") + 1]) || 8766;
serve({ fetch: app.fetch, port }, () => console.log(`AI Model Hub (TypeScript) on http://localhost:${port} · ${GET.size + GET_PREFIX.length} GET + ${POST.size} POST routes ported · rest proxied to ${PY_URL}`));
export { app };
