import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";
import type { ProviderFilter } from "./types";

export interface GlobalFilters {
  provider: ProviderFilter;
  model: string | null;
  project: string | null;
}

/** Global filters live in the URL so every page and refresh shows the same scope. */
export function useFilters() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("provider");
  const provider: ProviderFilter = raw === "codex" || raw === "claude" ? raw : "all";
  const model = params.get("model");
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
  return { filters, setFilter, resetFilters };
}
