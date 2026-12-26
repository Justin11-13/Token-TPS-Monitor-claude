import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, BookOpen } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { EmptyState, ErrorState, Loading, ModelName, Note, PageHeader, Panel, PROVIDER_META, ProviderDot, QualityBadge } from "@/components/common";
import { ModelComparison } from "@/components/model-comparison";
import { BenchmarkModelCard } from "@/components/benchmark-model-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { localDate, useTimezone } from "@/hooks/useTimezone";
import { api } from "@/lib/api";
import { excludedReasons, groupsByMethod, METHOD_TITLES, METRICS, RANGES } from "@/lib/benchmark-view";
import { useFilters } from "@/lib/filters";
import { fmtDuration, fmtInt, fmtMs, fmtPct, fmtTokens, fmtTps, reasonLabel } from "@/lib/format";
import type { BenchmarkGroup, ProviderId, Quality } from "@/lib/types";
import { cn } from "@/lib/utils";

const GUIDE_KEY = "aium.benchmark.guide";

function readGuidePref(): boolean {
  try {
    const pref = window.localStorage.getItem(GUIDE_KEY);
    if (pref === "open") return true;
    if (pref === "closed" || pref === "0") return false;
  } catch {
    /* Default to collapsed when storage is unavailable. */
  }
  // Older builds automatically wrote "1" on mount, even without a user choice.
  return false;
}

function GuideCard({ step, title, children }: { step: number; title: string; children: React.ReactNode }) {
  return (
    <div className="flex h-full flex-col rounded-2xl border bg-card/80 p-4">
      <div className="flex items-center gap-2">
        <span className="grid size-6 place-items-center rounded-lg bg-primary/15 text-[11px] font-semibold text-primary">{step}</span>
        <h3 className="text-[13px] font-semibold">{title}</h3>
      </div>
      <div className="mt-3 flex flex-1 flex-col gap-2 text-[11.5px] leading-relaxed text-muted-foreground">{children}</div>
    </div>
  );
}

function BenchmarkGuide() {
  const color = "var(--codex)";
  return (
    <div className="grid gap-3 sm:auto-rows-fr sm:grid-cols-2 xl:grid-cols-4">
      <GuideCard step={1} title="Choose what speed means">
        <div>
          <span className="font-medium text-foreground">Generation TPS</span> — output tokens ÷ time after the first streamed
          output. Closest to the model's own speed.
        </div>
        <div>
          <span className="font-medium text-foreground">Request TPS</span> — also counts waiting for the first token.
        </div>
        <div>
          <span className="font-medium text-foreground">End-to-End TPS</span> — whole task, including tools and your approvals.
          Always the lowest.
        </div>
      </GuideCard>
      <GuideCard step={2} title="Read one row">
        <div className="rounded-xl border bg-background/50 px-3 py-3">
          <div className="relative h-6">
            <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
            <div
              className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
              style={{ left: 0, width: "78%", background: `linear-gradient(90deg, color-mix(in oklch, ${color} 10%, transparent), color-mix(in oklch, ${color} 45%, transparent))` }}
            />
            <div className="absolute top-1 bottom-1 w-px bg-foreground/50" style={{ left: "52%" }} />
            <div className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card" style={{ left: "45%", background: color }} />
          </div>
          <div className="mt-2 grid grid-cols-3 text-center text-[10.5px]">
            <span>● median</span>
            <span>┃ average</span>
            <span>▬ to P90</span>
          </div>
        </div>
        <div>
          <span className="font-medium text-foreground">Median</span> is the number to compare; <span className="font-medium text-foreground">P90</span> is
          the fast end; <span className="font-medium text-foreground">Weighted</span> = all output ÷ all time.
        </div>
      </GuideCard>
      <GuideCard step={3} title="Compare fairly">
        <div>Only compare rows inside the same section — each section is one provider and one measuring method.</div>
        <div>Keep effort and speed the same (use the “+ Effort + Speed” grouping).</div>
        <div>
          Trust rows with enough samples; <AlertTriangle className="inline size-3 text-partial" /> marks fewer than the threshold
          (default 20).
        </div>
        <div>These are real, mixed tasks — a guide, not a lab ranking. For a controlled test use Speed Test.</div>
      </GuideCard>
      <GuideCard step={4} title="Trust levels">
        <div className="flex items-start gap-2">
          <QualityBadge quality="Measured" /> <span>exact provider timing / tokens</span>
        </div>
        <div className="flex items-start gap-2">
          <QualityBadge quality="Estimated" /> <span>real data, timing derived from log timestamps</span>
        </div>
        <div className="flex items-start gap-2">
          <QualityBadge quality="Partial" /> <span>incomplete evidence, excluded by default</span>
        </div>
        <div className="mt-auto">Claude currently has End-to-End only; per-request Claude speed comes from Speed Test.</div>
      </GuideCard>
    </div>
  );
}

