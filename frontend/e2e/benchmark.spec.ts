/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import type { Benchmark, BenchmarkGroup } from "../src/lib/types";

const LONG_MODEL = "qa-model-with-a-long-identifier-".repeat(4) + "preview";

function group(overrides: Partial<BenchmarkGroup> = {}): BenchmarkGroup {
  return {
    provider: "codex", model: "qa-codex-standard", model_mixed: false, method: "codex.item_stream",
    effort: "high", speed: "normal", samples: 40, excluded: {}, quality: { Measured: 40 },
    tps: { median: 42.5, avg: 41.2, p90: 68.4, weighted: 39.8 },
    ttft_ms: { median: 820, avg: 910, samples: 40 }, avg_duration_s: 12.4,
    output_tokens: 48_000, output_tokens_median: 1200, requests: 40, cache_hit_rate: 0.72,
    low_sample: false, ...overrides,
  };
}

const GROUPS = [
  group(),
  group({ effort: "medium", samples: 3, low_sample: true, quality: { Measured: 3 }, output_tokens_median: 600 }),
  group({ model: LONG_MODEL, ttft_ms: { median: null, avg: null, samples: 0 }, cache_hit_rate: null }),
  group({ provider: "claude", model: "qa-claude-standard", method: "claude.otel.api_request", quality: { Estimated: 40 } }),
  group({ model: null, effort: null, speed: null, quality: { Partial: 40 } }),
  group({ model: null, model_mixed: true }),
];

async function populate(page: Page, theme = "light") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("aium.theme", value);
    // The old page automatically saved "1", even without a deliberate user choice.
    if (window.localStorage.getItem("aium.benchmark.guide") === null) window.localStorage.setItem("aium.benchmark.guide", "1");
  }, theme);
  await page.route("**/api/v1/benchmarks?**", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const qualities = (params.get("quality") ?? "Measured,Estimated").split(",");
    const body: Benchmark = {
      metric: params.get("metric") ?? "generation", grouping: params.get("grouping") ?? "model_effort_speed",
      qualities: qualities as Benchmark["qualities"], min_samples: 20, quantile_method: "type-7",
      groups: GROUPS.filter((g) => Object.keys(g.quality).some((q) => qualities.includes(q))),
      availability: {
        codex: { generation: { quality: "Measured", note: "Explicit response timing; available only for complete requests." } },
        claude: { generation: { quality: "Unavailable", note: "No reliable generation boundary in these synthetic local records." } },
      },
      caveat: "Synthetic UI fixtures. Mixed tasks are not a controlled model ranking.",
    };
    return route.fulfill({ json: body });
  });
}

