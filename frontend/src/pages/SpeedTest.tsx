import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, CheckCircle2, CircleAlert, Loader2, Square, Timer, Zap } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZAxis } from "recharts";
import { FillBox } from "@/components/charts";
import { ModelName, Note, PageHeader, Panel, PROVIDER_META, ProviderDot, QualityBadge } from "@/components/common";
import { gaugeScale, Speedometer } from "@/components/speedometer";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useCountUp } from "@/hooks/useSpring";
import { useTimezone } from "@/hooks/useTimezone";
import { api, ApiError } from "@/lib/api";
import { SETUP_HASH, useCliLogin } from "@/lib/cli-login";
import { fmtDateTime, fmtDuration, fmtInt, fmtMs, fmtTokens, fmtTps } from "@/lib/format";
import { EFFORTS, errorText, PHASES, useSpeedTest } from "@/lib/speedtest";
import type { ProviderId, SpeedResult, SpeedTestRow } from "@/lib/types";
import { cn } from "@/lib/utils";

function PhaseStepper({ phase, error }: { phase: string; error: boolean }) {
  const idx = PHASES.findIndex((p) => p.key === phase);
  return (
    <div className="flex items-center gap-1.5">
      {PHASES.map((p, i) => {
        const done = idx > i || phase === "done";
        const active = idx === i && phase !== "done";
        return (
          <div key={p.key} className="flex min-w-0 flex-1 items-center gap-1.5">
            <div
              className={cn(
                "relative flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 overflow-hidden rounded-lg border px-2 text-[11px] font-medium whitespace-nowrap transition-all duration-500",
                done && "border-measured/30 bg-measured/10 text-measured",
                active && !error && "border-primary/40 bg-primary/12 text-primary",
                active && error && "border-destructive/40 bg-destructive/10 text-destructive",
                !done && !active && "text-muted-foreground",
              )}
            >
              {active && !error && (
                <span className="absolute inset-0 -translate-x-full animate-[shimmer_1.4s_ease-in-out_infinite] bg-[linear-gradient(90deg,transparent,color-mix(in_oklch,var(--primary)_25%,transparent),transparent)]" />
              )}
              {done ? <CheckCircle2 className="size-3" /> : active && !error ? <Loader2 className="size-3 animate-spin" /> : null}
              <span className="relative truncate">{p.label}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ResultTile({ label, value, unit, quality, hint, delay }: { label: string; value: number | null; unit?: string; quality?: SpeedResult["stream_quality"]; hint?: string; delay: number }) {
  const shown = useCountUp(value, 900);
  return (
    <div
      className="flex h-full min-w-0 animate-in flex-col rounded-2xl border bg-secondary/30 p-3.5 fill-mode-both fade-in slide-in-from-bottom-2"
      style={{ animationDelay: `${delay}ms`, animationDuration: "500ms" }}
      title={hint}
    >
      <div className="truncate text-[11px] text-muted-foreground">{label}</div>
      <div className="mt-1.5 flex items-baseline gap-1">
        <span className="num text-[24px] leading-none font-semibold">
          {value === null ? "N/A" : unit === "ms" ? fmtMs(shown) : unit === "tok" ? fmtInt(shown) : fmtTps(shown)}
        </span>
        {value !== null && unit && unit !== "ms" && <span className="text-xs text-muted-foreground">{unit === "tok" ? "tokens" : unit}</span>}
      </div>
      <div className="mt-auto flex min-h-[22px] items-end pt-2">{quality && <QualityBadge quality={quality} />}</div>
    </div>
  );
}

function StreamWindow({ text, phase, thinking }: { text: string; phase: string; thinking: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text]);
  const streaming = phase === "streaming";
  return (
    <div className="relative min-h-[220px] flex-1">
    <div ref={ref} className="absolute inset-0 overflow-y-auto rounded-2xl border bg-background/60 p-4 font-mono text-[12.5px] leading-relaxed text-foreground/85">
      {!text && (
        <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
          {phase === "idle" ? (
            "The model's answer streams here live. It is shown only during the test and never saved."
          ) : thinking ? (
            <span className="flex items-center gap-2">
              <span className="flex gap-1">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="size-1.5 animate-bounce rounded-full bg-primary" style={{ animationDelay: `${i * 120}ms` }} />
                ))}
              </span>
              reasoning…
            </span>
          ) : phase === "waiting" || phase === "starting" ? (
            <span className="flex items-center gap-2">
              <Loader2 className="size-3.5 animate-spin" /> waiting for the first token…
            </span>
          ) : null}
        </div>
      )}
      {text && (
        <p className="whitespace-pre-wrap">
          {text}
          {streaming && <span className="ml-0.5 inline-block h-[1.1em] w-[7px] translate-y-[2px] animate-pulse bg-primary" />}
        </p>
      )}
    </div>
    </div>
  );
}

function Launcher({ provider, onRun, disabled }: { provider: ProviderId; onRun: (model: string | null, effort: string | null) => void; disabled: boolean }) {
  const status = useQuery({ queryKey: ["speedtest-status"], queryFn: () => api.speedtestStatus(), refetchInterval: 10_000 });
  const models = useQuery({ queryKey: ["models", provider, null], queryFn: () => api.models({ provider }) });
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState("");
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const recheck = useMutation({
    mutationFn: () => api.speedtestStatus(true),
    onSuccess: (data) => qc.setQueryData(["speedtest-status"], data),
  });
  const cli = status.data?.clis[provider];
  const meta = PROVIDER_META[provider];
  const list = (models.data?.items ?? []).filter((m) => m.model && !m.model.startsWith("<"));
  const login = useCliLogin();
  const { search } = useLocation();
  const windowOpen = login.clis?.[provider].window_open ?? false;
  const needsLogin = !windowOpen && (login.clis?.[provider].signed_in ?? cli?.logged_in) === false;
  const note =
    provider === "codex"
      ? cli?.note ?? "Uses Codex Desktop's bundled CLI through a private app-server process with a read-only sandbox."
      : cli?.logged_in
        ? "Claude Code CLI is signed in. Runs in print mode with all tools disabled."
        : "Uses the Claude Code CLI in print mode with all tools disabled.";
  return (
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border bg-card/80 p-4">
      <div className="pointer-events-none absolute -top-14 -right-10 size-36 rounded-full blur-3xl" style={{ background: meta.soft }} />
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <ProviderDot provider={provider} /> {meta.label}
        </div>
        {cli && (
          <span
            className={cn(
              "rounded-md px-1.5 py-0.5 text-[10.5px]",
              !cli.available ? "bg-secondary text-muted-foreground" : needsLogin ? "bg-partial/12 text-partial" : "bg-measured/10 text-measured",
            )}
          >
            {!cli.available ? "CLI not found" : needsLogin ? "CLI not signed in" : `CLI · ${cli.source}`}
          </span>
        )}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <label className="text-[11px] text-muted-foreground">
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)} className="mt-1 h-8 w-full rounded-lg border bg-card px-2 text-xs text-foreground">
            <option value="">CLI default</option>
            {list.map((m) => (
              <option key={m.model} value={m.model as string}>
                {m.model}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[11px] text-muted-foreground">
          Effort
          <select value={effort} onChange={(e) => setEffort(e.target.value)} className="mt-1 h-8 w-full rounded-lg border bg-card px-2 text-xs text-foreground">
            <option value="">CLI default</option>
            {EFFORTS[provider].map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
      </div>
      {needsLogin && cli?.login_command ? (
        <div className="mt-2 mb-3 rounded-xl border border-partial/25 bg-partial/8 p-2.5 text-[11px] leading-snug">
          <div className="text-muted-foreground">
            Not signed in, or the session expired. Press the button below, or run this in your own terminal:
          </div>
          <div className="mt-1.5 flex items-center gap-1.5">
            <code className="min-w-0 flex-1 truncate rounded-md bg-background/70 px-2 py-1 font-mono text-[10.5px]" title={cli.login_command}>
              {cli.login_command}
            </code>
            <button
              type="button"
              className="shrink-0 rounded-md border px-2 py-1 text-[10.5px] hover:bg-secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(cli.login_command as string).then(() => {
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                });
              }}
            >
              {copied ? "Copied" : "Copy"}
            </button>
            <button type="button" className="shrink-0 rounded-md border px-2 py-1 text-[10.5px] hover:bg-secondary" onClick={() => recheck.mutate()}>
              {recheck.isPending ? "Checking…" : "Check again"}
            </button>
          </div>
        </div>
      ) : (
        <p className="mt-2 min-h-[2.6em] text-[11px] leading-snug text-muted-foreground">
          {cli && !cli.available
            ? <>No {meta.label} CLI was found on this PC. <Link className="text-foreground underline underline-offset-2" to={{ pathname: "/settings", search, hash: SETUP_HASH }}>How to install</Link></>
            : note}
        </p>
      )}
      <Button
        className="mt-auto h-9 w-full rounded-xl font-semibold text-white shadow-lg transition-transform hover:scale-[1.01] active:scale-[0.99]"
        style={{ background: `linear-gradient(135deg, ${meta.color}, color-mix(in oklch, ${meta.color} 55%, var(--primary)))` }}
        disabled={disabled || !cli?.available || windowOpen || (needsLogin && (login.outdated || login.open.isPending))}
        onClick={() => (needsLogin ? login.open.mutate(provider) : onRun(model || null, effort || null))}
      >
        <Zap className="size-4" /> {windowOpen ? "Finish in the sign-in window" : needsLogin ? `Sign in to ${meta.label}` : `Run ${meta.label} test`}
      </Button>
    </div>
  );
}

