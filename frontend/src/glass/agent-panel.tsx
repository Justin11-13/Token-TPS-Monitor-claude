import { chinese, tr } from "@/lib/language";
import { useState } from "react";
import { useFilters } from "@/lib/filters";
import { fmtTokens, fmtPct, fmtDuration, shortKey } from "@/lib/format";
import { useAgents, type Agent, type Report } from "./agents";
import { Sankey } from "./sankey";
import { Timeline } from "./timeline";
import { Button, Loading, Problem, Section, Segmented, Pane, Dot } from "./ui";

type Entry = Pick<Agent, "tokens" | "seconds" | "role">;
const metrics = {
  Processed: (a: Entry) => a.tokens.processed_total,
  Requests: (a: Entry) => a.tokens.requests,
  Duration: (a: Entry) => a.seconds,
  Cache: (a: Entry) => a.tokens.cache_hit_rate,
};
type Target = { title: string; keys: string[] };
function change(v: number | null, base?: number | null, unit = "relative") {
  if (v == null || base == null || (unit === "relative" && !base)) return tr("No baseline");
  const diff = v - base;
  const arrow = diff === 0 ? "→" : diff > 0 ? "↑" : "↓";
  return (
    arrow +
    " " +
    (unit === "relative"
      ? fmtPct(Math.abs(diff) / base)
      : unit === "points"
        ? (Math.abs(diff) * 100).toFixed(1) + " pp"
        : Math.abs(diff))
  );
}

