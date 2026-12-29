import { chinese, tr } from "@/lib/language";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BookOpen, SlidersHorizontal, ChevronDown, ChevronsUpDown } from "lucide-react";
import { useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useLocation } from "react-router";
import {
  CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Symbols, Tooltip as ChartTooltip, useXAxisScale, useYAxisScale,
  XAxis, YAxis, ZAxis,
} from "recharts";
import { PROVIDER_META } from "@/components/common";
import { PointHoverTarget } from "@/components/point-hover-target";
import { PerformanceChart } from "./performance-chart";
import { api } from "@/lib/api";
import { chartGroups, excludedReasons, groupsByMethod, METHOD_TITLES, METRICS } from "@/lib/benchmark-view";
import { useFilters } from "@/lib/filters";
import { fmtDuration, fmtInt, fmtMs, fmtPct, fmtTokens, fmtTps, reasonLabel } from "@/lib/format";
import { comparisonSeries, METRIC_LABEL, MIN_OPTIONS, symbolFor, type ModelSeries, type Point } from "@/lib/model-series";
import type { Benchmark, BenchmarkGroup, ProviderId, Quality } from "@/lib/types";
import { useFlip } from "../motion";
import {
  Button, buttonClass, Collapse, Dot, Empty, Fact, Loading, ModelId, PageHead, Picker, Problem, Roll, Section, Segmented, Trust,
} from "../ui";

const includeMethod = (g: BenchmarkGroup) => !g.method.endsWith(".quick.speedtest");

const GROUPINGS = [
  { value: "model", label: tr("Model") },
  { value: "model_effort", label: "+ Effort" },
  { value: "model_effort_speed", label: "+ Speed", name: "+ Effort + Speed" },
];

const QUALITIES: Quality[] = ["Measured", "Estimated", "Partial"];

const colorOf = (provider: ProviderId) => PROVIDER_META[provider].color;

function bestQuality(q: Partial<Record<Quality, number>>): Quality {
  return q.Measured ? "Measured" : q.Estimated ? "Estimated" : q.Partial ? "Partial" : "Unavailable";
}

/* ---------- Comparison chart ---------- */

function EffortGlyph({ effort }: { effort: string }) {
  const { type, hollow } = symbolFor(effort);
  const color = "var(--muted-foreground)";
  return (
    <svg width={14} height={14} viewBox="0 0 14 14" className="shrink-0" aria-hidden="true">
      <Symbols cx={7} cy={7} type={type} size={60} fill={hollow ? "none" : color} stroke={color} strokeWidth={hollow ? 1.5 : 0} />
    </svg>
  );
}

type PlotPoint = Point & { model: string; provider: ProviderId; estimated: boolean };

function PointReadout({ p }: { p: PlotPoint }) {
  return (
    <div className="g-readout">
      <p className="g-model">{p.model}</p>
      <p>{PROVIDER_META[p.provider].label}, effort {p.effort}</p>
      <table>
        <tbody>
          <tr><td className="num">{fmtTps(p.y)}</td><th scope="row">{tr("Median tok/s")}</th></tr>
          <tr><td className="num">{fmtTps(p.p90)}</td><th scope="row">{tr("P90 tok/s")}</th></tr>
          <tr><td className="num">{fmtTokens(p.x)}</td><th scope="row">{tr("Median output")}</th></tr>
          <tr><td className="num">{fmtInt(p.samples)}</td><th scope="row">{tr("Samples,")} {bestQuality(p.quality).toLowerCase()}</th></tr>
        </tbody>
      </table>
    </div>
  );
}

interface Box { left: number; right: number; top: number; bottom: number }

