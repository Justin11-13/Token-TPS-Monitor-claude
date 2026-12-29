import { tr } from "@/lib/language";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LinkState } from "@/hooks/useLiveUpdates";
import { api } from "@/lib/api";
import { useRestart } from "@/lib/restart";

/** Backend, collector and live-link state behind the header status control. */
export function useBackendStatus(link: LinkState) {
  const qc = useQueryClient();
  const health = useQuery({ queryKey: ["health"], queryFn: api.health, refetchInterval: 5000 });
  const { phase, restart } = useRestart();
  const toggle = useMutation({
    mutationFn: (pause: boolean) => (pause ? api.pause() : api.resume()),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["health"] }),
  });
  const c = health.data?.collector;
  const importing = c?.state === "importing";
  const paused = health.data?.paused;
  const tone = health.isError ? "bad" : link !== "live" ? "warn" : paused ? "warn" : "ok";
  const label = health.isError
    ? tr("Backend offline")
    : importing
      ? `Importing ${c && c.bytes_total ? Math.round((c.bytes_done / c.bytes_total) * 100) : 0}%`
      : paused
        ? tr("Collection paused")
        : link === "live" ? tr("Live") : tr("Reconnecting");
  return { health, collector: c, importing, paused, tone, label, toggle, restart, restarting: phase !== "idle" } as const;
}
