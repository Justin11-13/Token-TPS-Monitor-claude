import { type ReactNode, useId } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import { fmtTokens } from "@/lib/format";
import { cn } from "@/lib/utils";

export const SERIES_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
];

export interface SeriesDef {
  key: string;
  label: string;
  color: string;
}

type Row = Record<string, string | number | null>;

function TooltipCard({
  active,
  payload,
  label,
  series,
  format,
}: TooltipContentProps<number, string> & { series: SeriesDef[]; format: (v: number) => string }) {
  if (!active || !payload?.length) return null;
  const byKey = new Map(payload.map((p) => [String(p.dataKey), p.value as number | null]));
  const total = series.reduce((s, d) => s + (Number(byKey.get(d.key)) || 0), 0);
  return (
    <div className="min-w-44 rounded-xl border bg-popover/95 px-3 py-2.5 text-xs shadow-xl backdrop-blur">
      <div className="mb-1.5 font-medium text-foreground">{label}</div>
      <div className="space-y-1">
        {series.map((s) => (
          <div key={s.key} className="flex items-center justify-between gap-4">
            <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
              <span className="size-2 shrink-0 rounded-sm" style={{ background: s.color }} />
              <span className="truncate">{s.label}</span>
            </span>
            <span className="num font-medium text-foreground">{format(Number(byKey.get(s.key)) || 0)}</span>
          </div>
        ))}
      </div>
      {series.length > 1 && (
        <div className="mt-1.5 flex justify-between border-t pt-1.5 text-muted-foreground">
          <span>Total</span>
          <span className="num font-semibold text-foreground">{format(total)}</span>
        </div>
      )}
    </div>
  );
}

export function ProviderArea({
  data,
  series,
  height = 260,
  format = (v) => fmtTokens(v),
  xKey = "label",
  tickFormatter,
}: {
  data: Row[];
  series: SeriesDef[];
  height?: number;
  format?: (v: number) => string;
  xKey?: string;
  tickFormatter?: (v: string) => string;
}) {
  const id = useId().replace(/:/g, "");
  return (
    <FillBox minHeight={height}>
      <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
        <defs>
          {series.map((s, i) => (
            <linearGradient key={s.key} id={`${id}-g${i}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={s.color} stopOpacity={0.45} />
              <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey={xKey} tickLine={false} axisLine={false} minTickGap={24} tickMargin={8} tickFormatter={tickFormatter} />
        <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={(v: number) => fmtTokens(v, 1)} />
        <Tooltip content={(p) => <TooltipCard {...(p as TooltipContentProps<number, string>)} series={series} format={format} />} />
        {series.map((s, i) => (
          <Area
            key={s.key}
            type="monotone"
            dataKey={s.key}
            stroke={s.color}
            strokeWidth={2}
            fill={`url(#${id}-g${i})`}
            isAnimationActive={false}
          />
        ))}
      </AreaChart>
      </ResponsiveContainer>
    </FillBox>
  );
}

export function StackedBars({
  data,
  series,
  height = 260,
  format = (v) => fmtTokens(v),
  xKey = "label",
  tickFormatter,
  radius = 4,
}: {
  data: Row[];
  series: SeriesDef[];
  height?: number;
  format?: (v: number) => string;
  xKey?: string;
  tickFormatter?: (v: string) => string;
  radius?: number;
}) {
  return (
    <FillBox minHeight={height}>
      <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} barCategoryGap="22%">
        <CartesianGrid vertical={false} strokeDasharray="3 4" />
        <XAxis dataKey={xKey} tickLine={false} axisLine={false} minTickGap={16} tickMargin={8} tickFormatter={tickFormatter} />
        <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={(v: number) => fmtTokens(v, 1)} />
        <Tooltip content={(p) => <TooltipCard {...(p as TooltipContentProps<number, string>)} series={series} format={format} />} />
        {series.map((s, i) => (
          <Bar
            key={s.key}
            dataKey={s.key}
            stackId="1"
            fill={s.color}
            radius={i === series.length - 1 ? [radius, radius, 0, 0] : 0}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
      </ResponsiveContainer>
    </FillBox>
  );
}

export function Sparkline({ values, color, height = 36 }: { values: (number | null)[]; color: string; height?: number }) {
  const id = useId().replace(/:/g, "");
  const data = values.map((v, i) => ({ i, v }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 2, right: 0, left: 0, bottom: 0 }}>
        <defs>
          <linearGradient id={`${id}-s`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.35} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.75} fill={`url(#${id}-s)`} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Ring gauge for an observed quota percentage. ``null`` renders an empty (unknown) ring, never 0%. */
export function QuotaRing({
  used,
  size = 84,
  stroke = 8,
  color,
  dimmed,
  children,
}: {
  used: number | null;
  size?: number;
  stroke?: number;
  color: string;
  dimmed?: boolean;
  children?: React.ReactNode;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = used === null ? 0 : Math.max(0, Math.min(100, used));
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--grid)" strokeWidth={stroke} />
        {used !== null && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${(pct / 100) * c} ${c}`}
            className={cn("transition-[stroke-dasharray] duration-700", dimmed && "opacity-40")}
          />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

export function MiniBars({
  data,
  series,
  height = 160,
  format = (v) => fmtTokens(v),
  xKey = "label",
  tickFormatter,
}: {
  data: Row[];
  series: SeriesDef[];
  height?: number;
  format?: (v: number) => string;
  xKey?: string;
  tickFormatter?: (v: string) => string;
}) {
  return (
    <FillBox minHeight={height}>
      <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }} barCategoryGap="12%">
        <XAxis dataKey={xKey} tickLine={false} axisLine={false} minTickGap={36} tickMargin={6} tickFormatter={tickFormatter} />
        <YAxis hide />
        <Tooltip content={(p) => <TooltipCard {...(p as TooltipContentProps<number, string>)} series={series} format={format} />} />
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} stackId="1" fill={s.color} radius={i === series.length - 1 ? [3, 3, 0, 0] : 0} isAnimationActive={false} />
        ))}
      </BarChart>
      </ResponsiveContainer>
    </FillBox>
  );
}

/** Takes the remaining height of a flex column card (at least ``minHeight``) so charts never leave blank space. */
export function FillBox({ minHeight, children, className }: { minHeight: number; children: ReactNode; className?: string }) {
  return (
    <div className={cn("relative min-w-0 flex-1", className)} style={{ minHeight }}>
      <div className="absolute inset-0">{children}</div>
    </div>
  );
}
