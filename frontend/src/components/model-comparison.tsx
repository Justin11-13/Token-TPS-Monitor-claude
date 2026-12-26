import { useMemo, useState } from "react";
import {
  CartesianGrid,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Symbols,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { Tooltip as ModelHint, TooltipContent as ModelHintContent, TooltipTrigger as ModelHintTrigger } from "@/components/ui/tooltip";
import { Panel, PROVIDER_META, QualityBadge } from "@/components/common";
import { fmtInt, fmtTokens, fmtTps } from "@/lib/format";
import { comparisonSeries, METRIC_LABEL, MIN_OPTIONS, symbolFor, type Point } from "@/lib/model-series";
import type { BenchmarkGroup, ProviderId, Quality } from "@/lib/types";
import { cn } from "@/lib/utils";
import { PointHoverTarget } from "@/components/point-hover-target";

export function EffortGlyph({ effort, color = "var(--muted-foreground)", size = 60 }: { effort: string; color?: string; size?: number }) {
  const s = symbolFor(effort);
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" className="shrink-0">
      <Symbols cx={7} cy={7} type={s.type} size={size} fill={s.hollow ? "none" : color} stroke={color} strokeWidth={s.hollow ? 1.5 : 0} />
    </svg>
  );
}

/** One line per model, one point per effort: median TPS vs median output size of the samples. */
export function ModelComparison({ groups, metric }: { groups: BenchmarkGroup[]; metric: string }) {
  const [minSamples, setMinSamples] = useState(1);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  const { series, allEfforts } = useMemo(() => comparisonSeries(groups, minSamples), [groups, minSamples]);

  const visible = series.filter((s) => s.points.length && !hidden.has(s.key));
  const pointCount = visible.reduce((n, s) => n + s.points.length, 0);
  const hoverPoints = visible.flatMap((s) => s.points);
  const toggle = (key: string) =>
    setHidden((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <Panel
      title="Model comparison"
      description={<span className="block max-w-xs">One line per model · one point per effort · Median {METRIC_LABEL[metric] ?? metric}</span>}
      action={
        <select
          value={minSamples}
          onChange={(e) => setMinSamples(Number(e.target.value))}
          className="h-10 max-w-full rounded-xl border bg-card px-2.5 text-xs"
          aria-label="Minimum samples per point"
        >
          {MIN_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n}+ samples / point
            </option>
          ))}
        </select>
      }
    >

      <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
        <span className="font-medium text-foreground">Point = Model + Effort</span>
        {allEfforts.map((e) => (
          <span key={e} className="flex items-center gap-1.5">
            <EffortGlyph effort={e} />
            {e}
          </span>
        ))}
        <span className="flex items-center gap-1.5">
          <svg width={22} height={6} className="shrink-0">
            <line x1={1} y1={3} x2={21} y2={3} stroke="currentColor" strokeWidth={1.5} strokeDasharray="4 3" />
          </svg>
          dashed = estimated timing
        </span>
        <span className="ml-auto">{visible.length} models · {pointCount} points</span>
        {series.some((s) => s.points.length && hidden.has(s.key)) && (
          <button type="button" onClick={() => setHidden(new Set())} className="min-h-9 rounded-lg px-2 text-primary hover:bg-secondary" aria-label="Show all models">
            Show all
          </button>
        )}
      </div>

      {pointCount === 0 ? (
        <div className="mt-4 flex min-h-[220px] items-center justify-center rounded-xl border border-dashed px-4 text-center text-xs text-muted-foreground">
          {series.some((s) => s.points.length) ? "All models are hidden." : `No point has ${minSamples}+ samples for this metric and range.`}
        </div>
      ) : (
        <div className="mt-3 h-[260px] min-w-0 sm:h-[320px] lg:h-[360px]" role="region" aria-label="Model comparison chart">
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 12, right: 16, bottom: 28, left: 8 }}>
              <CartesianGrid strokeDasharray="3 4" />
              <XAxis
                type="number"
                dataKey="x"
                name="Median output tokens"
                tickFormatter={(v: number) => fmtTokens(v, 1)}
                tickLine={false}
                axisLine={{ stroke: "var(--border)" }}
                domain={[0, "auto"]}
                label={{ value: "Median Output Tokens", position: "insideBottom", offset: -16, className: "fill-muted-foreground text-[11px]" }}
              />
              <YAxis
                type="number"
                dataKey="y"
                name="Median TPS"
                tickLine={false}
                axisLine={{ stroke: "var(--border)" }}
                width={52}
                domain={[0, "auto"]}
                label={{ value: "Median TPS (tok/s)", angle: -90, position: "insideLeft", offset: 10, className: "fill-muted-foreground text-[11px]" }}
              />
              <ZAxis range={[90, 90]} />
              <Tooltip
                cursor={{ strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as (Point & { model: string; provider: ProviderId; color: string }) | undefined;
                  if (!active || !p) return null;
                  const q: Quality = p.quality.Measured ? "Measured" : p.quality.Estimated ? "Estimated" : "Partial";
                  return (
                    <div className="w-60 max-w-[calc(100vw-64px)] rounded-xl border bg-popover/95 px-3 py-2.5 text-xs shadow-xl backdrop-blur">
                      <div className="flex items-center gap-2">
                        <EffortGlyph effort={p.effort} color={p.color} size={70} />
                        <span className="min-w-0 font-mono font-semibold [overflow-wrap:anywhere]">{p.model}</span>
                      </div>
                      <div className="mt-1 text-muted-foreground">
                        {PROVIDER_META[p.provider].label} · effort {p.effort}
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-0.5">
                        <span className="text-muted-foreground">Median TPS</span>
                        <span className="num text-right font-semibold">{fmtTps(p.y)}</span>
                        <span className="text-muted-foreground">P90 TPS</span>
                        <span className="num text-right">{fmtTps(p.p90)}</span>
                        <span className="text-muted-foreground">Median output</span>
                        <span className="num text-right">{fmtTokens(p.x)}</span>
                        <span className="text-muted-foreground">Samples</span>
                        <span className="num text-right">{fmtInt(p.samples)}</span>
                      </div>
                      <div className="mt-2">
                        <QualityBadge quality={q} />
                      </div>
                    </div>
                  );
                }}
              />
              {visible.map((s) => (
                <Scatter
                  key={s.key}
                  name={s.model}
                  data={s.points.map((p) => ({ ...p, model: s.model, provider: s.provider, color: s.color }))}
                  line={{ stroke: s.color, strokeWidth: 2, strokeDasharray: s.estimated ? "6 4" : undefined }}
                  lineType="joint"
                  isAnimationActive={false}
                  shape={(props: { cx?: number; cy?: number; payload?: Point }) => {
                    const sym = symbolFor(props.payload?.effort ?? "Unknown");
                    return (
                      <PointHoverTarget cx={props.cx} cy={props.cy} points={hoverPoints} color={s.color}>
                        <Symbols
                          cx={props.cx}
                          cy={props.cy}
                          type={sym.type}
                          size={90}
                          fill={sym.hollow ? "var(--card)" : s.color}
                          stroke={s.color}
                          strokeWidth={sym.hollow ? 2 : 1}
                        />
                      </PointHoverTarget>
                    );
                  }}
                />
              ))}
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="mt-4 grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5" role="group" aria-label="Models shown in chart">
        {series.map((s) => {
          const empty = s.points.length === 0;
          const off = hidden.has(s.key);
          return (
            <ModelHint key={s.key}>
              <ModelHintTrigger asChild>
                <button
                  type="button"
                  disabled={empty}
                  aria-label={s.model}
                  aria-pressed={!off && !empty}
                  onClick={() => toggle(s.key)}
                  className={cn("model-legend-button min-h-12 min-w-0 rounded-xl border p-2.5 text-left transition-colors", (empty || off) ? "border-dashed bg-transparent text-muted-foreground" : "bg-secondary/40", !empty && "hover:bg-secondary/70")}
                  title={empty ? "No comparable samples" : off ? "Show" : "Hide"}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ background: s.color, boxShadow: `0 0 0 3px color-mix(in oklch, ${s.color} 22%, transparent)` }}
                    />
                    <span className={cn("line-clamp-2 min-w-0 font-mono text-[11px] leading-relaxed font-semibold [overflow-wrap:anywhere]", off && "line-through opacity-50")}>{s.model}</span>
                  </div>
                  <div className="mt-1 pl-[18px] text-[10px] text-muted-foreground [overflow-wrap:anywhere]">
                    {empty ? "No comparable samples" : `Effort: ${s.efforts.join(", ")}`}
                  </div>
                </button>
              </ModelHintTrigger>
              <ModelHintContent className="max-w-[min(20rem,calc(100vw-48px))] [overflow-wrap:anywhere]">{s.model}</ModelHintContent>
            </ModelHint>
          );
        })}
      </div>

    </Panel>
  );
}
