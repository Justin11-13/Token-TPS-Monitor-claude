import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { chance, change, isOutdated, runError, verdict } from "./intelligence";
import type { IntelligenceCheck } from "./types";

const check = (over: Partial<IntelligenceCheck>): IntelligenceCheck => ({
  status: "baseline", recent_runs: 1, baseline_runs: 0, runs_needed: 2, p_value: null, recent_score: null, baseline_score: null, alert_score: null,
  recent_reasoning_tokens: null, baseline_reasoning_tokens: null, recent_output_tokens: null, baseline_output_tokens: null,
  recent_duration_ms: null, baseline_duration_ms: null, ...over,
});

describe("verdict", () => {
  it("counts the runs that are still missing before a drop can be checked", () => {
    expect(verdict(check({ runs_needed: 2 })).note).toBe("2 more runs until it can be checked");
    expect(verdict(check({ runs_needed: 1 })).note).toBe("1 more run until it can be checked");
  });

  it("does not ask for more runs when only the latest answers are missing", () => {
    expect(verdict(check({ runs_needed: 0, baseline_runs: 4 })).label).toBe("Not checked");
  });

  it("keeps a possible drop apart from a likely one", () => {
    expect(verdict(check({ status: "possible_drop" }))).toMatchObject({ tone: "warn", label: "Possible drop" });
    expect(verdict(check({ status: "likely_drop" }))).toMatchObject({ tone: "bad", label: "Likely drop" });
    expect(verdict(check({ status: "no_drop", baseline_runs: 1 }))).toMatchObject({ tone: "good", note: "Against 1 earlier run" });
  });
});

describe("chance", () => {
  it("never rounds a small chance to zero", () => {
    expect(chance(0.0000001)).toBe("under 0.01%");
    expect(chance(0.0004)).toBe("0.04%");
    expect(chance(0.031)).toBe("3%");
    expect(chance(1)).toBe("100%");
  });
});

describe("change", () => {
  it("names a change only when it is large enough", () => {
    expect(change(700, 1800)).toBe("61% less");
    expect(change(1500, 1000)).toBe("50% more");
    expect(change(1050, 1000)).toBe("about the same");
  });

  it("says nothing without a value to compare with", () => {
    expect(change(null, 1000)).toBeNull();
    expect(change(700, null)).toBeNull();
    expect(change(700, 0)).toBeNull();
  });
});

describe("runError", () => {
  it("says why a run is not scored and passes on what the provider said", () => {
    expect(runError(null, null)).toBeNull();
    expect(runError("rate_limited", "Try again at 5 PM")).toContain("Try again at 5 PM");
    expect(runError("something_new", "Synthetic detail")).toContain("Synthetic detail");
  });
});

describe("isOutdated", () => {
  it("is only true for an endpoint that the running backend does not have", () => {
    expect(isOutdated(new ApiError(404, "Not Found"))).toBe(true);
    expect(isOutdated(new ApiError(500, "Broken"))).toBe(false);
    expect(isOutdated(new Error("offline"))).toBe(false);
  });
});
