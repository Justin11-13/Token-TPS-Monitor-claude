import { chinese } from "./language";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useLocation } from "react-router";
import { api, ApiError } from "@/lib/api";
import type { CliLogin, CliLogins, ProviderId } from "@/lib/types";

const KEY = ["cli-login"];
const PROVIDERS = ["codex", "claude"] as const;

/**
 * The providers' own install commands for Windows, word for word from their documentation. scripts/login.bat prints
 * the same ones. This app only shows them; the person runs them.
 */
export const INSTALL: Record<ProviderId, { command: string; docs: string }> = {
  codex: { command: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"', docs: "https://github.com/openai/codex" },
  claude: { command: "irm https://claude.ai/install.ps1 | iex", docs: "https://code.claude.com/docs/en/setup" },
};

/** What to paste into PowerShell now: the install, the sign-in, or nothing. */
export function nextCommand(provider: ProviderId, cli: CliLogin | undefined): { kind: "install" | "sign-in"; text: string } | null {
  const stage = loginStage(cli);
  if (stage === "missing") return { kind: "install", text: INSTALL[provider].command };
  if (stage === "out") return { kind: "sign-in", text: cli?.login_command ?? (provider === "codex" ? "codex login" : "claude auth login") };
  return null;
}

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

export type TestStage = LoginStage | "inactive" | "unverified";

export function testStage(provider: ProviderId, cli: CliLogin | undefined): TestStage {
  const stage = loginStage(cli);
  if (stage !== "in") return stage;
  const plan = cli?.subscription;
  if (plan === "active" || (provider === "codex" && plan === "plan")) return "in";
  return plan === "inactive" ? "inactive" : "unverified";
}

export function testBlockedNote(stage: TestStage) {
  if (stage === "inactive") return chinese ? "已登录，订阅无效或已到期。" : "Signed in. No active subscription.";
  if (stage === "unverified") return chinese ? "已登录，但 CLI 未能确认订阅有效。" : "Signed in. The CLI could not verify your subscription.";
  return chinese ? "无法确认登录状态，请重新检查。" : "Sign-in could not be confirmed. Check again.";
}

export const LOGIN_LABEL: Record<TestStage, string> = {
  inactive: chinese ? "订阅无效" : "Inactive plan",
  unverified: chinese ? "订阅未确认" : "Plan unverified",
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
    case "missing": return "Paste this into PowerShell and press Enter. This page notices when it is installed.";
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

/** A CLI still has to be installed or signed in to. An unclear answer does not count. */
const unready = (clis: CliLogins["clis"]) => PROVIDERS.some((p) => ["missing", "out", "window"].includes(loginStage(clis[p])));

/**
 * State of both CLIs. While a sign-in window is open it is asked for again every few seconds. With `watch`, for pages
 * that show the commands, so is a CLI that is missing or signed out.
 */
export function useCliLogin({ watch = false, enabled = true, preflight = false } = {}) {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: KEY,
    enabled,
    refetchOnMount: preflight ? "always" : true,
    queryFn: async () => {
      const before = qc.getQueryData<CliLogins>(KEY);
      const now = followWindows(before, await api.cliLogin(anyWindow(before)));
      // The speed test keeps its own copy of Claude's state.
      if (!preflight && before && before.clis.claude.signed_in !== now.clis.claude.signed_in) {
        void api.speedtestStatus(true).then((s) => qc.setQueryData(["speedtest-status"], s), () => undefined);
      }
      return now;
    },
    refetchInterval: (q) => (anyWindow(q.state.data) ? 2500 : preflight ? 15_000 : watch && q.state.data && unready(q.state.data.clis) ? 5000 : 60_000),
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
    clis: preflight && (!query.isFetchedAfterMount || query.isError) ? undefined : query.data?.clis,
    script: query.data?.script,
    error: query.error,
    /** The page is newer than the running backend, which happens once after an update. */
    outdated: query.error instanceof ApiError && query.error.status === 404,
    open,
    recheck,
  };
}

const GUIDE_KEY = "aium.setup";

function guideClosed(): boolean {
  try {
    return window.localStorage.getItem(GUIDE_KEY) === "done";
  } catch {
    return false;
  }
}

function closeGuide() {
  try {
    window.localStorage.setItem(GUIDE_KEY, "done");
  } catch {
    /* It stays closed for this visit. */
  }
}

/**
 * The guide on Overview for a first visit. It shows while a CLI is missing or signed out, and closes for good when the
 * person hides it or both CLIs are ready. The same steps stay in Settings.
 */
export function useSetupGuide(providers: readonly (typeof PROVIDERS)[number][] = PROVIDERS) {
  const [closed, setClosed] = useState(guideClosed);
  const login = useCliLogin({ watch: true, enabled: !closed });
  const { clis } = login;
  const [started, setStarted] = useState(false);
  // Once shown it stays for this visit, so the last step ends with an answer and not with an empty space.
  if (!started && clis && providers.some((p) => ["missing", "out", "window"].includes(loginStage(clis[p])))) setStarted(true);
  const ready = !!clis && providers.every((p) => loginStage(clis[p]) === "in");
  useEffect(() => { if (ready && providers.length === 2) closeGuide(); }, [ready, providers]);
  return {
    login,
    ready,
    visible: started && !closed,
    hide: () => {
      closeGuide();
      setClosed(true);
    },
  };
}

/** Where other pages link to for the install steps. */
export const SETUP_HASH = "#cli-setup";

/** Brings the steps into view for such a link. They only exist once Settings has loaded, too late for the browser. */
export function useSetupAnchor() {
  const { hash } = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (hash === SETUP_HASH) ref.current?.scrollIntoView(); }, [hash]);
  return ref;
}

/** Copies the text of an element. If the browser refuses, the text is selected so that Ctrl+C works. */
export function useCopy(source: RefObject<HTMLElement | null>) {
  const [state, setState] = useState<"idle" | "copied" | "selected">("idle");
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async () => {
    const el = source.current;
    if (!el) return;
    let next: "copied" | "selected" = "copied";
    try {
      await navigator.clipboard.writeText(el.textContent);
    } catch {
      window.getSelection()?.selectAllChildren(el);
      next = "selected";
    }
    setState(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2500);
  };
  return { copy, label: { idle: "Copy", copied: "Copied", selected: "Press Ctrl+C" }[state], copied: state === "copied" };
}
