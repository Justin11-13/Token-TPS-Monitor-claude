import { chinese, tr } from "@/lib/language";
import { PAGE_SIZE, Pagination } from "../pagination";
import { Family } from "../timeline";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ChevronDown, GitFork, Users, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { memo, useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { PartialMark, PROVIDER_META } from "@/components/common";
import { useTimezone } from "@/hooks/useTimezone";
import { api } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtDateTime, fmtDuration, fmtInt, fmtMs, fmtPct, fmtRelative, fmtTokens, fmtTps, reasonLabel, shortKey } from "@/lib/format";
import type { SessionDetail, SessionSummary, TurnDetail } from "@/lib/types";
import { useFlip } from "../motion";
import { Button, Collapse, Dot, Empty, Fact, Loading, ModelId, PageHead, Pane, Problem, Roll, Scroller, Section, Swap, TableFrame, Toggle, Trust } from "../ui";

// Only switch layouts at the breakpoint. A window resize within one layout needs no React render.
const halfWindow = window.matchMedia("(max-width: 999px)");
function subscribeWidth(change: () => void) {
  halfWindow.addEventListener("change", change);
  return () => halfWindow.removeEventListener("change", change);
}

function SortHead({ label, value, sort, onSort, numeric }: { label: string; value: string; sort: string; onSort: (v: string) => void; numeric?: boolean }) {
  const on = sort === value;
  return (
    <th className={numeric ? "is-num" : undefined} aria-sort={on ? "descending" : undefined}>
      <button type="button" className="g-sort" data-on={on} data-press onClick={() => onSort(value)}>{label}<ArrowDown aria-hidden="true" /></button>
    </th>
  );
}

const SessionRow = memo(function SessionRow({ s, tz, onOpen, relative, compact }: {
  s: SessionSummary; tz: string; onOpen: (key: string) => void; relative: string; compact: boolean;
}) {
  const open = () => onOpen(s.session_key);
  const client = [s.originator ?? PROVIDER_META[s.provider].label, s.client_version].filter(Boolean).join(" ");
  const requests = <>{fmtInt(s.tokens.requests)}{s.pending_facts > 0 && <span className="text-partial" title={tr("Records pending verification")}> +{s.pending_facts}</span>}</>;
  const models = s.models.length === 0 ? <span className="text-muted-foreground">—</span> : <>
    {s.models.slice(0, 3).map(m => <span key={m} className="g-model block truncate" title={m}>{m}</span>)}
    {s.models.length > 3 && <span className="text-muted-foreground">{tr("and")} {s.models.length - 3} {tr("more")}</span>}
  </>;
  return (
    <tr data-flip={s.session_key} className="is-open" onClick={open}>
      <td>
        <button type="button" className="g-row-open" data-press onClick={(e) => { e.stopPropagation(); open(); }}>
          <Dot provider={s.provider} />
          <span className="truncate" title={s.project_name ?? undefined}>{s.project_name ?? tr("Unknown project")}</span>
        </button>
        <span className="g-row-meta">
          {s.is_subagent && <span className="truncate" title={s.agent_role ?? undefined}>{s.agent_role ?? "subagent"}</span>}
          {s.children > 0 && <span title={tr("Subagents")}><Users aria-hidden="true" />{s.children}<span className="sr-only"> {tr("subagents")}</span></span>}
          {s.forked_from && <span title={tr("Forked session")}><GitFork aria-hidden="true" /><span className="sr-only">{tr("Forked")}</span></span>}
          <span>{shortKey(s.session_key)}</span>
          <span className="truncate" title={client}>{client}</span>
        </span>
        {compact && <span className="g-session-models"><span className="sr-only">{tr("Models")} </span>{models}</span>}
      </td>
      {!compact && <td className="max-w-60">{models}</td>}
      <td className="whitespace-nowrap">
        {relative}<span className="g-row-meta">{fmtDateTime(s.last_event_at, tz)}</span>
        {compact && <span className="g-session-secondary">{tr("Turns")} {fmtInt(s.turns)}</span>}
      </td>
      {!compact && <td className="is-num">{fmtInt(s.turns)}</td>}
      <td className="is-num is-strong">
        {fmtTokens(s.tokens.processed_total)}<PartialMark agg={s.tokens} field="processed_total" />
        {compact && <span className="g-session-secondary">{tr("Cache hit")} {fmtPct(s.tokens.cache_hit_rate)}</span>}
      </td>
      <td className="is-num">
        {fmtTokens(s.tokens.output)}
        {compact && <span className="g-session-secondary">{tr("Requests")} {requests}</span>}
      </td>
      {!compact && <><td className="is-num">{fmtPct(s.tokens.cache_hit_rate)}</td><td className="is-num">{requests}</td></>}
    </tr>
  );
});

