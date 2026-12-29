import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("aium.setup", "done"));
});

test("session pages keep the chosen sort, announce ranges and return to the first row", async ({ page }) => {
  await page.goto("/sessions");
  const range = page.locator(".g-session-range");
  const nav = page.getByRole("navigation", { name: "Session pages" });
  const rows = page.locator(".is-sessions tbody tr");
  const output = page.getByRole("button", { name: "Output", exact: true });
  await expect(range).toHaveText("1–20 / 60");
  await expect(rows).toHaveCount(20);
  await expect(nav.getByRole("button", { name: "Previous page" })).toBeDisabled();
  const table = page.getByRole("region", { name: "Sessions", exact: true });
  await expect.poll(() => table.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(output).toBeInViewport({ ratio: 1 });
  await expect(rows.first()).toContainText("qa-codex-large");
  await expect(rows.first()).toContainText("90.5%");
  // Leave enough space for ordinary project names even when all values fit on screen.
  const name = rows.nth(2).locator(".g-row-open .truncate");
  await expect.poll(() => name.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await output.click();
  await expect(rows.first()).toHaveAttribute("data-flip", /session-0059/);
  await nav.getByRole("button", { name: "Page 2" }).click();
  await expect(range).toHaveText("21–40 / 60");
  await expect(nav.locator("[aria-current=page]")).toHaveText("2");
  await expect(rows.first()).toHaveAttribute("data-flip", /session-0039/);
  await expect(output.locator("..")).toHaveAttribute("aria-sort", "descending");
  await expect(page.getByRole("region", { name: "Sessions", exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await nav.getByRole("button", { name: "Next page" }).click();
  await expect(range).toHaveText("41–60 / 60");
  await expect(nav.getByRole("button", { name: "Next page" })).toBeDisabled();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await page.getByRole("group", { name: "Provider", exact: true }).getByRole("button", { name: "Codex", exact: true }).click();
  await expect(range).toHaveText("1–20 / 30");
  await expect(nav.locator("[aria-current=page]")).toHaveText("1");
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  await nav.getByRole("button", { name: "Next page" }).click();
  await expect(range).toHaveText("21–30 / 30");
  await expect(rows).toHaveCount(10);
  await expect(nav.getByRole("button", { name: "Next page" })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test("the highlighted session follows the row when a window switches layouts", async ({ page }) => {
  await page.goto("/sessions");
  const row = page.locator(".is-sessions tbody tr").first();
  await row.locator(".g-row-open").focus();
  const light = page.locator(".g-session-list .g-row-light");
  for (const width of [1440, 768, 640, 1024]) {
    await page.setViewportSize({ width, height: 740 });
    await expect(row.locator("td")).toHaveCount(width < 1000 ? 4 : 8);
    await expect(light).toHaveAttribute("data-on", "true");
    await expect.poll(() => row.evaluate(el => {
      const a = el.getBoundingClientRect();
      const b = el.closest(".g-table-inner")!.querySelector(".g-row-light")!.getBoundingClientRect();
      return Math.max(Math.abs(a.height - b.height), Math.abs(a.top - b.top));
    })).toBeLessThanOrEqual(1);
  }
});

test("a long list keeps both ends and the current page visible in one row", async ({ page }) => {
  await page.route("**/api/v1/library", route => route.fulfill({ json: Array.from({ length: 360 }, (_, i) =>
    ({ id: "aa-" + (i + 1), category: "Logic", title: "Entry " + (i + 1), body: "Example", suites: ["full"] })) }));
  await page.goto("/library");
  const nav = page.getByRole("navigation", { name: "Question pages" });
  await nav.getByRole("button", { name: "Page 5" }).click();
  await nav.getByRole("button", { name: "Page 6" }).click();
  await expect(nav.locator("span > button")).toHaveText(["1", "5", "6", "7", "18"]);
  await expect(nav.locator("[aria-current=page]")).toHaveText("6");
  await expect(nav.locator("span > span")).toHaveCount(2);
  await expect(page.locator(".library-sheet summary small").first()).toHaveText("AA #101");
  await expect(page.locator(".library-tools")).toBeFocused();
  expect(await nav.locator("button").evaluateAll(all => new Set(all.map(el => Math.round(el.getBoundingClientRect().top))).size)).toBe(1);
  await nav.getByRole("button", { name: "Page 18" }).click();
  await expect(nav.getByRole("button", { name: "Next page" })).toBeDisabled();
  await page.getByRole("searchbox").fill("AA #109");
  await expect(page.locator(".library-sheet details")).toHaveCount(1);
  await expect(nav).toHaveCount(0);
});