const overlaps = (a: Box, b: Box) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** Names each line at its last point, on the side that crosses fewer lines. A name with no clear place is left to the chips, the tooltip and hover. */
function EndLabels({ visible, lit }: { visible: ModelSeries[]; lit: string | null }) {
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  if (!xScale || !yScale) return null;
  const at = (p: Point) => ({ x: Number(xScale(p.x)), y: Number(yScale(p.y)) });
  const taken: Box[] = visible.flatMap((s) => s.points.map(at)).map(({ x, y }) => ({ left: x - 8, right: x + 8, top: y - 8, bottom: y + 8 }));
  // Every line as a row of dots 6px apart, enough to tell which side of a point is clearer.
  const strokes = visible.flatMap((s) => s.points.slice(1).flatMap((p, i) => {
    const from = at(s.points[i]);
    const to = at(p);
    const steps = Math.max(1, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / 6));
    return Array.from({ length: steps }, (_, n) => ({ x: from.x + ((to.x - from.x) * n) / steps, y: from.y + ((to.y - from.y) * n) / steps }));
  }));
  const names = visible
    .filter((s) => lit === null || s.key === lit)
    .map((s) => ({ s, ...at(s.points[s.points.length - 1]) }))
    .sort((a, b) => a.y - b.y);
  return (
    <g pointerEvents="none">
      {names.map(({ s, x, y }) => {
        const text = s.model.length > 26 ? `${s.model.slice(0, 25)}…` : s.model;
        const width = text.length * 6.7;
        const box = (baseline: number): Box => ({ left: x - width, right: x + 6, top: baseline - 11, bottom: baseline + 3 });
        const crossed = (baseline: number) => {
          const { left, right, top, bottom } = box(baseline);
          return strokes.filter((dot) => dot.x > left && dot.x < right && dot.y > top && dot.y < bottom).length;
        };
        const clear = [y - 12, y + 21]
          .filter((baseline) => !taken.some((other) => overlaps(other, box(baseline))) && crossed(baseline) < 8)
          .sort((a, b) => crossed(a) - crossed(b));
        if (!clear.length && lit === null) return null;
        const baseline = clear[0] ?? y - 12;
        taken.push(box(baseline));
        return <text key={s.key} x={x + 6} y={baseline} textAnchor="end" className="g-point-label">{text}</text>;
      })}
    </g>
  );
}

