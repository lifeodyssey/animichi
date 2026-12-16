/** @vitest-environment jsdom */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { useConversationHistory } from "../../../src/features/chat/use-conversation-history";
import { HISTORY_TRANSIENT_RETRIES } from "../../../src/features/chat/use-conversation-history";
import { makeQueryClient } from "../../../src/api/query-client";
import { TEST_ORIGIN } from "../../msw/fixtures";

/**
 * SUT: the retry discipline the production query client applies to the
 * history read. Transient network failures retry — a bounded budget, never a
 * loading state without end; a body outside the contract is deterministic and
 * converges immediately.
 */

const { authHeaders } = vi.hoisted(() => ({ authHeaders: vi.fn() }));
vi.mock("../../../src/lib/auth/auth-session", () => ({ authHeaders }));

function productionWrapper(client: ReturnType<typeof makeQueryClient>) {
  return function wrapper({ children }: Readonly<{ children: ReactNode }>) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function failingFetch(failure: () => never): { requests: number } {
  const state = { requests: 0 };
  vi.stubGlobal("fetch", vi.fn(async () => {
    state.requests += 1;
    failure();
  }));
  return state;
}

function contractFetch(payload: () => unknown): { requests: number } {
  const state = { requests: 0 };
  vi.stubGlobal("fetch", vi.fn(async () => {
    state.requests += 1;
    return new Response(JSON.stringify(payload()), { status: 200, headers: { "content-type": "application/json" } });
  }));
  return state;
}

async function advance(seconds: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(seconds * 1000); });
}

const okPage = { messages: [], revision: 1, next_offset: null };

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("useConversationHistory transient retry budget", () => {
  it("converges a persistent network failure to a retryable error state within the budget", async () => {
    vi.useFakeTimers();
    authHeaders.mockResolvedValue({});
    const state = failingFetch(() => { throw new TypeError("Failed to fetch"); });
    const client = makeQueryClient();
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, "s-net"), { wrapper: productionWrapper(client) });
    await advance(130);
    expect(view.result.current.status).toBe("error");
    expect(state.requests).toBe(1 + HISTORY_TRANSIENT_RETRIES);
  });

  it("recovers when the outage is brief", async () => {
    vi.useFakeTimers();
    authHeaders.mockResolvedValue({});
    let failures = 0;
    const state = contractFetch(() => {
      failures += 1;
      if (failures === 1) throw new TypeError("Failed to fetch");
      return okPage;
    });
    const client = makeQueryClient();
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, "s-brief"), { wrapper: productionWrapper(client) });
    await advance(10);
    expect(view.result.current.status).toBe("success");
    expect(state.requests).toBe(2);
  });
});

describe("useConversationHistory contract violations", () => {
  it("refuses an unparseable revision without multiplying the request", async () => {
    vi.useFakeTimers();
    authHeaders.mockResolvedValue({});
    const state = contractFetch(() => ({ messages: [], revision: "invalid", next_offset: null }));
    const client = makeQueryClient();
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, "s-broken"), { wrapper: productionWrapper(client) });
    await advance(130);
    expect(view.result.current.status).toBe("error");
    expect(state.requests).toBe(1);
  });
});
