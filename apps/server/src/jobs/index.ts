/** Group 2 (jobs): refresh loop, hot checker, world rankings, benchmark queue run/stop, planning/bigplan runs.
 *  Importing this module registers the POST routes and, unless HUB_JOBS=off, starts the background jobs
 *  exactly like server.py's __main__ does. */
import { mkdirSync } from "node:fs";
import { CACHE, DATA } from "../config";
import "./routes";
import { resetStaleRuns } from "./bench";
import { hotChecker, recordWorldHistory, refresh, refresher } from "./refresh";

let started = false;
const fail = (what: string) => (e: unknown) => console.error(JSON.stringify({ level: "error", job: what, message: String(e) }));

/** server.py __main__: make data/ and cache/, mark interrupted runs failed, record the world top 10, then a startup
 *  refresh (skipped with --no-refresh), the 6-hourly refresher and the 30-minute hot checker. Idempotent. */
export function startJobs(argv: string[] = process.argv) {
  if (started) return;
  started = true;
  for (const d of [DATA, CACHE]) mkdirSync(d, { recursive: true });
  resetStaleRuns(); recordWorldHistory();
  // --no-refresh only skips the startup pull; the 6-hourly refresh always runs so usage never goes stale.
  if (!argv.includes("--no-refresh")) refresh("startup").catch(fail("startup refresh"));
  refresher().catch(fail("refresher"));
  hotChecker().catch(fail("hot checker"));
}

if (process.env.HUB_JOBS !== "off") startJobs();
