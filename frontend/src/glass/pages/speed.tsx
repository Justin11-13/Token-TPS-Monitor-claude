import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, LogIn, Pause, Play, RotateCw, Square, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link, useLocation } from "react-router";
import { PROVIDER_META } from "@/components/common";
import { useTimezone } from "@/hooks/useTimezone";
import { api, ApiError } from "@/lib/api";
import { cliName, LOGIN_LABEL, loginStage, SETUP_HASH, useCliLogin, type LoginStage } from "@/lib/cli-login";
import { fmtDateTime, fmtInt, fmtMs, fmtRelative, fmtTokens, fmtTps } from "@/lib/format";
import { reducedMotion } from "@/lib/motion";
import { EFFORTS, errorText, PHASES, speedScale, useSpeedTest, type LiveState } from "@/lib/speedtest";
import type { ProviderId, SpeedResult, SpeedTestRow } from "@/lib/types";
import { useFlip } from "../motion";
import { Gate, GateFact, Length, TokenStream, type Reading } from "../speed-parts";
import { Button, Collapse, Dot, Empty, ModelId, PageHead, Picker, Scroller, Section, Swap, TableFrame, Toggle, Trust } from "../ui";

const PROVIDERS = ["codex", "claude"] as const;
/** Tests listed before "Show all". */
const SHORT_LIST = 8;
const LIVE = "live";

const isoOf = (r: SpeedTestRow) => new Date(r.started_at * 1000).toISOString();

/* ---------- One provider's lane ---------- */

type Login = ReturnType<typeof useCliLogin>;
type Setup = { model: string; effort: string };

/** The one button that fits the moment, and a line about it. */
function Start({ provider, stage, login, running, blocked, pending, stopping, problem, onRun, onStop, buttonRef }: {
  provider: ProviderId;
  stage: LoginStage;
  login: Login;
  running: boolean;
  /** The other provider is being tested. */
  blocked: boolean;
  pending: boolean;
  stopping: boolean;
  problem: string | null;
  onRun: () => void;
  onStop: () => void;
  buttonRef: RefObject<HTMLDivElement | null>;
}) {
  const { label } = PROVIDER_META[provider];
  const { open, recheck, clis } = login;
  const { search } = useLocation();
  const failed = problem ?? (open.isError && open.variables === provider ? (open.error as Error).message : null);
  const [button, note] = running
    ? [<Button onClick={onStop} disabled={stopping}><Square aria-hidden="true" />{stopping ? "Stopping…" : "Stop"}</Button>, "One fixed prompt, about 350 words back"]
    : stage === "missing"
      ? [<Button onClick={() => recheck.mutate()} disabled={recheck.isPending} data-busy={recheck.isPending}><RotateCw aria-hidden="true" />Check again</Button>, `No ${label} CLI was found on this PC.`]
      : stage === "window"
        ? [<Button disabled data-busy="true"><RotateCw aria-hidden="true" />Waiting for sign-in</Button>, "Finish in the window that opened. Check the taskbar."]
        : stage === "out"
          ? [<Button variant="ink" onClick={() => open.mutate(provider)} disabled={open.isPending || login.outdated}><LogIn aria-hidden="true" />Sign in to {label}</Button>,
              login.outdated ? "Restart the app in Settings first, then sign in here."
                : clis?.[provider].unfinished ? "The window closed before you were signed in. Try again."
                  : "Opens a small window and your browser"]
          : [<Button variant="ink" onClick={onRun} disabled={blocked || pending || stage === "checking"} data-busy={pending}><Zap aria-hidden="true" />Run {label} test</Button>,
              blocked ? "One test at a time" : `Uses a little of your ${label} plan`];
  return (
    <>
      <div className="g-source-button" ref={buttonRef}><Swap id={running ? "stop" : stage}>{button}</Swap></div>
      <p className="g-quiet" role={failed ? "alert" : undefined}><Swap id={failed ?? note}>{failed ?? note}</Swap>{stage === "missing" && !running && <> <Link className="g-link" data-press to={{ pathname: "/settings", search, hash: SETUP_HASH }}>How to install</Link></>}</p>
    </>
  );
}

