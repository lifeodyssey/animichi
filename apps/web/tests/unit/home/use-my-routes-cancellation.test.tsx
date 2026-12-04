/**
 * @vitest-environment jsdom
 *
 * SUT: `useMyRoutes`'s saved-route read at the hook layer — the real hook, the
 * real oRPC client and MSW, no component above them. What this file guards is
 * the one thing the deadline owes the transport: a read that has run out of
 * time is CANCELLED, so the request it was waiting on stops instead of
 * answering a query that already offered a retry.
 */
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import type { HttpHandler } from "msw";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SAVED_ROUTES_READ_DEADLINE_MS } from "../../../src/features/my-routes/lib/read-deadline";
import { useMyRoutes } from "../../../src/features/my-routes/hooks";
import { server } from "../../msw/node";
import { expectAbandonedRequests } from "../../msw/in-flight-requests";
import { USERS_SAVED_ROUTES_URL } from "../../msw/users";

/** A users service that holds the request open, and reports whether the client
 * ever cancelled it: the resolver's signal is the transport's own view of the
 * read, not the hook's. */
interface WatchedHeldRead {
  readonly handler: HttpHandler;
  readonly wasStarted: () => boolean;
  readonly wasCancelled: () => boolean;
}

function watchedHeldRead(): WatchedHeldRead {
  let wasStarted = false;
  let wasCancelled = false;
  const never = new Promise<never>(() => undefined);
  const handler = http.get(USERS_SAVED_ROUTES_URL, async ({ request }) => {
    wasStarted = true;
    request.signal.addEventListener("abort", () => { wasCancelled = true; }, { once: true });
    await never;
    return HttpResponse.json({ saved_routes: [] });
  });
  return {
    handler,
    wasStarted: () => wasStarted,
    wasCancelled: () => wasCancelled,
  };
}

function wrapper({ children }: { readonly children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** The auth module loads its source by dynamic import, so the read only reaches
 * the wire once those promises settle — they are not timers, and the clock is. */
async function startRead(): Promise<void> {
  await act(async () => { await vi.dynamicImportSettled(); });
}

async function pastDeadline(): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(SAVED_ROUTES_READ_DEADLINE_MS + 100); });
}

beforeEach(() => { vi.useFakeTimers(); });
// Back to the real clock before the shared drain: its bound is a real timer.
afterEach(() => { vi.useRealTimers(); });

describe("useMyRoutes at its deadline", () => {
  it("cancels the request still in flight rather than leaving it to answer a failed read", async () => {
    const read = watchedHeldRead();
    server.use(read.handler);
    // The read is held open by design, so the case ends with it still declared.
    expectAbandonedRequests(1);
    const { result } = renderHook(() => useMyRoutes(), { wrapper });
    await startRead();
    expect(read.wasStarted()).toBe(true);
    expect(read.wasCancelled()).toBe(false);
    await pastDeadline();
    expect(result.current.failed).toBe(true);
    expect(read.wasCancelled()).toBe(true);
  });
});