function Chip({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("rounded-md bg-secondary px-1.5 py-0.5 text-[10.5px] text-muted-foreground", className)}>{children}</span>;
}

function QualityBar({ quality }: { quality: Partial<Record<Quality, number>> }) {
  const total = Object.values(quality).reduce((a, b) => a + (b ?? 0), 0) || 1;
  const colors: Record<Quality, string> = {
    Measured: "var(--measured)",
    Estimated: "var(--estimated)",
    Partial: "var(--partial)",
    Unavailable: "var(--unavailable)",
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="flex h-1.5 w-16 overflow-hidden rounded-full bg-secondary">
          {(Object.keys(colors) as Quality[]).map((q) =>
            quality[q] ? <div key={q} style={{ width: `${((quality[q] ?? 0) / total) * 100}%`, background: colors[q] }} /> : null,
          )}
        </div>
      </TooltipTrigger>
      <TooltipContent>
        {Object.entries(quality)
          .map(([q, n]) => `${q}: ${n}`)
          .join(" · ")}
      </TooltipContent>
    </Tooltip>
  );
}

function Distribution({ g, max, color }: { g: BenchmarkGroup; max: number; color: string }) {
  const { median, p90, avg } = g.tps;
  if (median === null || max <= 0) return <div className="h-6 text-xs text-muted-foreground">—</div>;
  const pos = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <div className="relative h-6">
      <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border" />
      <div
        className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
        style={{ left: 0, width: pos(p90 ?? median), background: `linear-gradient(90deg, color-mix(in oklch, ${color} 10%, transparent), color-mix(in oklch, ${color} 45%, transparent))` }}
      />
      {avg !== null && <div className="absolute top-1 bottom-1 w-px bg-foreground/50" style={{ left: pos(avg) }} title={`avg ${fmtTps(avg)}`} />}
      <div
        className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card"
        style={{ left: pos(median), background: color, boxShadow: `0 0 0 3px color-mix(in oklch, ${color} 25%, transparent)` }}
        title={`median ${fmtTps(median)}`}
      />
    </div>
  );
}

