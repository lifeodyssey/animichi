/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderHook as renderPickHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useClarifyResolution } from "../../../src/features/chat/selection/use-clarify-resolution";
import { cached, freshClient, mountResolution, resolveAndAwait, seed, wrapperOf } from "./_clarify-resolution-fixture";

/**
 * The resolution's verdict half: the cache write (only a verdict naming the
 * resolved id closes) and the registry's (client, session) partition.
 */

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

  it("shares a resolution across two hook instances of one session and client", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    const second = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: wrapperOf(client) });
    first.result.current.markResolved(27);
    await waitFor(() => { expect(second.result.current.resolvedIds.has(27)).toBe(true); });
  });
});

describe("the registry's (client, session) partition", () => {
  it("never leaks a resolution when the same instance is re-pointed at another session", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderPickHook(
      ({ sessionId }: Readonly<{ sessionId: string }>) => useClarifyResolution("http://x", sessionId),
      { initialProps: { sessionId: "s-1" }, wrapper: wrapperOf(client) },
    );
    view.result.current.markResolved(27);
    await waitFor(() => { expect(view.result.current.resolvedIds.has(27)).toBe(true); });
    view.rerender({ sessionId: "s-2" });
    expect(view.result.current.resolvedIds.has(27)).toBe(false);
  });

  it("never leaks a resolution when the same instance is re-mounted under another QueryClient", async () => {
    const clients = { first: freshClient(), second: freshClient() };
    let clientKey: "first" | "second" = "first";
    function SwapWrapper({ children }: Readonly<{ children: ReactNode }>) {
      return <QueryClientProvider client={clients[clientKey]}>{children}</QueryClientProvider>;
    }
    const view = renderHook(() => useClarifyResolution("http://x", "s-1"), { wrapper: SwapWrapper });
    await resolveAndAwait({ result: view.result, unmount: view.unmount } as never, 27);
    clientKey = "second";
    view.rerender();
    expect(view.result.current.resolvedIds.has(27)).toBe(false);
  });

  it("never leaks across sessions or clients on fresh mounts either", async () => {
    const client = freshClient(), other = freshClient();
    const first = mountResolution(client, "s-1");
    await resolveAndAwait(first, 27);
    const otherSession = mountResolution(client, "s-2");
    const otherClient = mountResolution(other, "s-1");
    expect(otherSession.result.current.resolvedIds.has(27)).toBe(false);
    expect(otherClient.result.current.resolvedIds.has(27)).toBe(false);
  });

  it("a sessionless page records nothing: there is no session the id could close in", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHook(() => useClarifyResolution("http://x", undefined), { wrapper: wrapperOf(client) });
    view.result.current.markResolved(27);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(view.result.current.resolvedIds.size).toBe(0);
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
