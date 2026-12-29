import { useAiMode } from "@/lib/filters";
import { providersInScope } from "@/lib/overview-view";
import { chinese, tr } from "@/lib/language";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, LogIn, RotateCw, Square, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link, useLocation } from "react-router";
import { PROVIDER_META } from "@/components/common";
import { useTestModels } from "@/hooks/useTestModels";
import { useTimezone } from "@/hooks/useTimezone";
import { api, ApiError } from "@/lib/api";
import { cliName, LOGIN_LABEL, testBlockedNote, testStage, SETUP_HASH, useCliLogin, type TestStage } from "@/lib/cli-login";
import { fmtDateTime, fmtInt, fmtMs, fmtRelative, fmtTokens, fmtTps } from "@/lib/format";
import { reducedMotion } from "@/lib/motion";
import { errorText, PHASES, speedScale, useSpeedTest, type LiveState } from "@/lib/speedtest";
import type { ProviderId, SpeedResult, SpeedTestRow } from "@/lib/types";
import { useFlip } from "../motion";
import { Gate, GateFact, Length, TokenStream, type Reading } from "../speed-parts";
import { Button, Collapse, Dot, Empty, ModelId, PageHead, Picker, Scroller, Section, Swap, TableFrame, Toggle, Trust } from "../ui";


/** Tests listed before "Show all". */
const SHORT_LIST = 8;
const LIVE = "live";
const latency = (ms?: number | null) => ms != null && ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : fmtMs(ms);

const isoOf = (r: SpeedTestRow) => new Date(r.started_at * 1000).toISOString();

/* ---------- One provider's lane ---------- */

type Login = ReturnType<typeof useCliLogin>;
type Setup = { model: string; effort: string };

