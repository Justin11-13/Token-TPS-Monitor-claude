import { SERIES_COLORS, type SeriesDef } from "@/components/charts";
import { PROVIDER_META } from "@/components/common";
import type { ProviderId, Series, TokenAgg, TokenField } from "@/lib/types";
import type { Gran } from "@/lib/usage-range";

export const PRESETS: Record<Gran, { label: string; count: number }[]> = {
  hour: [
    { label: "Today", count: 1 },
    { label: "2 days", count: 2 },
    { label: "7 days", count: 7 },
  ],
  day: [
    { label: "7 days", count: 7 },
    { label: "30 days", count: 30 },
    { label: "90 days", count: 90 },
  ],
  week: [
    { label: "12 weeks", count: 12 },
    { label: "26 weeks", count: 26 },
    { label: "52 weeks", count: 52 },
  ],
  month: [
    { label: "6 months", count: 6 },
    { label: "12 months", count: 12 },
    { label: "24 months", count: 24 },
  ],
};

export const METRICS: { key: TokenField; label: string }[] = [
  { key: "processed_total", label: "Processed" },
  { key: "output", label: "Output" },
  { key: "fresh_input", label: "Fresh input" },
  { key: "cache_read", label: "Cache read" },
  { key: "cache_write", label: "Cache write" },
  { key: "reasoning", label: "Reasoning" },
];

function keyLabel(key: string): { provider: ProviderId; model: string | null } {
  const [p, m] = key.split("|");
  return { provider: p as ProviderId, model: m === undefined ? null : m || null };
}

/** Chart rows and series for one usage response; the model tail folds into "Other". */
export function usageView(d: Series, group: "provider" | "model", metric: TokenField, gran: Gran, maxModels = 8) {
  const keys = d.keys.slice(0, group === "model" ? maxModels : 4);
  const rest = d.keys.slice(keys.length);
  const series: SeriesDef[] = keys.map((k, i) => {
    const { provider, model } = keyLabel(k);
    return {
      key: k,
      label: group === "provider" ? PROVIDER_META[provider].label : model ?? "Unknown model",
      color: group === "provider" ? PROVIDER_META[provider].color : SERIES_COLORS[i % SERIES_COLORS.length],
    };
  });
  if (rest.length) series.push({ key: "__other", label: `Other (${rest.length})`, color: "var(--unavailable)" });
  const rows = d.buckets.map((b) => {
    const row: Record<string, string | number> = {
      label: gran === "hour" ? b.label.slice(5) : gran === "day" ? b.label.slice(5) : b.label,
    };
    for (const k of keys) row[k] = Number(b.groups[k]?.[metric]) || 0;
    if (rest.length) row.__other = rest.reduce((s, k) => s + (Number(b.groups[k]?.[metric]) || 0), 0);
    return row;
  });
  return { series, rows };
}

export const COMPOSITION_PARTS = [
  { key: "fresh_input" as const, label: "Fresh input", color: "var(--chart-1)" },
  { key: "cache_read" as const, label: "Cache read", color: "var(--chart-4)" },
  { key: "cache_write" as const, label: "Cache write", color: "var(--chart-6)" },
  { key: "output" as const, label: "Output", color: "var(--chart-3)" },
];

/** Processed-token parts for each provider with usage in range. Reasoning stays inside output. */
export function compositionByProvider(totals: Record<string, TokenAgg>) {
  return (["codex", "claude"] as const)
    .filter((p) => totals[p]?.facts)
    .map((p) => {
      const t = totals[p];
      return {
        provider: p,
        agg: {
          fresh_input: t.fresh_input ?? 0,
          cache_read: t.cache_read ?? 0,
          cache_write: t.cache_write ?? 0,
          output: t.output ?? 0,
          reasoning: t.reasoning ?? 0,
          processed_total: t.processed_total,
        },
      };
    });
}
