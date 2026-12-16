/**
 * @vitest-environment jsdom
 */
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { useConversationHistory } from "../../../src/features/chat/use-conversation-history";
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
