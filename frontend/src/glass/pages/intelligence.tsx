import { useQuery } from "@tanstack/react-query";
import { Brain, Check, ChevronDown, CircleCheck, Hourglass, LogIn, Minus, RotateCw, Square, TrendingDown, TriangleAlert, X } from "lucide-react";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { PROVIDER_META } from "@/components/common";
import { useTimezone } from "@/hooks/useTimezone";
import { api } from "@/lib/api";
import { loginStage, SETUP_HASH, useCliLogin } from "@/lib/cli-login";
import type { GlobalFilters } from "@/lib/filters";
import { fmtDateTime, fmtDuration, fmtInt, fmtPct } from "@/lib/format";
import { chance, change, isOutdated, rowKey, runError, useIntelligence, verdict, type Verdict } from "@/lib/intelligence";
import { EFFORTS } from "@/lib/speedtest";
import type { IntelligenceOutcome, IntelligenceRow, IntelligenceStatus, ProviderId } from "@/lib/types";
import { useFlip } from "../motion";
import { Button, Collapse, Dot, Empty, Fact, Loading, ModelId, Picker, Problem, Roll, Section, Segmented, Swap, Tube } from "../ui";

const PROVIDERS = ["codex", "claude"] as const;
const PROVIDER_OPTIONS = PROVIDERS.map((p) => ({ value: p, label: PROVIDER_META[p].label, dot: p }));

const score = (v: number | null) => fmtPct(v, 0);

/* ---------- Run a test ---------- */

const OUTCOME: Record<IntelligenceOutcome, { label: string; icon: ReactNode }> = {
  correct: { label: "correct", icon: <Check aria-hidden="true" /> },
  wrong: { label: "wrong", icon: <X aria-hidden="true" /> },
  no_answer: { label: "no answer given", icon: <X aria-hidden="true" /> },
  error: { label: "no reply, not graded", icon: <Minus aria-hidden="true" /> },
  tool_used: { label: "used a tool, not graded", icon: <Minus aria-hidden="true" /> },
};

/** One drop per question, filled as the replies are graded. */
function Progress({ status }: { status: IntelligenceStatus }) {
  const { run, questions, running } = status;
  if (!run || (!running && !run.answers.length)) return null;
  const outcomes = new Map(run.answers.map((a) => [a.question_id, a.outcome]));
  const at = running ? questions.find((q) => !outcomes.has(q.id)) : undefined;
  const correct = run.answers.filter((a) => a.outcome === "correct").length;
  const graded = run.answers.filter((a) => a.outcome === "correct" || a.outcome === "wrong" || a.outcome === "no_answer").length;
  return (
    <div className="g-quiz">
      <ol aria-label="Questions of this run">
        {questions.map((q, i) => {
          const outcome = outcomes.get(q.id);
          const text = `${i + 1}. ${q.title}: ${outcome ? OUTCOME[outcome].label : q === at ? "waiting for the reply" : running ? "not asked yet" : "not asked"}`;
          return (
            <li key={q.id} data-outcome={outcome ?? (q === at ? "asking" : "open")} title={text}>
              <span className="sr-only">{text}</span>
              {outcome && OUTCOME[outcome].icon}
            </li>
          );
        })}
      </ol>
      <p role="status">
        <strong>{correct} of {graded} correct</strong>
        {at && <span className="g-quiet">Question {run.answers.length + 1} of {questions.length}: {at.title}</span>}
        {run.model && <span className="g-quiet"><ModelId model={run.model} />{run.effort && ` ${run.effort}`}</span>}
      </p>
    </div>
  );
}

