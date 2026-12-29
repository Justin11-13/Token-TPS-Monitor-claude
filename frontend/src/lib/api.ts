import type {
  Benchmark,
  Diagnostics,
  Health,
  IntelligenceBoard,
  IntelligenceRun,
  IntelligenceStatus,
  Live,
  ModelUsage,
  Overview,
  ProjectItem,
  Quotas,
  RequestRow,
  Series,
  SessionDetail,
  SessionList,
  SettingsResponse,
  SettingsValues,
  CliLogins,
  ProviderId,
  SpeedProfile,
  SpeedRunSummary,
  SpeedTestRow,
  SpeedTestStatus,
  UpdateStatus,
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Params = Record<string, string | number | boolean | null | undefined>;

export function query(params: Params): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === null || v === undefined || v === "" || v === "all") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

// Different query keys can request the same resource (for example the two Analytics views).
// Share only in-flight GETs; freshness and errors remain under React Query's control.
const pendingReads = new Map<string, Promise<unknown>>();

export function get<T>(path: string, params: Params = {}): Promise<T> {
  const url = `/api/v1/${path}${query(params)}`;
  const pending = pendingReads.get(url);
  if (pending) return pending as Promise<T>;
  const request = (async () => {
    const res = await fetch(url, { headers: { Accept: "application/json" } });
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const body = await res.json();
        if (typeof body?.detail === "string") detail = body.detail;
      } catch {
        /* non-JSON error body */
      }
      throw new ApiError(res.status, detail);
    }
    const data = (await res.json()) as T;
    if (res.headers.get("X-AIUM-Stale") === "1") window.dispatchEvent(new Event("aium:stale-data"));
    return data;
  })();
  pendingReads.set(url, request);
  const release = () => { if (pendingReads.get(url) === request) pendingReads.delete(url); };
  void request.then(release, release);
  return request;
}

async function send<T>(method: "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/v1/${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-AIUM-Client": "dashboard" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const b = await res.json();
      if (typeof b?.detail === "string") detail = b.detail;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, detail);
  }
  // A read started before this mutation must not be shared with its follow-up refresh.
  pendingReads.clear();
  return (await res.json()) as T;
}

export interface FilterParams {
  provider: string;
  model?: string | null;
  project?: string | null;
}

export const api = {
  health: () => get<Health>("health"),
  overview: (f: FilterParams) => get<Overview>("overview", { ...f }),
  live: (provider: string) => get<Live>("live", { provider }),
  usage: (p: FilterParams & { granularity: string; start?: string; end?: string; group?: string }) =>
    get<Series>("analytics/usage", { ...p }),
  models: (p: { provider: string; project?: string | null; start?: string; end?: string }) =>
    get<{ items: ModelUsage[] }>("analytics/models", p),
  projects: () => get<{ items: ProjectItem[] }>("analytics/projects"),
  benchmarks: (
    p: FilterParams & { start?: string; end?: string; quality?: string; grouping?: string; min_samples?: number },
  ) => get<Benchmark>("benchmarks", { ...p }),
  sessions: (
    p: FilterParams & { sort?: string; page?: number; page_size?: number; include_subagents?: boolean },
  ) => get<SessionList>("sessions", { ...p }),
  session: (key: string) => get<SessionDetail>("sessions/detail", { key }),
  turnRequests: (turnKey: string) => get<{ items: RequestRow[] }>("turns/requests", { turn_key: turnKey }),
  quotas: () => get<Quotas>("quotas"),
  diagnostics: () => get<Diagnostics>("diagnostics"),
  settings: () => get<SettingsResponse>("settings"),
  updateSettings: (values: Partial<SettingsValues>) => send<{ values: SettingsValues }>("PATCH", "settings", values),
  updates: (refresh = false) => get<UpdateStatus>("updates", { refresh: refresh || null }),
  pause: () => send<{ paused: boolean }>("POST", "collector/pause"),
  resume: () => send<{ paused: boolean }>("POST", "collector/resume"),
  speedtestStatus: (refresh = false) => get<SpeedTestStatus>("speedtest/status", { refresh: refresh || null, fast: !refresh || null }),
  speedtestRuns: () => get<{ items: SpeedTestRow[] }>("speedtest/runs", { limit: 200 }),
  startSpeedtest: (p: { provider: string; model?: string | null; effort?: string | null; profile: SpeedProfile }) =>
    send<SpeedRunSummary>("POST", "speedtest/runs", p),
  cancelSpeedtest: (runId: string) => send<{ cancelled: boolean }>("POST", `speedtest/runs/${runId}/cancel`),
  intelligence: (p: FilterParams & { start?: string; end?: string; suite?: string }) =>
    get<IntelligenceBoard>("intelligence", { suite: p.suite, provider: p.provider, model: p.model, start: p.start, end: p.end }),
  intelligenceStatus: (suite: string) => get<IntelligenceStatus>("intelligence/status", { suite: suite === "advanced" ? null : suite }),
  startIntelligence: (p: { provider: string; model?: string | null; effort?: string | null }, suite: string) =>
    send<IntelligenceRun>("POST", suite === "advanced" ? "intelligence/runs" : "intelligence/runs?suite=" + encodeURIComponent(suite), p),
  cancelIntelligence: (runId: string) => send<{ cancelled: boolean }>("POST", `intelligence/runs/${runId}/cancel`),
  cliLogin: (refresh = false) => get<CliLogins>("cli-login", { refresh: refresh || null }),
  openCliLogin: (provider: ProviderId) => send<{ provider: ProviderId; window_open: boolean }>("POST", `cli-login/${provider}`),
  restartBackend: () => send<{ action: string; instance_id: string }>("POST", "system/restart"),
  shutdownBackend: () => send<{ action: string; instance_id: string }>("POST", "system/shutdown"),
};

export function exportUrl(kind: "csv" | "json", p: Params): string {
  return `/api/v1/exports/usage.${kind}${query(p)}`;
}
