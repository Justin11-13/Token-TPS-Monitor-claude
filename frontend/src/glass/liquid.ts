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
  const build = () => {
    settle = null;
    const width = Math.round(el.offsetWidth);
    const height = Math.round(el.offsetHeight);
    if (width < 2 || height < 2) return;
    const radius = Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
    const href = lensImage(width, height, radius, Math.min(bezel, width / 2, height / 2));
    if (!href) return;
    for (const node of [filter, map]) {
      node.setAttribute("x", "0");
      node.setAttribute("y", "0");
      node.setAttribute("width", String(width));
      node.setAttribute("height", String(height));
    }
    map.setAttribute("href", href);
    el.style.setProperty("--refract", `url(#${id})`);
  };
  build();
  const observer = new ResizeObserver(() => {
    if (settle !== null) window.clearTimeout(settle);
    settle = window.setTimeout(build, 90);
  });
  observer.observe(el);
  return () => {
    observer.disconnect();
    if (settle !== null) window.clearTimeout(settle);
    filter.remove();
  };
}

/** One listener for the page: light follows the pointer over glass, and presses send a ring through it. */
export function startPointerLight(): () => void {
  let frame = 0;
  let last: PointerEvent | null = null;
  const paint = () => {
    frame = 0;
    const event = last;
    if (!event || !(event.target instanceof Element)) return;
    for (let el = event.target.closest<HTMLElement>("[data-lit]"); el; el = el.parentElement?.closest<HTMLElement>("[data-lit]") ?? null) {
      const box = el.getBoundingClientRect();
      el.style.setProperty("--lx", `${event.clientX - box.left}px`);
      el.style.setProperty("--ly", `${event.clientY - box.top}px`);
    }
  };
  const move = (event: PointerEvent) => {
    last = event;
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const press = (event: PointerEvent) => {
    if (reducedMotion() || !(event.target instanceof Element)) return;
    const el = event.target.closest<HTMLElement>("[data-press]");
    if (!el || el.matches(":disabled, [aria-disabled='true']")) return;
    const box = el.getBoundingClientRect();
    const clip = document.createElement("span");
    clip.className = "g-ripple";
    clip.setAttribute("aria-hidden", "true");
    const ring = document.createElement("span");
    const size = Math.max(box.width, box.height) * 2.2;
    ring.style.cssText = `left:${event.clientX - box.left}px;top:${event.clientY - box.top}px;width:${size}px;height:${size}px`;
    clip.append(ring);
    el.append(clip);
    ring
      .animate(
        [
          { transform: "translate(-50%, -50%) scale(0)", opacity: 0.9 },
          { transform: "translate(-50%, -50%) scale(1)", opacity: 0 },
        ],
        { duration: 620, easing: "cubic-bezier(.2, .7, .2, 1)" },
      )
      .finished.finally(() => clip.remove())
      .catch(() => {});
  };
  window.addEventListener("pointermove", move, { passive: true });
  window.addEventListener("pointerdown", press, { passive: true });
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerdown", press);
  };
}
