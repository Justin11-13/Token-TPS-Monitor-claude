import { chinese, tr } from "@/lib/language";
import "./usage-mix.css";
import { AgentPanel } from "../agent-panel";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useMemo, useState } from "react";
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
  { value: "hour", label: tr("Hourly") },
  { value: "day", label: tr("Daily") },
  { value: "week", label: tr("Weekly") },
  { value: "month", label: tr("Monthly") },
];

const FIELDS = ["processed_total", "fresh_input", "cache_read", "cache_write", "output", "reasoning"] as const;

function share(value: number | null, total: number | null) {
  if (value == null || !total || value > total) return null;
  return value / total;
}

function percentage(ratio: number | null) {
  if (ratio != null && ratio > 0 && ratio < 0.001) return "<0.1%";
  return fmtPct(ratio);
}

function Composition({ totals }: { totals: Record<string, TokenAgg> }) {
  const groups = compositionByProvider(totals);
  if (!groups.length) return <p className="g-quiet">{tr("No usage in this range.")}</p>;
  const parts = [...COMPOSITION_PARTS, { key: "reasoning" as const, label: tr("Reasoning") }];
  return (
    <div className="usage-mix">
      <table aria-label={chinese ? "各服务商 Token 构成" : "Token mix by provider"}>
        <thead>
          <tr>
            <th scope="col">{tr("Processed")}</th>
            {groups.map(({ provider }) => {
              const agg = totals[provider];
              const ratio = share(agg.cache_read, agg.processed_total);
              return (
                <th key={provider} scope="col">
                  <div className="mix-name"><Dot provider={provider} />{PROVIDER_META[provider].label}</div>
                  <div className="mix-total num"><Roll text={fmtTokens(agg.processed_total)} /><PartialMark agg={agg} field="processed_total" /></div>
                  <div className="mix-ring">
                    <svg viewBox="0 0 100 100" aria-hidden="true">
                      <circle cx="50" cy="50" r="45" stroke="var(--trough)" />
                      {ratio != null && <circle cx="50" cy="50" r="45" pathLength="100" stroke={PROVIDER_META[provider].color}
                        strokeDasharray={`${ratio * 100} 100`} transform="rotate(-90 50 50)" />}
                    </svg>
                    <strong className="num">{percentage(ratio)}</strong>
                    <span>{tr("Cache read")}</span>
                  </div>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {parts.map(({ key, label }) => (
            <tr key={key} className={key === "reasoning" ? "mix-child" : undefined}>
              <th scope="row">{label}</th>
              {groups.map(({ provider }) => {
                const agg = totals[provider];
                const ratio = share(agg[key], key === "reasoning" ? agg.output : agg.processed_total);
                return (
                  <td key={provider}>
                    <div className="mix-values num">
                      <span>{fmtTokens(agg[key])}<PartialMark agg={agg} field={key} /></span>
                      <span>{percentage(ratio)}</span>
                    </div>
                    <div className="mix-track" aria-hidden="true">
                      {ratio != null && ratio > 0 && <div style={{ width: `${ratio * 100}%`, background: PROVIDER_META[provider].color }} />}
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="g-quiet">{chinese ? "推理已计入输出，其占比按输出量计算。" : "Reasoning is included in output and shown as a share of it."}</p>
    </div>
  );
}

export function AnalyticsView() {
  const { filters } = useFilters();
  const tz = useTimezone();
  const [tab, setTab] = useState("usage");
  const [fullRange,setFullRange]=useState(false);
  const [gran, setGran] = useState<Gran>("day");
  const [preset, setPreset] = useState(1);
  const [group, setGroup] = useState<"provider" | "model">("provider");
  const [metric, setMetric] = useState<TokenField>("processed_total");
  const chosen = Math.min(preset, PRESETS[gran].length - 1);
  const end = localDate(tz);
  const start = rangeStart(end, gran, PRESETS[gran][chosen].count);
  const params = { ...filters, granularity: gran, start, end, group };
  // The previous chart stays, dimmed, until the new range arrives.
  const q = useQuery({ enabled:tab==="usage", queryKey: ["usage", params], queryFn: () => api.usage(params), placeholderData: keepPreviousData });
  const providerParams = { ...params, group: "provider" };
  const byProvider = useQuery({ enabled:tab==="usage", queryKey: ["usage", providerParams], queryFn: () => api.usage(providerParams), placeholderData: keepPreviousData });
  const view = useMemo(() => (q.data ? usageView(q.data, q.data.group, metric, q.data.granularity, 6) : null), [q.data, metric]);
  const buckets = useMemo(() => (q.data ? q.data.buckets.map((b) => ({ label: b.label, agg: b.total })).reverse() : []), [q.data]);
  const firstData=q.data?.buckets.findIndex(b=>b.total.facts>0)??-1;
  const compact=firstData>0 && view && firstData>=view.rows.length/2;
  const peak = buckets.reduce<(typeof buckets)[number]|undefined>((best,b)=> (b.agg[metric]??0)>(best?.agg[metric]??0)?b:best,undefined);
  const leader = q.data?.keys.map(key=>({label:view?.series.find(s=>s.key===key)?.label??key.split("|").at(-1),value:q.data?.totals[key]?.[metric]??0})).sort((a,b)=>b.value-a.value)[0];
  const explanation:Partial<Record<TokenField,string>>={
    processed_total:tr("Input including cache, plus output"),
    fresh_input:tr("New input, excluding cached tokens"),
    output:tr("Generated tokens, including reasoning"),
    cache_read:tr("Input reused from cache"),
    cache_write:tr("Input written to cache for reuse"),
    reasoning:tr("Thinking tokens already counted in output")
  };
  const exportParams = { granularity: gran === "hour" ? "day" : gran, start, end, provider: filters.provider, model: filters.model, project: filters.project };
  const label = METRICS.find((m) => m.key === metric)?.label ?? metric;

  return (
    <>
      <PageHead title={tr("Token Analytics")}>{tr("Dates in")} {tz} {tr("· Weeks start on Monday")}</PageHead>

      <div className="g-deck"><Segmented label={tr("Analytics view")} value={tab} onChange={setTab} options={[{value:"usage",label:tr("Usage Trends")},{value:"flow",label:tr("Token Flow")},{value:"agents",label:tr("Agent Insights")}]} /></div>
      <div className="g-deck" role="group" aria-label={tr("Range")}>
        <Segmented label={tr("Bucket size")} value={gran} options={GRANULARITIES} onChange={(v) => { setGran(v); setPreset(v === "hour" ? 0 : 1); }} />
        <Segmented key={gran} label={tr("Time range")} className="g-enter" value={String(chosen)} options={PRESETS[gran].map((x, i) => ({ value: String(i), label: x.label }))} onChange={(v) => setPreset(Number(v))} />
        {tab==="usage" && <Segmented label={tr("Split")} value={group} onChange={setGroup} options={[{ value: "provider", label: tr("By provider") }, { value: "model", label: tr("By model")  }]} />}
        <Swap id={`${start}${end}`} className="g-quiet num">{start} → {end}</Swap>
        {tab==="usage" && <span className="g-deck-end">
          {(["csv", "json"] as const).map((kind) => (
            <a key={kind} href={exportUrl(kind, exportParams)} download className={buttonClass("glass", "is-download")} data-lit data-press><Download aria-hidden="true" />{kind.toUpperCase()}</a>
          ))}
        </span>}
      </div>

      {tab!=="usage"?<AgentPanel key={JSON.stringify([filters,start,end,tab])} flow={tab==="flow"} start={start} end={end}/>:<>
      {q.isLoading && <Loading />}
      {q.isError && <Problem error={q.error} />}
      {q.data && view && (
        <>
          <section className="g-stage" aria-label={`${label} tokens`} data-stale={q.isPlaceholderData}>
            <div className="g-stage-head">
              <div>
                <p className="g-hero-label">{label} {tr("tokens in range")}</p>
                <p className="g-hero"><Roll text={fmtTokens(q.data.total[metric])} /><PartialMark agg={q.data.total} field={metric} /></p>
              </div>
              <div className="g-stage-side">
                <Segmented label={tr("Metric")} value={metric} options={METRICS.map((m) => ({ value: m.key, label: m.label }))} onChange={setMetric} />
                <Legend series={view.series} />
              </div>
            </div>
            <div className="af-usage-summary">
              <span>{explanation[metric]}</span>
              {peak && <span>{tr("Peak ·")} <b>{peak.label}</b> · {fmtTokens(peak.agg[metric])} tokens</span>}
              {leader && !!leader.value && !!q.data.total[metric] && <span>{tr("Largest share ·")} <b>{leader.label}</b> · {chinese?"占"+label+"的 ":""}{fmtPct(leader.value/q.data.total[metric])}{chinese?"":" of "+label.toLowerCase()+" tokens"}</span>}
            </div>
            {compact && <button type="button" className="g-link" onClick={()=>setFullRange(!fullRange)} aria-pressed={fullRange}>
              {fullRange?"−":"+"} {firstData} {chinese?"个开头无记录的时段":"leading periods without records"} · {fullRange?(chinese?"收起":"Hide"):(chinese?"显示全部":"Show full range")}
            </button>}
            <BarPlot rows={compact && !fullRange?view.rows.slice(firstData):view.rows} series={view.series} height={330} />
          </section>

          <div className="g-split">
            <Section title={chinese ? "Token 用量构成" : "Token breakdown"}>
              {byProvider.data ? <Composition totals={byProvider.data.totals} /> : <Loading />}
            </Section>
            <Section title={tr("Usage by period")} note={tr("Newest first. * marks totals where some records lack that field.")} flush>
              <TableFrame label={tr("Usage per bucket")} className="is-tall ag-periods">
                <table className="g-table is-dense min-w-[700px]">
                  <thead><tr><th>{tr("Period")}</th>{[tr("Processed"), tr("Fresh input"), tr("Cache read"), tr("Cache write"), tr("Output"), tr("Reasoning"), tr("Requests"), tr("Cache hit")].map((h) => <th key={h} className="is-num">{h}</th>)}</tr></thead>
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
            {tr("Exports use the same filters and confirmed facts as this page. CSV leaves unknown values empty and neutralises spreadsheet formulas; JSON keeps null. Prompts, code and source paths are never exported.")}
          </p>
        </>
      )}
      </>}
    </>
  );
}
