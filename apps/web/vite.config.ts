import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In dev, the Vite server proxies API and file calls to the local Worker (wrangler dev on :8788).
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:8788", "/files": "http://localhost:8788" } },
  build: { sourcemap: true, target: "es2022" },
});
