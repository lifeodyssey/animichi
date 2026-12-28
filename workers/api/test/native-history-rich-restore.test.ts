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

type PersistedRoutePoint = Record<string, unknown>;

interface PersistedRouteAnswer {
  data: {
    results: { rows: PersistedRoutePoint[] };
    itinerary: { ordered_points: PersistedRoutePoint[] };
  };
};

function routeRowsOf(projected: Record<string, unknown>): [PersistedRoutePoint[], PersistedRoutePoint[]] {
  const answer = projected as unknown as PersistedRouteAnswer;
  return [answer.data.results.rows, answer.data.itinerary.ordered_points];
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

void test("persisted screenshot paths in search and itinerary rows follow the row's own ID", () => {
  const rows = [
    { ...routeRows("old")[0], screenshot_url: "/img/screenshot/bridge.jpg" },
    { ...routeRows("old")[1], screenshot_url: "/img/2024/station.jpg?plan=h160" },
    { ...routeRows("old")[0], id: "unsafe", screenshot_url: "/img/../a.jpg" },
  ];
  const entry = toolResult("legacy-images", 1, {
    intent: "plan_route", status: "ok", message: "Saved journey", success: true,
    data: { results: { rows }, itinerary: { ordered_points: rows, point_count: rows.length } },
  });
  const answer = historyAnswers([entry], new Map(), new SecretScrub()).get(entry);
  assert.ok(answer?.response_data);
  const expected = ["/img/points/old-bridge", "/img/points/old-station", ""];
  for (const points of routeRowsOf(answer.response_data)) assert.deepEqual(points.map((row) => row.screenshot_url), expected);
  assert.equal(rows[0]?.screenshot_url, "/img/screenshot/bridge.jpg");
});

void test("legacy dirty origin_url values do not remove a persisted answer", () => {
  const rows = [
    { ...routeRows("legacy")[0], origin_url: "javascript:alert(1)" },
    { ...routeRows("legacy")[1], origin_url: "https://origin.invalid/legacy" },
  ];
  const response = { intent: "plan_route" as const, status: "ok", message: "Legacy route", success: true,
    data: { results: { rows }, itinerary: { ordered_points: rows, point_count: 2 } } };
  const entry = toolResult("legacy-answer", 1, response);
  const answers = historyAnswers([entry], new Map(), new SecretScrub());
  const answer = answers.get(entry);
  assert.ok(answer, "the persisted answer survives legacy URL cleanup");
  assert.ok(answer.response_data);
  const [resultRows, itineraryRows] = routeRowsOf(answer.response_data);
  assert.equal(resultRows.length, 2);
  assert.equal(itineraryRows.length, 2);
  assert.equal(resultRows[0]?.origin_url, undefined);
  assert.equal(itineraryRows[0]?.origin_url, undefined);
  assert.equal(resultRows[1]?.origin_url, "https://origin.invalid/legacy");
});
void test("legacy selection answers survive history projection", () => {
  const point = { id: "legacy-point", name: "Station", bangumi_id: "1", screenshot_url: "", latitude: 35, longitude: 139 };
  const result = {
    request: { of: "points" as const, pointIds: [point.id], origin: null, locale: "en" }, step: "plan_selected" as const,
    status: "ok" as const, clarificationId: null, rows: [point],
    itinerary: { ordered_points: [point], point_count: 1, timed_itinerary: { stops: [], legs: [], total_minutes: 10, total_distance_m: 0, pacing: "normal" as const } },
    omitted: [], currentAnime: null,
    response: { intent: "plan_selected" as const, status: "ok", message: "Picked", success: true,
      data: { results: { rows: [point] }, itinerary: { ordered_points: [point], point_count: 1 } } },
  };
  const persisted = JSON.parse(JSON.stringify(selectionEntryData("legacy-pick", result))) as Record<string, unknown>;
  dirtyPointUrls(persisted);
  const selection: Entry = { id: "legacy-selection", parentId: null, seq: 1, timestamp: 0, type: "custom",
    customType: "animichi.selection", data: persisted as never };
  const answer = historyAnswers([selection], new Map(), new SecretScrub()).get(selection);
  assert.ok(answer?.response_data);
  const data = answer.response_data.data as { results?: { rows?: Record<string, unknown>[] } };
  const results = data.results;
  assert.ok(results);
  assert.equal(results.rows?.length, 1);
  assert.equal(results.rows[0]?.origin_url, undefined);
});

function dirtyPointUrls(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(dirtyPointUrls);
    return;
  }
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  if ("id" in record && "latitude" in record && "longitude" in record) record.origin_url = "javascript:alert(1)";
  Object.values(record).forEach(dirtyPointUrls);
}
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
