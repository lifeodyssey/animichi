/**
 * The recording catalog transport behind the tool/catalog parity tests
 * (issue #2001). Every answer is schema-valid for the operation its path
 * names — the client's `ResponseValidationPlugin` would reject anything
 * else — and the operation is recorded by resolving the request's path back
 * to its `catalogContract` key, so the recorded vocabulary is the contract's,
 * not the tool's. An unmapped path fails loudly: a call outside the five
 * operations the tools use cannot pass silently.
 */
import { fauxAssistantMessage, fauxToolCall, type FauxResponseStep, type JsonObject } from "@earendil-works/pi-ai";

export const POINT = { id: "point-1", name: "Station", bangumi_id: "123", screenshot_url: "", latitude: 35, longitude: 139 };

export const PATH_OPERATIONS: Readonly<Record<string, string>> = {
  "/catalog/resolve": "resolve",
  "/catalog/points-by-bangumi-id": "pointsByBangumiId",
  "/catalog/nearby": "nearby",
  "/catalog/geocode": "geocode",
  "/catalog/itinerary": "planItinerary",
};

/** Schema-valid responses one behavior can override per operation. */
export function catalogResponses(overrides: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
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
    const operation = PATH_OPERATIONS[new URL(request.url).pathname];
    if (!operation) return Promise.reject(new Error(`Unexpected catalog path: ${new URL(request.url).pathname}`));
    operations.push(operation);
    const body = responses[operation];
    if (!body) return Promise.reject(new Error(`No recorded response for ${operation}`));
    return Promise.resolve(Response.json(body));
  };
  return { fetch, operations };
}

/** One model turn scripted to call `name` once with `args`, then finish. */
export function toolTurn(name: string, args: JsonObject): FauxResponseStep[] {
  return [toolCallStep(name, args), fauxAssistantMessage("Done.")];
}

/** Just the scripted tool-call step, for turns that call the same tool several times. */
export function toolCallStep(name: string, args: JsonObject): FauxResponseStep {
  return fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
}

/** A committed, non-partial bangumi search result in the branch, exactly as `search_bangumi` would store it. */
export const SEEDED_SEARCH_DETAILS = { kind: "bangumi" as const, anime_id: "123", rows: [POINT], partial: false };
