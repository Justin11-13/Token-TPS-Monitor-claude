import {
  Activity, BarChart3, ChevronDown, FolderTree, Gauge, LayoutDashboard,
  Moon, PanelsTopLeft, Pause, Play, RotateCw, Settings2, ShieldCheck, SlidersHorizontal, Sun, Zap,
} from "lucide-react";
import { useEffect, useId, useState, type CSSProperties, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import { PROVIDER_META } from "@/components/common";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useBackendStatus } from "@/hooks/useBackendStatus";
import type { LinkState } from "@/hooks/useLiveUpdates";
import { useScopeOptions } from "@/hooks/useScopeOptions";
import { useFilters } from "@/lib/filters";
import { fmtBytes, fmtRelative } from "@/lib/format";
import { revealFrom } from "@/lib/motion";
import { useTheme } from "@/lib/theme";
import { useUiVersion } from "@/lib/ui-version";
import type { ProviderFilter } from "@/lib/types";
import { cn } from "@/lib/utils";

export const NAV = [
  { to: "/", label: "Overview", short: "Overview", icon: LayoutDashboard },
  { to: "/live", label: "Live Monitor", short: "Live", icon: Activity },
  { to: "/analytics", label: "Token Analytics", short: "Analytics", icon: BarChart3 },
  { to: "/benchmark", label: "Model Benchmark", short: "Models", icon: Gauge },
  { to: "/speedtest", label: "Speed Test", short: "Speed", icon: Zap },
  { to: "/sessions", label: "Sessions", short: "Sessions", icon: FolderTree },
  { to: "/settings", label: "Settings", short: "Settings", icon: Settings2 },
];

function Logo() {
  const { search } = useLocation();
  return (
    <NavLink to={{ pathname: "/", search }} aria-label="AI Usage Monitor home" className="app-brand">
      <img src="/app-icon.png" alt="" draggable={false} />
      <span>
        <span className="app-brand-name">AI Usage Monitor</span>
        <span className="app-brand-caption">Your AI, in perspective.</span>
      </span>
    </NavLink>
  );
}

function ProviderSwitch() {
  const { filters, setFilter } = useFilters();
  const items: { id: ProviderFilter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "codex", label: "Codex" },
    { id: "claude", label: "Claude" },
  ];
  return (
    <div className="provider-switch" role="group" aria-label="Provider">
      {items.map((it) => (
        <button
          key={it.id}
          type="button"
          aria-pressed={filters.provider === it.id}
          onClick={() => setFilter("provider", it.id)}
        >
          {it.id !== "all" && (
            <span className="size-1.5 rounded-full" style={{ background: PROVIDER_META[it.id].color }} />
          )}
          {it.label}
        </button>
      ))}
    </div>
  );
}

