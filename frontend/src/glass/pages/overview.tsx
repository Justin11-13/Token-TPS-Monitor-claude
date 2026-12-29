import "./dashboard.css";
import { chinese, tr } from "@/lib/language";
import { useTimezone } from "@/hooks/useTimezone";
import { QuotaHistoryLink } from "./quota-history";
import { TodayAgents } from "../timeline";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import type { SeriesDef } from "@/lib/series";
import { PartialMark, PROVIDER_META } from "@/components/common";
import { api } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtDateTime, fmtDuration, fmtInt, fmtMs, fmtPct, fmtPercentValue, fmtRelative, fmtTokens, fmtTps, reasonLabel } from "@/lib/format";
import { currentCodexQuotas, PERIODS, providersInScope } from "@/lib/overview-view";
import type { ModelUsage, Overview, ProviderId, QuotaItem, Quotas, TokenAgg, TpsGroup } from "@/lib/types";
import { BarPlot, Legend, LinePlot, PlotReflection } from "../charts";
import { SetupGuide } from "../cli-setup";
import { useFlip } from "../motion";
import { Dot, Loading, ModelId, PageHead, Plate, Problem, Roll, Section, Segmented, TableFrame, Trust, Tube } from "../ui";

const hourTick = (v: string) => `${v}:00`;

type Metric = "processed_total" | "output";

const METRICS: { value: Metric; label: string }[] = [
  { value: "processed_total", label: tr("Processed") },
  { value: "output", label: tr("Output") },
];

function SpeedPlate({ provider, group }: { provider: ProviderId; group: TpsGroup | undefined }) {
  const quality = !group?.samples ? "Unavailable" : group.quality.Measured ? "Measured" : group.quality.Estimated ? "Estimated" : "Unavailable";
  return (
    <Plate
      label={<><Dot provider={provider} />{PROVIDER_META[provider].label} {tr("task speed, 7 days")}</>}
      value={fmtTps(group?.median)}
      unit="tok/s"
      trust={<Trust quality={quality} hint={group?.label} compact />}
    >
      {tr("Median output ÷ whole task time")}
    </Plate>
  );
}

function QuotaTube({ q, provider }: { q: QuotaItem; provider: ProviderId }) {
  const stale = q.state !== "Official/Observed";
  const used = q.used_percent;
  const color = used !== null && used >= 90 ? "var(--destructive)" : PROVIDER_META[provider].color;
  const hasBalance = q.remaining_percent != null;
  const name = chinese && q.window_minutes
    ? (q.window_minutes % 1440 === 0 ? `${q.window_minutes / 1440} 天额度` : `${q.window_minutes / 60} 小时额度`)
    : `${q.window_label ?? q.limit_id} window`;
  const remaining = chinese ? `剩余 ${fmtPercentValue(q.remaining_percent)}` : `${fmtPercentValue(q.remaining_percent)} remaining`;
  const outcome = used === null ? (q.status === "rejected" ? "limit reached" : q.status ?? "observed") : `${fmtPercentValue(used)} used`;
  return (
    <div className="g-quota" title={reasonLabel(q.stale_reason)}>
      <div className="g-quota-head">
        <span>{name}</span>
        <span className="dash-balance">
          {hasBalance && used != null && <small>{chinese ? "已用 " : ""}{fmtPercentValue(used)}{chinese ? "" : " used"}</small>}
          <strong>{hasBalance ? remaining : outcome}</strong>
        </span>
      </div>
      <Tube value={hasBalance ? q.remaining_percent : used} color={color} dim={stale} label={`${name}: ${hasBalance ? remaining : outcome}${stale ? ", stale" : ""}`} />
      {q.window_minutes === 300 && hasBalance && <FiveHours q={q} />}
      <div className="g-quota-foot">
        <span>{tr("Resets")} {fmtRelative(q.resets_at)}</span>
        <span>{stale ? tr("Stale, seen") : tr("Seen")} {fmtRelative(q.observed_at)}</span>
        {q.window_minutes && q.used_percent != null ? <QuotaHistoryLink q={q} /> : null}
      </div>
    </div>
  );
}

