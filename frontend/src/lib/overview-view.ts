import type { Overview, ProviderId, QuotaItem, Quotas, Series, TokenAgg } from "@/lib/types";

const PROVIDERS: ProviderId[] = ["codex", "claude"];
const CODEX_ONLY: ProviderId[] = ["codex"];
const CLAUDE_ONLY: ProviderId[] = ["claude"];

export function providersInScope(provider: string): ProviderId[] {
  // Stable references keep memoised chart data (and its animations) from restarting on every render.
  return provider === "codex" ? CODEX_ONLY : provider === "claude" ? CLAUDE_ONLY : PROVIDERS;
}

export function seriesValues(s: Series, field: keyof TokenAgg, providers: ProviderId[]): number[] {
  return s.buckets.map((b) => Number((providers.length > 1 ? b.total : b.groups[providers[0]])?.[field]) || 0);
}

export const PERIODS: { key: keyof Overview["periods"]; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "7d", label: "7 days" },
  { key: "30d", label: "30 days" },
  { key: "month", label: "This month" },
];

/** Windows of the most recently observed Codex limit scope, shortest first. */
export function currentCodexQuotas(data: Quotas): QuotaItem[] {
  const codex = data.providers.codex ?? [];
  const latestScope = codex[0]?.scope;
  return codex
    .filter((q) => q.scope === latestScope && (q.window_minutes === 300 || q.window_minutes === 10080 || q.window_minutes === 43200))
    .sort((a, b) => (a.window_minutes ?? 0) - (b.window_minutes ?? 0))
    .slice(0, 3);
}
