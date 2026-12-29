import { tr } from "@/lib/language";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useState } from "react";
import { api } from "@/lib/api";
import type { ProviderId, SpeedEvent, SpeedResult } from "@/lib/types";

export const EFFORTS: Record<ProviderId, string[]> = {
  codex: ["low", "medium", "high", "xhigh"],
  claude: ["low", "medium", "high", "xhigh", "max"],
};

const SCALES = [40, 60, 80, 100, 120, 160, 200, 240, 300, 400, 500, 600, 800, 1000];

/** The end of a speed scale: the next round number with a little room above the fastest reading. */
export function speedScale(fastest: number): number {
  const target = fastest * 1.02;
  return SCALES.find((s) => s >= target) ?? Math.ceil(target / 400) * 400;
}

export const PHASES = [
  { key: "starting", label: tr("Launching CLI") },
  { key: "waiting", label: tr("Waiting for first output") },
  { key: "streaming", label: tr("Streaming") },
  { key: "done", label: tr("Measured") },
];

const ERRORS: Record<string, string> = {
  claude_not_logged_in:
    tr("The Claude Code CLI on this PC is not signed in, or its session has expired. Press Sign in to Claude, finish in the window that opens, then run the test again."),
  cli_missing: tr("The provider's CLI was not found on this PC."),
  busy: tr("Another speed test is already running."),
  timeout: tr("No completion within 4 minutes."),
  cancelled: tr("Cancelled."),
  cli_exited: tr("The CLI exited before the test completed."),
};

export function errorText(category: string, message: string): string {
  if (category === "rate_limited") return `Your plan limit was reached — the provider says: ${message}`;
  return ERRORS[category] ?? message;
}

export interface LiveState {
  runId: string | null;
  provider: ProviderId | null;
  model: string | null;
  effort: string | null;
  startupMs: number | null;
  answerTtftMs: number | null;
  phase: string;
  text: string;
  thinking: boolean;
  ttftMs: number | null;
  estTokens: number;
  liveTps: number | null;
  reasoningStartedMs: number | null;
  result: SpeedResult | null;
  error: { category: string; message: string } | null;
  retryNote: string | null;
  resumedAt: number | null;
  startedAt: number;
  endedAt: number | null;
}

type Action =
  | { type: "start"; resumedAt?: number; runId: string; provider: ProviderId; model: string | null; effort: string | null }
  | { type: "event"; event: SpeedEvent }
  | { type: "connection_lost" };

const INITIAL: LiveState = {
  runId: null,
  provider: null,
  model: null,
  effort: null,
  startupMs: null,
  answerTtftMs: null,
  phase: "idle",
  text: "",
  thinking: false,
  ttftMs: null,
  estTokens: 0,
  liveTps: null,
  reasoningStartedMs: null,
  result: null,
  error: null,
  retryNote: null,
  resumedAt: null,
  startedAt: 0,
  endedAt: null,
};

function isRunning(s: LiveState) {
  return !!s.runId && !["done", "error", "cancelled", "idle"].includes(s.phase);
}

