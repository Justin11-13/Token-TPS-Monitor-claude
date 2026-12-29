import { counts, modes, purpose } from "@/lib/question-sets";
import { chinese, tr } from "@/lib/language";
import { BookOpen, Brain, Check, ChevronDown, CircleCheck, Hourglass, LogIn, Minus, RotateCw, Square, TrendingDown, TriangleAlert, X } from "lucide-react";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { PROVIDER_META } from "@/components/common";
import { useTestModels } from "@/hooks/useTestModels";
import { useTimezone } from "@/hooks/useTimezone";
import { testBlockedNote, testStage, SETUP_HASH, useCliLogin } from "@/lib/cli-login";
import { useFilters, type GlobalFilters } from "@/lib/filters";
import { fmtDateTime, fmtDuration, fmtInt, fmtPct } from "@/lib/format";
import { chance, change, isOutdated, rowKey, runError, useIntelligence, verdict, type Verdict } from "@/lib/intelligence";
import type { IntelligenceOutcome, IntelligenceRow, IntelligenceStatus, ProviderId, QuizSuite } from "@/lib/types";
import { useFlip } from "../motion";
import { QuizScene } from "../quiz-scene";
import { Button, Collapse, Dot, Empty, Fact, Loading, ModelId, PageHead, Picker, Problem, Roll, Section, Segmented, Swap, Tube } from "../ui";

const PROVIDERS = ["codex", "claude"] as const;
const PROVIDER_OPTIONS = PROVIDERS.map((p) => ({ value: p, label: PROVIDER_META[p].label, dot: p }));

const score = (v: number | null) => fmtPct(v, 2).replace(/\.00%$/, "%");

/* ---------- Run a test ---------- */

const OUTCOME: Record<IntelligenceOutcome, { label: string; icon: ReactNode }> = {
  correct: { label: tr("correct"), icon: <Check aria-hidden="true" /> },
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
  const active = new Set(running ? run.activities?.map(a => a.question_id) ??
    [run.activity?.question_id ?? questions.find(q => !outcomes.has(q.id))?.id] : []);
  const correct = run.answers.filter((a) => a.outcome === "correct").length;
  const graded = run.answers.filter((a) => a.outcome === "correct" || a.outcome === "wrong" || a.outcome === "no_answer").length;
  return (
    <div className="g-quiz" data-count={questions.length}>
      <ol aria-label={tr("Questions of this run")}>
        {questions.map((q, i) => {
          const outcome = outcomes.get(q.id);
          const text = `${i + 1}. ${q.title}: ${outcome ? OUTCOME[outcome].label : active.has(q.id) ? "waiting for the reply" : running ? "not asked yet" : "not asked"}`;
          return (
            <li key={q.id} data-outcome={outcome ?? (active.has(q.id) ? "asking" : "open")} title={text}>
              <span className="sr-only">{text}</span>
              {outcome && OUTCOME[outcome].icon}
            </li>
          );
        })}
      </ol>
      <p role="status">
        <strong>{correct} of {graded} {tr("correct")}</strong>
        {running && <span className="g-quiet">{run.answers.length} of {questions.length} {tr("complete ·")} {active.size} {tr("in progress")}</span>}
        {run.model && <span className="g-quiet"><ModelId model={run.model} />{run.effort && ` ${run.effort}`}</span>}
      </p>
    </div>
  );
}

