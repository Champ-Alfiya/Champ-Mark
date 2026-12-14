import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The CLIs read their task files from BENCH_DIR at import; tests use a small copy of those files.
export default defineConfig({
  test: { env: { BENCH_DIR: fileURLToPath(new URL("./test/fixture", import.meta.url)) }, include: ["test/**/*.test.ts"] },
});
