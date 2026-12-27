/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

const board = (page: Page) => page.getByRole("list", { name: "Intelligence ranking" });
const row = (page: Page, model: string) => board(page).getByRole("button", { name: model });

async function open(page: Page, query = "") {
  await page.goto(`/benchmark${query}`);
  await page.getByRole("group", { name: "Metric", exact: true }).getByRole("button", { name: "Intelligence Test" }).click();
  await expect(board(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => { await mockApi(page); });

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: the intelligence ranking and its details fit the window`, async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.addInitScript((value) => localStorage.setItem("aium.theme", value), theme);
    await open(page);
    await expect(board(page).getByRole("listitem")).toHaveCount(4);
    // Speed settings do nothing to a score, so they are not offered.
    await expect(page.getByRole("group", { name: "Group by" })).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Data quality" })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("intelligence.png"), fullPage: true });
    await row(page, "qa-claude-standard").click();
    await expect(board(page).getByRole("region", { name: "Questions" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    const cut = await page.locator(".g-speed-row, .g-iq-details li, .g-quiz-setup").evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
    expect(cut).toEqual([]);
    await page.waitForTimeout(600);
    await page.screenshot({ path: testInfo.outputPath("intelligence-details.png"), fullPage: true });
    expect(errors).toEqual([]);
  });
}

test("each model says whether it dropped, and the details show where", async ({ page }) => {
  await open(page);
  await expect(row(page, "qa-codex-large")).toContainText("No drop found");
  await expect(row(page, "qa-claude-large")).toContainText("2 more runs until it can be checked");
  await expect(row(page, "qa-codex-mini")).toContainText("Possible drop");
  const dropped = row(page, "qa-claude-standard");
  await expect(dropped).toContainText("Likely drop");
  await dropped.focus();
  await page.keyboard.press("Enter");
  await expect(dropped).toHaveAttribute("aria-expanded", "true");
  const details = board(page).locator("li[data-open=true]");
  await expect(details).toContainText("0.04%");
  await expect(details).toContainText("61% less");
  await expect(details.locator(".g-iq-questions li[data-lost=true]")).toHaveCount(6);
});

test("a test runs question by question and can use the chosen effort", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: /^Codex effort to test/ }).click();
  await page.getByRole("menuitemradio", { name: "high", exact: true }).click();
  const sent = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/intelligence/runs"));
  await page.getByRole("button", { name: "Test Codex" }).click();
  expect((await sent).postDataJSON()).toEqual({ provider: "codex", model: null, effort: "high" });
  await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
  const questions = page.getByRole("list", { name: "Questions of this run" });
  await expect(questions.getByRole("listitem")).toHaveCount(12);
  await expect(page.getByRole("status").filter({ hasText: "11 of 12 correct" })).toBeVisible();
  await expect(questions.locator("[data-outcome=wrong]")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Test Codex" })).toBeEnabled();
});

test("a running test can be stopped and is not scored", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Test Codex" }).click();
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("Stopped. A stopped run is not scored.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Test Codex" })).toBeEnabled();
});

test("a provider that is not signed in offers the sign-in instead", async ({ page }) => {
  await open(page, "?provider=claude");
  await expect(board(page).getByRole("listitem")).toHaveCount(2);
  await page.getByRole("button", { name: "Sign in to Claude" }).click();
  await expect(page.getByRole("button", { name: "Waiting for sign-in" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Test Claude" })).toBeEnabled({ timeout: 10_000 });
});

test("without a test the ranking says how to start one", async ({ page }) => {
  await page.route(/\/api\/v1\/intelligence(\?|$)/, (route) => route.fulfill({ json: { suite_version: 1, min_baseline_runs: 2, rows: [] } }));
  await page.goto("/benchmark");
  await page.getByRole("button", { name: "Intelligence Test" }).click();
  await expect(page.getByText("After 3 runs of the same model and effort", { exact: false })).toBeVisible();
});

test("the page asks for one restart when the running backend is older", async ({ page }) => {
  await page.route("**/api/v1/intelligence**", (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  await page.goto("/benchmark");
  await page.getByRole("button", { name: "Intelligence Test" }).click();
  await expect(page.getByText("Restart the backend to use the Intelligence Test")).toBeVisible();
});