function RunPanel({ filter, state }: { filter: GlobalFilters["provider"]; state: ReturnType<typeof useIntelligence> }) {
  const { status, running, start, stop } = state;
  const login = useCliLogin({ preflight: true, enabled: !running });
  const { search } = useLocation();
  const [chosen, setChosen] = useState<ProviderId>("codex");
  const [setup, setSetup] = useState({ codex: { model: "", effort: "" }, claude: { model: "", effort: "" } });
  const run = status.data?.run ?? null;
  const provider = running && run ? run.provider : filter === "all" ? chosen : filter;
  const { label } = PROVIDER_META[provider];
  const { model, effort } = setup[provider];
  const patchSetup = (patch: Partial<typeof setup.codex>) => setSetup((s) => ({ ...s, [provider]: { ...s[provider], ...patch } }));
  const { names, efforts, selectModel, issue } = useTestModels(provider, model, effort);

  const failed = start.isError ? (start.error as Error).message : login.open.isError ? (login.open.error as Error).message : null;
  const ended = !running && run?.provider === provider ? run : null;
  const stopping = running && stop.variables === run?.run_id && (stop.isPending || (stop.isSuccess && stop.data.cancelled));
  const stopFailed = stop.isError && stop.variables === run?.run_id;
  const lastError = ended && ended.status !== "cancelled" ? runError(ended.error_category, ended.error_message) : null;
  const problem = running ? (stopFailed ? tr("Could not stop the test. Try again.") : null) : issue ?? failed ?? lastError;
  // The CLI can still call itself signed in after its session has expired; the failed run knows better.
  const expired = ended?.error_category === "claude_not_logged_in" && !login.open.isSuccess;
  const stage = expired ? "out" : login.error ? "unknown" : testStage(provider, login.clis?.[provider]);
  const total = status.data?.questions.length ?? counts[state.suite];

  const [button, note] = running
    ? [<Button onClick={() => run && stop.mutate(run.run_id)} disabled={stopping}><Square aria-hidden="true" />{stopping ? tr("Stopping…") : tr("Stop")}</Button>, tr("You can switch pages. Closing the last window stops the test.")]
    : stage === "missing"
      ? [<Button onClick={() => login.recheck.mutate()} disabled={login.recheck.isPending} data-busy={login.recheck.isPending}><RotateCw aria-hidden="true" />{tr("Check again")}</Button>, `No ${label} CLI was found on this PC.`]
      : stage === "window"
        ? [<Button disabled data-busy="true"><RotateCw aria-hidden="true" />{tr("Waiting for sign-in")}</Button>, tr("Finish in the window that opened. Check the taskbar.")]
        : stage === "out"
          ? [<Button variant="ink" onClick={() => login.open.mutate(provider)} disabled={login.open.isPending}><LogIn aria-hidden="true" />{tr("Sign in to")} {label}</Button>, tr("Opens a small window and your browser")]
          : stage === "unknown" || stage === "inactive" || stage === "unverified"
            ? [<Button onClick={() => login.recheck.mutate()} disabled={login.recheck.isPending}><RotateCw aria-hidden="true" />{tr("Check again")}</Button>, testBlockedNote(stage)]
          : [<Button variant="ink" onClick={() => { stop.reset(); login.open.reset(); start.mutate({ provider, model: model || null, effort: effort || null }); }} disabled={!!issue || start.isPending || stage !== "in" || !status.data} data-busy={start.isPending}><Brain aria-hidden="true" />{tr("Test")} {label}</Button>,
              chinese ? `共 ${total} 题，每题一次请求。${provider === "codex" ? "最多同时处理两题。" : ""}将使用 ${label} 额度。` :
              `${total} questions, one request each. ${provider === "codex" ? "" + tr("Up to two at a time.") + " " : ""}Uses more of your ${label} plan than a Speed Test.`];

  return (
    <Section title={tr("Test a model")} note={tr("Models can use available tools and explain their answers. Only the final answer is graded.")}>
      <div className="g-quiz-setup">
        <Swap id={running ? "stop" : stage}>{button}</Swap>
        {filter === "all" && <Segmented label={tr("Provider to test")} value={provider} onChange={setChosen} options={PROVIDER_OPTIONS} disabled={running || start.isPending} />}
        <div className="g-quiz-options" inert={running || start.isPending}>
          <Picker label={`${label} model to test`} value={model} onChange={(v) => patchSetup(selectModel(v, effort))} groups={[{ options: [{ value: "", label: tr("Default model") }, ...names] }]} />
          <Picker label={`${label} effort to test`} value={effort} onChange={(v) => patchSetup({ effort: v })} groups={[{ options: [{ value: "", label: tr("Default effort") }, ...efforts.map((x) => ({ value: x, label: x }))] }]} />
        </div>
      </div>
      <p className="g-quiet">
        {ended?.status === "cancelled" ? runError("cancelled", null) : note}
        {stage === "missing" && !running && <> <Link className="g-link" to={{ pathname: "/settings", search, hash: SETUP_HASH }}>{tr("How to install")}</Link></>}
      </p>
      {status.data && <QuizScene key={running ? run?.run_id : provider} status={status.data} provider={provider} stopping={stopping} />}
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
  if (r.score === null || r.interval === null) return <span className="g-quiet">{tr("No graded answer")}</span>;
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
        <Fact label={tr("Correct")}>{fmtInt(r.correct)} of {fmtInt(r.graded)}{r.ungraded > 0 && <span className="g-quiet"> {fmtInt(r.ungraded)} {tr("not graded")}</span>}</Fact>
        {r.interval && <Fact label={tr("95% range")}>{score(r.interval[0])} to {score(r.interval[1])}</Fact>}
        {c.recent_score !== null && <Fact label={c.recent_runs > 1 ? `Latest ${c.recent_runs} runs` : tr("Latest run")}>{score(c.recent_score)}<span className="g-quiet"> before {score(c.baseline_score)}</span></Fact>}
        {c.p_value !== null && <Fact label={tr("Chance without a change")}>{chance(c.p_value)}</Fact>}
        {c.p_value !== null && <Fact label={tr("Alert at or below")}>{c.alert_score === null ? tr("Needs more runs") : score(c.alert_score)}</Fact>}
        <Compared label={tr("Reasoning per question")} now={c.recent_reasoning_tokens} before={c.baseline_reasoning_tokens} format={(v) => `${fmtInt(v === null ? null : Math.round(v))} tokens`} />
        <Compared label={tr("Time per question")} now={c.recent_duration_ms} before={c.baseline_duration_ms} format={(v) => fmtDuration(v === null ? null : v / 1000)} />
      </dl>
      <div className="g-iq-columns">
        <section aria-label={tr("Skills")}>
          <h3>{tr("Skills")}</h3>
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
        <section aria-label={tr("Questions")}>
          <h3>{tr("Questions, latest and earlier")}</h3>
          <ul className="g-iq-questions">
            {r.questions.map((q) => {
              const { correct, graded } = q.recent;
              const state = !graded ? "open" : correct === graded ? "correct" : correct ? "mixed" : "wrong";
              const lost = state !== "correct" && graded > 0 && q.earlier.graded > 0 && q.earlier.correct === q.earlier.graded;
              return (
                <li key={q.id} data-lost={lost}>
                  <span className="g-iq-mark" data-outcome={state} role="img" aria-label={!graded ? tr("not graded") : graded > 1 ? `${correct} of ${graded} correct` : state}>
                    {state === "correct" ? <Check aria-hidden="true" /> : state === "open" || state === "mixed" ? <Minus aria-hidden="true" /> : <X aria-hidden="true" />}
                  </span>
                  <span>{q.title}</span>
                  <span className="g-quiet num">{q.earlier.graded ? `earlier ${q.earlier.correct}/${q.earlier.graded}` : "first time"}</span>
                </li>
              );
            })}
          </ul>
        </section>
        <section aria-label={tr("Runs")}>
          <h3>{tr("Runs")}</h3>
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
        <span className="g-iq-rank"><span className="sr-only">{tr("Rank")} </span>{r.rank ?? "–"}</span>
        <span className="g-speed-name">
          <span className="g-inline"><Dot provider={r.provider} /><ModelId model={r.model} /></span>
          <span className="text-muted-foreground">{chinese ? `推理强度 ${r.effort ?? "默认"} · ${fmtInt(r.runs)} 次测试` : `${r.effort ?? "default"} effort, ${fmtInt(r.runs)} ${r.runs === 1 ? "run" : "runs"}`}</span>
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
    <Section title={tr("Intelligence ranking")} note={tr("Share of correct answers. Every model is also compared with its own earlier runs.")} flush>
      {rows.length === 0 ? (
        <Empty title={filtered ? tr("No test in this range and filter") : tr("No test yet")}>
          {chinese ? `完成一次测试后，模型就会出现在这里。同一模型和推理强度累计测试 ${minBaseline + 1} 次后，系统会检查成绩是否下降。` : `Run a test to put a model on the list. After ${minBaseline + 1} runs of the same model and effort, each new run is checked for a drop.`}
        </Empty>
      ) : (
        <>
          <ul ref={list} className="g-speeds" aria-label={tr("Intelligence ranking")}>
            {rows.map((r) => <RankRow key={rowKey(r)} r={r} tz={tz} open={open.has(rowKey(r))} onToggle={() => toggle(rowKey(r))} />)}
          </ul>
          <p className="g-scale">{tr("Scale 0 to 100%. The line is the 95% range: when two of them overlap, the order of those models is not certain.")}</p>
        </>
      )}
    </Section>
  );
}