function reducer(s: LiveState, a: Action): LiveState {
  if (a.type === "start") {
    if (a.resumedAt != null && (a.runId === s.runId || isRunning(s))) return s;
    return {
      ...INITIAL, runId: a.runId, provider: a.provider, model: a.model, effort: a.effort, phase: "starting",
      startedAt: a.resumedAt ?? performance.now(), resumedAt: a.resumedAt ?? null,
    };
  }
  if (a.type === "connection_lost") {
    return s.phase === "done" || s.phase === "error" ? s : { ...s, phase: "error", error: { category: "stream_lost", message: tr("Lost the live connection to the backend.") } };
  }
  const e = a.event;
  switch (e.type) {
    case "phase": {
      const finished = ["done", "error", "cancelled"].includes(e.phase);
      // The CLI has its own startup clock. Waiting is relative to the original request, even on retry.
      const now = performance.now();
      return {
        ...s,
        phase: e.phase,
        model: e.model ?? s.model,
        effort: e.effort ?? s.effort,
        startupMs: e.startup_ms ?? s.startupMs,
        startedAt: e.phase === "waiting"
          ? s.resumedAt != null ? Math.min(now, s.resumedAt + (e.startup_ms ?? 0)) : now - (e.elapsed_ms ?? 0)
          : s.startedAt,
        endedAt: finished ? now : s.endedAt,
      };
    }
    case "progress": {
      const text = (s.text + e.text).slice(-5000);
      return {
        ...s,
        text,
        thinking: (e.reasoning_started_ms != null || e.reasoning_chars > 0) && e.answer_chars === 0,
        reasoningStartedMs: e.reasoning_started_ms ?? s.reasoningStartedMs,
        ttftMs: e.ttft_ms ?? s.ttftMs,
        answerTtftMs: e.answer_ttft_ms ?? s.answerTtftMs,
        estTokens: e.est_tokens,
        liveTps: e.live_tps_estimate ?? null,
      };
    }
    case "retry":
      // The provider retries the request; only the final attempt's stream is measured.
      return { ...s, text: "", reasoningStartedMs: null, ttftMs: null, answerTtftMs: null, liveTps: null, estTokens: 0, thinking: false, retryNote: `Provider retrying (attempt ${e.attempt}): ${e.message}` };
    case "result":
      return { ...s, result: e, model: e.model ?? s.model };
    case "error":
      return { ...s, error: { category: e.category, message: e.message } };
  }
}

function useElapsed(running: boolean, startedAt: number, endedAt: number | null) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!running) return;
    // The waiting dial shows tenths of a second. Streaming events drive the rest of the view.
    const timer = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(timer);
  }, [running]);
  return Math.max(0, (endedAt ?? now) - startedAt) / 1000;
}

/** One speed-test run: launch, live event stream, cancellation and saved history. */
export function useSpeedTest() {
  const qc = useQueryClient();
  const [s, dispatch] = useReducer(reducer, INITIAL);
  const runs = useQuery({ queryKey: ["speedtest-runs"], queryFn: api.speedtestRuns, refetchOnMount: "always" });
  const status = useQuery({ queryKey: ["speedtest-status"], queryFn: () => api.speedtestStatus(), refetchOnMount: "always", refetchInterval: 10_000 });
  const running = isRunning(s);
  // Rejoin the existing event stream (including its backlog) without launching another CLI.
  const active = status.isFetchedAfterMount ? status.data?.active : null;
  useEffect(() => {
    if (!active || active.finished) return;
    const age = Math.max(0, Date.now() - active.started_at * 1000);
    dispatch({
      type: "start", runId: active.run_id, provider: active.provider, model: active.model, effort: active.effort,
      resumedAt: performance.now() - age,
    });
  }, [active]);
  const elapsed = useElapsed(running && s.liveTps === null, s.startedAt, s.endedAt);

  useEffect(() => {
    if (!s.runId) return;
    const es = new EventSource(`/api/v1/speedtest/runs/${s.runId}/events`);
    let finished = false;
    let lastSeq = -1;
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as SpeedEvent;
      if (ev.seq <= lastSeq) return;
      lastSeq = ev.seq;
      dispatch({ type: "event", event: ev });
      if (ev.type === "phase" && ["done", "error", "cancelled"].includes(ev.phase)) {
        finished = true;
        es.close();
        void qc.invalidateQueries({ queryKey: ["speedtest-runs"] });
        if (ev.phase === "done") void qc.invalidateQueries({ queryKey: ["benchmarks"] });
      }
    };
    es.onerror = () => {
      if (!finished && es.readyState === EventSource.CLOSED) dispatch({ type: "connection_lost" });
    };
    return () => { es.onmessage = null; es.onerror = null; es.close(); };
  }, [s.runId, qc]);

  const start = useMutation({
    mutationFn: (p: { provider: ProviderId; model: string | null; effort: string | null }) => api.startSpeedtest({ ...p, profile: "standard" }),
    onError: () => void qc.invalidateQueries({ queryKey: ["speedtest-status"] }),
    onSuccess: (run) => dispatch({ type: "start", runId: run.run_id, provider: run.provider, model: run.model, effort: run.effort }),
  });
  const cancel = useMutation({ mutationFn: (id: string) => api.cancelSpeedtest(id) });

  return { state: s, running, elapsed, runs, status, start, cancel };
}
