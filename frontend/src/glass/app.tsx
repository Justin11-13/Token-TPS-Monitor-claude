import {
  Moon, Pause, PanelBottom, Play, RotateCw, SlidersHorizontal, Sun,
} from "lucide-react";
import { DropdownMenu, Popover } from "radix-ui";
import { useEffect, useLayoutEffect, useState } from "react";
import { NavLink, Route, Routes, useLocation, type Location } from "react-router";
import { NAV } from "@/components/layout";
import { PROVIDER_META } from "@/components/common";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useBackendStatus } from "@/hooks/useBackendStatus";
import type { LinkState } from "@/hooks/useLiveUpdates";
import { useScopeOptions } from "@/hooks/useScopeOptions";
import { useFilters } from "@/lib/filters";
import { fmtBytes, fmtRelative } from "@/lib/format";
import { reducedMotion, revealFrom } from "@/lib/motion";
import { useTheme } from "@/lib/theme";
import type { ProviderFilter } from "@/lib/types";
import { useUiVersion } from "@/lib/ui-version";
import { startPointerLight } from "./liquid";
import { AnalyticsView } from "./pages/analytics";
import { BenchmarkView } from "./pages/benchmark";
import { LiveView } from "./pages/live";
import { OverviewView } from "./pages/overview";
import { SessionsView } from "./pages/sessions";
import { SettingsView } from "./pages/settings";
import { SpeedView } from "./pages/speed";
import { Button, Lens, Pane, Picker, Segmented, Swap, type Option } from "./ui";

const LEAVE_MS = 130;

