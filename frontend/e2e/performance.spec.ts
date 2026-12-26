/// <reference lib="dom" />
import { expect, test } from "@playwright/test";

// Exercise a slow refresh after data is visible: this was repeatedly cancelled by revision bursts.
test("revision bursts finish a slow page refresh before starting one catch-up request", async ({ page }) => {
  let revision = 1;
  let emit: (() => void) | undefined;
  await page.routeWebSocket("**/api/v1/events", (socket) => {
    socket.send(JSON.stringify({ type: "hello", revision, instance_id: "performance-fixture" }));
    emit = () => socket.send(JSON.stringify({ type: "update", revision: ++revision }));
  });
  let reads = 0;
  let settingsReads = 0;
  let release: (() => void) | undefined;
  page.on("request", (request) => { if (request.url().includes("/api/v1/settings")) settingsReads++; });
  await page.route("**/api/v1/overview*", async (route) => {
    const response = await route.fetch();
    reads++;
    if (reads === 2) await new Promise<void>((resolve) => { release = resolve; });
    await route.fulfill({ response });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect.poll(() => emit !== undefined).toBe(true);
  const originalSettingsReads = settingsReads;
  for (let i = 0; i < 20; i++) emit!();
  await expect.poll(() => reads).toBe(2);
  for (let i = 0; i < 20; i++) emit!();
  await page.waitForTimeout(2800);
  expect(reads).toBe(2);
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  release!();
  await expect.poll(() => reads, { timeout: 6000 }).toBe(3);
  expect(settingsReads).toBe(originalSettingsReads);
});

test("returning to a recently visited page reuses its cached data", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  let repeatedReads = 0;
  await page.route("**/api/v1/overview*", async (route) => {
    repeatedReads++;
    await route.continue();
  });
  const nav = page.getByRole("navigation", { name: "Main navigation" });
  await nav.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  await nav.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect(page.getByText("Loading overview", { exact: true })).toBeHidden();
  expect(repeatedReads).toBe(0);
});

test("a cached snapshot triggers a follow-up refresh even without another revision event", async ({ page }) => {
  await page.routeWebSocket("**/api/v1/events", (socket) => {
    socket.send(JSON.stringify({ type: "hello", revision: 1, instance_id: "stale-fixture" }));
  });
  let reads = 0;
  await page.route("**/api/v1/overview*", async (route) => {
    const response = await route.fetch();
    reads++;
    await route.fulfill({ response, headers: { ...response.headers(), "X-AIUM-Stale": reads === 1 ? "1" : "0" } });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
  await expect.poll(() => reads, { timeout: 8000 }).toBe(2);
  await expect(page.getByText("Loading overview", { exact: true })).toBeHidden();
});
