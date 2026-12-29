import { chinese, tr } from "@/lib/language";
import { useQuery } from "@tanstack/react-query";
import { get } from "@/lib/api";
import type { ProviderId, RequestRow, TokenAgg } from "@/lib/types";

export interface Turn {
  id: string;
  start: number | null;
  end: number | null;
  status: string;
  seconds: number | null;
  tps?: number | null;
  tps_quality?: string | null;
  ttft?: number | null;
  spike?: boolean;
  last: number | null;
  models: string[];
  retries: boolean;
  tokens: TokenAgg;
}
export interface Agent {
  key: string;
  root: string | null;
  parent: string | null;
  depth: number | null;
  sub: boolean;
  role: string;
  provider: ProviderId;
  project: string;
  seconds: number | null;
  turns: Turn[];
  tokens: TokenAgg;
}
export interface Report {
  agents: Agent[];
  count: number;
  peak: number | null;
  share: number | null;
  total: TokenAgg;
  delegation: number | null;
  depth: number | null;
  average: number | null;
  requests: number | null;
  parallel: number | null;
  roles: Pick<Agent, "role" | "tokens" | "seconds">[];
  groups: {
    p90: number | null;
    seconds_p90: number | null;
    token_samples: number;
    duration_samples: number;
    label: string;
    count: number;
    median: number | null;
    seconds: number | null;
  }[];
  flows: { key: string; model: string; amount: number; parts: number[] }[];
}
export function useAgents(params: Record<string, string | boolean | null>, live = false) {
  return useQuery({
    queryKey: ["agents", params],
    queryFn: () => get<Report>("analytics/agents", params),
    refetchInterval: live ? 15000 : false,
  });
}

export const limits = { minutes: 15, quiet: 5, calls: 25, tokens: 100000, cache: 20 };
export const storageKey = "aium.agent-limits";
export function readLimits() {
  try {
    return { ...limits, ...JSON.parse(localStorage.getItem(storageKey) || "{}") } as typeof limits;
  } catch {
    return limits;
  }
}
export function signals(t: Turn, now: number, rule: typeof limits) {
  const issues: string[] = [];
  const running = t.status === "running";
  const seconds = running && t.start !== null ? now - t.start : t.seconds;
  if (seconds !== null && seconds >= rule.minutes * 60) issues.push(tr("Long turn"));
  if (running && t.last !== null && now - t.last >= rule.quiet * 60) issues.push(tr("No new usage"));
  if (t.tokens.requests >= rule.calls) issues.push(tr("High request count"));
  if ((t.tokens.processed_total ?? 0) >= rule.tokens) issues.push(tr("High token use"));
  if (t.tokens.cache_hit_rate !== null && t.tokens.requests >= 3 && t.tokens.cache_hit_rate * 100 < rule.cache)
    issues.push(tr("Low cache hit"));
  if (t.spike) issues.push(tr("Token spike ≥3× recent median"));
  if (t.retries) issues.push(tr("Retry recorded"));
  return issues;
}

type Timed = RequestRow & {
  request_start?: string;
  first_output?: string;
  timing_quality?: string;
  attempt?: number;
  includes_retries?: number;
};
export function turnLabel(value:string) {
  const labels:Record<string,string>={completed:"已完成",running:"运行中",failed:"失败",cancelled:"已取消",interrupted:"已中断",unknown:"未知"};
  return chinese ? labels[value]??value : value;
}
export function timingLabel(value?:string|null){
  return value==="Estimated"?tr("Estimated"):value==="Measured"?tr("Measured"):value;
}
export function phases(turn: Turn, rows: Timed[]) {
  const events: { label: string; time: number; detail: string; tokens?: number | null }[] = [];
  if (turn.start !== null) events.push({ label: tr("Started"), time: turn.start, detail: tr("Turn") });
  for (const r of rows.filter((x) => x.status === "active")) {
    const detail = [r.model, r.effort, timingLabel(r.timing_quality)].filter(Boolean).join(" · ");
    const end = Date.parse(r.ts) / 1000;
    const start = Date.parse(r.request_start ?? "") / 1000;
    const first = Date.parse(r.first_output ?? "") / 1000;
    if (start <= end) events.push({ label: tr("Request"), time: start, detail });
    if (first <= end && !(first < start))
      events.push({
        label: tr("First output"),
        time: first,
        detail: detail + (start <= first ? " · TTFT " + Math.round((first - start) * 1000) + " ms" : ""),
      });
    if (r.includes_retries || (r.attempt ?? 0) > 1) events.push({ label: tr("Retry reported"), time: end, detail });
    events.push({ label: turn.end!==null && end>turn.end ? (chinese?"用量入账":"Usage logged") : r.request_key ? tr("Response") : tr("Usage"), time: end, detail, tokens: r.processed_total });
  }
  if (turn.end !== null) events.push({ label: turnLabel(turn.status), time: turn.end, detail: tr("Turn") });
  events.sort((a, b) => a.time - b.time);
  const edges = new Map<string, number>();
  const seen = new Set<string>();
  const transitions = events.map((e, i) => {
    const from = events[i - 1]?.label;
    const edge = from && from + " → " + e.label;
    const loop = seen.has(e.label);
    seen.add(e.label);
    if (edge) edges.set(edge, (edges.get(edge) ?? 0) + 1);
    return { ...e, loop, edge };
  });
  return { transitions, edges };
}
