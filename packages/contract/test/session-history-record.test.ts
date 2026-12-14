/**
 * #2004: the per-turn record on `GET /v1/conversations/{id}/messages` —
 * `tool_results`, `calls` and `runs`, and the widened `response_data`.
 *
 * Every one of these fields is additive and optional. The binding constraint,
 * the same one `session-run-status.test.ts` and `session-history-steps.test.ts`
 * pin for their own fields: a payload captured before this card — no
 * `tool_results`/`calls`/`runs` keys anywhere, and the exact two-key
 * `response_data` — parses byte-for-byte unchanged, or a client on the old
 * shape breaks the moment the edge publishes the new one. The baseline
 * assertion below pins those legacy fields to their exact values.
 *
 * test-type: api.
 */

import { describe, expect, it } from "vitest";
import {
  GetSessionHistoryResponse,
  SessionHistoryCall,
  SessionHistoryToolResult,
  SessionHistoryUsage,
} from "../src/session-history-contract.js";

const RUN_ID = "0199ab00-1111-7000-8000-000000000001";
const RUN_ID_2 = "0199ab00-1111-7000-8000-000000000002";
const ENTRY_ID = "entry-0199ab00";

/**
 * The complete legacy payload shape served before this card, pinned as one literal so pagination,
 * operation ids, steps and every field of a message keep the exact shape a legacy client was written
 * against. A paginated conversation with two runs: the second page of its transcript, each message
 * naming the operation that wrote it, and the executed steps of both runs.
 */
function legacyPayload() {
  return {
    messages: [
      { role: "user", content: "秩父の聖地を回りたい", response_data: null, created_at: "2026-08-01T10:00:00Z", operation_id: RUN_ID },
      {
        role: "assistant",
        content: "ルートを作成しました。",
        response_data: { intent: "search_bangumi", success: true },
        created_at: "2026-08-01T10:00:03Z",
        operation_id: RUN_ID,
      },
    ],
    revision: 42,
    next_offset: 20,
    run: { run_id: RUN_ID, status: "succeeded", reason: null },
    steps: [
      { run_id: RUN_ID, step_index: 0, tool_name: "search_bangumi", params: "{\"bangumi_id\":\"123\"}" },
      { run_id: RUN_ID, step_index: 1, tool_name: "respond", params: "{\"kind\":\"search\"}" },
      { run_id: RUN_ID_2, step_index: 0, tool_name: "plan_route", params: "{\"search_result_ref\":\"x\"}" },
    ],
  };
}

describe("the legacy surface parses unchanged", () => {
  it("parses the complete pre-widening shape byte-for-byte, none of the new keys anywhere", () => {
    const legacy = legacyPayload();
    expect(GetSessionHistoryResponse.parse(legacy)).toStrictEqual(legacy);
  });

  it("parses the explicit nulls the retired route sent for the same page", () => {
    const parsed = GetSessionHistoryResponse.parse({ ...legacyPayload(), tool_results: null, calls: null, runs: null });
    expect(parsed.tool_results).toBeNull();
    expect(parsed.calls).toBeNull();
    expect(parsed.runs).toBeNull();
  });
});

describe("the widened response_data", () => {
  it("carries the full scrubbed structured answer, every field optional", () => {
    const parsed = GetSessionHistoryResponse.parse({
      ...legacyPayload(),
      messages: [{
        role: "assistant", content: "Here is the route.", created_at: "2026-08-01T10:00:03Z",
        response_data: {
          intent: "plan_route", success: true, status: "partial", message: "Here is the route.",
          data: { itinerary: { point_count: 2 } }, ui: { component: "route" }, generated_title: "聖地巡礼",
        },
      }],
    });
    expect(parsed.messages[0]?.response_data).toEqual({
      intent: "plan_route", success: true, status: "partial", message: "Here is the route.",
      data: { itinerary: { point_count: 2 } }, ui: { component: "route" }, generated_title: "聖地巡礼",
    });
  });

  it("never narrows the existing two-key shape", () => {
    const parsed = GetSessionHistoryResponse.parse(legacyPayload());
    expect(parsed.messages[1]?.response_data).toEqual({ intent: "search_bangumi", success: true });
  });
});

