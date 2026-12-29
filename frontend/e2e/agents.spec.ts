import { expect, test } from "@playwright/test";
import { checkScrollbars } from "./scrollbars";
import { mockApi, agg } from "./fixtures";

test("agent drilldown, flow and alerts", async ({ page }) => {
  await mockApi(page);
  const tokens = agg(400000);
  const start = Date.now() / 1000 - 1800;
  const turn = {
    id: "qa-turn",
    start,
    end: null,
    status: "running",
    seconds: null,
    last: start,
    models: ["qa-model"],
    tokens,
    retries: false,
  };
  const agent = {
    key: "qa-agent",
    role: "Worker",
    project: "qa-project",
    root: "qa-agent",
    provider: "codex",
    tokens,
    turns: [turn],
  };
  await page.route("**/analytics/agents**", (r) =>
    r.fulfill({
      json: {
        agents: [agent],
        count: 1,
        share: 0,
        peak: 1,
        roles: [{ role: "Worker", tokens, seconds: 10 }],
        groups: [],
        total: tokens,
        flows: [{ key: "qa-agent", amount: 400000, parts: [100000, 200000, 0, 100000, 0], model: "qa-model" }],
      },
    }),
  );
  await page.goto("/");
  await expect(page.getByText("58% remaining", { exact: true })).toBeVisible();
  await expect(page.locator(".ag-budget")).toContainText("580K");
  await expect(page.locator(".ag-budget")).toContainText("12m 30s");
  await page.goto("/analytics");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Agent Insights").click();
  await button("Roles").click();
  await button("Worker").click();
  await page.getByRole("button", { name: /Worker · qa-project/ }).click();
  await expect(page.getByText(/State transitions/)).toBeVisible();
  await checkScrollbars(page);
  await expect(page.locator(".ag-machine:visible, .at-steps:visible")).toHaveCount(1);
  await button("Token Flow").click();
  await button("Models").click();
  await button("qa-model").click();
  await expect(page.locator(".af-total")).toContainText("400,000");
  await button("Agents").click();
  await button("Worker").click();
  await button("Token types").click();
  await button("Fresh input").click();
  await expect(button("Clear")).toBeVisible();
  await checkScrollbars(page);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
    .toBeLessThanOrEqual(1);
  await page.goto("/live");
  await expect(button("Activity alerts · 1 turns")).toBeVisible();
  await expect(page.locator(".at-event")).toContainText("qa-project");
  await button("Compare timing").click();
  await expect(page.locator(".at-range")).toBeVisible();
  await checkScrollbars(page);
  await page.locator(".at-event").click();
  await expect(page.getByText(/State transitions/)).toBeVisible();
  await checkScrollbars(page);
  await page.getByRole("searchbox", { name: "Find project, agent or model" }).fill("none");
  await expect(page.getByText(/No matching turns/)).toBeVisible();
  await page.goto("/settings");
  await page.getByLabel("Quiet minutes").fill("12");
  await page.reload();
  await expect(page.getByLabel("Quiet minutes")).toHaveValue("12");
});
