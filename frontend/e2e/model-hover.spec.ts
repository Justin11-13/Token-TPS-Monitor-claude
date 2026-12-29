/// <reference lib="dom" />
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Benchmark, BenchmarkGroup } from "../src/lib/types";

function point(model: string, x: number, y: number): BenchmarkGroup {
  return {
    provider: "codex", model, model_mixed: false, method: "codex.item_stream",
    effort: "high", speed: "normal", samples: 40, excluded: {}, quality: { Measured: 40 },
    tps: { median: y, avg: y, p90: y + 10, weighted: y },
    ttft_ms: { median: 800, avg: 800, samples: 40 }, avg_duration_s: 10,
    output_tokens: x * 40, output_tokens_median: x, requests: 40, cache_hit_rate: 0.5, low_sample: false,
  };
}

async function populate(page: Page) {
  await page.route("**/api/v1/benchmarks?**", (route) => route.fulfill({ json: {
    metric: "generation", grouping: "model_effort", qualities: ["Measured"], min_samples: 20,
    quantile_method: "type-7", groups: [point("hover-a", 100, 40), point("hover-b", 108, 40), point("hover-c", 500, 100)],
    availability: { codex: {}, claude: {} }, caveat: "Synthetic hover fixtures.",
  } satisfies Benchmark }));
  await page.goto("/benchmark");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  const chart = page.getByRole("region", { name: "Model comparison chart", exact: true });
  await chart.scrollIntoViewIfNeeded();
  await expect(chart.locator(".model-point-target")).toHaveCount(3);
  return chart;
}

async function centre(chart: Locator, index: number) {
  const symbol = chart.locator(".recharts-scatter-symbol .recharts-symbols").nth(index);
  let at: { x: number; y: number } | null = null;
  // The chart can replace a symbol while it is being read, and a detached one reports 0, 0.
  await expect.poll(async () => {
    at = await symbol.evaluate((node) => {
      const matrix = (node as SVGGraphicsElement).getScreenCTM();
      return node.isConnected && matrix ? { x: matrix.e, y: matrix.f } : null;
    });
    return at;
  }).not.toBeNull();
  return at!;
}

async function detail(chart: Locator, model: string) {
  await expect(chart.locator(".recharts-tooltip-wrapper").getByText(model, { exact: true })).toBeVisible();
}

test("point details open nearby and clear outside the hover area", async ({ page }) => {
  const chart = await populate(page);
  const a = await centre(chart, 0);
  // Twenty pixels away is well outside the visible symbol.
  await page.mouse.move(a.x, a.y + 20);
  await detail(chart, "hover-a");
  await page.mouse.move(a.x, a.y + 45);
  await expect(chart.locator(".recharts-tooltip-wrapper")).toBeHidden();
  await page.mouse.move(a.x, a.y);
  await detail(chart, "hover-a");
});

test("dense points select the closest model after resize and filtering", async ({ page }) => {
  const chart = await populate(page);
  for (const width of [page.viewportSize()!.width, 640, 1440, 768]) {
    await page.setViewportSize({ width, height: 1000 });
    await chart.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const a = await centre(chart, 0);
    const b = await centre(chart, 1);
    const gap = b.x - a.x;
    await page.mouse.move(a.x + gap * 0.25, a.y + 18);
    await detail(chart, "hover-a");
    await page.mouse.move(a.x + gap * 0.75, b.y + 18);
    await detail(chart, "hover-b");
    await page.mouse.move(a.x, a.y);
    await detail(chart, "hover-a");
  }
  await page.getByRole("button", { name: "hover-b", exact: true }).click();
  await chart.scrollIntoViewIfNeeded();
  await expect(chart.locator(".model-point-target")).toHaveCount(2);
  const a = await centre(chart, 0);
  await page.mouse.move(a.x + 20, a.y);
  await detail(chart, "hover-a");
});