function Summary({
  data: d,
  filter,
  start,
  end,
}: {
  data: Report;
  filter: (target: Target) => void;
  start: string;
  end: string;
}) {
  const { filters } = useFilters();
  const iso = (ts: number) => new Date(ts).toISOString().slice(0, 10);
  const prevEnd = Date.parse(start) - 86400000;
  const prevStart = prevEnd - (Date.parse(end) - Date.parse(start));
  const prev = useAgents({ ...filters, start: iso(prevStart), end: iso(prevEnd), compact: true }).data;
  const top = [...d.agents]
    .sort((a, b) => (b.tokens.processed_total ?? 0) - (a.tokens.processed_total ?? 0))
    .slice(0, 5);
  const sum = top.reduce((s, a) => s + (a.tokens.processed_total ?? 0), 0);
  const total = d.total.processed_total;
  const main = d.roles?.find((x) => x.role === "Main")?.tokens.cache_hit_rate;
  const low = d.roles
    ?.filter((x) => x.role !== "Main" && x.tokens.cache_hit_rate != null && x.tokens.requests >= 3)
    .sort((a, b) => a.tokens.cache_hit_rate! - b.tokens.cache_hit_rate!)[0];
  const gap = main != null && low?.tokens.cache_hit_rate != null ? (low.tokens.cache_hit_rate - main) * 100 : null;
  const children = d.agents.filter((a) => a.sub);
  function insight(title: string, body: string, list: Agent[]) {
    return (
      <button data-press onClick={() => filter({ title, keys: list.map((a) => a.key) })}>
        <strong>{title} ↗</strong>
        {body}
      </button>
    );
  }
  return (
    <>
      <Section
        title={tr("Agent Insights")}
        note={(chinese?"每个会话计为一个智能体 · 对比时段 ":"One agent per session · compared with ") + iso(prevStart) + " – " + iso(prevEnd)}
      >
        {top[0] && !!total && top[0].tokens.processed_total != null && (
          <p className="af-takeaway">
            {chinese?"用量最高的会话是 ":"The busiest session was "}
            <strong>
              {top[0].role} · {top[0].project}
            </strong>
            {chinese?"，处理了 ":", with "}<strong>{fmtTokens(top[0].tokens.processed_total)} Token</strong> (
            {fmtPct(top[0].tokens.processed_total / total)}{chinese?" 占比)。":" of all usage)."}
          </p>
        )}
        <div className="ag-grid">
          {[
            [tr("Agent sessions"), d.count, change(d.count, prev?.count)],
            [tr("Tokens used by subagents"), fmtPct(d.share), change(d.share, prev?.share, "points")],
            [tr("Most agents active at once"), d.peak ?? "N/A", change(d.peak, prev?.peak, "count")],
            [tr("Average tokens per turn"), fmtTokens(d.average), change(d.average, prev?.average)],
          ].map(([name, value, diff]) => (
            <div className="g-plate" data-lit key={name}>
              <Pane kind="plate" />
              <small>{name}</small>
              <strong>{value}</strong>
              <small>{diff}</small>
            </div>
          ))}
        </div>
        <div className="ag-insights">
          {children.length > 0 &&
            d.share != null &&
            insight(
              tr("Subagent usage"),
              chinese?children.length+" 个子智能体共使用 "+fmtPct(d.share)+" 的 Token。":fmtPct(d.share) + " of processed tokens across " + children.length + " subagents.",
              children,
            )}
          {!!total &&
            d.count > 5 &&
            insight(
              tr("Token concentration"),
              chinese?"用量最高的 5 个会话占总用量的 "+fmtPct(sum/total)+"。":"Top " + top.length + " sessions account for " + fmtPct(sum / total) + " of processed tokens.",
              top,
            )}
          {gap !== null &&
            low &&
            insight(
              tr("Cache efficiency"),
              chinese?low.role+" 的缓存命中率比主智能体"+(gap<0?"低":"高")+Math.abs(gap).toFixed(1)+" 个百分点。":low.role +
                " cache hit rate is " +
                Math.abs(gap).toFixed(1) +
                " points " +
                (gap < 0 ? "below" : "above") +
                " Main.",
              d.agents.filter((a) => [low.role, "Main"].includes(a.role)),
            )}
        </div>
        {!!d.total.missing.processed_total && <p>{tr("Partial totals ·")} {d.total.missing.processed_total} {tr("missing values")}</p>}
      </Section>
      <Section
        title={tr("Collaboration")}
        note={tr("Per root session in this selection. Different workloads can affect both time and token use.")}
      >
        <div className="ag-tags">
          <span>{tr("Tasks using subagents")} {fmtPct(d.delegation)}</span>
          <span>{tr("Time working in parallel")} {fmtPct(d.parallel)}</span>
          <span>{tr("Deepest delegation level")} {d.depth ?? "N/A"}</span>
          <span>{d.requests?.toFixed(1) ?? "N/A"} {tr("requests / turn")}</span>
          <span>{fmtTokens(total)} {tr("processed")}</span>
        </div>
        <div className="ag-table" tabIndex={0}>
          <table className="g-table">
            <thead>
              <tr>
                <th>{tr("Group")}</th>
                <th>{tr("Main sessions")}</th>
                <th>{tr("Tokens · typical / top 10% threshold")}</th>
                <th>{tr("Active time · typical / top 10% threshold")}</th>
              </tr>
            </thead>
            <tbody>
              {d.groups.map((g) => (
                <tr key={g.label}>
                  <td>{g.label === "Single" ? tr("Main agent only") : tr("With subagents")}</td>
                  <td>{g.count}</td>
                  <td>
                    {fmtTokens(g.median)} / {fmtTokens(g.p90)} · n={g.token_samples}
                  </td>
                  <td>
                    {fmtDuration(g.seconds)} / {fmtDuration(g.seconds_p90)} · n={g.duration_samples}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="g-quiet">
          {tr("Typical is the median. The top 10% threshold is the 90th percentile. Parallel time is the share of active time with multiple agents in the same family. Overlaps count once. Unlinked sessions are excluded from family metrics.")}
        </p>
      </Section>
    </>
  );
}
export function AgentPanel({ flow, start, end }: { flow: boolean; start: string; end: string }) {
  const { filters } = useFilters();
  const q = useAgents({ ...filters, start, end });
  const [metric, set] = useState<keyof typeof metrics>("Processed");
  const [scope, setScope] = useState<Target | null>(null);
  const [group, setGroup] = useState("sessions");
  function filter(target: Target | null) {
    setScope(target);
    setGroup("sessions");
    select("");
    requestAnimationFrame(() => document.getElementById("agent-rank")?.focus());
  }
  const [key, select] = useState("");
  const d = q.data;
  if (q.isError) return <Problem error={q.error} />;
  if (!d) return <Loading />;
  const current = d.agents.find((a) => a.key === key);
  const rank = metrics[metric];
  const rows = group === "roles" ? (d.roles ?? []) : d.agents.filter((a) => !scope || scope.keys.includes(a.key));
  function choose(a: Entry) {
    if ("key" in a && typeof a.key === "string") inspect(a.key);
    else filter({ title: a.role, keys: d!.agents.filter((x) => x.role === a.role).map((x) => x.key) });
  }
  const family = current ? d.agents.filter((a) => (current.root ? a.root === current.root : a === current)) : [];
  function inspect(id: string) {
    select(id);
    requestAnimationFrame(() => document.getElementById("agent-detail")?.focus());
  }
  return (
    <div className="g-stack g-enter">
      {flow ? (
        <Section title={tr("Token Flow")} note={tr("Where did the tokens go? Select a row to see what contributed to it.")}>
          <Sankey data={d} inspect={inspect} />
        </Section>
      ) : (
        <Summary data={d} filter={filter} start={start} end={end} />
      )}
      {current && (
        <div id="agent-detail" tabIndex={-1}>
          <Section
            title={current.project + " · " + shortKey(current.key)}
            note={tr("Related agents in range · select a turn for state transitions")}
            action={<Button onClick={() => select("")}>{tr("Close")}</Button>}
          >
            <Timeline key={key} agents={[current, ...family.filter((a) => a !== current)]} />
          </Section>
        </div>
      )}
      {!flow && (
        <Section title={tr("Agent ranking")} note={tr("Choose an agent for its timeline")}>
          <div id="agent-rank" tabIndex={-1} className="g-deck">
            <Segmented
              label={tr("Group agents")}
              value={group}
              onChange={(v) => {
                setScope(null);
                setGroup(v);
              }}
              options={[
                { value: "sessions", label: tr("Sessions") },
                { value: "roles", label: tr("Roles") },
              ]}
            />
            {scope && <Button onClick={() => filter(null)}>{scope.title} ×</Button>}
            <Segmented
              label={tr("Rank by")}
              value={metric}
              onChange={set}
              options={(Object.keys(metrics) as (keyof typeof metrics)[]).map((value) => ({ label: value === "Cache" ? tr("Cache hit") : tr(value), value }))}
            />
          </div>
          <div className="ag-table" tabIndex={0}>
            <table className="g-table">
              <thead>
                <tr>
                  {[tr("Role / Project"), tr("Processed"), tr("Share of all tokens"), tr("Requests"), tr("Duration"), tr("Cache hit")].map(
                    (x) => (
                      <th key={x}>{x}</th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {[...rows]
                  .sort((a, b) => (rank(b) ?? -1) - (rank(a) ?? -1))
                  .map((a) => (
                    <tr className="is-open" key={"key" in a ? String(a.key) : a.role} onClick={() => choose(a)}>
                      <td>
                        <button
                          data-press
                          onClick={(e) => {
                            e.stopPropagation();
                            choose(a);
                          }}
                        >
                          {"provider" in a ? (
                            <>
                              <Dot provider={(a as Agent).provider} /> {a.role} · {(a as Agent).project}
                              <small>{shortKey((a as Agent).key)}</small>
                            </>
                          ) : (
                            a.role
                          )}
                        </button>
                      </td>
                      <td>{fmtTokens(a.tokens.processed_total)}</td>
                      <td>
                        {d.total.processed_total && a.tokens.processed_total !== null
                          ? fmtPct(a.tokens.processed_total / d.total.processed_total)
                          : "N/A"}
                        {!!d.total.processed_total && a.tokens.processed_total != null && (
                          <span className="ag-share-track">
                            <i style={{ width: (100 * a.tokens.processed_total) / d.total.processed_total + "%" }} />
                          </span>
                        )}
                      </td>
                      <td>{a.tokens.requests}</td>
                      <td>{fmtDuration(a.seconds)}</td>
                      <td>{fmtPct(a.tokens.cache_hit_rate)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {!d.count && <p>{tr("No agents in this selection.")}</p>}
        </Section>
      )}
    </div>
  );
}
