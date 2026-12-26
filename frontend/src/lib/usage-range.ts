export type Gran = "hour" | "day" | "week" | "month";

// The end date is already in the display time zone. Use UTC for calendar arithmetic only.
export function rangeStart(end: string, gran: Gran, count: number): string {
  const date = new Date(end + "T00:00:00Z");
  if (gran === "month") {
    date.setUTCMonth(date.getUTCMonth() - count + 1, 1);
  } else if (gran === "week") {
    const sinceMonday = (date.getUTCDay() + 6) % 7;
    date.setUTCDate(date.getUTCDate() - sinceMonday - 7 * (count - 1));
  } else {
    date.setUTCDate(date.getUTCDate() - count + 1);
  }
  return date.toISOString().slice(0, 10);
}
