import { useId } from "react";
import { useSpring } from "@/hooks/useSpring";
import { cn } from "@/lib/utils";

const START = -120; // degrees, 0 = pointing up
const SWEEP = 240;
const SCALES = [40, 60, 80, 100, 150, 200, 300, 400, 600, 800, 1000];

/** Round gauge maximum: the reading sits in the readable middle of the dial, not squeezed at one end. */
export function gaugeScale(reference: number): number {
  const target = Math.max(SCALES[0], reference * 1.6);
  return SCALES.find((s) => s >= target) ?? Math.ceil(target / 500) * 500;
}

function polar(cx: number, cy: number, r: number, deg: number) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function arc(cx: number, cy: number, r: number, from: number, to: number) {
  const a = polar(cx, cy, r, from);
  const b = polar(cx, cy, r, to);
  const large = to - from > 180 ? 1 : 0;
  return `M ${a.x} ${a.y} A ${r} ${r} 0 ${large} 1 ${b.x} ${b.y}`;
}

function fmtTick(v: number) {
  return v >= 1000 ? `${v / 1000}k` : Number.isInteger(v) ? String(v) : v.toFixed(1);
}

/** Animated speed gauge. ``value`` null = idle (needle rests at 0, no reading). */
export function Speedometer({
  value,
  max,
  color,
  label,
  sublabel,
  active,
}: {
  value: number | null;
  max: number;
  color: string;
  label: string;
  sublabel?: string;
  active: boolean;
}) {
  const id = useId().replace(/:/g, "");
  const shown = useSpring(Math.max(0, Math.min(max, value ?? 0)), active ? 90 : 60);
  const shownMax = useSpring(max, 50);
  const angle = START + (shown / Math.max(1, shownMax)) * SWEEP;
  const cx = 160;
  const cy = 156;
  const minor = Array.from({ length: 21 }, (_, i) => i);
  return (
    <div className="relative mx-auto w-full max-w-[360px]">
      <svg viewBox="0 0 320 250" className="block h-auto w-full overflow-visible">
        <defs>
          <linearGradient id={`${id}-arc`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor={color} stopOpacity={0.25} />
            <stop offset="100%" stopColor={color} stopOpacity={1} />
          </linearGradient>
          <filter id={`${id}-glow`} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="6" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>
        <path d={arc(cx, cy, 134, START, START + SWEEP)} stroke="var(--grid)" strokeWidth={12} fill="none" strokeLinecap="round" />
        {shown > 0.05 && (
          <path
            d={arc(cx, cy, 134, START, Math.max(START + 0.5, angle))}
            stroke={`url(#${id}-arc)`}
            strokeWidth={12}
            fill="none"
            strokeLinecap="round"
            filter={active ? `url(#${id}-glow)` : undefined}
          />
        )}
        {minor.map((i) => {
          const deg = START + (i / 20) * SWEEP;
          const major = i % 5 === 0;
          const outer = polar(cx, cy, 120, deg);
          const inner = polar(cx, cy, major ? 109 : 114, deg);
          return (
            <line
              key={i}
              x1={inner.x}
              y1={inner.y}
              x2={outer.x}
              y2={outer.y}
              stroke="var(--muted-foreground)"
              strokeOpacity={major ? 0.6 : 0.3}
              strokeWidth={major ? 2 : 1}
            />
          );
        })}
        {[0, 1, 2, 3, 4].map((i) => {
          const deg = START + (i / 4) * SWEEP;
          const p = polar(cx, cy, 95, deg);
          return (
            <text key={i} x={p.x} y={p.y} textAnchor="middle" dominantBaseline="middle" className="fill-muted-foreground text-[11px]">
              {fmtTick((max * i) / 4)}
            </text>
          );
        })}
        <g style={{ transform: `rotate(${angle}deg)`, transformOrigin: `${cx}px ${cy}px` }}>
          <path d={`M ${cx - 3.5} ${cy} L ${cx} ${cy - 112} L ${cx + 3.5} ${cy} Z`} fill={color} filter={active ? `url(#${id}-glow)` : undefined} />
        </g>
        <circle cx={cx} cy={cy} r={10} fill="var(--card)" stroke={color} strokeWidth={3} />
      </svg>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center">
        <div className={cn("num text-[34px] leading-none font-semibold tracking-tight", value === null && "text-muted-foreground/40")}>
          {value === null ? "—" : shown >= 100 ? shown.toFixed(0) : shown.toFixed(1)}
        </div>
        <div className="mt-1 text-[11px] font-medium text-muted-foreground">{label}</div>
        {sublabel && <div className="mt-0.5 text-[10px] text-muted-foreground/80">{sublabel}</div>}
      </div>
    </div>
  );
}
