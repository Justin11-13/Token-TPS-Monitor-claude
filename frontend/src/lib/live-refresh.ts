import type { QueryClient } from "@tanstack/react-query";

// Only collector-backed data changes with a committed revision. Settings and CLI probes have their own updates.
const COLLECTED = new Set(["agents", "overview", "live", "usage", "benchmarks", "sessions", "session", "turnRequests", "quotas", "diagnostics", "models", "projects", "health"]);

/** Coalesce bursts and finish each refresh before starting the next one. */
export function revisionRefresh(client: QueryClient, interval = 2500) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending = false;
  let running = false;
  let disposed = false;
  const schedule = () => {
    if (disposed || running || timer !== null) return;
    timer = setTimeout(() => { void flush(); }, interval);
  };
  const flush = async () => {
    timer = null;
    if (disposed) return;
    pending = false;
    running = true;
    try {
      await client.invalidateQueries(
        { predicate: (query) => COLLECTED.has(String(query.queryKey[0])) },
        { cancelRefetch: false },
      );
    } finally {
      running = false;
      if (pending) schedule();
    }
  };
  return {
    queue() { pending = true; schedule(); },
    dispose() {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    },
  };
}
