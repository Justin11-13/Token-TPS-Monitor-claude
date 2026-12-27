import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { fmtRelative } from "@/lib/format";
import type { SettingsResponse, UpdateStatus } from "@/lib/types";

const KEY = ["updates"];
const DISMISSED = "aium.update-dismissed";
const HOUR = 3_600_000;

const PROBLEM: Record<NonNullable<UpdateStatus["error"]>, string> = {
  not_published: "No published version was found on GitHub",
  rate_limited: "GitHub is limiting requests from this network",
  unreachable: "GitHub could not be reached",
  unreadable: "GitHub's answer could not be read",
};

/** One line for Settings: what the last check found, or why it found nothing. */
export function updateText(status: UpdateStatus | undefined): string {
  if (!status) return "Checking";
  if (!status.enabled) return "Off. No request is sent.";
  const problem = status.error && PROBLEM[status.error];
  if (status.update_available) return `Version ${status.latest} is available${problem ? `. ${problem} at the last check.` : ""}`;
  if (problem) return `${problem}. It is tried again within an hour while the dashboard is open.`;
  return `You have the latest version, checked ${fmtRelative(status.checked_at)}`;
}

/** The backend decides when GitHub is really asked (once a day); reading its answer costs no request. */
function useUpdates() {
  return useQuery({ queryKey: KEY, queryFn: () => api.updates(), staleTime: HOUR, refetchInterval: HOUR, retry: false });
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  const query = useUpdates();
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => api.updateSettings({ update_check_enabled: enabled }),
    onSuccess: ({ values }) => {
      qc.setQueryData<SettingsResponse>(["settings"], (d) => d && { ...d, values });
      return qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const recheck = useMutation({
    mutationFn: () => api.updates(true),
    onSuccess: (now) => qc.setQueryData<UpdateStatus>(KEY, now),
  });
  const outdated = query.error instanceof ApiError && query.error.status === 404;
  return {
    status: query.data,
    /** Follows the switch at once, before the first check has finished. */
    enabled: toggle.isPending ? toggle.variables : (query.data?.enabled ?? false),
    checking: toggle.isPending || recheck.isPending,
    error: toggle.error ?? recheck.error ?? (outdated ? null : query.error),
    /** The page is newer than the running backend, which happens once after an update. */
    outdated,
    toggle,
    recheck,
  };
}

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED);
  } catch {
    return null;
  }
}

/** The reminder on every page. Dismissing it hides this version only; the next one is announced again. */
export function useUpdateNotice() {
  const { data } = useUpdates();
  const [dismissed, setDismissed] = useState(readDismissed);
  if (!data?.update_available || !data.latest || !data.url || data.latest === dismissed) return null;
  const { latest, current, url } = data;
  const dismiss = () => {
    setDismissed(latest);
    try {
      window.localStorage.setItem(DISMISSED, latest);
    } catch {
      /* It still stays hidden for this visit. */
    }
  };
  return { latest, current, url, dismiss };
}
