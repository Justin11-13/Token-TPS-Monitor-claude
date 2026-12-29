import { tr } from "@/lib/language";
import { ArrowUpRight, RotateCw } from "lucide-react";
import { fmtRelative } from "@/lib/format";
import { useRestart } from "@/lib/restart";
import { updateText, useUpdateNotice, useUpdateSettings } from "@/lib/updates";
import { Button, buttonClass, Fact, Problem, Section, Swap, Toggle } from "./ui";

/** Shown above every page while a newer version is known and was not dismissed. */
export function UpdateNotice() {
  const notice = useUpdateNotice();
  if (!notice) return null;
  return (
    <aside className="g-update" aria-label={tr("New version")}>
      <p><strong>{tr("Version")} {notice.latest} is available.</strong> You have {notice.current}.</p>
      <div className="g-actions">
        <a className={buttonClass("ink")} href={notice.url} target="_blank" rel="noreferrer" data-lit data-press>{tr("See what's new")}<ArrowUpRight aria-hidden="true" /></a>
        <Button variant="quiet" onClick={notice.dismiss}>{tr("Dismiss")}</Button>
      </div>
    </aside>
  );
}

export function UpdateCheck() {
  const { status, enabled, checking, error, outdated, toggle, recheck } = useUpdateSettings();
  const { phase, restart } = useRestart();
  const text = checking ? tr("Asking GitHub") : updateText(status);
  return (
    <Section
      title={tr("Updates")}
      note={tr("Off unless you turn it on. It only tells you about a new version; nothing is downloaded or installed.")}
      action={<Toggle label={tr("Check for new versions")} checked={enabled} disabled={!status || toggle.isPending} onCheckedChange={(on) => toggle.mutate(on)} />}
    >
      {outdated ? (
        <div className="g-notice g-ask">
          <p>{tr("The app was updated while it was running. Restart it once to turn on update checks.")}</p>
          <Button onClick={() => void restart()} disabled={phase !== "idle"} data-busy={phase !== "idle"}><RotateCw aria-hidden="true" />{tr("Restart")}</Button>
        </div>
      ) : (
        <>
          <dl className="g-facts">
            <Fact label={tr("Installed")}>{status?.current ?? "N/A"}</Fact>
            <Fact label={tr("Latest published")}><Swap id={status?.latest ?? ""}>{status?.latest ?? "N/A"}</Swap></Fact>
            <Fact label={tr("Last check")}>{fmtRelative(status?.checked_at)}</Fact>
          </dl>
          <div className="g-ask g-update-result">
            <p role="status"><Swap id={text}>{text}</Swap></p>
            {status?.enabled && (
              <div className="g-actions">
                {status.update_available && status.url && <a className={buttonClass("ink")} href={status.url} target="_blank" rel="noreferrer" data-lit data-press>{tr("See what's new")}<ArrowUpRight aria-hidden="true" /></a>}
                <Button onClick={() => recheck.mutate()} disabled={checking} data-busy={checking}><RotateCw aria-hidden="true" />{tr("Check now")}</Button>
              </div>
            )}
          </div>
        </>
      )}
      {error && <Problem error={error} />}
      <p className="g-quiet g-login-foot">{tr("When on, this app asks GitHub for the latest release once a day while the dashboard is open. The request contains no usage data. As with any website, GitHub can see your IP address.")}</p>
    </Section>
  );
}
