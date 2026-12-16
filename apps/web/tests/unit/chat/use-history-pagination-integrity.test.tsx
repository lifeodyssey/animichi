/**
 * @vitest-environment jsdom
 */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useConversationHistory } from "../../../src/features/chat/use-conversation-history";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { conversationMessagesHandler } from "../../msw/chat-handlers";
import { makeQueryClient } from "../../../src/api/query-client";
import { fetchHistory } from "../../../src/features/chat/use-conversation-history";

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


function driftRow(content: string, operationId: string): Record<string, unknown> {
  return { role: "assistant", content, response_data: null, created_at: "2026-08-01T00:00:00Z", operation_id: operationId };
}

interface DriftState {
  readonly first: Record<string, unknown>[];
  readonly second: Record<string, unknown>[];
  readonly revFirst: number;
  readonly revSecond: number;
}

function driftHandler(rows: () => DriftState) {
  return http.get(`${TEST_ORIGIN}/v1/conversations/s-drift/messages`, ({ request }) => {
    const offset = Number(new URL(request.url).searchParams.get("offset") ?? 0);
    const state = rows();
    const page = offset === 0 ? state.first : state.second;
    const revision = offset === 0 ? state.revFirst : state.revSecond;
    return HttpResponse.json({ messages: page, revision, next_offset: offset === 0 && state.first.length > 0 ? 100 : null });
  });
}

describe("useConversationHistory revision drift", () => {
  it("re-reads from the start when the revision moves mid-pagination, ending on one consistent revision", async () => {
    authHeaders.mockResolvedValue({});
    let generation = 0;
    server.use(driftHandler(() => {
      generation += 1;
      const moved = generation > 2;
      return {
        first: [driftRow(moved ? "new-question-answer" : "failed-answer", moved ? "run-new" : "run-failed")],
        second: [driftRow("new-question-answer", "run-new")],
        revFirst: moved ? 366 : 335,
        revSecond: 366,
      };
    }));
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, "s-drift"), { wrapper });
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    expect(view.result.current.entries.map((entry) => entry.operationId)).toEqual(["run-new", "run-new"]);
  });

  it("surfaces a retryable error when the revision keeps drifting", async () => {
    authHeaders.mockResolvedValue({});
    server.use(driftHandler(() => ({
      first: [driftRow("still-moving", "run-a")],
      second: [driftRow("still-moving", "run-b")],
      revFirst: 100,
      revSecond: 200,
    })));
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, "s-drift"), { wrapper });
    await waitFor(() => { expect(view.result.current.status).toBe("error"); });
  });

});

describe("useConversationHistory pagination cursor", () => {
  it("rejects a cursor that does not advance instead of re-fetching the same page", async () => {
    authHeaders.mockResolvedValue({});
    const requests: string[] = [];
    server.use(http.get(`${TEST_ORIGIN}/v1/conversations/s-loop/messages`, ({ request }) => {
      requests.push(new URL(request.url).searchParams.get("offset") ?? "missing");
      return HttpResponse.json({ messages: [historyRow(0)], revision: 1, next_offset: 0 });
    }));
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, "s-loop"), { wrapper });
    await waitFor(() => { expect(view.result.current.status).toBe("error"); });
    expect(requests).toEqual(["0"]);
  });

  it("stops requesting further pages once the query signal aborts", async () => {
    authHeaders.mockResolvedValue({});
    const requests: string[] = [];
    server.use(http.get(`${TEST_ORIGIN}/v1/conversations/s-abort/messages`, ({ request }) => {
      requests.push(new URL(request.url).searchParams.get("offset") ?? "missing");
      return HttpResponse.json({ messages: [historyRow(0)], revision: 1, next_offset: 100 });
    }));
    const controller = new AbortController();
    server.events.on("request:end", () => { controller.abort(); });
    await expect(fetchHistory(TEST_ORIGIN, "s-abort", controller.signal)).rejects.toThrow();
    expect(requests).toEqual(["0"]);
    server.events.removeAllListeners("request:end");
  });
});

describe("useConversationHistory auth header injection", () => {
  it("fetches without an Authorization header when signed out", async () => {
    authHeaders.mockResolvedValue({});
    let seen: string | null = "unset";
    server.use(
      conversationMessagesHandler("s-anon", [], (request) => {
        seen = request.headers.get("authorization");
      }),
    );
    const view = renderHistory("s-anon");
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    expect(seen).toBeNull();
  });

  it("injects the Bearer token when signed in", async () => {
    authHeaders.mockResolvedValue({ Authorization: "Bearer jwt-xyz" });
    let seen: string | null = "unset";
    server.use(
      conversationMessagesHandler("s-auth", [], (request) => {
        seen = request.headers.get("authorization");
      }),
    );
    const view = renderHistory("s-auth");
    await waitFor(() => { expect(view.result.current.status).toBe("success"); });
    expect(seen).toBe("Bearer jwt-xyz");
  });
});

describe("useConversationHistory deterministic retry discipline", () => {
  it("fails persistent drift after exactly the re-read budget under the production query client", async () => {
    authHeaders.mockResolvedValue({});
    const requests: string[] = [];
    server.use(http.get(`${TEST_ORIGIN}/v1/conversations/s-prod-drift/messages`, ({ request }) => {
      const offset = new URL(request.url).searchParams.get("offset") ?? "0";
      requests.push(offset);
      const revision = offset === "0" ? 100 : 200;
      return HttpResponse.json({
        messages: [{ role: "assistant", content: `page-${offset}`, response_data: null, created_at: "2026-08-01T00:00:00Z" }],
        revision, next_offset: offset === "0" ? 100 : null,
      });
    }));
    const client = makeQueryClient();
    const productionWrapper = ({ children }: Readonly<{ children: ReactNode }>) =>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const view = renderHook(() => useConversationHistory(TEST_ORIGIN, "s-prod-drift"), { wrapper: productionWrapper });
    await waitFor(() => { expect(view.result.current.status).toBe("error"); }, { timeout: 10_000 });
    expect(requests).toEqual(["0", "100", "0", "100", "0", "100"]);
  });
});
