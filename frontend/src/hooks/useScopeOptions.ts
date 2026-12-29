import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { GlobalFilters } from "@/lib/filters";

const projectOptions = queryOptions({ queryKey: ["projects"], queryFn: api.projects, staleTime: 60_000 });
const modelOptions = ({ provider, project }: GlobalFilters) => queryOptions({
  queryKey: ["models", provider, project],
  queryFn: () => api.models({ provider, project }),
  staleTime: 60_000,
});

export function useWarmScopeOptions(filters: GlobalFilters) {
  const client = useQueryClient();
  return () => {
    void client.prefetchQuery(projectOptions);
    void client.prefetchQuery(modelOptions(filters));
  };
}

/** Projects and models offered by the global filters. */
export function useScopeOptions(filters: GlobalFilters) {
  const projects = useQuery(projectOptions);
  const models = useQuery(modelOptions(filters));
  return {
    loadingProjects: projects.isPending,
    loadingModels: models.isPending,
    projects: (projects.data?.items ?? []).slice(0, 80),
    models: (models.data?.items ?? []).filter((m) => m.model),
  };
}
