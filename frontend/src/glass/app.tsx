import { tr, chinese, switchLanguage } from "@/lib/language";
import {
  ChevronLeft, Moon, Pause, Play, RotateCw, SlidersHorizontal, Sun,
} from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useEffect, useLayoutEffect } from "react";
import { NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import { PROVIDER_META } from "@/components/common";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBackendStatus } from "@/hooks/useBackendStatus";
import type { LinkState } from "@/hooks/useLiveUpdates";
import { useScopeOptions, useWarmScopeOptions } from "@/hooks/useScopeOptions";
import { useFilters } from "@/lib/filters";
import { fmtBytes, fmtRelative } from "@/lib/format";
import { revealFrom } from "@/lib/motion";
import { NAV } from "@/lib/nav";
import { useTheme } from "@/lib/theme";
import type { ProviderFilter } from "@/lib/types";
import { startPointerLight } from "./liquid";
import { startWheelMotion } from "./wheel-motion";
import { AnalyticsView } from "./pages/analytics";
import { BenchmarkView } from "./pages/benchmark";
import { IntelligencePage } from "./pages/intelligence";
import { LibraryPage } from "./pages/library";
import { LiveView } from "./pages/live";
import { QuotaHistoryPage } from "./pages/quota-history";
import { OverviewView } from "./pages/overview";
import { SessionsView } from "./pages/sessions";
import { SettingsView } from "./pages/settings";
import { SpeedView } from "./pages/speed";
import { UpdateNotice } from "./update-check";
import { Dot, Button, Lens, Pane, Picker, Segmented, Swap, type Option } from "./ui";

const PROVIDERS: Option<ProviderFilter>[] = [
  { value: "all", label: tr("All") },
  { value: "codex", label: "Codex", dot: "codex" },
  { value: "claude", label: "Claude", dot: "claude" },
];

const pageIndex = (pathname: string) => Math.max(0, NAV.findIndex((item) => item.to === pathname));

/** Where the two lights rest on each page: [x, y, scale] in viewport percent. Blue is Codex, amber is Claude. */
const LIGHTS: { codex: [number, number, number]; claude: [number, number, number] }[] = [
  { codex: [14, 34, 1], claude: [78, 62, 0.92] },
  { codex: [70, 12, 0.8], claude: [30, 78, 1.05] },
  { codex: [40, 70, 1.1], claude: [92, 18, 0.75] },
  { codex: [88, 58, 0.95], claude: [18, 16, 0.85] },
  { codex: [64, 24, 0.95], claude: [36, 76, 0.95] },
  { codex: [76, 20, 1], claude: [20, 80, 0.85] },
  { codex: [68, 12, 1.05], claude: [18, 64, 0.7] },
  { codex: [8, 82, 0.95], claude: [88, 30, 0.8] },
  { codex: [80, 84, 0.85], claude: [12, 28, 0.9] },
];

function Lights({ page, scope }: { page: number; scope: ProviderFilter }) {
  return (
    <div className="g-lights" aria-hidden="true">
      {(["codex", "claude"] as const).map((p) => {
        const [x, y, scale] = LIGHTS[page][p];
        const alone = scope === p;
        const off = scope !== "all" && !alone;
        return (
          <span
            key={p}
            data-provider={p}
            style={{
              transform: `translate(${alone ? (x + 50) / 2 : x}vw, ${y}vh) translate(-50%, -50%) scale(${off ? scale * 0.4 : alone ? scale * 1.3 : scale})`,
              opacity: off ? 0 : 1,
            }}
          />
        );
      })}
    </div>
  );
}

