import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CircleAlert, Loader2, Power, RotateCw } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

type Phase = "idle" | "stopping" | "starting" | "done" | "failed";

interface RestartCtx {
  phase: Phase;
  restart: () => Promise<void>;
}

const Ctx = createContext<RestartCtx>({ phase: "idle", restart: async () => {} });

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

const START_HINT = "Open the AI Usage Monitor desktop shortcut (or run scripts\\start.ps1).";

/** Nothing answers behind the page: the dev proxy reports 502/504, or the request never left the browser. */
function backendUnreachable(e: unknown) {
  if (e instanceof ApiError) return e.status === 502 || e.status === 503 || e.status === 504;
  return e instanceof TypeError;
}

export function RestartProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState<Phase>("idle");
  const [detail, setDetail] = useState<string | null>(null);
  const busy = useRef(false);

  const restart = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setDetail(null);
    try {
      setPhase("stopping");
      const { instance_id: oldId } = await api.restartBackend();
      // The old instance answers, then drains the collector and releases its lock; wait for a new identity.
      const deadline = Date.now() + 60_000;
      let sawDown = false;
      while (Date.now() < deadline) {
        await sleep(800);
        try {
          const h = await api.health();
          if (h.instance_id !== oldId) {
            setDetail(h.instance_id.slice(0, 8));
            setPhase("done");
            void qc.invalidateQueries();
            await sleep(1600);
            setPhase("idle");
            return;
          }
        } catch {
          if (!sawDown) {
            sawDown = true;
            setPhase("starting");
          }
        }
      }
      setDetail(`The new backend did not answer within 60 seconds. ${START_HINT}`);
      setPhase("failed");
    } catch (e) {
      setDetail(
        backendUnreachable(e)
          ? `The backend is not running, so there was nothing to restart. ${START_HINT}`
          : e instanceof Error
            ? e.message
            : "Restart request failed",
      );
      setPhase("failed");
    } finally {
      busy.current = false;
    }
  }, [qc]);

  const value = useMemo(() => ({ phase, restart }), [phase, restart]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <RestartPresence phase={phase} detail={detail} onClose={() => setPhase("idle")} />
    </Ctx.Provider>
  );
}

/** Keeps the last state on screen while the dialog fades out. */
function RestartPresence({ phase, detail, onClose }: { phase: Phase; detail: string | null; onClose: () => void }) {
  const [last, setLast] = useState<Phase>(phase);
  const closing = phase === "idle" && last !== "idle";
  if (phase !== "idle" && last !== phase) setLast(phase);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => setLast("idle"), 220);
    return () => window.clearTimeout(timer);
  }, [closing]);
  if (last === "idle") return null;
  return <RestartOverlay phase={last} detail={detail} closing={closing} onClose={onClose} />;
}

export function useRestart() {
  return useContext(Ctx);
}

const STEPS: { key: Phase; label: string; icon: typeof Power }[] = [
  { key: "stopping", label: "Stopping collector & saving", icon: Power },
  { key: "starting", label: "Starting new backend", icon: RotateCw },
  { key: "done", label: "Reconnected", icon: CheckCircle2 },
];

function RestartOverlay({ phase, detail, closing, onClose }: { phase: Phase; detail: string | null; closing: boolean; onClose: () => void }) {
  const idx = STEPS.findIndex((s) => s.key === phase);
  return (
    <div className={cn("fixed inset-0 z-[100] grid place-items-center bg-background/70 backdrop-blur-md", closing ? "pointer-events-none animate-out duration-200 fade-out fill-mode-forwards" : "animate-in fade-in")}>
      <div className="w-[min(92vw,420px)] rounded-3xl border bg-card p-6 shadow-2xl animate-in zoom-in-95">
        <div className="relative mx-auto grid size-24 place-items-center">
          {phase !== "failed" && phase !== "done" && (
            <>
              <span className="absolute inset-0 animate-pulse-ring rounded-full bg-primary/30" />
              <span className="absolute inset-3 animate-pulse-ring rounded-full bg-primary/20 [animation-delay:400ms]" />
            </>
          )}
          <div
            className={cn(
              "relative grid size-16 place-items-center rounded-2xl text-white shadow-lg transition-colors duration-500",
              phase === "failed" ? "bg-destructive" : phase === "done" ? "bg-measured" : "bg-[linear-gradient(135deg,var(--codex),oklch(0.65_0.2_290)_55%,var(--claude))]",
            )}
          >
            {phase === "failed" ? (
              <CircleAlert className="size-7" />
            ) : phase === "done" ? (
              <CheckCircle2 className="size-7 animate-in zoom-in" />
            ) : (
              <RotateCw className="size-7 animate-spin [animation-duration:1.6s]" />
            )}
          </div>
        </div>
        <h2 className="mt-4 text-center text-base font-semibold">
          {phase === "failed" ? "Restart did not finish" : phase === "done" ? "Backend restarted" : "Restarting backend"}
        </h2>
        <div className="mt-4 space-y-2">
          {STEPS.map((s, i) => {
            const done = phase === "done" || (idx > i && phase !== "failed");
            const active = idx === i && phase !== "done";
            return (
              <div
                key={s.key}
                className={cn(
                  "flex items-center gap-3 rounded-xl border px-3 py-2 text-xs transition-all duration-500",
                  done && "border-measured/30 bg-measured/10 text-measured",
                  active && "border-primary/30 bg-primary/10 text-primary",
                  !done && !active && "text-muted-foreground",
                )}
              >
                {done ? <CheckCircle2 className="size-3.5" /> : active ? <Loader2 className="size-3.5 animate-spin" /> : <s.icon className="size-3.5" />}
                {s.label}
                {s.key === "done" && phase === "done" && detail && <span className="ml-auto font-mono text-[10.5px]">instance {detail}…</span>}
              </div>
            );
          })}
        </div>
        {phase === "failed" && (
          <div className="mt-4 space-y-3">
            <p className="text-center text-xs text-muted-foreground">{detail}</p>
            <button type="button" onClick={onClose} className="mx-auto block rounded-xl border px-4 py-1.5 text-xs hover:bg-secondary">
              Close
            </button>
          </div>
        )}
        {phase !== "failed" && (
          <p className="mt-4 text-center text-[11px] text-muted-foreground">
            Checkpoints are committed before stopping — nothing is re-counted after the restart.
          </p>
        )}
      </div>
    </div>
  );
}
