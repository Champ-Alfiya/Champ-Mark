import { z } from "zod";

/** Test families. Each has its own runner in the engine and its own tab in Tests. */
export const SUITES = ["usecases", "decision", "planning", "datateam", "frontend"] as const;
export const Suite = z.enum(SUITES);
export type Suite = z.infer<typeof Suite>;

/** Materialized views the engine computes and publishes. The edge only serves them. */
export const VIEWS = ["overview", "models", "market", "vision", "planning", "bigplan", "frontend", "video", "hot", "jev", "meta", "usage_models", "jev_audit"] as const;
export const ViewName = z.enum(VIEWS);
export type ViewName = z.infer<typeof ViewName>;

const modelId = z.string().trim().regex(/^~?[\w.-]+\/[\w.:@-]+$/, "Model ids look like provider/model").max(120);
const name = z.string().trim().max(60);
const text = (max: number) => z.string().trim().max(max);

// ---------- writes people make ----------
export const NoteIn = z.object({ by: name.min(1), model: modelId, lane: text(80), text: text(2000).min(1), rating: z.number().int().min(1).max(5).optional() });
export type NoteIn = z.infer<typeof NoteIn>;

export const QueueIn = z.object({ kind: z.enum(["model", "job"]).default("model"), model: z.union([modelId, z.literal("to be chosen")]), by: name.default(""), why: text(400).default("") });
export type QueueIn = z.infer<typeof QueueIn>;

export const MarketActionIn = z.object({ model: modelId, action: z.enum(["switch", "watch", "done", "cancel"]), to: modelId.optional(), by: name.default(""), why: text(300).default("") });
export type MarketActionIn = z.infer<typeof MarketActionIn>;

export const DataTeamIn = z.object({
  by: name.default(""),
  keys: z.array(text(120)).max(20).default([]),
  manual: z.array(z.object({ model: modelId, via: text(60).default(""), note: text(200).default("") })).max(10).default([]),
});
export type DataTeamIn = z.infer<typeof DataTeamIn>;

export const LabelIn = z.object({ id: text(40).min(1), job: text(40).nullable(), by: name.default("") });
export type LabelIn = z.infer<typeof LabelIn>;

export const JobIn = z.object({ kind: z.enum(["benchmark", "bigplan", "frontend", "planning", "refresh", "stop"]), model: modelId.optional(), by: name.default(""), budget: z.number().positive().max(100).optional() });
export type JobIn = z.infer<typeof JobIn>;

// ---------- engine -> edge ingest ----------
export const RunRow = z.object({
  suite: Suite, task: text(40), model: text(140), run: z.number().int().min(1).default(1),
  status: text(30), answered: text(160).nullable().optional(), provider: text(80).nullable().optional(),
  cost: z.number().nullable().optional(), secs: z.number().nullable().optional(), score: z.number().nullable().optional(),
  at: text(40).nullable().optional(), payload: z.record(z.unknown()).default({}),
});
export type RunRow = z.infer<typeof RunRow>;

export const TaskRow = z.object({ suite: Suite, id: text(40), title: text(300), grp: text(80).default(""), tier: text(10).default(""), body: z.record(z.unknown()).default({}) });
export type TaskRow = z.infer<typeof TaskRow>;

export const IngestBatch = z.object({
  views: z.record(ViewName, z.unknown()).optional(),
  tasks: z.array(TaskRow).max(500).optional(),
  runs: z.array(RunRow).max(2000).optional(),
  replaceSuite: Suite.optional(),
});
export type IngestBatch = z.infer<typeof IngestBatch>;

// ---------- reads ----------
export interface TestRun extends Omit<RunRow, "payload"> { payload: Record<string, unknown> }
export interface TestTask { suite: Suite; id: string; title: string; grp: string; tier: string; outputs: number }
export interface TestsIndex { suites: { id: Suite; name: string; about: string; tasks: TestTask[] }[] }
export interface TestDetail { suite: Suite; task: TaskRow; runs: TestRun[] }

export const SUITE_INFO: Record<Suite, { name: string; about: string }> = {
  usecases: { name: "Use cases", about: "The 7 everyday jobs. Exact answer keys, scored by code." },
  decision: { name: "Decision models", about: "One choice with a known right answer: pick the design, name the main risk, check a hard limit." },
  planning: { name: "Planning & architecture", about: "Long written plans and system designs. Two judges from different labs check an 8-point checklist and hard limits." },
  datateam: { name: "Data team (files)", about: "Scans, screenshots, PDFs, calls, video, photos and spreadsheets, checked field by field." },
  frontend: { name: "Frontend design", about: "Pages built from our frontend-design and brand skills, rendered on desktop and phone, checked by code and graded by two judges." },
};