/** The one button that fits the moment, and a line about it. */
function Start({ provider, effort, stage, login, running, blocked, pending, stopping, problem, onRun, onStop, buttonRef }: {
  provider: ProviderId;
  effort: string;
  stage: TestStage;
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
    ? [<Button onClick={onStop} disabled={stopping}><Square aria-hidden="true" />{stopping ? tr("Stopping…") : tr("Stop")}</Button>, tr("Writing a 350-word explanation")]
    : stage === "missing"
      ? [<Button onClick={() => recheck.mutate()} disabled={recheck.isPending} data-busy={recheck.isPending}><RotateCw aria-hidden="true" />{tr("Check again")}</Button>, `No ${label} CLI was found on this PC.`]
      : stage === "window"
        ? [<Button disabled data-busy="true"><RotateCw aria-hidden="true" />{tr("Waiting for sign-in")}</Button>, tr("Finish in the window that opened. Check the taskbar.")]
        : stage === "out"
          ? [<Button variant="ink" onClick={() => open.mutate(provider)} disabled={open.isPending || login.outdated}><LogIn aria-hidden="true" />{tr("Sign in to")} {label}</Button>,
              login.outdated ? tr("Restart the app in Settings first, then sign in here.")
                : clis?.[provider].unfinished ? tr("The window closed before you were signed in. Try again.")
                  : tr("Opens a small window and your browser")]
          : (stage === "unknown" || stage === "inactive" || stage === "unverified")
            ? [<Button onClick={() => recheck.mutate()} disabled={recheck.isPending}><RotateCw aria-hidden="true" />{tr("Check again")}</Button>,
                testBlockedNote(stage)]
          : [<Button variant="ink" onClick={onRun} disabled={blocked || pending || stage !== "in"} data-busy={pending}><Zap aria-hidden="true" />{tr("Run")} {label} {tr("test")}</Button>,
              stage === "checking" ? (chinese ? "正在检查登录状态…" : "Checking sign-in…") : blocked ? tr("One test at a time")
                : provider === "codex" && ["high", "xhigh", "max", "ultra", "persistent"].includes(effort) ? tr("Uses plan quota. Higher effort can extend the wait.")
                : `Uses a little of your ${label} plan`];
  return (
    <>
      <div className="g-source-button" ref={buttonRef}><Swap id={running ? "stop" : stage}>{button}</Swap></div>
      <p className="g-quiet" role={failed ? "alert" : undefined}><Swap id={failed ?? note}>{failed ?? note}</Swap>{stage === "missing" && !running && <> <Link className="g-link" data-press to={{ pathname: "/settings", search, hash: SETUP_HASH }}>{tr("How to install")}</Link></>}</p>
    </>
  );
}

function Options({ provider, setup, onChange, locked, models }: { models: ReturnType<typeof useTestModels>; provider: ProviderId; setup: Setup; onChange: (patch: Partial<Setup>) => void; locked: boolean }) {
  const { names, efforts, selectModel } = models;
  const { label } = PROVIDER_META[provider];
  return (
    <div className="g-source-options" inert={locked}>
      <Picker label={`${label} model`} value={setup.model} onChange={(model) => onChange(selectModel(model, setup.effort))} groups={[{ options: [{ value: "", label: tr("Default model") }, ...names] }]} />
      <Picker label={`${label} effort`} value={setup.effort} onChange={(effort) => onChange({ effort })} groups={[{ options: [{ value: "", label: tr("Default effort") }, ...efforts.map((x) => ({ value: x, label: x }))] }]} />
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
  const firstText = s.result?.answer_ttft_ms ?? s.answerTtftMs;
  const reasoningStart = s.result?.reasoning_started_ms ?? s.reasoningStartedMs;
  const result = s.result;
  const idle = s.phase === "cancelled" ? tr("Stopped before an answer arrived")
    : s.thinking ? tr("Reasoning before the answer")
    : s.phase === "starting" ? tr("Launching CLI")
    : s.phase === "waiting" ? tr("Waiting for first output")
    : tr("The answer appears here");
  return (
    <div ref={area} className="g-answer">
      <div>
        <h3>{silent ? tr("Not measured") : tr("Answer")}</h3>
        {!silent && !result && <p className="g-quiet">{tr("Shown while it streams, never saved")}</p>}
        {result?.stream_tps != null && result.answer_tokens != null && result.stream_ms != null && (
          <p className="num">{fmtInt(result.answer_tokens)} tokens ÷ {(result.stream_ms / 1000).toFixed(3)}s = {fmtTps(result.stream_tps)} tok/s</p>
        )}
        {result?.answer_words != null && result.answer_chunks != null && (
          <p className="g-quiet">{fmtInt(result.answer_words)} {tr("words ·")} {fmtInt(result.answer_chunks)} {tr("text chunks")}</p>
        )}
        {s.startupMs !== null && <p className="g-quiet">{tr("CLI startup")} {fmtMs(s.startupMs)}</p>}
        {reasoningStart != null && <p className="g-quiet">{tr("Reasoning started")} {latency(reasoningStart)}</p>}
        {firstText !== null && <p className="g-quiet">{tr("First text")} {latency(firstText)}</p>}
        {s.result?.total_ms != null && <p className="g-quiet">{tr("Full request")} {latency(s.result.total_ms)}</p>}
        {result && result.answer_tokens == null && <p className="g-quiet">{tr("The CLI did not separate answer and reasoning tokens.")}</p>}
      </div>
      <div className="min-w-0">
        {s.retryNote && !s.error && <p className="g-notice g-enter" role="status">{s.retryNote}. Streaming speed is measured on the attempt that completes; first-token time includes the retry.</p>}
        {s.error && <p className="g-problem g-enter" role="alert">{errorText(s.error.category, s.error.message)}</p>}
        {!silent && (
          <Scroller ref={box} className="g-answer-text" tabIndex={0} role="region" aria-label={tr("Streamed answer")}>
            {s.text ? <p>{s.text}{s.phase === "streaming" && <span className="g-caret" />}</p> : <Swap id={idle} className="g-quiet">{idle}</Swap>}
          </Scroller>
        )}
      </div>
    </div>
  );
}

const STATE = { inactive: "attention", unverified: "attention", in: "completed", out: "attention", window: "running", missing: "missing", checking: "unknown", unknown: "unknown" };

function Lane({ provider, login, fallback, live, running, blocked, elapsed, row, loading, setup, onSetup, start, cancel, onRun, onStop }: {
  provider: ProviderId;
  login: Login;
  /** The Codex check can finish while the combined request is still pending. */
  fallback: import("@/lib/types").CliLogin | undefined;
  /** The test run from this page, when this lane shows it. */
  live: LiveState | null;
  running: boolean;
  blocked: boolean;
  elapsed: number;
  row: SpeedTestRow | undefined;
  loading: boolean;
  setup: Setup;
  onSetup: (patch: Partial<Setup>) => void;
  start: ReturnType<typeof useSpeedTest>["start"];
  cancel: ReturnType<typeof useSpeedTest>["cancel"];
  onRun: () => void;
  onStop: () => void;
}) {
  const button = useRef<HTMLDivElement>(null);
  const { label, color } = PROVIDER_META[provider];
  const cli = login.clis?.[provider] ?? fallback;
  const models = useTestModels(provider, setup.model, setup.effort);
  const stopFailed = running && cancel.variables === live?.runId && cancel.isError;
  // The CLI can still call itself signed in after its session has expired; the failed test knows better.
  const expired = live?.error?.category === "claude_not_logged_in" && !login.open.isSuccess;
  const stage = expired ? "out" : login.error ? "unknown" : testStage(provider, cli);
  const result: SpeedResult | null = live ? live.result : row ?? null;
  const estimate = !result && live?.phase === "streaming" ? live.liveTps : null;
  const speed = result?.stream_tps ?? estimate;
  const reading: Reading = speed !== null ? { kind: "speed", value: speed }
    : running ? { kind: "wait", value: elapsed } : { kind: "none" };
  const phase = PHASES.find((p) => p.key === live?.phase)?.label ?? "Launching CLI";

  const model = live ? live.model ?? "CLI default" : row?.model;
  const effort = live ? live.effort : row?.effort;
  const note = live
    ? estimate !== null ? tr("Live estimate") : speed !== null ? tr("Measured just now") : running ? (live.thinking ? tr("Reasoning before the answer") : phase) : live.phase === "cancelled" ? tr("Stopped") : result ? tr("No reading") : tr("No result")
    : row ? `Measured ${fmtRelative(isoOf(row))}` : loading ? tr("Loading") : tr("No test yet");
  const spoken = reading.kind === "speed" ? `${fmtTps(reading.value)} tokens per second, ${estimate !== null ? "live estimate" : "measured"}` : reading.kind === "wait" ? tr("No speed yet") : tr("No reading");
  const failed = start.isError && start.variables?.provider === provider
    ? start.error instanceof ApiError ? start.error.message : tr("The test could not be started. Check that the backend is running.")
    : null;

  return (
    <section className="g-course" data-provider={provider} data-rest={blocked} aria-label={`${label} speed`}>
      <div className="g-course-row">
        <TokenStream rate={speed} color={color} waiting={running && speed === null} moving={!blocked} source={button} />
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
            effort={setup.effort}
            stage={stage}
            login={login}
            running={running}
            blocked={blocked || !!models.issue}
            pending={start.isPending}
            stopping={cancel.isPending}
            problem={stopFailed ? cancel.error.message || tr("Could not stop the test. Try again.") : running ? null : models.issue ?? failed}
            onRun={onRun}
            onStop={onStop}
            buttonRef={button}
          />
          <Options models={models} provider={provider} setup={setup} onChange={onSetup} locked={running || start.isPending} />
        </div>
        <Gate
          reading={reading}
          spoken={spoken}
          noteId={`${note}${model ?? ""}${effort ?? ""}`}
          note={<>{model && <span className="g-gate-model"><ModelId model={model} />{effort && <span className="g-quiet">{effort}</span>}</span>}<span className="g-quiet">{note}</span></>}
        >
          <GateFact label={tr("First output")} value={latency(result?.ttft_ms ?? live?.ttftMs ?? null)} pending={running && live?.ttftMs == null} />
          <GateFact label={tr("End-to-End")} value={fmtTps(result?.end_to_end_tps)} unit="tok/s" pending={running} trust={result && <Trust quality={result.end_to_end_tps !== null ? "Measured" : "Unavailable"} compact />} />
          {result && result.generation_tps === null && (result.reasoning_tokens ?? 0) > 0 && result.answer_ttft_ms === result.ttft_ms
            ? <GateFact label={tr("Reasoning")} value={fmtInt(result.reasoning_tokens)} unit="tokens" />
            : <GateFact label={tr("Generation")} value={fmtTps(result?.generation_tps)} unit="tok/s" pending={running} trust={result && <Trust quality={result.generation_quality} compact />} />}
          {running && !result
            ? <GateFact label={tr("Answer")} value={live?.estTokens ? `≈${fmtInt(live.estTokens)}` : "N/A"} unit="tokens" pending={!live?.estTokens} />
            : <GateFact label={tr("Output")} value={fmtInt(result?.output_tokens)} unit="tokens" />}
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
  if (!rows.length) return <Empty title={tr("No tests yet")}>{tr("Every test you run is added here, with its speed drawn as a length.")}</Empty>;
  return (
    <>
      <TableFrame label={tr("Speed tests")}>
        <table className="g-table is-tests">
          <thead><tr><th>{tr("When")}</th><th>{tr("Model")}</th><th>{tr("Streaming, tok/s")}</th><th className="is-num is-more">{tr("First output")}</th><th className="is-num is-most">{tr("End-to-End")}</th><th className="is-num is-most">{tr("Output")}</th></tr></thead>
          <tbody ref={body}>
            {list.map((r) => {
              const usable = r.status === "done" && r.stream_tps !== null;
              const name = <><Dot provider={r.provider} /><ModelId model={r.model} />{r.effort && <span className="g-test-effort">{r.effort}</span>}<span className="g-quiet">{r.profile === "quick" ? tr("Archived") : tr("Standard")}</span></>;
              return (
                <tr key={r.run_id} data-flip={r.run_id} data-shown={shown.has(r.run_id)}>
                  <td className="whitespace-nowrap">{fmtDateTime(isoOf(r), tz)}{r.trigger === "scheduled" && <CalendarClock className="ml-1.5 inline size-3.5" aria-label={tr("Scheduled")} />}</td>
                  <td>{usable && r.profile !== "quick"
                    ? <button type="button" className="g-row-open" data-press aria-pressed={shown.has(r.run_id)} aria-label={`Show ${PROVIDER_META[r.provider].label} test, ${fmtTps(r.stream_tps)} tokens per second, ${fmtDateTime(isoOf(r), tz)}`} disabled={locked} onClick={() => onPick(r)}>{name}</button>
                    : <span className="g-inline">{name}</span>}<span className="g-test-when">{fmtDateTime(isoOf(r), tz)}</span></td>
                  <td>{usable
                    ? <Length value={r.stream_tps as number} max={max} color={PROVIDER_META[r.provider].color}>{fmtTps(r.stream_tps)}</Length>
                    : <span className="g-state" data-state={r.error_category === "rate_limited" ? "attention" : r.status === "done" ? "unknown" : r.status} title={r.error_message ?? r.error_category ?? undefined}>{r.error_category === "rate_limited" ? "limit reached" : r.status === "done" ? "no reading" : r.status}</span>}</td>
                  <td className="is-num is-more">{latency(r.ttft_ms)}</td>
                  <td className="is-num is-most">{fmtTps(r.end_to_end_tps)}</td>
                  <td className="is-num is-most">{fmtTokens(r.output_tokens)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableFrame>
      {rows.length > SHORT_LIST && <div className="g-tests-more"><Button variant="quiet" aria-expanded={all} onClick={() => setAll(!all)}>{all ? tr("Show fewer") : `Show all ${rows.length} tests`}</Button></div>}
    </>
  );
}

function Schedule() {
  const providers = providersInScope(useAiMode());
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const save = useMutation({ mutationFn: api.updateSettings, onSuccess: () => void qc.invalidateQueries({ queryKey: ["settings"] }) });
  const v = settings.data?.values;
  if (!v) return null;
  return (
    <Section
      title={tr("Daily automatic test")}
      note={tr("Off by default. One Standard test per chosen provider each day while this app runs. Each uses a little of your plan.")}
      action={<Toggle label={tr("Daily speed test")} hideLabel checked={v.speedtest_daily_enabled} onCheckedChange={(c) => save.mutate({ speedtest_daily_enabled: c })} />}
    >
      <Collapse open={v.speedtest_daily_enabled}>
        <div className="g-schedule">
          <label className="g-field">
            <span>{tr("Time (")}{v.display_timezone})</span>
            <input type="time" value={v.speedtest_daily_time} onChange={(e) => { if (e.target.value) save.mutate({ speedtest_daily_time: e.target.value }); }} />
          </label>
          {providers.map((p) => (
            <Toggle key={p} label={<span className="g-inline"><Dot provider={p} />{PROVIDER_META[p].label}</span>} checked={v[`speedtest_daily_${p}`]} onCheckedChange={(c) => save.mutate({ [`speedtest_daily_${p}`]: c })} />
          ))}
        </div>
      </Collapse>
      {save.isError && <p role="alert" className="g-problem">{tr("The schedule could not be saved:")} {(save.error as Error).message}</p>}
    </Section>
  );
}

function Method({ prompt }: { prompt: string | undefined }) {
  const ai = useAiMode();
  return (
    <Section title={tr("How it is measured")} note={tr("Compare the same task, model and effort")}>
      <dl className="g-prose is-columns">
        <div><dt>{tr("First output")}</dt><dd>{tr("Time to the first nonempty text or reasoning chunk, including retries. CLI startup is separate. A reasoning start event signals activity. Only actual text starts the answer clock.")}</dd></div>
        {ai !== "claude" && <div><dt>{tr("Codex effort")}</dt><dd>{tr("Speed tests start on low to reduce waiting. Higher effort can add reasoning time before the first token. Default effort uses your CLI setting.")}</dd></div>}
        <div><dt>{tr("The large number")}</dt><dd>{tr("CLI output minus reasoning tokens, divided by the interval between the first and last text chunks. A chunk can contain several tokens. Missing counts or a very short stream give N/A.")}</dd></div>
        <div><dt>{tr("The stream")}</dt><dd>{tr("Marks illustrate the current rate. Once a test ends they replay the average, without reproducing individual arrival times.")}</dd></div>
        <div><dt>{tr("Generation")}</dt><dd>{tr("All output ÷ the observed generation time. When reasoning has no visible time window, you see its token count instead of an inflated speed.")}</dd></div>
        <div><dt>{tr("End-to-End")}</dt><dd>{tr("Output ÷ time from request to completion, waiting included")}</dd></div>
        <div><dt>{tr("While it runs")}</dt><dd>{tr("Live tok/s estimates one token per four characters over the last 1.5 seconds, starting after 300 ms. The final rate uses the token count reported by the CLI.")}</dd></div>
        {prompt && <div><dt>{tr("Prompt")}</dt><dd>“{prompt}”</dd></div>}
      </dl>
      <p className="g-quiet">{tr("Network distance and server load affect every number, so compare tests of the same model over time. The monitor saves only metrics.")}</p>
    </Section>
  );
}

/* ---------- Page ---------- */

export function SpeedView() {
  const providers = providersInScope(useAiMode());
  const tz = useTimezone();
  const { state: s, running, elapsed, runs, status, start, cancel } = useSpeedTest();
  const login = useCliLogin({ preflight: true, enabled: !running });
  const rows = useMemo(() => runs.data?.items.filter((r) => providers.includes(r.provider)) ?? [], [runs.data, providers]);
  const past = useMemo(() => rows.filter((r) => r.status === "done" && r.stream_tps !== null && r.profile !== "quick"), [rows]);

  const [setup, setSetup] = useState<Record<ProviderId, Setup>>({ codex: { model: "", effort: "low" }, claude: { model: "", effort: "" } });
  // What each lane shows: the test run from this page, one past test, or (null) the latest one.
  const [view, setView] = useState<Record<ProviderId, string | null>>({ codex: null, claude: null });
  const lanes = useRef<HTMLDivElement>(null);

  const lane = (p: ProviderId) => {
    const live = (running || view[p] === null || view[p] === LIVE) && s.provider === p ? s : null;
    const row = live ? undefined : past.find((r) => r.run_id === view[p]) ?? past.find((r) => r.provider === p);
    return { live, row };
  };
  const shown = { codex: lane("codex"), claude: lane("claude") };
  const marked = new Set(providers.flatMap((p) => shown[p].row?.run_id ?? shown[p].live?.runId ?? []));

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
      <PageHead title={tr("Speed Test")}>
        {tr("Standard · Write a 350-word explanation of TCP congestion control. The clock starts when the request is sent.")}
      </PageHead>
      <div className="g-race" ref={lanes}>
        {providers.map((p) => {
          const early = p === "codex" && status.isFetchedAfterMount && !status.isError && !login.error
            ? status.data?.codex_login : undefined;
          return (
            <Lane
              key={p}
              provider={p}
              login={login}
              fallback={early}
              live={shown[p].live}
              running={running && s.provider === p}
              blocked={running && s.provider !== p}
              elapsed={elapsed}
              row={shown[p].row}
              loading={runs.isLoading}
              setup={setup[p]}
              onSetup={(patch) => setSetup((c) => ({ ...c, [p]: { ...c[p], ...patch } }))}
              start={start}
              cancel={cancel}
              onRun={() => run(p)}
              onStop={() => cancel.mutate(s.runId as string)}
            />
          );
        })}
      </div>
      <Section title={tr("Every test")} note={tr("Newest first. Choose one to send it through its lane again.")} flush>
        <Tests rows={rows} tz={tz} shown={marked} locked={running} onPick={pick} />
      </Section>
      <Schedule />
      <Method prompt={status.data?.prompt} />
    </>
  );
}