function FiveHours({q}:{q:QuotaItem}) {
  const tz=useTimezone();
  const w=q.forecast;
  if(!w) return null;
  const t=w.tokens;
  const time=w.until_reset ? tr("Until reset") : w.seconds===0 ? tr("Exhausted") : fmtDuration(w.seconds);
  return <div className="ag-window">
    <div className="ag-budget">
      <div><small>{tr("Est. total tokens")}</small><strong>{fmtTokens(w.capacity)}</strong></div>
      <div><small>{tr("Est. tokens left")}</small><strong>{fmtTokens(w.remaining)}</strong></div>
      <div><small>{tr("At this pace")}</small><strong>{time}</strong></div>
    </div>
    <details><summary>{fmtPercentValue(w.initial_remaining)} → {fmtPercentValue(q.remaining_percent)} · {t?fmtInt(t.processed_total):"N/A"} {tr("processed")} {w.initial_remaining<100 ? (chinese ? "（部分记录）" : "(partial)") : ""}</summary>
    <p>{fmtDateTime(w.start,tz)} – {fmtDateTime(q.observed_at,tz)} · {tz}</p>
    {t && <p>{fmtInt(t.processed_input)} {tr("input including")} {fmtInt(t.cache_read)} {tr("cached ·")} {fmtInt(t.output)} {tr("Output")} · {fmtInt(t.requests)} {tr("Requests")}</p>}
    <p>{!w.fresh?"" + tr("Stale observation. Awaiting a fresh quota reading.") + " ":null}
      {w.basis==="current"?"" + tr("Projected from this cycle.") + " ":w.samples?"" + tr("Using the historical median.") + " ":"" + tr("Waiting for at least 5 points of usage.") + " "}
      {w.samples>0 && <>{tr("Median")} {fmtTokens(w.historical)} across {w.samples} full cycles. </>}
      {chinese ? `过去 ${fmtDuration(w.pace_seconds)} 用了 ${w.points.toFixed(1)} 个百分点。` : `Pace · ${w.points.toFixed(1)} points over ${fmtDuration(w.pace_seconds)}.`}
    </p>
    <p>{tr("Estimated local processed tokens across all projects. Models, cache usage and activity on other devices can change this estimate.")}</p>
    </details>
  </div>;
}

function QuotaSection({ data }: { data: Quotas }) {
  const { filters } = useFilters();
  const codex = currentCodexQuotas(data);
  const claude = (data.providers.claude ?? []).slice(0, 2);
  const plan = codex[0]?.plan_type;
  return (
    <Section className="dash-quotas" title={tr("Quota windows")} note={chinese
      ? `来自服务商日志，超过 ${data.freshness_minutes} 分钟未更新将标为过期。`
      : `Provider readings · Stale after ${data.freshness_minutes} minutes`}>
      <div className="g-stack">
        {filters.provider !== "claude" && <div>
          <h3><Dot provider="codex" />Codex{plan && <span className="capitalize text-muted-foreground">{plan} {tr("plan")}</span>}</h3>
          {codex.length ? codex.map((q) => <QuotaTube key={`${q.limit_id}-${q.window_minutes}`} q={q} provider="codex" />) : <p className="g-quiet">{data.notes.codex ?? "No observation yet."}</p>}
        </div>}
        {filters.provider !== "codex" && <div>
          <h3><Dot provider="claude" />Claude</h3>
          {claude.map((q) => <QuotaTube key={q.limit_id} q={q} provider="claude" />)}
          <p className="g-quiet">{chinese && data.notes.claude?.startsWith("Claude Code does not persist") ? "Claude 本地日志不提供额度百分比，目前仅能记录触发限额的请求。" : data.notes.claude}</p>
        </div>}
      </div>
    </Section>
  );
}

