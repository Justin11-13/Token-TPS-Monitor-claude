import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./fixtures";

test.beforeEach(async ({ page }) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.addInitScript(() => localStorage.setItem("aium.setup", "done"));
});

const position = (page: Page) => page.evaluate(() => scrollY);

test("filter typeahead survives options arriving after the last keystroke", async ({ page }) => {
  let finish!: () => void;
  const hold = new Promise<void>(resolve => { finish = resolve; });
  await page.route("**/api/v1/analytics/models*", async route => {
    await hold;
    await route.fallback();
  });
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Filters", exact: true });
  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^Model:/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menu")).toHaveAttribute("aria-busy", "true");
  await page.keyboard.type("qa-claude-s");
  finish();
  await expect(page.getByRole("menuitemradio", { name: /^qa-claude-s/ }).first()).toBeFocused();
});

async function sessions(page: Page) {
  await page.goto("/sessions");
  await expect(page.locator(".is-sessions tbody tr")).toHaveCount(20);
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(140, 330);
}

test("the headings stay below the floating bar in both directions and sorting reveals the first row", async ({ page }) => {
  await sessions(page);
  const head = page.locator(".is-sessions thead");
  for (const offset of [320, 530, 255]) {
    await page.evaluate(y => scrollTo(0, y), offset);
    await expect.poll(() => head.evaluate(el => {
      const bar = document.querySelector(".g-top")!.getBoundingClientRect();
      return Math.round(el.getBoundingClientRect().top - bar.bottom);
    })).toBe(8);
  }
  await head.getByRole("button", { name: "Output", exact: true }).click();
  await expect.poll(() => position(page)).toBe(0);
  await expect(head.locator('[aria-sort="descending"]')).toContainText("Output");
  await expect(page.locator(".is-sessions tbody tr").first()).toHaveAttribute("data-flip", /session-0059/);
});

