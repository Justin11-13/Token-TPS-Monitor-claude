/// <reference lib="dom" />
import { expect, type Page } from "@playwright/test";

export async function checkScrollbars(page: Page) {
  const nativeBars = await page.evaluate(() => {
    return [document.documentElement, ...Array.from(document.querySelectorAll("body, body *"))].filter(el => {
      const css = getComputedStyle(el);
      if (el !== document.scrollingElement && !/auto|scroll/.test(css.overflow)) return false;
      const bar = (part = "") => getComputedStyle(el, "::-webkit-scrollbar" + part);
      if (css.scrollbarWidth === "none" || bar().display === "none") return false;
      const clear = "rgba(0, 0, 0, 0)";
      return css.scrollbarWidth !== "auto" || css.scrollbarColor !== "auto"
        || bar("-button").display !== "none"
        || ["", "-track", "-track-piece", "-corner"].some(part => bar(part).backgroundColor !== clear)
        || bar("-thumb").borderRadius !== "99px"
        || parseFloat(bar().width) - 2 * parseFloat(bar("-thumb").borderLeftWidth) > 6;
    }).map(el => el.tagName + "." + el.className);
  });
  expect(nativeBars).toEqual([]);
}
