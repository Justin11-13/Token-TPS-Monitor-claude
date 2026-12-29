/// <reference lib="dom" />
import { expect, test, type Page } from "@playwright/test";

import { checkNavigation } from "./navigation-links";

const pages = [
  ["/", "Overview"],
  ["/live", "Live Monitor"],
  ["/analytics", "Token Analytics"],
  ["/benchmark", "Model Benchmark"],
  ["/speedtest", "Speed Test"],
  ["/sessions", "Sessions"],
  ["/settings", "Settings"],
] as const;

async function noOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

for (const theme of ["light", "dark"] as const) {
  for (const [path, title] of pages) {
    test(`${theme}: ${title} fits and has usable floating navigation`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript((value) => window.localStorage.setItem("aium.theme", value), theme);
      await page.goto(path);
      await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
      await expect(page.getByText("Could not load data:", { exact: false })).toHaveCount(0);
      await expect(page.locator("html")).toHaveClass(theme === "dark" ? /dark/ : /^(?!.*dark)/);
      const dock = page.getByRole("navigation", { name: "Main navigation" });
      await checkNavigation(dock);
      const current = dock.getByRole("link", { name: title, exact: true });
      await expect(current).toHaveAttribute("aria-current", "page");
      await expect(current).toBeInViewport();
      await noOverflow(page);
      const header = await page.getByRole("banner", { name: "Application header" }).boundingBox();
      const main = await page.getByRole("heading", { name: title, exact: true, level: 1 }).boundingBox();
      const dockBounds = await dock.boundingBox();
      expect(header && main && main.y > header.y + header.height).toBeTruthy();
      expect(dockBounds && dockBounds.y + dockBounds.height < page.viewportSize()!.height).toBeTruthy();
      expect(errors).toEqual([]);
    });
  }
}

test("navigation keeps provider and model scope; reset clears every global filter", async ({ page }) => {
  await page.goto("/?provider=codex&model=__unknown__&project=qa-project");
  const dock = page.getByRole("navigation", { name: "Main navigation" });
  for (const [path, title] of pages) {
    await dock.getByRole("link", { name: title, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${path.replace("/", "\\/")}\\?provider=codex&model=__unknown__&project=qa-project$`));
  }
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: /^Model:/ })).toBeVisible();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("group", { name: "Provider", exact: true }).getByRole("button", { name: "Claude", exact: true }).click();
  await expect(page).toHaveURL(/provider=claude/);
  await dock.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page).toHaveURL(/\/\?provider=claude$/);
});

test("immediate navigation uses the latest provider even before links re-render", async ({ page }) => {
  await page.goto("/settings?provider=codex&model=old&project=qa");
  const claude = page.getByRole("group", { name: "Provider", exact: true }).getByRole("button", { name: "Claude", exact: true });
  const overview = page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Overview", exact: true });
  await expect(claude).toBeVisible();
  await page.evaluate(([button, link]) => {
    (button as HTMLElement).click();
    (link as HTMLElement).click();
  }, [await claude.elementHandle(), await overview.elementHandle()] as const);
  await expect(page).toHaveURL(/\/\?provider=claude&project=qa$/);
  await expect(overview).toHaveAttribute("aria-current", "page");
  await expect(claude).toHaveAttribute("aria-pressed", "true");
});

test("filters open, model selection works, and theme persists", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Filters", exact: true }).click();
  await expect(page.getByRole("button", { name: "Filters", exact: true })).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("dialog", { name: "Filters" }).getByRole("button", { name: /^Model:/ }).click();
  await page.getByRole("menuitemradio", { name: "Unknown model", exact: true }).click();
  await expect(page).toHaveURL(/model=__unknown__/);
  await page.keyboard.press("Escape");
  const toggle = page.getByRole("button", { name: "Toggle theme" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await toggle.click();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page.reload();
  await expect(toggle).toBeVisible();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await toggle.click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await noOverflow(page);
});

test("scrolling keeps chrome floating and the last content can clear the dock", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  const header = page.getByRole("banner", { name: "Application header" });
  const dock = page.getByRole("navigation", { name: "Main navigation" });
  const before = await header.boundingBox();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  // It sticks to the top edge, on a narrow window two pixels higher than where it rests.
  await expect.poll(async () => Math.abs((await header.boundingBox())!.y - before!.y)).toBeLessThanOrEqual(2);
  // On a narrow window the navigation floats at the bottom: the last line has to end above it.
  if (page.viewportSize()!.width <= 1000) {
    const last = await page.getByText("Stays on this device.", { exact: false }).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getBoundingClientRect().bottom;
    });
    expect(last).toBeLessThanOrEqual((await dock.boundingBox())!.y);
  }
  await dock.getByRole("link", { name: "Overview", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});

test("keyboard entry and reduced motion retain visible focus and selected pill", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  const dock = page.getByRole("navigation", { name: "Main navigation" });
  await dock.getByRole("link", { name: "Settings", exact: true }).click();
  await expect(dock.getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");
  const edges = async () => {
    const drop = (await dock.locator(".g-lens").boundingBox())!;
    const link = (await dock.getByRole("link", { name: "Settings", exact: true }).boundingBox())!;
    return Math.max(Math.abs(drop.x - link.x), Math.abs(drop.x + drop.width - link.x - link.width));
  };
  // The drop reaches slightly past the item it marks.
  await expect.poll(edges).toBeLessThan(4);
});

test("long source and data-directory paths stay contained and keyboard accessible", async ({ page }) => {
  const longPath = "C:/" + "synthetic-long-workspace/".repeat(12) + "sessions";
  await page.route("**/api/v1/diagnostics", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: {
      ...body,
      roots: [{ provider: "codex", kind: "codex.sessions", path: longPath, exists: true, files: 3 }],
    } });
  });
  await page.route("**/api/v1/settings", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, data_dir: longPath } });
  });
  await page.goto("/settings");
  const sources = page.getByRole("region", { name: "Data source folders" });
  await expect(sources.getByRole("cell", { name: longPath, exact: true })).toBeVisible();
  await expect(sources).toHaveAttribute("tabindex", "0");
  await sources.focus();
  await expect(sources).toBeFocused();
  await noOverflow(page);
});
