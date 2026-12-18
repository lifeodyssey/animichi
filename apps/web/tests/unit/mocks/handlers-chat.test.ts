import { ChatResponseDataPart, GetSessionHistoryResponse } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import { createMockHandlers } from "../../../src/mocks/handlers";
import { MOCK_CONVERSATION_ID, MOCK_ORIGIN } from "../../../src/mocks/data";
import { server } from "../../msw/node";

const CHAT_URL = `${MOCK_ORIGIN}/v1/chat`;

interface TestResults {
  bangumi_id?: string;
  rows?: { screenshot_url?: string }[];
}

interface TestItinerary {
  point_count?: number;
  ordered_points?: { id?: string }[];
  timed_itinerary?: { stops?: unknown[] };
}

interface TestEnvelope {
  intent: string;
  data?: { results?: TestResults; itinerary?: TestItinerary };
}

function frames(text: string): Record<string, unknown>[] {
  return text.split("\n").filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
}

function settled(text: string): TestEnvelope {
  const parts = frames(text).filter((frame) => frame.type === "data-response").map((frame) => frame.data);
  const parsed = ChatResponseDataPart.parse(parts.at(-1));
  return parsed as unknown as TestEnvelope;
}

function post(body: unknown): Promise<Response> {
  return fetch(CHAT_URL, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json" } });
}

describe("mock chat streaming handlers", () => {
  it("streams a search turn with local rich rows", async () => {
    server.use(...createMockHandlers());
    const response = await post({ messages: [{ parts: [{ type: "text", text: "宇治の聖地を探す" }] }] });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(response.headers.get("x-session-id")).toBe(MOCK_CONVERSATION_ID);
    expect(response.headers.get("x-operation-id")).toMatch(/^op-/u);
    const envelope = settled(await response.text());
    expect(envelope.intent).toBe("search_bangumi");
    expect(envelope.data?.results?.rows).toHaveLength(5);
    expect(envelope.data?.results?.rows?.[0]?.screenshot_url).toContain("/images/");
  });

  it("streams a route turn with an itinerary", async () => {
    server.use(...createMockHandlers());
    const response = await post({ messages: [{ parts: [{ type: "text", text: "巡礼ルートを作って" }] }] });
    const envelope = settled(await response.text());
    expect(envelope.intent).toBe("plan_route");
    expect(envelope.data?.itinerary?.point_count).toBe(4);
    expect(envelope.data?.itinerary?.timed_itinerary?.stops).toHaveLength(4);
  });

  it("recomputes from selected_point_ids", async () => {
    server.use(...createMockHandlers());
    const response = await post({
      messages: [{ parts: [{ type: "text", text: "君の名は。" }] }],
      selected_point_ids: ["hida-station", "hida-suga", 7],
    });
    const text = await response.text();
    const envelope = settled(text);
    expect(envelope.intent).toBe("plan_selected");
    expect(envelope.data?.itinerary?.ordered_points?.map((point) => point.id)).toEqual(["hida-station", "hida-suga"]);
    expect(frames(text).some((frame) => frame.toolName === "plan_selected")).toBe(true);
  });

  it("handles malformed or partial chat bodies", async () => {
    server.use(...createMockHandlers());
    expect(settled(await (await post("null")).text()).data?.results?.rows).toHaveLength(5);
    expect(settled(await (await post("{")).text()).data?.results?.rows).toHaveLength(5);
    expect(settled(await (await post({ messages: "oops" })).text()).intent).toBe("search_bangumi");
    expect(settled(await (await post({ messages: [{ parts: "oops" }] })).text()).intent).toBe("search_bangumi");
    const mixed = await post({ messages: [{ parts: [null, 5, { type: "text" }, { type: "text", text: "ユーフォ" }] }] });
    expect(settled(await mixed.text()).data?.results?.bangumi_id).toBe("12345");
  });
});

describe("mock session resource handlers", () => {
  it("serves health, conversation history, idle stream, adopt, and BYOK probe", async () => {
    server.use(...createMockHandlers());
    expect(await (await fetch(`${MOCK_ORIGIN}/healthz`)).json()).toEqual({ ok: true });
    const list = await (await fetch(`${MOCK_ORIGIN}/v1/conversations`)).json() as { session_id: string }[];
    expect(list.map((row) => row.session_id)).toEqual([MOCK_CONVERSATION_ID, "s-suzume"]);
    const uji = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/${MOCK_CONVERSATION_ID}/messages`)).json());
    expect(uji.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    const suzume = GetSessionHistoryResponse.parse(await (await fetch(`${MOCK_ORIGIN}/v1/conversations/s-suzume/messages`)).json());
    expect(suzume.messages[1]?.response_data?.intent).toBe("search_bangumi");
    const idle = await fetch(`${MOCK_ORIGIN}/v1/conversations/${MOCK_CONVERSATION_ID}/stream`);
    expect(idle.status).toBe(204);
    expect(await (await fetch(`${MOCK_ORIGIN}/v1/sessions/adopt`, { method: "POST" })).json()).toEqual({ adopted: 1, noop_class: null });
    const probe = await fetch(`${MOCK_ORIGIN}/v1/byok/probe`, { method: "POST" });
    expect(await probe.json()).toEqual({ vision: true, reachable: true, error_code: null });
  });
});
