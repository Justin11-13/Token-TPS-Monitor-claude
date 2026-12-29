import { tr } from "@/lib/language";
import { useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { type CSSProperties, useState } from "react";
import { useTimezone } from "@/hooks/useTimezone";
import { api, type FilterParams } from "@/lib/api";
import { METHOD_TITLES } from "@/lib/benchmark-view";
import { fmtDateTime, fmtPct, fmtTps } from "@/lib/format";
import { rowKey } from "@/lib/intelligence";
import type { BenchmarkGroup, IntelligenceRow } from "@/lib/types";
import { Button, Dot, ModelId, Section, Tube } from "../ui";
import "./comparison.css";

function TestHistory({ filters, scores }: { filters: FilterParams; scores: IntelligenceRow[] }) {
  const tz = useTimezone();
  const runs = useQuery({ queryKey: ["speedtest-runs"], queryFn: api.speedtestRuns });
  const events = [
    ...scores.flatMap(r => r.history.map(h => ({
      id: h.run_id, time: h.started_at, model: r.model, effort: r.effort, provider: r.provider,
      test: tr("Intelligence"), result: h.graded ? h.correct + "/" + h.graded : "N/A",
    }))),
    ...(runs.data?.items ?? []).filter(r => (filters.provider === "all" || filters.provider === r.provider)
      && (!filters.model || filters.model === r.model)).map(r => ({
      id: r.run_id, time: r.started_at, model: r.model, effort: r.effort, provider: r.provider,
      test: r.profile === "quick" ? tr("Quick") : tr("Standard"),
      result: r.generation_tps == null ? "N/A · " + r.status : fmtTps(r.generation_tps) + " tok/s",
    })),
  ].sort((a, b) => b.time - a.time);
  return (
    <div className="bench-history" aria-label={tr("Test history")} role="region" tabIndex={0}>
      {runs.isError && <p>{tr("Speed history unavailable")}</p>}
      {!events.length && <p>{runs.isLoading ? tr("Loading…") : tr("No recorded tests")}</p>}
      {events.map(e => (
        <div key={e.test + e.id} className="bench-event">
          <span className="g-quiet">{fmtDateTime(new Date(e.time * 1000).toISOString(), tz)}</span>
          <span><Dot provider={e.provider} /> {e.model ?? "Unknown"} · {e.effort ?? "Unknown"}</span>
          <span>{e.test}</span><strong>{e.result}</strong>
        </div>
      ))}
    </div>
  );
}

type Pair = { g: BenchmarkGroup; key: string; speed: number; score: number | null };

function ScatterPlot({ rows }: { rows: Pair[] }) {
  const [active, setActive] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const interaction = (id: string) => ({
    "aria-pressed": active === id,
    "data-highlight": (preview ?? active) === id,
    onPointerEnter: () => setPreview(id),
    onPointerLeave: () => setPreview(null),
    onFocus: () => setPreview(id),
    onBlur: () => setPreview(null),
    onClick: () => setActive(active === id ? null : id),
  });
  const points = rows.flatMap(r => r.score == null ? [] : [{ ...r, score: r.score }]);
  if (!points.length) return <p className="g-quiet">{tr("Run both tests at the same effort to plot a model.")}</p>;
  const step = Math.max(1, Math.ceil(Math.max(...points.map(p => p.speed)) / 40)) * 10;
  const span = Math.max(20, Math.ceil((100 - Math.min(...points.map(p => p.score)) * 100) / 20) * 20);
  const ticks = [0, 1, 2, 3, 4];
  const markers = points.map(({ g, key, speed, score }, i) => ({
    id: key + g.method, speed, score,
    color: ["#38bdf8", "#34d399", "#fb923c", "#c084fc", "#f472b6", "#facc15"][i % 6],
    name: g.model + " · " + g.effort,
    method: METHOD_TITLES[g.method]?.title ?? g.method,
    value: fmtTps(speed) + " tok/s · " + fmtPct(score, 1),
  }));
  return (
    <div className="bench-scatter" role="figure" aria-label={tr("Speed versus intelligence")}>
      <div>
        <strong>{tr("Intelligence · % correct ↑")}</strong>
        <div className="bench-plane">
          {ticks.map(t => (
            <div key={t} aria-hidden="true">
              <span className="bench-y" style={{ top: t * 25 + "%" }}>{100 - t * span / 4}%</span>
              <span className="bench-x" style={{ left: t * 25 + "%" }}>{step * t}</span>
            </div>
          ))}
          {markers.map((m, i) => (
            <button type="button" key={m.id} className="bench-point" {...interaction(m.id)}
              aria-label={m.name + " · " + m.method + " · " + m.value} title={m.name + " · " + m.value}
              style={{ left: m.speed / (step * 4) * 100 + "%", top: (1 - m.score) * 10000 / span + "%", "--point-color": m.color } as CSSProperties}>{i + 1}</button>
          ))}
        </div>
        <div className="bench-axis">{tr("Speed · tok/s →")}</div>
      </div>
      <div className="bench-key" role="region" aria-label={tr("Speed versus intelligence")} tabIndex={0}>
        {markers.map((m, i) => (
          <button type="button" key={m.id} {...interaction(m.id)}>
            <b style={{ background: m.color }}>{i + 1}</b>
            <span><strong>{m.name}</strong><br />{m.value}<br /><small className="g-quiet">{m.method}</small></span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function PerformanceChart({ groups, filters }: { groups: BenchmarkGroup[]; filters: FilterParams }) {
  const [history, setHistory] = useState(false);
  const [all, setAll] = useState(false);
  const params = { provider: filters.provider, model: filters.model };
  const board = useQuery({ queryKey: ["intelligence", params], queryFn: () => api.intelligence(params), retry: false });
  const scores = board.data?.rows ?? [];
  const graded = new Map(scores.filter(r => r.score != null && r.model && r.effort).map(r => [rowKey(r), r]));
  const rows = groups.flatMap(g => {
    if (!g.samples || g.tps.median == null || !g.model || g.model_mixed) return [];
    const key = rowKey({ ...g, effort: g.effort ?? null });
    return [{ g, key, speed: g.tps.median, score: graded.get(key)?.score ?? null }];
  }).sort((a, b) => Number(b.score != null) - Number(a.score != null) || b.speed - a.speed);
  const max = Math.max(1, ...rows.map(r => r.speed));
  return (
    <Section title={tr("Speed & Intelligence")}
      note={history ? tr("Latest 200 speed tests and recorded intelligence runs · Newest first") : tr("All time · Same model and effort · Each timing method shown separately")}
      action={<Button aria-expanded={history} onClick={() => setHistory(!history)}><History />{tr("History")}</Button>}>
      {board.isError && <p className="g-quiet">{tr("Intelligence results unavailable")}</p>}
      {history ? <TestHistory filters={filters} scores={scores} /> : (
        <>
        {!board.isLoading && <ScatterPlot rows={rows} />}
        <div role="figure" aria-label={tr("Speed and intelligence by model")}>
          <div className="bench-pair g-quiet"><span>{tr("Model · Effort")}</span><span>{tr("Speed · tok/s")}</span><span>{tr("Intelligence · % correct")}</span></div>
          {(all ? rows : rows.slice(0, 5)).map(({ g, key, speed, score }) => (
            <div key={key + g.method + g.speed} className="bench-pair">
              <div>
                <strong><Dot provider={g.provider} /> <ModelId model={g.model} /> · {g.effort ?? "Unknown"}</strong>
                <div className="g-quiet">{METHOD_TITLES[g.method]?.title ?? g.method} · n={g.samples}{g.low_sample && " · limited"}</div>
              </div>
              <div className="bench-bar">
                <Tube color="#38bdf8" value={100 * speed / max} label={fmtTps(speed) + " tok/s"} />
                <strong>{fmtTps(speed)}</strong>
              </div>
              <div className="bench-bar">
                <Tube color="#36d5ae" value={score == null ? null : score * 100} label={score == null ? tr("No matching score") : fmtPct(score, 1)} />
                <strong>{score == null ? "—" : fmtPct(score, 1)}</strong>
              </div>
            </div>
          ))}
          {!rows.length && <p>{tr("No model speed samples yet.")}</p>}
          <div className="bench-foot g-quiet">
            <span>{board.isLoading ? tr("Loading scores…") : "— No matching graded test"}</span>
            {rows.length > 5 && <Button variant="quiet" onClick={() => setAll(!all)}>{all ? tr("Show less") : "Show all " + rows.length}</Button>}
          </div>
        </div>
        </>
      )}
    </Section>
  );
}
