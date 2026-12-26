import { memo, useEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useSpring } from "@/hooks/useSpring";
import { fmtTps } from "@/lib/format";
import { reducedMotion } from "@/lib/motion";
import { RAILS, TokenFlow, type Mark } from "./token-flow";
import { Pane, Swap } from "./ui";

/* ---------- Stream ---------- */

/** Distance over which the stream opens from the width of its button to the full lane. */
const FAN = 300;
/** About 60 pictures a second are enough; a faster screen would only cost power. */
const FRAME = 1000 / 60 - 3;
/** Marks are drawn together per shade, which is far cheaper than one by one. */
const SHADES = 4;

interface StreamProps {
  /** Tokens per second, or null when there is no measured or estimated speed. */
  rate: number | null;
  color: string;
  /** Sends a light along the empty rails while the first token is awaited. */
  waiting: boolean;
  moving: boolean;
  /** The control the tokens come out of. Where it is not beside the stream, they enter from the window's edge. */
  source: RefObject<HTMLElement | null>;
}

/** Tokens as marks on rails, drawn at the rate they were measured. Decorative: the gate says the number. */
export const TokenStream = memo(function TokenStream({ rate, color, waiting, moving, source }: StreamProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const flow = useRef<TokenFlow>(null);
  const now = useRef({ rate, waiting });
  const redraw = useRef<() => void>(null);

  useEffect(() => {
    now.current = { rate, waiting };
    redraw.current?.();
  }, [rate, waiting]);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    flow.current ??= new TokenFlow(color.length * 7919);
    const tokens = flow.current;
    const still = reducedMotion();
    let width = 0;
    let height = 0;
    let from = { x: 0, y: 0, fan: false };
    let ink = { mark: "", rail: "" };
    let frame = 0;
    let last = 0;
    let visible = true;

    const y = (at: number, rail: number) => {
      const half = height / 2 - 12;
      if (!from.fan) return height / 2 + rail * half;
      const t = Math.min(1, Math.max(0, at / FAN));
      const open = t * t * t * (t * (t * 6 - 15) + 10);
      return from.y + (height / 2 - from.y) * open + rail * half * (0.13 + 0.87 * open);
    };
    const rails = Array.from({ length: RAILS }, (_, i) => i / ((RAILS - 1) / 2) - 1);
    const line = (start: number, end: number, rail: number, step: number) => {
      ctx.moveTo(from.x + start, y(start, rail));
      const bend = from.fan ? Math.min(end, FAN) : start;
      for (let at = start + step; at < bend; at += step) ctx.lineTo(from.x + at, y(at, rail));
      ctx.lineTo(from.x + end, y(end, rail));
    };
    const stroke = (color: string, size: number, alpha: number, path: () => void) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = size;
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      path();
      ctx.stroke();
    };
    const draw = (time: number) => {
      const reach = width - from.x;
      ctx.clearRect(0, 0, width, height);
      ctx.lineCap = "round";
      stroke(ink.rail, 1, 1, () => rails.forEach((rail) => line(0, reach, rail, 12)));
      if (now.current.waiting) {
        for (let k = 0; k < 6; k++) {
          stroke(ink.mark, 2, 0.5 * (1 - k / 6), () => rails.forEach((rail, i) => {
            const head = (((time / 1000) * 420 + ((i * 7) % RAILS) * 46) % (reach + 260)) - 130 - k * 20;
            if (head > 0) line(Math.max(0, head - 20), head, rail, 10);
          }));
        }
      }
      const shades: Mark[][] = Array.from({ length: SHADES }, () => []);
      for (const mark of tokens.marks) shades[Math.min(SHADES - 1, Math.floor(mark.shade * SHADES))].push(mark);
      shades.forEach((marks, i) => {
        if (marks.length) stroke(ink.mark, 3.4, 0.5 + (0.5 * i) / (SHADES - 1), () => marks.forEach((mark) => line(Math.max(0, mark.at - mark.length), mark.at, mark.rail, 8)));
      });
      ctx.globalAlpha = 1;
    };
    const step = (seconds: number) => tokens.step(seconds, now.current.rate, Math.min(700, Math.max(300, width * 0.42)), width - from.x);
    const tick = (time: number) => {
      frame = requestAnimationFrame(tick);
      if (time - last < FRAME) return;
      // The theme can change while the stream runs.
      if (Math.floor(time / 500) !== Math.floor(last / 500)) readInk();
      step((time - last) / 1000);
      last = time;
      draw(time);
    };
    const readInk = () => {
      const style = getComputedStyle(el);
      ink = { mark: style.color, rail: style.getPropertyValue("--rail") || style.color };
    };
    const measure = () => {
      const box = el.getBoundingClientRect();
      width = el.clientWidth;
      height = el.clientHeight;
      const scale = Math.min(2, window.devicePixelRatio || 1);
      el.width = Math.round(width * scale);
      el.height = Math.round(height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const button = source.current?.getBoundingClientRect();
      const middle = button ? button.top + button.height / 2 - box.top : -1;
      from = button && middle > 0 && middle < height && button.right - box.left < width * 0.6
        ? { x: button.right - box.left - 14, y: middle, fan: true }
        : { x: 0, y: height / 2, fan: false };
      readInk();
      settle();
    };
    /** Without movement the picture is one moment of the same stream. */
    const settle = () => {
      if (frame) return;
      if (still) {
        tokens.marks = [];
        for (let i = 0; i < 240; i++) step(1 / 60);
      }
      draw(performance.now());
    };
    const play = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (moving && visible && !still) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    };

    measure();
    play();
    redraw.current = settle;
    const size = new ResizeObserver(measure);
    size.observe(el);
    if (source.current) size.observe(source.current);
    const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; play(); });
    seen.observe(el);
    return () => {
      redraw.current = null;
      cancelAnimationFrame(frame);
      size.disconnect();
      seen.disconnect();
    };
  }, [color, moving, source]);

  return <div className="g-current" style={{ color }} aria-hidden="true"><canvas ref={canvas} /></div>;
});