describe("one tool result of the main branch", () => {
  const toolResult = (overrides: Record<string, unknown> = {}): unknown => ({
    run_id: RUN_ID, entry_id: ENTRY_ID, seq: 7, tool_call_id: "call-1",
    tool_name: "translate_anime_title", is_error: false, result: '{"translated":"你的名字。"}', ...overrides,
  });

  it("carries its entry, its call, and the scrubbed result as JSON text", () => {
    expect(SessionHistoryToolResult.parse(toolResult())).toEqual(toolResult());
  });

  it("allows a null run for a forked session and a null result for an error entry", () => {
    expect(SessionHistoryToolResult.parse(toolResult({ run_id: null, is_error: true, result: null }))).toEqual(
      toolResult({ run_id: null, is_error: true, result: null }));
  });

  it("refuses a result that is not a string", () => {
    expect(() => SessionHistoryToolResult.parse(toolResult({ result: { translated: "x" } }))).toThrow();
  });

  it("refuses malformed JSON text", () => {
    expect(SessionHistoryToolResult.safeParse(toolResult({ result: "not-json" })).success).toBe(false);
  });
});

describe("one recorded model call", () => {
  const usage = { input: 30, output: 20, cache_read: 0, cache_write: 0, total_tokens: 50, cost: 0.0001 };
  const call = (overrides: Record<string, unknown> = {}): unknown => ({
    run_id: RUN_ID, entry_id: ENTRY_ID, seq: 3, kind: "assistant",
    provider: "anthropic", model: "claude-sonnet-4-5", usage, ...overrides,
  });

  it("carries per-call snake_case usage, never cumulative totals", () => {
    expect(SessionHistoryCall.parse(call())).toEqual(call());
  });

  it("carries the tool identity of a tool-side completion, nullable for legacy rows", () => {
    expect(SessionHistoryCall.parse(call({ kind: "tool", tool_name: "translate_anime_title" }))).toEqual(
      call({ kind: "tool", tool_name: "translate_anime_title" }));
    expect(SessionHistoryCall.parse(call({ kind: "tool", tool_name: "translate_anime_title", provider: null, model: null, run_id: null }))).toEqual(
      call({ kind: "tool", tool_name: "translate_anime_title", provider: null, model: null, run_id: null }));
  });

  it("refuses negative or fractional usage", () => {
    expect(() => SessionHistoryUsage.parse({ ...usage, input: -1 })).toThrow();
    expect(() => SessionHistoryUsage.parse({ ...usage, output: 1.5 })).toThrow();
    expect(() => SessionHistoryUsage.parse({ ...usage, cost: -0.1 })).toThrow();
  });
});

describe("the widened page", () => {
  it("carries tool results, calls and per-run statuses alongside the legacy fields", () => {
    const parsed = GetSessionHistoryResponse.parse({
      ...legacyPayload(),
      tool_results: [{ run_id: RUN_ID, entry_id: ENTRY_ID, seq: 7, tool_call_id: "c", tool_name: "respond", is_error: false, result: "{}" }],
      calls: [{ run_id: RUN_ID, entry_id: ENTRY_ID, seq: 3, kind: "assistant", provider: "anthropic", model: "m",
        usage: { input: 1, output: 1, cache_read: 0, cache_write: 0, total_tokens: 2, cost: 0 } }],
      runs: [{ run_id: RUN_ID, status: "succeeded" }, { run_id: "0199ab00-1111-7000-8000-000000000002", status: "failed", reason: "deadline_exceeded" }],
    });
    expect(parsed.tool_results).toHaveLength(1);
    expect(parsed.calls).toHaveLength(1);
    expect(parsed.runs?.map((run) => run.status)).toEqual(["succeeded", "failed"]);
  });
});
