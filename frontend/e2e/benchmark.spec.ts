/// <reference lib="dom" />
import { checkScrollbars } from "./scrollbars";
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
  group({ method: "codex.quick.speedtest" }),
  group(),
  group({ effort: "medium", samples: 3, low_sample: true, quality: { Measured: 3 }, output_tokens_median: 600 }),
  group({ model: LONG_MODEL, ttft_ms: { median: null, avg: null, samples: 0 }, cache_hit_rate: null }),
  group({ provider: "claude", model: "qa-claude-standard", method: "claude.otel.api_request", quality: { Estimated: 40 } }),
  group({ model: null, effort: null, speed: null, quality: { Partial: 40 } }),
  group({ model: null, model_mixed: true }),
];

async function populate(page: Page, theme = "light") {
  await page.addInitScript((value) => window.localStorage.setItem("aium.theme", value), theme);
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
  const clipped = await page.locator(".g-deck, .g-speed-row, .g-model-chip, .g-facts").evaluateAll((els) =>
    els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
  );
  expect(clipped).toEqual([]);
}

const statistics = (page: Page, name: string) => page.getByRole("list", { name: `${name} statistics` });

for (const theme of ["light", "dark"]) {
  test(`${theme}: populated speed ranking fits the window`, async ({ page }, testInfo) => {
    await populate(page, theme);
    await page.goto("/benchmark");
    const lanes = statistics(page, "Codex · per response");
    await expect(lanes.getByRole("button", { name: LONG_MODEL })).toBeVisible();
    await expect(page.getByRole("region", { name: "Model comparison chart" })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("ranking.png") });
    await contained(page);
    const row = lanes.getByRole("button", { name: /qa-codex-standard.*high effort/ });
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(row).toHaveAttribute("aria-expanded", "true");
    const details = lanes.locator("li[data-open=true]");
    await expect(details.getByText("39.8 tok/s", { exact: true })).toBeVisible();
    await expect(details.getByText("72.0%", { exact: true })).toBeVisible();
    // A value the provider does not report is never shown as zero.
    const missing = lanes.locator(".g-speed").filter({ hasText: LONG_MODEL });
    await missing.getByRole("button").click();
    await expect(missing.getByText("N/A", { exact: true })).toHaveCount(2);
    await expect(lanes.getByRole("button", { name: /medium effort/ })).toContainText("unreliable");
    await contained(page);
  });
}

test("benchmark controls, guide and model visibility work", async ({ page }) => {
  await populate(page);
  await page.goto("/benchmark");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  const guide = page.getByRole("button", { name: "How to read", exact: true });
  await expect(guide).toHaveAttribute("aria-expanded", "false");
  await guide.click();
  await expect(guide).toHaveAttribute("aria-expanded", "true");
  await guide.click();

  await page.getByRole("button", { name: "Request TPS", exact: true }).click();
  await expect(page.getByRole("button", { name: "Request TPS", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { name: /^Request TPS by answer size/ })).toBeVisible();
  await page.getByRole("group", { name: "Group by" }).getByRole("button", { name: "Model", exact: true }).click();
  const quality = page.getByRole("group", { name: "Data quality" });
  const partial = quality.getByRole("button", { name: /Partial/ });
  await partial.click();
  await expect(partial).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Unknown model", { exact: true }).first()).toBeVisible();
  // There must always be at least one selected quality.
  await quality.getByRole("button", { name: /Measured/ }).click();
  await quality.getByRole("button", { name: /Estimated/ }).click();
  await partial.click();
  await expect(partial).toHaveAttribute("aria-pressed", "true");
  await quality.getByRole("button", { name: /Measured/ }).click();
  await quality.getByRole("button", { name: /Estimated/ }).click();

  const legend = page.getByRole("group", { name: "Models shown in chart" });
  await expect(legend.getByRole("button")).toHaveCount(3);
  for (const button of await legend.getByRole("button").all()) {
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "false");
  }
  await expect(page.getByText("All models are hidden", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show all models", exact: true }).click();
  for (const button of await legend.getByRole("button").all()) await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /^Minimum samples per point/ }).click();
  await page.getByRole("menuitemradio", { name: /^20\+/ }).click();
  await expect(page.getByText("3 models, 3 points", { exact: true })).toBeVisible();
  await contained(page);
});

