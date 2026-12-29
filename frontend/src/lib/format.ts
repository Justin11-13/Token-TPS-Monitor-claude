import { tr, chinese } from "@/lib/language";
export const NA = "N/A";

export function fmtTokens(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || Number.isNaN(n)) return NA;
  const abs = Math.abs(n);
  if (abs >= 1e12) return `${trim(n / 1e12, digits)}T`;
  if (abs >= 1e9) return `${trim(n / 1e9, digits)}B`;
  if (abs >= 1e6) return `${trim(n / 1e6, digits)}M`;
  if (abs >= 1e4) return `${trim(n / 1e3, 1)}K`;
  return Math.round(n).toLocaleString("en-US");
}

function trim(v: number, digits: number): string {
  return v.toFixed(digits).replace(/\.?0+$/, "");
}

export function fmtInt(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return NA;
  return Math.round(n).toLocaleString("en-US");
}

export function fmtPct(r: number | null | undefined, digits = 1): string {
  if (r === null || r === undefined || Number.isNaN(r)) return NA;
  return `${(r * 100).toFixed(digits)}%`;
}

export function fmtPercentValue(v: number | null | undefined, digits = 0): string {
  if (v === null || v === undefined || Number.isNaN(v)) return NA;
  return `${v.toFixed(digits)}%`;
}

export function fmtTps(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return NA;
  return v >= 100 ? v.toFixed(0) : v.toFixed(1);
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return NA;
  if (seconds < 1) return `${Math.round(seconds * 1000)}ms`;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m}m ${String(s).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return NA;
  return fmtDuration(ms / 1000);
}

export function fmtRelative(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return NA;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return NA;
  const diff = (now - t) / 1000;
  const future = diff < 0;
  const d = Math.abs(diff);
  let text: string;
  if (d < 45) text = `${Math.round(d)}s`;
  else if (d < 3600) text = `${Math.round(d / 60)} min`;
  else if (d < 86400) text = `${(d / 3600).toFixed(d < 36000 ? 1 : 0)} h`;
  else text = `${Math.round(d / 86400)} d`;
  if (chinese) return text.replace(/s$/, "秒").replace(" min", "分钟").replace(" h", "小时").replace(" d", "天") + (future ? "后" : "前");
  return future ? `in ${text}` : `${text} ago`;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

export function fmtDateTime(iso: string | null | undefined, tz: string, opts?: Intl.DateTimeFormatOptions): string {
  if (!iso) return NA;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return NA;
  const options: Intl.DateTimeFormatOptions = {
    timeZone: tz,
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    ...opts,
  };
  const key = JSON.stringify(options);
  let formatter = dateFormats.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", options);
    if (dateFormats.size >= 32) dateFormats.clear();
    dateFormats.set(key, formatter);
  }
  return formatter.format(d);
}

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return NA;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

export function shortKey(key: string): string {
  const raw = key.replace(/^(codex|claude):/, "");
  const [main, sub] = raw.split("/");
  const s = main.length > 12 ? `${main.slice(0, 8)}…${main.slice(-4)}` : main;
  return sub ? `${s} / ${sub.slice(0, 8)}` : s;
}

const REASONS: Record<string, string> = {
  turn_aborted: tr("Turn aborted"),
  turn_error: tr("Turn ended with error"),
  turn_not_completed: tr("Turn not completed"),
  turn_interrupted: tr("Turn interrupted"),
  duration_unknown: tr("Duration unknown"),
  output_unknown: tr("Output unknown"),
  non_positive_duration: tr("Invalid duration"),
  input_unavailable: tr("Inputs unavailable"),
  no_recent_observation: tr("No recent observation"),
  reset_time_passed_without_new_observation: tr("Reset time passed — awaiting new observation"),
};

export function reasonLabel(r: string | null | undefined): string {
  if (!r) return "";
  if (r.startsWith("quality_")) return `Excluded: ${r.slice(8)} quality`;
  return REASONS[r] ?? r.replace(/_/g, " ");
}
