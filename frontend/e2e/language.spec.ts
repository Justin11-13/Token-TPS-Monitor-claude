import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test("language persists on the current route", async ({ page }) => {
  await mockApi(page);
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto("/settings");
  await page.getByRole("button", { name: "切换到简体中文" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
  await expect(page.locator("h1")).toHaveText("设置");
  await page.reload();
  await expect(page.locator("h1")).toHaveText("设置");
  for (const path of ["/", "/live", "/analytics", "/benchmark", "/speedtest", "/sessions"]) {
    await page.goto(path);
    await expect(page.locator("h1")).toContainText(/[一-龥]/);
    await expect(page.getByRole("button", { name: "Switch to English" })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByRole("button", { name: "Switch to English" }).click();
  await expect(page.locator("h1")).toHaveText("Sessions");
  expect(errors).toEqual([]);
});
