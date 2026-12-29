import { tr } from "@/lib/language";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ProviderId, Quality, TokenAgg, TokenField } from "@/lib/types";

export const PROVIDER_META: Record<ProviderId, { label: string; color: string }> = {
  codex: { label: "Codex", color: "var(--codex)" },
  claude: { label: "Claude", color: "var(--claude)" },
};

export const QUALITY_HELP: Record<Quality, string> = {
  Measured: tr("Final usage and timing boundaries come from explicit, trusted source fields."),
  Estimated: tr("Inputs are real, but the timing or scope involves a documented estimate."),
  Partial: tr("Some data is known, but completeness, attribution or finality is insufficient."),
  Unavailable: tr("Cannot be computed from the available sources."),
};

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : tr("Request failed");
  const offline = /bad gateway|failed to fetch|networkerror/i.test(raw);
  return offline ? "the backend is not running. Open the AI Usage Monitor desktop shortcut (or run scripts\\start.ps1)." : raw;
}

const FIELD_LABEL: Record<TokenField, string> = {
  processed_total: "processed total",
  processed_input: "processed input",
  input: tr("input"),
  fresh_input: "fresh input",
  cache_read: "cache read",
  cache_write: "cache write",
  output: "output",
  reasoning: "reasoning",
};

/** Marks a value whose aggregate is missing some facts' fields (never shown as a complete total). */
export function PartialMark({ agg, field }: { agg: TokenAgg | undefined; field: TokenField }) {
  const missing = agg?.missing?.[field];
  if (!missing) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="ml-1 cursor-help align-super text-[10px] font-semibold text-partial">*</span>
      </TooltipTrigger>
      <TooltipContent>
        {missing.toLocaleString()} of {agg?.facts.toLocaleString()} records do not report {FIELD_LABEL[field]}{tr("; this total covers only the records that do.")}
      </TooltipContent>
    </Tooltip>
  );
}
