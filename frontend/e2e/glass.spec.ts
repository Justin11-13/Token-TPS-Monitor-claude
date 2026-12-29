/// <reference lib="dom" />
import { checkNavigation } from "./navigation-links";
import { checkScrollbars } from "./scrollbars";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockApi, speedEvents, speedStatus } from "./fixtures";
import type { CliLogin, CliLogins } from "../src/lib/types";

const pages = [
  ["/", "Overview"],
  ["/live", "Live Monitor"],
  ["/analytics", "Token Analytics"],
  ["/benchmark", "Model Benchmark"],
  ["/speedtest", "Speed Test"],
  ["/intelligence", "Intelligence Test"],
  ["/sessions", "Sessions"],
  ["/settings", "Settings"],
] as const;

const ui = (page: Page) => page.locator("html");
const nav = (page: Page) => page.getByRole("navigation", { name: "Main navigation" });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true, level: 1 });

/** Counts every CSS transition, CSS animation and scripted animation that starts. */
async function countMotion(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { motion: number };
    w.motion = 0;
    for (const type of ["transitionrun", "animationstart"]) document.addEventListener(type, () => { w.motion++; }, true);
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      w.motion++;
      return animate.apply(this, args);
    };
  });
}
const motion = (page: Page) => page.evaluate(() => (window as unknown as { motion: number }).motion);

/** Resolves once nothing new has started for a moment, so later starts belong to the next action. */
async function calm(page: Page) {
  let last = -1;
  await expect.poll(async () => {
    const now = await motion(page);
    const same = now === last;
    last = now;
    return same;
  }, { intervals: [250] }).toBe(true);
}

test.beforeEach(async ({ page }) => { await mockApi(page); });

for (const theme of ["light", "dark"] as const) {
  for (const [path, title] of pages) {
    test(`${theme}: ${title} fits the window, ends with its content and reports no errors`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      await page.addInitScript((value) => window.localStorage.setItem("aium.theme", value), theme);
      await page.goto(path);
      await expect(heading(page, title)).toBeVisible();
      await expect(ui(page)).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark)/);
      await expect(page.locator(".g-loading")).toHaveCount(0);
      await checkScrollbars(page);
      await expect(page.getByText("Could not load data:", { exact: false })).toHaveCount(0);
      await checkNavigation(nav(page));
      const current = nav(page).getByRole("link", { name: title, exact: true });
      await expect(current).toHaveAttribute("aria-current", "page");
      for (const link of await nav(page).getByRole("link").all()) await expect(link).toBeInViewport({ ratio: 1 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
      // Hidden text in a scrolling list, or the unused digits of a number, can lengthen the page unseen.
      await expect.poll(() => page.evaluate(() => {
        const column = document.querySelector(".g-column")!.getBoundingClientRect();
        return Math.round(document.documentElement.scrollHeight - column.bottom - window.scrollY);
      })).toBeLessThanOrEqual(1);
      // The pages run across the window: beside the tools on a wide one, along the bottom edge on a narrow one.
      const bar = (await page.getByRole("banner", { name: "Application header" }).boundingBox())!;
      const pagesRow = (await nav(page).boundingBox())!;
      expect(pagesRow.width).toBeGreaterThan(pagesRow.height * 4);
      if (page.viewportSize()!.width > 1100) {
        expect(pagesRow.y).toBe(bar.y);
        expect(pagesRow.x + pagesRow.width).toBeLessThan(bar.x);
      } else {
        expect(pagesRow.y).toBeGreaterThan(page.viewportSize()!.height / 2);
      }
      // At the top of a page the floating bar must not cover the title.
      const title1 = await heading(page, title).evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const box = range.getBoundingClientRect();
        return box.top;
      });
      expect(title1).toBeGreaterThanOrEqual(bar.y + bar.height);
      expect(errors).toEqual([]);
    });
  }
}

test("settings shortcuts focus their section below the toolbar", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/settings");
  for (const id of ["setup", "sources", "exports"]) {
    await page.locator(`.g-settings-jumps [aria-controls="${id}"]`).click();
    const target = page.locator("#" + id);
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport();
    expect(await target.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
      await page.locator(".g-bar").evaluate(el => el.getBoundingClientRect().bottom - 1),
    );
  }
});

