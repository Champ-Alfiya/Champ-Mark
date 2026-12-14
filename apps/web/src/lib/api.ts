import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from "@tanstack/react-query";
import type { TestDetail, TestsIndex, ViewName } from "@hub/shared";
import type { BigPlanView, FrontendView, ModelInfo, OverviewView, UsageModels } from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export async function api<T>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { Accept: "application/json", ...(init?.json !== undefined ? { "Content-Type": "application/json" } : {}), ...init?.headers },
    body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({})) as { error?: unknown };
    const msg = typeof body.error === "string" ? body.error : res.status === 401 ? "Please sign in." : `Request failed (${res.status})`;
    throw new ApiError(res.status, msg);
  }
  return res.json() as Promise<T>;
}

type ViewMap = { overview: OverviewView; models: ModelInfo[]; bigplan: BigPlanView; frontend: FrontendView; usage_models: UsageModels } & Record<string, unknown>;

/** A published engine view. Views that report `running` refresh every 20 s, the rest every 2 minutes. */
export function useView<N extends ViewName>(name: N, opts?: Partial<UseQueryOptions<ViewMap[N]>>) {
  return useQuery<ViewMap[N]>({
    queryKey: ["view", name],
    queryFn: () => api<ViewMap[N]>(`/api/views/${name}`),
    refetchInterval: (q) => ((q.state.data as { running?: boolean } | undefined)?.running ? 20_000 : 120_000),
    staleTime: 30_000,
    ...opts,
  });
}

export const useTestsIndex = () => useQuery({ queryKey: ["tests"], queryFn: () => api<TestsIndex>("/api/tests"), staleTime: 60_000 });
export const useTest = (suite: string, task: string | undefined) =>
  useQuery({ queryKey: ["test", suite, task], queryFn: () => api<TestDetail>(`/api/tests/${suite}/${encodeURIComponent(task!)}`), enabled: !!task, staleTime: 60_000 });

export interface DataTeam { keys: string[]; manual: { model: string; via: string; note: string; confirmed?: string; by?: string }[]; at: string | null; by: string | null }
export const useDataTeam = () => useQuery({ queryKey: ["datateam"], queryFn: () => api<DataTeam>("/api/datateam") });
export function useSaveDataTeam() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (d: { keys: string[]; manual: { model: string; via: string; note?: string }[]; by?: string }) => api<DataTeam>("/api/datateam", { method: "PUT", json: d }),
    onSuccess: (d) => qc.setQueryData(["datateam"], d),
  });
}