function MethodSection({ method, groups, minSamples }: { method: string; groups: BenchmarkGroup[]; minSamples: number }) {
  const meta = METHOD_TITLES[method] ?? { title: method, desc: "" };
  const provider = groups[0]?.provider as ProviderId;
  const color = PROVIDER_META[provider]?.color ?? "var(--primary)";
  const withSamples = groups.filter((g) => g.samples > 0);
  const empty = groups.length - withSamples.length;
  const max = Math.max(1, ...withSamples.map((g) => g.tps.p90 ?? g.tps.median ?? 0));
  const excluded = excludedReasons(groups);
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <ProviderDot provider={provider} /> {meta.title}
        </span>
      }
      description={meta.desc}
      bodyClassName="px-0 pb-3"
      action={
        <span className="text-[11px] text-muted-foreground">
          scale 0 – {fmtTps(max)} tok/s · ● median ┃ avg ▬ to P90
        </span>
      }
    >
      <div className="grid gap-3 px-4 min-[900px]:grid-cols-2 xl:hidden">
        {withSamples.map((g, i) => (
          <BenchmarkModelCard key={i} group={g} minSamples={minSamples}>
            <Distribution g={g} max={max} color={color} />
          </BenchmarkModelCard>
        ))}
      </div>
      <div className="hidden overflow-x-auto xl:block" role="region" aria-label={`${meta.title} statistics`} tabIndex={0}>
        <table className="w-full min-w-[1060px] text-xs">
          <thead>
            <tr className="border-b text-left text-[10.5px] tracking-wide text-muted-foreground uppercase">
              <th className="px-5 py-2 font-medium">Model</th>
              <th className="px-2 py-2 font-medium">Samples</th>
              <th className="w-[26%] px-2 py-2 font-medium">Distribution</th>
              <th className="px-2 py-2 text-right font-medium">Median</th>
              <th className="px-2 py-2 text-right font-medium">Avg</th>
              <th className="px-2 py-2 text-right font-medium">P90</th>
              <th className="px-2 py-2 text-right font-medium" title="ΣOutput ÷ ΣTask time">Weighted</th>
              <th className="px-2 py-2 text-right font-medium">TTFT med.</th>
              <th className="px-2 py-2 text-right font-medium">Avg time</th>
              <th className="px-2 py-2 text-right font-medium">Output</th>
              <th className="px-2 py-2 text-right font-medium">Requests</th>
              <th className="px-5 py-2 text-right font-medium">Cache hit</th>
            </tr>
          </thead>
          <tbody>
            {withSamples.map((g, i) => (
              <tr key={i} className="border-b border-border/50 last:border-0 hover:bg-secondary/30">
                <td className="px-5 py-2.5">
                  <div className="flex flex-col gap-1">
                    <ModelName model={g.model} mixed={g.model_mixed} className="[overflow-wrap:anywhere]" />
                    <div className="flex flex-wrap gap-1">
                      {g.effort !== undefined && <Chip>effort: {g.effort ?? "unknown"}</Chip>}
                      {g.speed !== undefined && <Chip>speed: {g.speed ?? "unknown"}</Chip>}
                    </div>
                  </div>
                </td>
                <td className="px-2 py-2.5">
                  <div className="flex items-center gap-2">
                    <span className="num font-medium">{fmtInt(g.samples)}</span>
                    {g.low_sample && g.samples > 0 && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <AlertTriangle className="size-3.5 text-partial" />
                        </TooltipTrigger>
                        <TooltipContent>Fewer than {minSamples} samples — comparisons are unreliable.</TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                  <div className="mt-1">
                    <QualityBar quality={g.quality} />
                  </div>
                </td>
                <td className="px-2 py-2.5">
                  <Distribution g={g} max={max} color={color} />
                </td>
                <td className="num px-2 py-2.5 text-right text-[13px] font-semibold">{fmtTps(g.tps.median)}</td>
                <td className="num px-2 py-2.5 text-right">{fmtTps(g.tps.avg)}</td>
                <td className="num px-2 py-2.5 text-right">{fmtTps(g.tps.p90)}</td>
                <td className="num px-2 py-2.5 text-right">{fmtTps(g.tps.weighted)}</td>
                <td className="num px-2 py-2.5 text-right">{g.ttft_ms.samples ? fmtMs(g.ttft_ms.median) : "N/A"}</td>
                <td className="num px-2 py-2.5 text-right">{fmtDuration(g.avg_duration_s)}</td>
                <td className="num px-2 py-2.5 text-right">{fmtTokens(g.output_tokens)}</td>
                <td className="num px-2 py-2.5 text-right">{fmtInt(g.requests)}</td>
                <td className="num px-5 py-2.5 text-right">{fmtPct(g.cache_hit_rate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {withSamples.length === 0 && <EmptyState title="No turns with valid timing in this range" />}
      {Object.keys(excluded).length > 0 && (
        <div className="px-5 pt-3 text-[11px] text-muted-foreground">
          {empty > 0 && `${empty} group(s) have no valid samples. `}
          Excluded turns:{" "}
          {Object.entries(excluded)
            .sort((a, b) => b[1] - a[1])
            .map(([k, v]) => `${reasonLabel(k)} (${v})`)
            .join(" · ")}
        </div>
      )}
    </Panel>
  );
}

export function BenchmarkPage() {
  const { filters } = useFilters();
  const tz = useTimezone();
  const [range, setRange] = useState(1);
  const [metric, setMetric] = useState<string>("generation");
  const [grouping, setGrouping] = useState("model_effort_speed");
  const [qualities, setQualities] = useState<Quality[]>(["Measured", "Estimated"]);
  const r = RANGES[range];
  const params = {
    ...filters,
    start: r.days === null ? undefined : localDate(tz, -r.days),
    end: r.days === null ? undefined : localDate(tz),
    grouping,
    metric,
    quality: qualities.join(","),
  };
  const q = useQuery({ queryKey: ["benchmarks", params], queryFn: () => api.benchmarks(params) });
  const comparisonParams = { ...params, grouping: "model_effort" };
  const comparison = useQuery({ queryKey: ["benchmarks", comparisonParams], queryFn: () => api.benchmarks(comparisonParams) });
  const sections = useMemo(() => groupsByMethod(q.data?.groups ?? []), [q.data]);

  const [guide, setGuide] = useState(readGuidePref);
  const guideId = useId();
  const extraFiltersId = useId();
  const [extraFiltersOpen, setExtraFiltersOpen] = useState(false);
  const toggleGuide = () => {
    const next = !guide;
    setGuide(next);
    try {
      window.localStorage.setItem(GUIDE_KEY, next ? "open" : "closed");
    } catch {
      /* The toggle still works when storage is unavailable. */
    }
  };

  const toggleQuality = (x: Quality) =>
    setQualities((cur) => (cur.includes(x) ? (cur.length > 1 ? cur.filter((c) => c !== x) : cur) : [...cur, x]));

  return (
    <div className="benchmark-page space-y-5">
      <PageHeader
        title="Model Benchmark"
        subtitle="Observed speed of real tasks, grouped by model, effort and speed — methods are never pooled"
        actions={
          <button
            type="button"
            onClick={toggleGuide}
            aria-expanded={guide}
            aria-controls={guideId}
            className={cn(
              "flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors",
              guide ? "border-primary/30 bg-primary/10 text-primary" : "bg-card/70 text-muted-foreground hover:text-foreground",
            )}
          >
            <BookOpen className="size-3.5" /> How to read
          </button>
        }
      />
      <section className="benchmark-controls grid gap-3 rounded-2xl border bg-card/70 p-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Benchmark filters">
        <div className="min-w-0">
          <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">Speed metric · tok/s</div>
          <div className="flex rounded-xl bg-secondary/70 p-1" role="group" aria-label="Speed metric">
            {METRICS.map((m) => (
              <Tooltip key={m.value}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={m.label}
                    aria-pressed={metric === m.value}
                    onClick={() => setMetric(m.value)}
                    className={cn(
                      "min-h-10 min-w-0 flex-1 rounded-lg px-1.5 text-[11px] font-medium transition-colors",
                      metric === m.value ? "bg-card text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {m.short}
                  </button>
                </TooltipTrigger>
                <TooltipContent>{m.hint}</TooltipContent>
              </Tooltip>
            ))}
          </div>
        </div>
        <div className="min-w-0">
          <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">Time range</div>
          <div className="flex rounded-xl bg-secondary/70 p-1" role="group" aria-label="Time range">
            {RANGES.map((x, i) => (
              <button
                key={x.label}
                type="button"
                aria-pressed={range === i}
                onClick={() => setRange(i)}
                className={cn("min-h-10 min-w-0 flex-1 rounded-lg px-1 text-[11px] font-medium transition-colors", range === i ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {x.label}
              </button>
            ))}
          </div>
        </div>
        <button
          type="button"
          aria-expanded={extraFiltersOpen}
          aria-controls={extraFiltersId}
          onClick={() => setExtraFiltersOpen((open) => !open)}
          className="flex min-h-9 items-center justify-between gap-2 rounded-lg px-1 text-[11px] text-primary sm:col-span-2 lg:hidden"
        >
          <span>{extraFiltersOpen ? "Fewer filters" : "More filters"}</span>
          <span className="text-muted-foreground">{qualities.length} quality levels</span>
        </button>
        <div id={extraFiltersId} className={cn("gap-3 sm:col-span-2 sm:grid-cols-2 xl:contents", extraFiltersOpen ? "grid" : "hidden lg:grid")}>
          <div className="min-w-0">
            <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">Group by</div>
            <div className="flex rounded-xl bg-secondary/70 p-1" role="group" aria-label="Group by">
              {[
                ["model", "Model"],
                ["model_effort", "+ Effort"],
                ["model_effort_speed", "+ Effort + Speed"],
              ].map(([v, l]) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={grouping === v}
                  onClick={() => setGrouping(v)}
                  className={cn("min-h-10 min-w-0 flex-1 rounded-lg px-1 text-[11px] font-medium transition-colors", grouping === v ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-0">
            <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">Data quality</div>
            <div className="flex rounded-xl bg-secondary/70 p-1" role="group" aria-label="Data quality">
              {(["Measured", "Estimated", "Partial"] as Quality[]).map((x) => (
                <button
                  key={x}
                  type="button"
                  aria-pressed={qualities.includes(x)}
                  onClick={() => toggleQuality(x)}
                  className={cn("flex min-h-10 min-w-0 flex-1 items-center justify-center rounded-lg px-1 transition-colors", qualities.includes(x) ? "bg-card shadow-sm" : "opacity-45 hover:opacity-80")}
                >
                  <QualityBadge quality={x} className="text-[9px]" />
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>
      <div id={guideId} hidden={!guide}>{guide && <BenchmarkGuide />}</div>

      {comparison.data && <ModelComparison groups={comparison.data.groups} metric={metric} />}
      {q.isLoading && <Loading />}
      {q.isError && <ErrorState error={q.error} />}
      {q.data && (
        <>
          {sections.length === 0 ? (
            <Panel>
              <EmptyState title="No samples for this metric in this range">
                Try a longer range, include more quality levels, or switch metric. Claude request-level metrics need the
                optional local telemetry or a Speed Test run.
              </EmptyState>
            </Panel>
          ) : (
            sections.map(([method, groups]) => <MethodSection key={method} method={method} groups={groups} minSamples={q.data.min_samples} />)
          )}

          <Panel title="Metric availability" description="What each provider's local data can support today">
            <div className="grid gap-4 md:grid-cols-2">
              {(Object.keys(q.data.availability) as ProviderId[]).map((p) => (
                <div key={p} className="rounded-xl border bg-secondary/25 p-3">
                  <div className="mb-2 flex items-center gap-2 text-xs font-semibold">
                    <ProviderDot provider={p} /> {PROVIDER_META[p].label}
                  </div>
                  <div className="space-y-1.5">
                    {Object.entries(q.data.availability[p]).map(([metric, info]) => (
                      <div key={metric} className="flex flex-wrap items-start justify-between gap-2 text-xs">
                        <div>
                          <div className="font-medium capitalize">{metric.replace(/_/g, "-")}</div>
                          <div className="text-[11px] text-muted-foreground [overflow-wrap:anywhere]">{info.note}</div>
                        </div>
                        <QualityBadge quality={info.quality} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Panel>
          <Note tone="warn">
            {q.data.caveat} Statistics: arithmetic mean, Type-7 linear-interpolated median / P90; groups below {q.data.min_samples}{" "}
            samples are flagged. Turns spanning several models are listed as “Mixed models” and never split by output share.
          </Note>
        </>
      )}
    </div>
  );
}