function RunPanel({ filter, state }: { filter: GlobalFilters["provider"]; state: ReturnType<typeof useIntelligence> }) {
  const { status, running, start, stop } = state;
  const login = useCliLogin();
  const { search } = useLocation();
  const [chosen, setChosen] = useState<ProviderId>("codex");
  const [setup, setSetup] = useState({ codex: { model: "", effort: "" }, claude: { model: "", effort: "" } });
  const run = status.data?.run ?? null;
  const provider = running && run ? run.provider : filter === "all" ? chosen : filter;
  const { label } = PROVIDER_META[provider];
  const { model, effort } = setup[provider];
  const patchSetup = (patch: Partial<typeof setup.codex>) => setSetup((s) => ({ ...s, [provider]: { ...s[provider], ...patch } }));
  const models = useQuery({ queryKey: ["models", provider, null], queryFn: () => api.models({ provider }) });
  const names = (models.data?.items ?? []).flatMap((m) => (m.model && !m.model.startsWith("<") ? [{ value: m.model, label: m.model }] : []));

  const failed = start.isError ? (start.error as Error).message : login.open.isError ? (login.open.error as Error).message : null;
  const ended = !running && run?.provider === provider ? run : null;
  const problem = failed ?? (ended?.status !== "cancelled" && ended ? runError(ended.error_category, ended.error_message) : null);
  // The CLI can still call itself signed in after its session has expired; the failed run knows better.
  const expired = ended?.error_category === "claude_not_logged_in" && !login.open.isSuccess;
  const stage = expired ? "out" : loginStage(login.clis?.[provider]);
  const total = status.data?.questions.length ?? 12;

  const [button, note] = running
    ? [<Button onClick={() => run && stop.mutate(run.run_id)} disabled={stop.isPending || stop.isSuccess}><Square aria-hidden="true" />{stop.isPending || stop.isSuccess ? "Stopping…" : "Stop"}</Button>, "You can leave this page. The test continues in the background."]
    : stage === "missing"
      ? [<Button onClick={() => login.recheck.mutate()} disabled={login.recheck.isPending} data-busy={login.recheck.isPending}><RotateCw aria-hidden="true" />Check again</Button>, `No ${label} CLI was found on this PC.`]
      : stage === "window"
        ? [<Button disabled data-busy="true"><RotateCw aria-hidden="true" />Waiting for sign-in</Button>, "Finish in the window that opened. Check the taskbar."]
        : stage === "out"
          ? [<Button variant="ink" onClick={() => login.open.mutate(provider)} disabled={login.open.isPending}><LogIn aria-hidden="true" />Sign in to {label}</Button>, "Opens a small window and your browser"]
          : [<Button variant="ink" onClick={() => { stop.reset(); login.open.reset(); start.mutate({ provider, model: model || null, effort: effort || null }); }} disabled={start.isPending || stage === "checking" || !status.data} data-busy={start.isPending}><Brain aria-hidden="true" />Test {label}</Button>,
              `${total} questions, one request each. Takes a few minutes and uses more of your ${label} plan than a Speed Test.`];

  return (
    <Section title="Test a model" note="The same questions every time, without tools or your own instructions, so runs can be compared">
      <div className="g-quiz-setup">
        <Swap id={running ? "stop" : stage}>{button}</Swap>
        {filter === "all" && <Segmented label="Provider to test" value={provider} onChange={setChosen} options={PROVIDER_OPTIONS} disabled={running} />}
        <div className="g-quiz-options" inert={running}>
          <Picker label={`${label} model to test`} value={model} onChange={(v) => patchSetup({ model: v })} groups={[{ options: [{ value: "", label: "Default model" }, ...names] }]} />
          <Picker label={`${label} effort to test`} value={effort} onChange={(v) => patchSetup({ effort: v })} groups={[{ options: [{ value: "", label: "Default effort" }, ...EFFORTS[provider].map((x) => ({ value: x, label: x }))] }]} />
        </div>
      </div>
      <p className="g-quiet">
        {ended?.status === "cancelled" ? runError("cancelled", null) : note}
        {stage === "missing" && !running && <> <Link className="g-link" to={{ pathname: "/settings", search, hash: SETUP_HASH }}>How to install</Link></>}
      </p>
      {status.data && (running || ended) && <Progress status={status.data} />}
      {problem && <p className="g-problem g-enter" role="alert">{problem}</p>}
    </Section>
  );
}

/* ---------- Ranking ---------- */

const ICON: Record<Verdict["tone"], ReactNode> = {
  good: <CircleCheck aria-hidden="true" />,
  warn: <TriangleAlert aria-hidden="true" />,
  bad: <TrendingDown aria-hidden="true" />,
  wait: <Hourglass aria-hidden="true" />,
};

function ScoreBar({ r }: { r: IntelligenceRow }) {
  if (r.score === null || r.interval === null) return <span className="g-quiet">No graded answer</span>;
  const at = (v: number) => `${v * 100}%`;
  return (
    <span
      className="g-score"
      role="img"
      aria-label={`${score(r.score)} correct, 95% range ${score(r.interval[0])} to ${score(r.interval[1])}`}
      style={{ "--score": at(r.score), "--low": at(r.interval[0]), "--high": at(r.interval[1]), "--c": PROVIDER_META[r.provider].color } as CSSProperties}
    >
      <span className="g-score-fill" />
      <span className="g-score-range" />
    </span>
  );
}

