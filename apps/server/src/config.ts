/** Paths, keys and constants. Mirrors the top of server.py so both servers read the same files. */
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const env = process.env;
/** Where server.py and static/ live (the classic hub folder). */
export const HUB_DIR = resolve(env.HUB_DIR ?? join(homedir(), "champions-ai-hub"));
/** data/ and cache/ (a volume in a container). */
export const STATE = resolve(env.HUB_STATE_DIR ?? HUB_DIR);
export const STATIC = join(HUB_DIR, "static");
export const DATA = join(STATE, "data");
export const CACHE = join(STATE, "cache");
export const BENCH = resolve(env.BENCH_DIR ?? join(homedir(), "llm-benchmark"));
export const MGMT_KEY_FILE = join(BENCH, ".openrouter_key");        // management key: usage only
export const TEST_KEY_FILE = join(BENCH, ".openrouter_test_key");   // testing key: advisor calls only
export const TYPESAFE_KEY_FILE = join(BENCH, ".typesafe_key");        // optional: Jev straight from Typesafe (its own billing)
/** OpenRouter base; overridable for offline tests against a fake OpenRouter (same env var as server.py). */
export const OR_SITE = (env.OPENROUTER_SITE ?? "https://openrouter.ai").replace(/\/$/, "");
export const OR = OR_SITE + "/api/v1";
export const REFRESH_SECONDS = 6 * 3600;
export const ADVISOR_MODEL = "anthropic/claude-haiku-5.5";
export const JEV_MODEL = "typesafe/jev-1.14";
/** The Python server: routes not yet ported are proxied there during the migration. */
export const PY_URL = (env.PY_URL ?? "http://localhost:8765").replace(/\/$/, "");
/** Keys whose traffic is benchmark testing, not team work. */
export const EXCLUDE_KEYS = [/Q4 Testing/i, /Model Eval/i, /bake-?off/i];

export interface LaneInfo { label: string; about: string; examples: string[] }
export const LANES: Record<string, LaneInfo> = {
  SDR: { label: "AI SDR", about: "Sales emails, reply sorting, lead qualification and objection handling.",
    examples: ["Write a first cold email", "Classify prospect replies", "Qualify a lead against our ICP"] },
  SCRAPER: { label: "Scraper", about: "Pulling structured facts out of messy web pages.",
    examples: ["Company facts from an About page", "Leadership team from a team page", "Pricing plans to JSON"] },
  RESEARCH: { label: "Researcher", about: "Answering only from given sources, resolving conflicts, no invented facts.",
    examples: ["Prospect brief from sources", "Newest headcount when sources disagree"] },
  REASONING: { label: "High reasoning", about: "Multi-step business maths with exact answers.",
    examples: ["Pricing with discounts and GST", "LTV:CAC", "Funnel revenue", "Model cost comparison"] },
  PARSER: { label: "Efficient parser", about: "High-volume record cleanup: titles, industries, signatures, specialties, duplicates.",
    examples: ["Normalise job titles", "Tag industry", "Extract email signatures", "Same person or not"] },
  DECISION: { label: "Decision making", about: "Choosing between options with trade-offs and explaining why: system design, process and tooling (batch vs real-time, hosting, databases).",
    examples: ["Batch vs real-time", "Self-host for data residency", "Which database for 120M contacts"] },
  VIDEO: { label: "Video creator (storyboard)", about: "Storyboards and scripts with strict timing rules (tested), plus the video generation models (Wan, Veo, Seedance…) ranked live from OpenRouter.",
    examples: ["30-second ad storyboard", "15-second vertical social video"] },
  DESIGN: { label: "Designer (images)", about: "Generated images with exact on-image text and brand colours.",
    examples: ["LinkedIn post image", "Web banner"] },
};
export const LANE_BY_LABEL: Record<string, string> = Object.fromEntries(Object.entries(LANES).map(([k, v]) => [v.label, k]));
export const REFERENCES = new Set(["anthropic/claude-opus-5.5", "openai/gpt-6.1-sol"]);

/** Hard blocks: real sensitive data pasted into the box. Nothing is sent to any model. */
export const BLOCK_IF_PRESENT: [RegExp, string][] = [
  [/\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,})/, "It looks like an API key or token is in the text. Remove it and describe the task instead."],
  [/\bpassword\s*[:=]\s*\S+/i, "It looks like a password is in the text. Remove it and describe the task instead."],
  [/\b\d{3}-\d{2}-\d{4}\b/, "It looks like a social security number is in the text. Remove it and describe the task instead."],
  [/[\w.+-]+@[\w-]+\.[\w.]+/, "It looks like a real email address is in the text. Describe the task without pasting real contact data."],
];
/** Cautions: the topic needs care, but describing the work is fine. */
export const CAUTIONS: [RegExp, string][] = [
  [/\b(patient|phi|diagnos|medical record|health record|clinical note)/i, "If the real input contains patient health information (not just doctor, hospital or claims business data), get privacy approval before sending it to any model."],
  [/\b(delete|merge|overwrite|refund|payment|send (the )?emails?)\b/i, "Keep a person approving each action. The model should suggest or draft, never delete, merge, spend or send on its own."],
  [/\b(client list|customer list|client data|mailbox|personal data|pii)\b/i, "Real client or personal data needs the data owner's approval before any model sees it. Test with made-up examples first."],
];
