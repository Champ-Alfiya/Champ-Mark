/** Parity check: call every GET endpoint on the Python server and the TypeScript server and compare the JSON.
 *  Numbers are compared with a tiny relative tolerance (1.0 vs 1, float noise); a few volatile fields are ignored.
 *    npx tsx scripts/parity.ts                  # all endpoints
 *    npx tsx scripts/parity.ts /api/market      # one endpoint, with the full diff */
const PY = process.env.PY_URL ?? "http://localhost:8765", TS = process.env.TS_URL ?? "http://localhost:8766";

export const ENDPOINTS = [
  "/api/meta", "/api/usage/models", "/api/version", "/api/overview", "/api/models", "/api/market", "/api/hot", "/api/video", "/api/vision",
  "/api/planning", "/api/bigplan", "/api/frontend", "/api/jev", "/api/jev/audit", "/api/datateam", "/api/queue", "/api/feedback", "/api/history",
  "/api/tests", "/api/tests/usecases/S1", "/api/tests/decision/P1", "/api/tests/planning/P04", "/api/tests/datateam/table-1", "/api/tests/frontend/F2",
];
// fields that legitimately differ between two calls a moment apart
const VOLATILE = new Set(["running", "seconds_ago", "checked_ago", "progress_pct"]);

type Diff = { path: string; py: unknown; ts: unknown };
function compare(a: unknown, b: unknown, path: string, out: Diff[]) {
  if (out.length > 40) return;
  if (typeof a === "number" && typeof b === "number") {
    if (a !== b && Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))) out.push({ path, py: a, ts: b });
    return;
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") { if (a !== b) out.push({ path, py: a, ts: b }); return; }
  if (Array.isArray(a) !== Array.isArray(b)) { out.push({ path, py: "array?" + Array.isArray(a), ts: "array?" + Array.isArray(b) }); return; }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push({ path: path + ".length", py: a.length, ts: b.length });
    for (let i = 0; i < Math.min(a.length, b.length); i++) compare(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  const ka = Object.keys(a as object), kb = Object.keys(b as object);
  for (const k of new Set([...ka, ...kb])) {
    if (VOLATILE.has(k)) continue;
    if (!(k in (a as object))) { out.push({ path: `${path}.${k}`, py: "(missing)", ts: (b as any)[k] }); continue; }
    if (!(k in (b as object))) { out.push({ path: `${path}.${k}`, py: (a as any)[k], ts: "(missing)" }); continue; }
    compare((a as any)[k], (b as any)[k], `${path}.${k}`, out);
  }
}

async function one(ep: string) {
  const [p, t] = await Promise.all([PY + ep, TS + ep].map(async (u) => { const r = await fetch(u); return { by: r.headers.get("x-served-by"), json: await r.json().catch(() => "(not json)") }; }));
  if (t!.by === "python") return { ep, status: "proxied", diffs: [] as Diff[] };
  const diffs: Diff[] = []; compare(p!.json, t!.json, "$", diffs);
  return { ep, status: diffs.length ? "DIFFERS" : "match", diffs };
}

const only = process.argv[2];
const res = await Promise.all((only ? [only] : ENDPOINTS).map(one));
for (const r of res) {
  console.log(`${r.status === "match" ? "✓" : r.status === "proxied" ? "·" : "✗"} ${r.ep.padEnd(32)} ${r.status}${r.diffs.length ? ` (${r.diffs.length}${r.diffs.length > 40 ? "+" : ""} differences)` : ""}`);
  if (r.diffs.length && (only || res.length < 3)) for (const d of r.diffs.slice(0, 25)) console.log(`    ${d.path}\n      py: ${JSON.stringify(d.py)?.slice(0, 160)}\n      ts: ${JSON.stringify(d.ts)?.slice(0, 160)}`);
  else if (r.diffs.length) console.log(`    first: ${r.diffs[0]!.path}  py=${JSON.stringify(r.diffs[0]!.py)?.slice(0, 80)} ts=${JSON.stringify(r.diffs[0]!.ts)?.slice(0, 80)}`);
}
const n = (s: string) => res.filter((r) => r.status === s).length;
console.log(`\n${n("match")} match · ${n("DIFFERS")} differ · ${n("proxied")} still proxied to Python (of ${res.length})`);
process.exit(n("DIFFERS") ? 1 : 0);
