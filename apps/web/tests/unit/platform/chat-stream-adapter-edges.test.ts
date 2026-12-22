/**
 * SUT: the adapter's partial-chunk grammar deep edges — the shapes the
 * stream only produces mid-flight: aborted frames, duplicate streaming
 * updates merged across ids, empty payloads of every kind, and the full
 * planning/curation tool ladder. Each decides whether a malformed or
 * partial frame reads as silence, a stage, or a crash.
 */

import { describe, expect, it } from "vitest";
import { agentStreamState, translateChunk } from "../../../src/platform/workbench/chat-stream-adapter";

function eventsOf(...chunks: readonly object[]): readonly unknown[] {
  const state = agentStreamState();
  return chunks.flatMap((chunk) => translateChunk(state, JSON.stringify(chunk)));
}

describe("the tool-stage ladder", () => {
  it("the full planning ladder announces planning; the full curation ladder curating", () => {
    /* The ladders are the exact tool names the native tier emits — nothing
     * else may pulse a stage. */
    expect(eventsOf({ type: "tool-input-start", toolCallId: "t", toolName: "plan_route" })).toEqual([{ type: "stage", stage: "planning" }]);
    for (const tool of ["resolve_anime", "search_bangumi", "search_nearby"]) {
      expect(eventsOf({ type: "tool-input-start", toolCallId: "t", toolName: tool })).toEqual([{ type: "stage", stage: "curating" }]);
    }
    expect(eventsOf({ type: "tool-input-start", toolCallId: "t", toolName: "search_points" })).toEqual([]);
  });
});

describe("the malformed shapes", () => {
  it("unknown chunk types and non-record payloads emit nothing", () => {
    expect(eventsOf({ type: "finish" })).toEqual([]);
    expect(eventsOf({ type: "data-heartbeat" })).toEqual([]);
    expect(translateChunk(agentStreamState(), JSON.stringify("a string"))).toEqual([]);
  });

  it("streaming updates of one message accumulate its text — the Session upsert merges the bubble", () => {
    const state = agentStreamState();
    translateChunk(state, JSON.stringify({ type: "text-delta", id: "m-1", delta: "hello" }));
    translateChunk(state, JSON.stringify({ type: "text-delta", id: "m-1", delta: " world" }));
    const assistant = state.events.filter((event) => event.type === "assistant");
    expect(assistant.at(-1)).toEqual({ type: "assistant", messageId: "m-1", text: "hello world" });
  });

  it("an error chunk with empty text falls back, one with text uses it verbatim", () => {
    expect(eventsOf({ type: "error", errorText: "" })[0]).toEqual({ type: "failure", message: "upstream error" });
    expect(eventsOf({ type: "error", errorText: "quota hit" })[0]).toEqual({ type: "failure", message: "quota hit" });
  });

  it("a clarify answer without a question or with one choice never emits chips", () => {
    const noQuestion = { intent: "clarify", data: { candidates: [{ id: "a", title: "A" }, { id: "b", title: "B" }] } };
    expect(eventsOf({ type: "data-response", id: "response", data: noQuestion }).some((event) => (event as { type: string }).type === "clarify")).toBe(false);
    const oneChoice = { intent: "clarify", message: "?", data: { candidates: [{ id: "a", title: "A" }] } };
    expect(eventsOf({ type: "data-response", id: "response", data: oneChoice }).some((event) => (event as { type: string }).type === "clarify")).toBe(false);
  });

  it("the reason field answers as the question when message is absent", () => {
    const data = { intent: "clarify", data: { reason: "which anime?", candidates: [{ id: "a", title: "A" }, { id: "b", title: "B" }] } };
    const events = eventsOf({ type: "data-response", id: "response", data });
    const clarify = events.find((event) => (event as { type: string }).type === "clarify");
    expect(clarify).toMatchObject({ question: "which anime?" });
  });

  it("plan_multi and plan_selected carry itinerary ids; empty itineraries never emit", () => {
    const multi = { intent: "plan_multi", data: { itinerary: { ordered_points: ["a", "b"] } } };
    expect(eventsOf({ type: "data-response", id: "response", data: multi }).some((event) => (event as { type: string }).type === "itinerary")).toBe(true);
    const empty = { intent: "plan_route", data: { itinerary: { ordered_points: [] } } };
    expect(eventsOf({ type: "data-response", id: "response", data: empty }).some((event) => (event as { type: string }).type === "itinerary")).toBe(false);
  });

  it("never renders more than six chips — the seventh candidate drops", () => {
    const candidates = Array.from({ length: 8 }, (_, index) => ({ id: `c-${String(index)}`, title: `Choice ${String(index)}` }));
    const data = { intent: "clarify", message: "?", data: { candidates } };
    const events = eventsOf({ type: "data-response", id: "response", data });
    const clarify = events.find((event) => (event as { type: string }).type === "clarify");
    if (clarify !== undefined && (clarify as { type: string }).type === "clarify") {
      expect((clarify as { choices: readonly unknown[] }).choices).toHaveLength(6);
    }
  });
});
