import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { projectPilgrimage } from "../../../../../packages/agent/src/pilgrimage-projection";
import { fixture, pilgrimageHarnessFor } from "../../../../../packages/agent/test/native-tool-fixture";
import { nativeWatchResponse, watchNativeOperation } from "../../../../../workers/api/src/agent/views/watch-response";
import { readHistoryStorage } from "../../../../../workers/api/src/agent/views/history";
import type { GetSessionHistoryResponse } from "@animichi/contract/session-history-contract";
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

const HARUHI_CANDIDATES = [
  { bangumi_id: "115908", title: "涼宮ハルヒの憂鬱", title_cn: "凉宫春日的忧郁", points_count: 3 },
  { bangumi_id: "117696", title: "長門有希ちゃんの消失", points_count: 1 },
];

function clarifyScript() {
  return [
    fauxAssistantMessage(fauxToolCall("resolve_anime", { title: "ハルヒ" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "clarify", reason: "anime_ambiguity", message: "どちらの作品ですか？" }), { stopReason: "toolUse" }),
  ];
}

async function clarifyHarness(script = clarifyScript()) {
  const resources = await fixture(() => Promise.resolve(Response.json({ outcome: "needs_disambiguation", reason: "anime_ambiguity", candidates: HARUHI_CANDIDATES })));
  const { harness } = (await pilgrimageHarnessFor(resources.toolContext, script));
  const lane = await harness.lane("main", BACKGROUND_CONTEXT);
  return { resources, harness, lane };
}

export interface InFlightClarifyWatch {
  /** The snapshot as the host served it MID-OPERATION: user row only,
   * `run.status` still `running`, the verdict not yet coined. */
  readonly runningSnapshot: GetSessionHistoryResponse;
  /** The snapshot after the operation settled: the verdict is the card's id. */
  readonly finalSnapshot: GetSessionHistoryResponse;
  readonly response: () => Promise<Response>;
  readonly clarificationId: number;
  readonly close: () => Promise<unknown>;
}

/**
 * The restore mid-flight: the prompt is accepted, the snapshot is read BEFORE
 * the operation drives, exactly the order a reopened page meets it in, and
 * only then does the operation complete its clarify answer. The replay the
 * page resumes is the production watch response of that same operation.
 */
export async function clarifyOperationInFlight(operationId: string, sessionId = "session-native"): Promise<InFlightClarifyWatch> {
  const { resources, harness, lane } = await clarifyHarness();
  await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId }, BACKGROUND_CONTEXT);
  const runningSnapshot = await readHistoryStorage(resources.session, { offset: 0, limit: 100 }, BACKGROUND_CONTEXT);
  const watch = await watchNativeOperation(lane, operationId, BACKGROUND_CONTEXT);
  await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  const finalSnapshot = await readHistoryStorage(resources.session, { offset: 0, limit: 100 }, BACKGROUND_CONTEXT);
  const entries = await resources.session.findEntries(undefined, BACKGROUND_CONTEXT);
  const clarificationId = projectPilgrimage(entries).clarification?.id;
  if (clarificationId === undefined || !watch) throw new Error("the driven operation holds no open clarification");
  const response = () => Promise.resolve(nativeWatchResponse(watch, sessionId, operationId, new SecretScrub(), undefined));
  return { runningSnapshot, finalSnapshot, response, clarificationId, close: () => harness.close(BACKGROUND_CONTEXT) };
}

export interface CrossTurnClarifyWatch {
  /** The FIRST turn's card as the transcript saved it: same clarification id. */
  readonly firstSnapshot: GetSessionHistoryResponse;
  /** The SECOND turn's replay, whose card repeats the still-open id. */
  readonly response: () => Promise<Response>;
  readonly clarificationId: number;
  readonly close: () => Promise<unknown>;
}

/**
 * Two operations, one still-open clarification: the first asks it, the second
 * — a follow-up that answers nothing — re-projects the SAME pending id into
 * its own card (`respond` reads the projection, so both cards carry one id).
 * The transcript snapshot predates the second operation, the way a restore
 * meets it: first turn settled in history, second turn arriving live.
 */
export async function crossTurnClarifyWatch(firstOperationId: string, secondOperationId: string, sessionId = "session-native"): Promise<CrossTurnClarifyWatch> {
  /* op-a resolves then clarifies; op-b re-projects the same pending offer —
   * `respond` reads the projection, so the scripted model needs no second
   * resolve and both cards carry one clarification id. */
  const secondAsk = fauxAssistantMessage(fauxToolCall("respond", { kind: "clarify", reason: "anime_ambiguity", message: "どちらの作品ですか？" }), { stopReason: "toolUse" });
  const { resources, harness, lane } = await clarifyHarness([...clarifyScript(), secondAsk]);
  await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId: firstOperationId }, BACKGROUND_CONTEXT);
  await lane.drive({ operationId: firstOperationId }, BACKGROUND_CONTEXT);
  const firstSnapshot = await readHistoryStorage(resources.session, { offset: 0, limit: 100 }, BACKGROUND_CONTEXT);
  await lane.accept({ kind: "prompt", prompt: "教えて", operationId: secondOperationId }, BACKGROUND_CONTEXT);
  const watch = await watchNativeOperation(lane, secondOperationId, BACKGROUND_CONTEXT);
  await lane.drive({ operationId: secondOperationId }, BACKGROUND_CONTEXT);
  const entries = await resources.session.findEntries(undefined, BACKGROUND_CONTEXT);
  const clarificationId = projectPilgrimage(entries).clarification?.id;
  if (clarificationId === undefined || !watch) throw new Error("the driven operations hold no open clarification");
  const response = () => Promise.resolve(nativeWatchResponse(watch, sessionId, secondOperationId, new SecretScrub(), undefined));
  return { firstSnapshot, response, clarificationId, close: () => harness.close(BACKGROUND_CONTEXT) };
}
