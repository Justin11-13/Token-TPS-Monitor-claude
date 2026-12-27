import { useQuery } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import type { SeriesDef } from "@/components/charts";
import { PartialMark, PROVIDER_META } from "@/components/common";
import { api } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtDateTime, fmtInt, fmtMs, fmtPct, fmtPercentValue, fmtRelative, fmtTokens, fmtTps, reasonLabel } from "@/lib/format";
import { currentCodexQuotas, PERIODS, providersInScope } from "@/lib/overview-view";
import type { ModelUsage, Overview, ProviderId, QuotaItem, Quotas, TokenAgg, TpsGroup } from "@/lib/types";
import { BarPlot, Legend, LinePlot, PlotReflection } from "../charts";
import { SetupGuide } from "../cli-setup";
import { useFlip } from "../motion";
import { Dot, Loading, ModelId, PageHead, Plate, Problem, Roll, Section, Segmented, TableFrame, Trust, Tube } from "../ui";

const hourTick = (v: string) => `${v}:00`;

type Metric = "processed_total" | "output";

const METRICS: { value: Metric; label: string }[] = [
  { value: "processed_total", label: "Processed" },
  { value: "output", label: "Output" },
];

function SpeedPlate({ provider, group }: { provider: ProviderId; group: TpsGroup | undefined }) {
  const quality = !group?.samples ? "Unavailable" : group.quality.Measured ? "Measured" : group.quality.Estimated ? "Estimated" : "Unavailable";
  return (
    <Plate
      label={<><Dot provider={provider} />{PROVIDER_META[provider].label} task speed, 7 days</>}
      value={fmtTps(group?.median)}
      unit="tok/s"
      trust={<Trust quality={quality} hint={group?.label} compact />}
    >
      Median output ÷ whole task time
    </Plate>
  );
}

function QuotaTube({ q, provider }: { q: QuotaItem; provider: ProviderId }) {
  const stale = q.state !== "Official/Observed";
  const used = q.used_percent;
  const color = used !== null && used >= 90 ? "var(--destructive)" : PROVIDER_META[provider].color;
  const name = `${q.window_label ?? q.limit_id} window`;
  const outcome = used === null ? (q.status === "rejected" ? "limit reached" : q.status ?? "observed") : `${fmtPercentValue(used)} used`;
  return (
    <div className="g-quota" title={reasonLabel(q.stale_reason)}>
      <div className="g-quota-head">
        <span>{name}</span>
        <strong>{used === null ? outcome : <><Roll text={fmtPercentValue(used)} /> used</>}</strong>
      </div>
      <Tube value={used} color={color} dim={stale} label={`${name}: ${outcome}${stale ? ", stale" : ""}`} />
      <div className="g-quota-foot">
        <span>Resets {fmtRelative(q.resets_at)}</span>
        <span>{stale ? "Stale, seen" : "Seen"} {fmtRelative(q.observed_at)}</span>
      </div>
    </div>
  );
}