function History({ rows, tz }: { rows: SpeedTestRow[]; tz: string }) {
  const done = rows.filter((r) => r.status === "done" && r.stream_tps !== null);
  const data = (p: ProviderId) => done.filter((r) => r.provider === p).map((r) => ({ x: r.started_at * 1000, y: r.stream_tps, model: r.model }));
  const times = done.map((r) => r.started_at);
  const shortSpan = times.length > 0 && Math.max(...times) - Math.min(...times) < 2 * 86400;
  const tick = (v: number) =>
    fmtDateTime(new Date(v).toISOString(), tz, shortSpan ? { month: undefined, day: undefined } : { hour: undefined, minute: undefined });
  return (
    <div className="grid gap-4 xl:grid-cols-5">
      <Panel title="Streaming speed history" description="Each dot is one test (Measured streaming TPS)" className="xl:col-span-2">
        {done.length === 0 ? (
          <div className="flex min-h-[220px] flex-1 items-center justify-center text-xs text-muted-foreground">No completed tests yet.</div>
        ) : (
          <FillBox minHeight={220}>
          <ResponsiveContainer width="100%" height="100%">
            <ScatterChart margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid strokeDasharray="3 4" />
              <XAxis dataKey="x" type="number" domain={["dataMin - 1800000", "dataMax + 1800000"]} tickFormatter={tick} tickLine={false} axisLine={false} minTickGap={40} />
              <YAxis dataKey="y" type="number" tickLine={false} axisLine={false} width={40} domain={[0, "auto"]} />
              <ZAxis range={[160, 160]} />
              <Tooltip
                cursor={false}
                content={({ payload }) => {
                  const p = payload?.[0]?.payload as { x: number; y: number; model: string } | undefined;
                  if (!p) return null;
                  return (
                    <div className="rounded-xl border bg-popover px-3 py-2 text-xs shadow-xl">
                      <div className="font-mono">{p.model}</div>
                      <div>
                        {fmtTps(p.y)} tok/s · {fmtDateTime(new Date(p.x).toISOString(), tz)}
                      </div>
                    </div>
                  );
                }}
              />
              {(["codex", "claude"] as const).map((p) => (
                <Scatter key={p} data={data(p)} fill={PROVIDER_META[p].color} isAnimationActive />
              ))}
            </ScatterChart>
          </ResponsiveContainer>
          </FillBox>
        )}
      </Panel>
      <Panel title="Recent tests" description="Newest first · metrics only" className="xl:col-span-3" bodyClassName="px-0 pb-2">
        <div className="relative min-h-[220px] flex-1">
        <div className="absolute inset-0 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-card">
              <tr className="border-b text-left text-[10.5px] tracking-wide text-muted-foreground uppercase">
                <th className="px-5 py-2 font-medium">When</th>
                <th className="px-2 py-2 font-medium">Model</th>
                <th className="px-2 py-2 text-right font-medium">Streaming</th>
                <th className="px-2 py-2 text-right font-medium">TTFT</th>
                <th className="px-2 py-2 text-right font-medium">Output</th>
                <th className="px-5 py-2 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.run_id} className="border-b border-border/50 last:border-0">
                  <td className="px-5 py-2 whitespace-nowrap text-muted-foreground">
                    {fmtDateTime(new Date(r.started_at * 1000).toISOString(), tz)}
                    {r.trigger === "scheduled" && <CalendarClock className="ml-1 inline size-3" />}
                  </td>
                  <td className="px-2 py-2">
                    <span className="flex items-center gap-1.5">
                      <ProviderDot provider={r.provider} className="size-1.5" />
                      <ModelName model={r.model} className="text-[11.5px]" />
                      {r.effort && <span className="text-muted-foreground">{r.effort}</span>}
                    </span>
                  </td>
                  <td className="num px-2 py-2 text-right font-semibold">{fmtTps(r.stream_tps)}</td>
                  <td className="num px-2 py-2 text-right">{fmtMs(r.ttft_ms)}</td>
                  <td className="num px-2 py-2 text-right">{fmtTokens(r.output_tokens)}</td>
                  <td className="px-5 py-2 text-right">
                    {r.status === "done" ? (
                      <span className="text-measured">done</span>
                    ) : (
                      <span
                        className={cn("cursor-help", r.error_category === "rate_limited" ? "text-partial" : "text-muted-foreground")}
                        title={r.error_message ?? r.error_category ?? ""}
                      >
                        {r.error_category === "rate_limited" ? "limit reached" : r.status}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && <div className="py-16 text-center text-xs text-muted-foreground">No tests yet.</div>}
        </div>
        </div>
      </Panel>
    </div>
  );
}

function Schedule() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const save = useMutation({ mutationFn: api.updateSettings, onSuccess: () => void qc.invalidateQueries({ queryKey: ["settings"] }) });
  const v = settings.data?.values;
  if (!v) return null;
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          <CalendarClock className="size-4 text-primary" /> Daily automatic test
        </span>
      }
      description="Off by default. When on, one test per selected provider runs once a day while this app is running."
      action={<Switch checked={v.speedtest_daily_enabled} onCheckedChange={(c) => save.mutate({ speedtest_daily_enabled: c })} aria-label="Daily speed test" />}
    >
      <div className={cn("flex flex-wrap items-end gap-4 text-xs transition-opacity", !v.speedtest_daily_enabled && "opacity-50")}>
        <label className="text-muted-foreground">
          Time ({settings.data?.values.display_timezone})
          <input
            type="time"
            value={v.speedtest_daily_time}
            onChange={(e) => e.target.value && save.mutate({ speedtest_daily_time: e.target.value })}
            className="mt-1 block h-8 rounded-lg border bg-card px-2 text-foreground"
          />
        </label>
        {(["codex", "claude"] as const).map((p) => (
          <label key={p} className="flex items-center gap-2">
            <Switch checked={v[`speedtest_daily_${p}`]} onCheckedChange={(c) => save.mutate({ [`speedtest_daily_${p}`]: c })} />
            <ProviderDot provider={p} /> {PROVIDER_META[p].label}
          </label>
        ))}
      </div>
      {save.isError && <p className="mt-2 text-xs text-destructive">{(save.error as Error).message}</p>}
      <p className="mt-3 text-[11px] text-muted-foreground">Each test sends one real request and uses a small amount of your plan quota.</p>
    </Panel>
  );
}

