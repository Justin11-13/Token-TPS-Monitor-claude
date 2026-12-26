import type { ReactNode } from "react";
import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { ProviderId, Quality, TokenAgg, TokenField } from "@/lib/types";

export const PROVIDER_META: Record<ProviderId, { label: string; color: string; soft: string; text: string }> = {
  codex: { label: "Codex", color: "var(--codex)", soft: "var(--codex-soft)", text: "text-codex" },
  claude: { label: "Claude", color: "var(--claude)", soft: "var(--claude-soft)", text: "text-claude" },
};

export function ProviderDot({ provider, className }: { provider: ProviderId; className?: string }) {
  return (
    <span
      className={cn("inline-block size-2 shrink-0 rounded-full", className)}
      style={{ background: PROVIDER_META[provider].color, boxShadow: `0 0 0 3px ${PROVIDER_META[provider].soft}` }}
    />
  );
}

export function ProviderBadge({ provider, className }: { provider: ProviderId; className?: string }) {
  const meta = PROVIDER_META[provider];
  return (
    <span
      className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium", className)}
      style={{ background: meta.soft, color: meta.color }}
    >
      <span className="size-1.5 rounded-full" style={{ background: meta.color }} />
      {meta.label}
    </span>
  );
}

const QUALITY_STYLE: Record<Quality, string> = {
  Measured: "text-measured bg-measured/12 ring-measured/25",
  Estimated: "text-estimated bg-estimated/12 ring-estimated/25",
  Partial: "text-partial bg-partial/12 ring-partial/25",
  Unavailable: "text-unavailable bg-unavailable/10 ring-unavailable/20",
};

export const QUALITY_HELP: Record<Quality, string> = {
  Measured: "Final usage and timing boundaries come from explicit, trusted source fields.",
  Estimated: "Inputs are real, but the timing or scope involves a documented estimate.",
  Partial: "Some data is known, but completeness, attribution or finality is insufficient.",
  Unavailable: "Cannot be computed from the available sources.",
};

export function QualityBadge({ quality, className, hint }: { quality: Quality; className?: string; hint?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className={cn(
            "inline-flex cursor-default items-center rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold tracking-wide uppercase ring-1 ring-inset",
            QUALITY_STYLE[quality],
            className,
          )}
        >
          {quality}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{hint ?? QUALITY_HELP[quality]}</TooltipContent>
    </Tooltip>
  );
}

export function Panel({
  title,
  description,
  action,
  children,
  className,
  bodyClassName,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section
      className={cn(
        // Cards always fill their grid cell so cards sharing a row have the same height.
        "monitor-panel relative flex h-full min-w-0 flex-col",
        className,
      )}
    >
      {(title || action) && (
        <header className="panel-heading flex min-h-[58px] items-start justify-between gap-3 px-5">
          <div className="min-w-0">
            {title && <h3 className="panel-title">{title}</h3>}
            {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
          </div>
          {action && <div className="panel-action flex shrink-0 items-center gap-2">{action}</div>}
        </header>
      )}
      <div className={cn("flex min-h-0 flex-1 flex-col px-5 pb-5", !title && !action && "pt-5", bodyClassName)}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-heading flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-subtitle">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Loading({ className, label = "Loading" }: { className?: string; label?: string }) {
  return (
    <div className={cn("flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground", className)}>
      <Loader2 className="size-4 animate-spin" />
      {label}
    </div>
  );
}

export function errorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : "Request failed";
  const offline = /bad gateway|failed to fetch|networkerror/i.test(raw);
  return offline ? "the backend is not running. Open the AI Usage Monitor desktop shortcut (or run scripts\\start.ps1)." : raw;
}

export function ErrorState({ error, className }: { error: unknown; className?: string }) {
  const msg = errorMessage(error);
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive",
        className,
      )}
    >
      <AlertTriangle className="size-4 shrink-0" />
      <span>Could not load data: {msg}</span>
    </div>
  );
}

export function EmptyState({ title, children, className }: { title: string; children?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-1 py-10 text-center", className)}>
      <p className="text-sm font-medium">{title}</p>
      {children && <p className="max-w-md text-xs text-muted-foreground">{children}</p>}
    </div>
  );
}

export function Note({ children, className, tone = "info" }: { children: ReactNode; className?: string; tone?: "info" | "warn" }) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs leading-relaxed",
        tone === "info" ? "border-estimated/20 bg-estimated/8 text-muted-foreground" : "border-partial/25 bg-partial/10 text-muted-foreground",
        className,
      )}
    >
      {tone === "info" ? <Info className="mt-0.5 size-3.5 shrink-0 text-estimated" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-partial" />}
      <div>{children}</div>
    </div>
  );
}

const FIELD_LABEL: Record<TokenField, string> = {
  processed_total: "processed total",
  processed_input: "processed input",
  input: "input",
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
        {missing.toLocaleString()} of {agg?.facts.toLocaleString()} records do not report {FIELD_LABEL[field]}; this total
        covers only the records that do.
      </TooltipContent>
    </Tooltip>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <code className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground/90">{children}</code>;
}

export function ModelName({ model, mixed, className }: { model: string | null | undefined; mixed?: boolean; className?: string }) {
  if (mixed) return <span className={cn("text-muted-foreground italic", className)}>Mixed models</span>;
  if (!model) return <span className={cn("text-muted-foreground italic", className)}>Unknown model</span>;
  return <span className={cn("font-mono text-[12.5px]", className)}>{model}</span>;
}
