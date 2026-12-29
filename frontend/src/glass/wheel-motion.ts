// A pixel wheel may already have OS easing. Observe the first native step
// and only smooth a burst of matching, single-frame page jumps.
const MIN_STEP = 64;
const BURST_MS = 250;

function pageStep(e: WheelEvent) {
  if (!e.isTrusted || e.defaultPrevented || e.deltaMode !== WheelEvent.DOM_DELTA_PIXEL ||
      e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.deltaX || !e.deltaY) return false;
  if (!(e.target instanceof Element) || !e.target.closest(".g-main") ||
      e.target.closest("input, select, textarea, [contenteditable], [role=dialog], .g-scroll-view, .g-scroll-bar")) return false;
  // Leave nested scrolling and scroll chaining to the browser, including at the edges.
  for (let el: Element | null = e.target; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY)) return false;
  }
  return true;
}

export function startWheelMotion() {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let position = window.scrollY;
  let target = position;
  let origin = position;
  let step = 0, delta = 0, last = 0;
  let start = 0, duration = 0;
  let frame = 0, timer = 0;

  const release = () => {
    if (!timer) return;
    window.removeEventListener("wheel", smooth);
    window.clearTimeout(timer);
    cancelAnimationFrame(frame);
    timer = frame = 0;
  };
  const record = () => {
    if (position !== window.scrollY) release();
    position = window.scrollY;
  };
  const paint = () => {
    if (window.scrollY !== position) return record();
    // Use one clock for the immediate first step and all animation frames.
    // A frame timestamp can predate the input that scheduled it.
    const remaining = Math.max(0, 1 - (performance.now() - start) / duration);
    window.scrollTo({ top: target + (origin - target) * remaining ** 2, behavior: "instant" });
    position = window.scrollY;
    frame = remaining > 0 ? requestAnimationFrame(paint) : 0;
  };
  const extend = (time: number) => {
    last = time;
    window.clearTimeout(timer);
    timer = window.setTimeout(release, BURST_MS);
  };
  const smooth = (e: WheelEvent) => {
    const now = performance.now();
    const gap = now - last;
    if (!e.cancelable || gap > BURST_MS || position !== window.scrollY || !pageStep(e)) return release();
    const reversing = frame && (target - position) * e.deltaY < 0;
    if (Math.abs(e.deltaY) !== delta || gap < 12) {
      // A finer or accelerated input takes over natively. Complete any
      // same-direction remainder, but never add it to a reversal.
      if (frame && !reversing) window.scrollTo({ top: target, behavior: "instant" });
      return release();
    }
    const distance = Math.sign(e.deltaY) * step;
    const limit = document.documentElement.scrollHeight - window.innerHeight;
    origin = position;
    // Replace the previous trajectory immediately. Never play queued
    // forward momentum after the user has turned the wheel back.
    let next = (frame ? target : origin) + distance;
    if ((next - origin) * distance <= 0) next = origin + distance;
    target = Math.max(0, Math.min(limit, next));
    if (origin === target) return release();
    e.preventDefault();
    cancelAnimationFrame(frame);
    duration = Math.max(20, Math.min(66, gap));
    // Give a reversal a visible first step even if a frame was already due.
    start = now - (reversing ? Math.min(8, duration / 3) : 4);
    extend(now);
    paint();
  };
  const observe = (e: WheelEvent) => {
    if (timer || Math.abs(e.deltaY) < 40 || reduced.matches) return;
    const jump = window.scrollY - position;
    const pixels = Math.abs(jump);
    if (pixels < MIN_STEP || jump * e.deltaY <= 0 || !pageStep(e)) return;
    // WheelEvent units and CSS pixels can differ at non-default display scaling.
    const unit = Math.abs(e.deltaY);
    if (Math.min(Math.abs(pixels - unit), Math.abs(pixels - unit * devicePixelRatio)) > 1) return;
    step = pixels;
    delta = unit;
    position = window.scrollY;
    extend(performance.now());
    window.addEventListener("wheel", smooth, { passive: false });
  };

  window.addEventListener("wheel", observe, { passive: true });
  window.addEventListener("scroll", record, { passive: true });
  window.addEventListener("pointerdown", release, true);
  window.addEventListener("keydown", release, true);
  window.addEventListener("blur", release);
  reduced.addEventListener("change", release);
  return () => {
    release();
    window.removeEventListener("wheel", observe);
    window.removeEventListener("scroll", record);
    window.removeEventListener("pointerdown", release, true);
    window.removeEventListener("keydown", release, true);
    window.removeEventListener("blur", release);
    reduced.removeEventListener("change", release);
  };
}
