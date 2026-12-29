import { useLocation } from "react-router";
import { tr } from "@/lib/language";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, ApiError, type FilterParams } from "@/lib/api";
import type { IntelligenceCheck, IntelligenceRow, IntelligenceStatus, ProviderId, QuizSuite } from "@/lib/types";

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
    case "likely_drop": return { tone: "bad", label: tr("Likely drop"), note: tr("Clearly below its earlier runs") };
    case "possible_drop": return { tone: "warn", label: tr("Possible drop"), note: tr("Run it again to confirm") };
    case "no_drop": return { tone: "good", label: tr("No drop found"), note: `Against ${times(check.baseline_runs, "earlier run")}` };
    case "baseline": return check.runs_needed > 0
      ? { tone: "wait", label: tr("No baseline yet"), note: `${times(check.runs_needed, "more run")} until it can be checked` }
      : { tone: "wait", label: tr("Not checked"), note: tr("The latest run has no graded answer to compare") };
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
  return Math.abs(pct) < 10 ? "about the same" : `${Math.abs(pct)}% ${pct > 0 ? tr("more") : "less"}`;
}

export const rowKey = (r: Pick<IntelligenceRow, "provider" | "model" | "effort">) => [r.provider, r.model, r.effort].join("|");

const ERRORS: Record<string, string> = {
  claude_not_logged_in: tr("The Claude Code CLI on this PC is not signed in, or its session has expired. Sign in, then run the test again."),
  cancelled: tr("Stopped. A stopped run is not scored."),
  cli_missing: tr("The provider's CLI was not found on this PC."),
  cli_exited: tr("The CLI closed before it answered. Update it to the newest version, then try again."),
};

export function runError(category: string | null, message: string | null): string | null {
  if (category === null) return null;
  if (category === "rate_limited") return `Your plan limit was reached, so this run is not scored. The provider says: ${message}`;
  return ERRORS[category] ?? `The run ended early and is not scored: ${message ?? category}`;
}

export function useIntelligence(params: FilterParams & { start?: string; end?: string }) {
  const qc = useQueryClient();
  const requested = useLocation().state?.suite;
  const [choice, setSuite] = useState<QuizSuite>(
    requested === "standard" || requested === "professional" || requested === "full" ? requested : "advanced",
  );
  const key = [...STATUS, choice];
  const status = useQuery({
    queryKey: key,
    queryFn: () => api.intelligenceStatus(choice),
    // A different suite can have started since this cache entry was last visible.
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: (q) => (q.state.data?.running ? 600 : false),
    retry,
  });
  const running = status.data?.running ?? false;
  const suite = running ? status.data?.suite ?? choice : choice;
  // Keep the resumed suite selected when its run ends. Ignore cached runs from an earlier visit.
  if (status.isFetchedAfterMount && running && choice !== suite) setSuite(suite);
  const board = useQuery({ queryKey: [...BOARD, params, suite], queryFn: () => api.intelligence({ ...params, suite }), retry });
  const was = useRef(running);
  useEffect(() => {
    if (was.current && !running) {
      void qc.invalidateQueries({ queryKey: BOARD });
      void qc.invalidateQueries({ queryKey: STATUS });
    }
    was.current = running;
  }, [qc, running]);
  const start = useMutation({
    mutationFn: (p: { provider: ProviderId; model: string | null; effort: string | null }) => api.startIntelligence(p, suite),
    onSuccess: (run) => qc.setQueryData<IntelligenceStatus>(key, (s) => s && { ...s, suite, running: true, run }),
    onError: () => void qc.invalidateQueries({ queryKey: STATUS }),
  });
  const stop = useMutation({ mutationFn: api.cancelIntelligence, onSettled: () => void qc.invalidateQueries({ queryKey: STATUS }) });
  return { board, status, running, start, stop, suite, setSuite };
}
