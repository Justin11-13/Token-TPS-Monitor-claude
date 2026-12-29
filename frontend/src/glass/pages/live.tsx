import { tr } from "@/lib/language";
import { TodayAgents } from "../timeline";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import type { SeriesDef } from "@/lib/series";
import { PROVIDER_META } from "@/components/common";
import { api } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtDuration, fmtInt, fmtMs, fmtRelative, fmtTokens, fmtTps } from "@/lib/format";
import { providersInScope } from "@/lib/overview-view";
import type { ActiveSession, LiveRequest, LiveTurn } from "@/lib/types";
import { BarPlot, Legend, PlotReflection } from "../charts";
import { useFlip, useNow } from "../motion";
import { Dot, Empty, Loading, ModelId, PageHead, Pane, Problem, Roll, Scroller, Section, TableFrame, Trust } from "../ui";

function Lane({ s, now }: { s: ActiveSession; now: number }) {
  const running = s.running_turn;
  const elapsed = running ? Math.max(0, (now - Date.parse(running.started_at)) / 1000) : null;
  return (
    <li className="g-lane" data-running={Boolean(running)} data-flip={s.session_key} data-lit>
      <span className="g-lane-flow" aria-hidden="true" />
      <div className="g-lane-name">
        <strong>{s.project_name ?? "Unknown project"}</strong>
        <span><Dot provider={s.provider} />{PROVIDER_META[s.provider].label}{s.is_subagent && `, ${s.agent_role ?? "subagent"}`} <ModelId model={s.last_model} /></span>
      </div>
      <dl>
        <div><dt>{running ? tr("Running for") : tr("Last event")}</dt><dd>{elapsed !== null ? <Roll text={fmtDuration(elapsed)} /> : fmtRelative(s.last_event_at, now)}</dd></div>
        <div><dt>{tr("Output")}</dt><dd><Roll text={fmtTokens(s.recent_output ?? 0)} /></dd></div>
        <div><dt>{tr("Responses")}</dt><dd><Roll text={fmtInt(s.recent_requests)} /></dd></div>
      </dl>
    </li>
  );
}

