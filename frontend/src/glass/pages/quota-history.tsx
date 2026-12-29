import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, History } from "lucide-react";
import { useAiMode } from "@/lib/filters";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import { useTimezone } from "@/hooks/useTimezone";
import { api, get } from "@/lib/api";
import { chinese, tr } from "@/lib/language";
import { fmtDateTime, fmtInt, fmtTokens, fmtPercentValue } from "@/lib/format";
import type { QuotaItem } from "@/lib/types";
import { Button, buttonClass, Loading, PageHead, Problem, Section } from "../ui";
import { PAGE_SIZE as pageSize, Pagination } from "../pagination";
import "./quota-history.css";

type Point = { at: string; used: number; tokens: number | null; missing: boolean };
type Cycle = { reset: string | null; plan: string | null; partial: boolean; points: Point[] };

const percent = (value: number) => fmtPercentValue(value, Number.isInteger(value) ? 0 : 2);

const start = (c: Cycle) => c.points[0];
const end = (c: Cycle) => c.points[c.points.length - 1];
const incomplete = (c: Cycle) => c.partial || end(c).missing || end(c).tokens == null;

function Range({ page, count }: { page: number; count: number }) {
  return <div className="qh-range g-quiet" aria-live="polite">
    {page * pageSize + 1}–{Math.min(count, (page + 1) * pageSize)} / {count}
  </div>;
}

const Pages = memo(function Pages({ page, count, change }: { page: number; count: number; change: (n: number) => void }) {
  return <Pagination className="qh-pages" page={page + 1} count={count}
    label={chinese ? "额度分页" : "Quota pages"} onChange={n => change(n - 1)} />;
});

const complete = (c: Cycle) => !incomplete(c) && start(c).used === 0 && end(c).used === 100;

const ReadingRow = memo(function ReadingRow({ p, tz, partial, active, pick, preview }: {
  p: Point; tz: string; partial: boolean; active: boolean;
  pick: (at: string) => void; preview: (at: string | null) => void;
}) {
  return (
    <tr tabIndex={0} data-active={active}
      onFocus={() => { preview(null); pick(p.at); }} onClick={() => pick(p.at)}
      // Scrolling a new page under a stationary pointer must not replace the selection.
      onPointerMove={e => { if (!active && e.pointerType !== "touch") preview(p.at); }}
      onPointerLeave={() => preview(null)}>
      <td>{fmtDateTime(p.at, tz, { second: "2-digit" })}</td><td><div className="qh-usage">{percent(p.used)}<span aria-hidden="true"><i style={{width: percent(p.used)}} /></span></div></td>
      <td>{fmtInt(p.tokens)}{(p.missing || partial) && " *"}</td>
    </tr>
  );
});

// Binary search on the recorded percentages. Prefer the first sample on a tie.
function closestReading(samples: Point[], used: number) {
  let low = 0, high = samples.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (samples[mid].used < used) low = mid + 1;
    else high = mid;
  }
  if (low && used - samples[low - 1].used <= samples[low].used - used) low--;
  while (low > 0 && samples[low - 1].used === samples[low].used) low--;
  return samples[low];
}

