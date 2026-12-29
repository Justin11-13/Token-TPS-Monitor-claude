import { reducedMotion } from "@/lib/motion";
import { lensPixels } from "./lens-map";

const SVG = "http://www.w3.org/2000/svg";
const MAX_PIXELS = 120_000;
const CACHE_SIZE = 48;

/** SVG filters inside backdrop-filter only render in Chromium. Other browsers keep the frosted fallback. */
const canRefract = typeof navigator !== "undefined" && /\bChrome\/\d+/.test(navigator.userAgent);

interface Refraction {
  /** Width of the curved rim in px. */
  bezel: number;
  /** How far the rim displaces the backdrop in px. */
  depth: number;
}

const maps = new Map<string, string>();
let defs: SVGDefsElement | null = null;
let nextId = 0;

function filterHost(): SVGDefsElement {
  if (defs?.isConnected) return defs;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.style.position = "absolute";
  defs = document.createElementNS(SVG, "defs");
  svg.append(defs);
  document.body.append(svg);
  return defs;
}

function lensImage(width: number, height: number, radius: number, bezel: number): string | null {
  const key = `${width}x${height}r${radius}b${bezel}`;
  const cached = maps.get(key);
  if (cached) return cached;
  // Large panes store a smaller map; the filter stretches it back.
  const k = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
  const w = Math.max(1, Math.round(width * k));
  const h = Math.max(1, Math.round(height * k));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const image = ctx.createImageData(w, h);
  image.data.set(lensPixels(w, h, radius * k, bezel * k));
  ctx.putImageData(image, 0, 0);
  const url = canvas.toDataURL();
  maps.set(key, url);
  if (maps.size > CACHE_SIZE) maps.delete(maps.keys().next().value as string);
  return url;
}

/** Give a pane real refraction: a displacement map shaped like the pane, rebuilt when its size settles. */
export function attachRefraction(el: HTMLElement, { bezel, depth }: Refraction): () => void {
  if (!canRefract) return () => {};
  const id = `g-lens-${nextId++}`;
  const filter = document.createElementNS(SVG, "filter");
  filter.id = id;
  filter.setAttribute("filterUnits", "userSpaceOnUse");
  filter.setAttribute("primitiveUnits", "userSpaceOnUse");
  filter.setAttribute("color-interpolation-filters", "sRGB");
  const map = document.createElementNS(SVG, "feImage");
  map.setAttribute("preserveAspectRatio", "none");
  map.setAttribute("result", "lens");
  const bend = document.createElementNS(SVG, "feDisplacementMap");
  bend.setAttribute("in", "SourceGraphic");
  bend.setAttribute("in2", "lens");
  bend.setAttribute("scale", String(depth * 2));
  bend.setAttribute("xChannelSelector", "R");
  bend.setAttribute("yChannelSelector", "G");
  filter.append(map, bend);
  filterHost().append(filter);

  let settle: number | null = null;
  let builtWidth = 0, builtHeight = 0;
  const build = (width: number, height: number) => {
    settle = null;
    if (!el.isConnected || width < 2 || height < 2) return;
    const radius = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const href = lensImage(width, height, radius, Math.min(bezel, width / 2, height / 2));
    if (!href) return;
    builtWidth = width;
    builtHeight = height;
    for (const node of [filter, map]) {
      node.setAttribute("x", "0");
      node.setAttribute("y", "0");
      node.setAttribute("width", String(width));
      node.setAttribute("height", String(height));
    }
    map.setAttribute("href", href);
    el.style.setProperty("--refract", `url(#${id})`);
  };
  // The observer delivers the first size before paint. Reading offsetWidth while
  // mounting each plate would synchronously lay out the entire dashboard.
  const observer = new ResizeObserver(([entry]) => {
    if (settle !== null) window.clearTimeout(settle);
    settle = null;
    const size = entry.borderBoxSize[0];
    const width = Math.round(size?.inlineSize ?? entry.contentRect.width);
    const height = Math.round(size?.blockSize ?? entry.contentRect.height);
    if (width === builtWidth && height === builtHeight) return;
    if (!builtWidth) build(width, height);
    else settle = window.setTimeout(() => build(width, height), 90);
  });
  observer.observe(el, { box: "border-box" });
  return () => {
    observer.disconnect();
    if (settle !== null) window.clearTimeout(settle);
    filter.remove();
  };
}

