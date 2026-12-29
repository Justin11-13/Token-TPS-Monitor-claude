import { chinese, tr } from "@/lib/language";
import { ChartGantt, ChevronDown } from "lucide-react";
import { useId, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useTimezone, localDate } from "@/hooks/useTimezone";
import { fmtDuration, fmtMs, fmtTps, fmtTokens, fmtPct, shortKey } from "@/lib/format";
import { useFilters } from "@/lib/filters";
import { Button, Segmented, Loading, Problem, Section } from "./ui";
import { useNow } from "./motion";
import { useAgents, turnLabel, timingLabel, phases, readLimits, limits, storageKey, signals, type Agent, type Turn } from "./agents";
import "./agents.css";

function stamp(t: number | null, tz: string) {
  return t === null
    ? "N/A"
    : new Date(t * 1000).toLocaleString(chinese?"zh-CN":"en-GB", {
        timeZone: tz,
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
}

function PhaseMap({ labels, edges }: { labels: string[]; edges: Map<string, number> }) {
  const marker = useId();
  const slots = [...new Set(labels)];
  if (slots.length < 2 && !edges.size) return null;
  const x = (label: string) => 78 + slots.indexOf(label) * 164;
  const width = slots.length * 164;
  const max = Math.max(...edges.values());
  return (
    <div className="ag-machine">
      <svg
        role="img"
        aria-label={tr("Observed state graph")}
        viewBox={"0 0 " + width + " 176"}
        style={{ minWidth: width * 0.87 }}
      >
        <defs>
          <marker
            id={marker}
            orient="auto"
            markerUnits="userSpaceOnUse"
            markerWidth="9"
            markerHeight="9"
            refX="8"
            refY="4.5"
          >
            <path d="M0 0 L9 4.5 L0 9 Z" fill="context-stroke" />
          </marker>
        </defs>
        {[...edges].map(([edge, n]) => {
          const [left, right] = edge.split(" → ");
          const a = x(left),
            b = x(right);
          const back = a >= b;
          const y = back ? 109 : 67;
          const bend = back ? 173 : 3;
          const d =
            a === b
              ? "M" + (a + 20) + " 109 c42 75 -82 75 -40 1"
              : b === a + 164
                ? "M" + (a + 62) + " 88 H" + (b - 64)
                : "M" + a + " " + y + " C" + a + " " + bend + " " + b + " " + bend + " " + b + " " + y;
          return (
            <path
              key={edge}
              d={d}
              fill="none"
              stroke={back ? "var(--destructive)" : "var(--muted-foreground)"}
              strokeWidth={1.5 + (4 * n) / max}
              markerEnd={"url(#" + marker + ")"}
            >
              <title>
                {edge} × {n}
              </title>
            </path>
          );
        })}
        {slots.map((label) => (
          <g key={label} transform={"translate(" + x(label) + " 88)"}>
            <rect x="-62" y="-20" width="124" height="40" rx="20" fill="var(--card)" stroke="var(--border)" />
            <text textAnchor="middle" y="4" fontSize="13" fill="currentColor">
              {label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

function Trace({ turn, tz }: { turn: Turn; tz: string }) {
  const [limit,show]=useState(8);
  const q = useQuery({ queryKey: ["turnRequests", turn.id], queryFn: () => api.turnRequests(turn.id) });
  if (q.isError) return <Problem error={q.error} />;
  if (!q.data) return <Loading />;
  const { transitions, edges } = phases(turn, q.data.items);
  return (
    <div className="ag-trace g-enter">
      <strong>{tr("State transitions ·")} {turnLabel(turn.status)}</strong>
      <p className="g-quiet">
        {chinese?"按首次出现顺序显示各阶段。重复执行不一定意味着卡住。":"Steps are shown in order of first appearance. Repetition can be normal."}
      </p>
      <div className="at-steps" aria-label={tr("Observed state graph")}>
        {[...new Set(transitions.map(e=>e.label))].map((label,i)=>{
          const count=transitions.filter(e=>e.label===label).length;
          return <span key={label}>{i>0 && <span aria-hidden="true">→</span>}<b>{label}{count>1?" × "+count:""}</b></span>
        })}
      </div>
      <PhaseMap labels={transitions.map((e) => e.label)} edges={edges} />
      <details>
        <summary>{chinese?"查看各阶段切换次数":"Transition counts"}</summary>
        <div className="ag-tags">
          {Array.from(edges, ([edge, n]) => (
            <span key={edge}>
              {edge} × {n}
            </span>
          ))}
        </div>
      </details>
      <ol>
        {transitions.slice(0,limit).map((e, i) => (
          <li key={i} data-loop={e.loop}>
            <time>{stamp(e.time, tz)}</time>
            <b>
              {e.loop ? "↻ " : ""}
              {e.label}
            </b>
            <span>{e.detail}</span>
            {e.tokens !== undefined && <strong>{fmtTokens(e.tokens)} tok</strong>}
          </li>
        ))}
      </ol>
      {transitions.length>limit && <Button variant="quiet" onClick={()=>show(limit+20)}>{limit} / {transitions.length} · {tr("more")} ↓</Button>}
      {q.data.items.length >= 500 && <p>{tr("Limited to the first 500 records.")}</p>}
    </div>
  );
}

const PAGE = 8;
export function Timeline({
  agents,
  open,
  live = false,
}: {
  agents: Agent[];
  open?: (key: string) => void;
  live?: boolean;
}) {
  const now = useNow(5000) / 1000;
  const tz = useTimezone();
  const [id, select] = useState<string | null>(null);
  const [rule] = useState(readLimits);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [compare, setCompare] = useState(false);
  const rows = agents
    .flatMap((a) => a.turns.map((t) => ({ a, t, issues: signals(t, now, rule) })))
    .sort((x, y) => (y.t.start ?? y.t.last ?? 0) - (x.t.start ?? x.t.last ?? 0));
  const term = query.trim().toLowerCase();
  const found = term
    ? rows.filter(({ a, t }) =>
        [a.project, a.role, a.provider, a.key, ...t.models].join(" ").toLowerCase().includes(term),
      )
    : rows;
  const active = found.filter((r) => r.t.status === "running");
  const alerts = found.filter((r) => r.issues.length);
  const ordered = filter === "alerts" ? alerts : filter === "running" ? active : found;
  const focus = id === null && !live ? ordered.find((r) => r.a === agents[0])?.t.id : id;
  const index = ordered.findIndex((r) => r.t.id === focus);
  const lastPage = Math.max(0, Math.ceil(ordered.length / PAGE) - 1);
  const current = index >= 0 ? Math.floor(index / PAGE) : Math.min(page, lastPage);
  const visible = ordered.slice(current * PAGE, (current + 1) * PAGE);
  const stop = (t: Turn) => t.end ?? (t.status === "running" ? now : null);
  const first = visible.reduce((v, r) => Math.min(v, r.t.start ?? v), Infinity);
  const last = visible.reduce((v, r) => Math.max(v, stop(r.t) ?? v), 0);
  const span = last - first;
  const clock = (ts: number | null) =>
    ts == null ? "N/A" : new Date(ts * 1000).toLocaleTimeString("en-GB", { timeZone: tz, hour12: false });
  function move(n: number) {
    select("");
    setPage(n);
  }
  const events = useId();
  if (!rows.length) return <p className="g-quiet">{tr("No observed turns in this window.")}</p>;
  return (
    <div className="ag-timeline">
      <div className="at-tools">
        <Segmented
          label="Show turns"
          value={filter}
          onChange={(v) => {
            setFilter(v);
            move(0);
          }}
          options={[
            { value: "all", label: (chinese?"全部 ":"All ") + found.length },
            { value: "running", label: (chinese?"运行中 ":"Running ") + active.length },
            {
              value: "alerts",
              label: (chinese?"提醒 ":"Alerts ") + alerts.length,
              name: "Activity alerts · " + alerts.length + " turns",
            },
          ]}
        />
        <input
          type="search"
          placeholder={chinese?"搜索项目、智能体或模型":"Find project, agent or model"}
          aria-label="Find project, agent or model"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            move(0);
          }}
        />
        <Button variant="quiet" aria-pressed={compare} onClick={() => setCompare(!compare)}>
          <ChartGantt aria-hidden="true" />
          {chinese?(compare?"收起对比":"对比时间"):(compare ? "Hide timing" : "Compare timing")}
        </Button>
      </div>
      {filter === "alerts" && (
        <p className="g-quiet">
          {chinese?"工具执行和审批等待也可能触发提醒。用量突增按该智能体前 5 至 20 轮的中位数判断。可在设置中调整阈值。":"These are signals to review. Tool calls and approvals can cause gaps. Spikes compare 5–20 previous completed turns for the same agent. Adjust limits in Settings."}
        </p>
      )}
      <div className="at-list" id={events}>
        {!visible.length && <p className="g-quiet">{chinese?"没有符合条件的任务，请选择全部或清空搜索。":"No matching turns. Choose All or clear the search."}</p>}
        {visible.map(({ a, t, issues }, i) => {
          const end = stop(t);
          const running = t.status === "running";
          const expanded = focus === t.id;
          const name = a.provider === "codex" ? "Codex" : "Claude";
          const date = t.start===null?"N/A":new Date(t.start*1000).toLocaleDateString(chinese?"zh-CN":"en-GB",{timeZone:tz,month:"short",day:"numeric"});
          const seconds = running && t.start !== null ? Math.max(0, now - t.start) : t.seconds;
          const color = "var(--" + a.provider + ")";
          const key = events + "-" + i;
          return (
            <article
              key={t.id}
              data-active={expanded}
              className="at-item"
              style={{ "--agent": color } as CSSProperties}
            >
              <button
                className="at-event"
                aria-expanded={expanded}
                aria-controls={expanded ? key : undefined}
                onClick={() => {
                  setPage(current);
                  select(expanded ? "" : t.id);
                }}
              >
                <span className="at-time">
                  <b>{clock(t.start)}</b>
                  <small>{date}</small>
                </span>
                <span className="at-marker" aria-hidden="true">
                  <i />
                </span>
                <span className="at-title">
                  <strong>{a.project}</strong>
                  <small>
                    {name} · {a.role==="Main"?tr("Main"):a.role} · {t.models.join(", ") || "Unknown model"}
                  </small>
                </span>
                <span className="at-status" data-running={running}>
                  <span>{running ? tr("Running") : chinese && t.status==="completed"?"已完成":t.status || "Unknown"}</span>
                  {issues.length > 0 && (
                    <small>
                      {issues[0]}
                      {issues.length > 1 ? " +" + (issues.length - 1) : ""}
                    </small>
                  )}
                </span>
                <span className="at-measure">
                  <b>{fmtDuration(seconds)}</b>
                  <small>{running ? (chinese?"已运行":"Elapsed") : tr("Duration")}</small>
                </span>
                <span className="at-measure">
                  <b>{t.tokens.facts ? fmtTokens(t.tokens.processed_total) : "N/A"}</b>
                  <small>Token</small>
                </span>
                <ChevronDown className="at-chevron" aria-hidden="true" />
                {compare && span > 0 && t.start !== null && end !== null && end >= t.start && (
                  <span className="at-range">
                    <span>
                      <i
                        style={{
                          left: (100 * (t.start - first)) / span + "%",
                          width: (100 * (end - t.start)) / span + "%",
                        }}
                      />
                    </span>
                    <small>
                      {clock(t.start)} – {running ? "now" : clock(end)}
                    </small>
                  </span>
                )}
              </button>
              {expanded && (
                <div id={key} className="at-open g-enter">
                  <div className="at-context">
                    <span>
                      {stamp(t.start, tz)} → {running ? "now" : stamp(end, tz)}
                    </span>
                    {open ? (
                      <Button variant="quiet" onClick={() => open(a.key)}>
                        {tr("Session")} {shortKey(a.key)} ↗
                      </Button>
                    ) : (
                      <span>{tr("Session")} {shortKey(a.key)}</span>
                    )}
                  </div>
                  <div className="ag-tags">
                    <span>{t.tokens.requests} {!chinese && t.tokens.requests===1?"request":tr("requests")}</span>
                    <span>{fmtTokens(t.tokens.processed_input)} {tr("input")}</span>
                    <span>{fmtTokens(t.tokens.output)} {tr("Output")}</span>
                    <span>{fmtPct(t.tokens.cache_hit_rate)} {tr("cache hit")}</span>
                    {t.tps != null && (
                      <span>
                        {fmtTps(t.tps)} tok/s · {timingLabel(t.tps_quality)}
                      </span>
                    )}
                    {t.ttft != null && <span>{chinese?"首个 Token 耗时":"First token"} {fmtMs(t.ttft)}</span>}
                    {issues.map((v) => (
                      <b key={v}>{v}</b>
                    ))}
                  </div>
                  <Trace key={t.id} turn={t} tz={tz} />
                </div>
              )}
            </article>
          );
        })}
      </div>
      {ordered.length > PAGE && (
        <div className="at-footer">
          <span>
            {current * PAGE + 1}–{current * PAGE + visible.length} of {ordered.length} {tr("turns")}
          </span>
          <Button disabled={!current} onClick={() => move(current - 1)}>
            {chinese?"上一页":"Newer"}
          </Button>
          <Button disabled={current === lastPage} onClick={() => move(current + 1)}>
            {chinese?"下一页":"Older"}
          </Button>
        </div>
      )}
    </div>
  );
}

export function Family({ id, open }: { id: string; open: (k: string) => void }) {
  const q = useAgents({ family: id });
  return (
    <section>
      <h3>{tr("Agent timeline · all related sessions")}</h3>
      {q.isError ? (
        <Problem error={q.error} />
      ) : q.data ? (
        <Timeline
          key={id}
          agents={[...q.data.agents].sort((x, y) => Number(y.key === id) - Number(x.key === id))}
          open={open}
        />
      ) : (
        <Loading />
      )}
    </section>
  );
}
export function TodayAgents({ live = false }: { live?: boolean }) {
  const { filters } = useFilters();
  const tz = useTimezone();
  const today = localDate(tz);
  const q = useAgents({ ...filters, start: today, end: today, compact: !live }, live);
  const d = q.data;
  if (q.isError) return <Problem error={q.error} />;
  if (!d) return <Loading />;
  if (!live)
    return (
      <Section title={tr("Agents today")} note={tr("Sessions with observed usage or a new running turn")}>
        <dl className="dash-agent-figures">
          <div><dt>{chinese ? "智能体数" : tr("agents")}</dt><dd>{d.count}</dd></div>
          <div><dt>{tr("subagent share")}</dt><dd>{fmtPct(d.share)}</dd></div>
          <div><dt>{tr("peak concurrent")}</dt><dd>{d.peak ?? "N/A"}</dd></div>
        </dl>
      </Section>
    );
  return (
    <Section title={tr("Agent timeline")} note={chinese?"今天 · "+tz+" · 最新任务在前，点击任意一行查看请求。":"Today · " + tz + " · Newest first. Select a turn to see its requests."}>
      <Timeline agents={d.agents} live />
    </Section>
  );
}

export function AlertSettings() {
  const [rule, set] = useState(readLimits);
  const names = {
    minutes: tr("Turn minutes"),
    quiet: tr("Quiet minutes"),
    calls: tr("Requests"),
    tokens: tr("Processed tokens"),
    cache: tr("Cache below %"),
  };
  function save(v: typeof limits) {
    localStorage.setItem(storageKey, JSON.stringify(v));
    set(v);
  }
  return (
    <Section
      title={tr("Activity alerts")}
      note={tr("Live Monitor only · saved in this browser · cache alerts require three requests")}
      action={<Button onClick={() => save(limits)}>{tr("Reset limits")}</Button>}
    >
      <div className="ag-limits">
        {(Object.keys(names) as (keyof typeof limits)[]).map((k) => (
          <label key={k}>
            {names[k]}
            <input
              type="number"
              min={1}
              max={k === "cache" ? 100 : 1000000000}
              value={rule[k]}
              onChange={(e) => {
                if (e.target.validity.valid && e.target.value) save({ ...rule, [k]: Number(e.target.value) });
              }}
            />
          </label>
        ))}
      </div>
    </Section>
  );
}