function Readings({ cycle, tz }: { cycle: Cycle; tz: string }) {
  const [picked, pick] = useState<string | null>(null);
  const [hover, preview] = useState<string | null>(null);
  const points = useMemo(() => cycle.points.slice().reverse(), [cycle.points]);
  const positions = useMemo(() => new Map(points.map((p, i) => [p.at, i])), [points]);
  const index = (picked !== null ? positions.get(picked) : undefined) ?? 0;
  const page = Math.floor(index / pageSize);
  const top = useRef<HTMLDivElement>(null);
  const currentIndex = (hover !== null ? positions.get(hover) : undefined) ?? index;
  const current = points[currentIndex];
  // Moving over another page of the chart should only update its marker and readout.
  const highlighted = Math.floor(currentIndex / pageSize) === page ? current.at : null;
  const rows = useMemo(() => points.slice(page * pageSize, (page + 1) * pageSize).map(p => (
    <ReadingRow key={p.at} p={p} tz={tz} partial={cycle.partial} active={highlighted === p.at} pick={pick} preview={preview} />
  )), [points, page, tz, cycle.partial, highlighted]);
  const max = Math.max(1, end(cycle).tokens ?? 0);
  const x = current.used + "%";
  const y = current.tokens == null ? null : 100 - current.tokens / max * 100 + "%";
  const tokens = fmtInt(current.tokens);
  const used = percent(current.used);
  const change = useCallback((next: number) => {
    preview(null);
    pick(points[next * pageSize]?.at ?? null);
    // In a narrow window the chart sits above the table. Keep the new rows in view.
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [points]);
  const plotted = useMemo(() => points.filter(p => p.tokens != null).sort((a, b) => a.used - b.used), [points]);
  const dots = useMemo(() => plotted.map(p => p.tokens != null && (
    <i key={p.at} style={{ left: p.used + "%", bottom: p.tokens / max * 100 + "%" }} />
  )), [plotted, max]);
  const jumps = useMemo(() => [25, 50, 75, 100]
    .filter(n => plotted.length > 1 && n >= plotted[0].used && n <= plotted[plotted.length - 1].used)
    .map(n => ({ n, target: closestReading(plotted, n) })), [plotted]);
  const locate = (el: HTMLElement, x: number) => {
    const box = el.getBoundingClientRect();
    return closestReading(plotted, (x - box.left) * 100 / box.width).at;
  };
  return (
    <div className="quota-points">
      <div className="qh-visual">
      <div className="qh-meta">
        <span>{chinese ? "重置" : "Reset"} · {fmtDateTime(cycle.reset, tz)}</span>
        <span>{tz}</span>
      </div>
      {end(cycle).tokens != null && points.length > 1 && (
        <div className="qh-chart">
          <div className="qh-readout">
            <div><small>{chinese ? "累计 Token" : "Total tokens"}</small><strong>{tokens}</strong></div>
            <div><small>{chinese ? "已用额度" : "Quota used"}</small><b>{used}</b></div>
            <time dateTime={current.at}>{fmtDateTime(current.at, tz, { second: "2-digit" })}</time>
          </div>
          <div className="qh-plot" role="slider" tabIndex={0}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={current.used}
            aria-valuetext={used + " · " + tokens + " Tokens"}
            onPointerMove={e => preview(locate(e.currentTarget, e.clientX))}
            onPointerLeave={() => preview(null)}
            onClick={e => { preview(null); pick(locate(e.currentTarget, e.clientX)); }}
            onKeyDown={e => {
              const i = plotted.indexOf(points[index]);
              const keys: Record<string, number> = { ArrowRight: i + 1, ArrowUp: i + 1, ArrowLeft: i - 1, ArrowDown: i - 1, Home: 0, End: plotted.length - 1 };
              if (!(e.key in keys)) return;
              e.preventDefault();
              preview(null);
              pick(plotted[Math.max(0, Math.min(plotted.length - 1, keys[e.key]))].at);
            }} aria-label={chinese ? "已用额度与累计 Token" : "Processed tokens by quota used"}>
            {[0, .5, 1].map(t => <span key={t} style={{ bottom: t * 100 + "%" }}>{fmtTokens(max * t, 1)}</span>)}
            {[0, 25, 50, 75, 100].map(t => <small key={t} style={{ left: t + "%" }}>{t}%</small>)}
            {y !== null && <svg className="qh-guide" aria-hidden="true">
              <line className="qh-cross" x1={x} x2={x} y1={y} y2="100%" />
              <circle cx={x} cy={y} r="12" fill="var(--codex-soft)" />
              <circle cx={x} cy={y} r="6" fill="var(--codex)" stroke="var(--foreground)" strokeWidth="2" />
            </svg>}
            {dots}
          </div>
        </div>
      )}
      {jumps.length > 0 && <div className="qh-jump">
        <span>{chinese ? "跳至最近读数" : "Nearest reading"}</span>
        {jumps.map(({ n, target }) => (
          <Button key={n} variant="quiet" aria-pressed={target.at === current.at}
            onClick={() => { preview(null); pick(target.at); }}>{n}%</Button>
        ))}
      </div>}
      </div>
      <div className="qh-details" tabIndex={-1} ref={top}>
      <div className="qh-details-head"><h3>{chinese ? "用量明细" : "Readings"}</h3><Range page={page} count={points.length} /></div>
      <table>
        <thead><tr><th>{chinese ? "记录时间" : "Observed"}</th><th>{chinese ? "已用额度" : "Quota used"}</th><th>{chinese ? "累计 Token" : "Total tokens"}</th></tr></thead>
        <tbody>{rows}</tbody>
      </table>
      <Pages page={page} count={points.length} change={change} />
      </div>
    </div>
  );
}

function Cycles({ data, tz }: { data: Cycle[]; tz: string }) {
  const [selected, select] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const showStart = () => {
    top.current?.focus({ preventScroll: true });
    // The cycle list starts below the page title and the selected window.
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const ordered = useMemo(() => data.slice().sort((a, b) => Date.parse(end(b).at) - Date.parse(end(a).at)), [data]);
  const date = useMemo(() => new Intl.DateTimeFormat(chinese ? "zh-CN" : "en-GB", { timeZone: tz, year: "numeric", month: "short", day: "numeric" }), [tz]);
  const clock = useMemo(() => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit" }), [tz]);
  const [onlyFull, filterFull] = useState(false);
  const full = useMemo(() => ordered.filter(complete), [ordered]);
  const median = useMemo(() => {
    const totals = full.map(c => end(c).tokens ?? 0).sort((a,b) => a - b);
    const mid = Math.floor(totals.length / 2);
    if (totals.length < 2) return null;
    return totals.length % 2 ? totals[mid] : (totals[mid - 1] + totals[mid]) / 2;
  }, [full]);
  const list = onlyFull && full.length ? full : ordered;
  const active = list.find(c => start(c).at === selected);
  const page = Math.min(offset, Math.floor((list.length - 1) / pageSize));
  const visible = active ? [active] : list.slice(page * pageSize, (page + 1) * pageSize);
  return <div className="qh-list" ref={top} tabIndex={-1}>
    {!active && full.length > 0 && <div className="qh-overview">
      <div>
        <small>{chinese ? "最近一次完整用尽" : "Last full cycle"}</small>
        <strong>{fmtTokens(end(full[0]).tokens)} <small>Tokens</small></strong>
      </div>
      {median != null && <div>
        <small>{chinese ? "完整周期中位数" : "Median per full cycle"}</small>
        <strong>{fmtTokens(median)} <small>Tokens</small></strong>
      </div>}
      <Button variant="quiet" aria-pressed={onlyFull} onClick={() => { filterFull(!onlyFull); setOffset(0); }}>
        {chinese ? "仅看完整周期" : "Full cycles only"} · {full.length}
      </Button>
    </div>}
    {!active && <Range count={list.length} page={page} />}
    <div className="qh-line qh-labels">
      <span>{chinese ? "周期开始" : "Start"}</span>
      <span>{chinese ? "已用额度" : "Quota used"}</span>
      <span>{chinese ? "累计 Token" : "Total tokens"}</span>
    </div>
    {visible.map(c => {
      const first = start(c), last = end(c);
      return <button key={first.at} type="button" className="qh-line qh-cycle" data-full={complete(c)} aria-expanded={!!active}
        onClick={() => { select(active ? null : first.at); showStart(); }}>
        <span>{date.format(new Date(first.at))}<small>{clock.format(new Date(first.at))}</small></span>
        <span>{percent(first.used)} → {percent(last.used)}
          <span className="qh-track"><span style={{ left: first.used + "%", width: Math.max(0, last.used - first.used) + "%" }} /></span>
        </span>
        <strong>{fmtInt(last.tokens)}{incomplete(c) && " *"}</strong>
        <ChevronRight aria-hidden="true" />
      </button>;
    })}
    {active ? <>
      <Readings key={start(active).at} cycle={active} tz={tz} />
      <Button variant="quiet" onClick={() => { select(null); showStart(); }}><ChevronLeft />{chinese ? "全部周期" : "All cycles"}</Button>
    </> : <Pages page={page} count={list.length} change={n => { setOffset(n); showStart(); }} />}
    <p className="g-quiet">{active
      ? (chinese ? "各百分比首次记录及末次读数，按时间倒序排列。" : "First reading at each percentage plus the final reading, newest first.")
      : (chinese ? "本机所有项目 · 重叠周期请勿相加" : "All local projects · Overlapping cycles are not additive")}
      {visible.some(incomplete) && (chinese ? " · * 记录不完整" : " · * Partial coverage")}
    </p>
  </div>;
}

function historyQuery(provider: string | undefined, limitId: string | undefined, windowMinutes: number, quotaScope?: string) {
  return {
    queryKey: ["quota-history", provider, limitId, windowMinutes, quotaScope],
    queryFn: async () => {
      if (provider !== "codex" && provider !== "claude") return [];
      // Direct links resolve the current scope without putting account data in the URL.
      const scope = quotaScope ?? (await api.quotas()).providers[provider]
        .find(q => q.limit_id === limitId && q.window_minutes === windowMinutes)?.scope;
      if (scope == null) return [];
      return get<Cycle[]>("quotas/history", { provider, limit_id: limitId, scope, minutes: windowMinutes });
    },
    refetchInterval: 60000, retry: false,
  };
}

export function QuotaHistoryLink({ q }: { q: QuotaItem }) {
  const { search } = useLocation();
  const client = useQueryClient();
  const preload = () => {
    if (q.window_minutes) void client.prefetchQuery(historyQuery(q.provider, q.limit_id, q.window_minutes, q.scope));
  };
  const pathname = `/quota-history/${q.provider}/${q.window_minutes}/${encodeURIComponent(q.limit_id)}`;
  return (
    <div className="quota-history">
      <Link className={buttonClass("quiet")} data-press data-lit onPointerEnter={preload} onFocus={preload} onPointerDown={preload}
        to={{ pathname, search }} state={{ quotaScope: q.scope }}>
        <History aria-hidden="true" />{tr("History")}<ChevronRight aria-hidden="true" />
      </Link>
    </div>
  );
}

export function QuotaHistoryPage() {
  const ai = useAiMode();
  const { provider } = useParams();
  if (ai !== "all" && ai !== provider) return <Navigate to="/" replace />;
  return <QuotaHistoryDetails />;
}

function QuotaHistoryDetails() {
  const { provider, minutes, limitId } = useParams();
  const { state } = useLocation();
  const tz = useTimezone();
  const windowMinutes = Number(minutes);
  const label = windowMinutes % 1440 === 0
    ? `${windowMinutes / 1440}${chinese ? " 天" : "d"}`
    : `${windowMinutes / 60}${chinese ? " 小时" : "h"}`;
  const name = provider === "codex" ? "Codex" : "Claude";
  const title = chinese ? "额度历史" : "Quota history";
  const query = useQuery(historyQuery(provider, limitId, windowMinutes, state?.quotaScope));
  return (
    <>
      <PageHead title={title}>
        {name} · {label} · {tz}
      </PageHead>
      <Section className="qh-page">
        <div className="quota-log">
          {query.isLoading && <Loading />}
          {query.isError && <Problem error={query.error} />}
          {query.data && (query.data.length ? <Cycles data={query.data} tz={tz} /> : <p>{chinese ? "暂无额度记录" : "No quota history yet"}</p>)}
        </div>
      </Section>
    </>
  );
}
