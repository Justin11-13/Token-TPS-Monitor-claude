import { Activity, BarChart3, FolderTree, Gauge, LayoutDashboard, Settings2, Zap } from "lucide-react";

export const NAV = [
  { to: "/", label: "Overview", short: "Overview", icon: LayoutDashboard },
  { to: "/live", label: "Live Monitor", short: "Live", icon: Activity },
  { to: "/analytics", label: "Token Analytics", short: "Analytics", icon: BarChart3 },
  { to: "/benchmark", label: "Model Benchmark", short: "Models", icon: Gauge },
  { to: "/speedtest", label: "Speed Test", short: "Speed", icon: Zap },
  { to: "/sessions", label: "Sessions", short: "Sessions", icon: FolderTree },
  { to: "/settings", label: "Settings", short: "Settings", icon: Settings2 },
];
