import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Database, Gauge, Layers, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import { MiniBars, QuotaRing, Sparkline, ProviderArea, type SeriesDef } from "@/components/charts";
import { SetupGuide } from "@/components/cli-setup";
import {
  ErrorState,
  Loading,
  ModelName,
  Note,
  PageHeader,
  Panel,
  PartialMark,
  PROVIDER_META,
  ProviderDot,
  QualityBadge,
} from "@/components/common";
import { api } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtDateTime, fmtInt, fmtMs, fmtPct, fmtPercentValue, fmtRelative, fmtTokens, fmtTps, reasonLabel } from "@/lib/format";
import { currentCodexQuotas, PERIODS, providersInScope, seriesValues } from "@/lib/overview-view";
import type { Overview, Period, ProviderId, QuotaItem, TokenAgg, TpsGroup } from "@/lib/types";
import { cn } from "@/lib/utils";

function StatCard({
  icon: Icon,
  label,
  value,
  unit,
  children,
  spark,
  accent,
}: {
  icon: typeof Database;
  label: string;
  value: React.ReactNode;
  unit?: string;
  children?: React.ReactNode;
  spark?: (number | null)[];
  accent: string;
}) {
  return (
    <div className="group metric-card relative flex h-full flex-col overflow-hidden border">
      <div className="flex items-center gap-2 text-[12px] font-medium text-muted-foreground">
        <span className="grid size-6 place-items-center rounded-lg" style={{ background: `color-mix(in oklch, ${accent} 16%, transparent)`, color: accent }}>
          <Icon className="size-3.5" />
        </span>
        {label}
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="metric-value num leading-none">{value}</span>
        {unit && <span className="text-sm text-muted-foreground">{unit}</span>}
      </div>
      <div className="mt-2 min-h-[20px] text-xs text-muted-foreground">{children}</div>
      {spark && spark.length > 1 && (
        <div className="-mx-4 -mb-4 mt-auto pt-2 opacity-90">
          <Sparkline values={spark} color={accent} height={42} />
        </div>
      )}
    </div>
  );
}

function ProviderSplit({ period, field, providers }: { period: Period; field: keyof TokenAgg; providers: ProviderId[] }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {providers.map((p) => (
        <span key={p} className="flex items-center gap-1.5">
          <ProviderDot provider={p} className="size-1.5" />
          {PROVIDER_META[p].label}
          <span className="num font-medium text-foreground">{fmtTokens(period[p][field] as number | null)}</span>
        </span>
      ))}
    </div>
  );
}

