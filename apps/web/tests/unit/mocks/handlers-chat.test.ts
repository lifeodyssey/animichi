/**
 * @vitest-environment jsdom
 */
import { ChatResponseDataPart, GetSessionHistoryResponse } from "@animichi/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockHandlers } from "../../../src/mocks/handlers";
import { MOCK_CONVERSATION_ID, MOCK_ORIGIN } from "../../../src/mocks/data";
import { MOCK_CHAT_STORE_KEY } from "../../../src/mocks/chat-store";
import { resetMockSessionMemory } from "../../../src/lib/dev-mock-session-storage";
import { server } from "../../msw/node";

const CHAT_URL = `${MOCK_ORIGIN}/v1/chat`;

interface TestResults {
  bangumi_id?: string;
  title?: string;
  row_count?: number;
  rows?: { id?: string; screenshot_url?: string }[];
}

interface TestItinerary {
  anime_title?: string;
  point_count?: number;
  ordered_points?: { id?: string }[];
  total_walk_minutes?: number;
  timed_itinerary?: { stops?: unknown[]; total_minutes?: number };
}

interface TestEnvelope {
  intent?: string;
  message?: string;
  generated_title?: string;
  data?: { results?: TestResults; itinerary?: TestItinerary };
}

interface TestFrame {
  type?: string;
  toolCallId?: string;
  toolName?: string;
  output?: { bangumi_id?: string; row_count?: number; point_count?: number };
  data?: unknown;
}

function frames(text: string): TestFrame[] {
  return text.split("\n").filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)) as TestFrame);
}

function settled(text: string): TestEnvelope {
  const parts = frames(text).filter((frame) => frame.type === "data-response").map((frame) => frame.data);
  return ChatResponseDataPart.parse(parts.at(-1)) as unknown as TestEnvelope;
}

function toolOutput(text: string, toolName: string): TestFrame | undefined {
  const all = frames(text);
  const callId = all.find((frame) => frame.toolName === toolName)?.toolCallId;
  return all.find((frame) => frame.toolCallId === callId && frame.output !== undefined);
}

function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(CHAT_URL, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}

function query(text: string) {
  return { messages: [{ parts: [{ type: "text", text }] }] };
}

beforeEach(() => {
  resetMockSessionMemory();
  globalThis.sessionStorage.clear();
});

function resultsOf(envelope: TestEnvelope): TestResults | undefined {
  return envelope.data?.results;
}

function itineraryOf(envelope: TestEnvelope): TestItinerary | undefined {
  return envelope.data?.itinerary;
}

describe("mock chat search streaming", () => {
  it("streams a search turn with local rich rows", async () => {
    server.use(...createMockHandlers());
    const response = await post(query("宇治の聖地を探す"));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(response.headers.get("x-session-id")).toBe(MOCK_CONVERSATION_ID);
    expect(response.headers.get("x-operation-id")).toMatch(/^op-/u);
    const text = await response.text(), envelope = settled(text);
    expect(envelope.intent).toBe("search_bangumi");
    expect(resultsOf(envelope)).toMatchObject({ bangumi_id: "12345", row_count: 5 });
    expect(resultsOf(envelope)?.rows?.[0]?.screenshot_url).toContain("/images/");
    expect(toolOutput(text, "search_bangumi")?.output?.row_count).toBe(5);
  });

  it("answers Your Name searches with that work only", async () => {
    server.use(...createMockHandlers());
    const text = await (await post(query("Find Your Name. locations"))).text(), envelope = settled(text);
    expect(resultsOf(envelope)).toMatchObject({ bangumi_id: "1001", row_count: 3 });
    expect(resultsOf(envelope)?.rows?.map((row) => row.id)).toEqual(["hida-station", "hida-suga", "tokyo-suga"]);
    expect(envelope.message).toContain("君の名は。");
    expect(envelope.generated_title).toContain("君の名は。");
    expect(toolOutput(text, "search_bangumi")?.output?.row_count).toBe(3);
  });

  it("handles malformed or partial chat bodies", async () => {
    server.use(...createMockHandlers());
    expect(resultsOf(settled(await (await post("null")).text()))?.rows).toHaveLength(5);
    expect(resultsOf(settled(await (await post("{")).text()))?.rows).toHaveLength(5);
    expect(settled(await (await post({ messages: "oops" })).text()).intent).toBe("search_bangumi");
    expect(settled(await (await post({ messages: [{ parts: "oops" }] })).text()).intent).toBe("search_bangumi");
    const mixed = await post({ messages: [{ parts: [null, 5, { type: "text" }, { type: "text", text: "ユーフォ" }] }] });
    expect(resultsOf(settled(await mixed.text()))?.bangumi_id).toBe("12345");
  });
});

