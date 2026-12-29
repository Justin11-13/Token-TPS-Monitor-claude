import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/** Only the thin overlay handles dragging. Wheel events over the actual
 * content stay on the browser's native scrolling path. */
function attachTrack(bar: HTMLDivElement) {
  const viewport = bar.parentElement!.firstElementChild as HTMLElement;
  const thumb = bar.firstElementChild as HTMLElement;
  const horizontal = bar.dataset.orientation === "horizontal";
  const offset = horizontal ? "scrollLeft" : "scrollTop";
  const size = horizontal ? "clientWidth" : "clientHeight";
  const coordinate = horizontal ? "clientX" : "clientY";
  const edge = horizontal ? "left" : "top";
  let ratio = 0;
  let grab = 0;

  const paint = () => {
    if (!ratio) return;
    const pos = viewport[offset] * ratio;
    thumb.style.transform = horizontal ? `translateX(${pos}px)` : `translateY(${pos}px)`;
  };
  const resize = () => {
    const port = viewport[size];
    const total = horizontal ? viewport.scrollWidth : viewport.scrollHeight;
    const track = bar[size];
    const length = total > port ? Math.min(track, Math.max(28, track * port / total)) : track;
    ratio = total > port && track > length ? (track - length) / (total - port) : 0;
    bar.toggleAttribute("data-visible", ratio > 0);
    thumb.style[horizontal ? "width" : "height"] = length + "px";
    paint();
  };
  const drag = (e: PointerEvent) => {
    if (!ratio || !bar.hasPointerCapture(e.pointerId)) return;
    const pos = e[coordinate] - bar.getBoundingClientRect()[edge] - grab;
    viewport[offset] = pos / ratio;
  };
  const press = (e: PointerEvent) => {
    if (!ratio || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    grab = e.target === thumb ? e[coordinate] - thumb.getBoundingClientRect()[edge] : thumb[size] / 2;
    bar.setPointerCapture(e.pointerId);
    drag(e);
  };
  // The overlay is a sibling of the viewport. Forward only events on
  // this track, allowing the page to take over at either end.
  const wheel = (e: WheelEvent) => {
    if (!e.cancelable || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport[size] : 1;
    const before = viewport[offset];
    viewport[offset] += unit * (horizontal ? e.deltaX || e.deltaY : e.deltaY);
    if (viewport[offset] !== before) e.preventDefault();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  observer.observe(viewport.firstElementChild!);
  observer.observe(bar);
  viewport.addEventListener("scroll", paint, { passive: true });
  bar.addEventListener("pointerdown", press);
  bar.addEventListener("pointermove", drag);
  bar.addEventListener("wheel", wheel, { passive: false });
  return () => {
    observer.disconnect();
    viewport.removeEventListener("scroll", paint);
    bar.removeEventListener("pointerdown", press);
    bar.removeEventListener("pointermove", drag);
    bar.removeEventListener("wheel", wheel);
  };
}

function Track({ orientation }: { orientation: "vertical" | "horizontal" }) {
  return (
    <div ref={attachTrack} className="g-scroll-bar" data-orientation={orientation} aria-hidden="true">
      <div className="g-scroll-thumb" />
    </div>
  );
}

export function Scroller({ children, className, sideways, ...view }: { sideways?: boolean } & ComponentProps<"div">) {
  return (
    <div className={cn("g-scroll", className)}>
      <div {...view} className={cn("g-scroll-view", sideways && "is-sideways")}><div>{children}</div></div>
      <Track orientation="vertical" />
      {sideways && <Track orientation="horizontal" />}
    </div>
  );
}
