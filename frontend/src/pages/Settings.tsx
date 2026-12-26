import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CircleSlash, FolderOpen, LogIn, PanelsTopLeft, Pause, Play, RotateCw, ShieldCheck, XCircle } from "lucide-react";
import { useState } from "react";
import { ErrorState, Loading, Note, PageHeader, Panel, PROVIDER_META, ProviderDot } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api, exportUrl } from "@/lib/api";
import { LOGIN_LABEL, loginStage, loginText, useCliLogin } from "@/lib/cli-login";
import { revealFrom } from "@/lib/motion";
import { useRestart } from "@/lib/restart";
import { useUiVersion } from "@/lib/ui-version";
import { fmtBytes, fmtInt, fmtRelative } from "@/lib/format";
import type { Capability, SettingsValues } from "@/lib/types";
import { cn } from "@/lib/utils";

export const TIMEZONES = [
  "Asia/Kuala_Lumpur",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Kolkata",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Los_Angeles",
  "UTC",
];

const CAP_STYLE: Record<Capability["status"], string> = {
  Supported: "text-measured bg-measured/10 ring-measured/25",
  Partial: "text-partial bg-partial/10 ring-partial/25",
  Unavailable: "text-unavailable bg-unavailable/10 ring-unavailable/20",
  Unverified: "text-estimated bg-estimated/10 ring-estimated/25",
};

function NumberField({ label, hint, value, onChange, min, max }: { label: string; hint: string; value: number; onChange: (v: number) => void; min: number; max: number }) {
  return (
    <label className="block">
      <div className="text-xs font-medium">{label}</div>
      <div className="mb-1.5 text-[11px] text-muted-foreground">{hint}</div>
      <Input type="number" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="h-8 w-32 rounded-lg" />
    </label>
  );
}

