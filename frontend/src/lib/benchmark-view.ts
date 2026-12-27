import type { BenchmarkGroup } from "@/lib/types";

export const RANGES = [
  { label: "7 days", days: 6 },
  { label: "30 days", days: 29 },
  { label: "90 days", days: 89 },
  { label: "All time", days: null },
] as const;

export const METHOD_TITLES: Record<string, { title: string; desc: string }> = {
  "codex.task_duration": {
    title: "Codex · End-to-End TPS",
    desc: "Output ÷ task_complete.duration_ms — measured whole-task time, including tool calls",
  },
  "claude.turn_timestamps": {
    title: "Claude · End-to-End TPS",
    desc: "Output ÷ (end_turn − prompt) line timestamps — estimated task time, including tools and approvals",
  },
  "codex.item_stream": {
    title: "Codex · per response",
    desc: "Millisecond item stream timestamps of each model response (reasoning + message + tool arguments)",
  },
  "codex.speedtest": {
    title: "Codex · Speed Test",
    desc: "One fixed prompt, timed while it streams on this PC — not real tasks",
  },
  "claude.speedtest": {
    title: "Claude · Speed Test",
    desc: "One fixed prompt, timed while it streams on this PC — not real tasks",
  },
  "claude.otel.api_request": {
    title: "Claude · per request (OpenTelemetry)",
    desc: "api_request.duration_ms reported by Claude Code",
  },
  "claude.otel.llm_request": {
    title: "Claude · per request (OpenTelemetry traces)",
    desc: "llm_request span duration and TTFT; retries downgrade quality",
  },
};

export const METRICS = [
  { value: "generation", label: "Generation TPS", short: "Generation", hint: "Output ÷ time after the first streamed output — closest to model speed" },
  { value: "request", label: "Request TPS", short: "Request", hint: "Output ÷ whole request time incl. waiting for the first token" },
  { value: "end_to_end", label: "End-to-End TPS", short: "End-to-End", hint: "Output ÷ whole task time incl. tools and approvals" },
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