function Responses({ items, now }: { items: LiveRequest[]; now: number }) {
  const body = useRef<HTMLTableSectionElement>(null);
  useFlip(body, items);
  // The same second can hold several responses; number repeats so each row keeps a stable identity.
  const seen = new Map<string, number>();
  return (
    <TableFrame label={tr("Latest responses")} className="is-tall">
      <table className="g-table min-w-[620px]">
        <thead><tr><th>{tr("Time")}</th><th>{tr("Model")}</th><th>{tr("Project")}</th><th className="is-num">{tr("Output")}</th><th className="is-num">{tr("Processed")}</th><th>{tr("Quality")}</th></tr></thead>
        <tbody ref={body}>
          {items.map((r) => {
            const base = `${r.ts}|${r.session_key}|${r.output}`;
            const n = seen.get(base) ?? 0;
            seen.set(base, n + 1);
            const id = `${base}|${n}`;
            return (
              <tr key={id} data-flip={id}>
                <td className="whitespace-nowrap">{fmtRelative(r.ts, now)}</td>
                <td><span className="g-inline"><Dot provider={r.provider} /><ModelId model={r.model} />{r.effort && <span className="text-muted-foreground">{r.effort}</span>}</span></td>
                <td className="max-w-40 truncate">{r.project_name ?? "—"}</td>
                <td className="is-num is-strong">{fmtTokens(r.output)}</td>
                <td className="is-num">{fmtTokens(r.processed_total)}</td>
                <td><Trust quality={r.quality} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </TableFrame>
  );
}

function Turns({ items, now }: { items: LiveTurn[]; now: number }) {
  const list = useRef<HTMLUListElement>(null);
  useFlip(list, items);
  if (!items.length) return <Empty title={tr("No completed turns yet")} />;
  return (
    <Scroller className="g-turns" role="region" aria-label={tr("Recently completed turns")} tabIndex={0}>
      <ul ref={list}>
        {items.map((t) => (
          <li key={t.turn_key} data-flip={t.turn_key} data-lit>
            <div>
              <span className="g-inline"><Dot provider={t.provider} /><ModelId model={t.model} mixed={t.model_mixed} /></span>
              <span>{fmtTokens(t.output)} out in {fmtDuration(t.seconds)}{t.ttft_ms !== null && `, first token ${fmtMs(t.ttft_ms)}`}, {fmtRelative(t.ended_at, now)}</span>
            </div>
            <strong className="num">{fmtTps(t.tps)}</strong>
            <Trust quality={t.quality} compact />
          </li>
        ))}
      </ul>
    </Scroller>
  );
}

export function LiveView() {
  const { filters } = useFilters();
  const now = useNow();
  const q = useQuery({ queryKey: ["live", filters.provider], queryFn: () => api.live(filters.provider), refetchInterval: 10_000 });
  const providers = providersInScope(filters.provider);
  const lanes = useRef<HTMLUListElement>(null);
  const series = useMemo<SeriesDef[]>(() => providers.map((p) => ({ key: p, label: PROVIDER_META[p].label, color: PROVIDER_META[p].color })), [providers]);
  const minutes = useMemo(() => (q.data?.output_per_minute ?? []).map((m) => ({
    label: new Date(m.t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
    codex: m.codex,
    claude: m.claude,
  })), [q.data]);
  // Five-minute sums: a calmer curve under the glass than 60 separate minutes.
  const tide = useMemo(() => Array.from({ length: Math.ceil(minutes.length / 5) }, (_, i) => minutes.slice(i * 5, i * 5 + 5).reduce(
    (sum, m) => ({ label: sum.label, codex: sum.codex + m.codex, claude: sum.claude + m.claude }),
    { label: minutes[i * 5].label, codex: 0, claude: 0 },
  )), [minutes]);
  useFlip(lanes, q.data?.active_sessions);

  if (q.isLoading) return <><PageHead title={tr("Live Monitor")} /><Loading label={tr("Connecting to collector")} /></>;
  if (q.isError || !q.data) return <><PageHead title={tr("Live Monitor")} /><Problem error={q.error} /></>;
  const d = q.data;
  const running = d.active_sessions.filter((s) => s.running_turn).length;
  const lastHour = minutes.reduce((sum, m) => sum + providers.reduce((s, p) => s + m[p], 0), 0);

  return (
    <>
      <PageHead title={tr("Live Monitor")}>
        {tr("Collector")} <span className="capitalize">{d.collector.state}</span>, last new data {fmtRelative(d.collector.last_change_at, now)}
      </PageHead>

      <section className="g-stage" aria-label={tr("Output per minute, last hour")}>
        <div className="g-stage-head">
          <div>
            <p className="g-hero-label">{tr("Output tokens, last 60 minutes")}</p>
            <p className="g-hero"><Roll text={fmtTokens(lastHour)} /></p>
          </div>
          <div className="g-stage-side"><Legend series={series} /><p className="g-quiet">{tr("By completion minute, not an instantaneous speed")}</p></div>
        </div>
        <BarPlot rows={minutes} series={series} height={230} dense />
        <div className="g-pool">
          <PlotReflection rows={tide} series={series} />
          <div className="g-plates">
          <div className="g-plate" data-lit><Pane kind="plate" /><div className="g-plate-label">{tr("Running turns")}</div><div className="g-plate-value"><Roll text={fmtInt(running)} /></div><div className="g-plate-note">{tr("Started and not finished yet")}</div></div>
          <div className="g-plate" data-lit><Pane kind="plate" /><div className="g-plate-label">{tr("Active sessions")}</div><div className="g-plate-value"><Roll text={fmtInt(d.active_sessions.length)} /></div><div className="g-plate-note">{tr("Seen in the last")} {d.window_minutes} {tr("minutes")}</div></div>
          <div className="g-plate" data-lit><Pane kind="plate" /><div className="g-plate-label">{tr("Real-time speed")}</div><div className="g-plate-value">N/A</div><div className="g-plate-note">{tr("Local logs have no per-token stream")}</div></div>
          </div>
        </div>
      </section>

      <TodayAgents live />
      <Section title={tr("Active sessions")} note={tr("Updates with every committed change")} flush>
        {d.active_sessions.length === 0 ? (
          <Empty title={tr("No session activity in this window")}>{tr("The collector keeps watching the log folders. New activity appears here within seconds.")}</Empty>
        ) : (
          <ul ref={lanes} className="g-lanes">{d.active_sessions.map((s) => <Lane key={s.session_key} s={s} now={now} />)}</ul>
        )}
      </Section>

      <div className="g-split is-wide-first">
        <Section title={tr("Latest responses")} note={tr("Newest confirmed usage")} flush><Responses items={d.recent_requests} now={now} /></Section>
        <Section title={tr("Completed turns")} note={tr("Output ÷ whole task time, tokens per second")} flush><Turns items={d.recent_turns} now={now} /></Section>
      </div>
      <p className="g-foot">{d.realtime_tps.note}</p>
    </>
  );
}
