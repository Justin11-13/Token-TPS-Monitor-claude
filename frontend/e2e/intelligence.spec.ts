/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

const board = (page: Page) => page.getByRole("list", { name: "Intelligence ranking" });
const row = (page: Page, model: string) => board(page).getByRole("button", { name: model });

async function open(page: Page, query = "") {
  await page.goto(`/benchmark${query}`);
  await page.getByRole("link", { name: "Intelligence Test" }).click();
  await expect(board(page)).toBeVisible();
  await expect(page.locator("h2").filter({ hasText: /^(Test a model|Intelligence ranking)$/ })).toHaveText([
    "Test a model", "Intelligence ranking",
  ]);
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

test("the idle desk has no preview controls and makes no model request", async ({ page }, testInfo) => {
  let posts = 0;
  page.on("request", (r) => { if (r.method() === "POST") posts++; });
  await page.addInitScript(() => localStorage.setItem("aium.theme", "dark"));
  await open(page);
  const scene = page.locator(".quiz-scene");
  await expect(scene).toContainText("Ready to solve");
  await expect(scene.getByRole("button")).toHaveCount(0);
  await scene.screenshot({ path: testInfo.outputPath("quiz-ready.png") });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  expect(posts).toBe(0);
});

test("a reduced-motion test has a still illustration", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await open(page);
  await page.getByRole("button", { name: "Test Codex" }).click();
  await expect(page.locator(".desk-task")).toHaveCSS("animation-name", "none");
  await expect(page.locator(".quiz-scene button")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Current puzzle" })).toContainText("missing value");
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
  await expect(page.getByRole("region", { name: "Current puzzle" })).toContainText("missing value");
  await expect(page.locator(".quiz-scene button")).toHaveCount(0);
  await expect(page.locator(".desk-task")).toHaveCSS("animation-name", "desk-arrive");
  await expect(page.locator(".desk-task")).toHaveCSS("animation-play-state", "running");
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
  await page.getByRole("link", { name: "Intelligence Test" }).click();
  await expect(page.getByText("After 3 runs of the same model and effort", { exact: false })).toBeVisible();
});

test("the page asks for one restart when the running backend is older", async ({ page }) => {
  await page.route("**/api/v1/intelligence**", (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  await page.goto("/benchmark");
  await page.getByRole("link", { name: "Intelligence Test" }).click();
  await expect(page.getByText("Restart the backend to use the Intelligence Test")).toBeVisible();
});

test("eight gestures follow the current puzzle", async ({ page }, testInfo) => {
  const actions = ["tap", "slide", "weigh", "type", "front", "roll", "trace", "pack"];
  const questions = ["Calculation", "Counting", "Logic", "Code tracing", "State tracking", "State tracking", "Planning", "Planning"]
    .map((category, i) => ({ category, id: i === 5 ? "rolling-die" : i === 7 ? "best-load" : String(i), title: category }));
  let i = 0;
  await page.route("**/intelligence/status", route => route.fulfill({ json: {
    running: true, questions, suite_version: 1, run: { provider: "codex", status: "running", run_id: "qa",
      answers: questions.slice(0, i).map(q => ({ question_id: q.id, outcome: "correct" })),
      activity: { question_id: questions[i].id, phase: "reasoning", elapsed_ms: 1800, body: "Example puzzle" } },
  } }));
  await open(page);
  for (const action of actions) {
    const moving = page.locator(".desk-" + action).first();
    await expect(moving).toHaveCSS("animation-name", "desk-" + action);
    await page.locator(".quiz-desk").screenshot({ path: testInfo.outputPath(action + ".png") });
    if (i < actions.length - 1) i++;
  }
});

test("parallel puzzles keep their own numbers and gestures after an out-of-order reply", async ({ page }, testInfo) => {
  const questions = ["Calculation", "Counting", "Logic", "Planning", "Code tracing"]
    .map((category, i) => ({ id: String(i), category, title: category }));
  let advanced = false;
  await page.route("**/intelligence/status", route => {
    const activities = ["2", advanced ? "4" : "3"].map(question_id => ({
      question_id, phase: "reasoning", elapsed_ms: 1700, body: "Synthetic puzzle " + question_id,
    }));
    return route.fulfill({ json: { running: true, questions, suite_version: 1,
      run: { provider: "codex", status: "running", run_id: "qa", activities, activity: activities[0],
        answers: (advanced ? ["0", "1", "3"] : ["0", "1"]).map(question_id => ({ question_id, outcome: "correct" })) },
    } });
  });
  await open(page);
  const desks = page.locator(".quiz-scene");
  await expect(desks).toHaveCount(2);
  await expect(page.locator(".g-quiz [data-outcome=asking]")).toHaveCount(2);
  await expect(desks.last()).toHaveAttribute("data-action", "route");
  advanced = true;
  await expect(desks.last()).toHaveAttribute("data-action", "type");
  await expect(desks.last()).toContainText("Question 5 / 5");
  await expect(desks.first()).toContainText("Question 3 / 5");
  await expect(desks.first()).toHaveAttribute("data-action", "weigh");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.waitForTimeout(550);
  await page.locator(".quiz-desks").screenshot({ path: testInfo.outputPath("parallel.png") });
});

const domains = ["Science", "Software", "Finance", "Health", "Humanities", "Law"];
const aaItems = domains.flatMap((category, i) => [0,1].map(j => ({
  id: "aa-" + (i * 2 + j + 1), title: category + " example", category,
})));

test("four fixed suites default to Advanced and send the selected size", async ({ page }) => {
  await page.route("**/intelligence/status*", route => {
    const suite = new URL(route.request().url()).searchParams.get("suite") ?? "advanced";
    const sizes: Record<string, number> = { standard: 24, advanced: 60, professional: 120, full: 300 };
    const questions = Array.from({ length: sizes[suite] }, (_, i) => ({ ...aaItems[i % 12], id: "aa-" + i }));
    return route.fulfill({ json: { running: false, run: null, suite, questions } });
  });
  await open(page);
  await expect(page.getByRole("button", { name: "Advanced · 60" })).toHaveAttribute("aria-pressed", "true");
  for (const [name, size] of [["Advanced", 60], ["Standard", 24], ["Professional", 120], ["Full", 300]] as const) {
    await page.getByRole("button", { name: name + " · " + size }).click();
    await expect(page.locator(".quiz-caption")).toContainText(size + " questions");
    await expect(page.locator(".quiz-selector")).toContainText((100 / size).toFixed(2) + "%");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  }
  const post = page.waitForRequest(r => r.method() === "POST" && r.url().includes("/intelligence/runs"));
  await page.getByRole("button", { name: "Test Codex" }).click();
  expect(new URL((await post).url()).searchParams.get("suite")).toBe("full");
});

test("returning from Settings resumes a full run and allows cancellation", async ({ page }) => {
  let phase = "idle";
  const run = () => ({ run_id: "resume", provider: "codex", status: phase, answers: [], activities: [],
    error_category: phase === "cancelled" ? "cancelled" : null, error_message: null });
  await page.route("**/intelligence/status*", route => {
    const full = phase === "running" || new URL(route.request().url()).searchParams.get("suite") === "full";
    const questions = Array.from({ length: full ? 300 : 60 }, (_, i) => ({ ...aaItems[i % 12], id: "aa-" + (i + 1) }));
    return route.fulfill({ json: { questions, suite: full ? "full" : "advanced", running: phase === "running",
      run: phase === "idle" ? null : run() } });
  });
  await page.route("**/intelligence/runs?suite=full", route => {
    phase = "running";
    return route.fulfill({ json: run() });
  });
  await page.route("**/intelligence/runs/resume/cancel", route => {
    phase = "cancelled";
    return route.fulfill({ json: { cancelled: true } });
  });
  await open(page);
  const full = page.getByRole("button", { name: /^Full .*300$/ });
  await full.click();
  await expect(page.locator(".quiz-caption")).toContainText("300 questions");
  await page.getByRole("button", { name: "Test Codex" }).click();
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeEnabled();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("Settings");
  await page.getByRole("link", { name: "Intelligence Test" }).click();
  await expect(stop).toBeEnabled();
  await expect(full).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".g-quiz li")).toHaveCount(300);
  await stop.click();
  await expect(page.getByText("Stopped. A stopped run is not scored.")).toBeVisible();
  await expect(full).toHaveAttribute("aria-pressed", "true");
});

test("library finds displayed AA IDs and resets pagination", async ({ page }) => {
  await page.route("**/api/v1/library", route => route.fulfill({ json: Array.from({ length: 120 }, (_, i) =>
    ({ ...aaItems[i % 12], id: "aa-" + (i + 1), body: "Example", suites: ["full"] })) }));
  await page.goto("/library");
  await page.locator(".library-pages").getByText("3", { exact: true }).click();
  for (const term of ["AA #109", "aa-109", "AA109", "AA #1"]) {
    await page.getByRole("searchbox").fill(term);
    await expect(page.locator(".library-sheet details")).toHaveCount(1);
    await expect(page.locator(".library-sheet summary small")).toHaveText("AA #" + term.match(/\d+$/)![0]);
    await expect(page.locator(".library-pages")).toHaveCount(0);
  }
});

test("Full displays 300 slots and tracks the final question", async ({ page }) => {
  const questions = Array.from({ length: 300 }, (_, i) => ({ ...aaItems[i % 12], id: "aa-" + (i + 1) }));
  await page.route("**/intelligence/status*", route => route.fulfill({ json: {
    suite: "full", running: true, questions, run: { run_id: "full", provider: "codex", status: "running",
      answers: questions.slice(0, 299).map(q => ({ question_id: q.id, outcome: "correct" })),
      activities: [{ question_id: "aa-300", phase: "waiting", body: "Example question", elapsed_ms: 500 }],
    },
  } }));
  await open(page);
  await expect(page.locator(".g-quiz li")).toHaveCount(300);
  await expect(page.locator(".quiz-caption")).toContainText("300 / 300");
  await expect(page.getByRole("button", { name: "Full · 300" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.locator(".g-quiz ol").evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy();
});

test("AA robots follow their domains through all 24 slots", async ({ page }, testInfo) => {
  const actions = ["orbit", "build", "coins", "pulse", "read-page", "judge"];
  const questions = [...aaItems.map((q, i) => ({ ...q, id: "r" + i, category: "Logic" })), ...aaItems];
  let index = 12;
  await page.route("**/intelligence/status*", route => route.fulfill({ json: {
    suite: "standard", running: true, questions, run: { run_id: "aa", provider: "codex", status: "running",
      answers: questions.slice(0, index).map(q => ({ question_id: q.id, outcome: "correct" })),
      activities: [{ question_id: questions[index].id, phase: "reasoning", body: "Example question", elapsed_ms: 1600 }],
    },
  } }));
  await page.addInitScript(() => localStorage.setItem("aium.theme", "dark"));
  await open(page);
  await expect(page.locator(".g-quiz li")).toHaveCount(24);
  for (const [i, action] of actions.entries()) {
    index = i * 2 + 12;
    const prop = page.locator(".desk-" + action).first();
    await expect(prop).toHaveCSS("animation-name", "desk-" + action);
    await expect(page.locator(".quiz-caption")).toContainText(domains[i]);
    await expect(page.locator(".quiz-caption")).toContainText("AA #");
    await page.waitForTimeout(400);
    await page.locator(".quiz-desk").screenshot({ path: testInfo.outputPath(action + ".png") });
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".desk-judge")).toHaveCSS("animation-name", "none");
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
