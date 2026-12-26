import { flushSync } from "react-dom";

export function reducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** Swap the whole interface (theme or UI version) through a circle that opens from the pressed control. */
export function revealFrom(origin: Element | null, update: () => void) {
  if (typeof document.startViewTransition !== "function" || reducedMotion()) {
    update();
    return;
  }
  const box = origin?.getBoundingClientRect();
  const x = box ? box.left + box.width / 2 : window.innerWidth / 2;
  const y = box ? box.top + box.height / 2 : window.innerHeight / 2;
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  const transition = document.startViewTransition(() => flushSync(update));
  transition.ready.then(
    () => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 640, easing: "cubic-bezier(.3, .7, .2, 1)", pseudoElement: "::view-transition-new(root)" },
      );
    },
    () => { /* The browser skipped the transition (for example in a hidden tab); the update still applied. */ },
  );
}
