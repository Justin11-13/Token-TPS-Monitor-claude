import { useQuery } from "@tanstack/react-query";
import { api, get } from "@/lib/api";
import { tr } from "@/lib/language";
import { EFFORTS } from "@/lib/speedtest";
import type { ProviderId } from "@/lib/types";

type Model = { model: string; efforts: string[] };

/** Test targets come from the CLI. Usage filters continue to describe recorded activity only. */
export function useTestModels(provider: ProviderId, selected: string, effort: string) {
  const catalog = useQuery({
    queryKey: ["codex-models"],
    queryFn: () => get<{ items: Model[] }>("codex/models"),
    enabled: provider === "codex",
    staleTime: 0,
    refetchInterval: 60_000,
    retry: false,
  });
  const available = provider === "codex" ? catalog.data?.items ?? [] : [];
  const history = useQuery({
    queryKey: ["models", provider, null],
    queryFn: () => api.models({ provider }),
    enabled: !available.length && (provider !== "codex" || !catalog.isPending),
  });
  const ids = available.length ? available.map(m => m.model) :
    (history.data?.items ?? []).flatMap(m => m.model && !m.model.startsWith("<") ? [m.model] : []);
  const names = Array.from(new Set(ids), value => ({ value, label: value }));
  const effortsFor = (id: string) => {
    const levels = available.find(m => m.model === id)?.efforts;
    return levels?.length ? levels : EFFORTS[provider];
  };
  const selectModel = (model: string, effort: string) => ({
    model, effort: effortsFor(model).includes(effort) ? effort : "",
  });
  const efforts = effortsFor(selected);
  // Never silently switch to a different paid test target after a catalog refresh.
  const issue = provider !== "codex" || !selected ? null
    : available.length && !ids.includes(selected) ? tr("This model is no longer available. Choose another model.")
    : effort && !efforts.includes(effort) ? tr("This effort is no longer available. Choose another effort.")
    : null;
  return { names, efforts, selectModel, issue };
}
