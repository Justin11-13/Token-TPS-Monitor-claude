import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test("quota history shows measured usage and distinguishes incomplete cycles", async ({ page }) => {
  await mockApi(page);
  await page.route("**/quotas/history?**", route => route.fulfill({ json: [
    { reset: null, partial: true, points: [{ at: "2026-12-20T00:10:00Z", used: 20, tokens: null, missing: true }] },
    { reset: "2026-12-19T05:00:00Z", partial: false, points: [
      { at: "2026-12-19T00:00:00Z", used: 0, tokens: null, missing: false },
      { at: "2026-12-19T01:00:00Z", used: 35, tokens: 1234567, missing: false },
      { at: "2026-12-19T02:00:00Z", used: 100, tokens: 4210000, missing: false },
    ] },
  ] }));
  await page.goto("/?provider=codex");
  const history = page.locator(".g-quota").first().getByRole("link", { name: "History" });
  const requests: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/quotas/history?")) requests.push(request.url());
  });
  await history.focus();
  await expect.poll(() => requests.length).toBe(1);
  await expect(page).toHaveURL(/\/\?provider=codex$/);
  await history.click();
  await expect(page.locator(".qh-cycle")).toHaveCount(2);
  expect(requests).toHaveLength(1);
  await expect(page).toHaveURL(/quota-history\/codex\/300\/primary\?provider=codex/);
  await expect(page.locator(".g-nav a[href*='quota-history']")).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Quota history" })).toBeVisible();
  const window = page.locator(".qh-page");
  await expect(window.locator(".qh-cycle").filter({hasText:"N/A *"})).toBeVisible();
  await window.getByRole("button", {name:/Full cycles only/}).click();
  await expect(window.locator(".qh-cycle")).toHaveCount(1);
  await window.locator(".qh-cycle").filter({hasText:"4,210,000"}).click();
  await expect(window.getByRole("row").filter({hasText:"35%"})).toContainText("1,234,567");
  await expect(window.locator(".quota-points")).toBeVisible();
  await expect(window.locator(".qh-plot i")).toHaveCount(2);
  const slider = window.getByRole("slider");
  await slider.press("Home");
  await expect(slider).toHaveAttribute("aria-valuenow", "35");
  await slider.press("End");
  await expect(slider).toHaveAttribute("aria-valuenow", "100");
  await window.getByRole("row").filter({hasText:"35%"}).focus();
  await expect(window.locator(".qh-chart strong")).toContainText("1,234,567");
  await window.getByRole("button", { name: "All cycles" }).click();
  await window.getByRole("button", {name:/Full cycles only/}).click();
  await expect(window.locator(".qh-cycle")).toHaveCount(2);
  expect(await window.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByRole("link", { name: "Back to overview" })).toHaveCount(0);
  const overview = page.locator(".g-nav").getByRole("link", { name: "Overview" });
  await expect(overview.locator(".g-nav-back")).toBeVisible();
  await overview.click();
  await expect(overview.locator(".g-nav-back")).toHaveCount(0);
  await expect(page).toHaveURL(/\/\?provider=codex$/);
  await page.locator(".g-quota").nth(1).getByRole("link", {name:"History"}).click();
  await expect(page).toHaveURL(/quota-history\/codex\/10080\/secondary/);
  await expect(page.locator(".qh-cycle")).toHaveCount(2);
});

test("opening a cycle keeps the page title visible and paging brings readings below the toolbar", async ({ page }) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/quotas/history?**", route => route.fulfill({ json: [{
    reset: "2026-12-20T05:00:00Z", partial: false,
    points: Array.from({ length: 101 }, (_, used) => ({
      at: new Date(Date.UTC(2026, 11, 20, 0, used)).toISOString(), used, tokens: used * 12000, missing: false,
    })),
  }] }));
  await page.goto("/?provider=codex");
  await page.locator(".g-quota").last().getByRole("link", { name: "History" }).click();
  const heading = page.getByRole("heading", { name: "Quota history" });
  const toolbar = page.locator(".g-top");
  const belowToolbar = async () => {
    const top = (await toolbar.boundingBox())!;
    return top.y + top.height;
  };
  await page.locator(".qh-cycle").click();
  const readings = page.locator(".qh-details");
  await expect(readings).toBeVisible();
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(await belowToolbar());
  await readings.getByRole("button", { name: "Page 2", exact: true }).click();
  await expect(readings.locator(".qh-range")).toHaveText("21–40 / 101");
  const first = readings.locator("tbody tr").first();
  await expect(first).toBeInViewport({ ratio: 1 });
  await expect(first).toHaveAttribute("data-active", "true");
  const slider = page.getByRole("slider");
  await expect(slider).toHaveAttribute("aria-valuenow", "80");
  await readings.locator("tbody tr").nth(3).hover();
  await expect(slider).toHaveAttribute("aria-valuenow", "77");
  await readings.locator("h3").hover();
  await expect(slider).toHaveAttribute("aria-valuenow", "80");
  const top = await belowToolbar();
  expect((await readings.boundingBox())!.y).toBeGreaterThanOrEqual(top);
  expect((await first.boundingBox())!.y).toBeLessThan(top + 180);
  await page.getByRole("button", { name: "All cycles", exact: true }).click();
  await expect(page.locator(".qh-overview")).toBeVisible();
  expect((await heading.boundingBox())!.y).toBeGreaterThanOrEqual(await belowToolbar());
});
