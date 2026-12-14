/** Shapes of the engine views the pages read. Only the fields the UI uses are typed. */

export interface LaneModel {
  model: string; reference: boolean; passed: boolean; failed: (string | number)[];
  usd_per_task: number; median_s?: number; tiers?: Record<string, number>;
}
export interface Lane {
  lane: string; label: string; about: string; best: string | null; runner_up: string | null;
  passed: number; tested: number; best_usd_per_task: number | null; opus_usd_per_task: number | null; models: LaneModel[];
}
export interface StackRow {
  model: string; usd: number; share: number; requests: number; verdict?: "switch" | "keep" | string; benchmarked?: boolean;
  passes?: string[]; fails?: string[]; cheaper?: { model: string; cost_per_1k: number; times: number; save_month: number } | null;
}
export interface WorldRow { rank: number; name: string; model: string; requests: string; change?: string }
export interface OverviewView {
  benchmark_at: string; lanes: Lane[];
  usage: { at: string; total_usd: number; total_requests: number; daily: { date: string; usd: number }[] };
  stack: { rows: StackRow[]; world: WorldRow[]; world_week?: string; summary: { models: number; spend: number; switch: number; save_month: number; untested: number } };
  bench_stats: { calls: number; models: number; tasks: number; spent: number };
}
export interface ModelInfo { id: string; name: string; provider: string; usage?: { usd: number; requests: number } | null }
export type UsageModels = Record<string, { usd: number; requests: number; by_day: Record<string, number> }>;

export interface PlanTask { task: string; status: string; score?: number; passed?: boolean; broken?: string[]; missed?: string[] }
export interface PlanModel { model: string; graded: number; tasks: number; passed: number; score: number | null; usd_per_plan: number; median_s?: number; median_words?: number; per_task: PlanTask[] }
export interface BigPlanView { models: PlanModel[]; task_titles?: Record<string, string>; task_areas?: Record<string, string>; judges?: string[]; running?: boolean; progress?: { plans_done: number; plans_total: number; spent: number }; spent_plans?: number; spent_judges?: number }

export interface FeTask { task: string; status: string; score?: number | null; checklist?: number | null; auto?: number; passed?: boolean; missed?: string[] }
export interface FeModel { model: string; current: boolean; tasks: number; passed: number; score: number | null; graded: number; usd_per_page: number | null; per_task: FeTask[] }
export interface FrontendView { models?: FeModel[]; tasks: { id: string; title: string; site: string; stack: string }[]; running?: boolean; progress?: { pages_done: number; pages_total: number; spent: number }; judges?: string[]; note?: string; spent?: number }
