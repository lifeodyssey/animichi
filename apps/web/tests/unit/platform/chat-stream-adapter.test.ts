/**
 * SUT: `chat-stream-adapter` — the pure translation between the production
 * agent tier's UIMessage stream and the v2 Session stream parts. Behavioral
 * contracts: text deltas accumulate per id, tool starts map to fox stages,
 * the answer envelope emits assistant text / clarify chips / itinerary ids,
 * error chunks and HTTP refusals classify into the v2 error enum, and
 * nothing malformed ever translates.
 */

import { describe, expect, it } from "vitest";
import {
  agentChatBody, agentErrorCode, agentFailurePart, agentStreamState, framePayload, nextTurnId, parseUiMessageChunk, translateChunk,
} from "../../../src/platform/workbench/chat-stream-adapter";

function stateWith(payloads: readonly string[]) {
  const state = agentStreamState();
  const events = payloads.flatMap((payload) => translateChunk(state, payload));
  return { state, events };
}

describe("agentChatBody", () => {
  it("builds the envelope the native chat-envelope reader accepts", () => {
    const body = agentChatBody("session-1", "user-turn-1", "宇治の聖地を教えて") as { id: string; messages: { role: string; parts: { type: string; text: string }[] }[]; trigger: string };
    expect(body.id).toBe("session-1");
    expect(body.trigger).toBe("submit-message");
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.role).toBe("user");
    expect(body.messages[0]?.parts[0]?.text).toBe("宇治の聖地を教えて");
  });

  it("mints distinct turn ids so a retried POST dedupes to the committed turn", () => {
    expect(nextTurnId()).not.toBe(nextTurnId());
    expect(nextTurnId().startsWith("turn-")).toBe(true);
  });
});

describe("parseUiMessageChunk and framePayload", () => {
  it("drops the DONE sentinel, malformed JSON and non-object payloads", () => {
    expect(parseUiMessageChunk("[DONE]")).toBeUndefined();
    expect(parseUiMessageChunk("not json")).toBeUndefined();
    expect(parseUiMessageChunk("42")).toBeUndefined();
    expect(parseUiMessageChunk('{"type":"finish"}')).toEqual({ type: "finish" });
  });

  it("joins a frame's data lines and skips heartbeat comments", () => {
    expect(framePayload("data: {\"a\":1}\n")).toBe("{\"a\":1}");
    expect(framePayload(": heartbeat")).toBeUndefined();
    expect(framePayload("data: {\"a\":\ndata: 1}")).toBe("{\"a\":\n1}");
  });
});

describe("the UIMessage translation", () => {
  it("accumulates text deltas per message id and re-emits the whole bubble", () => {
    const { events } = stateWith([
      JSON.stringify({ type: "text-delta", id: "m-1", delta: "宇治橋" }),
      JSON.stringify({ type: "text-delta", id: "m-1", delta: "から歩きましょう" }),
    ]);
    expect(events).toEqual([
      { type: "assistant", messageId: "m-1", text: "宇治橋" },
      { type: "assistant", messageId: "m-1", text: "宇治橋から歩きましょう" },
    ]);
  });

});

describe("deltas, stages and answers", () => {
  it("ignores malformed deltas and empty accumulation", () => {
    const { events } = stateWith([JSON.stringify({ type: "text-delta", id: 4, delta: "x" }), JSON.stringify({ type: "text-delta", id: "m", delta: 4 })]);
    expect(events).toEqual([]);
  });

  it("maps tool starts onto fox stages", () => {
    const { events } = stateWith([
      JSON.stringify({ type: "tool-input-start", toolCallId: "t1", toolName: "plan_route" }),
      JSON.stringify({ type: "tool-input-start", toolCallId: "t2", toolName: "resolve_anime" }),
      JSON.stringify({ type: "tool-input-start", toolCallId: "t3", toolName: "unknown_tool" }),
      JSON.stringify({ type: "tool-input-start", toolCallId: "t4" }),
    ]);
    expect(events).toEqual([
      { type: "stage", stage: "planning" },
      { type: "stage", stage: "curating" },
    ]);
  });

  it("emits the answer text of a general_qa data-response", () => {
    const data = { intent: "general_qa", message: "宇治は響け！ユーフォニアムの舞台です" };
    const { events } = stateWith([JSON.stringify({ type: "data-response", id: "response", data })]);
    expect(events).toEqual([{ type: "assistant", messageId: "response", text: data.message }]);
  });

  it("emits clarify chips when two or more candidates carry id and title", () => {
    const data = { intent: "clarify", message: "どちらの作品ですか？", data: { candidates: [
      { id: "2800", title: "響け！ユーフォニアム" },
      { id: "2967", title: "響け！ユーフォニアム2" },
      { title: "id のない候補" },
    ] } };
    const { events } = stateWith([JSON.stringify({ type: "data-response", id: "response", data })]);
    const clarify = events.find((event) => event.type === "clarify");
    expect(clarify).toMatchObject({ question: "どちらの作品ですか？" });
    if (clarify?.type === "clarify") expect(clarify.choices).toHaveLength(2);
  });

});

