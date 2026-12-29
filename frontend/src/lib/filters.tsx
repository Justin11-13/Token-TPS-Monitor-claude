import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useSearchParams } from "react-router";
import type { ProviderFilter } from "./types";

const key = "aium.ai";
const listeners = new Set<() => void>();
function parseProvider(raw: string | null): ProviderFilter {
  return raw === "codex" || raw === "claude" ? raw : "all";
}

let mode = parseProvider(localStorage.getItem(key));
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function updateMode(next: ProviderFilter) {
  mode = next;
  listeners.forEach((listener) => listener());
}

window.addEventListener("storage", (event) => {
  if (event.key === key || event.key === null) updateMode(parseProvider(localStorage.getItem(key)));
});

export function useAiMode() {
  return useSyncExternalStore(subscribe, () => mode);
}

export interface GlobalFilters {
  provider: ProviderFilter;
  model: string | null;
  project: string | null;
}

/** Global filters live in the URL so every page and refresh shows the same scope. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const ai = useAiMode();
  const requested = parseProvider(params.get("provider"));
  const provider = ai === "all" ? requested : ai;
  const model = requested !== "all" && requested !== provider ? null : params.get("model");
  function setAi(next: ProviderFilter) {
    if (ai === next) return;
    localStorage.setItem(key, next);
    updateMode(next);
    setParams((prev) => {
      const params = new URLSearchParams(prev);
      params.delete("provider");
      params.delete("model");
      return params;
    }, { replace: true });
  }
  const project = params.get("project");
  const filters = useMemo<GlobalFilters>(() => ({ provider, model, project }), [provider, model, project]);
  const setFilter = useCallback(
    (key: keyof GlobalFilters, value: string | null) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value === null || value === "" || value === "all") next.delete(key);
          else next.set(key, value);
          if (key === "provider") next.delete("model");
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );
  const resetFilters = useCallback(() => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const key of ["provider", "model", "project"]) next.delete(key);
      return next;
    }, { replace: true });
  }, [setParams]);
  return { ai, setAi, filters, setFilter, resetFilters };
}
