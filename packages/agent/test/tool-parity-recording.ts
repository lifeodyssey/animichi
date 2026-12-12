/**
 * The recording catalog transport behind the tool/catalog parity tests
 * (issue #2001). Every answer is schema-valid for the operation its path
 * names — the client's `ResponseValidationPlugin` would reject anything
 * else. Unmapped requests are recorded by path before rejection so a tool
 * cannot hide an undeclared call by handling the transport error.
 */
import assert from "node:assert/strict";
import type { SuiteContext, TestContext } from "node:test";
import { getOrThrow } from "@earendil-works/pi-agent-core";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type JsonObject } from "@earendil-works/pi-ai";
import { fixture, harnessFor } from "./native-tool-fixture.ts";

export const POINT = { id: "point-1", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };

const PATH_OPERATIONS: Readonly<Record<string, string>> = {
  "/catalog/resolve": "resolve",
  "/catalog/points-by-bangumi-id": "pointsByBangumiId",
  "/catalog/nearby": "nearby",
  "/catalog/geocode": "geocode",
  "/catalog/itinerary": "planItinerary",
};

/** Schema-valid responses one behavior can override per operation. */
function catalogResponses(overrides: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return {
    resolve: { outcome: "resolved", match: { bangumi_id: "123", title: "君の名は。", title_cn: "你的名字。" } },
    pointsByBangumiId: { rows: [POINT], synced_at: "2026-09-10" },
    nearby: { rows: [] },
    geocode: { candidates: [{ id: "station", label: "Station", name: "Station", lat: 35, lng: 139, kind: "station", source: "seed", effective_radius_m: 400 }] },
    planItinerary: { ordered_points: [POINT], point_count: 1, timed_itinerary: { stops: [], legs: [], total_minutes: 10, total_distance_m: 0, pacing: "normal" } },
    ...overrides,
  };
}

/** A fetch double over `createCatalogClient` that records the contract operation each request reaches. */
export function recordingTransport(overrides: Readonly<Record<string, unknown>> = {}) {
  const operations: string[] = [];
  const responses = catalogResponses(overrides);
  const fetch = (request: Request) => {
    const { pathname } = new URL(request.url);
    const operation = PATH_OPERATIONS[pathname];
    operations.push(operation ?? pathname);
    if (!operation) return Promise.reject(new Error(`Unexpected catalog path: ${pathname}`));
    const body = responses[operation];
    if (!body) return Promise.reject(new Error(`No recorded response for ${operation}`));
    return Promise.resolve(Response.json(body));
  };
  return { fetch, operations };
}

export function forbidNetwork(test: SuiteContext | TestContext) {
  assert.ok("mock" in test, "the network guard must run for an individual test");
  const fetch = test.mock.method(globalThis, "fetch", () => Promise.reject(new Error("parity tests never reach a real upstream")));
  test.after(() => {
    fetch.mock.restore();
    assert.equal(fetch.mock.callCount(), 0, "unexpected globalThis.fetch calls");
  });
}

type ParityHarness = Awaited<ReturnType<typeof harnessFor>>["harness"];
type Tool = NonNullable<Parameters<typeof harnessFor>[2]>[number];
type Repo = Awaited<ReturnType<typeof fixture>>["repo"];

export async function drive(tool: Tool, name: string, args: JsonObject, overrides: Readonly<Record<string, unknown>> = {}) {
  const transport = recordingTransport(overrides);
  const { repo, toolContext } = await fixture(transport.fetch);
  const { harness } = await harnessFor(toolContext, toolTurn(name, args), [tool]);
  await driveToolTurn(harness, repo, name);
  return transport.operations;
}

export async function driveToolTurn(harness: ParityHarness, repo: Repo, ...toolNames: string[]) {
  try {
    await assertToolResults(harness, toolNames);
  } finally {
    try { await harness.close(BACKGROUND_CONTEXT); }
    finally { await repo.close(BACKGROUND_CONTEXT); }
  }
}

async function assertToolResults(harness: ParityHarness, toolNames: string[]) {
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  const existing = await lane.findEntries({ type: "message" }, BACKGROUND_CONTEXT);
  getOrThrow(await lane.prompt("go", undefined, BACKGROUND_CONTEXT));
  const entries = await lane.findEntries({ type: "message", order: "oldestFirst" }, BACKGROUND_CONTEXT);
  const results = entries.slice(existing.length).flatMap((entry) =>
    entry.type === "message" && entry.message.role === "toolResult" ? [entry.message] : []);
  assert.deepEqual(results.map((result) => result.toolName), toolNames);
  for (const result of results) {
    assert.notEqual(result.isError, true, `${result.toolName} returned an error: ${JSON.stringify(result.content)}`);
  }
}

/** One model turn scripted to call `name` once with `args`, then finish. */
export function toolTurn(name: string, args: JsonObject): FauxResponseStep[] {
  return [toolCallStep(name, args), fauxAssistantMessage("Done.")];
}

/** Just the scripted tool-call step, for turns that call the same tool several times. */
export function toolCallStep(name: string, args: JsonObject) {
  return fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
}

/** A committed, non-partial bangumi search result in the branch, exactly as `search_bangumi` would store it. */
export const SEEDED_SEARCH_DETAILS = { kind: "bangumi" as const, anime_id: "123", rows: [POINT], partial: false };