describe("itinerary and failure translation", () => {
  it("emits no chips for a single-candidate or invalid clarification", () => {
    const single = { intent: "clarify", data: { reason: "どれ？", candidates: [{ id: "1", title: "one" }] } };
    const { events } = stateWith([JSON.stringify({ type: "data-response", id: "response", data: single })]);
    expect(events.filter((event) => event.type === "clarify")).toEqual([]);
    const { events: bad } = stateWith([JSON.stringify({ type: "data-response", data: { intent: "general_qa", foreign: true } })]);
    expect(bad).toEqual([]);
  });

  it("extracts itinerary point ids from ordered_points strings, deduplicated in order", () => {
    /* The wire union accepts EITHER a string array OR a Point-object array —
     * a mixed array validates as neither, so the adapter only ever meets
     * homogeneous ones; strings are the shape plan_route answers carry. */
    const data = { intent: "plan_route", data: { itinerary: { ordered_points: ["p1", "p2", "p1"] } } };
    const { events } = stateWith([JSON.stringify({ type: "data-response", id: "response", data })]);
    expect(events).toEqual([{ type: "itinerary", pointIds: ["p1", "p2"] }]);
  });

  it("extracts itinerary point ids from ordered_points Point objects", () => {
    const point = (id: string) => ({ id, name: id, bangumi_id: "2800", screenshot_url: "", latitude: 34.9, longitude: 135.8 });
    const data = { intent: "plan_route", data: { itinerary: { ordered_points: [point("p1"), point("p2")] } } };
    const { events } = stateWith([JSON.stringify({ type: "data-response", id: "response", data })]);
    expect(events).toEqual([{ type: "itinerary", pointIds: ["p1", "p2"] }]);
  });

  it("ignores itinerary ids on non-planning intents and empty plans", () => {
    const qa = { intent: "general_qa", data: { itinerary: { ordered_points: ["p1"] } } };
    const { events } = stateWith([JSON.stringify({ type: "data-response", id: "response", data: qa })]);
    expect(events.filter((event) => event.type === "itinerary")).toEqual([]);
    const empty = { intent: "plan_route", data: { itinerary: {} } };
    const { events: none } = stateWith([JSON.stringify({ type: "data-response", data: empty })]);
    expect(none.filter((event) => event.type === "itinerary")).toEqual([]);
  });

  it("turns error chunks into retryable upstream failures", () => {
    const { events } = stateWith([JSON.stringify({ type: "error", errorText: "model unavailable" })]);
    expect(events).toEqual([{ type: "failure", message: "model unavailable" }]);
    const { events: empty } = stateWith([JSON.stringify({ type: "error", errorText: "" })]);
    expect(empty).toEqual([{ type: "failure", message: "upstream error" }]);
    expect(agentFailurePart("model unavailable")).toEqual({ type: "session_error", code: "upstream_unavailable", message: "model unavailable", retryable: true });
  });
});

describe("agentErrorCode", () => {
  it("classifies quota refusals as rate_limited, malformed input as invalid_input, the rest upstream", () => {
    expect(agentErrorCode(429, undefined)).toBe("rate_limited");
    expect(agentErrorCode(403, "anon_quota_exhausted")).toBe("rate_limited");
    expect(agentErrorCode(403, "turnstile_required")).toBe("upstream_unavailable");
    expect(agentErrorCode(422, undefined)).toBe("invalid_input");
    expect(agentErrorCode(500, undefined)).toBe("upstream_unavailable");
  });
});
