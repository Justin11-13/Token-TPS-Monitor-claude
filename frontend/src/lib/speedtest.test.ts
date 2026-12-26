import { describe, expect, it } from "vitest";
import { speedScale } from "./speedtest";

describe("speedScale", () => {
  it("ends on the next round number above the fastest reading", () => {
    expect(speedScale(0)).toBe(40);
    expect(speedScale(97.4)).toBe(100);
    expect(speedScale(99)).toBe(120);
    expect(speedScale(398)).toBe(500);
    expect(speedScale(2500)).toBe(2800);
  });

  it("never cuts off a reading", () => {
    for (let v = 1; v < 4000; v += 7) {
      expect(speedScale(v)).toBeGreaterThan(v);
    }
  });
});