/* ---------- Gate ---------- */

export type Reading =
  /** Tokens per second, measured or estimated. */
  | { kind: "speed"; value: number }
  /** Seconds since the request, while there is no speed yet. */
  | { kind: "wait"; value: number }
  | { kind: "none" };

function Speed({ value }: { value: number }) {
  const spring = useSpring(value, 46, 0);
  // The moving number ends on the reading itself, never on a rounded neighbour of it.
  return fmtTps(reducedMotion() || Math.abs(spring - value) < Math.max(0.05, value * 0.002) ? value : Math.max(0, spring));
}

/** The glass the stream runs through. The large figure always names what is happening right now. */
export function Gate({ reading, spoken, note, noteId, children }: {
  reading: Reading;
  spoken: string;
  note: ReactNode;
  noteId: string;
  children: ReactNode;
}) {
  return (
    <div className="g-gate" data-kind={reading.kind} data-lit>
      <Pane kind="gate" />
      <div className="g-gate-main">
        <p className="g-gate-value" role="img" aria-label={spoken}>
          <Swap id={reading.kind}>
            <strong>{reading.kind === "speed" ? <Speed value={reading.value} /> : reading.kind === "wait" ? reading.value.toFixed(1) : "—"}</strong>
            {reading.kind !== "none" && <span>{reading.kind === "wait" ? "s" : "tok/s"}</span>}
          </Swap>
        </p>
        <Swap id={noteId} className="g-gate-note">{note}</Swap>
      </div>
      <dl className="g-gate-facts">{children}</dl>
    </div>
  );
}

/** `pending` is for a value that is still being measured, not a missing one. */
export function GateFact({ label, value, unit, pending, trust }: { label: string; value: string; unit?: string; pending?: boolean; trust?: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {pending
          ? <><span className="sr-only">Not measured yet</span><i className="g-pending" aria-hidden="true" /></>
          : <><Swap id={value}><strong>{value}</strong>{unit && value !== "N/A" && <span>{unit}</span>}</Swap>{trust}</>}
      </dd>
    </div>
  );
}

/* ---------- Speed as length ---------- */

export function Length({ value, max, color, children }: { value: number; max: number; color: string; children: ReactNode }) {
  return (
    <div className="g-length" style={{ "--part": `${Math.min(100, (value / max) * 100)}%`, "--c": color } as CSSProperties}>
      <span aria-hidden="true" />
      <strong>{children}</strong>
    </div>
  );
}
