import { useAiMode, useFilters } from "@/lib/filters";
import { providersInScope } from "@/lib/overview-view";
import { chinese, tr } from "@/lib/language";
import { AlertSettings } from "../timeline";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Pause, Play, RotateCw } from "lucide-react";
import { useState } from "react";
import { PROVIDER_META } from "@/components/common";
import { api, exportUrl } from "@/lib/api";
import { useCliLogin, useSetupAnchor } from "@/lib/cli-login";
import { fmtBytes, fmtInt, fmtRelative } from "@/lib/format";
import { revealFrom } from "@/lib/motion";
import { useRestart } from "@/lib/restart";
import { useTheme } from "@/lib/theme";
import { TIMEZONES } from "@/lib/timezones";
import type { Capability, Diagnostics, SettingsValues } from "@/lib/types";
import { CliCards, HowToOpen } from "../cli-setup";
import { Button, buttonClass, Dot, Fact, Loading, PageHead, Picker, Problem, Section, Segmented, Stepper, Swap, TableFrame, Toggle } from "../ui";
import { UpdateCheck } from "../update-check";

function Appearance() {
  const { ai, setAi } = useFilters();
  const { theme, toggle } = useTheme();
  return (
    <Section title={tr("Appearance")} note={tr("Remembered in this browser")}>
      <div className="g-rows">
        <div>
          <span>AI<p>{chinese ? "只影响页面显示，不会停止采集或已安排的测速。" : "Controls what you see. Collection and scheduled tests continue."}</p></span>
          <Segmented label="AI" value={ai} onChange={setAi} options={[
            { value: "codex", label: "Codex", dot: "codex" },
            { value: "claude", label: "Claude", dot: "claude" },
            { value: "all", label: chinese ? "两者" : "Both" },
          ]} />
        </div>
        <div>
          <span>{tr("Theme")}<p>{tr("Also available in the bar at the top right")}</p></span>
          <Segmented label={tr("Theme")} value={theme} options={[{ value: "light", label: tr("Light") }, { value: "dark", label: tr("Dark") }]} onChange={(v, origin) => { if (v !== theme) revealFrom(origin, toggle); }} />
        </div>
      </div>
    </Section>
  );
}

function DisplaySettings({ saved }: { saved: SettingsValues }) {
  const qc = useQueryClient();
  const [edits, setEdits] = useState<Partial<SettingsValues>>({});
  const values = { ...saved, ...edits };
  const changed = Object.entries(edits).filter(([k, v]) => saved[k as keyof SettingsValues] !== v);
  const save = useMutation({
    mutationFn: () => api.updateSettings(Object.fromEntries(changed)),
    onSuccess: async () => {
      await qc.invalidateQueries();
      setEdits({});
    },
  });
  const state = save.isPending ? tr("Saving…") : save.isSuccess && !changed.length ? tr("Saved") : tr("Save");
  const edit = (patch: Partial<SettingsValues>) => setEdits((cur) => ({ ...cur, ...patch }));
  return (
    <Section
      title={tr("Display and analysis")}
      note={chinese ? "保存在本应用的本地数据库中" : "Stored in this app’s local database"}
      action={<Button variant="ink" disabled={!changed.length || save.isPending} onClick={() => save.mutate()}><Swap id={state}>{state}</Swap></Button>}
    >
      <div className="g-form">
        <div className="g-field">
          <span>{tr("Display time zone")}</span>
          <p>{tr("Facts are stored in UTC; buckets follow this zone")}</p>
          <Picker label={tr("Display time zone")} value={values.display_timezone} onChange={(v) => edit({ display_timezone: v })} groups={[{ options: [...new Set([saved.display_timezone, ...TIMEZONES])].map((z) => ({ value: z, label: z })) }]} />
        </div>
        <Stepper label={tr("Quota freshness (minutes)")} hint={tr("Older observations are shown as Stale")} min={1} max={1440} step={5} value={values.quota_freshness_minutes} onChange={(v) => edit({ quota_freshness_minutes: v })} />
        <Stepper label={tr("Benchmark sample threshold")} hint={tr("Groups below this are flagged as low-sample")} min={1} max={1000} value={values.benchmark_min_samples} onChange={(v) => edit({ benchmark_min_samples: v })} />
        <Stepper label={tr("Live window (minutes)")} hint={tr("Sessions active within this window")} min={1} max={240} step={5} value={values.live_window_minutes} onChange={(v) => edit({ live_window_minutes: v })} />
      </div>
      {save.isError && <Problem error={save.error} />}
    </Section>
  );
}