function MainNav() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return (
    <nav className="g-nav" aria-label={tr("Main navigation")} data-lit>
      <Pane />
      <div className="g-nav-items">
        <Lens current={pathname} />
        {NAV.map(({ to, label, short, icon: Icon }) => (
          <NavLink
            key={to}
            to={{ pathname: to, search }}
            onClick={(event) => {
              // A filter can update history before React commits the new link href.
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              const latest = window.location.search;
              if (latest === search) return;
              event.preventDefault();
              void navigate({ pathname: to, search: latest }, { replace: to === window.location.pathname });
            }}
            end={to === "/"}
            aria-label={label}
            data-current={pageIndex(pathname) === pageIndex(to)}
            data-press
            className="g-nav-item"
          >
            {to === "/" && pathname.startsWith("/quota-history/")
              ? <ChevronLeft className="g-nav-back" aria-hidden="true" />
              : <Icon aria-hidden="true" />}
            <span data-text={short}>{short}</span>
          </NavLink>
        ))}
      </div>
    </nav>
  );
}

/** Mounted with the popover, so the option lists load only when they are needed. */
function FilterFields() {
  const { filters, setFilter } = useFilters();
  const { projects, models, loadingProjects, loadingModels } = useScopeOptions(filters);
  return (
    <>
      <div className="g-field">
        <span>{tr("Project")}</span>
        <Picker
          loading={loadingProjects}
          label={tr("Project")}
          value={filters.project ?? "__all"}
          onChange={(v) => setFilter("project", v === "__all" ? null : v)}
          groups={[{ options: [{ value: "__all", label: tr("All projects") }, ...projects.map((p) => ({ value: p.project, label: p.project }))] }]}
        />
      </div>
      <div className="g-field">
        <span>{tr("Model")}</span>
        <Picker
          loading={loadingModels}
          label={tr("Model")}
          value={filters.model ?? "__all"}
          onChange={(v) => setFilter("model", v === "__all" ? null : v)}
          groups={[
            { options: [{ value: "__all", label: tr("All models") }] },
            ...(["codex", "claude"] as const).filter((p) => filters.provider === "all" || filters.provider === p).map((p) => ({
              label: PROVIDER_META[p].label,
              options: models.filter((m) => m.provider === p).map((m) => ({ value: m.model as string, label: m.model as string })),
            })),
            { options: [{ value: "__unknown__", label: tr("Unknown model") }] },
          ]}
        />
      </div>
    </>
  );
}

