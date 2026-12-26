import { expect, test } from "@playwright/test";

test("calendar presets match usage buckets and export dates", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-12T04:00:00Z"));
  await page.goto("/analytics");
  await page.getByRole("button", { name: "Monthly", exact: true }).click();
  for (const [label, start, count] of [
    ["6 months", "2026-07-01", 6],
    ["24 months", "2025-01-01", 24],
    ["Weekly", "2026-06-15", 26],
  ] as const) {
    const pending = page.waitForResponse((r) =>
      r.url().includes("/analytics/usage?") && new URL(r.url()).searchParams.get("start") === start,
    );
    await page.getByRole("button", { name: label, exact: true }).click();
    const response = await pending;
    expect((await response.json()).buckets).toHaveLength(count);
    await expect(page.getByText(start + " → 2026-12-12")).toBeVisible();
    for (const name of ["CSV", "JSON"]) {
      await expect(page.getByRole("link", { name, exact: true })).toHaveAttribute("href", new RegExp("start=" + start + "&end=2026-12-12"));
    }
  }
});