function ScopeSelects() {
  const { filters, setFilter } = useFilters();
  const { projects, models: modelItems } = useScopeOptions(filters);
  return (
    <>
      <Select value={filters.project ?? "__all"} onValueChange={(v) => setFilter("project", v === "__all" ? null : v)}>
        <SelectTrigger aria-label="Project" size="sm" className="scope-select">
          <SelectValue placeholder="All projects" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__all">All projects</SelectItem>
          {projects.map((p) => (
            <SelectItem key={p.project} value={p.project}>{p.project}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select value={filters.model ?? "__all"} onValueChange={(v) => setFilter("model", v === "__all" ? null : v)}>
        <SelectTrigger aria-label="Model" size="sm" className="scope-select">
          <SelectValue placeholder="All models" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__all">All models</SelectItem>
          {(["codex", "claude"] as const).map((p) => {
            const list = modelItems.filter((m) => m.provider === p);
            if (!list.length) return null;
            return (
              <SelectGroup key={p}>
                <SelectLabel>{PROVIDER_META[p].label}</SelectLabel>
                {list.map((m) => (
                  <SelectItem key={`${p}|${m.model}`} value={m.model as string}>
                    <span className="font-mono text-[12px]">{m.model}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            );
          })}
          <SelectItem value="__unknown__">Unknown model</SelectItem>
        </SelectContent>
      </Select>
    </>
  );
}

function LinkPill({ link }: { link: LinkState }) {
  const { health, collector: c, importing, paused, tone, label, toggle, restart, restarting } = useBackendStatus(link);
  const color = tone === "ok" ? "var(--measured)" : tone === "warn" ? "var(--partial)" : "var(--destructive)";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="header-status" aria-label={`Backend status: ${label}`}>
          <span className="relative flex size-2">
            {tone === "ok" && <span className="absolute inline-flex size-full animate-pulse-ring rounded-full" style={{ background: color }} />}
            <span className="relative inline-flex size-2 rounded-full" style={{ background: color }} />
          </span>
          <span className="status-label">{label}</span>
          <ChevronDown className="status-chevron size-3.5 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-32px)]">
        <DropdownMenuLabel className="text-xs">Backend</DropdownMenuLabel>
        <div className="space-y-0.5 px-2 pb-2 text-[11.5px] text-muted-foreground">
          {c && !health.isError ? (
            <>
              <div>Collector: {paused ? "paused" : c.state}</div>
              <div>Last scan: {fmtRelative(c.last_scan_at)} · new data {fmtRelative(c.last_change_at)}</div>
              {importing && <div>{c.files_done}/{c.files_total} files · {fmtBytes(c.bytes_done)} / {fmtBytes(c.bytes_total)}</div>}
              <div>Updates: {link === "live" ? "WebSocket connected" : "reconnecting (REST still works)"}</div>
              <div className="font-mono text-[10.5px]">instance {health.data?.instance_id.slice(0, 8)}…</div>
            </>
          ) : (
            <div>
              The backend is not running. Open the <span className="font-medium text-foreground">AI Usage Monitor</span> desktop
              shortcut (or run <code className="font-mono">scripts\start.ps1</code>).
            </div>
          )}
          {toggle.isError && <p role="alert" className="pt-2 text-destructive">Collection could not be changed. Please try again.</p>}
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!health.data || health.isError || restarting} onSelect={() => void restart()}>
          <RotateCw className="size-3.5" /> Restart backend
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!health.data || health.isError || toggle.isPending} onSelect={() => toggle.mutate(!paused)}>
          {paused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
          {paused ? "Resume collection" : "Pause collection"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <button type="button" onClick={toggle} aria-label="Toggle theme" aria-pressed={theme === "dark"} className="header-icon">
      {theme === "dark" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
    </button>
  );
}

function NewUiButton() {
  const { setUi } = useUiVersion();
  return (
    <button type="button" onClick={(e) => revealFrom(e.currentTarget, () => setUi("glass"))} aria-label="Switch to the new interface" title="Switch to the new interface" className="header-icon">
      <PanelsTopLeft className="size-[17px]" />
    </button>
  );
}

export function AppShell({ children, link }: { children: ReactNode; link: LinkState }) {
  const { pathname, search } = useLocation();
  const { filters, resetFilters } = useFilters();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const activeIndex = Math.max(0, NAV.findIndex((item) => item.to === pathname));
  const hasScope = Boolean(filters.project || filters.model);
  // Each destination starts at its heading, including on browser back/forward.
  useEffect(() => { window.scrollTo({ top: 0, behavior: "instant" }); }, [pathname]);
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="floating-header glass-surface" aria-label="Application header">
        <div className="header-row">
          <Logo />
          <div className="provider-inline"><ProviderSwitch /></div>
          <div className="header-actions">
            <LinkPill link={link} />
            <button
              type="button"
              className={cn("header-icon filter-toggle", (filtersOpen || hasScope) && "is-active")}
              aria-label="Filters"
              aria-expanded={filtersOpen}
              aria-controls={filtersId}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              <SlidersHorizontal className="size-[17px]" />
              <span className="filter-label">Filters</span>
              {hasScope && <span className="scope-dot" />}
            </button>
            <ThemeToggle />
            <NewUiButton />
          </div>
        </div>
        {filtersOpen && (
          <div id={filtersId} className="header-filters">
            <div className="provider-expanded"><ProviderSwitch /></div>
            <span className="scope-caption">View your workspace</span>
            <ScopeSelects />
            <button type="button" className="scope-reset" onClick={resetFilters}>Reset filters</button>
          </div>
        )}
      </header>
      <main id="main-content" tabIndex={-1} className="app-main">{children}</main>
      <footer className="app-footer">
        <ShieldCheck className="size-3.5" />
        <span>On your device. Under your control.</span>
        <span className="footer-detail">Codex & Claude · local usage</span>
      </footer>
      <nav aria-label="Main navigation" className="bottom-dock glass-surface" style={{ "--nav-index": activeIndex } as CSSProperties}>
        <span className="dock-selection" aria-hidden="true" />
        {NAV.map(({ to, label, short, icon: Icon }) => (
          <NavLink
            key={to}
            to={{ pathname: to, search }}
            end={to === "/"}
            aria-label={label}
            className={({ isActive }) => cn("dock-item", isActive && "is-active")}
          >
            <Icon aria-hidden="true" />
            <span>{short}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
