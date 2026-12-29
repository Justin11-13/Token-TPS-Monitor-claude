import { tr } from "@/lib/language";
import { Check, ChevronsUpDown, Minus, Plus } from "lucide-react";
import { DropdownMenu, Switch as SwitchPrimitive } from "radix-ui";
import {
  useId, useLayoutEffect, useRef, useState,
  type ComponentProps, type CSSProperties, type PointerEvent, type ReactNode,
} from "react";
import { errorMessage, PROVIDER_META, QUALITY_HELP } from "@/components/common";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ProviderId, Quality } from "@/lib/types";
import { cn } from "@/lib/utils";
import { attachRefraction } from "./liquid";
import { Scroller } from "./scroller";

export { Scroller };

/* ---------- Glass ---------- */

const PANES = {
  chrome: { bezel: 16, depth: 12 },
  plate: { bezel: 26, depth: 34 },
  gate: { bezel: 46, depth: 62 },
  pop: { bezel: 18, depth: 20 },
  drawer: { bezel: 44, depth: 48 },
} as const;

type PaneKind = keyof typeof PANES;

const paneRef: Record<PaneKind, (el: HTMLElement | null) => void | (() => void)> = {
  chrome: (el) => (el ? attachRefraction(el, PANES.chrome) : undefined),
  plate: (el) => (el ? attachRefraction(el, PANES.plate) : undefined),
  gate: (el) => (el ? attachRefraction(el, PANES.gate) : undefined),
  pop: (el) => (el ? attachRefraction(el, PANES.pop) : undefined),
  drawer: (el) => (el ? attachRefraction(el, PANES.drawer) : undefined),
};

/** The refracting layer. It sits behind its parent's content, so text is never distorted. */
export function Pane({ kind = "chrome" }: { kind?: PaneKind }) {
  return <span ref={paneRef[kind]} className="g-pane" data-kind={kind} aria-hidden="true" />;
}

/**
 * Marks the current item. Its leading edge moves first and the trailing edge catches up, so it stretches like a
 * drop between items. The current item carries data-current="true"; the parent must be positioned.
 */
export function Lens({ current, className }: { current: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    const lens = ref.current;
    const host = lens?.parentElement;
    if (!lens || !host) return;
    const item = host.querySelector<HTMLElement>('[data-current="true"]');
    if (!item) {
      lens.style.opacity = "0";
      placed.current = false;
      return;
    }
    let travel = placed.current;
    // Measure in the browser's pre-paint resize pass, after the route has laid
    // out. Only a change of selection should animate, never a window resize.
    const observer = new ResizeObserver(() => {
      if (!lens.isConnected || !item.isConnected) return;
      const left = item.offsetLeft;
      const top = item.offsetTop;
      const right = host.clientWidth - left - item.offsetWidth;
      const bottom = host.clientHeight - top - item.offsetHeight;
      const forward = left > lens.offsetLeft || top > lens.offsetTop;
      lens.dataset.travel = !travel ? "none" : forward ? "forward" : "back";
      lens.style.opacity = "1";
      lens.style.left = `${left}px`;
      lens.style.top = `${top}px`;
      lens.style.right = `${right}px`;
      lens.style.bottom = `${bottom}px`;
      placed.current = true;
      travel = false;
    });
    observer.observe(host);
    observer.observe(item);
    return () => observer.disconnect();
  }, [current]);
  return <span ref={ref} className={cn("g-lens", className)} aria-hidden="true" />;
}

/* ---------- Controls ---------- */

export interface Option<T extends string> {
  value: T;
  label: string;
  /** Accessible name when the visible label is shortened. */
  name?: string;
  hint?: string;
  dot?: ProviderId;
}

