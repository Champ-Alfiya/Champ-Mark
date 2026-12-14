/** First ported routes: the simple ones, to prove the pipeline end to end. */
import { join } from "node:path";
import { CACHE, JEV_MODEL, ADVISOR_MODEL, STATIC } from "../config";
import { jsonlRows, mtime, readJson } from "../lib/io";
import { get } from "../routes";

export const CHAMP_ROUTER = "google/gemini-decision-1";   // 314/316 in our decision-model benchmark

export function metaView() {
  const last = [...jsonlRows("advice_history.jsonl")].reverse().map((r) => r?.result?.jev?.model).find(Boolean) ?? null;
  return { jev_model: JEV_MODEL, jev_build: last, advisor_model: ADVISOR_MODEL, champ_router: CHAMP_ROUTER };
}

export function usageModelsView() {
  const models = (readJson<any>(join(CACHE, "usage.json"), {}).models ?? {}) as Record<string, any>;
  return Object.fromEntries(Object.entries(models).map(([k, v]) => [k, { usd: v.usd ?? null, requests: v.requests ?? null, by_day: v.by_day ?? {} }]));
}

get("/api/meta", () => metaView());
get("/api/usage/models", () => usageModelsView());
get("/api/version", () => ({ v: ["app.js", "app.css", "index.html"].map((f) => String(Math.floor(mtime(join(STATIC, f))))).join("-") }));