/** Installing the CLIs and signing in to them. The button runs scripts/login.bat, which starts the provider's own sign-in. */
function CliSetup() {
  const login = useCliLogin({ watch: true });
  const { clis, script, recheck, outdated, error } = login;
  const { phase, restart } = useRestart();
  const anchor = useSetupAnchor();
  return (
    <div ref={anchor} id="setup" tabIndex={-1} className="g-anchor">
      <Section
        title={tr("CLI setup")}
        note={chinese ? "安装并登录 CLI 后即可测速。" : "Install and sign in to run speed tests."}
        action={<Button onClick={() => recheck.mutate()} disabled={recheck.isPending || !clis} data-busy={recheck.isPending}><RotateCw aria-hidden="true" />{tr("Check again")}</Button>}
      >
        {outdated ? (
          <div className="g-notice g-ask">
            <p>{tr("The app was updated while it was running. Restart it once to turn on sign-in.")}</p>
            <Button onClick={() => void restart()} disabled={phase !== "idle"} data-busy={phase !== "idle"}><RotateCw aria-hidden="true" />{tr("Restart")}</Button>
          </div>
        ) : error ? <Problem error={error} /> : <CliCards login={login} />}
        <HowToOpen clis={clis} />
        <p className="g-quiet g-login-foot">{tr("You sign in on the provider's own page. This app never sees your password; it only asks the CLI whether it is signed in.")}{script && <> {tr("The button runs")} <span className="g-path">{script}</span>{tr(", which you can also double-click.")}</>}</p>
      </Section>
    </div>
  );
}

function Collector({ diag, dataDir }: { diag: Diagnostics | undefined; dataDir: string }) {
  const qc = useQueryClient();
  const { phase, restart } = useRestart();
  const health = useQuery({ queryKey: ["health"], queryFn: api.health, refetchInterval: 5000 });
  const paused = health.data?.paused ?? false;
  const toggle = useMutation({
    mutationFn: () => (paused ? api.resume() : api.pause()),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["health"] }),
  });
  return (
    <Section
      title={tr("Collector")}
      note={tr("Closing the last dashboard window stops collection and exits the backend.")}
      action={
        <>
          <Button onClick={() => toggle.mutate()} disabled={toggle.isPending || !health.data}>
            <Swap id={String(paused)} className="is-turn">{paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}</Swap>{paused ? tr("Resume") : tr("Pause")}
          </Button>
          <Button onClick={() => void restart()} disabled={phase !== "idle" || !health.data} data-busy={phase !== "idle"}><RotateCw aria-hidden="true" />{tr("Restart")}</Button>
        </>
      }
    >
      <dl className="g-facts">
        <Fact label={tr("State")}><Swap id={String(paused)} className="capitalize">{paused ? "paused" : health.data?.collector.state ?? "N/A"}</Swap></Fact>
        <Fact label={tr("Last scan")}>{fmtRelative(health.data?.collector.last_scan_at)}</Fact>
        <Fact label={tr("Last new data")}>{fmtRelative(health.data?.collector.last_change_at)}</Fact>
        <Fact label={tr("Recorded errors")}>{fmtInt(health.data?.error_count)}</Fact>
        <Fact label={tr("Database")}>{fmtBytes(diag?.storage.db_bytes)}</Fact>
        <Fact label={tr("Schema")}>{diag ? `v${diag.schema_version}` : "N/A"}</Fact>
      </dl>
      <p className="g-quiet">{tr("Data folder")} <span className="g-path">{dataDir}</span></p>
      {toggle.isError && <p role="alert" className="g-problem">{tr("Collection could not be changed. Please try again.")}</p>}
    </Section>
  );
}