test("glass really refracts: each pane uses a lens built for its own size", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".g-plate .g-pane").first()).toBeVisible();
  const read = () => page.locator(".g-pane").evaluateAll((panes) => panes.map((pane) => {
    const style = getComputedStyle(pane);
    const clearLens = !style.backdropFilter.includes("blur(") && style.backdropFilter.includes("saturate(");
    const id = /url\("?#(g-lens-\d+)"?\)/.exec(style.backdropFilter)?.[1];
    const lens = id ? document.getElementById(id) : null;
    const image = lens?.querySelector("feImage");
    return {
      bends: clearLens && lens?.querySelector("feDisplacementMap") != null && (image?.getAttribute("href") ?? "").startsWith("data:image/png"),
      fits: Math.abs(Number(image?.getAttribute("width")) - (pane as HTMLElement).offsetWidth) <= 1,
    };
  }));
  await expect.poll(async () => {
    const panes = await read();
    return panes.length >= 6 && panes.every((pane) => pane.bends && pane.fits);
  }).toBe(true);
});

test("the navigation drop stretches between items instead of jumping", async ({ page }) => {
  await page.goto("/");
  await expect(heading(page, "Overview")).toBeVisible();
  // Each edge of the drop travels on its own; the edge in front has to arrive first.
  await nav(page).locator(".g-lens").evaluate((lens) => {
    const w = window as unknown as { edges: Record<string, number> };
    w.edges = {};
    lens.addEventListener("transitionend", (event) => { w.edges[(event as TransitionEvent).propertyName] = (event as TransitionEvent).elapsedTime; });
  });
  await nav(page).getByRole("link", { name: "Settings" }).click();
  const edges = () => page.evaluate(() => (window as unknown as { edges: Record<string, number> }).edges);
  await expect.poll(async () => Object.keys(await edges()), { timeout: 10_000 }).toEqual(expect.arrayContaining(["left", "right"]));
  const times = await edges();
  expect(times.right).toBeGreaterThan(0.2);
  expect(times.left).toBeGreaterThan(times.right);
  await expect(nav(page).getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
});

test("turning a page never makes the window scroll sideways", async ({ page }) => {
  await page.goto("/");
  await expect(heading(page, "Overview")).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { widest: number };
    w.widest = 0;
    const watch = () => {
      w.widest = Math.max(w.widest, document.documentElement.scrollWidth - document.documentElement.clientWidth);
      requestAnimationFrame(watch);
    };
    watch();
  });
  for (const name of ["Settings", "Speed Test", "Overview"]) {
    await nav(page).getByRole("link", { name, exact: true }).click();
    await expect(heading(page, name)).toBeVisible();
    await page.waitForTimeout(700);
  }
  expect(await page.evaluate(() => (window as unknown as { widest: number }).widest)).toBeLessThanOrEqual(1);
});

