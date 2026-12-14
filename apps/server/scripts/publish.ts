/** Engine -> edge publisher CLI (TypeScript port of engine/publish.py).
 *    npx tsx scripts/publish.ts                  # publish everything once
 *    npx tsx scripts/publish.ts --views-only     # only the page views (fast; run after every refresh)
 *    npx tsx scripts/publish.ts --suite usecases # tests of one suite only (plus views and files)
 *    npx tsx scripts/publish.ts --every 900      # keep publishing every 15 minutes
 *  Env: EDGE_URL, INGEST_TOKEN (or engine/.ingest_token), ENGINE_STATE_DIR, plus HUB_STATE_DIR / BENCH_DIR for the data. */
import { Exit, publish } from "../src/jobs/publish";

const argv = process.argv.slice(2);
function opt(name: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name) return argv[i + 1];
    if (argv[i]!.startsWith(name + "=")) return argv[i]!.slice(name.length + 1);
  }
  return undefined;
}
const known = new Set(["--views-only", "--suite", "--every", "-h", "--help"]);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!.split("=")[0]!;
  if (!known.has(a)) { console.error(`publish: error: unrecognized arguments: ${argv[i]}`); process.exit(2); }
  if ((a === "--suite" || a === "--every") && !argv[i]!.includes("=")) i++;
}
if (argv.includes("-h") || argv.includes("--help")) {
  console.log("usage: publish.ts [-h] [--views-only] [--suite SUITE] [--every EVERY]");
  process.exit(0);
}
const every = opt("--every");
if (every !== undefined && !/^[+-]?\d+$/.test(every.trim())) { console.error(`publish: error: argument --every: invalid int value: '${every}'`); process.exit(2); }

publish({ viewsOnly: argv.includes("--views-only"), suite: opt("--suite") ?? null, every: every ? Number(every) : 0 })
  .catch((e) => { if (e instanceof Exit) { console.error(e.message); process.exit(1); } throw e; });
