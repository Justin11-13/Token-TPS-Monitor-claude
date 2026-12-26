import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, GitFork, Users } from "lucide-react";
import { useState } from "react";
import {
  EmptyState,
  ErrorState,
  Loading,
  ModelName,
  Note,
  PageHeader,
  Panel,
  PartialMark,
  PROVIDER_META,
  ProviderBadge,
  ProviderDot,
  QualityBadge,
} from "@/components/common";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useTimezone } from "@/hooks/useTimezone";
import { api } from "@/lib/api";
import { useFilters } from "@/lib/filters";
import { fmtDateTime, fmtDuration, fmtInt, fmtMs, fmtPct, fmtRelative, fmtTokens, fmtTps, reasonLabel, shortKey } from "@/lib/format";
import type { SessionSummary, TurnDetail } from "@/lib/types";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 25;

function SortHeader({ label, value, sort, onSort }: { label: string; value: string; sort: string; onSort: (v: string) => void }) {
  return (
    <button type="button" onClick={() => onSort(value)} className={cn("inline-flex items-center gap-1 uppercase", sort === value ? "text-foreground" : "")}>
      {label}
      {sort === value && <ChevronDown className="size-3" />}
    </button>
  );
}

export function SessionsPage() {
  const { filters } = useFilters();
  const tz = useTimezone();
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState("recent");
  const [subagents, setSubagents] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const params = { ...filters, sort, page, page_size: PAGE_SIZE, include_subagents: subagents };
  const q = useQuery({ queryKey: ["sessions", params], queryFn: () => api.sessions(params), placeholderData: (p) => p });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / PAGE_SIZE)) : 1;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Sessions"
        subtitle="Projects, sessions, turns and requests — parent totals never include subagent usage"
        actions={
          <label className="flex items-center gap-2 rounded-xl border bg-card/70 px-3 py-1.5 text-xs">
            <Switch checked={subagents} onCheckedChange={(v) => { setSubagents(v); setPage(1); }} />
            Show subagents
          </label>
        }
      />
      <Panel bodyClassName="px-0 pb-0" className="overflow-hidden">
        {q.isLoading && <Loading />}
        {q.isError && <ErrorState error={q.error} className="m-4" />}
        {q.data && q.data.items.length === 0 && <EmptyState title="No sessions match these filters" />}
        {q.data && q.data.items.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-xs">
              <thead>
                <tr className="border-b text-left text-[10.5px] tracking-wide text-muted-foreground">
                  <th className="px-5 py-2.5 font-medium uppercase">Session</th>
                  <th className="px-2 py-2.5 font-medium uppercase">Models</th>
                  <th className="px-2 py-2.5 font-medium">
                    <SortHeader label="Last activity" value="recent" sort={sort} onSort={(v) => { setSort(v); setPage(1); }} />
                  </th>
                  <th className="px-2 py-2.5 text-right font-medium uppercase">Turns</th>
                  <th className="px-2 py-2.5 text-right font-medium">
                    <SortHeader label="Processed" value="tokens" sort={sort} onSort={(v) => { setSort(v); setPage(1); }} />
                  </th>
                  <th className="px-2 py-2.5 text-right font-medium">
                    <SortHeader label="Output" value="output" sort={sort} onSort={(v) => { setSort(v); setPage(1); }} />
                  </th>
                  <th className="px-2 py-2.5 text-right font-medium uppercase">Cache hit</th>
                  <th className="px-5 py-2.5 text-right font-medium uppercase">Requests</th>
                </tr>
              </thead>
              <tbody>
                {q.data.items.map((s) => (
                  <SessionRow key={s.session_key} s={s} tz={tz} onOpen={() => setSelected(s.session_key)} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {q.data && (
          <div className="flex items-center justify-between border-t px-5 py-3 text-xs text-muted-foreground">
            <span>
              {fmtInt(q.data.total)} sessions · page {page} of {pages}
            </span>
            <div className="flex gap-1">
              <Button variant="outline" size="sm" className="h-7 rounded-lg" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                <ChevronLeft className="size-3.5" />
              </Button>
              <Button variant="outline" size="sm" className="h-7 rounded-lg" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                <ChevronRight className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
      </Panel>
      <SessionDrawer sessionKey={selected} onClose={() => setSelected(null)} onOpen={setSelected} tz={tz} />
    </div>
  );
}

function SessionRow({ s, tz, onOpen }: { s: SessionSummary; tz: string; onOpen: () => void }) {
  return (
    <tr onClick={onOpen} className="cursor-pointer border-b border-border/50 transition-colors last:border-0 hover:bg-secondary/40">
      <td className="px-5 py-2.5">
        <div className="flex items-center gap-2">
          <ProviderDot provider={s.provider} />
          <span className="max-w-[220px] truncate font-medium">{s.project_name ?? "Unknown project"}</span>
          {s.is_subagent && (
            <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">{s.agent_role ?? "subagent"}</span>
          )}
          {s.children > 0 && (
            <span className="flex items-center gap-0.5 rounded-md bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
              <Users className="size-3" /> {s.children}
            </span>
          )}
          {s.forked_from && <GitFork className="size-3 text-muted-foreground" />}
        </div>
        <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
          {shortKey(s.session_key)} · {s.originator ?? PROVIDER_META[s.provider].label}
          {s.client_version && ` ${s.client_version}`}
        </div>
      </td>
      <td className="max-w-[240px] px-2 py-2.5">
        <div className="flex flex-wrap gap-1">
          {s.models.length === 0 && <span className="text-muted-foreground">—</span>}
          {s.models.slice(0, 3).map((m) => (
            <span key={m} className="rounded-md bg-secondary/70 px-1.5 py-0.5 font-mono text-[10.5px]">
              {m}
            </span>
          ))}
          {s.models.length > 3 && <span className="text-[10.5px] text-muted-foreground">+{s.models.length - 3}</span>}
        </div>
      </td>
      <td className="px-2 py-2.5 whitespace-nowrap">
        <div>{fmtRelative(s.last_event_at)}</div>
        <div className="text-[10.5px] text-muted-foreground">{fmtDateTime(s.last_event_at, tz)}</div>
      </td>
      <td className="num px-2 py-2.5 text-right">{fmtInt(s.turns)}</td>
      <td className="num px-2 py-2.5 text-right font-medium">
        {fmtTokens(s.tokens.processed_total)}
        <PartialMark agg={s.tokens} field="processed_total" />
      </td>
      <td className="num px-2 py-2.5 text-right">{fmtTokens(s.tokens.output)}</td>
      <td className="num px-2 py-2.5 text-right">{fmtPct(s.tokens.cache_hit_rate)}</td>
      <td className="num px-5 py-2.5 text-right">
        {fmtInt(s.tokens.requests)}
        {s.pending_facts > 0 && <span className="ml-1 text-partial" title="pending (待校验) records">+{s.pending_facts}</span>}
      </td>
    </tr>
  );
}

function Stat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-xl border bg-secondary/30 px-3 py-2">
      <div className="text-[10.5px] tracking-wide text-muted-foreground uppercase">{label}</div>
      <div className="num mt-0.5 text-[15px] font-semibold">{value}</div>
    </div>
  );
}

function SessionDrawer({ sessionKey, onClose, onOpen, tz }: { sessionKey: string | null; onClose: () => void; onOpen: (k: string) => void; tz: string }) {
  const q = useQuery({ queryKey: ["session", sessionKey], queryFn: () => api.session(sessionKey as string), enabled: !!sessionKey });
  const d = q.data;
  return (
    <Sheet open={!!sessionKey} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto p-0 sm:max-w-[760px]">
        <SheetHeader className="border-b px-6 py-4">
          <SheetTitle className="flex items-center gap-2">
            {d && <ProviderBadge provider={d.session.provider} />}
            <span className="truncate">{d?.session.project_name ?? "Session"}</span>
          </SheetTitle>
          <SheetDescription className="font-mono text-[11px]">{sessionKey}</SheetDescription>
        </SheetHeader>
        {q.isLoading && <Loading />}
        {q.isError && <ErrorState error={q.error} className="m-6" />}
        {d && (
          <div className="space-y-5 px-6 py-5">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Processed" value={fmtTokens(d.tokens.processed_total)} />
              <Stat label="Output" value={fmtTokens(d.tokens.output)} />
              <Stat label="Cache hit" value={fmtPct(d.tokens.cache_hit_rate)} />
              <Stat label="Requests" value={fmtInt(d.tokens.requests)} />
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-xs">
              {[
                ["Client", `${d.session.originator ?? "—"} ${d.session.client_version ?? ""}`],
                ["Started", fmtDateTime(d.session.started_at, tz)],
                ["Last activity", fmtDateTime(d.session.last_event_at, tz)],
                ["Coverage", d.session.coverage],
                ["Role", d.session.is_subagent ? d.session.agent_role ?? "subagent" : "main session"],
                ["Forked from", d.session.forked_from ? shortKey(d.session.forked_from) : "—"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-b border-border/50 py-1">
                  <span className="text-muted-foreground">{k}</span>
                  <span className="truncate text-right">{v}</span>
                </div>
              ))}
            </div>
            {d.parent && (
              <button type="button" onClick={() => onOpen(d.parent!.session_key)} className="text-xs text-primary hover:underline" disabled={!d.parent.known}>
                ← Parent session {shortKey(d.parent.session_key)} {!d.parent.known && "(not in local logs)"}
              </button>
            )}

            <section>
              <h4 className="mb-2 text-xs font-semibold">Models in this session</h4>
              <div className="space-y-1.5">
                {d.by_model.map((m, i) => (
                  <div key={i} className="flex items-center justify-between gap-3 rounded-lg bg-secondary/40 px-3 py-1.5 text-xs">
                    <div className="flex items-center gap-2">
                      <ModelName model={m.model} />
                      {m.effort && <span className="text-muted-foreground">{m.effort}</span>}
                      {m.speed && <span className="text-muted-foreground">· {m.speed}</span>}
                    </div>
                    <span className="num">
                      {fmtTokens(m.tokens.processed_total)} · out {fmtTokens(m.tokens.output)} · {fmtInt(m.tokens.requests)} req
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {d.children.length > 0 && (
              <section>
                <h4 className="mb-2 text-xs font-semibold">Subagents ({d.children.length}) — counted separately</h4>
                <div className="max-h-48 space-y-1 overflow-y-auto">
                  {d.children.map((c) => (
                    <button
                      type="button"
                      key={c.session_key}
                      onClick={() => onOpen(c.session_key)}
                      className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left text-xs hover:bg-secondary/50"
                    >
                      <span className="flex items-center gap-2">
                        <Users className="size-3 text-muted-foreground" />
                        <span className="font-mono text-[11px]">{shortKey(c.session_key)}</span>
                        <span className="text-muted-foreground">{c.agent_role}</span>
                      </span>
                      <span className="num">{fmtTokens(c.tokens.processed_total)}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section>
              <h4 className="mb-2 text-xs font-semibold">Turns ({d.turns.length})</h4>
              <div className="space-y-1.5">
                {d.turns.map((t) => (
                  <TurnRow key={t.turn_key} t={t} tz={tz} />
                ))}
              </div>
            </section>
            {d.pending.length > 0 && (
              <Note tone="warn">
                {d.pending.length} record(s) are pending verification (e.g. a cumulative counter decreased) and are excluded from totals.
              </Note>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function TurnRow({ t, tz }: { t: TurnDetail; tz: string }) {
  const [open, setOpen] = useState(false);
  const req = useQuery({ queryKey: ["turnRequests", t.turn_key], queryFn: () => api.turnRequests(t.turn_key), enabled: open });
  const statusColor =
    t.status === "completed" ? "text-measured" : t.status === "running" ? "text-primary" : t.status ? "text-partial" : "text-muted-foreground";
  return (
    <div className="rounded-xl border bg-card">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-3 px-3 py-2 text-left text-xs">
        {open ? <ChevronUp className="size-3.5 text-muted-foreground" /> : <ChevronDown className="size-3.5 text-muted-foreground" />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">{fmtDateTime(t.started_at ?? t.ended_at, tz)}</span>
            <span className={cn("capitalize", statusColor)}>{t.status ?? "unknown"}</span>
            {t.models.length > 1 ? <span className="italic text-muted-foreground">mixed models</span> : <ModelName model={t.models[0] ?? t.model} />}
            {t.effort && <span className="text-muted-foreground">{t.effort}</span>}
          </div>
          <div className="mt-0.5 text-[11px] text-muted-foreground">
            out {fmtTokens(t.tokens.output)} · processed {fmtTokens(t.tokens.processed_total)} · {fmtInt(t.tokens.requests)} req
            {t.duration_ms !== null && ` · ${fmtMs(t.duration_ms)}`}
            {t.ttft_ms !== null && ` · TTFT ${fmtMs(t.ttft_ms)}`}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {t.tps.value !== null ? (
            <span className="num text-[13px] font-semibold">{fmtTps(t.tps.value)}</span>
          ) : (
            <span className="text-[11px] text-muted-foreground">{reasonLabel(t.tps.reason) || "N/A"}</span>
          )}
          <QualityBadge quality={t.tps.quality} />
        </div>
      </button>
      {open && (
        <div className="border-t px-3 py-2">
          {req.isLoading && <Loading className="py-3" />}
          {req.data && (
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1 font-medium">Time</th>
                  <th className="py-1 font-medium">Model</th>
                  <th className="py-1 text-right font-medium">Input</th>
                  <th className="py-1 text-right font-medium">Cache R</th>
                  <th className="py-1 text-right font-medium">Output</th>
                  <th className="py-1 text-right font-medium">Reason.</th>
                  <th className="py-1 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {req.data.items.map((r) => (
                  <tr key={r.fact_key} className={cn("border-t border-border/40", r.status !== "active" && "opacity-55")}>
                    <td className="py-1">{fmtDateTime(r.ts, tz, { month: undefined, day: undefined, second: "2-digit" })}</td>
                    <td className="py-1">
                      <ModelName model={r.model} className="text-[11px]" />
                    </td>
                    <td className="num py-1 text-right">{fmtTokens(r.input)}</td>
                    <td className="num py-1 text-right">{fmtTokens(r.cache_read)}</td>
                    <td className="num py-1 text-right">{fmtTokens(r.output)}</td>
                    <td className="num py-1 text-right">{fmtTokens(r.reasoning)}</td>
                    <td className="py-1 text-right" title={r.note ?? r.source_kind}>
                      {r.status === "active" ? <QualityBadge quality={r.quality} /> : <span className="text-muted-foreground">{r.status}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {t.tps.value !== null && (
            <div className="mt-2 text-[11px] text-muted-foreground">
              {t.tps.method === "codex.task_duration" ? "Measured task duration" : "Estimated from line timestamps"} ·{" "}
              {fmtTokens(t.tokens.output)} ÷ {fmtDuration(t.tps.seconds)} = {fmtTps(t.tps.value)} tok/s
            </div>
          )}
        </div>
      )}
    </div>
  );
}