test("a long list scrolls under a bar that takes no width, grows near the pointer and can be dragged", async ({ page }) => {
  await page.goto("/live");
  const list = page.getByRole("region", { name: "Recently completed turns" });
  await list.scrollIntoViewIfNeeded();
  expect(await list.evaluate((el) => (el as HTMLElement).offsetWidth - el.clientWidth)).toBe(0);
  const thumb = page.locator(".g-turns .g-scroll-thumb");
  const width = () => thumb.evaluate((el) => parseFloat(getComputedStyle(el, "::before").width));
  await expect(thumb).toBeVisible();
  const rest = await width();
  // A bar that is hidden behind the floating navigation could not be reached.
  await thumb.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = (await thumb.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await expect.poll(width).toBeGreaterThan(rest);
  await page.mouse.down();
  await page.mouse.move(x, y + 60, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(20);
  // The keyboard scrolls the same list.
  await list.focus();
  await page.keyboard.press("Home");
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
});

test("the row highlight stays on a row while the table scrolls under a resting pointer", async ({ page }) => {
  await page.goto("/live");
  const table = page.getByRole("region", { name: "Latest responses" });
  await table.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await table.locator("tbody tr").nth(3).hover();
  await expect(table.locator(".g-row-light")).toHaveAttribute("data-on", "true");
  await page.waitForTimeout(500);
  await table.evaluate((el) => {
    const w = window as unknown as { off: number };
    const light = el.querySelector(".g-row-light")!;
    w.off = 0;
    const watch = () => {
      const top = light.getBoundingClientRect().top;
      w.off = Math.max(w.off, Math.min(...Array.from(el.querySelectorAll("tbody tr"), (row) => Math.abs(row.getBoundingClientRect().top - top))));
      requestAnimationFrame(watch);
    };
    watch();
  });
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, 30);
    await page.waitForTimeout(80);
  }
  await expect.poll(() => table.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  expect(await page.evaluate(() => (window as unknown as { off: number }).off)).toBeLessThan(2);
});

// Live Monitor has no controls of its own; the navigation and header are covered on the Overview.
const motionScopes = [
  ...pages.filter(([path]) => path !== "/live").map(([path, title]) => ({ path, title, selector: "#main-content" })),
  { path: "/", title: "Overview", selector: ".g-top" },
];
for (const { path, title, selector } of motionScopes) {
  test(`every kind of control on ${title}${selector === ".g-top" ? " header" : ""} moves on hover and on press`, async ({ page }) => {
    test.setTimeout(60_000);
    await countMotion(page);
    await page.goto(path);
    await expect(heading(page, title)).toBeVisible();
    await expect(page.locator(".g-loading")).toHaveCount(0);
    await checkScrollbars(page);
    await calm(page);
    const scope = page.locator(selector);
    const kinds = new Map<string, Locator>();
    for (const control of await scope.locator("button:enabled, a[href]:not(.g-skip), [role=switch]:enabled, input:enabled").all()) {
      if (!await control.isVisible()) continue;
      const kind = await control.evaluate((el) => `${el.tagName} ${el.className} in ${el.parentElement?.className}, ${el.getAttribute("aria-pressed") ?? el.getAttribute("data-state") ?? ""}`);
      if (!kinds.has(kind)) kinds.set(kind, control);
    }
    const still: string[] = [];
    const moves = (before: number) => expect.poll(() => motion(page), { timeout: 1500, intervals: [30] }).toBeGreaterThan(before).then(() => true, () => false);
    for (const [kind, control] of kinds) {
      await control.scrollIntoViewIfNeeded();
      await page.mouse.move(1, 1);
      await calm(page);
      const atRest = await motion(page);
      await control.hover();
      if (!await moves(atRest)) still.push(`hover: ${kind}`);
      await calm(page);
      const hovered = await motion(page);
      await page.mouse.down();
      if (!await moves(hovered)) still.push(`press: ${kind}`);
      // Released elsewhere: a press without a click, so the page stays as it is.
      await page.mouse.move(1, 1);
      await page.mouse.up();
      await page.keyboard.press("Escape");
    }
    expect(kinds.size).toBeGreaterThan(3);
    expect(still).toEqual([]);
  });
}

test("reduced motion keeps every state change but drops the movement", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await nav(page).getByRole("link", { name: "Settings" }).click();
  await expect(heading(page, "Settings")).toBeVisible();
  await expect(ui(page)).toHaveClass(/dark/);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await expect(ui(page)).not.toHaveClass(/dark/);
  const longest = await page.evaluate(() => Math.max(0, ...document.getAnimations().map((a) => Number(a.effect?.getComputedTiming().activeDuration ?? 0))));
  expect(longest).toBeLessThanOrEqual(1);
  await expect(page.locator(".g-ripple")).toHaveCount(0);
});

