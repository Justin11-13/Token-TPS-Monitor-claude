import { useLayoutEffect } from "react";
import { Route, Routes } from "react-router";
import { AppShell } from "@/components/layout";
import { GlassApp } from "@/glass/app";
import { useLiveUpdates } from "@/hooks/useLiveUpdates";
import { useTheme } from "@/lib/theme";
import { useUiVersion } from "@/lib/ui-version";
import { AnalyticsPage } from "@/pages/Analytics";
import { BenchmarkPage } from "@/pages/Benchmark";
import { LivePage } from "@/pages/Live";
import { OverviewPage } from "@/pages/Overview";
import { SessionsPage } from "@/pages/Sessions";
import { SettingsPage } from "@/pages/Settings";
import { SpeedTestPage } from "@/pages/SpeedTest";

/** The app window's title bar follows this colour. */
const CHROME_COLOR = { classic: { light: "#f5f5f7", dark: "#f5f5f7" }, glass: { light: "#e9eef3", dark: "#0b1016" } };

export function App() {
  // The live link sits above both versions, so switching never drops or repeats an update.
  const { state } = useLiveUpdates();
  const { ui } = useUiVersion();
  const { theme } = useTheme();
  useLayoutEffect(() => {
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", CHROME_COLOR[ui][theme]);
  }, [ui, theme]);
  if (ui === "glass") return <GlassApp link={state} />;
  return (
    <AppShell link={state}>
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/live" element={<LivePage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/benchmark" element={<BenchmarkPage />} />
        <Route path="/speedtest" element={<SpeedTestPage />} />
        <Route path="/sessions" element={<SessionsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<OverviewPage />} />
      </Routes>
    </AppShell>
  );
}
