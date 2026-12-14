/** Where the benchmark lives and how to reach OpenRouter.
 *  BENCH_DIR (default ~/llm-benchmark) replaces the Python scripts' "folder this file is in" ROOT, so the same
 *  layout (pack/, planning/, bigplan/, vision/, frontend/, jev/, results/...) is read and written.
 *  OPENROUTER_SITE (default https://openrouter.ai) replaces the hard-coded host in every URL. */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { reFindall } from "./pyre";

export const BENCH = resolve(process.env.BENCH_DIR ?? join(homedir(), "llm-benchmark"));
export const SITE = (process.env.OPENROUTER_SITE ?? "https://openrouter.ai").replace(/\/+$/, "");
export const CHAT_URL = SITE + "/api/v1/chat/completions";
export const DECISIONS_URL = SITE + "/api/alpha/decisions";
export const GENERATION_URL = SITE + "/api/v1/generation";
export const MODELS_URL = SITE + "/api/v1/models";
export const TEST_KEY_FILE = join(BENCH, ".openrouter_test_key");

/** re.findall(r"OPENROUTER_API_KEY=(\S+)", text) */
export function keysIn(text: string): string[] {
  return reFindall("OPENROUTER_API_KEY=(\\S+)", text).map((m) => m[1]!);
}

/** obench.key(): OPENROUTER_API_KEY env var first, else the first OPENROUTER_API_KEY=... in the key file.
 *  Exits with obench's message when there is none. */
export function key(file = TEST_KEY_FILE): string {
  let k: string | undefined = process.env.OPENROUTER_API_KEY || undefined;
  if (!k && existsSync(file)) k = keysIn(readFileSync(file, "utf8"))[0];
  if (!k) die("No key. Save your testing key to .openrouter_test_key (see README) or export OPENROUTER_API_KEY.");
  return k!;
}

/** sys.exit("message"): print to stderr, exit status 1. */
export function die(msg: string): never {
  process.stderr.write(msg + "\n");
  process.exit(1);
}