async function contained(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  // Catch clipped children as well as document-level overflow.
  const clipped = await page.locator(".benchmark-controls, .benchmark-model-card, .model-legend-button").evaluateAll((els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
  );
  expect(clipped).toEqual([]);
}

for (const theme of ["light", "dark"]) {
  test(`${theme}: populated Models layout fits the window`, async ({ page }, testInfo) => {
    await populate(page, theme);
    await page.goto("/benchmark");
    await expect(page.getByRole("heading", { name: "Model comparison", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("models-viewport.png") });
    const compact = page.viewportSize()!.width < 1024;
    const help = page.getByRole("button", { name: "How to read", exact: true });
    await expect(help).toHaveAttribute("aria-expanded", "false");
    if (compact) await expect(page.getByRole("group", { name: "Speed metric" })).toBeInViewport();
    await expect(page.getByRole("button", { name: LONG_MODEL, exact: true })).toBeVisible();
    await contained(page);

    const cards = page.getByRole("article", { name: /qa-codex-standard/ });
    const table = page.getByRole("table").first();
    if (page.viewportSize()!.width < 1280) {
      await expect(cards).toHaveCount(2);
      await expect(cards.first()).toBeVisible();
      await expect(table).toBeHidden();
      const details = cards.first().getByText("More statistics", { exact: true });
      await details.focus();
      await page.keyboard.press("Enter");
      await expect(cards.first().getByText("Weighted", { exact: true })).toBeVisible();
      await expect(cards.first().getByText("TTFT median", { exact: true })).toBeVisible();
      await expect(cards.first().getByText("72.0%", { exact: true })).toBeVisible();
      const missing = page.getByRole("article", { name: LONG_MODEL, exact: true });
      await missing.getByText("More statistics", { exact: true }).click();
      await expect(missing.getByText("N/A", { exact: true })).toHaveCount(2);
    } else {
      await expect(table).toBeVisible();
      await expect(cards.first()).toBeHidden();
    }
    await page.getByRole("heading", { name: "Model comparison", exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("models-comparison.png") });
    await contained(page);
    const longName = page.getByRole("button", { name: LONG_MODEL, exact: true });
    // Radix closes an open tooltip on scroll: settle the scroll before focus opens it.
    await longName.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await longName.focus();
    const hint = page.getByRole("tooltip").filter({ hasText: LONG_MODEL });
    await expect(hint).toBeVisible();
    const hintBounds = await hint.boundingBox();
    expect(hintBounds!.x).toBeGreaterThanOrEqual(0);
    expect(hintBounds!.x + hintBounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.keyboard.press("Escape");
  });
}

test("benchmark controls, guide preference, and model visibility work", async ({ page }) => {
  await populate(page);
  await page.goto("/benchmark");
  const guide = page.getByRole("button", { name: "How to read", exact: true });
  const wasExpanded = await guide.getAttribute("aria-expanded");
  await guide.click();
  await expect(guide).toHaveAttribute("aria-expanded", String(wasExpanded !== "true"));
  await page.reload();
  await expect(guide).toHaveAttribute("aria-expanded", String(wasExpanded !== "true"));
  // Collapse the guide so controls remain easy to exercise on shorter windows.
  if (await guide.getAttribute("aria-expanded") === "true") await guide.click();

  await page.getByRole("button", { name: "Request TPS", exact: true }).click();
  await expect(page.getByRole("button", { name: "Request TPS", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/Median Request TPS/)).toBeVisible();
  await page.getByRole("button", { name: "7 days", exact: true }).click();
  await expect(page.getByRole("button", { name: "7 days", exact: true })).toHaveAttribute("aria-pressed", "true");
  if (page.viewportSize()!.width < 1024) {
    await page.getByRole("button", { name: /More filters/ }).click();
    await expect(page.getByRole("button", { name: /Fewer filters/ })).toHaveAttribute("aria-expanded", "true");
  }
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await expect(page.getByRole("button", { name: "Model", exact: true })).toHaveAttribute("aria-pressed", "true");
  const partial = page.getByRole("button", { name: "Partial", exact: true });
  await partial.click();
  await expect(partial).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Unknown model", { exact: true }).filter({ visible: true })).toBeVisible();
  // There must always be at least one selected quality.
  await page.getByRole("button", { name: "Measured", exact: true }).click();
  await page.getByRole("button", { name: "Estimated", exact: true }).click();
  await partial.click();
  await expect(partial).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Measured", exact: true }).click();
  await page.getByRole("button", { name: "Estimated", exact: true }).click();

  const legend = page.getByRole("group", { name: "Models shown in chart" });
  await expect(legend.getByRole("button")).toHaveCount(3);
  for (const button of await legend.getByRole("button").all()) {
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
  }
  await expect(page.getByText("All models are hidden.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show all models", exact: true }).click();
  for (const button of await legend.getByRole("button").all()) await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("combobox", { name: "Minimum samples per point" }).selectOption("20");
  await expect(page.getByText("3 models · 3 points", { exact: true })).toBeVisible();
  await contained(page);
});

test("empty Models data stays honest and usable", async ({ page }) => {
  await page.goto("/benchmark");
  await expect(page.getByText("No samples for this metric in this range", { exact: true })).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  await page.getByRole("button", { name: "End-to-End TPS", exact: true }).click();
  await expect(page.getByRole("button", { name: "End-to-End TPS", exact: true })).toHaveAttribute("aria-pressed", "true");
  await contained(page);
});


test("small desktop window and live resize keep charts and statistics usable", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Covers the desktop app window at the compact layout boundary.");
  await page.setViewportSize({ width: 640, height: 760 });
  await populate(page, "dark");
  await page.goto("/benchmark");
  const chart = page.getByRole("region", { name: "Model comparison chart", exact: true });
  await expect(chart).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("models-small-window.png") });
  const chartBounds = await chart.boundingBox();
  expect(chartBounds!.y).toBeLessThan(700);
  await contained(page);
  await page.getByRole("article", { name: "qa-codex-standard", exact: true }).first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("models-statistics-cards.png") });

  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(page.getByRole("table").first()).toBeVisible();
  await expect(page.getByRole("article").first()).toBeHidden();
  await contained(page);
  await page.setViewportSize({ width: 639, height: 760 });
  await expect(page.getByRole("table").first()).toBeHidden();
  await expect(page.getByRole("article").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /More filters/ })).toBeVisible();
  await contained(page);
});
