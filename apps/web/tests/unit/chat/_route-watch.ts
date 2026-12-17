import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { projectPilgrimage } from "../../../../../packages/agent/src/pilgrimage-projection";
import { fixture, pilgrimageHarnessFor } from "../../../../../packages/agent/test/native-tool-fixture";
import { nativeWatchResponse } from "../../../../../workers/api/src/agent/views/watch-response";
import { SecretScrub } from "../../../../../workers/api/src/agent/egress/secret-scrub";

export interface RoutePointSpec {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lng: number;
}

function catalogPoint(spec: RoutePointSpec) {
  return { id: spec.id, name: spec.name, bangumi_id: "123", screenshot_url: "", latitude: spec.lat, longitude: spec.lng };
}

function timedStop(spec: RoutePointSpec, index: number) {
  const hour = 10 + index;
  return { cluster_id: spec.id, name: spec.name, arrive: `${String(hour)}:00`, depart: `${String(hour)}:20`, dwell_minutes: 20, lat: spec.lat, lng: spec.lng, photo_count: index + 1 };
}

function itineraryBody(points: readonly RoutePointSpec[]) {
  const legs = points.slice(1).map((point, index) => ({ from_id: points[index]?.id ?? "", to_id: point.id, mode: "walk", duration_minutes: 10, distance_m: 600 }));
  return { ordered_points: points.map(catalogPoint), point_count: points.length,
    timed_itinerary: { stops: points.map(timedStop), legs, total_minutes: points.length * 30, total_distance_m: legs.length * 600, pacing: "normal" } };
}

/** A catalog double whose plan answer orders exactly the points the route test offers. */
function routeCatalogFetch(points: readonly RoutePointSpec[]) {
  return (request: Request) => {
    if (request.method === "POST") return Promise.resolve(Response.json(itineraryBody(points)));
    return Promise.resolve(Response.json({ rows: points.map(catalogPoint), partial: false, synced_at: "2026-09-10" }));
  };
}

/**
 * One completed model operation whose respond answer is a REAL route card,
 * driven through the production harness and watched the production way: the
 * SSE the `/stream` handler replays is `nativeWatchResponse`'s own output.
 */
export async function routeOperationWatch(operationId: string, message: string, points: readonly RoutePointSpec[], sessionId = "session-native") {
  const resources = await fixture(routeCatalogFetch(points));
  const branch = await resources.session.createBranch("main", null, BACKGROUND_CONTEXT);
  const ref = await branch.appendMessage({ role: "toolResult", toolCallId: "seeded-search", toolName: "search_bangumi", timestamp: 0,
    isError: false, content: [{ type: "text", text: "Stored points" }],
    details: { kind: "bangumi", anime_id: "123", rows: points.map(catalogPoint), partial: false } }, BACKGROUND_CONTEXT);
  const scripted = [
    fauxAssistantMessage(fauxToolCall("plan_route", { search_result_ref: ref }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "route", message }), { stopReason: "toolUse" }),
  ];
  const { harness } = (await pilgrimageHarnessFor(resources.toolContext, scripted));
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.accept({ kind: "prompt", prompt: "Route", operationId }, BACKGROUND_CONTEXT);
  await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  const response = async () => nativeWatchResponse(await lane.watch(BACKGROUND_CONTEXT), sessionId, operationId, new SecretScrub(), undefined);
  return { response, close: () => harness.close(BACKGROUND_CONTEXT) };
}

/**
 * One completed operation whose FIRST step is the hidden `translate_anime_title`
 * plumbing: its `/stream` replay opens with `start`/`start-step` and the hidden
 * tool's input frames exactly as the live stream would — the shape a dropped
 * replay leaves on screen when the connection dies before any answer frame.
 */
