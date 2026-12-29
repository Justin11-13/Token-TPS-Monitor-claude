import { expect, test } from "@playwright/test";
import { mockApi, speedEvents, speedStatus } from "./fixtures";

test("returning to Speed Test reconnects to the running job and can stop it", async ({ page }) => {
  await mockApi(page);
  let active = false;
  let attempts = 0;
  let starts = 0;
  page.on("request", r => { if (r.method() === "POST" && r.url().endsWith("/speedtest/runs")) starts++; });
  await page.route("**/speedtest/status*", route => route.fulfill({ json: {
    ...speedStatus, active: active ? { run_id: "ongoing", provider: "codex", model: "qa-codex-large",
      effort: "high", trigger: "manual", status: "streaming", started_at: Date.now() / 1000, finished: false } : null,
  } }));
  await page.route("**/speedtest/runs/ongoing/events", route => route.fulfill({
    contentType: "text/event-stream", body: [...speedEvents.slice(0, 5), ...speedEvents.slice(2, 5)].map(e => "data: " + JSON.stringify(e) + "\n\n").join(""),
  }));
  await page.route("**/speedtest/runs/ongoing/cancel", route => ++attempts === 1
    ? route.fulfill({ status: 503, json: { detail: "Temporary failure" } })
    : route.fulfill({ json: { cancelled: true } }));
  await page.goto("/speedtest");
  await expect(page.getByRole("button", { name: "Run Codex test" })).toBeEnabled();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Settings");
  active = true;
  await page.getByRole("link", { name: "Speed Test", exact: true }).click();
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeEnabled();
  const lane = page.getByRole("region", { name: "Codex speed" });
  await expect(lane.locator(".g-gate-model")).toContainText("qa-codex-large");
  await expect(lane.getByRole("region", { name: "Streamed answer" })).toContainText("A glass");
  await expect(lane.locator(".g-answer-text p")).toHaveText("A glass surface bends li");
  await stop.click();
  await expect(lane.getByRole("alert")).toContainText("Temporary failure");
  await stop.click();
  await expect.poll(() => attempts).toBe(2);
  expect(starts).toBe(0);
});

test("resuming a waiting speed test preserves the request clock", async ({ page }) => {
  await mockApi(page);
  await page.route("**/speedtest/status*", route => route.fulfill({ json: {
    ...speedStatus, active: { run_id: "waiting", provider: "codex", model: "qa", effort: "high",
      status: "waiting", started_at: Date.now() / 1000 - 45, finished: false },
  } }));
  await page.route("**/speedtest/runs/waiting/events", route => route.fulfill({
    contentType: "text/event-stream", body: "data: " + JSON.stringify(speedEvents[0]) + "\n\n",
  }));
  await page.goto("/speedtest");
  const elapsed = page.locator(".g-course[data-provider=codex] .g-gate-value strong");
  await expect.poll(async () => Number(await elapsed.textContent())).toBeGreaterThan(40);
});

test("an unsuccessful stop request can be retried on the current quiz", async ({ page }) => {
  await mockApi(page);
  let stopped = false;
  await page.route("**/intelligence/status*", route => route.fulfill({ json: {
    running: !stopped, suite: "advanced", questions: [{ id: "q1", title: "Example", category: "Logic" }],
    run: { run_id: "quiz", provider: "codex", answers: [], activities: [], status: stopped ? "cancelled" : "running",
      error_category: stopped ? "cancelled" : null },
  } }));
  let attempts = 0;
  await page.route("**/intelligence/runs/quiz/cancel", route => {
    if (++attempts === 1) return route.fulfill({ status: 503, json: { detail: "Offline" } });
    stopped = true;
    return route.fulfill({ json: { cancelled: true } });
  });
  await page.goto("/intelligence");
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await stop.click();
  await expect(page.getByText("Could not stop the test. Try again.")).toBeVisible();
  await stop.click();
  await expect(page.getByText("Stopped. A stopped run is not scored.")).toBeVisible();
});

for (const view of ["speedtest", "intelligence"]) {
  test(view + " blocks obsolete model choices after a catalog refresh", async ({ page }) => {
    await mockApi(page);
    // Only accelerate polling once the previous portalled menu has fully closed.
    await page.clock.install();
    let models = [{ model: "qa-a", efforts: ["low", "high"] }];
    await page.route("**/codex/models", route => route.fulfill({ json: { items: models } }));
    await page.goto("/" + view + "?provider=codex");
    const model = page.getByRole("button", { name: /^Codex model/ });
    const effort = page.getByRole("button", { name: /^Codex effort/ });
    const run = page.getByRole("button", { name: view === "speedtest" ? "Run Codex test" : "Test Codex", exact: true });
    await model.click();
    await page.getByRole("menuitemradio", { name: "qa-a" }).click();
    await effort.click();
    await page.getByRole("menuitemradio", { name: "high", exact: true }).click();
    await expect(run).toBeEnabled();
    models = [{ model: "qa-a", efforts: ["low"] }];
    await expect(page.locator(".g-menu")).toHaveCount(0);
    await page.clock.fastForward(61000);
    await expect(run).toBeDisabled();
    await expect(page.getByText(/choose another effort/i)).toBeVisible();
    await effort.click();
    await page.getByRole("menuitemradio", { name: "low", exact: true }).click();
    await expect(run).toBeEnabled();
    models = [{ model: "qa-b", efforts: ["low"] }];
    await expect(page.locator(".g-menu")).toHaveCount(0);
    await page.clock.fastForward(61000);
    await expect(run).toBeDisabled();
    await expect(page.getByText(/choose another model/i)).toBeVisible();
    await model.click();
    await page.getByRole("menuitemradio", { name: "qa-b" }).click();
    await expect(run).toBeEnabled();
  });
}