test("filters work from the keyboard and focus returns to the button", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Filters", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const model = page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: /^Model:/ });
  await model.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitemradio", { name: "All models" })).toBeVisible();
  await checkScrollbars(page);
  await page.keyboard.type("qa-claude-s");
  await expect(page.getByRole("menuitemradio", { name: /^qa-claude-s/ }).first()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/model=qa-claude-s/);
  await expect(model).toBeFocused();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(page).not.toHaveURL(/model=/);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("a session opens in a drawer and closes back to its row", async ({ page }) => {
  await page.goto("/sessions");
  const row = page.getByRole("button", { name: "qa-dashboard" }).first();
  await row.focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: "qa-dashboard" });
  await expect(drawer.getByText("Models in this session")).toBeVisible();
  const turn = drawer.locator("button[aria-expanded]").first();
  await turn.click();
  await expect(turn).toHaveAttribute("aria-expanded", "true");
  await expect(drawer.getByRole("region", { name: "Requests in this turn" })).toBeVisible();
  await checkScrollbars(page);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(row).toBeFocused();
});

const speedLane = (page: Page, name: string) => page.getByRole("region", { name: `${name} speed` });
const picture = (lane: Locator) => lane.locator("canvas").evaluate((el) => (el as HTMLCanvasElement).toDataURL());

test("a speed test runs in its own lane and ends on the measured value", async ({ page }) => {
  await page.goto("/speedtest");
  const codex = speedLane(page, "Codex");
  const start = codex.getByRole("button", { name: "Run Codex test" });
  await expect(start).toBeInViewport();
  await expect(codex.getByRole("button", { name: "Codex effort: low" })).toBeVisible();
  const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/speedtest/runs"));
  const claudeBefore = await speedLane(page, "Claude").getByRole("img").getAttribute("aria-label");
  await start.click();
  expect((await posted).postDataJSON()).toMatchObject({ effort: "low", profile: "standard" });
  await expect(codex.getByRole("img", { name: "70.1 tokens per second, measured" })).toBeInViewport();
  await expect(codex.locator(".g-gate-value strong")).toHaveText("70.1");
  await expect(codex.getByText("Measured just now")).toBeVisible();
  await expect(codex.getByRole("region", { name: "Streamed answer" })).toContainText("A glass surface bends light");
  await expect(codex.getByRole("region", { name: "Streamed answer" })).toBeInViewport({ ratio: 1 });
  await expect(codex.locator(".g-gate-facts")).toContainText("532");
  await expect(codex.locator(".g-gate-facts")).toContainText("1.18s");
  await expect(codex.getByText("CLI startup 390ms")).toBeVisible();
  await expect(codex.getByText("First text 1.53s")).toBeVisible();
  await expect(speedLane(page, "Claude").getByRole("img", { name: claudeBefore! })).toBeVisible();
});

test("live speed test uses estimated tok/s and never displays character rates", async ({ page }) => {
  await page.route("**/speedtest/runs/qa-new/events", route => route.fulfill({
    contentType: "text/event-stream",
    body: speedEvents.slice(0, 5).map(e => `data: ${JSON.stringify(e)}\n\n`).join(""),
  }));
  await page.goto("/speedtest");
  const lane = speedLane(page, "Codex");
  await lane.getByRole("button", { name: "Run Codex test" }).click();
  await expect(lane.getByText("Live estimate")).toBeVisible();
  await expect(lane.locator(".g-gate-value")).toContainText("tok/s");
  await expect(lane.locator(".g-gate-facts")).toContainText(/≈18\s*tokens/);
  await expect(lane).not.toContainText("char/s");
});

test("a Codex speed test respects a manually chosen effort", async ({ page }) => {
  await page.goto("/speedtest");
  const codex = speedLane(page, "Codex");
  await codex.getByRole("button", { name: "Codex effort: low" }).click();
  await page.getByRole("menuitemradio", { name: "xhigh", exact: true }).click();
  await expect(codex.getByText(/Higher effort can extend the wait/)).toBeVisible();
  const posted = page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/speedtest/runs"));
  await codex.getByRole("button", { name: "Run Codex test" }).click();
  expect((await posted).postDataJSON()).toMatchObject({ effort: "xhigh", profile: "standard" });
  await expect(codex.locator(".g-gate-model")).toContainText("xhigh");
});

