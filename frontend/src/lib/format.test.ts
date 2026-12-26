import { describe, expect, it } from "vitest";
import { query } from "./api";
import { fmtDuration, fmtPct, fmtRelative, fmtTokens, fmtTps, NA, reasonLabel, shortKey } from "./format";

describe("format", () => {
  it("never turns unknown into zero", () => {
    expect(fmtTokens(null)).toBe(NA);
    expect(fmtTokens(undefined)).toBe(NA);
    expect(fmtPct(null)).toBe(NA);
    expect(fmtTps(null)).toBe(NA);
    expect(fmtDuration(null)).toBe(NA);
  });

  it("keeps a confirmed zero as zero", () => {
    expect(fmtTokens(0)).toBe("0");
    expect(fmtTps(0)).toBe("0.0");
  });

  it("compacts token counts", () => {
    expect(fmtTokens(950)).toBe("950");
    expect(fmtTokens(12_345)).toBe("12.3K");
    expect(fmtTokens(2_840_000)).toBe("2.84M");
    expect(fmtTokens(1_000_000)).toBe("1M");
    expect(fmtTokens(3_330_000_000)).toBe("3.33B");
  });

  it("formats rates and durations", () => {
    expect(fmtPct(0.891)).toBe("89.1%");
    expect(fmtTps(53.3333)).toBe("53.3");
    expect(fmtTps(153.4)).toBe("153");
    expect(fmtDuration(0.25)).toBe("250ms");
    expect(fmtDuration(45)).toBe("45s");
    expect(fmtDuration(125)).toBe("2m 05s");
    expect(fmtDuration(3 * 3600 + 120)).toBe("3h 02m");
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-10-11T12:00:00Z");
    expect(fmtRelative("2026-10-11T11:58:00Z", now)).toBe("2 min ago");
    expect(fmtRelative("2026-10-11T15:00:00Z", now)).toBe("in 3.0 h");
    expect(fmtRelative(null, now)).toBe(NA);
  });

  it("labels exclusion reasons", () => {
    expect(reasonLabel("turn_interrupted")).toBe("Turn interrupted");
    expect(reasonLabel("quality_Partial")).toBe("Excluded: Partial quality");
  });

  it("shortens session keys", () => {
    expect(shortKey("claude:51515151-0000-4000-8000-000000000051/x1")).toBe("51515151…0051 / x1");
  });
});

describe("query", () => {
  it("drops empty and 'all' values", () => {
    expect(query({ provider: "all", model: null, project: "", page: 2 })).toBe("?page=2");
    expect(query({})).toBe("");
  });
});
