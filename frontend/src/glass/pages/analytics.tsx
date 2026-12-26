import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useMemo, useState, type CSSProperties } from "react";
import { PartialMark, PROVIDER_META } from "@/components/common";
import { localDate, useTimezone } from "@/hooks/useTimezone";
import { api, exportUrl } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtInt, fmtPct, fmtTokens } from "@/lib/format";
import type { TokenAgg, TokenField } from "@/lib/types";
import { rangeStart, type Gran } from "@/lib/usage-range";
import { COMPOSITION_PARTS, compositionByProvider, METRICS, PRESETS, usageView } from "@/lib/usage-view";
import { BarPlot, Legend } from "../charts";
import { buttonClass, Dot, Loading, PageHead, Problem, Roll, Section, Segmented, Swap, TableFrame } from "../ui";

const GRANULARITIES: { value: Gran; label: string }[] = [
  { value: "hour", label: "Hourly" },
  { value: "day", label: "Daily" },
  { value: "week", label: "Weekly" },
  { value: "month", label: "Monthly" },
];

/** Shades of the provider's own colour, so blue and amber keep meaning Codex and Claude. */
const SHADES: Record<(typeof COMPOSITION_PARTS)[number]["key"], number> = { fresh_input: 72, cache_read: 40, cache_write: 55, output: 100 };

const FIELDS = ["processed_total", "fresh_input", "cache_read", "cache_write", "output", "reasoning"] as const;

function Composition({ totals }: { totals: Record<string, TokenAgg> }) {
  const groups = compositionByProvider(totals);
  if (!groups.length) return <p className="g-quiet">No usage in this range.</p>;
  return (
    <div className="g-stack">
      {groups.map(({ provider, agg }) => {
        const total = COMPOSITION_PARTS.reduce((s, p) => s + agg[p.key], 0) || 1;
        const shade = (key: keyof typeof SHADES) => `color-mix(in srgb, ${PROVIDER_META[provider].color} ${SHADES[key]}%, var(--plot-surface))`;
        return (
          <div key={provider}>
            <h3><Dot provider={provider} />{PROVIDER_META[provider].label}<span className="num text-muted-foreground">{fmtTokens(agg.processed_total)} processed</span></h3>
            <div className="g-tube is-parts" role="img" aria-label={COMPOSITION_PARTS.map((p) => `${p.label} ${fmtPct(agg[p.key] / total)}`).join(", ")}>
              {COMPOSITION_PARTS.map((p) => <span key={p.key} style={{ "--fill": `${(agg[p.key] / total) * 100}%`, "--c": shade(p.key) } as CSSProperties} />)}
            </div>
            <dl className="g-parts">
              {COMPOSITION_PARTS.map((p) => (
                <div key={p.key}>
                  <dt><span style={{ background: shade(p.key) }} aria-hidden="true" />{p.label}</dt>
                  <dd className="num">{fmtTokens(totals[provider][p.key])}</dd>
                  <dd className="num"><Roll text={totals[provider][p.key] === null ? "N/A" : fmtPct(agg[p.key] / total, 1)} /></dd>
                </div>
              ))}
            </dl>
            {agg.reasoning > 0 && <p className="g-quiet">Output includes {fmtTokens(agg.reasoning)} reasoning ({fmtPct(agg.reasoning / (agg.output || 1), 0)}).</p>}
          </div>
        );
      })}
    </div>
  );
}

