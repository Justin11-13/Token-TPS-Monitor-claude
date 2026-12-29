import { tr } from "@/lib/language";
import { Activity, BarChart3, Brain, Library, FolderTree, Gauge, LayoutDashboard, Settings2, Zap } from "lucide-react";

export const NAV = [
  { to: "/", label: tr("Overview"), short: tr("Overview"), icon: LayoutDashboard },
  { to: "/live", label: tr("Live Monitor"), short: tr("Live"), icon: Activity },
  { to: "/analytics", label: tr("Token Analytics"), short: tr("Analytics"), icon: BarChart3 },
  { to: "/benchmark", label: tr("Model Benchmark"), short: tr("Models"), icon: Gauge },
  { to: "/speedtest", label: tr("Speed Test"), short: tr("Speed"), icon: Zap },
  { to: "/intelligence", label: tr("Intelligence Test"), short: tr("Intelligence"), icon: Brain },
  { to: "/library", label: tr("Library"), short: tr("Library"), icon: Library },
  { to: "/sessions", label: tr("Sessions"), short: tr("Sessions"), icon: FolderTree },
  { to: "/settings", label: tr("Settings"), short: tr("Settings"), icon: Settings2 },
];