function Options({ provider, setup, onChange, locked }: { provider: ProviderId; setup: Setup; onChange: (patch: Partial<Setup>) => void; locked: boolean }) {
  const models = useQuery({ queryKey: ["models", provider, null], queryFn: () => api.models({ provider }) });
  const { label } = PROVIDER_META[provider];
  const names = (models.data?.items ?? []).flatMap((m) => (m.model && !m.model.startsWith("<") ? [{ value: m.model, label: m.model }] : []));
  return (
    <div className="g-source-options" inert={locked}>
      <Picker label={`${label} model`} value={setup.model} onChange={(model) => onChange({ model })} groups={[{ options: [{ value: "", label: "Default model" }, ...names] }]} />
      <Picker label={`${label} effort`} value={setup.effort} onChange={(effort) => onChange({ effort })} groups={[{ options: [{ value: "", label: "Default effort" }, ...EFFORTS[provider].map((x) => ({ value: x, label: x }))] }]} />
    </div>
  );
}

function Answer({ s }: { s: LiveState }) {
  const area = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [s.text]);
  useEffect(() => {
    const panel = area.current?.closest(".g-collapse");
    // Once the answer has opened, move just far enough to see it. While it opens it is still cut off, and a scroll
    // would stop short.
    const show = () => area.current?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest" });
    const timer = window.setTimeout(show, 700);
    const opened = (e: Event) => {
      if (e.target !== panel || (e as TransitionEvent).propertyName !== "grid-template-rows") return;
      window.clearTimeout(timer);
      show();
    };
    panel?.addEventListener("transitionend", opened);
    return () => {
      window.clearTimeout(timer);
      panel?.removeEventListener("transitionend", opened);
    };
  }, [s.runId]);
  const silent = s.error !== null && !s.text;
  const idle = s.phase === "cancelled" ? "Stopped before an answer arrived" : s.thinking ? "Reasoning before the answer" : "The answer appears here";
  return (
    <div ref={area} className="g-answer">
      <div>
        <h3>{silent ? "Not measured" : "Answer"}</h3>
        {!silent && <p className="g-quiet">Shown while it streams, never saved</p>}
      </div>
      <div className="min-w-0">
        {s.retryNote && !s.error && <p className="g-notice g-enter" role="status">{s.retryNote}. Streaming speed is measured on the attempt that completes; first-token time includes the retry.</p>}
        {s.error && <p className="g-problem g-enter" role="alert">{errorText(s.error.category, s.error.message)}</p>}
        {!silent && (
          <Scroller ref={box} className="g-answer-text" tabIndex={0} role="region" aria-label="Streamed answer">
            {s.text ? <p>{s.text}{s.phase === "streaming" && <span className="g-caret" />}</p> : <Swap id={idle} className="g-quiet">{idle}</Swap>}
          </Scroller>
        )}
      </div>
    </div>
  );
}

const STATE = { in: "completed", out: "attention", window: "running", missing: "missing", checking: "unknown", unknown: "unknown" };