function Comparison({ groups, metric, stale }: { groups: BenchmarkGroup[]; metric: string; stale: boolean }) {
  const [minSamples, setMinSamples] = useState("1");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [focus, setFocus] = useState<string | null>(null);
  const { series, allEfforts } = useMemo(() => comparisonSeries(groups, Number(minSamples)), [groups, minSamples]);
  const drawable = series.filter((s) => s.points.length);
  const visible = drawable.filter((s) => !hidden.has(s.key));
  const points = visible.flatMap((s) => s.points);
  const lit = visible.some((s) => s.key === focus) ? focus : null;
  const toggle = (key: string) => setHidden((cur) => {
    const next = new Set(cur);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  return (
    <section className="g-stage" aria-label={tr("Model comparison")} data-stale={stale}>
      <div className="g-stage-head">
        <div>
          <h2 className="g-stage-title">{METRIC_LABEL[metric] ?? metric} by answer size</h2>
          <p className="g-quiet">{tr("One line per model, one point per effort level. Higher is faster, further right is longer output.")}</p>
        </div>
        <div className="g-stage-side">
          <Picker
            label={tr("Minimum samples per point")}
            value={minSamples}
            onChange={setMinSamples}
            align="end"
            groups={[{ options: MIN_OPTIONS.map((n) => ({ value: String(n), label: `${n}+ samples / point` })) }]}
          />
        </div>
      </div>
      {points.length === 0 ? (
        <Empty title={drawable.length ? tr("All models are hidden") : `No point has ${minSamples}+ samples for this metric and range`} />
      ) : (
        <div className="g-plot g-scatter" role="region" aria-label={tr("Model comparison chart")} data-focus={lit !== null}>
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 16, right: 20, bottom: 26, left: 4 }}>
              <CartesianGrid />
              <XAxis type="number" dataKey="x" name={tr("Median output tokens")} tickFormatter={(v: number) => fmtTokens(v, 1)} tickLine={false} axisLine={false} domain={[0, "auto"]} label={{ value: tr("Median output tokens"), position: "insideBottom", offset: -16 }} />
              <YAxis type="number" dataKey="y" name={tr("Median TPS")} tickLine={false} axisLine={false} width={52} domain={[0, "auto"]} label={{ value: tr("Median tok/s"), angle: -90, position: "insideLeft", offset: 12 }} />
              <ZAxis range={[90, 90]} />
              <ChartTooltip
                cursor={false}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as PlotPoint | undefined;
                  return active && p ? <PointReadout p={p} /> : null;
                }}
              />
              {visible.map((s) => (
                <Scatter
                  key={`${s.key}|${s.points.map((p) => `${p.x},${p.y}`).join("|")}`}
                  name={s.model}
                  className={lit === s.key ? "is-lit" : undefined}
                  data={s.points.map((p) => ({ ...p, model: s.model, provider: s.provider, estimated: s.estimated }))}
                  line={{ stroke: colorOf(s.provider), strokeWidth: 2, strokeDasharray: s.estimated ? "6 4" : undefined }}
                  lineType="joint"
                  isAnimationActive={false}
                  shape={(props: { cx?: number; cy?: number; payload?: Point }) => {
                    const sym = symbolFor(props.payload?.effort ?? "Unknown");
                    const color = colorOf(s.provider);
                    return (
                      <PointHoverTarget cx={props.cx} cy={props.cy} points={points} color={color}>
                        <Symbols cx={props.cx} cy={props.cy} type={sym.type} size={90} fill={sym.hollow ? "var(--plot-surface)" : color} stroke={color} strokeOpacity={sym.hollow ? 1 : 0.18} strokeWidth={sym.hollow ? 2 : 6} paintOrder="stroke" strokeLinejoin="round" />
                      </PointHoverTarget>
                    );
                  }}
                />
              ))}
              <EndLabels visible={visible} lit={lit} />
            </ScatterChart>
          </ResponsiveContainer>
        </div>
      )}
      <div className="g-key">
        {allEfforts.map((e) => <span key={e}><EffortGlyph effort={e} />{e}</span>)}
        <span><svg width={22} height={6} aria-hidden="true"><line x1={1} y1={3} x2={21} y2={3} stroke="currentColor" strokeWidth={2} strokeDasharray="5 3" /></svg>{tr("estimated timing")}</span>
        <span className="g-key-count">{visible.length} {tr("models,")} {points.length} {tr("points")}</span>
        {hidden.size > 0 && <Button variant="quiet" aria-label={tr("Show all models")} onClick={() => setHidden(new Set())}>{tr("Show all")}</Button>}
      </div>
      <div className="g-models" role="group" aria-label={tr("Models shown in chart")} onPointerLeave={() => setFocus(null)}>
        {series.map((s) => {
          const empty = !s.points.length;
          const on = !empty && !hidden.has(s.key);
          return (
            <button
              key={s.key}
              type="button"
              className="g-model-chip"
              aria-label={s.model}
              aria-pressed={on}
              disabled={empty}
              data-press
              data-lit
              title={empty ? tr("No comparable samples") : on ? tr("Hide from chart") : tr("Show in chart")}
              onClick={() => toggle(s.key)}
              onPointerEnter={() => setFocus(s.key)}
              onFocus={() => setFocus(s.key)}
              onBlur={() => setFocus(null)}
            >
              <Dot provider={s.provider} />
              <span className="g-model">{s.model}</span>
              <span className="text-muted-foreground">{empty ? "no samples" : s.efforts.join(", ")}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/* ---------- Speed lanes ---------- */

/** 0 to the section maximum: the fill reaches P90, the dot marks the median and the thin line the average. */
function Distribution({ g, max }: { g: BenchmarkGroup; max: number }) {
  const { median, p90, avg } = g.tps;
  if (median === null) return <span className="text-muted-foreground">N/A</span>;
  const at = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <span
      className="g-range"
      role="img"
      aria-label={`Median ${fmtTps(median)}, average ${fmtTps(avg)}, P90 ${fmtTps(p90)} tokens per second`}
      style={{ "--p90": at(p90 ?? median), "--median": at(median), "--avg": at(avg ?? median), "--c": colorOf(g.provider) } as CSSProperties}
    >
      <span className="g-range-fill" />
      {avg !== null && avg !== median && <span className="g-range-avg" />}
      <span className="g-range-median" />
    </span>
  );
}

function SpeedLane({ id, g, max, minSamples, open, onToggle }: { id: string; g: BenchmarkGroup; max: number; minSamples: number; open: boolean; onToggle: () => void }) {
  const details = useId();
  const variant = chinese
    ? [g.effort !== undefined && `推理强度 ${g.effort ?? "未知"}`, g.speed !== undefined && `速度模式 ${g.speed ?? "未知"}`].filter(Boolean).join(" · ")
    : [g.effort !== undefined && `${g.effort ?? "unknown"} effort`, g.speed !== undefined && `${g.speed ?? "unknown"} speed`].filter(Boolean).join(", ");
  return (
    <li data-flip={id} data-open={open} className="g-speed">
      <button type="button" className="g-speed-row" aria-expanded={open} aria-controls={details} onClick={onToggle} data-press data-lit>
        <span className="g-speed-name">
          <ModelId model={g.model} mixed={g.model_mixed} />
          {variant && <span className="text-muted-foreground">{variant}</span>}
        </span>
        <Distribution g={g} max={max} />
        <span className="g-speed-value"><Roll text={fmtTps(g.tps.median)} /></span>
        <span className="g-speed-samples" data-low={g.low_sample}>
          {fmtInt(g.samples)} {chinese ? "个样本" : g.samples === 1 ? "sample" : "samples"}{g.low_sample && <span>{chinese ? `少于 ${minSamples} 个，仅供参考` : `under ${minSamples}, unreliable`}</span>}
        </span>
        <ChevronDown className="g-chevron" aria-hidden="true" />
      </button>
      <Collapse open={open} id={details}>
        <dl className="g-facts is-details">
          <Fact label={tr("Average")}>{fmtTps(g.tps.avg)} tok/s</Fact>
          <Fact label="P90">{fmtTps(g.tps.p90)} tok/s</Fact>
          <Fact label={tr("Weighted")}>{fmtTps(g.tps.weighted)} tok/s</Fact>
          <Fact label={tr("First token (median)")}>{g.ttft_ms.samples ? fmtMs(g.ttft_ms.median) : "N/A"}</Fact>
          <Fact label={tr("Average time")}>{fmtDuration(g.avg_duration_s)}</Fact>
          <Fact label={tr("Output")}>{fmtTokens(g.output_tokens)}</Fact>
          <Fact label={tr("Requests")}>{fmtInt(g.requests)}</Fact>
          <Fact label={tr("Cache hit")}>{fmtPct(g.cache_hit_rate)}</Fact>
          <Fact label={tr("Data quality")}>{Object.entries(g.quality).map(([q, n]) => `${q} ${fmtInt(n)}`).join(", ") || "N/A"}</Fact>
        </dl>
      </Collapse>
    </li>
  );
}

function MethodSection({ method, groups, minSamples }: { method: string; groups: BenchmarkGroup[]; minSamples: number }) {
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const meta = METHOD_TITLES[method] ?? { title: method, desc: "" };
  const shown = groups.filter((g) => g.samples > 0);
  const max = Math.max(1, ...shown.map((g) => g.tps.p90 ?? g.tps.median ?? 0));
  const excluded = Object.entries(excludedReasons(groups)).sort((a, b) => b[1] - a[1]);
  const ids = shown.map((g) => [g.model_mixed ? "mixed" : g.model, g.effort, g.speed].join("|"));
  const allOpen = ids.length > 0 && ids.every((id) => open.has(id));
  useFlip(list, groups);
  return (
    <Section
      title={<span className="g-inline"><Dot provider={groups[0].provider} />{meta.title}</span>}
      note={meta.desc}
      action={shown.length > 0 && (
        <Button variant="quiet" onClick={() => setOpen(allOpen ? new Set() : new Set(ids))}><ChevronsUpDown aria-hidden="true" />{allOpen ? tr("Hide details") : tr("Show all details")}</Button>
      )}
      flush
    >
      {shown.length === 0 ? <Empty title={tr("No turns with valid timing in this range")} /> : (
        <>
          <ul ref={list} className="g-speeds" aria-label={`${meta.title} statistics`}>
            {shown.map((g, i) => (
              <SpeedLane
                key={ids[i]}
                id={ids[i]}
                g={g}
                max={max}
                minSamples={minSamples}
                open={open.has(ids[i])}
                onToggle={() => setOpen((cur) => {
                  const next = new Set(cur);
                  if (!next.delete(ids[i])) next.add(ids[i]);
                  return next;
                })}
              />
            ))}
          </ul>
          <p className="g-scale">0–{fmtTps(max)} tok/s · {tr("Dot = median · Line = average · Bar end = P90")}</p>
        </>
      )}
      {excluded.length > 0 && (
        <p className="g-scale">
          {groups.length > shown.length && `${groups.length - shown.length} group(s) have no valid samples. `}
          {tr("Excluded turns:")} {excluded.map(([k, v]) => `${reasonLabel(k)} (${v})`).join(", ")}
        </p>
      )}
    </Section>
  );
}

/* ---------- What a provider's logs cannot show ---------- */

/** Says why a provider is not in the list, and where it can be compared instead. */
function NotListed({ provider, metric, note, onEndToEnd }: { provider: ProviderId; metric: string; note: string; onEndToEnd: () => void }) {
  const { search } = useLocation();
  const { label } = PROVIDER_META[provider];
  const name = METRICS.find((m) => m.value === metric)?.label ?? metric;
  return (
    <Section title={<span className="g-inline"><Dot provider={provider} />{label} has no {name} here</span>} note={`${note[0].toUpperCase()}${note.slice(1)}.`}>
      <p>{label}'s own logs only record when a whole task ends, so its tasks can be compared by End-to-End TPS. A Speed Test times the stream itself and adds {label} to this list too.</p>
      <div className="g-actions">
        <Button variant="ink" onClick={onEndToEnd}>{tr("Show End-to-End")}</Button>
        <Link to={{ pathname: "/speedtest", search }} className={buttonClass()} data-press data-lit>{tr("Open Speed Test")}</Link>
      </div>
    </Section>
  );
}

/* ---------- Page ---------- */

const GUIDE: { title: string; text: string }[] = [
  { title: tr("Generation"), text: tr("Output ÷ time after the first streamed output. Closest to the model's own speed.") },
  { title: tr("Request"), text: tr("Also counts the wait for the first token.") },
  { title: tr("End-to-End"), text: tr("The whole task, including tools and your approvals. Always the lowest.") },
  { title: tr("Median and P90"), text: tr("Compare medians. P90 is the fast end. Weighted is all output ÷ all time.") },
  { title: tr("Compare fairly"), text: tr("Only compare rows in the same section, with the same effort and speed. These are real mixed tasks, not a lab ranking. For a controlled test use Speed Test.") },
  { title: tr("Trust levels"), text: tr("Measured: exact provider timing. Estimated: real data with timing derived from log timestamps. Partial: incomplete evidence, left out by default.") },
];

function Availability({ data }: { data: Benchmark["availability"] }) {
  const { filters } = useFilters();
  return (
    <Section title={tr("Metric availability")} note={tr("What each provider's local data can support today")}>
      <div className="g-split is-even">
        {(Object.keys(data) as ProviderId[]).filter((p) => filters.provider === "all" || filters.provider === p).map((p) => (
          <div key={p}>
            <h3><Dot provider={p} />{PROVIDER_META[p].label}</h3>
            <ul className="g-list">
              {Object.entries(data[p]).map(([metric, info]) => (
                <li key={metric}>
                  <div><strong className="capitalize">{metric.replace(/_/g, "-")}</strong><p>{info.note}</p></div>
                  <Trust quality={info.quality} />
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}

export function BenchmarkView() {
  const { filters } = useFilters();
  const [chosen, setMetric] = useState<string | null>(null);
  // Claude's logs have no first-token time, so Generation would open on an empty list.
  const metric = chosen ?? (filters.provider === "claude" ? "end_to_end" : "generation");
  const [advanced, setAdvanced] = useState(false);
  const [grouping, setGrouping] = useState("model_effort_speed");
  const [qualities, setQualities] = useState<Quality[]>(["Measured", "Estimated"]);
  const [guide, setGuide] = useState(false);
  const guideId = useId();
  const params = {
    ...filters,
    grouping,
    metric,
    quality: qualities.join(","),
  };
  const q = useQuery({ queryKey: ["benchmarks", params], queryFn: () => api.benchmarks(params), placeholderData: keepPreviousData });
  const comparisonParams = { ...params, grouping: "model_effort" };
  const comparison = useQuery({ queryKey: ["benchmarks", comparisonParams], queryFn: () => api.benchmarks(comparisonParams), placeholderData: keepPreviousData });
  const visibleGroups = useMemo(() => comparison.data?.groups.filter(includeMethod) ?? [], [comparison.data]);
  const drawn = useMemo(() => chartGroups(visibleGroups), [visibleGroups]);
  const sections = useMemo(() => groupsByMethod(q.data?.groups.filter(includeMethod) ?? []), [q.data]);
  const notListed = q.data && !q.isPlaceholderData && !filters.project && !filters.model
    ? (Object.keys(PROVIDER_META) as ProviderId[]).filter((p) => (filters.provider === "all" || filters.provider === p)
        && q.data.availability[p]?.[metric]?.quality === "Unavailable" && !q.data.groups.some((g) => includeMethod(g) && g.provider === p && g.samples > 0))
    : [];
  const toggleQuality = (x: Quality) =>
    setQualities((cur) => (cur.includes(x) ? (cur.length > 1 ? cur.filter((c) => c !== x) : cur) : [...cur, x]));

  return (
    <>
      <div>
        <PageHead
          title={tr("Model Benchmark")}
          actions={<>
            <Button aria-expanded={guide} aria-controls={guideId} onClick={() => setGuide(!guide)}><BookOpen aria-hidden="true" />{tr("How to read")}</Button>
            <Button aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><SlidersHorizontal aria-hidden="true" />{tr("Advanced")}</Button>
          </>}
        />
        <Collapse open={guide} id={guideId}>
          <dl className="g-guide">{GUIDE.map((g) => <div key={g.title}><dt>{g.title}</dt><dd>{g.text}</dd></div>)}</dl>
        </Collapse>
      </div>

      {advanced && (
          <div className="g-deck">
            <Segmented label={tr("Timing")} value={metric} onChange={setMetric} options={METRICS.map((m) => ({ value: m.value as string, label: m.short, name: m.label as string, hint: m.hint as string }))} />
            <Segmented label={tr("Group by")} value={grouping} onChange={setGrouping} options={GROUPINGS} />
            <div className="g-checks" role="group" aria-label={tr("Data quality")}>
              {QUALITIES.map((x) => (
                <button key={x} type="button" aria-pressed={qualities.includes(x)} onClick={() => toggleQuality(x)} data-press data-lit><Trust quality={x} /></button>
              ))}
            </div>
          </div>
      )}


      {!advanced && <PerformanceChart filters={filters} groups={comparison.isPlaceholderData ? [] : visibleGroups} />}
      {advanced && comparison.data && drawn.some((g) => g.samples > 0) && <Comparison groups={drawn} metric={comparison.data.metric} stale={comparison.isPlaceholderData} />}
      {q.isLoading && <Loading />}
      {q.isError && <Problem error={q.error} />}
      {q.data && (
        <>
          {sections.length === 0 && notListed.length === 0 && (
            <Section>
              <Empty title={tr("No samples for this metric in this range")}>{tr("Open Advanced to change timing or data quality.")}</Empty>
            </Section>
          )}
          {sections.map(([method, groups]) => <MethodSection key={method} method={method} groups={groups} minSamples={q.data.min_samples} />)}
          {notListed.map((p) => (
            <NotListed key={p} provider={p} metric={metric} note={q.data.availability[p][metric].note} onEndToEnd={() => setMetric("end_to_end")} />
          ))}
          {advanced && <Availability data={q.data.availability} />}
          <p className="g-foot">
            {q.data.caveat} {tr("Averages are arithmetic means; median and P90 use type-7 interpolation. Groups below")} {q.data.min_samples} samples
            are flagged. Turns that span several models are listed as “Mixed models” and never split by output share.
          </p>
        </>
      )}
    </>
  );
}
