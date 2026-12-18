import assert from "node:assert/strict";
import test from "node:test";
import { selectionEntryData } from "@animichi/agent/selection-entry";
import type { Entry, MessageEntry } from "@earendil-works/pi-agent-core/harness/session";
import { SecretScrub } from "../src/agent/egress/secret-scrub.ts";
import { historyAnswers } from "../src/agent/views/history-record.ts";

// SUT: the multi-turn projection a restored conversation depends on (#2004,
// browser replay). The browser reads `response_data` of every answer, not only
// the latest run's: an earlier turn's map, route and gallery data must survive
// verbatim, and a deterministic selection turn must carry the same shape,
// without any internal annotation or key material.

function toolResult(id: string, seq: number, details: Extract<MessageEntry["message"], { role: "toolResult" }>["details"]): MessageEntry {
  return { id, parentId: null, seq, timestamp: 0, type: "message", message: {
    role: "toolResult", toolName: "respond", toolCallId: id, isError: false, timestamp: 0, content: [], details,
  } };
}

function routeRows(prefix: string) {
  return [
    { id: `${prefix}-bridge`, name: `${prefix}橋`, lat: 34.893, lng: 135.8077, screenshot_url: `/${prefix}-a.webp`, episode: 8 },
    { id: `${prefix}-station`, name: `${prefix}駅`, lat: 34.8945, lng: 135.8079, screenshot_url: "", episode: -1 },
  ];
}

function routeDetails(run: string) {
  return { intent: "plan_route", status: "ok", message: `Route ${run}`, success: true,
    data: { itinerary: { ordered_points: routeRows(run), point_count: 2, total_walk_minutes: 20 } } };
}

void test("every turn's answer keeps its own distinct route rows, not only the latest run's", () => {
  const first = toolResult("answer-1", 1, routeDetails("one"));
  const second = toolResult("answer-2", 2, routeDetails("two"));
  const runs = new Map([[first.id, "run-1"], [second.id, "run-2"]]);
  const answers = historyAnswers([first, second], runs, new SecretScrub());
  const data = [...answers.values()].map((answer) => (answer.response_data as Record<string, unknown> | null)?.data);
  assert.deepEqual(data[0], routeDetails("one").data, "the earlier run keeps ITS OWN points and order, not the latest turn's copy");
  assert.deepEqual(data[1], routeDetails("two").data);
  assert.notDeepEqual(data[0], data[1], "the fixture itself distinguishes the two turns");
  assert.deepEqual([...answers.values()].map((answer) => answer.operation_id), ["run-1", "run-2"]);
});

void test("a selection answer keeps its itinerary rows and scrubs key-shaped values in its text", () => {
  const probe = ["sk", "fixture-fixture-fixture"].join("-");
  const rows = routeRows("picked");
  const response = { intent: "plan_selected" as const, status: "ok", message: `Picked route ${probe}`,
    data: { results: { rows }, itinerary: { ordered_points: rows, point_count: 2 } } };
  const selection: Entry = { id: "selection", parentId: null, seq: 1, timestamp: 0, type: "custom", customType: "animichi.selection",
    data: selectionEntryData("request-key", {
      request: { of: "points", pointIds: ["picked-bridge"], origin: null, locale: "en" }, step: "plan_selected", status: "ok",
      clarificationId: null, rows: [], omitted: [], currentAnime: null, response,
    }),
  };
  const answers = historyAnswers([selection], new Map(), new SecretScrub());
  const projected = answers.get(selection)?.response_data as Record<string, unknown> | null;
  assert.ok(projected, "the deterministic selection answer is a structured answer");
  assert.deepEqual((projected.data as { itinerary?: { ordered_points?: unknown[] } }).itinerary?.ordered_points, rows, "the selection rows survive in full, in order");
  assert.deepEqual((projected.data as { results?: { rows?: unknown[] } }).results?.rows, rows);
  assert.doesNotMatch(JSON.stringify(projected), new RegExp(probe.replace("-", "\\-")));
  assert.equal((projected as { message?: string }).message, "Picked route [redacted]");
  assert.equal(answers.get(selection)?.content, "Picked route [redacted]");
});

void test("a selection row carries its entry identity and a model row never does", () => {
  const rows = routeRows("picked");
  const response = { intent: "plan_selected" as const, status: "ok", message: "Picked route",
    data: { results: { rows }, itinerary: { ordered_points: rows, point_count: 2 } } };
  const selection: Entry = { id: "picked-entry", parentId: null, seq: 1, timestamp: 0, type: "custom", customType: "animichi.selection",
    data: selectionEntryData("request-key", {
      request: { of: "points", pointIds: ["picked-bridge"], origin: null, locale: "en" }, step: "plan_selected", status: "ok",
      clarificationId: null, rows: [], omitted: [], currentAnime: null, response,
    }),
  };
  const model = toolResult("answer-1", 2, routeDetails("one"));
  const answers = historyAnswers([selection, model], new Map([[model.id, "run-1"]]), new SecretScrub());
  assert.equal(answers.get(selection)?.entry_id, "picked-entry", "the transcript row and the settled stream share the entry id");
  assert.equal(answers.get(model)?.entry_id, undefined, "model rows identify by operation id alone");
  assert.equal(answers.get(model)?.operation_id, "run-1");
});