function FilterPopover() {
  const { ai, filters, resetFilters } = useFilters();
  const warm = useWarmScopeOptions(filters);
  const scoped = Number(Boolean(filters.project)) + Number(Boolean(filters.model));
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="g-chrome-button" aria-label={tr("Filters")} onFocus={warm} onPointerEnter={warm} data-press data-active={scoped > 0}>
          <SlidersHorizontal aria-hidden="true" />
          <span className="g-wide-only">{tr("Filters")}</span>
          {scoped > 0 && <Swap id={String(scoped)} className="g-count">{scoped}</Swap>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="g-pop g-filters" sideOffset={14} align="end" collisionPadding={12} aria-label={tr("Filters")}>
          <Pane kind="pop" />
          <FilterFields />
          <Button variant="quiet" disabled={!scoped && filters.provider === ai} onClick={resetFilters}>{tr("Reset filters")}</Button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function StatusMenu({ link }: { link: LinkState }) {
  const { health, collector: c, importing, paused, tone, label, toggle, restart, restarting } = useBackendStatus(link);
  const down = !health.data || health.isError;
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button type="button" className="g-chrome-button" aria-label={`Backend status: ${label}`} data-press>
          <span className="g-pulse" data-tone={tone} aria-hidden="true" />
          <Swap id={label} className="g-wide-only">{label}</Swap>
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="g-pop g-status" sideOffset={14} align="end" collisionPadding={12}>
          <Pane kind="pop" />
          {c && !health.isError ? (
            <dl>
              <div><dt>{tr("Collector")}</dt><dd className="capitalize">{paused ? "paused" : c.state}</dd></div>
              <div><dt>{tr("Last scan")}</dt><dd>{fmtRelative(c.last_scan_at)}</dd></div>
              <div><dt>{tr("New data")}</dt><dd>{fmtRelative(c.last_change_at)}</dd></div>
              {importing && <div><dt>{tr("Importing")}</dt><dd>{c.files_done}/{c.files_total} files, {fmtBytes(c.bytes_done)} of {fmtBytes(c.bytes_total)}</dd></div>}
              <div><dt>{tr("Updates")}</dt><dd>{link === "live" ? tr("WebSocket connected") : tr("Reconnecting (REST still works)")}</dd></div>
              <div><dt>{tr("Instance")}</dt><dd>{health.data?.instance_id.slice(0, 8)}</dd></div>
            </dl>
          ) : (
            <p>{tr("The backend is not running. Open the AI Usage Monitor desktop shortcut, or run scripts\\start.ps1.")}</p>
          )}
          {toggle.isError && <p role="alert" className="g-problem">{tr("Collection could not be changed. Please try again.")}</p>}
          <DropdownMenu.Item className="g-menu-item" disabled={down || toggle.isPending} onSelect={() => toggle.mutate(!paused)}>
            {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}{paused ? tr("Resume collection") : tr("Pause collection")}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="g-menu-item" disabled={down || restarting} onSelect={() => void restart()}>
            <RotateCw aria-hidden="true" />{tr("Restart backend")}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Bar({ link }: { link: LinkState }) {
  const { ai, filters, setFilter } = useFilters();
  const { theme, toggle } = useTheme();
  return (
    <header className="g-bar" aria-label={tr("Application header")} data-lit>
      <Pane />
      {ai === "all" ? <Segmented label={tr("Provider")} value={filters.provider} options={PROVIDERS} onChange={(v) => setFilter("provider", v)} className="is-bare" /> : <span className="g-inline g-ai-label"><Dot provider={ai} />{PROVIDER_META[ai].label}</span>}
      <span className="g-bar-rule" aria-hidden="true" />
      <FilterPopover />
      <StatusMenu link={link} />
      <button type="button" className="g-chrome-button is-icon" data-press onClick={switchLanguage} aria-label={chinese ? "Switch to English" : "切换到简体中文"} title={chinese ? "English" : "简体中文"}>{chinese ? "EN" : "中"}</button>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="g-chrome-button is-icon" aria-label={tr("Toggle theme")} aria-pressed={theme === "dark"} data-press onClick={(e) => revealFrom(e.currentTarget, toggle)}>
            <Swap id={theme} className="is-turn">{theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}</Swap>
          </button>
        </TooltipTrigger>
        <TooltipContent sideOffset={10}>{theme === "dark" ? tr("Light theme") : tr("Dark theme")}</TooltipContent>
      </Tooltip>
    </header>
  );
}

export function GlassApp({ link }: { link: LinkState }) {
  const { filters } = useFilters();
  const { pathname } = useLocation();
  useLayoutEffect(() => { window.scrollTo({ top: 0, behavior: "instant" }); }, [pathname]);
  useEffect(startPointerLight, []);
  useEffect(startWheelMotion, []);
  return (
    <div className="g-app">
      <Lights page={pageIndex(pathname)} scope={filters.provider} />
      <a className="g-skip" href="#main-content">{tr("Skip to content")}</a>
      <div className="g-column">
        <div className="g-top">
          <MainNav />
          <Bar link={link} />
        </div>
        <main id="main-content" tabIndex={-1} className="g-main">
          <UpdateNotice />
          <div key={pathname} className="g-page">
            <Routes>
              <Route path="/" element={<OverviewView />} />
              <Route path="/quota-history/:provider/:minutes/:limitId" element={<QuotaHistoryPage />} />
              <Route path="/live" element={<LiveView />} />
              <Route path="/analytics" element={<AnalyticsView />} />
              <Route path="/benchmark" element={<BenchmarkView />} />
              <Route path="/speedtest" element={<SpeedView />} />
              <Route path="/intelligence" element={<IntelligencePage />} />
              <Route path="/library" element={<LibraryPage />} />
              <Route path="/sessions" element={<SessionsView />} />
              <Route path="/settings" element={<SettingsView />} />
              <Route path="*" element={<OverviewView />} />
            </Routes>
          </div>
        </main>
        <footer className="g-footer">{chinese ? "数据保留在本机，仅读取日志，不做修改。" : "Data stays on this device. Logs are read only."}</footer>
      </div>
    </div>
  );
}