export const INTELLIGENCE_GUIDE: { title: string; text: string }[] = [
  { title: tr("Score"), text: tr("Correct answers ÷ graded answers. A program checks each short answer; no model judges another one.") },
  { title: tr("Drop check"), text: tr("The newest runs (all within 24 hours) against the earlier runs of the same model and effort, question by question. A question it always failed does not count against it.") },
  { title: tr("Possible or likely"), text: tr("Possible: a result this low has under 5% chance without a change. Likely: under 1%. One bad run can be luck, so repeat it.") },
  { title: tr("Build a baseline"), text: tr("Test the models you rely on a few times on different days while they work well. More runs make smaller drops visible.") },
  { title: tr("Less reasoning"), text: tr("Open a row to see the reasoning per question. A clear fall there often explains a lower score, but it is a hint, not proof.") },
  { title: tr("Limits"), text: chinese ? "每档独立排名。每题占比按全部题目均可计分计算。知识题按短答案匹配，同义答案可能被判错。" : "Rankings are separate. Weights assume every item is graded. Short-answer matching may miss synonyms." },
];

export function IntelligenceView({ filters, start, end }: { filters: GlobalFilters; start?: string; end?: string }) {
  const state = useIntelligence({ provider: filters.provider, model: filters.model, start, end });
  const { board, status, suite } = state;
  const count = counts[suite];
  const share = (100 / count).toFixed(2) + "%";
  if (isOutdated(board.error) || isOutdated(status.error)) {
    return (
      <Section>
        <Empty title={tr("Restart the backend to use the Intelligence Test")}>
          {tr("This page is newer than the backend that is still running. Open the status menu at the top right and choose Restart backend.")}
        </Empty>
      </Section>
    );
  }
  return (
    <>
      <div className="quiz-selector">
        <Segmented<QuizSuite> label={chinese ? "题库" : "Question set"} value={state.suite}
          onChange={state.setSuite} disabled={state.running || state.start.isPending}
          options={modes} />
        <p className="g-quiet">
          <strong>{purpose[suite]}</strong> · {chinese ? "每题约 " + share : share + " per question"}<br />
          {suite === "full"
            ? (chinese ? "300 道知识题，需 300 次请求 · " : "300 knowledge questions, 300 requests · ")
            : count / 2 + (chinese ? " 道推理题 + " : " reasoning + ") + count / 2 + (chinese ? " 道知识题 · " : " knowledge · ")}
          <a className="g-link" href="https://huggingface.co/datasets/ArtificialAnalysis/AA-Omniscience-Public-v1.1" target="_blank" rel="noreferrer">AA-Omniscience v1.1</a>
          {chinese ? "（本地评分）" : " (local scoring)"}
        </p>
      </div>
      <RunPanel filter={filters.provider} state={state} />
      {board.isLoading && <Loading />}
      {board.isError && <Problem error={board.error} />}
      {board.data && <Ranking rows={board.data.rows} minBaseline={board.data.min_baseline_runs} filtered={start !== undefined || filters.provider !== "all" || filters.model !== null} />}
    </>
  );
}

export function IntelligencePage() {
  const { filters } = useFilters();
  const [guide, setGuide] = useState(false);
  const id = useId();
  return (
    <>
      <div>
        <PageHead title={tr("Intelligence Test")} actions={
          <Button aria-expanded={guide} aria-controls={id} onClick={() => setGuide(!guide)}>
            <BookOpen aria-hidden="true" />{tr("How to read")}
          </Button>
        } />
        <Collapse open={guide} id={id}>
          <dl className="g-guide">{INTELLIGENCE_GUIDE.map(g => <div key={g.title}><dt>{g.title}</dt><dd>{g.text}</dd></div>)}</dl>
        </Collapse>
      </div>
      <IntelligenceView filters={filters} />
    </>
  );
}
