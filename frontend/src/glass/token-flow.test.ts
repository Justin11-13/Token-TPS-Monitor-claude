import { describe, expect, it } from "vitest";
import { TokenFlow } from "./token-flow";

const run = (flow: TokenFlow, seconds: number, rate: number | null, reach = Infinity) => {
  for (let i = 0; i < seconds * 60; i++) flow.step(1 / 60, rate, 600, reach);
};

describe("TokenFlow", () => {
  it("sends exactly as many marks as tokens were measured", () => {
    for (const rate of [3.4, 41, 132.4, 398]) {
      const flow = new TokenFlow();
      run(flow, 10, rate);
      expect(Math.abs(flow.marks.length - rate * 10)).toBeLessThanOrEqual(1);
    }
  });

  it("sends nothing for an unknown speed and lets the last marks run out", () => {
    const flow = new TokenFlow();
    run(flow, 3, null);
    expect(flow.marks).toHaveLength(0);
    run(flow, 3, 50, 900);
    expect(flow.marks.length).toBeGreaterThan(40);
    run(flow, 3, null, 900);
    expect(flow.marks).toHaveLength(0);
  });

  it("does not burst after the page was in the background", () => {
    const flow = new TokenFlow();
    flow.step(120, 100, 600, Infinity);
    expect(flow.marks.length).toBeLessThanOrEqual(5);
  });
});
