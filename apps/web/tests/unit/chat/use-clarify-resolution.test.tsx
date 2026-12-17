/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { renderHook as renderPickHook } from "@testing-library/react";
import { vi } from "vitest";
import { useClarifyResolution, useResolveSucceededPicks } from "../../../src/features/chat/selection/use-clarify-resolution";
import type { ClarifyPickTurn } from "../../../src/features/chat/selection/use-clarify-pick";
import type { HistoryPage } from "../../../src/features/chat/use-conversation-history";

/**
 * The resolution's cache write: only a verdict naming the resolved id closes.
 * A snapshot that already moved on to a NEWER open clarification keeps it —
 * the pick that resolved the old one says nothing about the new.
 */

function historyPage(pendingClarificationId: number | null): HistoryPage {
  return { entries: [], revision: 1, run: null, pendingClarificationId };
}

function wrapperOf(client: QueryClient) {
  return function wrapper({ children }: Readonly<{ children: ReactNode }>) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function seed(client: QueryClient, sessionId: string, pending: number | null) {
  client.setQueryData(["chat", "history", "http://x", sessionId], historyPage(pending));
}

function cached(client: QueryClient, sessionId: string): number | null | undefined {
  return client.getQueryData<HistoryPage>(["chat", "history", "http://x", sessionId])?.pendingClarificationId;
}

describe("the resolution's verdict write", () => {
  it("closes the cache entry whose verdict names the resolved id", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, "s-1", 27);
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    expect(view.result.current.resolvedIds.has(27)).toBe(false);
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    expect(cached(client, "s-1")).toBeNull();
  });

  it("never clears a newer open clarification the pick says nothing about", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seed(client, "s-1", 41);
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    expect(cached(client, "s-1")).toBe(41);
  });

  it("keeps the resolution for a hook instance mounted after it — the remount window", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    first.result.current.markResolved(27);
    await waitFor(() => { expect(first.result.current.resolvedIds.has(27)).toBe(true); });
    first.unmount();
    const remounted = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    expect(remounted.result.current.resolvedIds.has(27)).toBe(true);
  });

  it("never leaks a resolution into another client or another session", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const other = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    first.result.current.markResolved(27);
    await waitFor(() => { expect(first.result.current.resolvedIds.has(27)).toBe(true); });
    const otherSession = renderHook(() => useClarifyResolution("http://x", "s-2"), { wrapper: wrapperOf(client) });
    const otherClient = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(other) });
    expect(otherSession.result.current.resolvedIds.has(27)).toBe(false);
    expect(otherClient.result.current.resolvedIds.has(27)).toBe(false);
  });
});

function pickTurn(status: "idle" | "busy" | "failed", clarificationId?: number): ClarifyPickTurn {
  return {
    enabled: true, sendable: status === "idle", status,
    lastPick: clarificationId === undefined ? undefined : { clarificationId, candidateId: "x", label: "x" },
    pick: () => undefined, resend: () => undefined,
  };
}

function drive(statuses: ("idle" | "busy" | "failed")[], clarificationId?: number): ReturnType<typeof vi.fn> {
  const markResolved = vi.fn();
  const view = renderPickHook(
    ({ turn }: Readonly<{ turn: ClarifyPickTurn }>) => { useResolveSucceededPicks(turn, markResolved); },
    { initialProps: { turn: pickTurn(statuses[0] ?? "idle", clarificationId) } },
  );
  for (const status of statuses.slice(1)) view.rerender({ turn: pickTurn(status, clarificationId) });
  return markResolved;
}

describe("session-less and repeated use", () => {
  it("resolves through the registry alone when no session is live — no cache write, no crash", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(() => useClarifyResolution("http://x", undefined), { wrapper: wrapperOf(client) });
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
  });

  it("records a repeated resolution of the same id exactly once", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    view.result.current.markResolved(27);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(view.result.current.resolvedIds.size).toBe(1);
  });
});

describe("the success watcher", () => {
  it("resolves a pick that went busy and returned to idle", () => {
    const markResolved = drive(["busy", "idle"], 27);
    expect(markResolved).toHaveBeenCalledTimes(1);
    expect(markResolved).toHaveBeenCalledWith(27);
  });

  it("never resolves a failed pick: busy settling into an error keeps the id open", () => {
    expect(drive(["busy", "failed"], 27)).not.toHaveBeenCalled();
  });

  it("never resolves an idle turn that was never busy — no pick happened", () => {
    expect(drive(["idle", "idle"], 27)).not.toHaveBeenCalled();
  });

  it("resolves a retried failed pick exactly once when the retry succeeds", () => {
    const markResolved = drive(["busy", "failed", "busy", "idle"], 27);
    expect(markResolved).toHaveBeenCalledTimes(1);
  });

  it("never resolves when the turn carries no pick identity", () => {
    expect(drive(["busy", "idle"])).not.toHaveBeenCalled();
  });
});