export function AnalyticsView() {
  const { filters } = useFilters();
  const tz = useTimezone();
  const [gran, setGran] = useState<Gran>("day");
  const [preset, setPreset] = useState(1);
  const [group, setGroup] = useState<"provider" | "model">("provider");
  const [metric, setMetric] = useState<TokenField>("processed_total");
  const chosen = Math.min(preset, PRESETS[gran].length - 1);
  const end = localDate(tz);
  const start = rangeStart(end, gran, PRESETS[gran][chosen].count);
  const params = { ...filters, granularity: gran, start, end, group };
  // The previous chart stays, dimmed, until the new range arrives.
  const q = useQuery({ queryKey: ["usage", params], queryFn: () => api.usage(params), placeholderData: keepPreviousData });
  const providerParams = { ...params, group: "provider" };
  const byProvider = useQuery({ queryKey: ["usage", providerParams], queryFn: () => api.usage(providerParams), placeholderData: keepPreviousData });
  const view = useMemo(() => (q.data ? usageView(q.data, q.data.group, metric, q.data.granularity, 6) : null), [q.data, metric]);
  const buckets = useMemo(() => (q.data ? q.data.buckets.map((b) => ({ label: b.label, agg: b.total })).reverse() : []), [q.data]);
  const exportParams = { granularity: gran === "hour" ? "day" : gran, start, end, provider: filters.provider, model: filters.model, project: filters.project };
  const label = METRICS.find((m) => m.key === metric)?.label ?? metric;

  return (
    <>
      <PageHead title="Token Analytics">Calendar buckets in {tz}, weeks start on Monday</PageHead>

      <div className="g-deck" role="group" aria-label="Range">
        <Segmented label="Bucket size" value={gran} options={GRANULARITIES} onChange={(v) => { setGran(v); setPreset(v === "hour" ? 0 : 1); }} />
        <Segmented key={gran} label="Time range" className="g-enter" value={String(chosen)} options={PRESETS[gran].map((x, i) => ({ value: String(i), label: x.label }))} onChange={(v) => setPreset(Number(v))} />
        <Segmented label="Split" value={group} onChange={setGroup} options={[{ value: "provider", label: "By provider" }, { value: "model", label: "By model" }]} />
        <Swap id={`${start}${end}`} className="g-quiet num">{start} → {end}</Swap>
        <span className="g-deck-end">
          {(["csv", "json"] as const).map((kind) => (
            <a key={kind} href={exportUrl(kind, exportParams)} download className={buttonClass("glass", "is-download")} data-lit data-press><Download aria-hidden="true" />{kind.toUpperCase()}</a>
          ))}
        </span>
      </div>

      {q.isLoading && <Loading />}
      {q.isError && <Problem error={q.error} />}
      {q.data && view && (
        <>
          <section className="g-stage" aria-label={`${label} tokens`} data-stale={q.isPlaceholderData}>
            <div className="g-stage-head">
              <div>
                <p className="g-hero-label">{label} tokens in range</p>
                <p className="g-hero"><Roll text={fmtTokens(q.data.total[metric])} /><PartialMark agg={q.data.total} field={metric} /></p>
              </div>
              <div className="g-stage-side">
                <Segmented label="Metric" value={metric} options={METRICS.map((m) => ({ value: m.key, label: m.label }))} onChange={setMetric} />
                <Legend series={view.series} />
              </div>
            </div>
            <BarPlot rows={view.rows} series={view.series} height={330} />
          </section>

          <div className="g-split">
            <Section title="Composition" note="Share of processed tokens in range">
              {byProvider.data ? <Composition totals={byProvider.data.totals} /> : <Loading />}
            </Section>
            <Section title="Buckets" note="Newest first. * marks totals where some records lack that field." flush>
              <TableFrame label="Usage per bucket" className="is-tall">
                <table className="g-table is-dense min-w-[700px]">
                  <thead><tr><th>Bucket</th>{["Processed", "Fresh input", "Cache read", "Cache write", "Output", "Reasoning", "Requests", "Cache hit"].map((h) => <th key={h} className="is-num">{h}</th>)}</tr></thead>
                  <tbody>
                    {buckets.map(({ label: name, agg }) => (
                      <tr key={name}>
                        <td className="whitespace-nowrap">{name}</td>
                        {FIELDS.map((f) => <td key={f} className="is-num">{agg.facts ? fmtTokens(agg[f]) : "0"}<PartialMark agg={agg} field={f} /></td>)}
                        <td className="is-num">{fmtInt(agg.requests)}</td>
                        <td className="is-num">{fmtPct(agg.cache_hit_rate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableFrame>
            </Section>
          </div>
          <p className="g-foot">
            Exports use the same filters and confirmed facts as this page. CSV leaves unknown values empty and neutralises spreadsheet
            formulas; JSON keeps null. Prompts, code and source paths are never exported.
          </p>
        </>
      )}
    </>
  );
}
