/**
 * @vitest-environment jsdom
 */
import { GetSessionHistoryResponse } from "@animichi/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_CHAT_STORE_KEY } from "../../../src/mocks/chat-store";
import { MOCK_CONVERSATION_ID, MOCK_ORIGIN } from "../../../src/mocks/data";
import { createMockHandlers } from "../../../src/mocks/handlers";
import { resetMockSessionMemory } from "../../../src/lib/dev-mock-session-storage";
import { server } from "../../msw/node";
import { post, query, twoTurn } from "./chat-handler-helpers";

beforeEach(() => {
  resetMockSessionMemory();
  globalThis.sessionStorage.clear();
});

describe("mock conversation persistence", () => {
  it("keeps the updated chat turn visible when sessionStorage writes quota-fail", async () => {
    server.use(...createMockHandlers());
    const sessionId = "33333333-3333-4333-8333-cccccccccccc";
    await (await post(query("Find Your Name. locations"), { "x-session-id": sessionId, "x-turn-id": "quota-1" })).text();
    const stale = globalThis.sessionStorage.getItem(MOCK_CHAT_STORE_KEY);
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("quota", "QuotaExceededError"); });
    await (await post(twoTurn("Find Your Name. locations", "Plan a route from those spots"), {
      "x-session-id": sessionId, "x-turn-id": "quota-2",
    })).text();
    const history = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/${sessionId}/messages`)).json());
    expect(history.messages).toHaveLength(4);
    expect(history.messages.at(-1)?.response_data?.intent).toBe("plan_route");
    expect(globalThis.sessionStorage.getItem(MOCK_CHAT_STORE_KEY)).toBe(stale);
    setItem.mockRestore();
  });

  it("restores a new conversation and its list row after handlers are recreated", async () => {
    const sessionId = "11111111-1111-4111-8111-aaaaaaaaaaaa";
    server.use(...createMockHandlers());
    await (await post(query("君の名は。の聖地を探す"), { "x-session-id": sessionId, "x-turn-id": "turn-new-1" })).text();
    expect(globalThis.sessionStorage.getItem(MOCK_CHAT_STORE_KEY)).toContain(sessionId);
    const history = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/${sessionId}/messages`)).json());
    expect(history.messages.map((message) => message.content)).toEqual(["君の名は。の聖地を探す", expect.stringContaining("君の名は。")]);

    server.use(...createMockHandlers());
    const listed = await (await fetch(`${MOCK_ORIGIN}/v1/conversations`)).json() as { session_id: string; title?: string }[];
    expect(listed[0]).toMatchObject({ session_id: sessionId, title: "君の名は。の聖地巡礼" });
    const restored = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/${sessionId}/messages`)).json());
    expect(restored.messages).toHaveLength(2);
  });

  it("extends seeded history, dedupes a retried turn, and never falls back to Uji", async () => {
    server.use(...createMockHandlers());
    await (await post(query("九州の聖地は？"), { "x-session-id": "s-suzume", "x-turn-id": "turn-extra" })).text();
    await (await post(query("九州の聖地は？"), { "x-session-id": "s-suzume", "x-turn-id": "turn-extra" })).text();
    const extended = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/s-suzume/messages`)).json());
    expect(extended.messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
    const unknown = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/unknown-session/messages`)).json());
    expect(unknown.messages).toEqual([]);
  });
});

describe("mock session and BYOK resources", () => {
  it("serves health, seeded history, idle stream, adopt, and BYOK probe", async () => {
    server.use(...createMockHandlers());
    expect(await (await fetch(`${MOCK_ORIGIN}/healthz`)).json()).toEqual({ ok: true });
    const list = await (await fetch(`${MOCK_ORIGIN}/v1/conversations`)).json() as { session_id: string }[];
    expect(list.map((row) => row.session_id)).toEqual([MOCK_CONVERSATION_ID, "s-suzume"]);
    const uji = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/${MOCK_CONVERSATION_ID}/messages`)).json());
    expect(uji.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const idle = await fetch(`${MOCK_ORIGIN}/v1/conversations/${MOCK_CONVERSATION_ID}/stream`);
    expect(idle.status).toBe(204);
    expect(await (await fetch(`${MOCK_ORIGIN}/v1/sessions/adopt`, { method: "POST" })).json()).toEqual({ adopted: 1, noop_class: null });
    expect(await (await fetch(`${MOCK_ORIGIN}/v1/byok/probe`, { method: "POST" })).json()).toEqual({ vision: true, reachable: true, error_code: null });
  });
});
