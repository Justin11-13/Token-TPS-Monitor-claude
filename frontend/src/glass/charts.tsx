import { tr } from "@/lib/language";
import { memo, useEffect, useId, useRef, useState } from "react";
import {
  Bar, BarChart, CartesianGrid, Curve, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import type { SeriesDef } from "@/lib/series";
import { fmtTokens } from "@/lib/format";

export type Row = Record<string, string | number | null>;

interface PlotProps {
  rows: Row[];
  series: SeriesDef[];
  height: number;
  format?: (v: number) => string;
  tick?: (v: string) => string;
}

/** Value first, then the series it belongs to. */
function Readout({ active, payload, label, series, format, tick, total }: {
  active: boolean;
  payload: readonly { dataKey?: unknown; value?: unknown }[];
  label?: string | number | null;
  series: SeriesDef[];
  format: (v: number) => string;
  tick?: (v: string) => string;
  total?: boolean;
}) {
  if (!active || !payload?.length) return null;
  const values = new Map(payload.map((p) => [String(p.dataKey), Number(p.value) || 0]));
  return (
    <div className="g-readout">
      <p>{tick ? tick(String(label)) : label}</p>
      <table>
        <tbody>
          {series.map((s) => (
            <tr key={s.key}>
              <td className="num">{format(values.get(s.key) ?? 0)}</td>
              <th scope="row"><span style={{ background: s.color }} />{s.label}</th>
            </tr>
          ))}
          {total && series.length > 1 && (
            <tr className="is-total">
              <td className="num">{format(series.reduce((sum, s) => sum + (values.get(s.key) ?? 0), 0))}</td>
              <th scope="row">{tr("Total")}</th>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function Fills({ id, series, top, bottom }: { id: string; series: SeriesDef[]; top: number; bottom: number }) {
  return (
    <defs>
      {series.map((s, i) => (
        <linearGradient key={s.key} id={`${id}-${i}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={s.color} stopOpacity={top} />
          <stop offset="100%" stopColor={s.color} stopOpacity={bottom} />
        </linearGradient>
      ))}
    </defs>
  );
}

const PLOT_LEFT = 52;

/** Tick spacing for the fixed two-week overview. Both providers share zero and the same scale. */
function trendScale(rows: Row[], series: SeriesDef[]) {
  const peak = Math.max(0, ...rows.flatMap(r => series.map(s => Number(r[s.key]) || 0)));
  if (!peak) return 4;
  const unit = 10 ** Math.floor(Math.log10(peak / 4));
  const step = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * unit * 4 >= peak) ?? 10;
  return Math.max(4, Math.ceil(unit * step) * 4);
}

const xAt = (index: number, count: number) => count <= 1 ? 50 : index * 100 / (count - 1);

/** A fixed viewBox lets the browser resize both graphs without measuring text or rebuilding paths. */
const Curves = memo(function Curves({ rows, series, max, reflection }: {
  rows: Row[]; series: SeriesDef[]; max: number; reflection?: boolean;
}) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <Fills id={id} series={series} top={reflection ? 0.02 : 0.23} bottom={reflection ? 0.18 : 0.01} />
      {series.map((s, i) => {
        const points = rows.map((row, j) => ({
          x: xAt(j, rows.length), y: 100 - 100 * (Number(row[s.key]) || 0) / max,
        }));
        return (
          <g key={s.key}>
            <Curve className="recharts-area-area" points={points} type="monotoneX" baseLine={100} stroke="none" fill={`url(#${id}-${i})`} />
            <Curve points={points} type="monotoneX" fill="none" vectorEffect="non-scaling-stroke"
              stroke={s.color} strokeOpacity={reflection ? 0.55 : 1} strokeWidth={2.2} strokeLinecap="round" />
          </g>
        );
      })}
    </svg>
  );
});

function TrendCursor({ rows, series, max }: { rows: Row[]; series: SeriesDef[]; max: number }) {
  const [active, setActive] = useState<number | null>(null);
  const last = rows.length - 1;
  const index = Math.min(active ?? last, last);
  const row = rows[index];
  const x = xAt(index, rows.length);
  const values = series.map(s => ({ dataKey: s.key, value: Number(row[s.key]) || 0 }));
  return (
    <div className="g-trend-hit" tabIndex={0} role="slider" aria-label={tr("Token usage, last 14 days")}
      aria-valuemin={1} aria-valuemax={rows.length} aria-valuenow={index + 1}
      aria-valuetext={[row.label, ...series.map((s, i) => s.label + " " + fmtTokens(values[i].value))].join(", ")}
      onPointerMove={e => {
        const box = e.currentTarget.getBoundingClientRect();
        if (box.width) setActive(Math.max(0, Math.min(last, Math.round((e.clientX - box.left) * last / box.width))));
      }}
      onPointerLeave={() => setActive(null)}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setActive(last); }}
      onBlur={() => setActive(null)}
      onKeyDown={e => {
        const keys: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, ArrowDown: index - 1, ArrowUp: index + 1, Home: 0, End: last };
        if (e.key === "Escape") setActive(null);
        if (!(e.key in keys)) return;
        e.preventDefault();
        setActive(Math.max(0, Math.min(last, keys[e.key])));
      }}>
      <div className="g-trend-pin" data-active={active !== null} style={{ left: x + "%" }}>
        {series.map((s, i) => <i key={s.key} style={{ bottom: values[i].value / max * 100 + "%", background: s.color }} />)}
        {active !== null && <div className="g-trend-tip" data-flip={x > 50}>
          <Readout active payload={values} label={row.label} series={series} format={v => fmtTokens(v)} total />
        </div>}
      </div>
    </div>
  );
}

export const LinePlot = memo(function LinePlot({ rows, series, height }: PlotProps) {
  const max = trendScale(rows, series);
  const tickCount = Math.min(7, rows.length);
  return (
    <div style={{ height }} className="g-plot">
      <div className="g-trend">
        {[0, 1, 2, 3, 4].map(n => <span className="g-trend-y" key={n} style={{ bottom: n * 25 + "%" }}>
          <span>{fmtTokens(max * n / 4, 2)}</span>
        </span>)}
        {Array.from({ length: tickCount }, (_, i) => {
          const j = Math.round(i * (rows.length - 1) / Math.max(1, tickCount - 1));
          return <span className="g-trend-x" key={j} style={{ left: xAt(j, rows.length) + "%" }}>{rows[j].label}</span>;
        })}
        <Curves rows={rows} series={series} max={max} />
        {rows.length > 0 && <TrendCursor rows={rows} series={series} max={max} />}
      </div>
    </div>
  );
});

/** Decorative reflection of the same curves, without a second chart store. */
export const PlotReflection = memo(function PlotReflection({ rows, series }: { rows: Row[]; series: SeriesDef[] }) {
  if (rows.length < 2) return null;
  return <div className="g-reflection" aria-hidden="true">
    <Curves rows={rows} series={series} max={trendScale(rows, series)} reflection />
  </div>;
});

/** A bar segment with a 2px gap above it, so stacked segments separate without outlines. */
function Segment({ x = 0, y = 0, width = 0, height = 0, fill }: { x?: number; y?: number; width?: number; height?: number; fill?: string }) {
  if (height <= 0 || width <= 0) return null;
  const gap = height > 4 ? 2 : 0;
  return <rect x={x} y={y + gap} width={width} height={height - gap} rx={Math.min(3, width / 2, (height - gap) / 2)} fill={fill} />;
}

export const BarPlot = memo(function BarPlot({ rows, series, height, format = (v) => fmtTokens(v), tick, axis = true, dense }: PlotProps & { axis?: boolean; dense?: boolean }) {
  const placeholder = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!placeholder.current || ready) return;
    // Reserve space on the first render. Set up the chart after the surrounding
    // page has laid out, and only once the plot approaches the viewport.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setReady(true);
    }, { rootMargin: "160px 0px" });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [ready]);
  if (!ready) return <div className="g-plot" ref={placeholder} style={{ height }} aria-hidden="true" />;
  return (
    <div style={{ height }} className="g-plot">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 10, right: 6, left: 0, bottom: 0 }} barCategoryGap={dense ? "18%" : "30%"}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} tickMargin={10} tickFormatter={tick} />
          <YAxis hide={!axis} tickLine={false} axisLine={false} width={PLOT_LEFT} tickFormatter={(v: number) => fmtTokens(v, 1)} />
          <Tooltip cursor={{ radius: 6 }} content={(p) => <Readout {...p} series={series} format={format} tick={tick} total />} />
          {series.map((s) => (
            <Bar key={s.key} dataKey={s.key} stackId="all" fill={s.color} maxBarSize={24} shape={Segment} isAnimationActive={false} />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
});

export function Legend({ series, values }: { series: SeriesDef[]; values?: Record<string, string> }) {
  return (
    <ul className="g-legend">
      {series.map((s) => (
        <li key={s.key}>
          <span style={{ background: s.color }} aria-hidden="true" />
          {s.label}
          {values && <strong className="num">{values[s.key]}</strong>}
        </li>
      ))}
    </ul>
  );
}