export async function hiddenToolOperationWatch(operationId: string, message: string, sessionId = "session-native") {
  const resources = await fixture(() => Promise.reject(new Error("No catalog call expected")));
  const scripted = [
    fauxAssistantMessage(fauxToolCall("translate_anime_title", { title: "Your Name", target_language: "ja" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message }), { stopReason: "toolUse" }),
  ];
  const { harness } = (await pilgrimageHarnessFor(resources.toolContext, scripted));
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.accept({ kind: "prompt", prompt: "Hello", operationId }, BACKGROUND_CONTEXT);
  await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  const response = async () => nativeWatchResponse(await lane.watch(BACKGROUND_CONTEXT), sessionId, operationId, new SecretScrub(), undefined);
  return { response, close: () => harness.close(BACKGROUND_CONTEXT) };
}

/**
 * One completed operation whose assistant message opens with TEXT: its
 * `/stream` replay emits `text-start` ahead of every delta, exactly where a
 * dropped connection can cut the stream before the first character arrives.
 */
export async function textOpeningOperationWatch(operationId: string, message: string, sessionId = "session-native") {
  const resources = await fixture(() => Promise.reject(new Error("No catalog call expected")));
  const scripted = [fauxAssistantMessage(message, { stopReason: "stop" })];
  const { harness } = (await pilgrimageHarnessFor(resources.toolContext, scripted));
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.accept({ kind: "prompt", prompt: "Hello", operationId }, BACKGROUND_CONTEXT);
  await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  const response = async () => nativeWatchResponse(await lane.watch(BACKGROUND_CONTEXT), sessionId, operationId, new SecretScrub(), undefined);
  return { response, close: () => harness.close(BACKGROUND_CONTEXT) };
}

export interface ClarifyWatch {
  readonly response: () => Promise<Response>;
  /** The id the replay's clarify card carries — the server's own
   * `pending_clarification_id` while the offer is open. */
  readonly clarificationId: number;
  readonly close: () => Promise<unknown>;
}

/**
 * One completed operation whose answer is a REAL clarify card, driven through
 * the production harness: the replay offers the candidates exactly as a
 * reopened conversation's stream does — including long after a pick closed
 * the offer, because the selection commits no new model operation.
 */
export async function clarifyOperationWatch(operationId: string, sessionId = "session-native"): Promise<ClarifyWatch> {
  const candidates = [
    { bangumi_id: "115908", title: "涼宮ハルヒの憂鬱", title_cn: "凉宫春日的忧郁", points_count: 3 },
    { bangumi_id: "117696", title: "長門有希ちゃんの消失", points_count: 1 },
  ];
  const resources = await fixture(() => Promise.resolve(Response.json({ outcome: "needs_disambiguation", reason: "anime_ambiguity", candidates })));
  const scripted = [
    fauxAssistantMessage(fauxToolCall("resolve_anime", { title: "ハルヒ" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "clarify", reason: "anime_ambiguity", message: "どちらの作品ですか？" }), { stopReason: "toolUse" }),
  ];
  const { harness } = (await pilgrimageHarnessFor(resources.toolContext, scripted));
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId }, BACKGROUND_CONTEXT);
  await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  const entries = await resources.session.findEntries(undefined, BACKGROUND_CONTEXT);
  const clarificationId = projectPilgrimage(entries).clarification?.id;
  if (clarificationId === undefined) throw new Error("the driven operation holds no open clarification");
  const response = async () => nativeWatchResponse(await lane.watch(BACKGROUND_CONTEXT), sessionId, operationId, new SecretScrub(), undefined);
  return { response, clarificationId, close: () => harness.close(BACKGROUND_CONTEXT) };
}

/** One completed prose operation (a follow-up answer without any route). */
export async function proseOperationWatch(operationId: string, message: string, sessionId = "session-native") {
  const resources = await fixture(() => Promise.reject(new Error("No catalog call expected")));
  const scripted = [fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message }), { stopReason: "toolUse" })];
  const { harness } = (await pilgrimageHarnessFor(resources.toolContext, scripted));
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  await lane.accept({ kind: "prompt", prompt: "Hello", operationId }, BACKGROUND_CONTEXT);
  await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  const response = async () => nativeWatchResponse(await lane.watch(BACKGROUND_CONTEXT), sessionId, operationId, new SecretScrub(), undefined);
  return { response, close: () => harness.close(BACKGROUND_CONTEXT) };
}
