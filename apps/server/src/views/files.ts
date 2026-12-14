/** Test files and generated pages (port of the /vision-img/ and /fe/ branches of server.py's do_GET). */
import { readFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { BENCH } from "../config";
import { getPrefix } from "../routes";

const inside = (dir: string, f: string) => f.startsWith(resolve(dir) + sep);
const isFile = (f: string) => existsSync(f) && statSync(f).isFile();

// /vision-img/<name>: the data-team test files (images, audio, video, PDF, CSV)
getPrefix("/vision-img/", async (c) => {
  const dir = join(BENCH, "vision", "img"), name = c.req.path.split("/").pop() ?? "";
  const f = resolve(dir, name);
  if (!name || !inside(dir, f) || !isFile(f)) return c.json({ error: "not found" }, 404);
  const type = ({ ".jpg": "image/jpeg", ".wav": "audio/wav", ".pdf": "application/pdf", ".mp4": "video/mp4", ".csv": "text/plain; charset=utf-8" } as Record<string, string>)[extname(f)] ?? "image/png";
  return c.body(await readFile(f), 200, { "Content-Type": type });
});

// /fe/<model_slug>/<task>/<file>: frontend-benchmark screenshots and the model-written page
getPrefix("/fe/", async (c) => {
  const parts = c.req.path.split("/");
  const [slug, tid, name] = parts.length === 5 ? parts.slice(2) as [string, string, string] : ["", "", ""];
  const pages = join(BENCH, "results", "frontend", "pages");
  const ok = ["desk.jpg", "phone.jpg", "after.jpg", "page.html"].includes(name) && /^[\w.-]+$/.test(slug) && /^F\d+$/.test(tid);
  const f = ok ? resolve(pages, slug, tid, name) : "";
  if (!ok || !inside(pages, f) || !isFile(f)) return c.json({ error: "not found" }, 404);
  if (name.endsWith(".html")) {
    // model-written page: sandboxed, so it can never touch the hub or its API
    return c.body(await readFile(f), 200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "sandbox allow-scripts allow-forms", "X-Content-Type-Options": "nosniff" });
  }
  return c.body(await readFile(f), 200, { "Content-Type": "image/jpeg" });
});