function Compared({ label, now, before, format }: { label: string; now: number | null; before: number | null; format: (v: number | null) => string }) {
  if (now === null) return null;
  const difference = change(now, before);
  return <Fact label={label}>{format(now)}{before !== null && <span className="g-quiet"> before {format(before)}{difference && `, ${difference}`}</span>}</Fact>;
}

function Details({ r, tz }: { r: IntelligenceRow; tz: string }) {
  const c = r.check;
  const color = PROVIDER_META[r.provider].color;
  const others = Array.from(new Set(r.history.flatMap((h) => h.other_models)));
  return (
    <div className="g-iq-details">
      {others.length > 0 && (
        <p className="g-notice">The provider answered with {others.join(", ")} instead of the model that was asked for in {fmtInt(r.history.filter((h) => h.other_models.length).length)} of these runs.</p>
      )}
      <dl className="g-facts">
        <Fact label="Correct">{fmtInt(r.correct)} of {fmtInt(r.graded)}{r.ungraded > 0 && <span className="g-quiet"> {fmtInt(r.ungraded)} not graded</span>}</Fact>
        {r.interval && <Fact label="95% range">{score(r.interval[0])} to {score(r.interval[1])}</Fact>}
        {c.recent_score !== null && <Fact label={c.recent_runs > 1 ? `Latest ${c.recent_runs} runs` : "Latest run"}>{score(c.recent_score)}<span className="g-quiet"> before {score(c.baseline_score)}</span></Fact>}
        {c.p_value !== null && <Fact label="Chance without a change">{chance(c.p_value)}</Fact>}
        {c.p_value !== null && <Fact label="Alert at or below">{c.alert_score === null ? "Needs more runs" : score(c.alert_score)}</Fact>}
        <Compared label="Reasoning per question" now={c.recent_reasoning_tokens} before={c.baseline_reasoning_tokens} format={(v) => `${fmtInt(v === null ? null : Math.round(v))} tokens`} />
        <Compared label="Time per question" now={c.recent_duration_ms} before={c.baseline_duration_ms} format={(v) => fmtDuration(v === null ? null : v / 1000)} />
      </dl>
      <div className="g-iq-columns">
        <section aria-label="Skills">
          <h3>Skills</h3>
          <ul className="g-iq-skills">
            {r.categories.map((k) => (
              <li key={k.category}>
                <span>{k.category}</span>
                <Tube value={k.graded ? (k.correct / k.graded) * 100 : null} color={color} label={k.graded ? `${k.category}: ${k.correct} of ${k.graded} correct` : `${k.category}: not graded`} />
                <span className="num">{k.graded ? `${k.correct}/${k.graded}` : "N/A"}</span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-label="Questions">
          <h3>Questions, latest and earlier</h3>
          <ul className="g-iq-questions">
            {r.questions.map((q) => {
              const { correct, graded } = q.recent;
              const state = !graded ? "open" : correct === graded ? "correct" : correct ? "mixed" : "wrong";
              const lost = state !== "correct" && graded > 0 && q.earlier.graded > 0 && q.earlier.correct === q.earlier.graded;
              return (
                <li key={q.id} data-lost={lost}>
                  <span className="g-iq-mark" data-outcome={state} role="img" aria-label={!graded ? "not graded" : graded > 1 ? `${correct} of ${graded} correct` : state}>
                    {state === "correct" ? <Check aria-hidden="true" /> : state === "open" || state === "mixed" ? <Minus aria-hidden="true" /> : <X aria-hidden="true" />}
                  </span>
                  <span>{q.title}</span>
                  <span className="g-quiet num">{q.earlier.graded ? `earlier ${q.earlier.correct}/${q.earlier.graded}` : "first time"}</span>
                </li>
              );
            })}
          </ul>
        </section>
        <section aria-label="Runs">
          <h3>Runs</h3>
          <ul className="g-iq-runs">
            {r.history.slice(-8).reverse().map((h) => (
              <li key={h.run_id}>
                <span>{fmtDateTime(new Date(h.started_at * 1000).toISOString(), tz)}</span>
                <strong className="num">{h.correct}/{h.graded}</strong>
                <span className="g-quiet">{fmtDuration(h.duration_s)}{h.client_version && `, CLI ${h.client_version}`}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

function RankRow({ r, tz, open, onToggle }: { r: IntelligenceRow; tz: string; open: boolean; onToggle: () => void }) {
  const details = useId();
  const v = verdict(r.check);
  return (
    <li data-flip={rowKey(r)} data-open={open} className="g-speed">
      <button type="button" className="g-speed-row is-iq" aria-expanded={open} aria-controls={details} onClick={onToggle} data-press data-lit>
        <span className="g-iq-rank"><span className="sr-only">Rank </span>{r.rank ?? "–"}</span>
        <span className="g-speed-name">
          <span className="g-inline"><Dot provider={r.provider} /><ModelId model={r.model} /></span>
          <span className="text-muted-foreground">{r.effort ?? "default"} effort, {fmtInt(r.runs)} {r.runs === 1 ? "run" : "runs"}</span>
        </span>
        <ScoreBar r={r} />
        <span className="g-speed-value"><Roll text={score(r.score)} /></span>
        <span className="g-iq-verdict" data-tone={v.tone}>
          {ICON[v.tone]}
          <span><strong>{v.label}</strong><span className="g-quiet">{v.note}</span></span>
        </span>
        <ChevronDown className="g-chevron" aria-hidden="true" />
      </button>
      <Collapse open={open} id={details}><Details r={r} tz={tz} /></Collapse>
    </li>
  );
}

function Ranking({ rows, minBaseline, filtered }: { rows: IntelligenceRow[]; minBaseline: number; filtered: boolean }) {
  const tz = useTimezone();
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useFlip(list, rows);
  const toggle = (key: string) => setOpen((cur) => {
    const next = new Set(cur);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  return (
    <Section title="Intelligence ranking" note="Share of correct answers. Every model is also compared with its own earlier runs." flush>
      {rows.length === 0 ? (
        <Empty title={filtered ? "No test in this range and filter" : "No test yet"}>
          Run a test to put a model on the list. After {minBaseline + 1} runs of the same model and effort, each new run is checked for a drop.
        </Empty>
      ) : (
        <>
          <ul ref={list} className="g-speeds" aria-label="Intelligence ranking">
            {rows.map((r) => <RankRow key={rowKey(r)} r={r} tz={tz} open={open.has(rowKey(r))} onToggle={() => toggle(rowKey(r))} />)}
          </ul>
          <p className="g-scale">Scale 0 to 100%. The line is the 95% range: when two of them overlap, the order of those models is not certain.</p>
        </>
      )}
    </Section>
  );
}

export const INTELLIGENCE_GUIDE: { title: string; text: string }[] = [
  { title: "Score", text: "Correct answers ÷ graded answers. A program checks each short answer; no model judges another one." },
  { title: "Drop check", text: "The newest runs (all within 24 hours) against the earlier runs of the same model and effort, question by question. A question it always failed does not count against it." },
  { title: "Possible or likely", text: "Possible: a result this low has under 5% chance without a change. Likely: under 1%. One bad run can be luck, so repeat it." },
  { title: "Build a baseline", text: "Test the models you rely on a few times on different days while they work well. More runs make smaller drops visible." },
  { title: "Less reasoning", text: "Open a row to see the reasoning per question. A clear fall there often explains a lower score, but it is a hint, not proof." },
  { title: "Limits", text: "Twelve puzzles in calculation, counting, logic, code and planning. They notice a change in one model; they do not measure everything a model can do." },
];

export function IntelligenceView({ filters, start, end }: { filters: GlobalFilters; start?: string; end?: string }) {
  const state = useIntelligence({ provider: filters.provider, model: filters.model, start, end });
  const { board, status } = state;
  if (isOutdated(board.error) || isOutdated(status.error)) {
    return (
      <Section>
        <Empty title="Restart the backend to use the Intelligence Test">
          This page is newer than the backend that is still running. Open the status menu at the top right and choose Restart backend.
        </Empty>
      </Section>
    );
  }
  return (
    <>
      <RunPanel filter={filters.provider} state={state} />
      {board.isLoading && <Loading />}
      {board.isError && <Problem error={board.error} />}
      {board.data && <Ranking rows={board.data.rows} minBaseline={board.data.min_baseline_runs} filtered={start !== undefined || filters.provider !== "all" || filters.model !== null} />}
    </>
  );
}
