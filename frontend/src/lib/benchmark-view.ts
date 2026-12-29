import { tr } from "@/lib/language";
import type { BenchmarkGroup } from "@/lib/types";

export const RANGES = [
  { label: tr("7 days"), days: 6 },
  { label: tr("30 days"), days: 29 },
  { label: tr("90 days"), days: 89 },
  { label: tr("All time"), days: null },
] as const;

export const METHOD_TITLES: Record<string, { title: string; desc: string }> = {
  "codex.task_duration": {
    title: tr("Codex · End-to-End TPS"),
    desc: tr("Output ÷ task_complete.duration_ms — measured whole-task time, including tool calls"),
  },
  "claude.turn_timestamps": {
    title: tr("Claude · End-to-End TPS"),
    desc: tr("Output ÷ (end_turn − prompt) line timestamps — estimated task time, including tools and approvals"),
  },
  "codex.item_stream": {
    title: tr("Codex · per response"),
    desc: "Millisecond item stream timestamps of each model response (reasoning + message + tool arguments)",
  },
  "codex.quick.speedtest": {
    title: tr("Codex · Quick"),
    desc: tr("Copy a fixed short paragraph. Compare with other Quick runs at the same effort."),
  },
  "claude.quick.speedtest": {
    title: tr("Claude · Quick"),
    desc: tr("Copy a fixed short paragraph. Compare with other Quick runs at the same effort."),
  },
  "codex.speedtest": {
    title: tr("Codex · Standard"),
    desc: tr("One fixed prompt, timed while it streams on this PC — not real tasks"),
  },
  "claude.speedtest": {
    title: tr("Claude · Standard"),
    desc: tr("One fixed prompt, timed while it streams on this PC — not real tasks"),
  },
  "claude.otel.api_request": {
    title: tr("Claude · per request (OpenTelemetry)"),
    desc: "api_request.duration_ms reported by Claude Code",
  },
  "claude.otel.llm_request": {
    title: tr("Claude · per request (OpenTelemetry traces)"),
    desc: "llm_request span duration and TTFT; retries downgrade quality",
  },
};

export const METRICS = [
  { value: "generation", label: tr("Generation TPS"), short: tr("Generation"), hint: tr("Output ÷ time after the first streamed output — closest to model speed") },
  { value: "request", label: tr("Request TPS"), short: tr("Request"), hint: tr("Output ÷ whole request time incl. waiting for the first token") },
  { value: "end_to_end", label: tr("End-to-End TPS"), short: tr("End-to-End"), hint: tr("Output ÷ whole task time incl. tools and approvals") },
] as const;

const isSpeedTest = (g: BenchmarkGroup) => g.method.endsWith(".speedtest");

/** The chart draws one line per model, so Speed Tests only stand in for a provider without real-task samples. */
export function chartGroups(groups: BenchmarkGroup[]): BenchmarkGroup[] {
  const real = new Set(groups.filter((g) => g.samples > 0 && !isSpeedTest(g)).map((g) => g.provider));
  return groups.filter((g) => !isSpeedTest(g) || !real.has(g.provider));
}

/** One section per provider + measuring method; methods are never pooled. */
export function groupsByMethod(groups: BenchmarkGroup[]): [string, BenchmarkGroup[]][] {
  const m = new Map<string, BenchmarkGroup[]>();
  for (const g of groups) {
    const list = m.get(g.method) ?? [];
    list.push(g);
    m.set(g.method, list);
  }
  return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]) * -1);
}

export function excludedReasons(groups: BenchmarkGroup[]): Record<string, number> {
  return groups.reduce((acc, g) => {
    for (const [k, v] of Object.entries(g.excluded)) acc[k] = (acc[k] ?? 0) + v;
    return acc;
  }, {} as Record<string, number>);
}