test("the Standard speed test is the only task", async ({ page }, testInfo) => {
  await page.goto("/speedtest");
  await expect(page.getByText(/350-word explanation/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Quick" })).toHaveCount(0);
  const codex = speedLane(page, "Codex");
  await codex.getByRole("button", { name: "Run Codex test" }).click();
  await expect(codex.getByText("Measured just now")).toBeVisible();
  await expect(codex.getByText("512 tokens ÷ 7.300s = 70.1 tok/s")).toBeVisible();
  await expect(codex.getByText("345 words · 405 text chunks")).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: testInfo.outputPath("standard-test.png") });
});

test("a past speed test can be sent through its lane by mouse and by keyboard", async ({ page }) => {
  await page.goto("/speedtest");
  const shows = page.getByRole("button", { name: /^Show (Codex|Claude) test, / });
  await expect(shows).toHaveCount(7);
  await page.getByRole("button", { name: "Show all 14 tests" }).click();
  await expect(shows).toHaveCount(13);
  const parts = async (row: Locator) => /^Show (\w+) test, ([\d.]+) tokens/.exec((await row.getAttribute("aria-label"))!)!;
  const [, byMouse, speed] = await parts(shows.nth(2));
  await shows.nth(2).click();
  await expect(shows.nth(2)).toHaveAttribute("aria-pressed", "true");
  await expect(shows.first()).toHaveAttribute("aria-pressed", "false");
  await expect(speedLane(page, byMouse).locator(".g-gate-value strong")).toHaveText(speed);
  const [, byKey, next] = await parts(shows.nth(5));
  await shows.nth(5).focus();
  await page.keyboard.press("Enter");
  await expect(speedLane(page, byKey).locator(".g-gate-value strong")).toHaveText(next);
});

test("the token stream moves automatically without motion controls", async ({ page }) => {
  await page.goto("/speedtest");
  const codex = speedLane(page, "Codex");
  await expect(codex.locator(".g-gate-value strong")).toHaveText("66.7");
  const before = await picture(codex);
  await expect.poll(() => picture(codex)).not.toBe(before);
  await expect(page.getByRole("button", { name: /^(Pause|Resume) motion$/ })).toHaveCount(0);
});

test("with reduced motion the stream is a still picture", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/speedtest");
  const codex = speedLane(page, "Codex");
  await expect(codex.locator(".g-gate-value strong")).toHaveText("66.7");
  await expect(page.getByRole("button", { name: "Pause motion" })).toHaveCount(0);
  await expect(codex.getByText("Signed in")).toBeVisible();
  // Loading may still move the layout once; after that nothing changes on its own.
  await expect.poll(async () => {
    const before = await picture(codex);
    await page.waitForTimeout(300);
    return await picture(codex) === before;
  }).toBe(true);
});

test("without a speed test the lanes show no reading, never zero", async ({ page }) => {
  await page.route(/\/speedtest\/runs(\?|$)/, (route) => route.fulfill({ json: { items: [] } }));
  await page.goto("/speedtest");
  for (const name of ["Codex", "Claude"]) {
    const lane = speedLane(page, name);
    await expect(lane.getByText("No test yet")).toBeVisible();
    await expect(lane.getByRole("img", { name: "No reading" })).toHaveText("—");
    await expect(lane.locator(".g-gate-facts dd")).toHaveText(["N/A", "N/A", "N/A", "N/A"]);
  }
  await expect(page.getByText("No tests yet")).toBeVisible();
});

test("signing in from Settings opens one window and notices when it is done", async ({ page }) => {
  const opened: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url().includes("/cli-login/")) opened.push(new URL(r.url()).pathname); });
  await page.goto("/settings");
  const claude = page.getByRole("group", { name: "Claude sign-in" });
  await expect(claude).toContainText("Not signed in");
  await expect(page.getByRole("group", { name: "Codex sign-in" })).toContainText("Signed in");
  await claude.getByRole("button", { name: "Sign in to Claude" }).click();
  await expect(claude).toContainText("Sign-in window open");
  await expect(claude.getByRole("button")).toBeDisabled();
  await expect(claude).toContainText("Signed in", { timeout: 10_000 });
  await expect(claude.getByRole("button", { name: "Sign in again" })).toBeEnabled();
  expect(opened).toEqual(["/api/v1/cli-login/claude"]);
});