const PROVIDERS: Option<ProviderFilter>[] = [
  { value: "all", label: "All" },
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

/** Holds the old page for a short exit, then swaps. Filter changes on the same page apply immediately. */
function usePageTurn(): { shown: Location; leaving: boolean; direction: "forward" | "back" } {
  const location = useLocation();
  const [view, setView] = useState<{ location: Location; direction: "forward" | "back" }>({ location, direction: "forward" });
  const leaving = view.location.pathname !== location.pathname;
  if (!leaving && view.location !== location) setView({ ...view, location });
  useEffect(() => {
    if (!leaving) return;
    const turn = () => setView((v) => ({
      location,
      direction: pageIndex(location.pathname) >= pageIndex(v.location.pathname) ? "forward" : "back",
    }));
    const timer = window.setTimeout(turn, reducedMotion() ? 0 : LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [leaving, location]);
  // Each destination starts at its heading, including on browser back/forward.
  useLayoutEffect(() => { window.scrollTo({ top: 0, behavior: "instant" }); }, [view.location.pathname]);
  return {
    shown: view.location,
    leaving,
    direction: leaving ? (pageIndex(location.pathname) >= pageIndex(view.location.pathname) ? "forward" : "back") : view.direction,
  };
}

function MainNav() {
  const { pathname, search } = useLocation();
  return (
    <nav className="g-nav" aria-label="Main navigation" data-lit>
      <Pane />
      <div className="g-nav-items">
        <Lens current={pathname} />
        {NAV.map(({ to, label, short, icon: Icon }) => (
          <NavLink
            key={to}
            to={{ pathname: to, search }}
            end={to === "/"}
            aria-label={label}
            data-current={pageIndex(pathname) === pageIndex(to)}
            data-press
            className="g-nav-item"
          >
            <Icon aria-hidden="true" />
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
  const { projects, models } = useScopeOptions(filters);
  return (
    <>
      <div className="g-field">
        <span>Project</span>
        <Picker
          label="Project"
          value={filters.project ?? "__all"}
          onChange={(v) => setFilter("project", v === "__all" ? null : v)}
          groups={[{ options: [{ value: "__all", label: "All projects" }, ...projects.map((p) => ({ value: p.project, label: p.project }))] }]}
        />
      </div>
      <div className="g-field">
        <span>Model</span>
        <Picker
          label="Model"
          value={filters.model ?? "__all"}
          onChange={(v) => setFilter("model", v === "__all" ? null : v)}
          groups={[
            { options: [{ value: "__all", label: "All models" }] },
            ...(["codex", "claude"] as const).map((p) => ({
              label: PROVIDER_META[p].label,
              options: models.filter((m) => m.provider === p).map((m) => ({ value: m.model as string, label: m.model as string })),
            })),
            { options: [{ value: "__unknown__", label: "Unknown model" }] },
          ]}
        />
      </div>
    </>
  );
}

function FilterPopover() {
  const { filters, resetFilters } = useFilters();
  const scoped = Number(Boolean(filters.project)) + Number(Boolean(filters.model));
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="g-chrome-button" aria-label="Filters" data-press data-active={scoped > 0}>
          <SlidersHorizontal aria-hidden="true" />
          <span className="g-wide-only">Filters</span>
          {scoped > 0 && <Swap id={String(scoped)} className="g-count">{scoped}</Swap>}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="g-pop g-filters" sideOffset={14} align="end" collisionPadding={12} aria-label="Filters">
          <Pane kind="pop" />
          <FilterFields />
          <Button variant="quiet" disabled={!scoped && filters.provider === "all"} onClick={resetFilters}>Reset filters</Button>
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
              <div><dt>Collector</dt><dd className="capitalize">{paused ? "paused" : c.state}</dd></div>
              <div><dt>Last scan</dt><dd>{fmtRelative(c.last_scan_at)}</dd></div>
              <div><dt>New data</dt><dd>{fmtRelative(c.last_change_at)}</dd></div>
              {importing && <div><dt>Importing</dt><dd>{c.files_done}/{c.files_total} files, {fmtBytes(c.bytes_done)} of {fmtBytes(c.bytes_total)}</dd></div>}
              <div><dt>Updates</dt><dd>{link === "live" ? "WebSocket connected" : "Reconnecting (REST still works)"}</dd></div>
              <div><dt>Instance</dt><dd>{health.data?.instance_id.slice(0, 8)}</dd></div>
            </dl>
          ) : (
            <p>The backend is not running. Open the AI Usage Monitor desktop shortcut, or run scripts\start.ps1.</p>
          )}
          {toggle.isError && <p role="alert" className="g-problem">Collection could not be changed. Please try again.</p>}
          <DropdownMenu.Item className="g-menu-item" disabled={down || toggle.isPending} onSelect={() => toggle.mutate(!paused)}>
            {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}{paused ? "Resume collection" : "Pause collection"}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="g-menu-item" disabled={down || restarting} onSelect={() => void restart()}>
            <RotateCw aria-hidden="true" />Restart backend
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Bar({ link }: { link: LinkState }) {
  const { filters, setFilter } = useFilters();
  const { theme, toggle } = useTheme();
  const { setUi } = useUiVersion();
  return (
    <header className="g-bar" aria-label="Application header" data-lit>
      <Pane />
      <Segmented label="Provider" value={filters.provider} options={PROVIDERS} onChange={(v) => setFilter("provider", v)} className="is-bare" />
      <span className="g-bar-rule" aria-hidden="true" />
      <FilterPopover />
      <StatusMenu link={link} />
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="g-chrome-button is-icon" aria-label="Toggle theme" aria-pressed={theme === "dark"} data-press onClick={(e) => revealFrom(e.currentTarget, toggle)}>
            <Swap id={theme} className="is-turn">{theme === "dark" ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}</Swap>
          </button>
        </TooltipTrigger>
        <TooltipContent sideOffset={10}>{theme === "dark" ? "Light theme" : "Dark theme"}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="g-chrome-button is-icon" aria-label="Switch to the classic interface" data-press onClick={(e) => revealFrom(e.currentTarget, () => setUi("classic"))}>
            <PanelBottom aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent sideOffset={10}>Classic interface</TooltipContent>
      </Tooltip>
    </header>
  );
}

export function GlassApp({ link }: { link: LinkState }) {
  const { filters } = useFilters();
  const { pathname } = useLocation();
  const { shown, leaving, direction } = usePageTurn();
  useEffect(startPointerLight, []);
  return (
    <div className="g-app">
      <Lights page={pageIndex(pathname)} scope={filters.provider} />
      <a className="g-skip" href="#main-content">Skip to content</a>
      <div className="g-column">
        <div className="g-top">
          <MainNav />
          <Bar link={link} />
        </div>
        <main id="main-content" tabIndex={-1} className="g-main" data-leaving={leaving} data-direction={direction}>
          <div key={shown.pathname} className="g-page">
            <Routes location={shown}>
              <Route path="/" element={<OverviewView />} />
              <Route path="/live" element={<LiveView />} />
              <Route path="/analytics" element={<AnalyticsView />} />
              <Route path="/benchmark" element={<BenchmarkView />} />
              <Route path="/speedtest" element={<SpeedView />} />
              <Route path="/sessions" element={<SessionsView />} />
              <Route path="/settings" element={<SettingsView />} />
              <Route path="*" element={<OverviewView />} />
            </Routes>
          </div>
        </main>
        <footer className="g-footer">Stays on this device. Reads Codex and Claude logs, never changes them.</footer>
      </div>
    </div>
  );
}
