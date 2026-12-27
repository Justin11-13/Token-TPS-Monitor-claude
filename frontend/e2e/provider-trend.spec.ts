/// <reference lib="dom" />
import { expect, test } from "@playwright/test";

test("daily curves compare provider values without stacking", async ({ page }) => {
  await page.route("**/api/v1/overview*", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const bucket of data.trend.buckets) {
      bucket.groups = {
        codex: { processed_total: 204730000, output: 200 },
        claude: { processed_total: 266900000, output: 100 },
      };
    }
    await route.fulfill({ response, json: data });
  });
  await page.goto("/");
  const curves = page.getByRole("region", { name: "Token usage, last 14 days" }).locator(".g-plot:not(.g-reflection) .recharts-area-area");
  // Both series use the same zero baseline. Compare heights even when the axis rescales.
  const ratio = () => curves.evaluateAll((paths) => {
    const baseline = Math.max(...paths.map((path) => {
      const box = (path as SVGGraphicsElement).getBBox();
      return box.y + box.height;
    }));
    const heights = paths.map((path) => {
      const area = path as SVGGraphicsElement;
      const box = area.getBBox();
      return baseline - box.y;
    });
    return heights[1] / heights[0];
  });
  await expect(curves).toHaveCount(2);
  await expect.poll(ratio).toBeCloseTo(266.9 / 204.73, 2);
  await page.getByRole("button", { name: "Output", exact: true }).click();
  await expect.poll(ratio).toBeCloseTo(0.5, 2);
});
