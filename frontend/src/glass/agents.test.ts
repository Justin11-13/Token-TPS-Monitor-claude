import { expect, test } from "vitest";
import { phases, signals, limits, type Turn } from "./agents";
import type { RequestRow } from "@/lib/types";
import { layout } from "./sankey";

test("only explicit retries count, repeated responses stay visible", () => {
  const t = {
    start: 1,
    end: 5,
    status: "completed",
    seconds: 4,
    tokens: { requests: 2, cache_hit_rate: null },
  } as Turn;
  const row = { status: "active", request_key: "k", ts: new Date(3000).toISOString() } as RequestRow;
  const events = phases(t, [row, { ...row, status: "pending" }, row]);
  expect(events.edges.get("Response → Response")).toBe(1);
  const late=phases(t,[{...row,ts:new Date(6000).toISOString()}]);
  expect(late.transitions.at(-1)?.label).toBe("Usage logged");
  expect(events.transitions.filter((x) => x.loop)).toHaveLength(1);
  expect(signals(t, 10000, limits)).toEqual([]);
  expect(signals({ ...t, retries: true }, 6, limits)).toEqual(["Retry recorded"]);
  expect(signals({ ...t, status: "running", last: 1 }, 9999, limits)).toEqual(["Long turn", "No new usage"]);
});

test("Sankey conserves mass when small nodes collapse", () => {
  const paths = Array.from({ length: 30 }, (_, i) => ({
    names: ["a", "m" + i, "p" + i],
    amount: i + 1,
    key: String(i),
  }));
  const { total, ribbons, nodes } = layout(paths);
  expect(total).toBe(465);
  expect(nodes.length).toBe(19);
  expect(ribbons.reduce((n, l) => n + l.amount, 0)).toBe(total * 2);
});
