import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { revisionRefresh } from "./live-refresh";
import { api } from "./api";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("live refresh scheduling", () => {
  it("merges revisions, preserves in-flight requests, and catches up once they finish", async () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    let finish: (() => void) | undefined;
    const fetch = vi.fn(() => new Promise<number>((resolve) => { finish = () => resolve(42); }));
    const observer = new QueryObserver(client, { queryKey: ["overview"], queryFn: fetch });
    const unsubscribe = observer.subscribe(() => {});
    const scheduler = revisionRefresh(client);
    for (let i = 0; i < 10; i++) scheduler.queue();
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetch).toHaveBeenCalledTimes(1);
    scheduler.queue();
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledTimes(1);
    finish!();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2500);
    expect(fetch).toHaveBeenCalledTimes(2);
    finish!();
    await vi.advanceTimersByTimeAsync(0);
    scheduler.dispose();
    unsubscribe();
    client.clear();
  });

  it("does not invalidate settings or CLI discovery for collector changes", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    for (const key of ["settings", "speedtest-status", "speedtest-runs", "benchmarks"]) client.setQueryData([key], {});
    const scheduler = revisionRefresh(client);
    scheduler.queue();
    await vi.advanceTimersByTimeAsync(2500);
    expect(client.getQueryState(["benchmarks"])?.isInvalidated).toBe(true);
    for (const key of ["settings", "speedtest-status", "speedtest-runs"]) expect(client.getQueryState([key])?.isInvalidated).toBe(false);
    scheduler.dispose();
    client.clear();
  });

  it("stops a queued refresh when disposed", async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const scheduler = revisionRefresh(client);
    scheduler.queue();
    scheduler.dispose();
    await vi.advanceTimersByTimeAsync(5000);
    expect(invalidate).not.toHaveBeenCalled();
    client.clear();
  });
});

it("shares identical concurrent GETs and releases failed reads for retry", async () => {
  let release: ((response: Response) => void) | undefined;
  const fetch = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
  vi.stubGlobal("fetch", fetch);
  const first = api.models({ provider: "all" });
  const second = api.models({ provider: "all" });
  expect(fetch).toHaveBeenCalledTimes(1);
  release!(new Response(JSON.stringify({ detail: "temporary" }), { status: 503 }));
  await expect(first).rejects.toThrow("temporary");
  await expect(second).rejects.toThrow("temporary");
  const retry = api.models({ provider: "all" });
  expect(fetch).toHaveBeenCalledTimes(2);
  release!(new Response(JSON.stringify({ items: [] })));
  await expect(retry).resolves.toEqual({ items: [] });
});

it("does not reuse a read started before a settings mutation", async () => {
  const reads: ((response: Response) => void)[] = [];
  const fetch = vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return Promise.resolve(new Response(JSON.stringify({ values: {} })));
    return new Promise<Response>((resolve) => { reads.push(resolve); });
  });
  vi.stubGlobal("fetch", fetch);
  const old = api.settings();
  await api.updateSettings({ live_window_minutes: 20 });
  const fresh = api.settings();
  expect(reads).toHaveLength(2);
  reads[0](new Response(JSON.stringify({ values: { live_window_minutes: 15 } })));
  reads[1](new Response(JSON.stringify({ values: { live_window_minutes: 20 } })));
  expect((await old).values.live_window_minutes).toBe(15);
  expect((await fresh).values.live_window_minutes).toBe(20);
});

it("requests a follow-up refresh for a valid snapshot being revalidated", async () => {
  const followUp = vi.fn();
  window.addEventListener("aium:stale-data", followUp);
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ items: [] }), { headers: { "X-AIUM-Stale": "1" } }))));
  try {
    await expect(api.models({ provider: "codex" })).resolves.toEqual({ items: [] });
    expect(followUp).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("aium:stale-data", followUp);
  }
});
