import { expect, type Locator } from "@playwright/test";

// Check every destination without visiting pages outside the suite's scope.
export async function checkNavigation(nav: Locator) {
  const paths = ["/", "/live", "/analytics", "/benchmark", "/speedtest", "/intelligence", "/library", "/sessions", "/settings"];
  await expect.poll(() => nav.getByRole("link").evaluateAll(links =>
    links.map(link => new URL((link as HTMLAnchorElement).href).pathname)
  )).toEqual(paths);
}
