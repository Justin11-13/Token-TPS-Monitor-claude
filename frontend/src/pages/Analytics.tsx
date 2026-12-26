import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useMemo, useState } from "react";
import { StackedBars } from "@/components/charts";
import { ErrorState, Loading, ModelName, Note, PageHeader, Panel, PartialMark, PROVIDER_META, ProviderDot } from "@/components/common";
import { Button } from "@/components/ui/button";
import { localDate, useTimezone } from "@/hooks/useTimezone";
import { api, exportUrl } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtInt, fmtPct, fmtTokens } from "@/lib/format";
import type { TokenAgg, TokenField } from "@/lib/types";
import { rangeStart, type Gran } from "@/lib/usage-range";
import { COMPOSITION_PARTS, compositionByProvider, METRICS, PRESETS, usageView } from "@/lib/usage-view";
import { cn } from "@/lib/utils";

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex rounded-xl border bg-card/70 p-0.5 text-[12px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          className={cn("rounded-[10px] px-2.5 py-1 font-medium", value === o.value ? "bg-secondary text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Composition({ totals }: { totals: Record<string, TokenAgg> }) {
  const parts = COMPOSITION_PARTS;
  const merged = compositionByProvider(totals);
  if (!merged.length) return <p className="flex flex-1 items-center justify-center py-6 text-xs text-muted-foreground">No usage in this range.</p>;
  return (
    <div className="flex flex-1 flex-col justify-evenly gap-5">
      {merged.map(({ provider, agg }) => {
        const total = parts.reduce((s, p) => s + agg[p.key], 0) || 1;
        return (
          <div key={provider}>
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="flex items-center gap-2 font-medium">
                <ProviderDot provider={provider} /> {PROVIDER_META[provider].label}
              </span>
              <span className="num text-muted-foreground">
                processed <span className="font-medium text-foreground">{fmtTokens(agg.processed_total)}</span>
              </span>
            </div>
            <div className="flex h-3 overflow-hidden rounded-full bg-secondary">
              {parts.map((p) => (
                <div key={p.key} style={{ width: `${(agg[p.key] / total) * 100}%`, background: p.color }} title={`${p.label}: ${fmtTokens(agg[p.key])}`} />
              ))}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11.5px] sm:grid-cols-4 lg:grid-cols-2">
              {parts.map((p) => (
                <div key={p.key} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 whitespace-nowrap text-muted-foreground">
                    <span className="size-2 shrink-0 rounded-sm" style={{ background: p.color }} /> {p.label}
                  </span>
                  <span className="num">{fmtPct(agg[p.key] / total, 1)}</span>
                </div>
              ))}
            </div>
            {agg.reasoning > 0 && (
              <div className="mt-1 text-[11px] text-muted-foreground">
                incl. reasoning <span className="num text-foreground">{fmtTokens(agg.reasoning)}</span> inside output (
                {fmtPct(agg.reasoning / (agg.output || 1), 0)})
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AnalyticsPage() {
  const { filters } = useFilters();
  const tz = useTimezone();
  const [gran, setGran] = useState<Gran>("day");
  const [preset, setPreset] = useState(1);
  const [group, setGroup] = useState<"provider" | "model">("provider");
  const [metric, setMetric] = useState<TokenField>("processed_total");
  const p = PRESETS[gran][Math.min(preset, PRESETS[gran].length - 1)];
  const end = localDate(tz);
  const start = rangeStart(end, gran, p.count);
  const params = { ...filters, granularity: gran, start, end, group };
  const q = useQuery({ queryKey: ["usage", params], queryFn: () => api.usage(params) });

  const view = useMemo(() => (q.data ? usageView(q.data, group, metric, gran) : null), [q.data, group, metric, gran]);

  const bucketTotals = useMemo(() => (q.data ? q.data.buckets.map((b) => ({ label: b.label, agg: b.total })).reverse() : []), [q.data]);
  const providerParams = { ...params, group: "provider" };
  const byProvider = useQuery({ queryKey: ["usage", providerParams], queryFn: () => api.usage(providerParams) });

  const exportParams = { granularity: gran === "hour" ? "day" : gran, start, end, provider: filters.provider, model: filters.model, project: filters.project };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Token Analytics"
        subtitle={`Daily / weekly / monthly usage · local ${tz} boundaries, weeks start Monday`}
        actions={
          <>
            <Button asChild variant="outline" size="sm" className="rounded-xl">
              <a href={exportUrl("csv", exportParams)} download>
                <Download className="size-3.5" /> CSV
              </a>
            </Button>
            <Button asChild variant="outline" size="sm" className="rounded-xl">
              <a href={exportUrl("json", exportParams)} download>
                <Download className="size-3.5" /> JSON
              </a>
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          value={gran}
          onChange={(v) => {
            setGran(v);
            setPreset(v === "hour" ? 0 : 1);
          }}
          options={[
            { value: "hour", label: "Hourly" },
            { value: "day", label: "Daily" },
            { value: "week", label: "Weekly" },
            { value: "month", label: "Monthly" },
          ]}
        />
        <Segmented
          value={String(Math.min(preset, PRESETS[gran].length - 1))}
          onChange={(v) => setPreset(Number(v))}
          options={PRESETS[gran].map((x, i) => ({ value: String(i), label: x.label }))}
        />
        <Segmented value={group} onChange={setGroup} options={[{ value: "provider", label: "By provider" }, { value: "model", label: "By model" }]} />
        <span className="ml-auto text-xs text-muted-foreground">
          {start} → {end}
        </span>
      </div>

      {q.isLoading && <Loading />}
      {q.isError && <ErrorState error={q.error} />}
      {q.data && view && (
        <>
          <div className="grid gap-4 xl:grid-cols-3">
            <Panel
              className="xl:col-span-2"
              title={`${METRICS.find((m) => m.key === metric)?.label} tokens`}
              description={group === "model" ? "Top models stacked; remaining grouped as Other" : "Stacked by provider"}
              action={
                <select
                  value={metric}
                  onChange={(e) => setMetric(e.target.value as TokenField)}
                  className="h-7 rounded-lg border bg-card px-2 text-xs"
                  aria-label="Metric"
                >
                  {METRICS.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </select>
              }
            >
              <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
                {view.series.map((s) => (
                  <span key={s.key} className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="size-2.5 rounded-sm" style={{ background: s.color }} />
                    {group === "model" && s.key !== "__other" ? <ModelName model={s.label} className="text-[11.5px]" /> : s.label}
                  </span>
                ))}
              </div>
              <StackedBars data={view.rows} series={view.series} height={300} />
            </Panel>
            <Panel title="Token composition" description="Share of processed tokens in range">
              {byProvider.data ? <Composition totals={byProvider.data.totals} /> : <Loading />}
            </Panel>
          </div>

          <Panel title="Buckets" description="Confirmed facts per bucket; * marks totals where some records lack that field" bodyClassName="px-0 pb-2">
            <div className="max-h-[520px] overflow-auto">
              <table className="w-full min-w-[820px] text-xs">
                <thead className="sticky top-0 z-10 bg-card">
                  <tr className="border-b text-left text-[11px] tracking-wide text-muted-foreground uppercase">
                    <th className="px-5 py-2 font-medium">Bucket</th>
                    {["Processed", "Fresh input", "Cache read", "Cache write", "Output", "Reasoning", "Requests", "Cache hit"].map((h) => (
                      <th key={h} className="px-2 py-2 text-right font-medium last:pr-5">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {bucketTotals.map(({ label, agg }) => (
                    <tr key={label} className="border-b border-border/50 hover:bg-secondary/30">
                      <td className="px-5 py-1.5 font-medium whitespace-nowrap">{label}</td>
                      {(["processed_total", "fresh_input", "cache_read", "cache_write", "output", "reasoning"] as const).map((f) => (
                        <td key={f} className="num px-2 py-1.5 text-right">
                          {agg.facts ? fmtTokens(agg[f]) : <span className="text-muted-foreground">0</span>}
                          <PartialMark agg={agg} field={f} />
                        </td>
                      ))}
                      <td className="num px-2 py-1.5 text-right">{fmtInt(agg.requests)}</td>
                      <td className="num px-2 py-1.5 pr-5 text-right">{fmtPct(agg.cache_hit_rate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
          <Note>
            Exports use the same filters and confirmed facts as this page. CSV leaves unknown values empty and neutralises
            spreadsheet formulas; JSON keeps <code>null</code>. Prompts, code and source paths are never exported.
          </Note>
        </>
      )}
    </div>
  );
}
