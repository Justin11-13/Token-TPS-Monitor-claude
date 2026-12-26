import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { GlobalFilters } from "@/lib/filters";

/** Projects and models offered by the global filters. */
export function useScopeOptions(filters: GlobalFilters) {
  const projects = useQuery({ queryKey: ["projects"], queryFn: api.projects, staleTime: 60_000 });
  const models = useQuery({
    queryKey: ["models", filters.provider, filters.project],
    queryFn: () => api.models({ provider: filters.provider, project: filters.project }),
    staleTime: 60_000,
  });
  return {
    projects: (projects.data?.items ?? []).slice(0, 80),
    models: (models.data?.items ?? []).filter((m) => m.model),
  };
}