describe("mock chat route and selection streaming", () => {
  it("streams a route turn with walking-only minutes", async () => {
    server.use(...createMockHandlers());
    const itinerary = itineraryOf(settled(await (await post(query("巡礼ルートを作って"))).text())) ?? {};
    expect(itinerary).toMatchObject({ anime_title: "響け！ユーフォニアム", point_count: 4, total_walk_minutes: 45 });
    expect(itinerary.timed_itinerary?.total_minutes).toBe(125);
    expect(itinerary.timed_itinerary?.stops).toHaveLength(4);
  });

  it("answers Your Name routes and picks with that work only", async () => {
    server.use(...createMockHandlers());
    const route = settled(await (await post(query("君の名は。のルートを組んで"))).text());
    expect(itineraryOf(route)?.ordered_points?.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    expect(itineraryOf(route)?.anime_title).toBe("君の名は。");
    expect(route.message).toContain("君の名は。");
    expect(route.generated_title).toContain("君の名は。");
    const selectedText = await (await post({
      messages: [{ parts: [{ type: "text", text: "君の名は。" }] }],
      selected_point_ids: ["hida-station", "hida-suga", 7],
    })).text();
    const selected = settled(selectedText);
    expect(selected.intent).toBe("plan_selected");
    expect(itineraryOf(selected)?.ordered_points?.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    expect(selected.message).toContain("君の名は。");
    expect(toolOutput(selectedText, "plan_selected")?.output?.point_count).toBe(2);
  });
});

function twoTurn(previous: string, followUp: string) {
  return {
    messages: [
      { role: "user", parts: [{ type: "text", text: previous }] },
      { role: "assistant", parts: [] },
      { role: "user", parts: [{ type: "text", text: followUp }] },
    ],
  };
}

describe("mock conversation persistence", () => {
  it("inherits the prior resolved work on an unnamed route follow-up", async () => {
    server.use(...createMockHandlers());
    const sessionId = "22222222-2222-4222-8222-bbbbbbbbbbbb";
    await (await post(query("Find Your Name. locations"), { "x-session-id": sessionId, "x-turn-id": "turn-context-1" })).text();
    const text = await (await post(twoTurn("Find Your Name. locations", "Plan a route from those spots"), {
      "x-session-id": sessionId, "x-turn-id": "turn-context-2",
    })).text();
    const route = settled(text);
    expect(route.intent).toBe("plan_route");
    expect(itineraryOf(route)).toMatchObject({ anime_title: "君の名は。", point_count: 2 });
    expect(itineraryOf(route)?.ordered_points?.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    expect(route.generated_title).toContain("君の名は。");
  });

});

describe("mock conversation context and quota fallback", () => {
  it("keeps an explicit work in the latest message ahead of inherited history", async () => {
    server.use(...createMockHandlers());
    const text = await (await post(twoTurn("Find Your Name. locations", "宇治の巡礼ルートを作って"))).text();
    expect(itineraryOf(settled(text))?.ordered_points?.map((point) => point.id)).toContain("uji-keihan");
  });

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

});

describe("mock conversation persistence", () => {
  it("restores a new conversation and its list row after handlers are recreated", async () => {
    const sessionId = "11111111-1111-4111-8111-aaaaaaaaaaaa";
    const first = createMockHandlers();
    server.use(...first);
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