function TpsCard({ groups, providers }: { groups: TpsGroup[]; providers: ProviderId[] }) {
  const byProvider = new Map(groups.map((g) => [g.provider, g]));
  return (
    <div className="metric-card relative flex h-full flex-col overflow-hidden border">
      <div className="flex items-center gap-2 text-[12px] font-medium text-muted-foreground">
        <span className="grid size-6 place-items-center rounded-lg bg-primary/15 text-primary">
          <Gauge className="size-3.5" />
        </span>
        End-to-End TPS · 7 days (median)
      </div>
      <div className="mt-3 space-y-2.5">
        {providers.map((p) => {
          const g = byProvider.get(p);
          const q = g?.quality ?? {};
          const quality = q.Measured ? "Measured" : q.Estimated ? "Estimated" : "Unavailable";
          return (
            <div key={p} className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ProviderDot provider={p} />
                <span className="text-[13px] font-medium">{PROVIDER_META[p].label}</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="num text-[22px] leading-none font-semibold">{fmtTps(g?.median)}</span>
                <span className="text-[11px] text-muted-foreground">tok/s</span>
                <QualityBadge quality={g?.samples ? quality : "Unavailable"} hint={g?.label} />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-auto pt-2.5 text-[11px] leading-snug text-muted-foreground">
        Output ÷ whole-task time (incl. tools). Methods differ per provider and are never pooled.
      </div>
    </div>
  );
}

function QuotaPanel({ data }: { data: Overview["quotas"] }) {
  const codexItems = currentCodexQuotas(data);
  const claude = data.providers.claude ?? [];
  return (
    <Panel
      title="Quota windows"
      description="Observed from provider logs · never inferred from tokens"
      action={
        <Link to="/settings" className="text-[11px] text-muted-foreground hover:text-foreground">
          freshness {data.freshness_minutes}m
        </Link>
      }
    >
      <div className="space-y-4">
        <div>
          <div className="mb-2 flex items-center gap-2 text-xs font-medium">
            <ProviderDot provider="codex" /> Codex
            {codexItems[0]?.plan_type && (
              <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[10px] tracking-wide text-muted-foreground uppercase">
                {codexItems[0].plan_type}
              </span>
            )}
          </div>
          {codexItems.length ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
              {codexItems.map((q) => (
                <QuotaGauge key={`${q.limit_id}-${q.window_minutes}`} q={q} />
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{data.notes.codex ?? "No observation yet."}</p>
          )}
        </div>
        <div className="border-t pt-3">
          <div className="mb-2 flex items-center gap-2 text-xs font-medium">
            <ProviderDot provider="claude" /> Claude
          </div>
          {claude.length ? (
            claude.slice(0, 2).map((q) => (
              <div key={q.limit_id} className="flex items-center justify-between gap-3 rounded-xl bg-secondary/50 px-3 py-2 text-xs">
                <div>
                  <div className="font-medium">
                    {q.window_label ?? q.limit_id} window · {q.status === "rejected" ? "limit reached" : q.status ?? "observed"}
                  </div>
                  <div className="text-muted-foreground">
                    observed {fmtRelative(q.observed_at)} · reset {fmtRelative(q.resets_at)}
                  </div>
                </div>
                <StateChip q={q} />
              </div>
            ))
          ) : null}
          <p className="mt-2 text-[11px] leading-snug text-muted-foreground">{data.notes.claude}</p>
        </div>
      </div>
    </Panel>
  );
}

function StateChip({ q }: { q: QuotaItem }) {
  const stale = q.state !== "Official/Observed";
  return (
    <span
      title={reasonLabel(q.stale_reason)}
      className={cn(
        "rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase ring-1 ring-inset",
        stale ? "bg-partial/10 text-partial ring-partial/25" : "bg-measured/10 text-measured ring-measured/25",
      )}
    >
      {stale ? "Stale" : "Observed"}
    </span>
  );
}

function QuotaGauge({ q }: { q: QuotaItem }) {
  const stale = q.state !== "Official/Observed";
  const used = q.used_percent;
  const color = used !== null && used >= 90 ? "var(--destructive)" : used !== null && used >= 70 ? "var(--partial)" : "var(--codex)";
  return (
    <div className="flex flex-col items-center gap-1.5 rounded-xl bg-secondary/40 p-2.5">
      <QuotaRing used={used} color={color} dimmed={stale} size={78} stroke={7}>
        <span className="num text-[15px] leading-none font-semibold">{fmtPercentValue(used)}</span>
        <span className="mt-0.5 text-[9.5px] tracking-wide text-muted-foreground uppercase">used</span>
      </QuotaRing>
      <div className="text-center leading-tight">
        <div className="text-xs font-semibold">{q.window_label}</div>
        <div className="text-[10.5px] text-muted-foreground">reset {fmtRelative(q.resets_at)}</div>
      </div>
      <StateChip q={q} />
    </div>
  );
}

function TopModels({ data }: { data: Overview["top_models"] }) {
  const location = useLocation();
  const max = Math.max(1, ...data.map((m) => m.tokens.processed_total ?? 0));
  return (
    <Panel
      title="Top models · 7 days"
      description="By processed tokens (input incl. cache + output)"
      action={
        <Link to={{ pathname: "/benchmark", search: location.search }} className="flex items-center gap-1 text-[11.5px] text-muted-foreground hover:text-foreground">
          Benchmark <ArrowUpRight className="size-3" />
        </Link>
      }
    >
      {data.length === 0 ? (
        <p className="flex flex-1 items-center justify-center py-6 text-xs text-muted-foreground">No usage in the last 7 days.</p>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-2.5">
          {data.slice(0, 6).map((m) => {
            const pct = ((m.tokens.processed_total ?? 0) / max) * 100;
            const meta = PROVIDER_META[m.provider];
            return (
              <div key={`${m.provider}|${m.model}`}>
                <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                  <div className="flex min-w-0 items-center gap-2">
                    <ProviderDot provider={m.provider} className="size-1.5" />
                    <ModelName model={m.model} className="truncate" />
                  </div>
                  <div className="flex shrink-0 items-center gap-3 text-muted-foreground">
                    <span>
                      out <span className="num text-foreground">{fmtTokens(m.tokens.output)}</span>
                    </span>
                    <span className="num w-16 text-right font-medium text-foreground">{fmtTokens(m.tokens.processed_total)}</span>
                  </div>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${Math.max(2, pct)}%`, background: `linear-gradient(90deg, ${meta.color}, color-mix(in oklch, ${meta.color} 55%, transparent))` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Panel>
  );
}

function PeriodTable({ data, providers }: { data: Overview; providers: ProviderId[] }) {
  const cols: { key: keyof TokenAgg; label: string; title?: string }[] = [
    { key: "processed_total", label: "Processed", title: "All tokens the model processed: input incl. cache + output" },
    { key: "fresh_input", label: "Fresh input", title: "Input excluding cache reads/writes" },
    { key: "cache_read", label: "Cache read" },
    { key: "cache_write", label: "Cache write" },
    { key: "output", label: "Output" },
    { key: "reasoning", label: "Reasoning", title: "Subset of output, never added again" },
    { key: "requests", label: "Requests" },
  ];
  const rows: { label: string; p: ProviderId | "all"; period: keyof Overview["periods"] }[] = [];
  for (const per of PERIODS) {
    if (providers.length > 1) rows.push({ label: per.label, p: "all", period: per.key });
    for (const p of providers) rows.push({ label: per.label, p, period: per.key });
  }
  return (
    <Panel title="Usage summary" description={`Confirmed facts only · ${data.timezone} calendar boundaries`} bodyClassName="px-0 pb-2">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-xs">
          <thead>
            <tr className="border-b text-left text-[11px] tracking-wide text-muted-foreground uppercase">
              <th className="px-5 py-2 font-medium">Period</th>
              <th className="px-2 py-2 font-medium">Scope</th>
              {cols.map((c) => (
                <th key={c.key} title={c.title} className="px-2 py-2 text-right font-medium">
                  {c.label}
                </th>
              ))}
              <th className="px-2 py-2 text-right font-medium" title="Cache read ÷ processed input">
                Cache hit
              </th>
              <th className="px-5 py-2 text-right font-medium" title="Usage with insufficient evidence, kept out of totals">
                Pending
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const per = data.periods[r.period];
              const agg = per[r.p];
              const first = r.p === "all" || providers.length === 1 || (i > 0 && rows[i - 1].period !== r.period);
              return (
                <tr key={`${r.period}-${r.p}`} className={cn("border-b border-border/60 last:border-0 hover:bg-secondary/30", r.p === "all" && "bg-secondary/20 font-medium")}>
                  <td className="px-5 py-2 whitespace-nowrap text-muted-foreground">{first ? r.label : ""}</td>
                  <td className="px-2 py-2 whitespace-nowrap">
                    {r.p === "all" ? (
                      <span>All</span>
                    ) : (
                      <span className="flex items-center gap-1.5">
                        <ProviderDot provider={r.p} className="size-1.5" />
                        {PROVIDER_META[r.p].label}
                      </span>
                    )}
                  </td>
                  {cols.map((c) => (
                    <td key={c.key} className="num px-2 py-2 text-right">
                      {c.key === "requests" ? fmtInt(agg.requests) : fmtTokens(agg[c.key] as number | null)}
                      {c.key !== "requests" && <PartialMark agg={agg} field={c.key as never} />}
                    </td>
                  ))}
                  <td className="num px-2 py-2 text-right">{fmtPct(agg.cache_hit_rate)}</td>
                  <td className="num px-5 py-2 text-right text-muted-foreground">
                    {r.p === "all" || providers.length === 1 ? (per.pending.facts ? `${fmtTokens(per.pending.processed_total)} (${per.pending.facts})` : "—") : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

export function OverviewPage() {
  const { filters } = useFilters();
  const providers = providersInScope(filters.provider);
  const [metric, setMetric] = useState<"processed_total" | "output">("processed_total");
  const q = useQuery({
    queryKey: ["overview", filters],
    queryFn: () => api.overview(filters),
    refetchInterval: 60_000,
  });
  const data = q.data;

  const trendData = useMemo(() => {
    if (!data) return [];
    return data.trend.buckets.map((b) => {
      const row: Record<string, string | number> = { label: b.label.slice(5) };
      for (const p of providers) row[p] = Number(b.groups[p]?.[metric]) || 0;
      return row;
    });
  }, [data, providers, metric]);

  const hourly = useMemo(() => {
    if (!data) return [];
    return data.today_hourly.buckets.map((b) => {
      const row: Record<string, string | number> = { label: b.label.slice(11, 13) };
      for (const p of providers) row[p] = Number(b.groups[p]?.output) || 0;
      return row;
    });
  }, [data, providers]);

  const seriesDefs: SeriesDef[] = providers.map((p) => ({ key: p, label: PROVIDER_META[p].label, color: PROVIDER_META[p].color }));

  if (q.isLoading) return <Loading label="Loading overview" />;
  if (q.isError || !data) return <ErrorState error={q.error} />;

  const today = data.periods.today;
  const all = providers.length > 1 ? today.all : today[providers[0]];
  const sparkProcessed = seriesValues(data.trend, "processed_total", providers);
  const sparkOutput = seriesValues(data.trend, "output", providers);
  const sparkCache = data.trend.buckets.map((b) => {
    const rate = providers.length > 1 ? b.total.cache_hit_rate : b.groups[providers[0]]?.cache_hit_rate;
    return rate === null || rate === undefined ? null : rate * 100;
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Overview"
        subtitle={
          <>
            Local Codex & Claude usage · {data.timezone} · updated {fmtDateTime(data.now, data.timezone, { month: undefined, day: undefined, second: "2-digit" })}
          </>
        }
      />
      <SetupGuide />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard icon={Database} label="Processed tokens · today" value={fmtTokens(all.processed_total)} spark={sparkProcessed} accent="var(--chart-1)">
          <ProviderSplit period={today} field="processed_total" providers={providers} />
        </StatCard>
        <StatCard icon={Sparkles} label="Output tokens · today" value={fmtTokens(all.output)} spark={sparkOutput} accent="var(--chart-3)">
          {all.reasoning !== null && all.output ? (
            <span>
              reasoning <span className="num text-foreground">{fmtTokens(all.reasoning)}</span> ({fmtPct((all.reasoning ?? 0) / all.output, 0)} of output)
              <PartialMark agg={all} field="reasoning" />
            </span>
          ) : (
            <span>{fmtInt(all.requests)} requests</span>
          )}
        </StatCard>
        <StatCard icon={Layers} label="Cache hit rate · today" value={fmtPct(all.cache_hit_rate)} spark={sparkCache} accent="var(--chart-4)">
          cache read <span className="num text-foreground">{fmtTokens(all.cache_read)}</span> of{" "}
          <span className="num text-foreground">{fmtTokens(all.processed_input)}</span> input
        </StatCard>
        <TpsCard groups={data.tps["7d"].groups} providers={providers} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel
          className="lg:col-span-2"
          title="Token usage · last 14 days"
          description="Daily usage by provider · 14-day totals below"
          action={
            <div className="flex rounded-lg border bg-secondary/40 p-0.5 text-[11.5px]">
              {(["processed_total", "output"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMetric(m)}
                  className={cn("rounded-md px-2.5 py-1 font-medium", metric === m ? "bg-card text-foreground shadow-sm" : "text-muted-foreground")}
                >
                  {m === "output" ? "Output" : "Processed"}
                </button>
              ))}
            </div>
          }
        >
          <div className="mb-3 flex flex-wrap gap-4 text-xs">
            {seriesDefs.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5 text-muted-foreground">
                <span className="size-2.5 rounded-sm" style={{ background: s.color }} /> {s.label}
                <span className="num font-medium text-foreground">
                  {fmtTokens(data.trend.totals[s.key]?.[metric] as number | null | undefined ?? 0)}
                </span>
              </span>
            ))}
          </div>
          <ProviderArea data={trendData} series={seriesDefs} height={270} />
        </Panel>
        <QuotaPanel data={data.quotas} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Today by hour" description="Output tokens from completed responses" className="lg:col-span-1">
          <MiniBars data={hourly} series={seriesDefs} height={190} tickFormatter={(v) => `${v}h`} />
        </Panel>
        <Panel title="Recent speed" description="Completed-turn End-to-End TPS · today" className="lg:col-span-1">
          <TodayTps groups={data.tps.today.groups} providers={providers} />
        </Panel>
        <TopModels data={data.top_models} />
      </div>

      <PeriodTable data={data} providers={providers} />

      <Note>
        Totals count confirmed facts once (deduplicated by response / message ID). Codex cached input is a subset of input and
        reasoning a subset of output; Claude processed input = fresh + cache read + cache creation. Claude Chat, Cowork and
        cloud sessions have no local records and are <em>not covered</em> — they are not counted as zero.
      </Note>
    </div>
  );
}

function TodayTps({ groups, providers }: { groups: TpsGroup[]; providers: ProviderId[] }) {
  const byP = new Map(groups.map((g) => [g.provider, g]));
  return (
    <div className="flex flex-1 flex-col gap-3">
      {providers.map((p) => {
        const g = byP.get(p);
        return (
          <div key={p} className="flex flex-1 flex-col justify-center rounded-xl border bg-secondary/30 p-3">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 text-xs font-medium">
                <ProviderDot provider={p} /> {PROVIDER_META[p].label}
              </span>
              <span className="text-[11px] text-muted-foreground">{g ? `${g.samples} turns` : "no turns"}</span>
            </div>
            <div className="mt-2 grid grid-cols-3 gap-2 text-center">
              {(
                [
                  ["Median", g?.median],
                  ["P90", g?.p90],
                  ["Weighted", g?.weighted],
                ] as const
              ).map(([label, v]) => (
                <div key={label}>
                  <div className="num text-[17px] font-semibold">{fmtTps(v)}</div>
                  <div className="text-[10.5px] text-muted-foreground">{label}</div>
                </div>
              ))}
            </div>
            {p === "codex" && g?.ttft_median_ms !== null && g?.ttft_median_ms !== undefined && (
              <div className="mt-2 text-[11px] text-muted-foreground">
                median turn TTFT <span className="num text-foreground">{fmtMs(g.ttft_median_ms)}</span>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
