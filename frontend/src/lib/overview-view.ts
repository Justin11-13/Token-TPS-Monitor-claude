import { tr } from "@/lib/language";
import type { Overview, ProviderId, QuotaItem, Quotas } from "@/lib/types";

const PROVIDERS: ProviderId[] = ["codex", "claude"];
const CODEX_ONLY: ProviderId[] = ["codex"];
const CLAUDE_ONLY: ProviderId[] = ["claude"];

export function providersInScope(provider: string): ProviderId[] {
  // Stable references keep memoised chart data (and its animations) from restarting on every render.
  return provider === "codex" ? CODEX_ONLY : provider === "claude" ? CLAUDE_ONLY : PROVIDERS;
}

export const PERIODS: { key: keyof Overview["periods"]; label: string }[] = [
  { key: "today", label: tr("Today") },
  { key: "7d", label: tr("7 days") },
  { key: "30d", label: tr("30 days") },
  { key: "month", label: tr("This month") },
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
