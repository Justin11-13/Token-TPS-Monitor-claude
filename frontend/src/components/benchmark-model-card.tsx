import type { ReactNode } from "react";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { ModelName, QualityBadge } from "@/components/common";
import { fmtDuration, fmtInt, fmtMs, fmtPct, fmtTokens, fmtTps } from "@/lib/format";
import type { BenchmarkGroup, Quality } from "@/lib/types";

/** Compact equivalent of a benchmark table row; all statistics remain available. */
export function BenchmarkModelCard({ group: g, minSamples, children }: {
  group: BenchmarkGroup;
  minSamples: number;
  children: ReactNode;
}) {
  const name = g.model_mixed ? "Mixed models" : g.model ?? "Unknown model";
  const stats = [
    ["Weighted", fmtTps(g.tps.weighted)],
    ["TTFT median", g.ttft_ms.samples ? fmtMs(g.ttft_ms.median) : "N/A"],
    ["Avg time", fmtDuration(g.avg_duration_s)],
    ["Output", fmtTokens(g.output_tokens)],
    ["Requests", fmtInt(g.requests)],
    ["Cache hit", fmtPct(g.cache_hit_rate)],
  ];
  return (
    <article className="benchmark-model-card min-w-0 rounded-2xl border bg-background/40 p-4" aria-label={name}>
      <ModelName model={g.model} mixed={g.model_mixed} className="block font-semibold [overflow-wrap:anywhere]" />
      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {g.effort !== undefined && <span>Effort: {g.effort ?? "unknown"}</span>}
        {g.speed !== undefined && <span>Speed: {g.speed ?? "unknown"}</span>}
      </div>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="text-[10.5px] text-muted-foreground">Median TPS</div>
          <div className="num mt-0.5 text-[28px] leading-none font-semibold tracking-tight">
            {fmtTps(g.tps.median)} <span className="text-[11px] font-normal text-muted-foreground">tok/s</span>
          </div>
        </div>
        <div className="text-right">
          <div className="num text-[13px] font-semibold">{fmtInt(g.samples)} <span className="font-normal text-muted-foreground">samples</span></div>
          <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
            {(Object.entries(g.quality) as [Quality, number][]).filter(([, n]) => n > 0).map(([q, n]) => (
              <span key={q} className="flex items-center gap-1">
                <QualityBadge quality={q} />
                <span className="num text-[10px] text-muted-foreground">{fmtInt(n)}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="my-3 px-1">{children}</div>
      <dl className="grid grid-cols-2 gap-3 border-t pt-3 text-xs">
        <div><dt className="text-[10.5px] text-muted-foreground">Avg TPS</dt><dd className="num mt-1 font-medium">{fmtTps(g.tps.avg)}</dd></div>
        <div><dt className="text-[10.5px] text-muted-foreground">P90 TPS</dt><dd className="num mt-1 font-medium">{fmtTps(g.tps.p90)}</dd></div>
      </dl>
      {g.low_sample && g.samples > 0 && (
        <p className="mt-3 flex items-start gap-1.5 text-[11px] text-partial">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          Fewer than {minSamples} samples — compare with caution.
        </p>
      )}
      <details className="group mt-3 border-t pt-1">
        <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-lg text-[11px] font-medium text-primary outline-offset-2 focus-visible:outline-2 [&::-webkit-details-marker]:hidden">
          More statistics
          <ChevronDown aria-hidden="true" className="size-3.5 transition-transform group-open:rotate-180" />
        </summary>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-1 text-xs">
          {stats.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-[10.5px] text-muted-foreground">{label}</dt>
              <dd className="num mt-1 font-medium">{value}</dd>
            </div>
          ))}
        </dl>
      </details>
    </article>
  );
}