test("rows crossing a still mouse stay level and deliberate hover and clicks return", async ({ page }) => {
  await sessions(page);
  const sample = await page.evaluate(async () => {
    const main = document.querySelector(".g-main")!;
    let starts = 0;
    main.addEventListener("transitionrun", event => {
      if (event.target instanceof Element && event.target.matches(".g-row-open")) starts++;
    });
    for (const y of [190, 286, 379, 472, 379, 286, 190, 282]) {
      window.scrollTo(0, y);
      await new Promise(requestAnimationFrame);
    }
    return { starts, scrolling: main.hasAttribute("data-scrolling") };
  });
  expect(sample.scrolling).toBe(true);
  expect(sample.starts).toBeLessThanOrEqual(1);
  await expect(page.locator(".g-main")).not.toHaveAttribute("data-scrolling");
  const title = page.locator(".is-sessions .g-row-open").nth(4);
  await title.hover();
  await expect(title).toHaveCSS("transform", "matrix(1, 0, 0, 1, 4, 0)");
  await title.click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

test("equal wheel steps preserve the destination and a reversal never resumes the old path", async ({ page }) => {
  await sessions(page);
  await page.evaluate(() => {
    const samples: { delta: number; y: number; prevented: boolean }[] = [];
    Object.assign(window, { samples });
    window.addEventListener("wheel", e => {
      const sample = { delta: e.deltaY, y: scrollY, prevented: false };
      samples.push(sample);
      requestAnimationFrame(() => { sample.prevented = e.defaultPrevented; });
    }, { passive: true, capture: true });
  });
  await page.mouse.wheel(0, 120);
  await expect.poll(() => position(page)).toBe(120);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(32);
  await page.mouse.wheel(0, -120);
  await expect.poll(() => position(page)).toBe(120);
  await page.waitForTimeout(115);
  expect(await position(page)).toBe(120);
  await page.mouse.wheel(0, -120);
  await expect.poll(() => position(page)).toBe(0);
  await page.waitForTimeout(125);
  const samples = await page.evaluate(() =>
    (window as unknown as { samples: { delta: number; y: number; prevented: boolean }[] }).samples);
  expect(samples).toHaveLength(4);
  expect(samples[0].prevented).toBe(false);
  // Only browsers that expose a full native jump before the first
  // wheel callback can opt into the short interpolation.
  if (samples[0].y === 120 && samples[1].prevented) {
    expect(samples[2].y).toBeGreaterThan(120);
    expect(samples[2].y).toBeLessThanOrEqual(240);
  }
  expect(await position(page)).toBe(0);
});

test("a fine gesture, reduced motion and changing pages do not inherit a wheel animation", async ({ page }) => {
  await sessions(page);
  await page.evaluate(() => {
    window.addEventListener("wheel", e => requestAnimationFrame(() => {
      if (e.defaultPrevented) document.body.dataset.captured = "true";
    }), { passive: true });
  });
  for (const y of [5, 7, -4, 2]) await page.mouse.wheel(0, y);
  await expect.poll(() => position(page)).toBe(10);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const y of [120, 120, -120, -120]) await page.mouse.wheel(0, y);
  await expect.poll(() => position(page)).toBe(10);
  await expect(page.locator("body")).not.toHaveAttribute("data-captured");
  await expect(page.locator(".g-main")).not.toHaveAttribute("data-scrolling");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.mouse.wheel(0, 120);
  await expect.poll(() => position(page)).toBe(130);
  await page.mouse.wheel(0, 120);
  await page.locator('.g-nav a[href^="/live"]').first().click();
  await expect(page.locator(".g-turns")).toBeVisible();
  expect(await position(page)).toBe(0);
});

test("switching to smaller same-direction steps preserves the distance", async ({ page }) => {
  await sessions(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => position(page)).toBe(120);
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(18);
  await page.mouse.wheel(0, 12);
  await expect.poll(() => position(page)).toBe(252);
  await page.mouse.wheel(0, -8);
  await expect.poll(() => position(page)).toBe(244);
});

test("reduced motion keeps scroll geometry stable when the sideways track appears", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.addEventListener("error", e => {
      if (e.message.includes("ResizeObserver loop")) document.documentElement.dataset.resizeLoop = "true";
    });
  });
  await page.goto("/?provider=codex");
  await expect(page.locator('.g-table-frame [data-orientation="horizontal"][data-visible]').first()).toBeVisible();
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await expect(page.locator("html")).not.toHaveAttribute("data-resize-loop");
});

test("a sideways thumb follows a narrow table and releases cleanly", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 820 });
  await page.goto("/live");
  const view = page.getByRole("region", { name: "Latest responses" });
  await view.evaluate(el => el.scrollIntoView({ block: "center" }));
  const bar = page.locator('.is-tall .g-scroll-bar[data-orientation="horizontal"]');
  await expect(bar).toBeVisible();
  const vertical = page.locator('.is-tall .g-scroll-bar[data-orientation="vertical"]');
  await expect(vertical).toBeVisible();
  const track = (await vertical.boundingBox())!;
  expect(track.y + track.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
  const thumb = bar.locator(".g-scroll-thumb");
  await thumb.hover();
  const box = (await thumb.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.down();
  await page.mouse.move(625, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => view.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(1);
  await page.mouse.move(60, y);
  await expect.poll(() => view.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await page.setViewportSize({ width: 1200, height: 820 });
  await expect(bar).toBeHidden();
});

test("nested live lists scroll without moving the page or blocking the wheel", async ({ page }) => {
  await page.goto("/live");
  const region = page.getByRole("region", { name: "Latest responses" });
  await region.evaluate(el => el.scrollIntoView({ block: "center" }));
  await region.hover({ position: { x: 100, y: 150 } });
  const top = await position(page);
  await region.evaluate(el => {
    el.addEventListener("wheel", e => {
      if (e.cancelable) el.dataset.blocking = "true";
    }, { passive: true });
  });
  await page.mouse.wheel(0, 120);
  await expect.poll(() => region.evaluate(el => el.scrollTop)).toBe(120);
  await page.mouse.wheel(0, -90);
  await expect.poll(() => region.evaluate(el => el.scrollTop)).toBe(30);
  await expect(region).not.toHaveAttribute("data-blocking");
  expect(await position(page)).toBe(top);
});