function DisplaySettings({ initial }: { initial: SettingsValues }) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<SettingsValues>(initial);
  const save = useMutation({
    mutationFn: (v: Partial<SettingsValues>) => api.updateSettings(v),
    onSuccess: () => void qc.invalidateQueries(),
  });
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  return (
    <Panel
      title="Display & analysis"
      description="Stored in this app's local database — never in Codex or Claude configuration"
      action={
        <Button size="sm" className="h-7 rounded-lg" disabled={!dirty || save.isPending} onClick={() => save.mutate(draft)}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <div className="text-xs font-medium">Display time zone</div>
          <div className="mb-1.5 text-[11px] text-muted-foreground">Facts are stored in UTC; buckets follow this zone</div>
          <select
            className="h-8 w-full rounded-lg border bg-card px-2 text-xs"
            value={draft.display_timezone}
            onChange={(e) => setDraft({ ...draft, display_timezone: e.target.value })}
          >
            {[...new Set([draft.display_timezone, ...TIMEZONES])].map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </label>
        <NumberField label="Quota freshness (minutes)" hint="Older observations are shown as Stale" min={1} max={1440} value={draft.quota_freshness_minutes} onChange={(v) => setDraft({ ...draft, quota_freshness_minutes: v })} />
        <NumberField label="Benchmark sample threshold" hint="Groups below this are flagged as low-sample" min={1} max={1000} value={draft.benchmark_min_samples} onChange={(v) => setDraft({ ...draft, benchmark_min_samples: v })} />
        <NumberField label="Live window (minutes)" hint="Sessions active within this window" min={1} max={240} value={draft.live_window_minutes} onChange={(v) => setDraft({ ...draft, live_window_minutes: v })} />
      </div>
      {save.isError && <ErrorState error={save.error} className="mt-3" />}
      {save.isSuccess && !dirty && <p className="mt-3 text-xs text-measured">Saved.</p>}
    </Panel>
  );
}

/** Signing in with a button. It runs scripts/login.bat, which starts the provider's own sign-in. */
function CliSignIn() {
  const { clis, script, open, recheck, outdated, error } = useCliLogin();
  return (
    <Panel
      title="CLI sign-in"
      description="Speed Test runs through these two CLIs. No terminal needed: the button opens a small window and your browser."
      action={
        <Button variant="outline" size="sm" className="h-7 rounded-lg" onClick={() => recheck.mutate()} disabled={recheck.isPending || !clis}>
          <RotateCw className={cn("size-3.5", recheck.isPending && "animate-spin")} /> Check again
        </Button>
      }
    >
      {outdated ? <p className="text-xs text-partial">The app was updated while it was running. Press Restart above once to turn on sign-in.</p> : error ? <ErrorState error={error} /> : (
        <div className="grid gap-3 sm:grid-cols-2">
          {(["codex", "claude"] as const).map((p) => {
            const cli = clis?.[p];
            const stage = loginStage(cli);
            const { label } = PROVIDER_META[p];
            const failed = open.isError && open.variables === p ? (open.error as Error).message : null;
            return (
              <div key={p} role="group" aria-label={`${label} sign-in`} className="flex flex-wrap items-center gap-3 rounded-xl border bg-secondary/30 px-3 py-2.5">
                <div className="min-w-0 flex-1 basis-40 text-xs">
                  <div className="flex items-center gap-2 font-medium">
                    <ProviderDot provider={p} /> {label}
                    <span className={cn("font-normal", stage === "in" ? "text-measured" : stage === "out" ? "text-partial" : "text-muted-foreground")}>{LOGIN_LABEL[stage]}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-muted-foreground" role={failed ? "alert" : undefined}>{failed ?? loginText(p, cli)}</p>
                </div>
                <Button
                  size="sm"
                  variant={stage === "out" ? "default" : "outline"}
                  className="h-7 rounded-lg"
                  onClick={() => open.mutate(p)}
                  disabled={stage === "checking" || stage === "missing" || stage === "window" || open.isPending}
                >
                  <LogIn className="size-3.5" /> {stage === "window" ? "Waiting" : stage === "in" ? "Sign in again" : `Sign in to ${label}`}
                </Button>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-3 text-[11px] text-muted-foreground">
        You sign in on the provider's own page. This app never sees your password; it only asks the CLI whether it is signed in.
        {script && <> The button runs <span className="font-mono break-all">{script}</span>, which you can also double-click.</>}
      </p>
    </Panel>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const diag = useQuery({ queryKey: ["diagnostics"], queryFn: api.diagnostics });
  const health = useQuery({ queryKey: ["health"], queryFn: api.health, refetchInterval: 5000 });
  const { phase: restartPhase, restart } = useRestart();
  const { setUi } = useUiVersion();
  const toggleCollect = useMutation({
    mutationFn: (pause: boolean) => (pause ? api.pause() : api.resume()),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["health"] }),
  });

  if (settings.isLoading) return <Loading />;
  if (settings.isError || !settings.data) return <ErrorState error={settings.error} />;
  const paused = health.data?.paused ?? false;

  return (
    <div className="space-y-5">
      <PageHeader title="Settings" subtitle="This app's own settings, data sources, diagnostics and privacy" />

      <div className="grid gap-4 lg:grid-cols-2">
        <DisplaySettings key={JSON.stringify(settings.data.values)} initial={settings.data.values} />

        <Panel
          title="Collector"
          description="Reads provider logs read-only; closing the dashboard does not stop collection"
          action={
            <>
              <Button variant="outline" size="sm" className="h-7 rounded-lg" onClick={() => toggleCollect.mutate(!paused)} disabled={toggleCollect.isPending}>
                {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
                {paused ? "Resume" : "Pause"}
              </Button>
              <Button variant="outline" size="sm" className="h-7 rounded-lg" onClick={() => void restart()} disabled={restartPhase !== "idle" || !health.data}>
                <RotateCw className="size-3.5" /> Restart
              </Button>
            </>
          }
        >
          <div className="grid flex-1 auto-rows-fr grid-cols-2 gap-3 text-xs">
            {[
              ["State", paused ? "paused" : health.data?.collector.state ?? "—"],
              ["Last scan", fmtRelative(health.data?.collector.last_scan_at)],
              ["Last new data", fmtRelative(health.data?.collector.last_change_at)],
              ["Recorded errors", fmtInt(health.data?.error_count)],
              ["Database", fmtBytes(diag.data?.storage.db_bytes)],
              ["Schema", `v${diag.data?.schema_version ?? "?"}`],
            ].map(([k, v]) => (
              <div key={k} className="rounded-xl border bg-secondary/30 px-3 py-2">
                <div className="text-[10.5px] tracking-wide text-muted-foreground uppercase">{k}</div>
                <div className={cn("mt-0.5 font-medium", k === "State" && "capitalize")}>{v}</div>
              </div>
            ))}
          </div>
          <div className="mt-3 flex min-w-0 items-start gap-2 text-[11px] text-muted-foreground">
            <FolderOpen className="mt-0.5 size-3.5 shrink-0" /> <span className="min-w-0 break-all font-mono">{settings.data?.data_dir}</span>
          </div>
        </Panel>
      </div>

      <CliSignIn />

      <Panel
        title="Interface"
        description="Both versions show the same data; your choice is remembered in this browser"
        action={
          <Button size="sm" className="h-7 rounded-lg" onClick={(e) => revealFrom(e.currentTarget, () => setUi("glass"))}>
            <PanelsTopLeft className="size-3.5" /> Use new interface
          </Button>
        }
      >
        <p className="text-xs text-muted-foreground">You are using the classic interface.</p>
      </Panel>

      <Panel title="Data sources" description="Known product folders only — no disk-wide search, no credential files" bodyClassName="px-0 pb-2">
        <div className="min-w-0 overflow-x-auto" role="region" aria-label="Data source folders" tabIndex={0}>
          <table className="w-full min-w-[640px] text-xs">
            <thead>
              <tr className="border-b text-left text-[10.5px] tracking-wide text-muted-foreground uppercase">
                <th className="px-5 py-2 font-medium">Provider</th>
                <th className="px-2 py-2 font-medium">Source</th>
                <th className="px-2 py-2 font-medium">Path</th>
                <th className="px-2 py-2 text-right font-medium">Files</th>
                <th className="px-5 py-2 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {(diag.data?.roots ?? []).map((r) => (
                <tr key={r.path} className="border-b border-border/50 last:border-0">
                  <td className="px-5 py-2">
                    <span className="flex items-center gap-2">
                      <ProviderDot provider={r.provider} /> {PROVIDER_META[r.provider].label}
                    </span>
                  </td>
                  <td className="px-2 py-2 text-muted-foreground">{r.kind}</td>
                  <td className="px-2 py-2 font-mono text-[11px]">{r.path}</td>
                  <td className="num px-2 py-2 text-right">{fmtInt(r.files)}</td>
                  <td className="px-5 py-2 text-right">
                    {r.exists ? (
                      <span className="inline-flex items-center gap-1 text-measured">
                        <CheckCircle2 className="size-3.5" /> found
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <CircleSlash className="size-3.5" /> not present
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Capability matrix" description="What the imported data can support — backed by evidence counts" bodyClassName="px-0 pb-2">
        <div className="grid md:grid-cols-2 md:divide-x md:divide-border/50">
          {(["codex", "claude"] as const).map((p) => (
            <div key={p} className="flex flex-col">
              <div className="flex items-center gap-2 px-5 pt-1 pb-2 text-xs font-semibold">
                <ProviderDot provider={p} /> {PROVIDER_META[p].label}
              </div>
              <div className="flex-1 divide-y divide-border/50">
                {(diag.data?.capabilities ?? [])
                  .filter((c) => c.provider === p)
                  .map((c) => (
                    <div key={c.capability} className="flex items-start justify-between gap-3 px-5 py-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-medium">{c.capability}</div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">{c.evidence}</div>
                      </div>
                      <span className={cn("shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wide uppercase ring-1 ring-inset", CAP_STYLE[c.status])}>
                        {c.status}
                      </span>
                    </div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Monitoring coverage" description="Missing data is never shown as zero usage">
          <div className="flex flex-1 flex-col justify-between gap-2.5">
            {(diag.data?.coverage ?? []).map((c) => (
              <div key={c.surface} className="flex items-start gap-2 text-xs">
                {c.status === "covered" ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-measured" /> : <XCircle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                <div>
                  <div className={cn("font-medium", c.status !== "covered" && "text-muted-foreground")}>{c.surface}</div>
                  <div className="text-[11px] text-muted-foreground">{c.note}</div>
                </div>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Privacy" description="What this app keeps on this PC">
          <div className="flex flex-1 flex-col justify-between gap-2.5 text-xs">
            {[
              { icon: ShieldCheck, tone: "text-measured", title: "Stored", text: diag.data?.privacy.stored },
              { icon: XCircle, tone: "text-destructive", title: "Never stored or exported", text: diag.data?.privacy.not_stored },
              { icon: ShieldCheck, tone: "text-measured", title: "Provider logs", text: "Opened read-only; never modified, moved or deleted." },
              { icon: ShieldCheck, tone: "text-measured", title: "Network", text: "Loopback only. Nothing is sent anywhere unless you run a Speed Test." },
            ].map(({ icon: Icon, tone, title, text }) => (
              <div key={title} className="flex gap-2">
                <Icon className={cn("mt-0.5 size-3.5 shrink-0", tone)} />
                <div>
                  <div className="font-medium">{title}</div>
                  <div className="text-[11px] text-muted-foreground">{text}</div>
                </div>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title="Exports & errors" description="Same confirmed facts as the dashboard">
          <div className="grid grid-cols-2 gap-2">
            {(["day", "week", "month"] as const).map((g) => (
              <Button key={g} asChild variant="outline" size="sm" className="h-8 rounded-lg">
                <a href={exportUrl("csv", { granularity: g })} download>
                  {g === "day" ? "Daily" : g === "week" ? "Weekly" : "Monthly"} CSV
                </a>
              </Button>
            ))}
            <Button asChild variant="outline" size="sm" className="h-8 rounded-lg">
              <a href={exportUrl("json", { granularity: "day" })} download>
                Daily JSON
              </a>
            </Button>
          </div>
          <div className="mt-4 flex flex-1 flex-col rounded-xl border bg-secondary/25 p-3 text-xs">
            <div className="mb-2 font-medium">Collector errors</div>
            {(diag.data?.errors ?? []).length === 0 ? (
              <div className="flex flex-1 items-center justify-center gap-2 text-muted-foreground">
                <CheckCircle2 className="size-3.5 text-measured" /> None recorded
              </div>
            ) : (
              <ul className="space-y-1">
                {diag.data?.errors.map((e) => (
                  <li key={e.category} className="flex justify-between">
                    <span className="font-mono text-[11px]">{e.category}</span>
                    <span className="text-muted-foreground">
                      {fmtInt(e.count)} · {fmtRelative(e.last_at)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Panel>
      </div>

      <Panel title="Claude enhanced timing (OpenTelemetry)" description="Opt-in, local loopback only">
        <div className="flex items-start justify-between gap-6 text-xs">
          <p className="max-w-3xl text-muted-foreground">
            Request-level TPS, TTFT and Generation TPS for Claude require Claude Code's own telemetry to be pointed at this app's
            local collector. It is <span className="font-medium text-foreground">off</span>; nothing in your Claude configuration
            has been changed.
          </p>
          <Switch checked={settings.data?.telemetry.enabled ?? false} disabled aria-label="Claude telemetry (disabled)" />
        </div>
      </Panel>
      <Note>Error records contain only a category and a line number — never log content.</Note>
    </div>
  );
}
