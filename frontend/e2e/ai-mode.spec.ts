import { expect, test } from "@playwright/test";
import { mockApi } from "./fixtures";

test("AI preference survives navigation and scopes cards and speed history", async ({ page }) => {
  await mockApi(page);
  const mode = page.getByRole("group", { name: "AI", exact: true });
  for (const [selected, hidden] of [["Codex", "Claude"], ["Claude", "Codex"]]) {
    await page.goto("/settings?provider=" + hidden.toLowerCase() + "&model=old");
    await mode.getByRole("button", { name: selected }).click();
    await expect(mode.getByRole("button", { name: selected })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".g-logins")).toContainText(selected);
    await expect(page.locator(".g-logins")).not.toContainText(hidden);
    await expect(page.locator("#sources")).not.toContainText(hidden);
    await page.goto("/quota-history/" + hidden.toLowerCase() + "/300/other");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator(".dash-quotas")).toContainText(selected);
    await expect(page.locator("body")).not.toContainText(hidden);
    await page.goto("/speedtest");
    await expect(page.locator(".g-race")).toContainText(selected);
    await expect(page.locator(".g-race > *")).toHaveCount(1);
    await expect(page.locator("body")).not.toContainText(hidden);
    await expect(page.locator("button[aria-label^='Show " + hidden + " test']")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.goto("/settings");
  await mode.getByRole("button", { name: "Both" }).click();
  await page.reload();
  await expect(page.locator(".g-logins > *")).toHaveCount(2);
  await expect(page.locator(".g-bar")).toContainText("Claude");
  await expect(page.locator(".g-bar")).toContainText("Codex");
});