test("Speed Test offers the same sign-in where the start button would be", async ({ page }) => {
  await page.goto("/speedtest");
  await speedLane(page, "Claude").getByRole("button", { name: "Sign in to Claude" }).click();
  await expect(page.getByRole("button", { name: "Waiting for sign-in" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Run Claude test" })).toBeEnabled({ timeout: 10_000 });
});

test("sign-in asks for one restart when the running backend is older than the page", async ({ page }) => {
  await page.route("**/api/v1/cli-login*", (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  await page.goto("/settings");
  await expect(page.getByText("Restart it once to turn on sign-in")).toBeVisible();
  await page.goto("/speedtest");
  await expect(page.getByRole("button", { name: "Run Codex test" })).toHaveCount(0);
  await expect(page.getByText("Sign-in could not be confirmed. Check again.").first()).toBeVisible();
});

test("speed test unlocks Codex while Claude is still checking", async ({ page }) => {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/v1/cli-login*", async route => {
    await waiting;
    await route.fallback();
  });
  await page.route("**/speedtest/status*", route => route.fulfill({ json: {
    ...speedStatus, codex_login: { available: true, signed_in: true, subscription: "active", window_open: false, source: "codex-npm" },
  } }));
  try {
    await page.goto("/speedtest");
    await expect(page.getByRole("button", { name: "Run Codex test" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Run Claude test" })).toBeDisabled();
  } finally {
    release();
  }
});

test("speed test blocks expired and unverified subscriptions even when signed in", async ({ page }) => {
  await page.route("**/api/v1/cli-login*", route => route.fulfill({ json: { clis: {
    codex: { available: true, signed_in: true, subscription: "inactive", window_open: false },
    claude: { available: true, signed_in: true, subscription: "unknown", window_open: false },
  } } }));
  await page.goto("/speedtest");
  await expect(speedLane(page, "Codex").getByText("Inactive plan")).toBeVisible();
  await expect(speedLane(page, "Claude").getByText("Plan unverified")).toBeVisible();
  await expect(page.getByRole("button", { name: /Run (Codex|Claude) test/ })).toHaveCount(0);
});

test("speed test requires a positive sign-in check before starting", async ({ page }) => {
  let starts = 0;
  await page.route("**/speedtest/runs", route => {
    if (route.request().method() === "POST") starts++;
    return route.fallback();
  });
  await page.route("**/api/v1/cli-login*", route => route.fulfill({ json: { clis: {
    codex: { available: true, signed_in: null, window_open: false },
    claude: { available: true, signed_in: false, window_open: false },
  } } }));
  await page.goto("/speedtest");
  await expect(speedLane(page, "Codex").getByRole("button", { name: "Check again" })).toBeVisible();
  await expect(speedLane(page, "Claude").getByRole("button", { name: "Sign in to Claude" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Run (Codex|Claude) test/ })).toHaveCount(0);
  expect(starts).toBe(0);
});

/** Answers for someone who has just downloaded the app. The test changes the returned object as that person goes on. */
async function newPc(page: Page) {
  const absent: CliLogin = { available: false, source: null, signed_in: null, window_open: false, login_command: null };
  const clis: CliLogins["clis"] = { codex: { ...absent }, claude: { ...absent } };
  await page.route("**/api/v1/cli-login*", (route) => route.fulfill({ json: { script: "C:/synthetic/app/scripts/login.bat", clis } }));
  const none = { available: false, source: null, note: null };
  await page.route("**/api/v1/speedtest/status*", (route) => route.fulfill({ json: { ...speedStatus, clis: { codex: none, claude: none } } }));
  return clis;
}
const INSTALL = {
  Codex: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
  Claude: "irm https://claude.ai/install.ps1 | iex",
};

test("a first visit shows how to install and connect both CLIs, and follows along", async ({ page, context }) => {
  test.setTimeout(60_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const clis = await newPc(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Get started: connect Codex and Claude" })).toBeVisible();
  for (const name of ["Codex", "Claude"] as const) {
    const card = page.getByRole("group", { name: `${name} sign-in` });
    await expect(card.getByText(INSTALL[name], { exact: true })).toBeVisible();
    await card.getByRole("button", { name: `Copy ${name} install command` }).click();
    await expect(card.getByRole("button", { name: `Copied ${name} install command` })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(INSTALL[name]);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  // Installed in PowerShell: the page notices without a reload or a click.
  const codex = page.getByRole("group", { name: "Codex sign-in" });
  const line = "& 'C:/Users/qa/AppData/Local/Programs/OpenAI/Codex/bin/codex.exe' login";
  Object.assign(clis.codex, { available: true, source: "codex-native", signed_in: false, login_command: line });
  await expect(codex.getByRole("button", { name: "Sign in to Codex" })).toBeEnabled({ timeout: 10_000 });
  await expect(codex.getByText(line, { exact: true })).toBeVisible();
  await expect(codex.getByText(INSTALL.Codex)).toHaveCount(0);

  for (const cli of Object.values(clis)) Object.assign(cli, { available: true, source: "path", signed_in: true });
  await expect(page.getByRole("heading", { name: "Codex and Claude are connected" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("heading", { name: "Codex and Claude are connected" })).toHaveCount(0);
});

test("the guide stays hidden once closed, and its steps stay in Settings", async ({ page }) => {
  await newPc(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await page.reload();
  await expect(heading(page, "Overview")).toBeVisible();
  await expect(page.getByText("Get started", { exact: false })).toHaveCount(0);

  await page.goto("/speedtest");
  await page.getByRole("link", { name: "How to install" }).first().click();
  await expect(heading(page, "Settings")).toBeVisible();
  await expect(page.getByRole("heading", { name: "CLI setup" })).toBeInViewport();
  await expect(page.getByText(INSTALL.Claude, { exact: true })).toBeVisible();
});

test("nobody with both CLIs connected sees the guide", async ({ page }) => {
  const clis = await newPc(page);
  for (const cli of Object.values(clis)) Object.assign(cli, { available: true, source: "path", signed_in: true });
  const asked = page.waitForResponse("**/api/v1/cli-login*");
  await page.goto("/");
  await asked;
  await expect(page.getByRole("region", { name: "Token usage, last 14 days" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Codex sign-in" })).toHaveCount(0);
});

test("values a provider does not report stay N/A, never zero", async ({ page }) => {
  await page.goto("/analytics?provider=codex");
  const parts = page.locator(".g-page").getByText("Cache write", { exact: true }).last().locator("xpath=ancestor::*[self::div or self::li][1]");
  await expect(parts).toContainText("N/A");
});

test("update check is off until chosen, then reminds on every page until dismissed", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1") && /^https?:/.test(r.url())) outside.push(r.url()); });
  const notice = page.getByRole("complementary", { name: "New version" });
  const toggle = page.getByRole("switch", { name: "Check for new versions" });
  await page.goto("/settings");
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText("No request is sent")).toBeVisible();
  await expect(notice).toBeHidden();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(notice).toContainText("Version 9.9.0 is available");
  await page.goto("/");
  await expect(notice.getByRole("link", { name: "See what's new" })).toHaveAttribute("href", "https://example.test/releases/tag/v9.9.0");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await notice.getByRole("button", { name: "Dismiss" }).click();
  await expect(notice).toBeHidden();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Overview", exact: true, level: 1 })).toBeVisible();
  await expect(notice).toBeHidden();
  await page.goto("/settings");
  await expect(page.getByRole("status").filter({ hasText: "Version 9.9.0 is available" })).toBeVisible();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText("No request is sent")).toBeVisible();
  // The browser itself never contacts GitHub; only the backend does.
  expect(outside).toEqual([]);
});

test("update check asks for one restart when the running backend is older than the page", async ({ page }) => {
  await page.route("**/api/v1/updates*", (route) => route.fulfill({ status: 404, json: { detail: "Not Found" } }));
  await page.goto("/settings");
  await expect(page.getByText("Restart it once to turn on update checks")).toBeVisible();
  await expect(page.getByRole("switch", { name: "Check for new versions" })).toBeDisabled();
});
