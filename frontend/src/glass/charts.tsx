import { memo, useId } from "react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
  type TooltipContentProps,
} from "recharts";
import type { SeriesDef } from "@/components/charts";
import { fmtTokens } from "@/lib/format";

export type Row = Record<string, string | number | null>;

const DRAW = { isAnimationActive: "auto", animationDuration: 560, animationEasing: "ease-out" } as const;

interface PlotProps {
  rows: Row[];
  series: SeriesDef[];
  height: number;
  format?: (v: number) => string;
  tick?: (v: string) => string;
}

/** Value first, then the series it belongs to. */
function Readout({ active, payload, label, series, format, tick, total }: TooltipContentProps<number, string> & {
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
              <th scope="row">Total</th>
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

/* The plots are memoised: a parent that ticks every second must not restart their entrance. */

export const LinePlot = memo(function LinePlot({ rows, series, height, format = (v) => fmtTokens(v), tick }: PlotProps) {
  const id = useId().replace(/:/g, "");
  return (
    <div style={{ height }} className="g-plot">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={{ top: 12, right: 14, left: 0, bottom: 0 }}>
          <Fills id={id} series={series} top={0.22} bottom={0.02} />
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={28} tickMargin={10} tickFormatter={tick} />
          <YAxis tickLine={false} axisLine={false} width={PLOT_LEFT} tickFormatter={(v: number) => fmtTokens(v, 1)} />
          <Tooltip content={(p) => <Readout {...(p as TooltipContentProps<number, string>)} series={series} format={format} tick={tick} total />} />
          {series.map((s, i) => (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              stroke={s.color}
              strokeWidth={2}
              strokeLinecap="round"
              fill={`url(#${id}-${i})`}
              activeDot={{ r: 5, strokeWidth: 2, stroke: "var(--plot-surface)" }}
              {...DRAW}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
});

/** The same curves mirrored below the baseline, purely as something for the glass plates to bend. */
export const PlotReflection = memo(function PlotReflection({ rows, series }: { rows: Row[]; series: SeriesDef[] }) {
  const id = useId().replace(/:/g, "");
  return (
    <div className="g-reflection" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={rows} margin={{ top: 0, right: 14, left: PLOT_LEFT, bottom: 0 }} accessibilityLayer={false}>
          <Fills id={id} series={series} top={0.02} bottom={0.2} />
          <XAxis dataKey="label" hide />
          <YAxis hide />
          {series.map((s, i) => (
            <Area key={s.key} type="monotone" dataKey={s.key} stroke={s.color} strokeOpacity={0.7} strokeWidth={2} fill={`url(#${id}-${i})`} activeDot={false} {...DRAW} />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
});

/** A bar segment with a 2px gap above it, so stacked segments separate without outlines. */
function Segment({ x = 0, y = 0, width = 0, height = 0, fill }: { x?: number; y?: number; width?: number; height?: number; fill?: string }) {
  if (height <= 0 || width <= 0) return null;
  const gap = height > 4 ? 2 : 0;
  return <rect x={x} y={y + gap} width={width} height={height - gap} rx={Math.min(3, width / 2, (height - gap) / 2)} fill={fill} />;
}

export const BarPlot = memo(function BarPlot({ rows, series, height, format = (v) => fmtTokens(v), tick, axis = true, dense }: PlotProps & { axis?: boolean; dense?: boolean }) {
  return (
    <div style={{ height }} className="g-plot">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={rows} margin={{ top: 10, right: 6, left: 0, bottom: 0 }} barCategoryGap={dense ? "18%" : "30%"}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} tickMargin={10} tickFormatter={tick} />
          <YAxis hide={!axis} tickLine={false} axisLine={false} width={PLOT_LEFT} tickFormatter={(v: number) => fmtTokens(v, 1)} />
          <Tooltip cursor={{ radius: 6 }} content={(p) => <Readout {...(p as TooltipContentProps<number, string>)} series={series} format={format} tick={tick} total />} />
          {series.map((s) => (
            <Bar key={s.key} dataKey={s.key} stackId="all" fill={s.color} maxBarSize={24} shape={Segment} {...DRAW} />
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
