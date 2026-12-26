import { useQuery } from "@tanstack/react-query";
import { Clock3, Radio, Timer } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MiniBars, type SeriesDef } from "@/components/charts";
import {
  EmptyState,
  ErrorState,
  Loading,
  ModelName,
  Note,
  PageHeader,
  Panel,
  PROVIDER_META,
  ProviderBadge,
  ProviderDot,
  QualityBadge,
} from "@/components/common";
import { api } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtDuration, fmtMs, fmtRelative, fmtTokens, fmtTps } from "@/lib/format";
import type { ActiveSession, ProviderId } from "@/lib/types";
import { cn } from "@/lib/utils";

function useNow(interval = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), interval);
    return () => window.clearInterval(t);
  }, [interval]);
  return now;
}

function SessionCard({ s, now }: { s: ActiveSession; now: number }) {
  const running = s.running_turn;
  const elapsed = running ? (now - Date.parse(running.started_at)) / 1000 : null;
  return (
    <div className={cn("relative flex h-full flex-col overflow-hidden rounded-2xl border bg-card/80 p-4", running && "ring-1 ring-primary/25")}>
      {running && (
        <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden">
          <div className="h-full w-1/3 animate-[shimmer_1.6s_ease-in-out_infinite] bg-[linear-gradient(90deg,transparent,var(--primary),transparent)]" />
        </div>
      )}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <ProviderBadge provider={s.provider} />
            {s.is_subagent && <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">subagent</span>}
          </div>
          <div className="mt-2 truncate text-[13.5px] font-semibold">{s.project_name ?? "Unknown project"}</div>
          <ModelName model={s.last_model} className="text-muted-foreground" />
        </div>
        <div className="text-right">
          {running ? (
            <div className="flex items-center gap-1.5 text-xs font-medium text-primary">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-pulse-ring rounded-full bg-primary" />
                <span className="relative inline-flex size-2 rounded-full bg-primary" />
              </span>
              Running
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">Recently active</div>
          )}
          <div className="mt-1 text-[11px] text-muted-foreground">{fmtRelative(s.last_event_at, now)}</div>
        </div>
      </div>
      <div className="mt-auto grid grid-cols-3 gap-2 border-t pt-3 text-center">
        <div>
          <div className="num text-[15px] font-semibold">{elapsed !== null ? fmtDuration(elapsed) : "—"}</div>
          <div className="text-[10.5px] text-muted-foreground">turn elapsed</div>
        </div>
        <div>
          <div className="num text-[15px] font-semibold">{fmtTokens(s.recent_output ?? 0)}</div>
          <div className="text-[10.5px] text-muted-foreground">output · window</div>
        </div>
        <div>
          <div className="num text-[15px] font-semibold">{s.recent_requests}</div>
          <div className="text-[10.5px] text-muted-foreground">responses</div>
        </div>
      </div>
    </div>
  );
}

export function LivePage() {
  const { filters } = useFilters();
  const now = useNow();
  const q = useQuery({
    queryKey: ["live", filters.provider],
    queryFn: () => api.live(filters.provider),
    refetchInterval: 10_000,
  });
  const providers: ProviderId[] = filters.provider === "codex" || filters.provider === "claude" ? [filters.provider] : ["codex", "claude"];
  const series: SeriesDef[] = providers.map((p) => ({ key: p, label: PROVIDER_META[p].label, color: PROVIDER_META[p].color }));
  const minutes = useMemo(
    () =>
      (q.data?.output_per_minute ?? []).map((m) => ({
        label: new Date(m.t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
        codex: m.codex,
        claude: m.claude,
      })),
    [q.data],
  );

  if (q.isLoading) return <Loading label="Connecting to collector" />;
  if (q.isError || !q.data) return <ErrorState error={q.error} />;
  const d = q.data;
  const running = d.active_sessions.filter((s) => s.running_turn).length;
  const lastHour = minutes.reduce((acc, m) => acc + providers.reduce((s, p) => s + (m[p] as number), 0), 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Live Monitor"
        subtitle={`Sessions active in the last ${d.window_minutes} minutes · refreshed on every committed change`}
        actions={
          <div className="flex items-center gap-2 rounded-xl border bg-card/70 px-3 py-1.5 text-xs">
            <Radio className="size-3.5 text-measured" />
            Collector <span className="font-medium capitalize">{d.collector.state}</span>
            <span className="text-muted-foreground">· last new data {fmtRelative(d.collector.last_change_at, now)}</span>
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        {[
          { icon: Timer, label: "Running turns", value: String(running), sub: `${d.active_sessions.length} active sessions` },
          { icon: Clock3, label: "Output · last 60 min", value: fmtTokens(lastHour), sub: "completed responses" },
          {
            icon: Radio,
            label: "Real-time output TPS",
            value: "N/A",
            sub: "no per-token stream in local logs",
          },
        ].map((c) => (
          <div key={c.label} className="rounded-2xl border bg-card/80 p-4">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <c.icon className="size-3.5" />
              {c.label}
            </div>
            <div className="num mt-2 text-[26px] font-semibold">{c.value}</div>
            <div className="text-xs text-muted-foreground">{c.sub}</div>
          </div>
        ))}
      </div>

      <Panel title="Output per minute · last hour" description="Observed tokens of completed responses, by completion minute — not an instantaneous speed">
        <MiniBars data={minutes} series={series} height={170} />
      </Panel>

      <div>
        <h3 className="mb-3 text-[13px] font-semibold">Active sessions</h3>
        {d.active_sessions.length === 0 ? (
          <Panel>
            <EmptyState title="No session activity in this window">
              The collector keeps watching the Codex and Claude log folders; new activity appears here within seconds.
            </EmptyState>
          </Panel>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {d.active_sessions.map((s) => (
              <SessionCard key={s.session_key} s={s} now={now} />
            ))}
          </div>
        )}
      </div>

      <div className="grid gap-4 xl:grid-cols-5">
        <Panel title="Latest responses" description="Newest confirmed usage facts" className="xl:col-span-3" bodyClassName="px-0 pb-2">
          <div className="relative h-[440px]">
          <div className="absolute inset-0 overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-card">
                <tr className="border-b text-left text-[11px] tracking-wide text-muted-foreground uppercase">
                  <th className="px-5 py-2 font-medium">Time</th>
                  <th className="px-2 py-2 font-medium">Model</th>
                  <th className="px-2 py-2 font-medium">Project</th>
                  <th className="px-2 py-2 text-right font-medium">Output</th>
                  <th className="px-2 py-2 text-right font-medium">Processed</th>
                  <th className="px-5 py-2 text-right font-medium">Quality</th>
                </tr>
              </thead>
              <tbody>
                {d.recent_requests.map((r, i) => (
                  <tr key={`${r.ts}-${i}`} className="border-b border-border/50 hover:bg-secondary/30">
                    <td className="px-5 py-2 whitespace-nowrap text-muted-foreground">{fmtRelative(r.ts, now)}</td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-2">
                        <ProviderDot provider={r.provider} className="size-1.5" />
                        <ModelName model={r.model} />
                        {r.effort && <span className="text-[10.5px] text-muted-foreground">{r.effort}</span>}
                      </div>
                    </td>
                    <td className="max-w-[160px] truncate px-2 py-2 text-muted-foreground">{r.project_name ?? "—"}</td>
                    <td className="num px-2 py-2 text-right font-medium">{fmtTokens(r.output)}</td>
                    <td className="num px-2 py-2 text-right text-muted-foreground">{fmtTokens(r.processed_total)}</td>
                    <td className="px-5 py-2 text-right">
                      <QualityBadge quality={r.quality} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </div>
        </Panel>
        <Panel title="Recently completed turns" description="End-to-End TPS = output ÷ task time" className="xl:col-span-2" bodyClassName="pb-2">
          <div className="relative h-[440px]">
          <div className="absolute inset-0 space-y-2 overflow-y-auto pr-1">
            {d.recent_turns.length === 0 && <EmptyState title="No completed turns yet" />}
            {d.recent_turns.map((t) => (
              <div key={t.turn_key} className="flex items-center justify-between gap-3 rounded-xl bg-secondary/40 px-3 py-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-xs">
                    <ProviderDot provider={t.provider} className="size-1.5" />
                    <ModelName model={t.model} mixed={t.model_mixed} className="truncate" />
                  </div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    {fmtTokens(t.output)} out · {fmtDuration(t.seconds)}
                    {t.ttft_ms !== null && <> · TTFT {fmtMs(t.ttft_ms)}</>} · {fmtRelative(t.ended_at, now)}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="num text-[15px] font-semibold">{fmtTps(t.tps)}</span>
                  <QualityBadge quality={t.quality} />
                </div>
              </div>
            ))}
          </div>
          </div>
        </Panel>
      </div>

      <Note>{d.realtime_tps.note}</Note>
    </div>
  );
}
