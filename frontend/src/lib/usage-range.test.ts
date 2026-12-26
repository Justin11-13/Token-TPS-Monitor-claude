import { expect, test } from "vitest";
import { rangeStart } from "./usage-range";

test("monthly ranges include the current month exactly once", () => {
  expect(rangeStart("2026-12-12", "month", 6)).toBe("2026-07-01");
  expect(rangeStart("2026-12-12", "month", 12)).toBe("2026-01-01");
  expect(rangeStart("2024-03-31", "month", 24)).toBe("2022-04-01");
});

test("weekly ranges begin on Monday, including across a year boundary", () => {
  expect(rangeStart("2027-01-03", "week", 2)).toBe("2026-12-21");
  expect(rangeStart("2027-01-04", "week", 2)).toBe("2026-12-28");
});

test("hourly and daily ranges count inclusive calendar days", () => {
  expect(rangeStart("2024-03-01", "hour", 1)).toBe("2024-03-01");
  expect(rangeStart("2024-03-01", "day", 2)).toBe("2024-02-29");
});
