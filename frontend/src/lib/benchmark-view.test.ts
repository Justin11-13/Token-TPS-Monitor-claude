import { describe, expect, it } from "vitest";
import { chartGroups } from "./benchmark-view";
import type { BenchmarkGroup, ProviderId } from "./types";

const group = (provider: ProviderId, method: string, samples = 5) => ({ provider, method: `${provider}.${method}`, samples }) as BenchmarkGroup;
const methods = (groups: BenchmarkGroup[]) => chartGroups(groups).map((g) => g.method);

describe("chartGroups", () => {
  it("draws Speed Tests only for a provider without real-task samples", () => {
    expect(methods([group("codex", "item_stream"), group("codex", "speedtest"), group("claude", "speedtest")])).toEqual(["codex.item_stream", "claude.speedtest"]);
  });

  it("does not let a method without valid samples hide the Speed Tests", () => {
    expect(methods([group("codex", "item_stream", 0), group("codex", "speedtest")])).toContain("codex.speedtest");
  });
});