export function Segmented<T extends string>({ label, value, options, onChange, className, disabled }: {
  label: string;
  value: T;
  options: Option<T>[];
  onChange: (value: T, origin: HTMLElement) => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <div className={cn("g-segmented", className)} role="group" aria-label={label}>
      <Lens current={value} />
      {options.map((o) => {
        const button = (
          <button
            key={o.value}
            type="button"
            aria-label={o.name}
            aria-pressed={o.value === value}
            data-current={o.value === value}
            data-press
            disabled={disabled && o.value !== value}
            onClick={(e) => onChange(o.value, e.currentTarget)}
          >
            {o.dot && <Dot provider={o.dot} />}
            {o.label}
          </button>
        );
        if (!o.hint) return button;
        return (
          <Tooltip key={o.value}>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent className="max-w-64" sideOffset={6}>{o.hint}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function buttonClass(variant: "ink" | "glass" | "quiet" = "glass", className?: string) {
  return cn("g-button", `is-${variant}`, className);
}

export function Button({ variant = "glass", className, ...props }: ComponentProps<"button"> & { variant?: "ink" | "glass" | "quiet" }) {
  return <button type="button" data-lit data-press className={buttonClass(variant, className)} {...props} />;
}

export function Toggle({ label, hideLabel, ...props }: ComponentProps<typeof SwitchPrimitive.Root> & { label: ReactNode; hideLabel?: boolean }) {
  const id = useId();
  return (
    <span className="g-toggle">
      <SwitchPrimitive.Root id={id} className="g-switch" {...props}>
        <SwitchPrimitive.Thumb className="g-switch-thumb" />
      </SwitchPrimitive.Root>
      <label htmlFor={id} className={cn(hideLabel && "sr-only")}>{label}</label>
    </span>
  );
}

export interface PickerGroup {
  label?: string;
  options: { value: string; label: string }[];
}

/** Single choice from a list. Opens and closes as a glass sheet and supports arrow keys and typing ahead. */
export function Picker({ label, value, groups, onChange, className, align = "start", loading }: {
  loading?: boolean;
  label: string;
  value: string;
  groups: PickerGroup[];
  onChange: (value: string) => void;
  className?: string;
  align?: "start" | "end";
}) {
  const current = groups.flatMap((g) => g.options).find((o) => o.value === value)?.label ?? value;
  // Radix searches mounted items. Retry a pending prefix once if options
  // arrive after typing, while focus still belongs to this menu.
  const menu = useRef<HTMLDivElement>(null);
  const pending = useRef({ text: "", at: 0 });
  useLayoutEffect(() => {
    if (loading) return;
    const { text, at } = pending.current;
    pending.current.text = "";
    const list = menu.current;
    if (!text || !list?.contains(document.activeElement) || performance.now() - at > 1000) return;
    const items = list.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    Array.from(items).find(item => item.textContent.trim().toLowerCase().startsWith(text))?.focus();
  }, [loading]);
  return (
    <DropdownMenu.Root modal={false} onOpenChange={() => { pending.current.text = ""; }}>
      <DropdownMenu.Trigger asChild>
        <button type="button" className={cn("g-picker", className)} aria-label={`${label}: ${current}`} data-lit data-press>
          <Swap id={value} className="truncate">{current}</Swap>
          <ChevronsUpDown aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content ref={menu} className="g-pop g-menu" sideOffset={8} align={align} collisionPadding={12}
          aria-busy={loading}
          onKeyDown={e => {
            if (!loading) return;
            const now = performance.now();
            const prefix = now - pending.current.at < 1000 ? pending.current.text : "";
            const char = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
            pending.current = { text: char ? prefix + e.key.toLowerCase() : "", at: now };
          }}
          onPointerMove={() => { pending.current.text = ""; }}
        >
          <Pane kind="pop" />
          <Scroller className="g-menu-scroll">
            <DropdownMenu.RadioGroup value={value} onValueChange={onChange}>
              {groups.filter((g) => g.options.length).map((g, i) => (
                <DropdownMenu.Group key={g.label ?? i}>
                  {g.label && <DropdownMenu.Label className="g-menu-label">{g.label}</DropdownMenu.Label>}
                  {g.options.map((o) => (
                    <DropdownMenu.RadioItem key={o.value} value={o.value} textValue={o.label} className="g-menu-item">
                      <span className="min-w-0 [overflow-wrap:anywhere]">{o.label}</span>
                      <DropdownMenu.ItemIndicator className="g-menu-check"><Check aria-hidden="true" /></DropdownMenu.ItemIndicator>
                    </DropdownMenu.RadioItem>
                  ))}
                </DropdownMenu.Group>
              ))}
            </DropdownMenu.RadioGroup>
          </Scroller>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export function Stepper({ label, hint, value, onChange, min, max, step = 1 }: {
  label: string;
  hint: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
}) {
  const id = useId();
  const set = (next: number) => onChange(Math.min(max, Math.max(min, next)));
  return (
    <div className="g-field">
      <label htmlFor={id}>{label}</label>
      <p id={`${id}-hint`}>{hint}</p>
      <div className="g-stepper">
        <button type="button" data-press aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => set(value - step)}><Minus /></button>
        <input id={id} type="number" min={min} max={max} value={value} aria-describedby={`${id}-hint`} onChange={(e) => onChange(Number(e.target.value))} />
        <button type="button" data-press aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => set(value + step)}><Plus /></button>
      </div>
    </div>
  );
}

/* ---------- Moving content ---------- */

/** Re-enters its content whenever `id` changes: labels, icons and values never just blink. */
export function Swap({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  return <span key={id} className={cn("g-swap", className)}>{children}</span>;
}

/** Height-animated disclosure. Closed content is inert and is not mounted until it is first opened. */
export function Collapse({ open, id, children, className }: { open: boolean; id?: string; children: ReactNode; className?: string }) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  return (
    <div id={id} className={cn("g-collapse", className)} data-open={open} inert={!open}>
      <div>{mounted && children}</div>
    </div>
  );
}

// A single text run per reel keeps changing counters cheap, even in long tables.
const DIGITS = "0\n1\n2\n3\n4\n5\n6\n7\n8\n9";

/** A formatted number whose digits roll to their new value. Screen readers get the plain text. */
export function Roll({ text, className }: { text: string; className?: string }) {
  const chars = Array.from(text);
  return (
    <span className={cn("g-roll", className)}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="g-roll-view">
        {chars.map((c, i) => {
          // Keyed from the right so the unit and the last digits stay in place when a number grows.
          const place = chars.length - i;
          if (!/\d/.test(c)) return <span key={`${place}${c}`} className="g-char">{c}</span>;
          return (
            <span key={place} className="g-digit" style={{ "--d": Number(c), "--n": i } as CSSProperties}>
              <span className="g-digit-size">{c}</span>
              <span className="g-digit-strip">{DIGITS}</span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

/** Liquid in a glass tube. `value` is 0–100; null is an empty, hatched tube (unknown), never 0%. */
export function Tube({ value, color, label, className, dim }: { value: number | null; color: string; label: string; className?: string; dim?: boolean }) {
  const pct = value === null ? 0 : Math.min(100, Math.max(0, value));
  return (
    <div className={cn("g-tube", className)} data-unknown={value === null} data-dim={dim} role="img" aria-label={label}>
      {value !== null && <span className="g-liquid" style={{ "--fill": `${pct}%`, "--c": color } as CSSProperties} />}
    </div>
  );
}

/** One figure on its own piece of glass. */
export function Plate({ label, value, unit, trust, children }: { label: ReactNode; value: string; unit?: string; trust?: ReactNode; children?: ReactNode }) {
  return (
    <div className="g-plate" data-lit>
      <Pane kind="plate" />
      <div className="g-plate-label">{label}</div>
      <div className="g-plate-value"><Roll text={value} />{unit && value !== "N/A" && <span>{unit}</span>}{trust}</div>
      <div className="g-plate-note">{children}</div>
    </div>
  );
}

/* ---------- Shared vocabulary ---------- */

export function Dot({ provider, className }: { provider: ProviderId; className?: string }) {
  return <span className={cn("g-dot", className)} style={{ background: PROVIDER_META[provider].color }} aria-hidden="true" />;
}

const FILL: Record<Quality, number> = { Measured: 100, Estimated: 55, Partial: 28, Unavailable: 0 };

/** Data quality as a fill level: full = measured, empty = unavailable. */
export function Trust({ quality, hint, compact }: { quality: Quality; hint?: string; compact?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="g-trust" data-quality={quality}>
          <span className="g-trust-glyph" style={{ "--level": `${FILL[quality]}%` } as CSSProperties} aria-hidden="true" />
          <span className={cn(compact && "sr-only")}>{tr(quality)}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-64" sideOffset={6}>{compact && `${tr(quality)}. `}{hint ?? QUALITY_HELP[quality]}</TooltipContent>
    </Tooltip>
  );
}

export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="g-head">
      <h1>{title}</h1>
      {children && <p>{children}</p>}
      {actions && <div className="g-head-actions">{actions}</div>}
    </div>
  );
}

export function Section({ title, note, action, children, className, flush }: {
  title?: ReactNode;
  note?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Lets tables run edge to edge. */
  flush?: boolean;
}) {
  return (
    <section className={cn("g-sheet", flush && "is-flush", className)} data-lit>
      <span className="g-sheet-light" aria-hidden="true" />
      {(title || action) && (
        <header>
          <div className="min-w-0">
            {title && <h2>{title}</h2>}
            {note && <p>{note}</p>}
          </div>
          {action && <div className="g-sheet-action">{action}</div>}
        </header>
      )}
      <div className="g-sheet-body">{children}</div>
    </section>
  );
}

// A fixed paint surface lets rows of different heights share a transform-only transition.
const ROW_LIGHT_HEIGHT = 16;

function placeRowLight(el: HTMLElement, row: HTMLElement, slide: boolean) {
  const top = row.offsetTop;
  const height = row.offsetHeight;
  el.dataset.on = "true";
  el.dataset.jump = String(!slide);
  el.style.transform = `translateY(${top}px) scaleY(${height / ROW_LIGHT_HEIGHT})`;
}

/** Table frame with one highlight that slides from row to row under the pointer or keyboard focus. */
export function TableFrame({ children, label, className, pageScroll = false }: {
  children: ReactNode; label: string; className?: string; pageScroll?: boolean;
}) {
  const light = useRef<HTMLSpanElement>(null);
  const currentRow = useRef<HTMLElement | null>(null);
  // Reflow can resize the row under a stationary pointer without firing pointerover.
  useLayoutEffect(() => {
    const el = light.current;
    const table = el?.parentElement;
    if (!el || !table) return;
    const observer = new ResizeObserver(() => {
      const row = currentRow.current;
      if (!row) return;
      if (table.contains(row)) placeRowLight(el, row, false);
      else {
        currentRow.current = null;
        el.dataset.on = "false";
      }
    });
    observer.observe(table);
    return () => observer.disconnect();
  }, []);
  const pointer = useRef({ x: NaN, y: NaN });
  const moved = (e: PointerEvent) => {
    const last = pointer.current;
    if (last.x === e.clientX && last.y === e.clientY) return false;
    last.x = e.clientX;
    last.y = e.clientY;
    return true;
  };
  const leave = () => {
    currentRow.current = null;
    if (light.current) light.current.dataset.on = "false";
  };
  const follow = (target: EventTarget, slide: boolean) => {
    const el = light.current;
    const row = target instanceof Element ? target.closest<HTMLElement>("tbody tr") : null;
    if (!el || row === currentRow.current) return;
    if (!row) return leave();
    const wasOn = currentRow.current !== null;
    currentRow.current = row;
    placeRowLight(el, row, wasOn && slide);
  };
  const region = { className: cn("g-table-frame", className), role: "region", "aria-label": label, tabIndex: 0 };
  const content = (
    <div
      className="g-table-inner"
      // Rows can pass under a resting pointer. Do not animate the light across them.
      onPointerOver={(e) => follow(e.target, moved(e))}
      onPointerMove={moved}
      onPointerLeave={leave}
      onFocus={(e) => follow(e.target, true)}
      onBlur={leave}
    >
      <span ref={light} className="g-row-light" aria-hidden="true" style={{ height: ROW_LIGHT_HEIGHT }} />
      {children}
    </div>
  );
  // A table that always fits the page can pin its headings to the window.
  return pageScroll ? <div {...region}>{content}</div> : <Scroller sideways {...region}>{content}</Scroller>;
}

export function Loading({ label = tr("Loading") }: { label?: string }) {
  return (
    <div className="g-loading" role="status">
      <span className="g-loading-tube" aria-hidden="true"><span /></span>
      {label}
    </div>
  );
}

export function Problem({ error, className }: { error: unknown; className?: string }) {
  return <p role="alert" className={cn("g-problem", className)}>{tr("Could not load data:")} {errorMessage(error)}</p>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="g-empty">
      <p>{title}</p>
      {children && <p>{children}</p>}
    </div>
  );
}

export function Fact({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("g-fact", className)}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function ModelId({ model, mixed, className }: { model: string | null | undefined; mixed?: boolean; className?: string }) {
  if (mixed || !model) return <span className={cn("text-muted-foreground", className)}>{mixed ? tr("Mixed models") : tr("Unknown model")}</span>;
  return <span className={cn("g-model", className)}>{model}</span>;
}