export function SpeedTestPage() {
  const tz = useTimezone();
  const { state: s, running, elapsed, runs, status, start, cancel } = useSpeedTest();

  const color = s.provider ? PROVIDER_META[s.provider].color : "var(--primary)";
  const gaugeValue = s.result?.stream_tps ?? (s.phase === "streaming" ? s.liveTps : null);
  const max = useMemo(() => {
    // Display scale only: follow the typical live reading (not momentary bursts) and, once known, the measured value.
    if (s.result?.stream_tps != null) return gaugeScale(s.result.stream_tps);
    const live = s.series.map((p) => p.tps).sort((a, b) => a - b);
    return gaugeScale(live.length ? live[Math.floor(live.length * 0.75)] : 0);
  }, [s.series, s.result]);
  const startError = start.error instanceof ApiError ? start.error.message : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Speed Test"
        subtitle="Sends one fixed synthetic prompt through your own logged-in CLI and measures the model while it streams"
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-1">
          <div className="grid flex-1 auto-rows-fr gap-4">
            <Launcher provider="codex" disabled={running || start.isPending} onRun={(model, effort) => start.mutate({ provider: "codex", model, effort })} />
            <Launcher provider="claude" disabled={running || start.isPending} onRun={(model, effort) => start.mutate({ provider: "claude", model, effort })} />
          </div>
          {startError && (
            <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" /> {startError}
            </div>
          )}
        </div>

        <Panel
          className="lg:col-span-2"
          title={
            <span className="flex items-center gap-2">
              {s.provider && <ProviderDot provider={s.provider} />}
              {s.provider ? <ModelName model={s.model ?? "CLI default"} /> : "Live measurement"}
            </span>
          }
          description={s.provider ? `${PROVIDER_META[s.provider].label} · one request · same clock for every boundary` : "Pick a provider to start"}
          action={
            running && s.runId ? (
              <Button variant="outline" size="sm" className="h-7 rounded-lg" onClick={() => cancel.mutate(s.runId as string)}>
                <Square className="size-3" /> Stop
              </Button>
            ) : null
          }
        >
          <PhaseStepper phase={s.phase === "idle" ? "" : s.phase === "cancelled" ? "error" : s.phase} error={s.phase === "error" || s.phase === "cancelled"} />
          <div className="mt-4 grid flex-1 gap-5 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
            <div className="flex flex-col justify-between gap-4">
              <Speedometer
                value={gaugeValue ?? null}
                max={max}
                color={color}
                active={s.phase === "streaming"}
                label={s.result?.stream_tps != null ? "tok/s · streaming (measured)" : s.phase === "streaming" ? "tok/s · live estimate" : "tok/s"}
                sublabel={s.phase === "streaming" ? "chars ÷ 4 while streaming; exact tokens when done" : undefined}
              />
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl border bg-secondary/30 py-2">
                  <div className="num text-[17px] font-semibold">{fmtDuration(elapsed)}</div>
                  <div className="flex items-center justify-center gap-1 text-[10.5px] text-muted-foreground">
                    <Timer className="size-3" /> elapsed
                  </div>
                </div>
                <div className="rounded-xl border bg-secondary/30 py-2">
                  <div className="num text-[17px] font-semibold">{fmtMs(s.result?.ttft_ms ?? s.ttftMs)}</div>
                  <div className="text-[10.5px] text-muted-foreground">first token</div>
                </div>
                <div className="rounded-xl border bg-secondary/30 py-2">
                  <div className="num text-[17px] font-semibold">{s.result?.output_tokens != null ? fmtInt(s.result.output_tokens) : s.estTokens ? `≈${fmtInt(s.estTokens)}` : "—"}</div>
                  <div className="text-[10.5px] text-muted-foreground">output tokens</div>
                </div>
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              <StreamWindow text={s.text} phase={s.phase} thinking={s.thinking} />
              <div className="h-[70px]">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={s.series} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="live-tps" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={color} stopOpacity={0.4} />
                        <stop offset="100%" stopColor={color} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <XAxis dataKey="t" hide type="number" domain={["dataMin", "dataMax"]} />
                    <YAxis hide domain={[0, max]} />
                    <Area type="monotone" dataKey="tps" stroke={color} strokeWidth={2} fill="url(#live-tps)" isAnimationActive={false} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {s.retryNote && !s.error && (
            <div className="mt-4 flex items-start gap-2 rounded-xl border border-partial/30 bg-partial/10 px-3 py-2.5 text-xs text-partial">
              <Loader2 className={cn("mt-0.5 size-3.5 shrink-0", running && "animate-spin")} />
              <span>
                {s.retryNote}. Streaming speed is measured on the attempt that completes; TTFT includes the retry.
              </span>
            </div>
          )}
          {s.error && (
            <div
              className={cn(
                "mt-4 flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs",
                s.error.category === "rate_limited" ? "border-partial/30 bg-partial/10 text-partial" : "border-destructive/30 bg-destructive/10 text-destructive",
              )}
            >
              <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
              <span>{errorText(s.error.category, s.error.message)}</span>
            </div>
          )}
          {s.result && (
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-6">
              <ResultTile label="Streaming TPS" value={s.result.stream_tps} unit="tok/s" quality={s.result.stream_quality} hint="Answer tokens ÷ answer streaming time" delay={0} />
              <ResultTile label="Generation TPS" value={s.result.generation_tps} unit="tok/s" quality={s.result.generation_quality} hint="All output incl. reasoning ÷ first→last streamed output; hidden reasoning before the first visible output can inflate it" delay={80} />
              <ResultTile label="End-to-End TPS" value={s.result.end_to_end_tps} unit="tok/s" quality={s.result.end_to_end_tps !== null ? "Measured" : "Unavailable"} hint="Output ÷ request sent → complete" delay={160} />
              <ResultTile label="Time to first token" value={s.result.ttft_ms} unit="ms" delay={240} />
              <ResultTile label="Answer tokens" value={s.result.answer_tokens} unit="tok" delay={320} />
              <ResultTile label="Reasoning tokens" value={s.result.reasoning_tokens} unit="tok" delay={400} />
            </div>
          )}
        </Panel>
      </div>

      <History rows={runs.data?.items ?? []} tz={tz} />
      <Schedule />

      <Note>
        Prompt used for every test: “{status.data?.prompt}” Streaming TPS is measured
        on this PC from the first to the last streamed answer chunk of one attempt and divided into the answer tokens the provider
        reports (output minus reasoning). Network distance and server load affect results; compare tests of the same model over time.
      </Note>
    </div>
  );
}
