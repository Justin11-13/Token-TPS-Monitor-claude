import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await mockApi(page);
});

test("glass follows the pointer and stops when reduced motion is enabled mid-press", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const nav = page.locator(".g-nav");
  const item = nav.locator(".g-nav-item").last();
  await item.hover();
  await expect.poll(() => nav.evaluate(el => parseFloat(el.style.getPropertyValue("--tilt-y")))).toBeGreaterThan(0);
  const highlight = () => nav.locator(".g-pane").evaluate(el => el.style.getPropertyValue("--mx"));
  await expect.poll(highlight).not.toBe("");
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--mx"))).toBe("");
  await page.mouse.down();
  await expect(item.locator(".g-ripple")).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(item.locator(".g-ripple")).toHaveCount(0);
  await expect(item).toHaveCSS("transform", "none");
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await item.hover();
  await expect(nav.locator(".g-pane")).toHaveCSS("transform", "none");
  await expect(nav.locator(".g-nav-items")).toHaveCSS("translate", "none");
  await expect(item.locator("svg")).toHaveCSS("transform", "none");
  await expect(item.locator("span")).toHaveCSS("transform", "none");
  expect(await highlight()).toBe("");
});

for (const path of ["/library", "/intelligence"]) {
  test(path + " source link responds to a press without opening the external site", async ({ page }) => {
    await page.route("**/api/v1/library*", route => route.fulfill({ json: [] }));
    await page.goto(path);
    const link = page.locator("a.g-link").filter({ hasText: "AA-Omniscience" }).first();
    await link.hover();
    await page.mouse.down();
    await expect(link.locator(".g-ripple")).toHaveCount(1);
    await expect(link).toHaveCSS("transform", "matrix(0.84, 0, 0, 0.91, 0, 0)");
    await page.mouse.move(0, 0);
    await page.mouse.up();
    await expect(link.locator(".g-ripple")).toHaveCount(0);
  });
}

test("rapid navigation settles on the last destination", async ({ page }) => {
  await page.goto("/");
  const nav = page.locator(".g-nav");
  await nav.locator("a").first().waitFor();
  await nav.evaluate(async el => {
    for (const name of ["Settings", "Overview", "Sessions", "Settings"]) {
      el.querySelector<HTMLElement>(`a[aria-label="${name}"]`)!.click();
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  await expect.poll(() => nav.evaluate(el => {
    const item = el.querySelector('[aria-current="page"]')!.getBoundingClientRect();
    const lens = el.querySelector(".g-lens")!.getBoundingClientRect();
    return Math.max(Math.abs(item.left - lens.left), Math.abs(item.right - lens.right));
  })).toBeLessThan(2);
});
