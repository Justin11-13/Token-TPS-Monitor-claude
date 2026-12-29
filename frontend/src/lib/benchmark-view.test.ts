import { describe, expect, it } from "vitest";
import { chartGroups } from "./benchmark-view";
import { comparisonSeries } from "./model-series";
import type { BenchmarkGroup, ProviderId } from "./types";

const group = (provider: ProviderId, method: string, samples = 5) => ({ provider, method: `${provider}.${method}`, samples }) as BenchmarkGroup;
const methods = (groups: BenchmarkGroup[]) => chartGroups(groups).map((g) => g.method);

describe("chartGroups", () => {
  it("draws Speed Tests only for a provider without real-task samples", () => {
    expect(methods([group("codex", "item_stream"), group("codex", "speedtest"), group("claude", "speedtest")])).toEqual(["codex.item_stream", "claude.speedtest"]);
  });

  it("never draws a line between copy and writing tests of the same model", () => {
    const groups = ["speedtest", "quick.speedtest"].map((method) => ({
      ...group("claude", method), model: "test", output_tokens_median: 100,
      tps: { median: 50, p90: 71 }, quality: { Measured: 5 },
    } as BenchmarkGroup));
    const result = comparisonSeries(chartGroups(groups), 1);
    expect(result.series.map((s) => s.model).sort()).toEqual(["test · Quick", "test · Standard"]);
    expect(result.series.every((s) => s.points.length === 1)).toBe(true);
  });

  it("does not let a method without valid samples hide the Speed Tests", () => {
    expect(methods([group("codex", "item_stream", 0), group("codex", "speedtest")])).toContain("codex.speedtest");
  });
});
