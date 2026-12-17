/**
 * @vitest-environment jsdom
 */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { fetchHistory, useConversationHistory } from "../../../src/features/chat/use-conversation-history";
import { server } from "../../msw/node";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { conversationMessagesHandler, conversationMessagesPagedHandler } from "../../msw/chat-handlers";

const { authHeaders } = vi.hoisted(() => ({ authHeaders: vi.fn() }));
vi.mock("../../../src/lib/auth/auth-session", () => ({ authHeaders }));

function wrapper({ children }: Readonly<{ children: ReactNode }>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function renderHistory(sessionId: string) {
  return renderHook(() => useConversationHistory(TEST_ORIGIN, sessionId), { wrapper });
}

function historyRow(index: number): Record<string, unknown> {
  return { role: index % 2 === 0 ? "user" : "assistant", content: `message-${String(index)}`, response_data: null, created_at: "2026-08-01T00:00:00Z" };
}

describe("useConversationHistory pagination", () => {
  it("follows next_offset until the final page, keeping the newest messages", async () => {
    authHeaders.mockResolvedValue({});
    const rows = Array.from({ length: 205 }, (_, index) => historyRow(index));
    const offsets: string[] = [];
    server.use(conversationMessagesPagedHandler("s-paged", rows, 100, (request) => {
      offsets.push(new URL(request.url).searchParams.get("offset") ?? "missing");
    }));
    const view = renderHistory("s-paged");
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    expect(offsets).toEqual(["0", "100", "200"]);
    expect(view.result.current.entries).toHaveLength(205);
    expect(view.result.current.entries.at(-1)?.content).toBe("message-204");
    expect(view.result.current.entries[0]?.content).toBe("message-0");
  });

  it("keeps a structured answer's response data for rich-card restoration", async () => {
    authHeaders.mockResolvedValue({});
    server.use(conversationMessagesHandler("s-rich", [{
      role: "assistant",
      content: "3件のルートです。",
      response_data: {
        intent: "plan_selected", success: true, status: "ok", message: "3件のルートです。",
        data: { itinerary: { ordered_points: [{ id: "a", name: "宇治橋" }], point_count: 1 } },
      },
    }]));
    const view = renderHistory("s-rich");
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    const entry = view.result.current.entries[0];
    expect(entry?.responseData?.intent).toBe("plan_selected");
  });

});

describe("useConversationHistory invalid payloads", () => {
  it("drops structured answer data that fails the contract instead of crashing", async () => {
    authHeaders.mockResolvedValue({});
    server.use(conversationMessagesHandler("s-broken", [{
      role: "assistant",
      content: "壊れた回答",
      response_data: { intent: "not_a_real_intent", data: { forged: true } },
    }]));
    const view = renderHistory("s-broken");
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    const entry = view.result.current.entries[0];
    expect(entry?.content).toBe("壊れた回答");
    expect(entry?.responseData).toBeUndefined();
  });

});

describe("useConversationHistory legacy intent rows", () => {
  it("treats a legacy intent-only metadata row as plain text, never a partial card", async () => {
    authHeaders.mockResolvedValue({});
    server.use(conversationMessagesHandler("s-legacy", [{
      role: "assistant",
      content: "宇治の聖地を2件、徒歩ルートにまとめました。",
      response_data: { intent: "plan_route", success: true },
    }]));
    const view = renderHistory("s-legacy");
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    const entry = view.result.current.entries[0];
    expect(entry?.intent).toBe("plan_route");
    expect(entry?.responseData).toBeUndefined();
  });

  it("carries no intent for a row whose null marker is not a valid intent", async () => {
    authHeaders.mockResolvedValue({});
    server.use(conversationMessagesHandler("s-odd", [{
      role: "assistant",
      content: "古い回答",
      response_data: { intent: null, success: true },
    }]));
    const view = renderHistory("s-odd");
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    expect(view.result.current.entries[0]?.intent).toBeUndefined();
  });
});

describe("a sessionless page", () => {
  it("never reads history, not even through a manual retry", async () => {
    authHeaders.mockResolvedValue({});
    let reads = 0;
    server.use(http.get("*/v1/conversations/:sessionId/messages", () => {
      reads += 1;
      return HttpResponse.json({ messages: [], revision: 0, next_offset: null });
    }));
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN), { wrapper });
    expect(view.result.current.status).toBe("idle");
    view.result.current.retry();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads).toBe(0);
  });
});

describe("a sessionless page", () => {
  it("never poisons its cache entry — retry stays a no-op and no error exists", async () => {
    /* `skipToken` means there IS no queryFn, so the cache cannot even mint
     * its `Missing queryFn` error; the hook's `retry` simply returns. */
    authHeaders.mockResolvedValue({});
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, undefined), { wrapper });
    expect(view.result.current.status).toBe("idle");
    view.result.current.retry();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(view.result.current.status).toBe("idle");
    expect(view.result.current.entries).toEqual([]);
  });
});

describe("useConversationHistory pagination defects", () => {
  it("stops an endlessly paginating transcript at the page cap instead of reading forever", async () => {
    authHeaders.mockResolvedValue({});
    let reads = 0;
    server.use(http.get("*/v1/conversations/:sessionId/messages", ({ request }) => {
      reads += 1;
      const offset = Number(new URL(request.url).searchParams.get("offset") ?? 0);
      return HttpResponse.json({ messages: [], revision: 0, next_offset: offset + 1 });
    }));
    const view = renderHistory("s-endless");
    await waitFor(() => { expect(view.result.current.status).toBe("error"); });
    expect(reads).toBe(12);
  });
});

describe("fetchHistory cancellation", () => {
  it("aborts before spending a request when the caller's signal is already aborted", async () => {
    authHeaders.mockResolvedValue({});
    let reads = 0;
    server.use(http.get("*/v1/conversations/:sessionId/messages", () => {
      reads += 1;
      return HttpResponse.json({ messages: [], revision: 0, next_offset: null });
    }));
    const controller = new AbortController();
    controller.abort();
    await expect(fetchHistory(TEST_ORIGIN, "s-aborted", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).toBe(0);
  });
});
