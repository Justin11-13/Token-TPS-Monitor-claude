import { useAiMode } from "@/lib/filters";
import { providersInScope } from "@/lib/overview-view";
import { tr } from "@/lib/language";
import { Check, Copy, ExternalLink, LogIn, RotateCw } from "lucide-react";
import { useRef } from "react";
import { Link, useLocation } from "react-router";
import { PROVIDER_META } from "@/components/common";
import { INSTALL, LOGIN_LABEL, loginStage, loginText, nextCommand, SETUP_HASH, useCopy, useSetupGuide, type useCliLogin } from "@/lib/cli-login";
import type { CliLogins, ProviderId } from "@/lib/types";
import { Button, Dot, Section, Swap } from "./ui";

type Login = ReturnType<typeof useCliLogin>;


const STATE = { checking: "unknown", missing: "missing", window: "running", in: "completed", out: "attention", unknown: "unknown" } as const;

/** One line for PowerShell. A click on the text selects all of it. */
function Command({ text, name, main }: { text: string; name: string; main: boolean }) {
  const code = useRef<HTMLElement>(null);
  const { copy, label, copied } = useCopy(code);
  return (
    <div className="g-command">
      <code ref={code}>{text}</code>
      <Button variant={main ? "ink" : "glass"} onClick={() => void copy()}>
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        <Swap id={label}>{label}</Swap>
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
  const text = failed ?? loginText(provider, cli);
  const command = nextCommand(provider, cli);
  return (
    <div className="g-login" data-stage={stage} role="group" aria-label={`${label} sign-in`}>
      <h3><Dot provider={provider} />{label}</h3>
      <Swap id={stage} className="g-state-line"><span className="g-state" data-state={STATE[stage]}>{LOGIN_LABEL[stage]}</span></Swap>
      <p className="g-quiet" role={failed ? "alert" : undefined}><Swap id={text}>{text}</Swap></p>
      {stage !== "missing" && (
        <Button
          variant={stage === "out" ? "ink" : "glass"}
          onClick={() => open.mutate(provider)}
          disabled={stage === "checking" || stage === "window" || open.isPending}
          data-busy={stage === "window"}
        >
          {stage === "window" ? <RotateCw aria-hidden="true" /> : <LogIn aria-hidden="true" />}
          <Swap id={stage}>{stage === "window" ? tr("Waiting") : stage === "in" ? tr("Sign in again") : `Sign in to ${label}`}</Swap>
        </Button>
      )}
      {command && (
        <div className="g-login-command">
          {command.kind === "sign-in" && <p className="g-quiet">{tr("Or paste this into PowerShell")}</p>}
          <Command key={command.text} text={command.text} name={`${label} ${command.kind} command`} main={command.kind === "install"} />
          {command.kind === "install" && <a className="g-link" data-press href={INSTALL[provider].docs} target="_blank" rel="noreferrer">{tr("Official")} {label} {tr("install guide")} <ExternalLink aria-hidden="true" /></a>}
        </div>
      )}
    </div>
  );
}

/** Both CLIs, each with the one step that comes next: install, sign in, or done. */
export function CliCards({ login }: { login: Login }) {
  return <div className="g-logins">{providersInScope(useAiMode()).map((p) => <Card key={p} provider={p} login={login} />)}</div>;
}

/** For people who have never opened PowerShell. Only there while a command is shown. */
export function HowToOpen({ clis }: { clis: CliLogins["clis"] | undefined }) {
  const providers = providersInScope(useAiMode());
  if (!clis || !providers.some((p) => nextCommand(p, clis[p]))) return null;
  return <p className="g-quiet g-login-foot">{tr("To open PowerShell, press the")} <kbd>Windows</kbd> key, type <strong>PowerShell</strong> and press <kbd>Enter</kbd>. Paste with <kbd>Ctrl</kbd>+<kbd>V</kbd>.</p>;
}

/** First visit: how to get the CLIs and connect them, above the numbers that are still empty. */
export function SetupGuide() {
  const ai = useAiMode();
  const { login, visible, ready, hide } = useSetupGuide(providersInScope(ai));
  const { search } = useLocation();
  if (!visible) return null;
  return (
    <Section
      className="g-setup"
      title={ai !== "all" ? tr("CLI setup") : ready ? tr("Codex and Claude are connected") : tr("Get started: connect Codex and Claude")}
      note={ai !== "all" ? undefined : ready ? tr("Use them as usual. Their usage appears on this page by itself.") : tr("Install the one you use, or both, and sign in. Then use it as usual: its usage appears on this page by itself.")}
      action={
        <>
          {!ready && <Button onClick={() => login.recheck.mutate()} disabled={login.recheck.isPending} data-busy={login.recheck.isPending}><RotateCw aria-hidden="true" />{tr("Check again")}</Button>}
          <Button variant={ready ? "ink" : "quiet"} onClick={hide}>{ready ? tr("Done") : tr("Hide")}</Button>
        </>
      }
    >
      <CliCards login={login} />
      <HowToOpen clis={login.clis} />
      <p className="g-quiet g-login-foot">You can find these steps again in <Link className="g-link" data-press to={{ pathname: "/settings", search, hash: SETUP_HASH }}>{tr("Settings")}</Link> under CLI setup.</p>
    </Section>
  );
}