function QuotaSection({ data }: { data: Quotas }) {
  const codex = currentCodexQuotas(data);
  const claude = (data.providers.claude ?? []).slice(0, 2);
  const plan = codex[0]?.plan_type;
  return (
    <Section title="Quota windows" note={`Read from provider logs, never inferred from tokens. Stale after ${data.freshness_minutes} minutes.`}>
      <div className="g-stack">
        <div>
          <h3><Dot provider="codex" />Codex{plan && <span className="capitalize text-muted-foreground">{plan} plan</span>}</h3>
          {codex.length ? codex.map((q) => <QuotaTube key={`${q.limit_id}-${q.window_minutes}`} q={q} provider="codex" />) : <p className="g-quiet">{data.notes.codex ?? "No observation yet."}</p>}
        </div>
        <div>
          <h3><Dot provider="claude" />Claude</h3>
          {claude.map((q) => <QuotaTube key={q.limit_id} q={q} provider="claude" />)}
          <p className="g-quiet">{data.notes.claude}</p>
        </div>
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
      title="Top models, 7 days"
      note="By processed tokens: input including cache, plus output"
      action={<Link className="g-link" data-press to={{ pathname: "/benchmark", search }}>Compare speed <ArrowRight aria-hidden="true" /></Link>}
    >
      {top.length === 0 ? <p className="g-quiet">No usage in the last 7 days.</p> : (
        <ul ref={list} className="g-ranks">
          {top.map((m) => {
            const id = `${m.provider}|${m.model}`;
            const total = m.tokens.processed_total;
            return (
              <li key={id} data-flip={id}>
                <div>
                  <span className="g-rank-name"><Dot provider={m.provider} /><ModelId model={m.model} /></span>
                  <span className="num text-muted-foreground">{fmtTokens(m.tokens.output)} out</span>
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
    <div className="g-stack">
      {providers.map((p) => {
        const g = groups.find((x) => x.provider === p);
        return (
          <div key={p}>
            <h3><Dot provider={p} />{PROVIDER_META[p].label}<span className="text-muted-foreground">{g ? `${fmtInt(g.samples)} turns` : "no turns"}</span></h3>
            <dl className="g-facts is-three">
              {([["Median", g?.median], ["P90", g?.p90], ["Weighted", g?.weighted]] as const).map(([k, v]) => (
                <div key={k} className="g-fact"><dt>{k}</dt><dd><Roll text={fmtTps(v)} /></dd></div>
              ))}
            </dl>
            {p === "codex" && g?.ttft_median_ms != null && <p className="g-quiet">First token after {fmtMs(g.ttft_median_ms)} (median)</p>}
          </div>
        );
      })}
    </div>
  );
}

const COLUMNS: { key: keyof TokenAgg; label: string; title?: string }[] = [
  { key: "processed_total", label: "Processed", title: "All tokens the model processed: input incl. cache + output" },
  { key: "fresh_input", label: "Fresh input", title: "Input excluding cache reads/writes" },
  { key: "cache_read", label: "Cache read" },
  { key: "cache_write", label: "Cache write" },
  { key: "output", label: "Output" },
  { key: "reasoning", label: "Reasoning", title: "Subset of output, never added again" },
  { key: "requests", label: "Requests" },
];

function PeriodTable({ data, providers }: { data: Overview; providers: ProviderId[] }) {
  const both = providers.length > 1;
  const scopes: (ProviderId | "all")[] = both ? ["all", ...providers] : providers;
  return (
    <TableFrame label="Usage summary">
      <table className="g-table min-w-[860px]">
        <thead>
          <tr>
            <th>Period</th><th>Scope</th>
            {COLUMNS.map((c) => <th key={c.key} title={c.title} className="is-num">{c.label}</th>)}
            <th className="is-num" title="Cache read ÷ processed input">Cache hit</th>
            <th className="is-num" title="Usage with insufficient evidence, kept out of totals">Pending</th>
          </tr>
        </thead>
        <tbody>
          {PERIODS.flatMap((period) => scopes.map((p, i) => {
            const per = data.periods[period.key];
            const agg = per[p];
            return (
              <tr key={`${period.key}-${p}`} data-lead={i === 0}>
                <td>{i === 0 ? period.label : ""}</td>
                <td>{p === "all" ? "All" : <span className="g-inline"><Dot provider={p} />{PROVIDER_META[p].label}</span>}</td>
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
  }), [data, providers, metric]);
  const hourly = useMemo(() => (data?.today_hourly.buckets ?? []).map((b) => {
    const row: Record<string, string | number> = { label: b.label.slice(11, 13) };
    for (const p of providers) row[p] = Number(b.groups[p]?.output) || 0;
    return row;
  }), [data, providers]);

  if (q.isLoading) return <><PageHead title="Overview" /><Loading label="Loading overview" /></>;
  if (q.isError || !data) return <><PageHead title="Overview" /><Problem error={q.error} /></>;

  const today = data.periods.today;
  const all = providers.length > 1 ? today.all : today[providers[0]];
  const other: Metric = metric === "output" ? "processed_total" : "output";
  const speeds = new Map(data.tps["7d"].groups.map((g) => [g.provider, g]));
  const totals = Object.fromEntries(providers.map((p) => [p, fmtTokens((data.trend.totals[p]?.[metric] as number | null | undefined) ?? 0)]));

  return (
    <>
      <PageHead title="Overview">
        {data.timezone} time, updated {fmtDateTime(data.now, data.timezone, { month: undefined, day: undefined, second: "2-digit" })}
      </PageHead>
      <SetupGuide />

      <section className="g-stage" aria-label="Token usage, last 14 days">
        <div className="g-stage-head">
          <div>
            <p className="g-hero-label">{metric === "output" ? "Output" : "Processed"} tokens today</p>
            <p className="g-hero"><Roll text={fmtTokens(all[metric])} /><PartialMark agg={all} field={metric} /></p>
            {providers.length > 1 && (
              <p className="g-hero-split">
                {providers.map((p) => <span key={p}><Dot provider={p} />{PROVIDER_META[p].label} <strong className="num">{fmtTokens(today[p][metric])}</strong></span>)}
              </p>
            )}
          </div>
          <div className="g-stage-side">
            <Segmented label="Chart metric" value={metric} options={METRICS} onChange={setMetric} />
            <Legend series={series} values={totals} />
            <p className="g-quiet">14-day totals by provider</p>
          </div>
        </div>
        <LinePlot rows={trend} series={series} height={300} />
        <div className="g-pool">
          <PlotReflection rows={trend} series={series} />
          <div className="g-plates">
            <Plate label={`${other === "output" ? "Output" : "Processed"} today`} value={fmtTokens(all[other])} unit="tokens">
              {all.reasoning !== null && all.output ? <>{fmtTokens(all.reasoning)} reasoning, {fmtPct(all.reasoning / all.output, 0)} of output<PartialMark agg={all} field="reasoning" /></> : `${fmtInt(all.requests)} requests`}
            </Plate>
            <Plate label="Cache hit rate today" value={fmtPct(all.cache_hit_rate)}>
              {fmtTokens(all.cache_read)} of {fmtTokens(all.processed_input)} input
            </Plate>
            {providers.map((p) => <SpeedPlate key={p} provider={p} group={speeds.get(p)} />)}
          </div>
        </div>
      </section>

      <div className="g-split">
        <QuotaSection data={data.quotas} />
        <TopModels items={data.top_models} />
      </div>
      <div className="g-split is-wide-first">
        <Section title="Today by hour" note="Output tokens from completed responses">
          <BarPlot rows={hourly} series={series} height={210} tick={hourTick} dense />
        </Section>
        <Section title="Task speed today" note="Output tokens per second across completed turns">
          <TodaySpeed groups={data.tps.today.groups} providers={providers} />
        </Section>
      </div>
      <Section title="Usage summary" note={`Confirmed facts only, ${data.timezone} calendar days`} flush>
        <PeriodTable data={data} providers={providers} />
      </Section>
      <p className="g-foot">
        Totals count each response once. Codex cached input is part of input, and reasoning is part of output. Claude input is fresh
        input plus cache read and cache creation. Speed methods differ per provider and are never pooled. Claude Chat, Cowork and cloud
        sessions leave no local records, so they are not covered and not counted as zero.
      </p>
    </>
  );
}