function TopModels({ items }: { items: ModelUsage[] }) {
  const { search } = useLocation();
  const list = useRef<HTMLUListElement>(null);
  const top = items.slice(0, 6);
  const max = Math.max(1, ...top.map((m) => m.tokens.processed_total ?? 0));
  useFlip(list, items);
  return (
    <Section
      title={tr("Top models, 7 days")}
      note={tr("By processed tokens: input including cache, plus output")}
      action={<Link className="g-link" data-press to={{ pathname: "/benchmark", search }}>{tr("Compare speed")} <ArrowRight aria-hidden="true" /></Link>}
    >
      {top.length === 0 ? <p className="g-quiet">{tr("No usage in the last 7 days.")}</p> : (
        <ul ref={list} className="g-ranks">
          {top.map((m) => {
            const id = `${m.provider}|${m.model}`;
            const total = m.tokens.processed_total;
            return (
              <li key={id} data-flip={id}>
                <div>
                  <span className="g-rank-name"><Dot provider={m.provider} /><ModelId model={m.model} /></span>
                  <span className="num text-muted-foreground">{fmtTokens(m.tokens.output)} {chinese ? "输出" : "out"}</span>
                  <strong className="num"><Roll text={fmtTokens(total)} /></strong>
                </div>
                <Tube value={total === null ? null : (total / max) * 100} color={PROVIDER_META[m.provider].color} label={`${m.model ?? "Unknown model"}: ${fmtTokens(total)} processed`} className="is-thin" />
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

function TodaySpeed({ groups, providers }: { groups: TpsGroup[]; providers: ProviderId[] }) {
  return (
    <div className="g-stack dash-speed">
      {providers.map((p) => {
        const g = groups.find((x) => x.provider === p);
        return (
          <div key={p}>
            <h3><Dot provider={p} />{PROVIDER_META[p].label}<span className="text-muted-foreground">{g ? `${fmtInt(g.samples)} ${chinese ? "轮" : "turns"}` : (chinese ? "暂无记录" : "no turns")}</span></h3>
            <dl className="g-facts is-three">
              {([[tr("Median"), g?.median], ["P90", g?.p90], [tr("Weighted"), g?.weighted]] as const).map(([k, v]) => (
                <div key={k} className="g-fact"><dt>{k}</dt><dd><Roll text={fmtTps(v)} /></dd></div>
              ))}
            </dl>
            {p === "codex" && g?.ttft_median_ms != null && <p className="g-quiet">{tr("First token after")} {fmtMs(g.ttft_median_ms)} ({tr("Median")})</p>}
          </div>
        );
      })}
    </div>
  );
}

const COLUMNS: { key: keyof TokenAgg; label: string; title?: string }[] = [
  { key: "processed_total", label: tr("Processed"), title: tr("All tokens the model processed: input incl. cache + output") },
  { key: "fresh_input", label: tr("Fresh input"), title: tr("Input excluding cache reads/writes") },
  { key: "cache_read", label: tr("Cache read") },
  { key: "cache_write", label: tr("Cache write") },
  { key: "output", label: tr("Output") },
  { key: "reasoning", label: tr("Reasoning"), title: tr("Subset of output, never added again") },
  { key: "requests", label: tr("Requests") },
];

function PeriodTable({ data, providers }: { data: Overview; providers: ProviderId[] }) {
  const both = providers.length > 1;
  const scopes: (ProviderId | "all")[] = both ? ["all", ...providers] : providers;
  return (
    <TableFrame label={tr("Usage summary")}>
      <table className="g-table min-w-[860px]">
        <thead>
          <tr>
            <th>{tr("Period")}</th><th>{tr("Scope")}</th>
            {COLUMNS.map((c) => <th key={c.key} title={c.title} className="is-num">{c.label}</th>)}
            <th className="is-num" title={tr("Cache read ÷ processed input")}>{tr("Cache hit")}</th>
            <th className="is-num" title={tr("Usage with insufficient evidence, kept out of totals")}>{tr("Pending")}</th>
          </tr>
        </thead>
        <tbody>
          {PERIODS.flatMap((period) => scopes.map((p, i) => {
            const per = data.periods[period.key];
            const agg = per[p];
            return (
              <tr key={`${period.key}-${p}`} data-lead={i === 0}>
                <td>{i === 0 ? period.label : ""}</td>
                <td>{p === "all" ? tr("All") : <span className="g-inline"><Dot provider={p} />{PROVIDER_META[p].label}</span>}</td>
                {COLUMNS.map((c) => (
                  <td key={c.key} className="is-num">
                    {c.key === "requests" ? fmtInt(agg.requests) : <>{fmtTokens(agg[c.key] as number | null)}<PartialMark agg={agg} field={c.key as never} /></>}
                  </td>
                ))}
                <td className="is-num">{fmtPct(agg.cache_hit_rate)}</td>
                <td className="is-num">{i > 0 ? "" : per.pending.facts ? `${fmtTokens(per.pending.processed_total)} (${per.pending.facts})` : "—"}</td>
              </tr>
            );
          }))}
        </tbody>
      </table>
    </TableFrame>
  );
}

export function OverviewView() {
  const { filters } = useFilters();
  const providers = providersInScope(filters.provider);
  const [metric, setMetric] = useState<Metric>("processed_total");
  const q = useQuery({ queryKey: ["overview", filters], queryFn: () => api.overview(filters), refetchInterval: 60_000 });
  const data = q.data;
  const series = useMemo<SeriesDef[]>(() => providers.map((p) => ({ key: p, label: PROVIDER_META[p].label, color: PROVIDER_META[p].color })), [providers]);
  const trend = useMemo(() => (data?.trend.buckets ?? []).map((b) => {
    const row: Record<string, string | number> = { label: b.label.slice(5) };
    for (const p of providers) row[p] = Number(b.groups[p]?.[metric]) || 0;
    return row;
  }), [data?.trend.buckets, providers, metric]);
  const hourly = useMemo(() => (data?.today_hourly.buckets ?? []).map((b) => {
    const row: Record<string, string | number> = { label: b.label.slice(11, 13) };
    for (const p of providers) row[p] = Number(b.groups[p]?.output) || 0;
    return row;
  }), [data?.today_hourly.buckets, providers]);

  if (q.isLoading) return <><PageHead title={tr("Overview")} /><Loading label={tr("Loading overview")} /></>;
  if (q.isError || !data) return <><PageHead title={tr("Overview")} /><Problem error={q.error} /></>;

  const today = data.periods.today;
  const all = providers.length > 1 ? today.all : today[providers[0]];
  const other: Metric = metric === "output" ? "processed_total" : "output";
  const speeds = new Map(data.tps["7d"].groups.map((g) => [g.provider, g]));
  const totals = Object.fromEntries(providers.map((p) => [p, fmtTokens((data.trend.totals[p]?.[metric] as number | null | undefined) ?? 0)]));

  return (
    <>
      <PageHead title={tr("Overview")} actions={<span className="dash-updated">
        {data.timezone} · {chinese ? "更新于" : "Updated"} {fmtDateTime(data.now, data.timezone, { month: undefined, day: undefined, second: "2-digit" })}
      </span>} />
      <SetupGuide />

      <div className="dash-pair">
        <section className="g-stage" aria-label={tr("Token usage, last 14 days")}>
          <div className="g-stage-head">
            <div>
              <p className="g-hero-label">{chinese ? (metric === "output" ? "今日输出 Token" : "今日处理 Token") : `${metric === "output" ? tr("Output") : tr("Processed")} tokens today`}</p>
              <p className="g-hero"><Roll text={fmtTokens(all[metric])} /><PartialMark agg={all} field={metric} /></p>
              {providers.length > 1 && (
                <p className="g-hero-split">
                  {providers.map((p) => <span key={p}><Dot provider={p} />{PROVIDER_META[p].label} <strong className="num">{fmtTokens(today[p][metric])}</strong></span>)}
                </p>
              )}
            </div>
            <div className="g-stage-side">
              <Segmented label={tr("Chart metric")} value={metric} options={METRICS} onChange={setMetric} />
              <div className="dash-legend">
                <p className="g-quiet">{tr("14-day totals by provider")}</p>
                <Legend series={series} values={totals} />
              </div>
            </div>
          </div>
          <LinePlot rows={trend} series={series} height={256} />
          <div className="g-pool">
            <PlotReflection rows={trend} series={series} />
            <div className="g-plates">
              <Plate label={chinese ? (other === "output" ? "今日输出" : "今日处理量") : `${other === "output" ? tr("Output") : tr("Processed")} today`} value={fmtTokens(all[other])} unit="tokens">
                {all.reasoning !== null && all.output ? <>{chinese ? `推理 ${fmtTokens(all.reasoning)}，占输出的 ${fmtPct(all.reasoning / all.output, 0)}` : `${fmtTokens(all.reasoning)} reasoning, ${fmtPct(all.reasoning / all.output, 0)} of output`}<PartialMark agg={all} field="reasoning" /></> : `${fmtInt(all.requests)} ${chinese ? "次请求" : "requests"}`}
              </Plate>
              <Plate label={tr("Cache hit rate today")} value={fmtPct(all.cache_hit_rate)}>
                {chinese ? `缓存读取 ${fmtTokens(all.cache_read)} / 输入 ${fmtTokens(all.processed_input)}` : `${fmtTokens(all.cache_read)} of ${fmtTokens(all.processed_input)} input`}
              </Plate>
              {providers.map((p) => <SpeedPlate key={p} provider={p} group={speeds.get(p)} />)}
            </div>
          </div>
        </section>
        <QuotaSection data={data.quotas} />
        <div className="dash-today"><TodayAgents /></div>
      </div>
      <div className="dash-reports">
        <TopModels items={data.top_models} />
        <div className="dash-secondary">
          <Section title={tr("Today by hour")} note={tr("Output tokens from completed responses")}>
            <BarPlot rows={hourly} series={series} height={210} tick={hourTick} dense />
          </Section>
          <Section title={tr("Task speed today")} note={tr("Output tokens per second across completed turns")}>
            <TodaySpeed groups={data.tps.today.groups} providers={providers} />
          </Section>
        </div>
      </div>
      <Section title={tr("Usage summary")} note={chinese ? `仅统计已确认用量 · 按 ${data.timezone} 自然日` : `Confirmed facts only, ${data.timezone} calendar days`} flush>
        <PeriodTable data={data} providers={providers} />
      </Section>
      <p className="g-foot">
        {filters.provider === "codex"
          ? (chinese ? "缓存输入已计入输入，推理已计入输出。" : "Cached input is included in input. Reasoning is included in output.")
          : filters.provider === "claude"
            ? (chinese ? "输入包括新输入、缓存读取和缓存写入。" : "Input includes fresh input, cache reads and cache writes.")
            : tr("Totals count each response once. Codex cached input is part of input, and reasoning is part of output. Claude input is fresh input plus cache read and cache creation. Speed methods differ per provider and are never pooled. Claude Chat, Cowork and cloud sessions leave no local records, so they are not covered and not counted as zero.")}
      </p>
    </>
  );
}
