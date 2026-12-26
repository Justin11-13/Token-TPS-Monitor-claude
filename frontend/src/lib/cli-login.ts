import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";
import type { CliLogin, CliLogins, ProviderId } from "@/lib/types";

const KEY = ["cli-login"];
const PROVIDERS = ["codex", "claude"] as const;

const NAMES: Record<string, string> = {
  "codex-npm": "Codex CLI (npm)",
  "codex-desktop": "CLI included with Codex Desktop",
  "claude-desktop": "CLI included with Claude Desktop",
};

/** What the found CLI is called in the interface; the source ids are internal. */
export function cliName(provider: ProviderId, source: string | null | undefined): string {
  return NAMES[source ?? ""] ?? (provider === "codex" ? "Codex CLI" : "Claude Code CLI");
}

export type LoginStage = "checking" | "missing" | "window" | "in" | "out" | "unknown";

export function loginStage(cli: Pick<CliLogin, "available" | "signed_in" | "window_open"> | undefined): LoginStage {
  if (!cli) return "checking";
  if (!cli.available) return "missing";
  if (cli.window_open) return "window";
  return cli.signed_in === null ? "unknown" : cli.signed_in ? "in" : "out";
}

export const LOGIN_LABEL: Record<LoginStage, string> = {
  checking: "Checking",
  missing: "CLI not found",
  window: "Sign-in window open",
  in: "Signed in",
  out: "Not signed in",
  unknown: "Sign-in unknown",
};

/** One line under the state: what was found, or what to do next. */
export function loginText(provider: ProviderId, cli: CliLogin | undefined): string {
  const name = cliName(provider, cli?.source);
  switch (loginStage(cli)) {
    case "checking": return "Asking the CLI";
    case "missing": return `Install the ${name}, then press Check again`;
    case "window": return "Finish in the window that opened. It may be behind this one or in the taskbar.";
    case "unknown": return `${name} did not say whether it is signed in`;
    case "out": return cli?.unfinished ? "The window closed before you were signed in. Try again." : name;
    case "in": return name;
  }
}

/** Adds what only the browser can know: a window that was open before and closed without a sign-in. */
export function followWindows(before: CliLogins | undefined, now: CliLogins): CliLogins {
  const clis = { ...now.clis };
  for (const p of PROVIDERS) {
    const was = before?.clis[p];
    const closed = !!was?.window_open && !clis[p].window_open;
    const unfinished = clis[p].signed_in === false && !clis[p].window_open && (closed || !!was?.unfinished);
    clis[p] = { ...clis[p], unfinished };
  }
  return { ...now, clis };
}

const anyWindow = (data: CliLogins | undefined) => PROVIDERS.some((p) => data?.clis[p].window_open);

/** Sign-in state of both CLIs. While a sign-in window is open the state is asked for again every few seconds. */
export function useCliLogin() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: KEY,
    queryFn: async () => {
      const before = qc.getQueryData<CliLogins>(KEY);
      const now = followWindows(before, await api.cliLogin(anyWindow(before)));
      // The speed test keeps its own copy of Claude's state.
      if (before && before.clis.claude.signed_in !== now.clis.claude.signed_in) {
        void api.speedtestStatus(true).then((s) => qc.setQueryData(["speedtest-status"], s), () => undefined);
      }
      return now;
    },
    refetchInterval: (q) => (anyWindow(q.state.data) ? 2500 : 60_000),
    retry: (count, error) => !(error instanceof ApiError && error.status === 404) && count < 2,
  });
  const open = useMutation({
    mutationFn: api.openCliLogin,
    onSuccess: ({ provider }) => {
      qc.setQueryData<CliLogins>(KEY, (d) => d && { ...d, clis: { ...d.clis, [provider]: { ...d.clis[provider], window_open: true, unfinished: false } } });
    },
    onError: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const recheck = useMutation({
    mutationFn: () => api.cliLogin(true),
    onSuccess: (now) => qc.setQueryData<CliLogins>(KEY, (d) => followWindows(d, now)),
  });
  return {
    clis: query.data?.clis,
    script: query.data?.script,
    error: query.error,
    /** The page is newer than the running backend, which happens once after an update. */
    outdated: query.error instanceof ApiError && query.error.status === 404,
    open,
    recheck,
  };
}
