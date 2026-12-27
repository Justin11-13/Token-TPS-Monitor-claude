import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api, ApiError, type FilterParams } from "@/lib/api";
import type { IntelligenceCheck, IntelligenceRow, IntelligenceStatus, ProviderId } from "@/lib/types";

const STATUS = ["intelligence-status"];
const BOARD = ["intelligence"];

/** The page is newer than the running backend, which happens once after an update. */
export const isOutdated = (error: unknown) => error instanceof ApiError && error.status === 404;
const retry = (count: number, error: Error) => !isOutdated(error) && count < 2;

export type Verdict = { tone: "good" | "warn" | "bad" | "wait"; label: string; note: string };

const times = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** What the comparison with earlier runs says, in words. */
export function verdict(check: IntelligenceCheck): Verdict {
  switch (check.status) {
    case "likely_drop": return { tone: "bad", label: "Likely drop", note: "Clearly below its earlier runs" };
    case "possible_drop": return { tone: "warn", label: "Possible drop", note: "Run it again to confirm" };
    case "no_drop": return { tone: "good", label: "No drop found", note: `Against ${times(check.baseline_runs, "earlier run")}` };
    case "baseline": return check.runs_needed > 0
      ? { tone: "wait", label: "No baseline yet", note: `${times(check.runs_needed, "more run")} until it can be checked` }
      : { tone: "wait", label: "Not checked", note: "The latest run has no graded answer to compare" };
  }
}

/** A chance as a percentage that does not round small values to 0. */
export function chance(p: number): string {
  if (p < 0.0001) return "under 0.01%";
  return p < 0.01 ? `${(p * 100).toFixed(2)}%` : `${Math.round(p * 100)}%`;
}

/** Change against the earlier value, only when it is large enough to mean something. */
export function change(now: number | null, before: number | null): string | null {
  if (now === null || before === null || before <= 0) return null;
  const pct = Math.round((now / before - 1) * 100);
  return Math.abs(pct) < 10 ? "about the same" : `${Math.abs(pct)}% ${pct > 0 ? "more" : "less"}`;
}

export const rowKey = (r: Pick<IntelligenceRow, "provider" | "model" | "effort">) => [r.provider, r.model, r.effort].join("|");

const ERRORS: Record<string, string> = {
  claude_not_logged_in: "The Claude Code CLI on this PC is not signed in, or its session has expired. Sign in, then run the test again.",
  cancelled: "Stopped. A stopped run is not scored.",
  cli_missing: "The provider's CLI was not found on this PC.",
  cli_exited: "The CLI closed before it answered. Update it to the newest version, then try again.",
};

export function runError(category: string | null, message: string | null): string | null {
  if (category === null) return null;
  if (category === "rate_limited") return `Your plan limit was reached, so this run is not scored. The provider says: ${message}`;
  return ERRORS[category] ?? `The run ended early and is not scored: ${message ?? category}`;
}

export function useIntelligence(params: FilterParams & { start?: string; end?: string }) {
  const qc = useQueryClient();
  const board = useQuery({ queryKey: [...BOARD, params], queryFn: () => api.intelligence(params), retry });
  const status = useQuery({
    queryKey: STATUS,
    queryFn: api.intelligenceStatus,
    refetchInterval: (q) => (q.state.data?.running ? 1200 : false),
    retry,
  });
  const running = status.data?.running ?? false;
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running) void qc.invalidateQueries({ queryKey: BOARD });
    was.current = running;
  }, [qc, running]);
  const start = useMutation({
    mutationFn: (p: { provider: ProviderId; model: string | null; effort: string | null }) => api.startIntelligence(p),
    onSuccess: (run) => qc.setQueryData<IntelligenceStatus>(STATUS, (s) => s && { ...s, running: true, run }),
  });
  const stop = useMutation({ mutationFn: api.cancelIntelligence, onSettled: () => void qc.invalidateQueries({ queryKey: STATUS }) });
  return { board, status, running, start, stop };
}
