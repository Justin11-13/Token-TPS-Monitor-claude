import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { reducedMotion } from "@/lib/motion";

const EASE = "cubic-bezier(.2, .8, .2, 1)";

/** Rows marked with data-flip glide to their new place; rows that were not there before rise in. */
export function useFlip(host: RefObject<HTMLElement | null>, signature: unknown) {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    // Read row positions as one batch before changing animation state.
    const before = places.current;
    const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-flip]"));
    const measure = () => new Map(rows.map(row => [row.dataset.flip!, row.offsetTop]));
    if (before.size === 0) {
      const frame = requestAnimationFrame(() => { places.current = measure(); });
      return () => cancelAnimationFrame(frame);
    }
    const after = measure();
    places.current = after;
    if (reducedMotion()) return;
    const animations: Animation[] = [];
    let entered = 0;
    for (const row of rows) {
      const id = row.dataset.flip!;
      const from = before.get(id);
      const top = after.get(id)!;
      if (from === undefined) {
        animations.push(row.animate(
          [{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
          { duration: 320, delay: Math.min(entered++, 5) * 12, easing: EASE, fill: "backwards" },
        ));
      } else if (from !== top) {
        animations.push(row.animate([{ transform: `translateY(${from - top}px)` }, { transform: "none" }], { duration: 380, easing: EASE }));
      }
    }
    if (!animations.length) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const cancel = () => animations.forEach(animation => animation.cancel());
    preference.addEventListener("change", cancel, { once: true });
    return () => {
      preference.removeEventListener("change", cancel);
      cancel();
    };
  }, [host, signature]);
}

/** Ticks for elapsed times and "x ago" labels. */
export function useNow(interval = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), interval);
    return () => window.clearInterval(timer);
  }, [interval]);
  return now;
}