/** One listener for the page: light follows the pointer over glass, and presses send a ring through it. */
export function startPointerLight(): () => void {
  const root = document.documentElement;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  // Keep inherited coordinates off <html>: tables and charts never consume them.
  const lights = document.querySelector<HTMLElement>(".g-lights");
  const topPanes = document.querySelectorAll<HTMLElement>(".g-top .g-pane");
  const main = document.querySelector<HTMLElement>(".g-main");
  const canTranslate = CSS.supports("width", "1cqw");
  const active = new Set<HTMLElement>();
  let tracked: EventTarget | null = null;
  const track = (target: EventTarget | null) => {
    if (target && target === tracked) return;
    tracked = target;
    active.clear();
    for (const pane of topPanes) active.add(pane);
    if (!(target instanceof Element)) return;
    for (let host = target.closest("[data-lit]"); host; host = host.parentElement?.closest("[data-lit]") ?? null) {
      const layer = host.matches(".g-button, .g-picker") ? host as HTMLElement
        : host.querySelector<HTMLElement>(":scope > .g-pane, :scope > .g-sheet-light");
      if (layer) active.add(layer);
    }
  };
  let frame = 0;
  let previous = 0;
  let x = .32, y = .25, tx = x, ty = y;
  // Measure the stationary hit area and tilt only the glass underneath it.
  let panel: HTMLElement | null = null;
  let pending: PointerEvent | undefined;
  const clearPanel = () => {
    pending = undefined;
    if (!panel) return;
    for (const key of ["--tilt-x", "--tilt-y", "--shift-x", "--shift-y"]) panel.style.removeProperty(key);
    panel = null;
  };
  const tilt = (event: PointerEvent) => {
    const next = event.pointerType !== "touch" && event.target instanceof Element
      ? event.target.closest<HTMLElement>(".g-nav, .g-bar, .g-plate[data-lit]") : null;
    const box = next?.getBoundingClientRect();
    if (next !== panel) clearPanel();
    panel = next;
    if (!panel?.isConnected || !box?.width || !box.height) return;
    const axis = (value: number) => Math.max(-1, Math.min(1, 2 * value - 1));
    const u = axis((event.clientX - box.left) / box.width);
    const v = axis((event.clientY - box.top) / box.height);
    panel.style.setProperty("--tilt-x", -5 * v + "deg");
    panel.style.setProperty("--tilt-y", u * Math.min(4, 1500 / box.width) + "deg");
    panel.style.setProperty("--shift-x", 2.6 * u + "px");
    panel.style.setProperty("--shift-y", 1.6 * v + "px");
  };
  const paint = (now: number) => {
    if (pending) {
      track(pending.target);
      tilt(pending);
      pending = undefined;
    }
    // Preserve the 0.17 response at 60 Hz, including on high-refresh displays.
    const elapsed = previous ? Math.min(50, now - previous) : 1000 / 60;
    const blend = 1 - Math.pow(.83, elapsed * .06);
    x += (tx - x) * blend;
    y += (ty - y) * blend;
    const done = Math.abs(tx - x) + Math.abs(ty - y) <= .0005;
    if (done) { x = tx; y = ty; }
    const mx = (5 + 90 * x).toFixed(3);
    const my = (10 + 80 * y).toFixed(3);
    for (const layer of active) {
      if (!layer.isConnected) { active.delete(layer); continue; }
      const translate = canTranslate && layer.matches(".g-pane, .g-sheet-light");
      layer.style.setProperty("--mx", mx + (translate ? "cqw" : "%"));
      layer.style.setProperty("--my", my + (translate ? "cqh" : "%"));
    }
    lights?.style.setProperty("--spot-x", (100 * x).toFixed(3) + "vw");
    lights?.style.setProperty("--spot-y", (100 * y).toFixed(3) + "vh");
    previous = done ? 0 : now;
    frame = done ? 0 : requestAnimationFrame(paint);
  };
  // Browsers keep sending pointerover as rows pass a stationary mouse.
  // Quiet their hover effects for the gesture, without disabling clicks or focus.
  let hoverTimer = 0;
  let resumeAt = 0;
  const resumeHover = () => {
    if (!hoverTimer) return;
    clearTimeout(hoverTimer);
    hoverTimer = 0;
    main?.removeAttribute("data-scrolling");
  };
  const idle = () => {
    const remaining = resumeAt - performance.now();
    if (remaining > 0) hoverTimer = window.setTimeout(idle, remaining);
    else resumeHover();
  };
  const scroll = (event: Event) => {
    clearPanel();
    if (!main || motion.matches) return;
    if (event.target !== document && (!(event.target instanceof Node) || !main.contains(event.target))) return;
    resumeAt = performance.now() + 160;
    if (hoverTimer) return;
    main.setAttribute("data-scrolling", "");
    hoverTimer = window.setTimeout(idle, 160);
  };
  const move = (event?: PointerEvent) => {
    resumeHover();
    if (motion.matches) return;
    pending = event;
    tx = event ? event.clientX / innerWidth : .32;
    ty = event ? event.clientY / innerHeight : .25;
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const reset = () => {
    clearPanel();
    track(null);
    move();
  };
  const stop = () => {
    resumeHover();
    clearPanel();
    x = tx = .32;
    y = ty = .25;
    for (const ring of document.querySelectorAll(".g-ripple > span")) {
      for (const animation of ring.getAnimations()) animation.cancel();
    }
    cancelAnimationFrame(frame);
    frame = 0;
    previous = 0;
    active.clear();
    tracked = null;
    lights?.style.removeProperty("--spot-x");
    lights?.style.removeProperty("--spot-y");
    for (const layer of document.querySelectorAll<HTMLElement>(".g-pane, .g-sheet-light, .g-button, .g-picker")) {
      layer.style.removeProperty("--mx");
      layer.style.removeProperty("--my");
    }
  };
  const press = (event: PointerEvent) => {
    if (reducedMotion() || !(event.target instanceof Element)) return;
    const el = event.target.closest<HTMLElement>("[data-press], .g-link");
    if (!el || el.matches(":disabled, [aria-disabled='true']")) return;
    const box = el.getBoundingClientRect();
    const clip = document.createElement("span");
    clip.className = "g-ripple";
    clip.setAttribute("aria-hidden", "true");
    const ring = document.createElement("span");
    const size = 64;
    ring.style.cssText = `left:${event.clientX - box.left}px;top:${event.clientY - box.top}px;width:${size}px;height:${size}px`;
    clip.append(ring);
    el.append(clip);
    ring
      .animate(
        [
          { transform: "translate(-50%, -50%) scale(.12)", opacity: 1 },
          { transform: "translate(-50%, -50%) scale(4)", opacity: 0 },
        ],
        { duration: 620, easing: "cubic-bezier(.2, .7, .2, 1)" },
      )
      .finished.finally(() => clip.remove())
      .catch(() => {});
  };
  motion.addEventListener("change", stop);
  root.addEventListener("pointerleave", reset);
  window.addEventListener("blur", reset);
  window.addEventListener("scroll", scroll, { capture: true, passive: true });
  window.addEventListener("pointerdown", move, { passive: true });
  window.addEventListener("pointermove", move, { passive: true });
  window.addEventListener("pointerdown", press, { passive: true });
  return () => {
    stop();
    motion.removeEventListener("change", stop);
    root.removeEventListener("pointerleave", reset);
    window.removeEventListener("blur", reset);
    window.removeEventListener("scroll", scroll, true);
    window.removeEventListener("pointerdown", move);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerdown", press);
  };
}
