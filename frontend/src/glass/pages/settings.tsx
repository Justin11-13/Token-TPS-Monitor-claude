import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, LogIn, Pause, Play, RotateCw } from "lucide-react";
import { useState } from "react";
import { PROVIDER_META } from "@/components/common";
import { api, exportUrl } from "@/lib/api";
import { LOGIN_LABEL, loginStage, loginText, useCliLogin } from "@/lib/cli-login";
import { fmtBytes, fmtInt, fmtRelative } from "@/lib/format";
import { revealFrom } from "@/lib/motion";
import { useRestart } from "@/lib/restart";
import { useTheme } from "@/lib/theme";
import type { Capability, Diagnostics, SettingsValues } from "@/lib/types";
import { useUiVersion, type UiVersion } from "@/lib/ui-version";
import { TIMEZONES } from "@/pages/Settings";
import { Button, buttonClass, Dot, Fact, Loading, PageHead, Picker, Problem, Section, Segmented, Stepper, Swap, TableFrame, Toggle } from "../ui";

function Appearance() {
  const { ui, setUi } = useUiVersion();
  const { theme, toggle } = useTheme();
  return (
    <Section title="Appearance" note="Remembered in this browser. Both interfaces show the same data.">
      <div className="g-rows">
        <div>
          <span>Interface<p>Classic is the layout from before the redesign</p></span>
          <Segmented<UiVersion> label="Interface" value={ui} options={[{ value: "glass", label: "Liquid glass" }, { value: "classic", label: "Classic" }]} onChange={(v, origin) => { if (v !== ui) revealFrom(origin, () => setUi(v)); }} />
        </div>
        <div>
          <span>Theme<p>Applies to both interfaces</p></span>
          <Segmented label="Theme" value={theme} options={[{ value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} onChange={(v, origin) => { if (v !== theme) revealFrom(origin, toggle); }} />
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
  const state = save.isPending ? "Saving…" : save.isSuccess && !changed.length ? "Saved" : "Save";
  const edit = (patch: Partial<SettingsValues>) => setEdits((cur) => ({ ...cur, ...patch }));
  return (
    <Section
      title="Display and analysis"
      note="Stored in this app's local database, never in Codex or Claude configuration"
      action={<Button variant="ink" disabled={!changed.length || save.isPending} onClick={() => save.mutate()}><Swap id={state}>{state}</Swap></Button>}
    >
      <div className="g-form">
        <div className="g-field">
          <span>Display time zone</span>
          <p>Facts are stored in UTC; buckets follow this zone</p>
          <Picker label="Display time zone" value={values.display_timezone} onChange={(v) => edit({ display_timezone: v })} groups={[{ options: [...new Set([saved.display_timezone, ...TIMEZONES])].map((z) => ({ value: z, label: z })) }]} />
        </div>
        <Stepper label="Quota freshness (minutes)" hint="Older observations are shown as Stale" min={1} max={1440} step={5} value={values.quota_freshness_minutes} onChange={(v) => edit({ quota_freshness_minutes: v })} />
        <Stepper label="Benchmark sample threshold" hint="Groups below this are flagged as low-sample" min={1} max={1000} value={values.benchmark_min_samples} onChange={(v) => edit({ benchmark_min_samples: v })} />
        <Stepper label="Live window (minutes)" hint="Sessions active within this window" min={1} max={240} step={5} value={values.live_window_minutes} onChange={(v) => edit({ live_window_minutes: v })} />
      </div>
      {save.isError && <Problem error={save.error} />}
    </Section>
  );
}

const LOGIN_STATE = { checking: "unknown", missing: "missing", window: "running", in: "completed", out: "attention", unknown: "unknown" } as const;

/** Signing in with a button. It runs scripts/login.bat, which starts the provider's own sign-in. */
function CliSignIn() {
  const { clis, script, open, recheck, outdated, error } = useCliLogin();
  const { phase, restart } = useRestart();
  return (
    <Section
      title="CLI sign-in"
      note="Speed Test runs through these two CLIs. No terminal needed: the button opens a small window and your browser."
      action={<Button onClick={() => recheck.mutate()} disabled={recheck.isPending || !clis} data-busy={recheck.isPending}><RotateCw aria-hidden="true" />Check again</Button>}
    >
      {outdated ? (
        <div className="g-notice g-ask">
          <p>The app was updated while it was running. Restart it once to turn on sign-in.</p>
          <Button onClick={() => void restart()} disabled={phase !== "idle"} data-busy={phase !== "idle"}><RotateCw aria-hidden="true" />Restart</Button>
        </div>
      ) : error ? <Problem error={error} /> : (
        <div className="g-logins">
          {(["codex", "claude"] as const).map((p) => {
            const cli = clis?.[p];
            const stage = loginStage(cli);
            const { label } = PROVIDER_META[p];
            const failed = open.isError && open.variables === p ? (open.error as Error).message : null;
            const text = failed ?? loginText(p, cli);
            return (
              <div key={p} className="g-login" data-stage={stage} role="group" aria-label={`${label} sign-in`}>
                <h3><Dot provider={p} />{label}</h3>
                <Swap id={stage} className="g-state-line"><span className="g-state" data-state={LOGIN_STATE[stage]}>{LOGIN_LABEL[stage]}</span></Swap>
                <p className="g-quiet" role={failed ? "alert" : undefined}><Swap id={text}>{text}</Swap></p>
                <Button
                  variant={stage === "out" ? "ink" : "glass"}
                  onClick={() => open.mutate(p)}
                  disabled={stage === "checking" || stage === "missing" || stage === "window" || open.isPending}
                  data-busy={stage === "window"}
                >
                  {stage === "window" ? <RotateCw aria-hidden="true" /> : <LogIn aria-hidden="true" />}
                  <Swap id={stage}>{stage === "window" ? "Waiting" : stage === "in" ? "Sign in again" : `Sign in to ${label}`}</Swap>
                </Button>
              </div>
            );
          })}
        </div>
      )}
      <p className="g-quiet g-login-foot">You sign in on the provider's own page. This app never sees your password; it only asks the CLI whether it is signed in.{script && <> The button runs <span className="g-path">{script}</span>, which you can also double-click.</>}</p>
    </Section>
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
      title="Collector"
      note="Reads provider logs without changing them. Closing the dashboard does not stop it."
      action={
        <>
          <Button onClick={() => toggle.mutate()} disabled={toggle.isPending || !health.data}>
            <Swap id={String(paused)} className="is-turn">{paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}</Swap>{paused ? "Resume" : "Pause"}
          </Button>
          <Button onClick={() => void restart()} disabled={phase !== "idle" || !health.data} data-busy={phase !== "idle"}><RotateCw aria-hidden="true" />Restart</Button>
        </>
      }
    >
      <dl className="g-facts">
        <Fact label="State"><Swap id={String(paused)} className="capitalize">{paused ? "paused" : health.data?.collector.state ?? "N/A"}</Swap></Fact>
        <Fact label="Last scan">{fmtRelative(health.data?.collector.last_scan_at)}</Fact>
        <Fact label="Last new data">{fmtRelative(health.data?.collector.last_change_at)}</Fact>
        <Fact label="Recorded errors">{fmtInt(health.data?.error_count)}</Fact>
        <Fact label="Database">{fmtBytes(diag?.storage.db_bytes)}</Fact>
        <Fact label="Schema">{diag ? `v${diag.schema_version}` : "N/A"}</Fact>
      </dl>
      <p className="g-quiet">Data folder <span className="g-path">{dataDir}</span></p>
      {toggle.isError && <p role="alert" className="g-problem">Collection could not be changed. Please try again.</p>}
    </Section>
  );
}

function Sources({ roots }: { roots: Diagnostics["roots"] }) {
  return (
    <Section title="Data sources" note="Known product folders only. No disk-wide search, no credential files." flush>
      <TableFrame label="Data source folders">
        <table className="g-table min-w-[660px]">
          <thead><tr><th>Provider</th><th>Source</th><th>Path</th><th className="is-num">Files</th><th>Status</th></tr></thead>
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
    <Section title="Capability matrix" note="What the imported data can support, with the evidence behind it">
      <div className="g-split is-even">
        {(["codex", "claude"] as const).map((p) => (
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
  return (
    <div className="g-split is-even">
      <Section title="Monitoring coverage" note="Missing data is never shown as zero usage">
        <ul className="g-list">
          {diag.coverage.map((c) => (
            <li key={c.surface}><div><strong>{c.surface}</strong><p>{c.note}</p></div><span className="g-state" data-state={c.status === "covered" ? "completed" : "missing"}>{c.status === "covered" ? "covered" : "not covered"}</span></li>
          ))}
        </ul>
      </Section>
      <Section title="Privacy" note="What this app keeps on this PC">
        <dl className="g-prose">
          <dt>Stored</dt><dd>{diag.privacy.stored}</dd>
          <dt>Never stored or exported</dt><dd>{diag.privacy.not_stored}</dd>
          <dt>Provider logs</dt><dd>Opened read-only. Never modified, moved or deleted.</dd>
          <dt>Network</dt><dd>Loopback only. Nothing is sent anywhere unless you run a Speed Test or sign in to a CLI.</dd>
        </dl>
      </Section>
    </div>
  );
}

const EXPORTS = [
  { kind: "csv", granularity: "day", label: "Daily CSV" },
  { kind: "csv", granularity: "week", label: "Weekly CSV" },
  { kind: "csv", granularity: "month", label: "Monthly CSV" },
  { kind: "json", granularity: "day", label: "Daily JSON" },
] as const;

export function SettingsView() {
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const diag = useQuery({ queryKey: ["diagnostics"], queryFn: api.diagnostics });
  if (settings.isLoading) return <><PageHead title="Settings" /><Loading label="Loading settings" /></>;
  const d = diag.data;
  return (
    <>
      <PageHead title="Settings">Appearance, data sources, diagnostics and privacy</PageHead>
      <Appearance />
      {settings.isError || !settings.data ? <Problem error={settings.error} /> : (
        <div className="g-split is-even">
          <DisplaySettings saved={settings.data.values} />
          <Collector diag={d} dataDir={settings.data.data_dir} />
        </div>
      )}
      <CliSignIn />
      {diag.isLoading && <Loading label="Loading diagnostics" />}
      {diag.isError && <Problem error={diag.error} />}
      {d && (
        <>
          <Sources roots={d.roots} />
          <Capabilities items={d.capabilities} />
          <Coverage diag={d} />
          <div className="g-split is-even">
            <Section title="Exports" note="The same confirmed facts as the dashboard">
              <div className="g-actions">
                {EXPORTS.map((x) => <a key={x.label} href={exportUrl(x.kind, { granularity: x.granularity })} download className={buttonClass("glass", "is-download")} data-lit data-press><Download aria-hidden="true" />{x.label}</a>)}
              </div>
            </Section>
            <Section title="Collector errors" note="Only a category and a line number are kept, never log content">
              {d.errors.length === 0 ? <p className="g-quiet">None recorded.</p> : (
                <ul className="g-list">{d.errors.map((e) => <li key={e.category}><div><strong className="g-path">{e.category}</strong><p>Last seen {fmtRelative(e.last_at)}</p></div><span className="num">{fmtInt(e.count)}</span></li>)}</ul>
              )}
            </Section>
          </div>
        </>
      )}
      <Section title="Claude enhanced timing (OpenTelemetry)" note="Opt-in, local loopback only" action={<Toggle label="Claude telemetry" hideLabel checked={settings.data?.telemetry.enabled ?? false} disabled />}>
        <p className="g-quiet max-w-[75ch]">
          Request speed, first-token time and Generation TPS for Claude need Claude Code's own telemetry pointed at this app's local
          collector. It is {settings.data?.telemetry.enabled ? "on" : "off"}, and this app has not changed your Claude configuration.
        </p>
      </Section>
    </>
  );
}
