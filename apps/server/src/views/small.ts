/** "Small, quantized & multimodal models" page: our precision (quantization) test, our multimodal test,
 *  and what every model on OpenRouter can read. Read-only; nothing here calls a model. */
import { join } from "node:path";
import { CACHE } from "../config";
import { readJson } from "../lib/io";
import { get } from "../routes";
import { quantBench } from "./core";
import { visionView } from "./results";

type J = any;
const MODS = ["image", "file", "audio", "video"] as const;

/** Open-weight multimodal models people ask about (sizes from the model cards). Not tested by us yet. */
export const LOCAL_MODELS = [
  // Liquid AI (docs.liquid.ai model library): GGUF Q4_K_M recommended for llama.cpp / LM Studio / Ollama, MLX 8-bit on Apple Silicon.
  { id: "LiquidAI/LFM3-VL-2B", maker: "Liquid AI", name: "LFM3-VL 2B", kind: "vision", b: 2, ctx: "128K", reads: ["image", "video"], gguf: "LiquidAI/LFM3-VL-2B-GGUF", mlx: "LiquidAI/LFM3-VL-2B-MLX-4bit", good: "Liquid's newest vision model: images and video, spatial reasoning. Start here." },
  { id: "LiquidAI/LFM2.5-VL-3B", maker: "Liquid AI", name: "LFM2.5-VL 3B", kind: "vision", b: 3, ctx: "32K", reads: ["image"], gguf: "LiquidAI/LFM2.5-VL-3B-GGUF", good: "The largest small LFM for images: OCR, captions, visual Q&A." },
  { id: "LiquidAI/LFM2.5-VL-1.6B", maker: "Liquid AI", name: "LFM2.5-VL 1.6B", kind: "vision", b: 1.6, ctx: "32K", reads: ["image"], gguf: "LiquidAI/LFM2.5-VL-1.6B-GGUF", good: "Screenshots, cards and short documents on any laptop." },
  { id: "LiquidAI/LFM2.5-VL-450M", maker: "Liquid AI", name: "LFM2.5-VL 450M", kind: "vision", b: 0.45, ctx: "32K", reads: ["image"], gguf: "LiquidAI/LFM2.5-VL-450M-GGUF", good: "Made for phones and edge devices: simple image questions, labels." },
  { id: "LiquidAI/LFM3-Audio-2B", maker: "Liquid AI", name: "LFM3-Audio 2B", kind: "audio", b: 2, ctx: "32K", reads: ["audio"], gguf: "LiquidAI/LFM3-Audio-2B-GGUF", good: "Speech in and speech out: voicemails, call notes, voice assistants." },
  { id: "LiquidAI/LFM2.5-Audio-1.5B", maker: "Liquid AI", name: "LFM2.5-Audio 1.5B", kind: "audio", b: 1.5, ctx: "32K", reads: ["audio"], gguf: "LiquidAI/LFM2.5-Audio-1.5B-GGUF", good: "Smaller speech model for transcribing and spoken replies." },
  { id: "LiquidAI/LFM3-Omni-2B", maker: "Liquid AI", name: "LFM3-Omni 2B", kind: "omni", b: 2, ctx: "32K", reads: ["image", "video", "audio"], gguf: "LiquidAI/LFM3-Omni-2B-GGUF", good: "Text, images, video and audio in; text or speech out. One small model for everything." },
  // Bigger open models, for comparison
  { id: "Qwen/Qwen3.5-9B", maker: "Qwen", name: "Qwen3.5 9B", kind: "vision", b: 9, reads: ["image", "video"], good: "A step up in quality; needs 16 GB to be comfortable." },
  { id: "google/gemma-4-26b-a4b-it", maker: "Google", name: "Gemma 4 26B-A4B", kind: "vision", b: 26, active: 4, reads: ["image", "video"], good: "Mixture of experts: fast like a 4B, but needs memory for 26B." },
  { id: "google/gemma-4-31b-it", maker: "Google", name: "Gemma 4 31B", kind: "vision", b: 31, reads: ["image", "video"], good: "Strong open model; we tested it in the cloud (chapter 02)." },
  { id: "nvidia/Nemotron-3-Nano-Omni-30B-A3B", maker: "NVIDIA", name: "Nemotron 3 Nano Omni 30B-A3B", kind: "omni", b: 30, active: 3, reads: ["image", "audio", "video"], good: "Reads everything; we tested the free cloud version (chapter 02)." },
];
/** GB of memory to run a model of b billion parameters at this many bits per weight (weights + ~10% + runtime). */
export const needGb = (b: number, bits: number) => b * bits / 8 * 1.1 + 0.4;
/** Share of a computer's memory free for a model (the OS and apps keep the rest). */
export const usableGb = (ram: number) => ram * (ram <= 16 ? 0.65 : 0.75);

function catalogView() {
  const cat = readJson<J>(join(CACHE, "catalog.json"), {});
  const all = Object.values<J>(cat.models ?? {}).filter((m) => m?.id && !String(m.id).startsWith("~") && !/:(batch|tee)$/.test(m.id));
  const counts: Record<string, number> = { total: all.length, text_only: 0 };
  for (const k of MODS) counts[k] = 0;
  const multi: J[] = [];
  for (const m of all) {
    const ins: string[] = Array.isArray(m.input) ? m.input : ["text"];
    const extra = ins.filter((x) => x !== "text");
    if (!extra.length) { counts.text_only!++; continue; }
    for (const k of MODS) if (ins.includes(k)) counts[k]!++;
    multi.push({
      id: m.id, name: String(m.name ?? m.id).replace(/^[^:]+:\s*/, ""), input: ins, output: m.output ?? ["text"],
      in_per_m: m.in_per_m ?? null, out_per_m: m.out_per_m ?? null, context: m.context ?? null,
      open_weights: !!m.hugging_face_id, free: String(m.id).endsWith(":free") || (m.in_per_m === 0 && m.out_per_m === 0), created: m.created ?? null,
    });
  }
  multi.sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  return { at: cat.at ?? null, counts, models: multi };
}

function multimodalBench() {
  const v = visionView() as J;
  const models = (v.models ?? []).map((m: J) => ({
    model: m.model, reference: !!m.reference, accuracy: m.accuracy ?? null, usd_per_1k: m.usd_per_1k ?? null, median_s: m.median_s ?? null,
    inputs: m.inputs ?? [], cannot: m.cannot ?? [], open_weights: !!m.open_weights, calls: m.calls ?? 0,
    jobs: Object.fromEntries(Object.entries<J>(m.jobs ?? {}).map(([k, x]) => [k, x && typeof x === "object"
      ? { accuracy: x.accuracy ?? null, levels_passed: x.levels_passed ?? 0, passed: !!x.passed } : null])),
  }));
  return { updated: v.updated ?? null, rules: v.rules ?? null, jobs: v.jobs ?? {}, modality: v.modality ?? {}, models, tasks: (v.tasks ?? []).length };
}

export function smallView() {
  let quant: J = {}, mm: J = null;
  try { quant = quantBench(); } catch { quant = {}; }
  try { mm = multimodalBench(); } catch { mm = null; }
  return { quant, multimodal: mm, catalog: catalogView(), local: LOCAL_MODELS };
}

get("/api/small", () => smallView());
