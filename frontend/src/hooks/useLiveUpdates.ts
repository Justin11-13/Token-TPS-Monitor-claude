import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { revisionRefresh } from "@/lib/live-refresh";

export type LinkState = "connecting" | "live" | "reconnecting";

/**
 * Subscribes to committed-revision notifications. Messages never carry data: each new revision just
 * invalidates queries so the REST API remains the single source of truth (no double counting on
 * reconnect, duplicate or missed messages).
 */
export function useLiveUpdates(): { state: LinkState; revision: number | null } {
  const qc = useQueryClient();
  const [state, setState] = useState<LinkState>("connecting");
  const [revision, setRevision] = useState<number | null>(null);
  const lastRevision = useRef<number | null>(null);
  const lastInstance = useRef<string | null>(null);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retry = 0;
    let closed = false;
    let reconnectTimer: number | null = null;

    const refresh = revisionRefresh(qc);
    window.addEventListener("aium:stale-data", refresh.queue);

    const connect = () => {
      const proto = window.location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${window.location.host}/api/v1/events`);
      ws.onopen = () => {
        retry = 0;
        setState("live");
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type: string; revision: number; instance_id?: string };
          if (typeof msg.revision !== "number") return;
          const prev = lastRevision.current;
          const restarted = msg.type === "hello" && lastInstance.current !== null && lastInstance.current !== msg.instance_id;
          if (msg.type === "hello") lastInstance.current = msg.instance_id ?? null;
          lastRevision.current = msg.revision;
          setRevision(msg.revision);
          // After a reconnect ("hello") or any newer revision, re-read through REST.
          if (restarted || (msg.type === "hello" ? prev !== null && prev !== msg.revision : prev === null || msg.revision > prev)) {
            refresh.queue();
          }
        } catch {
          /* ignore malformed message */
        }
      };
      ws.onclose = () => {
        if (closed) return;
        setState("reconnecting");
        const delay = Math.min(15000, 500 * 2 ** retry++);
        reconnectTimer = window.setTimeout(connect, delay);
      };
      ws.onerror = () => ws?.close();
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      window.removeEventListener("aium:stale-data", refresh.queue);
      refresh.dispose();
      ws?.close();
    };
  }, [qc]);

  return { state, revision };
}
