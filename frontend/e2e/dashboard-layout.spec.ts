import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test("overview keeps both quota balances visible and uses the same scale", async ({ page }) => {
  await mockApi(page);
  await page.goto("/");
  const hero = page.locator(".dash-pair .g-hero");
  await expect(hero).toBeVisible();
  const balances = page.locator(".dash-balance strong");
  await expect(balances.nth(0)).toHaveText("58% remaining");
  await expect(balances.nth(1)).toHaveText("22% remaining");
  const trend = await page.locator(".dash-pair .g-stage").boundingBox();
  const quota = await page.locator(".dash-quotas").boundingBox();
  if (page.viewportSize()!.width >= 1241) {
    expect(quota!.x).toBeGreaterThan(trend!.x + trend!.width);
  } else {
    expect(quota!.y).toBeGreaterThan(trend!.y + trend!.height);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("the 7-day History action stays near the bottom edge of the Codex card", async ({ page }) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("aium.setup", "done"));
  await page.goto("/?provider=codex");
  const card = page.locator(".dash-quotas");
  const history = card.locator(".g-quota").filter({ hasText: "7d window" }).getByRole("link", { name: "History" });
  await expect(history).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const checkPadding = async () => {
    const gap = await history.evaluate(link =>
      link.closest(".dash-quotas")!.getBoundingClientRect().bottom - link.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(18);
    expect(gap).toBeLessThanOrEqual(34);
  };
  await checkPadding();
  const details = card.locator(".ag-window summary");
  await details.click();
  await checkPadding();
  await details.click();
  await checkPadding();
  if (page.viewportSize()!.width >= 1241) {
    const stage = (await page.locator(".dash-pair .g-stage").boundingBox())!;
    const quota = (await card.boundingBox())!;
    expect(Math.abs(stage.y + stage.height - quota.y - quota.height)).toBeLessThan(1);
  }
});

test("the overview chart supports keyboard and pointer readings and loads the hourly plot on scroll", async ({ page }) => {
  await mockApi(page);
  await page.addInitScript(() => localStorage.setItem("aium.setup", "done"));
  await page.goto("/");
  const chart = page.getByRole("slider", { name: "Token usage, last 14 days" });
  const tip = chart.locator(".g-readout");
  await chart.press("Home");
  await expect(chart).toHaveAttribute("aria-valuenow", "1");
  await expect(tip).toContainText("Codex");
  await expect(tip).toContainText("Claude");
  await chart.press("ArrowRight");
  await expect(chart).toHaveAttribute("aria-valuenow", "2");
  await chart.press("End");
  await expect(chart).toHaveAttribute("aria-valuenow", "14");
  await chart.press("Escape");
  await expect(tip).toBeHidden();
  await chart.hover({ position: { x: 3, y: 15 } });
  await expect(chart).toHaveAttribute("aria-valuenow", "1");
  await expect(tip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tip).toBeHidden();
  const hourly = page.locator(".dash-secondary .g-sheet").first();
  await hourly.scrollIntoViewIfNeeded();
  await expect(hourly.locator(".recharts-surface").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("Live and Analytics render their charts after navigation and keep them after a range change", async ({ page }) => {
  await mockApi(page);
  await page.addInitScript(() => localStorage.setItem("aium.setup", "done"));
  await page.goto("/");
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  const plot = page.locator(".g-stage > .g-plot");
  const bars = plot.locator(".recharts-bar-rectangle");
  await nav.getByRole("link", { name: "Token Analytics" }).click();
  await expect(page.getByRole("heading", { name: "Token Analytics" })).toBeVisible();
  await plot.scrollIntoViewIfNeeded();
  await expect(bars.first()).toBeVisible();
  const range = page.getByRole("group", { name: "Time range" });
  await range.getByRole("button", { name: "7 days", exact: true }).click();
  await expect(page.locator(".ag-periods tbody tr")).toHaveCount(7);
  await plot.scrollIntoViewIfNeeded();
  await expect(bars).toHaveCount(14);
  await nav.getByRole("link", { name: "Live Monitor" }).click();
  await expect(page.getByRole("heading", { name: "Live Monitor" })).toBeVisible();
  await plot.scrollIntoViewIfNeeded();
  await expect(bars.locator("rect").first()).toBeVisible();
  await expect(plot).not.toHaveAttribute("aria-hidden", "true");
});