function Sources({ roots }: { roots: Diagnostics["roots"] }) {
  return (
    <Section title={tr("Data sources")} note={tr("Known product folders only. No disk-wide search, no credential files.")} flush>
      <TableFrame label={tr("Data source folders")}>
        <table className="g-table min-w-[660px]">
          <thead><tr><th>{tr("Provider")}</th><th>{tr("Source")}</th><th>{tr("Path")}</th><th className="is-num">{tr("Files")}</th><th>{tr("Status")}</th></tr></thead>
          <tbody>
            {roots.map((r) => (
              <tr key={r.path}>
                <td><span className="g-inline"><Dot provider={r.provider} />{PROVIDER_META[r.provider].label}</span></td>
                <td>{r.kind}</td>
                <td className="g-path">{r.path}</td>
                <td className="is-num">{fmtInt(r.files)}</td>
                <td><span className="g-state" data-state={r.exists ? "completed" : "missing"}>{r.exists ? "found" : "not present"}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableFrame>
    </Section>
  );
}

const CAPABILITY_STATE: Record<Capability["status"], string> = { Supported: "completed", Partial: "attention", Unverified: "unknown", Unavailable: "missing" };

function Capabilities({ items }: { items: Capability[] }) {
  return (
    <Section title={tr("Capability matrix")} note={tr("What the imported data can support, with the evidence behind it")}>
      <div className="g-split is-even">
        {providersInScope(useAiMode()).map((p) => (
          <div key={p}>
            <h3><Dot provider={p} />{PROVIDER_META[p].label}</h3>
            <ul className="g-list">
              {items.filter((c) => c.provider === p).map((c) => (
                <li key={c.capability}><div><strong>{c.capability}</strong><p>{c.evidence}</p></div><span className="g-state" data-state={CAPABILITY_STATE[c.status]}>{c.status}</span></li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}

function Coverage({ diag }: { diag: Diagnostics }) {
  const providers = providersInScope(useAiMode());
  return (
    <div className="g-split is-even">
      <Section title={tr("Monitoring coverage")} note={tr("Missing data is never shown as zero usage")}>
        <ul className="g-list">
          {diag.coverage.filter((c) => providers.includes(c.provider)).map((c) => (
            <li key={c.surface}><div><strong>{c.surface}</strong><p>{c.note}</p></div><span className="g-state" data-state={c.status === "covered" ? "completed" : "missing"}>{c.status === "covered" ? "covered" : "not covered"}</span></li>
          ))}
        </ul>
      </Section>
      <Section title={tr("Privacy")} note={tr("What this app keeps on this PC")}>
        <dl className="g-prose">
          <dt>{tr("Stored")}</dt><dd>{diag.privacy.stored}</dd>
          <dt>{tr("Never stored or exported")}</dt><dd>{diag.privacy.not_stored}</dd>
          <dt>{tr("Provider logs")}</dt><dd>{tr("Opened read-only. Never modified, moved or deleted.")}</dd>
          <dt>{tr("Network")}</dt><dd>{tr("Loopback only. Nothing is sent anywhere unless you run a Speed Test or Intelligence Test, set up a CLI or turn on update checks.")}</dd>
        </dl>
      </Section>
    </div>
  );
}

const EXPORTS = [
  { kind: "csv", granularity: "day", label: tr("Daily CSV") },
  { kind: "csv", granularity: "week", label: tr("Weekly CSV") },
  { kind: "csv", granularity: "month", label: tr("Monthly CSV") },
  { kind: "json", granularity: "day", label: tr("Daily JSON") },
] as const;

export function SettingsView() {
  const ai = useAiMode();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const diag = useQuery({ queryKey: ["diagnostics"], queryFn: api.diagnostics });
  if (settings.isLoading) return <><PageHead title={tr("Settings")} /><Loading label={tr("Loading settings")} /></>;
  const d = diag.data;
  return (
    <>
      <PageHead title={tr("Settings")}>{tr("Appearance, data sources, diagnostics and privacy")}</PageHead>
      <div className="g-settings-jumps">
        {([["setup", tr("CLI setup")], ["sources", tr("Data sources")], ["exports", tr("Exports")]] as const).map(([id, label]) => (
          <Button key={id} disabled={id !== "setup" && !d} aria-controls={id}
            onClick={() => {
              const target = document.getElementById(id);
              target?.focus({ preventScroll: true });
              target?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
            }}>{label}</Button>
        ))}
      </div>
      <Appearance />
      {settings.isError || !settings.data ? <Problem error={settings.error} /> : (
        <div className="g-split is-even">
          <DisplaySettings saved={settings.data.values} />
          <Collector diag={d} dataDir={settings.data.data_dir} />
        </div>
      )}
      <AlertSettings />
      <CliSetup />
      {diag.isLoading && <Loading label={tr("Loading diagnostics")} />}
      {diag.isError && <Problem error={diag.error} />}
      {d && (
        <>
          <div id="sources" tabIndex={-1}><Sources roots={d.roots.filter((r) => ai === "all" || r.provider === ai)} /></div>
          <Capabilities items={d.capabilities} />
          <Coverage diag={d} />
          <div id="exports" tabIndex={-1} className="g-split is-even">
            <Section title={tr("Exports")} note={tr("The same confirmed facts as the dashboard")}>
              <div className="g-actions">
                {EXPORTS.map((x) => <a key={x.label} href={exportUrl(x.kind, { granularity: x.granularity, provider: ai })} download className={buttonClass("glass", "is-download")} data-lit data-press><Download aria-hidden="true" />{x.label}</a>)}
              </div>
            </Section>
            <Section title={tr("Collector errors")} note={tr("Only a category and a line number are kept, never log content")}>
              {d.errors.length === 0 ? <p className="g-quiet">{tr("None recorded.")}</p> : (
                <ul className="g-list">{d.errors.map((e) => <li key={e.category}><div><strong className="g-path">{e.category}</strong><p>{tr("Last seen")} {fmtRelative(e.last_at)}</p></div><span className="num">{fmtInt(e.count)}</span></li>)}</ul>
              )}
            </Section>
          </div>
        </>
      )}
      <UpdateCheck />
      {ai !== "codex" && <Section title={tr("Claude enhanced timing (OpenTelemetry)")} note={tr("Not available yet")} action={<Toggle label={tr("Claude telemetry")} hideLabel checked={settings.data?.telemetry.enabled ?? false} disabled />}>
        <p className="g-quiet max-w-[75ch]">
          {tr("Claude Code's logs have no request or first-token times, so Request and Generation TPS of your real Claude tasks cannot be shown. A Speed Test measures both for one fixed prompt. This app has not changed your Claude configuration.")}
        </p>
      </Section>}
    </>
  );
}