test("Claude opens on the metric its logs support and says why another one is empty", async ({ page }) => {
  await populate(page);
  await page.unroute("**/api/v1/benchmarks?**");
  await page.route("**/api/v1/benchmarks?**", (route) => {
    const metric = new URL(route.request().url()).searchParams.get("metric")!;
    const note = "local logs have no first-token time";
    return route.fulfill({ json: {
      metric, grouping: "model_effort", qualities: ["Measured", "Estimated"], min_samples: 20, quantile_method: "type-7",
      groups: metric === "end_to_end" ? [group({ provider: "claude", model: "qa-claude-standard", method: "claude.turn_timestamps", quality: { Estimated: 40 } })] : [],
      availability: { codex: {}, claude: { generation: { quality: "Unavailable", note }, end_to_end: { quality: "Estimated", note: "From line timestamps." } } },
      caveat: "Synthetic UI fixtures.",
    } });
  });
  await page.goto("/benchmark?provider=claude");
  const lanes = statistics(page, "Claude · End-to-End TPS");
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await expect(page.getByRole("button", { name: "End-to-End TPS", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(lanes.getByRole("button", { name: /qa-claude-standard/ })).toBeVisible();
  await page.getByRole("button", { name: "Generation TPS", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Claude has no Generation TPS here" })).toBeVisible();
  await expect(page.getByText("Local logs have no first-token time.", { exact: false }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Open Speed Test", exact: true })).toHaveAttribute("href", "/speedtest?provider=claude");
  await page.getByRole("button", { name: "Show End-to-End", exact: true }).click();
  await expect(lanes).toBeVisible();
});

test("an empty ranking stays honest and usable", async ({ page }) => {
  await page.goto("/benchmark?provider=codex");
  await expect(page.getByText("No samples for this metric in this range", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Model comparison chart" })).toHaveCount(0);
  await page.getByRole("button", { name: "Advanced", exact: true }).click();
  await page.getByRole("button", { name: "End-to-End TPS", exact: true }).click();
  await expect(page.getByRole("button", { name: "End-to-End TPS", exact: true })).toHaveAttribute("aria-pressed", "true");
  await contained(page);
});

test("a live resize keeps the chart and the statistics usable", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Resizes the desktop app window itself.");
  await populate(page, "dark");
  for (const width of [640, 1440, 639]) {
    await page.setViewportSize({ width, height: 760 });
    if (width === 640) {
      await page.goto("/benchmark");
      await page.getByRole("button", { name: "Advanced", exact: true }).click();
    }
    await expect(page.getByRole("region", { name: "Model comparison chart", exact: true })).toBeVisible();
    await expect(statistics(page, "Codex · per response").getByRole("button", { name: /high effort/ }).first()).toBeVisible();
    await contained(page);
  }
});

test("combined chart matches effort and opens test history without a date picker", async ({ page }) => {
  await populate(page);
  await page.route("**/api/v1/intelligence*", route => route.fulfill({ json: { rows: [{
    provider: "codex", model: "qa-codex-standard", effort: "high", score: 0.875,
    history: [{ run_id: "sample", started_at: 1700000000, correct: 7, graded: 8 }],
  }] } }));
  await page.goto("/benchmark");
  await expect(page.getByRole("group", { name: "Time range" })).toHaveCount(0);
  const scatter = page.getByRole("figure", { name: "Speed versus intelligence" });
  await expect(scatter.locator(".bench-point")).toHaveCount(1);
  await expect(scatter.locator(".bench-point")).toHaveAccessibleName(/42.5 tok\/s.*87.5%/);
  await expect(page.getByText("Codex · Quick", { exact: true })).toHaveCount(0);
  await scatter.locator(".bench-key button").click();
  await checkScrollbars(page);
  await expect(scatter.locator(".bench-point")).toHaveAttribute("aria-pressed", "true");
  const chart = page.getByRole("figure", { name: "Speed and intelligence by model" });
  await expect(chart.getByText("87.5%", { exact: true })).toHaveCount(1);
  await expect(chart.getByText("42.5", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByRole("region", { name: "Test history" })).toContainText("7/8");
  await checkScrollbars(page);
});
