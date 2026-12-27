import { Check, Copy, ExternalLink, LogIn, RotateCw } from "lucide-react";
import { useRef } from "react";
import { Link, useLocation } from "react-router";
import { Panel, PROVIDER_META, ProviderDot } from "@/components/common";
import { Button } from "@/components/ui/button";
import { INSTALL, LOGIN_LABEL, loginStage, loginText, nextCommand, SETUP_HASH, useCopy, useSetupGuide, type useCliLogin } from "@/lib/cli-login";
import type { CliLogins, ProviderId } from "@/lib/types";
import { cn } from "@/lib/utils";

/* The classic interface's version of glass/cli-setup.tsx. Both take their steps and commands from lib/cli-login.ts. */

type Login = ReturnType<typeof useCliLogin>;

const PROVIDERS = ["codex", "claude"] as const;

/** One line for PowerShell. A click on the text selects all of it. */
function Command({ text, name, main }: { text: string; name: string; main: boolean }) {
  const code = useRef<HTMLElement>(null);
  const { copy, label, copied } = useCopy(code);
  return (
    <div className="flex items-center gap-2 rounded-lg bg-secondary/70 py-1 pr-1 pl-2.5">
      <code ref={code} className="min-w-0 flex-1 font-mono text-[11px] leading-normal [overflow-wrap:anywhere] select-all">{text}</code>
      <Button size="sm" variant={main ? "default" : "outline"} className="h-7 shrink-0 rounded-lg" onClick={() => void copy()}>
        {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
        {label}
        <span className="sr-only">{` ${name}`}</span>
      </Button>
      {/* Outside the button: a live region inside it would drop out of the button's name. */}
      <span role="status" className="sr-only">{label === "Copy" ? "" : label}</span>
    </div>
  );
}

function Card({ provider, login }: { provider: ProviderId; login: Login }) {
  const { open } = login;
  const cli = login.clis?.[provider];
  const stage = loginStage(cli);
  const { label } = PROVIDER_META[provider];
  const failed = open.isError && open.variables === provider ? (open.error as Error).message : null;
  const command = nextCommand(provider, cli);
  return (
    <div role="group" aria-label={`${label} sign-in`} className="min-w-0 rounded-xl border bg-secondary/30 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-40 text-xs">
          <div className="flex items-center gap-2 font-medium">
            <ProviderDot provider={provider} /> {label}
            <span className={cn("font-normal", stage === "in" ? "text-measured" : stage === "out" ? "text-partial" : "text-muted-foreground")}>{LOGIN_LABEL[stage]}</span>
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground" role={failed ? "alert" : undefined}>{failed ?? loginText(provider, cli)}</p>
        </div>
        {stage !== "missing" && (
          <Button
            size="sm"
            variant={stage === "out" ? "default" : "outline"}
            className="h-7 rounded-lg"
            onClick={() => open.mutate(provider)}
            disabled={stage === "checking" || stage === "window" || open.isPending}
          >
            <LogIn className="size-3.5" /> {stage === "window" ? "Waiting" : stage === "in" ? "Sign in again" : `Sign in to ${label}`}
          </Button>
        )}
      </div>
      {command && (
        <div className="mt-2.5 space-y-1.5 text-[11px] text-muted-foreground">
          {command.kind === "sign-in" && <p>Or paste this into PowerShell</p>}
          <Command key={command.text} text={command.text} name={`${label} ${command.kind} command`} main={command.kind === "install"} />
          {command.kind === "install" && (
            <a className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground" href={INSTALL[provider].docs} target="_blank" rel="noreferrer">
              Official {label} install guide <ExternalLink className="size-3" aria-hidden="true" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}

export function CliCards({ login }: { login: Login }) {
  return <div className="grid gap-3 lg:grid-cols-2">{PROVIDERS.map((p) => <Card key={p} provider={p} login={login} />)}</div>;
}

/** For people who have never opened PowerShell. Only there while a command is shown. */
export function HowToOpen({ clis }: { clis: CliLogins["clis"] | undefined }) {
  if (!clis || !PROVIDERS.some((p) => nextCommand(p, clis[p]))) return null;
  return (
    <p className="mt-3 text-[11px] text-muted-foreground">
      To open PowerShell, press the <strong className="text-foreground">Windows</strong> key, type <strong className="text-foreground">PowerShell</strong> and press{" "}
      <strong className="text-foreground">Enter</strong>. Paste with <strong className="text-foreground">Ctrl+V</strong>.
    </p>
  );
}

/** First visit: how to get the CLIs and connect them, above the numbers that are still empty. */
export function SetupGuide() {
  const { login, visible, ready, hide } = useSetupGuide();
  const { search } = useLocation();
  if (!visible) return null;
  return (
    <Panel
      className="h-auto"
      title={ready ? "Codex and Claude are connected" : "Get started: connect Codex and Claude"}
      description={ready ? "Use them as usual. Their usage appears on this page by itself." : "Install the one you use, or both, and sign in. Then use it as usual: its usage appears on this page by itself."}
      action={
        <>
          {!ready && (
            <Button variant="outline" size="sm" className="h-7 rounded-lg" onClick={() => login.recheck.mutate()} disabled={login.recheck.isPending}>
              <RotateCw className={cn("size-3.5", login.recheck.isPending && "animate-spin")} /> Check again
            </Button>
          )}
          <Button variant={ready ? "default" : "ghost"} size="sm" className="h-7 rounded-lg" onClick={hide}>{ready ? "Done" : "Hide"}</Button>
        </>
      }
    >
      <CliCards login={login} />
      <HowToOpen clis={login.clis} />
      <p className="mt-1.5 text-[11px] text-muted-foreground">
        You can find these steps again in <Link className="text-foreground underline underline-offset-2" to={{ pathname: "/settings", search, hash: SETUP_HASH }}>Settings</Link> under CLI setup.
      </p>
    </Panel>
  );
}