export function SessionsView() {
  const compact = useSyncExternalStore(subscribeWidth, () => halfWindow.matches);
  const { filters } = useFilters();
  const tz = useTimezone();
  // useFilters provides a stable object until the provider, project or model changes.
  const [position, setPosition] = useState({ filters, page: 1 });
  const page = position.filters === filters ? position.page : 1;
  // The floating filter controls can be used even from the last row.
  useLayoutEffect(() => {
    if (position.filters !== filters) window.scrollTo({ top: 0, behavior: "instant" });
  }, [filters, position.filters]);
  const setPage = (next: number) => setPosition({ filters, page: next });
  const [sort, setSort] = useState("recent");
  const [subagents, setSubagents] = useState(true);
  // The key stays while the drawer slides out, so its content does not vanish first.
  const [selected, setSelected] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLTableSectionElement>(null);
  const openedFrom = useRef<string | null>(null);
  const params = { ...filters, sort, page, page_size: PAGE_SIZE, include_subagents: subagents };
  const q = useQuery({ queryKey: ["sessions", params], queryFn: () => api.sessions(params), placeholderData: keepPreviousData });
  const start = q.data ? (q.data.page - 1) * q.data.page_size : 0;
  const goTo = (next: number) => {
    setPage(next);
    body.current?.closest<HTMLElement>('[role="region"]')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const sortBy = (v: string) => {
    setSort(v);
    setPage(1);
    // Sorting is available even halfway down the list. Show the new first row.
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const show = useCallback((key: string) => { setSelected(key); setOpen(true); }, []);
  const showRow = useCallback((key: string) => { openedFrom.current = key; show(key); }, [show]);
  // Focus goes back to the row that was opened, also after moving on to a parent or subagent in the drawer.
  const refocus = () => {
    const row = Array.from(body.current?.rows ?? []).find((r) => r.dataset.flip === openedFrom.current);
    row?.querySelector<HTMLElement>(".g-row-open")?.focus();
  };
  useFlip(body, q.data?.items);

  return (
    <>
      <PageHead title={tr("Sessions")} actions={<>
        {q.data && <span className="g-session-range" aria-live="polite" aria-busy={q.isPlaceholderData}>
          {q.data.items.length > 0 && <><strong>{fmtInt(start + 1)}–{fmtInt(start + q.data.items.length)}</strong> / </>}{fmtInt(q.data.total)}
        </span>}
        <Toggle label={tr("Show subagents")} checked={subagents} onCheckedChange={(v) => { setSubagents(v); setPage(1); }} />
      </>}>
        {tr("Totals of a session never include the usage of its subagents")}
      </PageHead>
      <Section className="is-page" flush>
        {q.isLoading && <Loading label={tr("Loading sessions")} />}
        {q.isError && <Problem error={q.error} />}
        {q.data?.items.length === 0 && <Empty title={tr("No sessions match these filters")}>{tr("Clear the project or model filter, or choose both providers.")}</Empty>}
        {q.data && q.data.items.length > 0 && (
          <TableFrame pageScroll className={compact ? "g-session-list is-grouped" : "g-session-list"} label={tr("Sessions")}>
            <table className="g-table is-sessions" data-stale={q.isPlaceholderData}>
              <thead>
                <tr>
                  <th>{tr("Session")}</th>{!compact && <th>{tr("Models")}</th>}
                  <SortHead label={tr("Last activity")} value="recent" sort={sort} onSort={sortBy} />
                  {!compact && <th className="is-num">{tr("Turns")}</th>}
                  <SortHead label={tr("Processed")} value="tokens" sort={sort} onSort={sortBy} numeric />
                  <SortHead label={tr("Output")} value="output" sort={sort} onSort={sortBy} numeric />
                  {!compact && <><th className="is-num">{tr("Cache hit")}</th><th className="is-num">{tr("Requests")}</th></>}
                </tr>
              </thead>
              <tbody ref={body}>{q.data.items.map((s) => <SessionRow key={s.session_key} s={s} tz={tz} onOpen={showRow} compact={compact} relative={fmtRelative(s.last_event_at)} />)}</tbody>
            </table>
          </TableFrame>
        )}
        {q.data && <Pagination className="g-session-pages" label={chinese ? "会话分页" : "Session pages"}
          page={page} count={q.data.total} onChange={goTo} />}
      </Section>
      <SessionDrawer sessionKey={selected} open={open} onClose={() => setOpen(false)} onClosed={refocus} onOpen={show} tz={tz} />
    </>
  );
}

function SessionDrawer({ sessionKey, open, onClose, onClosed, onOpen, tz }: { sessionKey: string | null; open: boolean; onClose: () => void; onClosed: () => void; onOpen: (k: string) => void; tz: string }) {
  const q = useQuery({ queryKey: ["session", sessionKey], queryFn: () => api.session(sessionKey as string), enabled: open && sessionKey !== null });
  const d = q.data;
  return (
    <Dialog.Root open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="g-scrim" />
        <Dialog.Content className="g-drawer" onCloseAutoFocus={(e) => { e.preventDefault(); onClosed(); }}>
          <Pane kind="drawer" />
          <header>
            <div className="min-w-0">
              <Dialog.Title>{d && <Dot provider={d.session.provider} />}{d?.session.project_name ?? (d ? tr("Unknown project") : tr("Session"))}</Dialog.Title>
              <Dialog.Description className="g-path">{sessionKey}</Dialog.Description>
            </div>
            <Dialog.Close asChild><Button aria-label={tr("Close")} className="is-icon"><X aria-hidden="true" /></Button></Dialog.Close>
          </header>
          <Scroller className="g-drawer-body" tabIndex={0} aria-label={tr("Session details")} role="region">
            {q.isLoading && <Loading label={tr("Loading session")} />}
            {q.isError && <Problem error={q.error} />}
            {d && <div key={sessionKey} className="g-stack g-enter"><SessionBody d={d} tz={tz} onOpen={onOpen} /></div>}
          </Scroller>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function SessionBody({ d, tz, onOpen }: { d: SessionDetail; tz: string; onOpen: (k: string) => void }) {
  return (
    <>
      {d.parent && (
        <Button variant="quiet" className="self-start" disabled={!d.parent.known} onClick={() => onOpen(d.parent!.session_key)}>
          <ArrowLeft aria-hidden="true" />{tr("Parent session")} {shortKey(d.parent.session_key)}{!d.parent.known && " (not in local logs)"}
        </Button>
      )}
      <dl className="g-facts is-large">
        <Fact label={tr("Processed")}><Roll text={fmtTokens(d.tokens.processed_total)} /></Fact>
        <Fact label={tr("Output")}><Roll text={fmtTokens(d.tokens.output)} /></Fact>
        <Fact label={tr("Cache hit")}><Roll text={fmtPct(d.tokens.cache_hit_rate)} /></Fact>
        <Fact label={tr("Requests")}><Roll text={fmtInt(d.tokens.requests)} /></Fact>
      </dl>
      <dl className="g-facts">
        <Fact label={tr("Client")}>{d.session.originator ?? "—"} {d.session.client_version}</Fact>
        <Fact label={tr("Started")}>{fmtDateTime(d.session.started_at, tz)}</Fact>
        <Fact label={tr("Last activity")}>{fmtDateTime(d.session.last_event_at, tz)}</Fact>
        <Fact label={tr("Coverage")}>{d.session.coverage}</Fact>
        <Fact label={tr("Role")}>{d.session.is_subagent ? d.session.agent_role ?? "subagent" : "main session"}</Fact>
        <Fact label={tr("Forked from")}>{d.session.forked_from ? shortKey(d.session.forked_from) : "—"}</Fact>
      </dl>
      <section>
        <Family id={d.session.session_key} open={onOpen} />
      </section>
      <section>
        <h3>{tr("Models in this session")}</h3>
        <ul className="g-list">
          {d.by_model.map((m) => (
            <li key={`${m.model}|${m.effort}|${m.speed}`}>
              <div><ModelId model={m.model} /><p>{[m.effort && `${m.effort} effort`, m.speed && `${m.speed} speed`].filter(Boolean).join(", ") || "Effort and speed unknown"}</p></div>
              <span className="num text-right">{fmtTokens(m.tokens.processed_total)}<p>{fmtTokens(m.tokens.output)} out, {fmtInt(m.tokens.requests)} {tr("requests")}</p></span>
            </li>
          ))}
        </ul>
      </section>
      {d.children.length > 0 && (
        <section>
          <h3>{tr("Subagents")} <span className="text-muted-foreground">{d.children.length}, counted separately</span></h3>
          <ul className="g-list is-links">
            {d.children.map((c) => (
              <li key={c.session_key}>
                <button type="button" onClick={() => onOpen(c.session_key)} data-press data-lit>
                  <Users aria-hidden="true" />{shortKey(c.session_key)}<span className="text-muted-foreground">{c.agent_role}</span>
                  <strong className="num">{fmtTokens(c.tokens.processed_total)}</strong>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h3>{tr("Turns")} <span className="text-muted-foreground">{d.turns.length}</span></h3>
        <ul className="g-turn-list">{d.turns.map((t) => <TurnRow key={t.turn_key} t={t} tz={tz} />)}</ul>
      </section>
      {d.pending.length > 0 && (
        <p className="g-quiet">{d.pending.length} {tr("record(s) are pending verification, for example because a cumulative counter decreased. They are left out of the totals.")}</p>
      )}
    </>
  );
}

function TurnRow({ t, tz }: { t: TurnDetail; tz: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const req = useQuery({ queryKey: ["turnRequests", t.turn_key], queryFn: () => api.turnRequests(t.turn_key), enabled: open });
  return (
    <li className="g-turn" data-open={open}>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls={id} data-press data-lit>
        <ChevronDown className="g-chevron" aria-hidden="true" />
        <span className="g-turn-main">
          <span className="g-inline">
            {fmtDateTime(t.started_at ?? t.ended_at, tz)}
            <span className="g-state" data-state={t.status ?? "unknown"}>{t.status ?? "unknown"}</span>
            <ModelId model={t.models[0] ?? t.model} mixed={t.models.length > 1} />
            {t.effort && <span className="text-muted-foreground">{t.effort}</span>}
          </span>
          <span className="text-muted-foreground">
            {fmtTokens(t.tokens.output)} out of {fmtTokens(t.tokens.processed_total)} {tr("processed,")} {fmtInt(t.tokens.requests)} {tr("requests")}
            {t.duration_ms !== null && `, ${fmtMs(t.duration_ms)}`}{t.ttft_ms !== null && `, first token ${fmtMs(t.ttft_ms)}`}
          </span>
        </span>
        <span className="g-turn-speed">
          {t.tps.value !== null ? <strong className="num">{fmtTps(t.tps.value)}</strong> : <span className="text-muted-foreground">{reasonLabel(t.tps.reason) || "N/A"}</span>}
          <Trust quality={t.tps.quality} compact={t.tps.value !== null} />
        </span>
      </button>
      <Collapse open={open} id={id}>
        <div className="g-turn-detail">
          {req.isLoading && <Loading />}
          {req.isError && <Problem error={req.error} />}
          {req.data && (
            <div className="g-enter overflow-x-auto" role="region" aria-label={tr("Requests in this turn")} tabIndex={0}>
              <table className="g-table is-small min-w-[560px]">
                <thead><tr><th>{tr("Time")}</th><th>{tr("Model")}</th><th className="is-num">{tr("Input")}</th><th className="is-num">{tr("Cache read")}</th><th className="is-num">{tr("Output")}</th><th className="is-num">{tr("Reasoning")}</th><th>{tr("Quality")}</th></tr></thead>
                <tbody>
                  {req.data.items.map((r) => (
                    <tr key={r.fact_key} data-inactive={r.status !== "active"}>
                      <td>{fmtDateTime(r.ts, tz, { month: undefined, day: undefined, second: "2-digit" })}</td>
                      <td><ModelId model={r.model} /></td>
                      <td className="is-num">{fmtTokens(r.input)}</td><td className="is-num">{fmtTokens(r.cache_read)}</td>
                      <td className="is-num">{fmtTokens(r.output)}</td><td className="is-num">{fmtTokens(r.reasoning)}</td>
                      <td title={r.note ?? r.source_kind}>{r.status === "active" ? <Trust quality={r.quality} /> : r.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {t.tps.value !== null && (
            <p className="g-quiet">
              {t.tps.method === "codex.task_duration" ? tr("Measured task duration") : tr("Estimated from line timestamps")}:{" "}
              <Swap id="formula">{fmtTokens(t.tokens.output)} ÷ {fmtDuration(t.tps.seconds)} = {fmtTps(t.tps.value)} tok/s</Swap>
            </p>
          )}
        </div>
      </Collapse>
    </li>
  );
}
