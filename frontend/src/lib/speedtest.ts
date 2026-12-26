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
  { key: "starting", label: "Launching CLI" },
  { key: "waiting", label: "Waiting for first token" },
  { key: "streaming", label: "Streaming" },
  { key: "done", label: "Measured" },
];

const ERRORS: Record<string, string> = {
  claude_not_logged_in:
    "The Claude Code CLI on this PC is not signed in, or its session has expired. Press Sign in to Claude, finish in the window that opens, then run the test again.",
  cli_missing: "The provider's CLI was not found on this PC.",
  busy: "Another speed test is already running.",
  timeout: "No completion within 4 minutes.",
  cancelled: "Cancelled.",
  cli_exited: "The CLI exited before the test completed.",
};

export function errorText(category: string, message: string): string {
  if (category === "rate_limited") return `Your plan limit was reached — the provider says: ${message}`;
  return ERRORS[category] ?? message;
}

export interface LiveState {
  runId: string | null;
  provider: ProviderId | null;
  model: string | null;
  phase: string;
  text: string;
  thinking: boolean;
  ttftMs: number | null;
  estTokens: number;
  liveTps: number | null;
  series: { t: number; tps: number }[];
  result: SpeedResult | null;
  error: { category: string; message: string } | null;
  retryNote: string | null;
  startedAt: number;
  endedAt: number | null;
}

type Action =
  | { type: "start"; runId: string; provider: ProviderId; model: string | null }
  | { type: "event"; event: SpeedEvent }
  | { type: "connection_lost" };

const INITIAL: LiveState = {
  runId: null,
  provider: null,
  model: null,
  phase: "idle",
  text: "",
  thinking: false,
  ttftMs: null,
  estTokens: 0,
  liveTps: null,
  series: [],
  result: null,
  error: null,
  retryNote: null,
  startedAt: 0,
  endedAt: null,
};

function reducer(s: LiveState, a: Action): LiveState {
  if (a.type === "start") {
    return { ...INITIAL, runId: a.runId, provider: a.provider, model: a.model, phase: "starting", startedAt: performance.now() };
  }
  if (a.type === "connection_lost") {
    return s.phase === "done" || s.phase === "error" ? s : { ...s, phase: "error", error: { category: "stream_lost", message: "Lost the live connection to the backend." } };
  }
  const e = a.event;
  switch (e.type) {
    case "phase": {
      const finished = ["done", "error", "cancelled"].includes(e.phase);
      return { ...s, phase: e.phase, model: e.model ?? s.model, endedAt: finished ? performance.now() : s.endedAt };
    }
    case "progress": {
      const text = (s.text + e.text).slice(-5000);
      const series =
        e.live_tps_estimate !== null && e.elapsed_ms !== null
          ? [...s.series, { t: e.elapsed_ms / 1000, tps: e.live_tps_estimate }].slice(-400)
          : s.series;
      return {
        ...s,
        text,
        thinking: e.reasoning_chars > 0 && e.answer_chars === 0,
        ttftMs: e.ttft_ms ?? s.ttftMs,
        estTokens: e.est_tokens,
        liveTps: e.live_tps_estimate,
        series,
      };
    }
    case "retry":
      // The provider retries the request; only the final attempt's stream is measured.
      return { ...s, text: "", series: [], liveTps: null, estTokens: 0, thinking: false, retryNote: `Provider retrying (attempt ${e.attempt}): ${e.message}` };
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
    let raf = 0;
    const tick = () => {
      setNow(performance.now());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [running]);
  if (!startedAt) return 0;
  return ((endedAt ?? now) - startedAt) / 1000;
}

/** One speed-test run: launch, live event stream, cancellation and saved history. */
export function useSpeedTest() {
  const qc = useQueryClient();
  const [s, dispatch] = useReducer(reducer, INITIAL);
  const runs = useQuery({ queryKey: ["speedtest-runs"], queryFn: api.speedtestRuns });
  const status = useQuery({ queryKey: ["speedtest-status"], queryFn: () => api.speedtestStatus(), refetchInterval: 10_000 });
  const running = !!s.runId && !["done", "error", "cancelled", "idle"].includes(s.phase);
  const elapsed = useElapsed(running, s.startedAt, s.endedAt);

  useEffect(() => {
    if (!s.runId) return;
    const es = new EventSource(`/api/v1/speedtest/runs/${s.runId}/events`);
    let finished = false;
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as SpeedEvent;
      dispatch({ type: "event", event: ev });
      if (ev.type === "phase" && ["done", "error", "cancelled"].includes(ev.phase)) {
        finished = true;
        es.close();
        void qc.invalidateQueries({ queryKey: ["speedtest-runs"] });
      }
    };
    es.onerror = () => {
      if (!finished && es.readyState === EventSource.CLOSED) dispatch({ type: "connection_lost" });
    };
    return () => es.close();
  }, [s.runId, qc]);

  const start = useMutation({
    mutationFn: (p: { provider: ProviderId; model: string | null; effort: string | null }) => api.startSpeedtest(p),
    onSuccess: (run) => dispatch({ type: "start", runId: run.run_id, provider: run.provider, model: run.model }),
  });
  const cancel = useMutation({ mutationFn: (id: string) => api.cancelSpeedtest(id) });

  return { state: s, running, elapsed, runs, status, start, cancel };
}
