import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { reducedMotion } from "@/lib/motion";

const EASE = "cubic-bezier(.2, .8, .2, 1)";

/** Rows marked with data-flip glide to their new place; rows that were not there before rise in. */
export function useFlip(host: RefObject<HTMLElement | null>, signature: unknown) {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const before = places.current;
    const after = new Map<string, number>();
    const still = reducedMotion();
    let entered = 0;
    for (const row of el.querySelectorAll<HTMLElement>("[data-flip]")) {
      const id = row.dataset.flip as string;
      const top = row.offsetTop;
      after.set(id, top);
      if (still || before.size === 0) continue;
      const from = before.get(id);
      if (from === undefined) {
        row.animate(
          [{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }],
          { duration: 380, delay: Math.min(entered++, 14) * 18, easing: EASE, fill: "backwards" },
        );
      } else if (from !== top) {
        row.animate([{ transform: `translateY(${from - top}px)` }, { transform: "none" }], { duration: 480, easing: EASE });
      }
    }
    places.current = after;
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
