import type { SymbolsProps } from "recharts";
import type { BenchmarkGroup, ProviderId, Quality } from "@/lib/types";

// Distinct mid-lightness colours that read on both dark and light themes.
const PALETTE = [
  "#60a5fa", "#f59e0b", "#34d399", "#c084fc", "#f472b6", "#22d3ee", "#a3a83a",
  "#fb7185", "#818cf8", "#2dd4bf", "#e879f9", "#f97316", "#94a3b8", "#facc15",
];

type SymbolType = NonNullable<SymbolsProps["type"]>;
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", "Unknown"];
const EFFORT_SYMBOL: Record<string, { type: SymbolType; hollow?: boolean }> = {
  minimal: { type: "wye" },
  low: { type: "star" },
  medium: { type: "square" },
  high: { type: "diamond" },
  xhigh: { type: "circle" },
  max: { type: "triangle" },
  ultra: { type: "cross" },
  Unknown: { type: "circle", hollow: true },
};

export function symbolFor(effort: string) {
  return EFFORT_SYMBOL[effort] ?? { type: "circle" as SymbolType, hollow: true };
}

function effortRank(e: string) {
  const i = EFFORT_ORDER.indexOf(e);
  return i < 0 ? EFFORT_ORDER.length : i;
}

export interface Point {
  x: number;
  y: number;
  effort: string;
  samples: number;
  p90: number | null;
  quality: Partial<Record<Quality, number>>;
}

export interface ModelSeries {
  key: string;
  provider: ProviderId;
  model: string;
  color: string;
  estimated: boolean;
  efforts: string[];
  points: Point[];
}

export const MIN_OPTIONS = [1, 3, 5, 10, 20];

export const METRIC_LABEL: Record<string, string> = {
  generation: "Generation TPS",
  request: "Request TPS",
  end_to_end: "End-to-End TPS",
};

/** One line per model, one point per effort: median TPS vs median output size of the samples. */
export function comparisonSeries(groups: BenchmarkGroup[], minSamples: number) {
  const byModel = new Map<string, ModelSeries>();
  const models = Array.from(
    new Set(groups.filter((g) => g.model && !g.model_mixed).map((g) => `${g.provider}|${g.model}`)),
  ).sort((a, b) => a.split("|")[1].localeCompare(b.split("|")[1]));
  models.forEach((key, i) => {
    const [provider, model] = key.split("|");
    byModel.set(key, { key, provider: provider as ProviderId, model, color: PALETTE[i % PALETTE.length], estimated: true, efforts: [], points: [] });
  });
  const efforts = new Set<string>();
  for (const g of groups) {
    if (!g.model || g.model_mixed) continue;
    const s = byModel.get(`${g.provider}|${g.model}`);
    if (!s) continue;
    const effort = g.effort ?? "Unknown";
    if (g.tps.median === null || g.output_tokens_median === null || g.samples < minSamples) continue;
    s.points.push({ x: g.output_tokens_median, y: g.tps.median, effort, samples: g.samples, p90: g.tps.p90, quality: g.quality });
    if (g.quality.Measured) s.estimated = false;
    efforts.add(effort);
  }
  for (const s of byModel.values()) {
    s.points.sort((a, b) => a.x - b.x);
    s.efforts = Array.from(new Set(s.points.map((p) => p.effort))).sort((a, b) => effortRank(a) - effortRank(b));
  }
  return {
    series: Array.from(byModel.values()),
    allEfforts: Array.from(efforts).sort((a, b) => effortRank(a) - effortRank(b)),
  };
}
