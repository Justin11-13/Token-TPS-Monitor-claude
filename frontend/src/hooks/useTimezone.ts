import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const DEFAULT_TZ = "Asia/Kuala_Lumpur";

export function useTimezone(): string {
  const q = useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 60_000 });
  return q.data?.values.display_timezone ?? DEFAULT_TZ;
}

/** Local calendar date (YYYY-MM-DD) in the display time zone. */
export function localDate(tz: string, offsetDays = 0, base: Date = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(base);
  if (!offsetDays) return today;
  const [y, m, d] = today.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + offsetDays));
  return dt.toISOString().slice(0, 10);
}
