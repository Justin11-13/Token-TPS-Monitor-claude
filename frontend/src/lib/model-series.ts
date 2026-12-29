import { tr } from "@/lib/language";
import type { SymbolsProps } from "recharts";
import type { BenchmarkGroup, ProviderId, Quality } from "@/lib/types";

type SymbolType = NonNullable<SymbolsProps["type"]>;
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra", tr("Unknown")];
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
  estimated: boolean;
  efforts: string[];
  points: Point[];
}

export const MIN_OPTIONS = [1, 3, 5, 10, 20];

export const METRIC_LABEL: Record<string, string> = {
  generation: tr("Generation TPS"),
  request: tr("Request TPS"),
  end_to_end: tr("End-to-End TPS"),
};

// One line per model and task. Connecting a copy task to a writing task suggests a
// change in effort even when both samples used the exact same setting.
function seriesKey(g: BenchmarkGroup) {
  const task = g.method?.endsWith(".quick.speedtest") ? " · Quick" : g.method?.endsWith(".speedtest") ? " · Standard" : "";
  return `${g.provider}|${g.model}${task}`;
}
export function comparisonSeries(groups: BenchmarkGroup[], minSamples: number) {
  const byModel = new Map<string, ModelSeries>();
  const models = Array.from(
    new Set(groups.filter((g) => g.model && !g.model_mixed).map(seriesKey)),
  ).sort((a, b) => a.split("|")[1].localeCompare(b.split("|")[1]));
  models.forEach((key) => {
    const [provider, model] = key.split("|");
    byModel.set(key, { key, provider: provider as ProviderId, model, estimated: true, efforts: [], points: [] });
  });
  const efforts = new Set<string>();
  for (const g of groups) {
    if (!g.model || g.model_mixed) continue;
    const s = byModel.get(seriesKey(g));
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