function Lane({ provider, login, fallback, live, running, blocked, elapsed, row, loading, moving, setup, onSetup, start, stopping, onRun, onStop }: {
  provider: ProviderId;
  login: Login;
  /** What an older backend, without the sign-in endpoint, knows about this CLI. */
  fallback: { available: boolean; source: string | null; signed_in: boolean | null; window_open: boolean } | undefined;
  /** The test run from this page, when this lane shows it. */
  live: LiveState | null;
  running: boolean;
  blocked: boolean;
  elapsed: number;
  row: SpeedTestRow | undefined;
  loading: boolean;
  moving: boolean;
  setup: Setup;
  onSetup: (patch: Partial<Setup>) => void;
  start: ReturnType<typeof useSpeedTest>["start"];
  stopping: boolean;
  onRun: () => void;
  onStop: () => void;
}) {
  const button = useRef<HTMLDivElement>(null);
  const { label, color } = PROVIDER_META[provider];
  const cli = login.clis?.[provider] ?? fallback;
  // The CLI can still call itself signed in after its session has expired; the failed test knows better.
  const expired = live?.error?.category === "claude_not_logged_in" && !login.open.isSuccess;
  const stage = expired ? "out" : loginStage(cli);
  const result: SpeedResult | null = live ? live.result : row ?? null;
  const speed = result?.stream_tps ?? (live?.phase === "streaming" ? live.liveTps : null);
  const reading: Reading = speed !== null ? { kind: "speed", value: speed } : running ? { kind: "wait", value: elapsed } : { kind: "none" };
  const phase = PHASES.find((p) => p.key === live?.phase)?.label ?? "Launching CLI";

  const model = live ? live.model ?? "CLI default" : row?.model;
  const note = live
    ? speed !== null ? (result ? "Measured just now" : "Live estimate") : running ? (live.thinking ? "Reasoning before the answer" : phase) : live.phase === "cancelled" ? "Stopped" : result ? "No reading" : "No result"
    : row ? `Measured ${fmtRelative(isoOf(row))}` : loading ? "Loading" : "No test yet";
  const spoken = reading.kind === "speed" ? `${fmtTps(reading.value)} tokens per second, ${result ? "measured" : "live estimate"}` : reading.kind === "wait" ? "No speed yet" : "No reading";
  const failed = start.isError && start.variables?.provider === provider
    ? start.error instanceof ApiError ? start.error.message : "The test could not be started. Check that the backend is running."
    : null;

  return (
    <section className="g-course" data-provider={provider} data-rest={blocked} aria-label={`${label} speed`}>
      <div className="g-course-row">
        <TokenStream rate={speed} color={color} waiting={running && speed === null} moving={moving && !blocked} source={button} />
        <div className="g-source">
          <div className="g-source-name">
            <h2><Dot provider={provider} />{label}</h2>
            <Swap id={stage}>
              <span className="g-state" data-state={STATE[stage]}>{LOGIN_LABEL[stage]}</span>
              {stage !== "missing" && stage !== "checking" && <span className="g-quiet">{cliName(provider, cli?.source)}</span>}
            </Swap>
          </div>
          <Start
            provider={provider}
            stage={stage}
            login={login}
            running={running}
            blocked={blocked}
            pending={start.isPending && start.variables?.provider === provider}
            stopping={stopping}
            problem={failed}
            onRun={onRun}
            onStop={onStop}
            buttonRef={button}
          />
          <Options provider={provider} setup={setup} onChange={onSetup} locked={running} />
        </div>
        <Gate
          reading={reading}
          spoken={spoken}
          noteId={`${note}${model ?? ""}`}
          note={<>{model && <span className="g-gate-model"><ModelId model={model} />{!live && row?.effort && <span className="g-quiet">{row.effort}</span>}</span>}<span className="g-quiet">{note}</span></>}
        >
          <GateFact label="First token" value={fmtMs(result?.ttft_ms ?? live?.ttftMs ?? null)} pending={running && live?.ttftMs == null} />
          <GateFact label="End-to-End" value={fmtTps(result?.end_to_end_tps)} unit="tok/s" pending={running} trust={result && <Trust quality={result.end_to_end_tps !== null ? "Measured" : "Unavailable"} compact />} />
          <GateFact label="Generation" value={fmtTps(result?.generation_tps)} unit="tok/s" pending={running} trust={result && <Trust quality={result.generation_quality} compact />} />
          <GateFact label="Output" value={result ? fmtInt(result.output_tokens) : live?.estTokens ? `≈${fmtInt(live.estTokens)}` : "N/A"} unit="tokens" pending={running && !live?.estTokens} />
        </Gate>
      </div>
      <Collapse open={live !== null}>{live && <Answer s={live} />}</Collapse>
      {running && <p className="sr-only" role="status">{label}: {phase}</p>}
    </section>
  );
}

/* ---------- Below the lanes ---------- */

