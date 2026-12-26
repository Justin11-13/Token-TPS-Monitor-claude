import { useEffect, useRef, useState } from "react";

/** Critically-damped spring towards ``target`` (display animation only), starting at ``from``. */
export function useSpring(target: number, stiffness = 120, from = target): number {
  const [value, setValue] = useState(from);
  const state = useRef({ x: from, v: 0, target });
  useEffect(() => {
    state.current.target = target;
  }, [target]);
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const damping = 2 * Math.sqrt(stiffness);
    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const s = state.current;
      const a = stiffness * (s.target - s.x) - damping * s.v;
      s.v += a * dt;
      s.x += s.v * dt;
      if (Math.abs(s.target - s.x) < 0.01 && Math.abs(s.v) < 0.01) {
        s.x = s.target;
        s.v = 0;
      }
      setValue(s.x);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [stiffness]);
  return value;
}

/** Count-up from 0 to ``target`` once it becomes known; ``null`` stays unknown. */
export function useCountUp(target: number | null, durationMs = 900): number | null {
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (target === null) return;
    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - p, 3);
      setValue(target * eased);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, durationMs]);
  return target === null ? null : value;
}