function Tests({ rows, tz, shown, locked, onPick }: { rows: SpeedTestRow[]; tz: string; shown: Set<string>; locked: boolean; onPick: (r: SpeedTestRow) => void }) {
  const [all, setAll] = useState(false);
  const body = useRef<HTMLTableSectionElement>(null);
  const list = all ? rows : rows.slice(0, SHORT_LIST);
  const max = speedScale(Math.max(0, ...rows.map((r) => (r.status === "done" ? r.stream_tps ?? 0 : 0))));
  useFlip(body, list);
  if (!rows.length) return <Empty title="No tests yet">Every test you run is added here, with its speed drawn as a length.</Empty>;
  return (
    <>
      <TableFrame label="Speed tests">
        <table className="g-table is-tests">
          <thead><tr><th>When</th><th>Model</th><th>Streaming, tok/s</th><th className="is-num is-more">First token</th><th className="is-num is-most">End-to-End</th><th className="is-num is-most">Output</th></tr></thead>
          <tbody ref={body}>
            {list.map((r) => {
              const usable = r.status === "done" && r.stream_tps !== null;
              const name = <><Dot provider={r.provider} /><ModelId model={r.model} />{r.effort && <span className="g-test-effort">{r.effort}</span>}</>;
              return (
                <tr key={r.run_id} data-flip={r.run_id} data-shown={shown.has(r.run_id)}>
                  <td className="whitespace-nowrap">{fmtDateTime(isoOf(r), tz)}{r.trigger === "scheduled" && <CalendarClock className="ml-1.5 inline size-3.5" aria-label="Scheduled" />}</td>
                  <td>{usable
                    ? <button type="button" className="g-row-open" data-press aria-pressed={shown.has(r.run_id)} aria-label={`Show ${PROVIDER_META[r.provider].label} test, ${fmtTps(r.stream_tps)} tokens per second, ${fmtDateTime(isoOf(r), tz)}`} disabled={locked} onClick={() => onPick(r)}>{name}</button>
                    : <span className="g-inline">{name}</span>}<span className="g-test-when">{fmtDateTime(isoOf(r), tz)}</span></td>
                  <td>{usable
                    ? <Length value={r.stream_tps as number} max={max} color={PROVIDER_META[r.provider].color}>{fmtTps(r.stream_tps)}</Length>
                    : <span className="g-state" data-state={r.error_category === "rate_limited" ? "attention" : r.status === "done" ? "unknown" : r.status} title={r.error_message ?? r.error_category ?? undefined}>{r.error_category === "rate_limited" ? "limit reached" : r.status === "done" ? "no reading" : r.status}</span>}</td>
                  <td className="is-num is-more">{fmtMs(r.ttft_ms)}</td>
                  <td className="is-num is-most">{fmtTps(r.end_to_end_tps)}</td>
                  <td className="is-num is-most">{fmtTokens(r.output_tokens)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableFrame>
      {rows.length > SHORT_LIST && <div className="g-tests-more"><Button variant="quiet" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length} tests`}</Button></div>}
    </>
  );
}

function Schedule() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const save = useMutation({ mutationFn: api.updateSettings, onSuccess: () => void qc.invalidateQueries({ queryKey: ["settings"] }) });
  const v = settings.data?.values;
  if (!v) return null;
  return (
    <Section
      title="Daily automatic test"
      note="Off by default. One test per chosen provider each day while this app runs. Each uses a little of your plan."
      action={<Toggle label="Daily speed test" hideLabel checked={v.speedtest_daily_enabled} onCheckedChange={(c) => save.mutate({ speedtest_daily_enabled: c })} />}
    >
      <Collapse open={v.speedtest_daily_enabled}>
        <div className="g-schedule">
          <label className="g-field">
            <span>Time ({v.display_timezone})</span>
            <input type="time" value={v.speedtest_daily_time} onChange={(e) => { if (e.target.value) save.mutate({ speedtest_daily_time: e.target.value }); }} />
          </label>
          {PROVIDERS.map((p) => (
            <Toggle key={p} label={<span className="g-inline"><Dot provider={p} />{PROVIDER_META[p].label}</span>} checked={v[`speedtest_daily_${p}`]} onCheckedChange={(c) => save.mutate({ [`speedtest_daily_${p}`]: c })} />
          ))}
        </div>
      </Collapse>
      {save.isError && <p role="alert" className="g-problem">The schedule could not be saved: {(save.error as Error).message}</p>}
    </Section>
  );
}

function Method({ prompt }: { prompt: string | undefined }) {
  return (
    <Section title="How it is measured" note="Timed on this PC with one clock, for one attempt">
      <dl className="g-prose is-columns">
        <div><dt>The large number</dt><dd>Answer tokens ÷ time from the first to the last piece of the answer</dd></div>
        <div><dt>The stream</dt><dd>A replay: one mark is one token, sent at that average speed. A denser stream is a faster model.</dd></div>
        <div><dt>Generation</dt><dd>All output ÷ first to last streamed output. Reasoning that is not streamed can inflate it, so it is an estimate.</dd></div>
        <div><dt>End-to-End</dt><dd>Output ÷ time from request to completion, waiting included</dd></div>
        <div><dt>While it runs</dt><dd>An estimate from the characters received. The measured value replaces it at the end.</dd></div>
        {prompt && <div><dt>Prompt</dt><dd>“{prompt}”</dd></div>}
      </dl>
      <p className="g-quiet">Network distance and server load affect every number, so compare tests of the same model over time. Only metrics are saved, never the answer.</p>
    </Section>
  );
}

/* ---------- Page ---------- */

export function SpeedView() {
  const tz = useTimezone();
  const { state: s, running, elapsed, runs, status, start, cancel } = useSpeedTest();
  const login = useCliLogin();
  const rows = useMemo(() => runs.data?.items ?? [], [runs.data]);
  const past = useMemo(() => rows.filter((r) => r.status === "done" && r.stream_tps !== null), [rows]);

  const [setup, setSetup] = useState<Record<ProviderId, Setup>>({ codex: { model: "", effort: "" }, claude: { model: "", effort: "" } });
  // What each lane shows: the test run from this page, one past test, or (null) the latest one.
  const [view, setView] = useState<Record<ProviderId, string | null>>({ codex: null, claude: null });
  const [moving, setMoving] = useState(true);
  const lanes = useRef<HTMLDivElement>(null);

  const lane = (p: ProviderId) => {
    const live = view[p] === LIVE && s.provider === p ? s : null;
    const row = live ? undefined : past.find((r) => r.run_id === view[p]) ?? past.find((r) => r.provider === p);
    return { live, row };
  };
  const shown = { codex: lane("codex"), claude: lane("claude") };
  const marked = new Set(PROVIDERS.flatMap((p) => shown[p].row?.run_id ?? shown[p].live?.runId ?? []));

  const run = (p: ProviderId) => {
    login.open.reset();
    start.mutate({ provider: p, model: setup[p].model || null, effort: setup[p].effort || null }, {
      onSuccess: () => setView((v) => ({ ...v, [p]: LIVE })),
    });
  };
  const pick = useCallback((r: SpeedTestRow) => {
    setView((v) => ({ ...v, [r.provider]: r.run_id }));
    lanes.current?.querySelector(`[data-provider="${r.provider}"]`)?.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "nearest" });
  }, []);

  return (
    <>
      <PageHead
        title="Speed Test"
        actions={!reducedMotion() && <Button variant="quiet" onClick={() => setMoving(!moving)}><Swap id={String(moving)} className="gap-2">{moving ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{moving ? "Pause motion" : "Resume motion"}</Swap></Button>}
      >
        Sends one fixed prompt through your own CLI. Every mark is one token, at the speed that was measured.
      </PageHead>
      <div className="g-race" ref={lanes}>
        {PROVIDERS.map((p) => {
          const older = login.error ? status.data?.clis[p] : undefined;
          return (
            <Lane
              key={p}
              provider={p}
              login={login}
              fallback={older && { available: older.available, source: older.source, signed_in: older.logged_in ?? null, window_open: false }}
              live={shown[p].live}
              running={running && s.provider === p}
              blocked={running && s.provider !== p}
              elapsed={elapsed}
              row={shown[p].row}
              loading={runs.isLoading}
              moving={moving}
              setup={setup[p]}
              onSetup={(patch) => setSetup((c) => ({ ...c, [p]: { ...c[p], ...patch } }))}
              start={start}
              stopping={cancel.isPending}
              onRun={() => run(p)}
              onStop={() => cancel.mutate(s.runId as string)}
            />
          );
        })}
      </div>
      <Section title="Every test" note="Newest first. Choose one to send it through its lane again." flush>
        <Tests rows={rows} tz={tz} shown={marked} locked={running} onPick={pick} />
      </Section>
      <Schedule />
      <Method prompt={status.data?.prompt} />
    </>
  );
}
