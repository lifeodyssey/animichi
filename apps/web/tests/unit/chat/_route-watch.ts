import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import type { AgentLane } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { projectPilgrimage } from "../../../../../packages/agent/src/pilgrimage-projection";
import { fixture, pilgrimageHarnessFor } from "../../../../../packages/agent/test/native-tool-fixture";
import { nativeWatchResponse, watchNativeOperation } from "../../../../../workers/api/src/agent/views/watch-response";
import { selectionStream } from "../../../../../workers/api/src/agent/views/selection-stream";
import { readHistoryStorage } from "../../../../../workers/api/src/agent/views/history";
import { laneState } from "@earendil-works/pi-agent-core/harness/session";
import { executeSelection, SELECTION_ENTRY, selectionEntryData } from "../../../../../packages/agent/src/selection";
import { createCatalogClient } from "../../../../../packages/agent/src/catalog-client";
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
  /** Executes a pick against this session through the real `executeSelection`
   * and hands back the deterministic response bytes the endpoint would answer. */
  readonly executePick: (candidateId: string, catalog: (request: Request) => Promise<Response>) => Promise<SelectionFixture>;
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
  return { response, clarificationId, close: () => harness.close(BACKGROUND_CONTEXT),
    executePick: (candidateId, catalog) => executeCandidatePick({ session: resources.session, lane }, { candidateId, clarificationId }, catalog, sessionId) };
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

/** The re-projection step of a follow-up operation: no fresh resolve, just the
 * same open offer answered again — exactly what `respond` does when the
 * projection still names the first clarification. */
function repeatClarifyStep(): ReturnType<typeof fauxAssistantMessage> {
  const step = clarifyScript()[1];
  if (step === undefined) throw new Error("the clarify script holds no respond step");
  return step;
}

function disambiguatingCatalog(): (request: Request) => Promise<Response> {
  return () => Promise.resolve(Response.json({ outcome: "needs_disambiguation", reason: "anime_ambiguity", candidates: HARUHI_CANDIDATES }));
}

async function clarifyHarness(script = clarifyScript(), catalog: (request: Request) => Promise<Response> = disambiguatingCatalog()) {
  const resources = await fixture(catalog);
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

export interface LiveClarifyWatch {
  /** Reads the host's own history storage at call time: the snapshots a
   * mid-operation conversation serves evolve exactly as the operation
   * commits, never frozen at fixture time. */
  readonly readSnapshot: () => Promise<GetSessionHistoryResponse>;
  /** The production watch response of the operation as it stands: the
   * replay follows it live and ends when the operation does. */
  readonly response: () => Promise<Response>;
  /** Drives the scripted model through `resolve_anime → respond(clarify)`:
   * the moment the operation truly ends; resolves to the open id. */
  readonly drive: () => Promise<number>;
  readonly executePick: (candidateId: string, catalog: (request: Request) => Promise<Response>, clarificationId: number) => Promise<SelectionFixture>;
  readonly close: () => Promise<unknown>;
}

/**
 * An operation ACCEPTED but not yet driven — the exact state a reopened page
 * meets while the model is still working: history serves `running` with no
 * verdict, the reconnect stream holds whatever the operation has committed
 * so far and ends the moment `drive()` finishes it. Nothing about the
 * answer is frozen ahead of the drive, so a test cannot accidentally read
 * the future. */
export async function clarifyOperationLive(operationId: string, sessionId = "session-native"): Promise<LiveClarifyWatch> {
  const { resources, harness, lane } = await clarifyHarness();
  await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId }, BACKGROUND_CONTEXT);
  const watch = await watchNativeOperation(lane, operationId, BACKGROUND_CONTEXT);
  if (!watch) throw new Error("the accepted operation holds no watch");
  return {
    readSnapshot: () => readHistoryStorage(resources.session, { offset: 0, limit: 100 }, BACKGROUND_CONTEXT),
    response: () => Promise.resolve(nativeWatchResponse(watch, sessionId, operationId, new SecretScrub(), undefined)),
    drive: async () => {
      await lane.drive({ operationId }, BACKGROUND_CONTEXT);
      const entries = await resources.session.findEntries(undefined, BACKGROUND_CONTEXT);
      const id = projectPilgrimage(entries).clarification?.id;
      if (id === undefined) throw new Error("the driven operation holds no open clarification");
      return id;
    },
    executePick: (candidateId: string, catalog: (request: Request) => Promise<Response>, clarificationId: number) =>
      executeCandidatePick({ session: resources.session, lane }, { candidateId, clarificationId }, catalog, sessionId),
    close: () => harness.close(BACKGROUND_CONTEXT),
  };
}

export interface CrossTurnClarifyWatch {
  /** The FIRST turn's card as the transcript saved it: same clarification id. */
  readonly firstSnapshot: GetSessionHistoryResponse;
  /** The SECOND turn's replay, whose card repeats the still-open id. */
  readonly response: () => Promise<Response>;
  readonly clarificationId: number;
  readonly executePick: (candidateId: string, catalog: (request: Request) => Promise<Response>) => Promise<SelectionFixture>;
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
  return { firstSnapshot, response, clarificationId, close: () => harness.close(BACKGROUND_CONTEXT),
    executePick: (candidateId, catalog) => executeCandidatePick({ session: resources.session, lane }, { candidateId, clarificationId }, catalog, sessionId) };
}

/**
 * The honest response to a candidate pick: the REAL `executeSelection` over
 * the watch session's committed entries — the projection decides whether the
 * pick is even admissible, exactly as the production lane does — projected
 * through the production `selectionStream`, with the selection entry committed
 * the way `submitSelection` commits it, so every later history snapshot agrees
 * the id closed. `catalog` is the seam where a scenario decides the outcome:
 * healthy rows, empty rows, or a catalog that is down.
 */
export interface SelectionFixture {
  /** Response body bytes of the deterministic selection stream. */
  readonly bytes: () => Promise<string>;
  /** The headers the selection endpoint answers with. */
  readonly headers: Record<string, string>;
}

interface SelectionExecutionHost {
  readonly session: Awaited<ReturnType<typeof fixture>>["session"];
  readonly lane: Pick<AgentLane, "appendCustomEntry">;
}

export async function executeCandidatePick(
  resources: SelectionExecutionHost,
  pick: { readonly candidateId: string; readonly clarificationId: number },
  catalog: (request: Request) => Promise<Response>,
  sessionId = "session-native",
): Promise<SelectionFixture> {
  const entries = await resources.session.findEntries(undefined, BACKGROUND_CONTEXT);
  const result = await executeSelection({ of: "candidates", candidateIds: [pick.candidateId], clarificationId: pick.clarificationId, locale: "ja" }, entries, createCatalogClient(catalog), BACKGROUND_CONTEXT);
  await resources.lane.appendCustomEntry(SELECTION_ENTRY, selectionEntryData(`pick-${String(pick.clarificationId)}`, result), BACKGROUND_CONTEXT);
  const response = selectionStream(`entry-pick-${String(pick.clarificationId)}`, result, sessionId);
  const body = await response.text();
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => { headers[key] = value; });
  return { bytes: () => Promise.resolve(body), headers };
}

/** A catalog double answering anime points plus a routed itinerary, so a
 * healthy pick settles `plan_multi / ok` — a success envelope. */
export function healthySelectionCatalog() {
  const rows = [
    { id: "p1", name: "宇治橋", bangumi_id: "115908", screenshot_url: "", latitude: 34.891, longitude: 135.807 },
  ];
  return (request: Request) => {
    if (new URL(request.url).pathname.endsWith("/itinerary")) {
      return Promise.resolve(Response.json({
        ordered_points: rows, point_count: 1,
        timed_itinerary: { stops: [{ cluster_id: "p1", name: "宇治橋", arrive: "10:00", depart: "10:20", dwell_minutes: 20, lat: 34.891, lng: 135.807, photo_count: 1 }], legs: [], total_minutes: 30, total_distance_m: 0, pacing: "normal" },
      }));
    }
    return Promise.resolve(Response.json({ rows, partial: false, synced_at: "2026-09-10" }));
  };
}

/** A catalog that is down: every read rejects with the 5xx the production
 * catalog answers when it cannot serve — `executeSelection` settles the
 * selection as a business failure whose envelope keeps `success: false`. */
export function downSelectionCatalog() {
  return () => Promise.resolve(Response.json({ error: { code: "catalog_down" } }, { status: 503 }));
}

export interface ClarifySequenceWatch {
  /** The production replay bytes of one operation, exactly what a reconnect
   * or a live POST stream carries. */
  readonly response: (operationId: string) => Promise<Response>;
  /** Reads the host's history storage at call time. */
  readonly readSnapshot: () => Promise<GetSessionHistoryResponse>;
  /** The clarification id each driven operation left open, in order. */
  readonly clarificationIds: readonly number[];
  readonly executePick: (candidateId: string, clarificationId: number, catalog: (request: Request) => Promise<Response>) => Promise<SelectionFixture>;
  readonly close: () => Promise<unknown>;
}

async function responseOf(lane: Awaited<ReturnType<typeof clarifyHarness>>["lane"], sessionId: string, operationId: string) {
  const watch = await watchNativeOperation(lane, operationId, BACKGROUND_CONTEXT);
  if (!watch) throw new Error(`the driven operation ${operationId} holds no watch`);
  return nativeWatchResponse(watch, sessionId, operationId, new SecretScrub(), undefined);
}

/**
 * A sequence of clarify operations over ONE session: each asks the question
 * again in the shape `specs` names — `fresh: true` re-resolves the title, so
 * its own `needs_disambiguation` supersedes the previous pending offer with a
 * NEWER clarification id (the only way one session can hold a second one);
 * `fresh: false` answers nothing new, so `respond` re-projects the SAME
 * still-open id into a second card. The operations are driven up front and
 * their replays stay valid forever — committed entries never change.
 */
export async function clarifySequenceWatch(specs: readonly { readonly operationId: string; readonly fresh: boolean }[], sessionId = "session-native"): Promise<ClarifySequenceWatch> {
  const script = specs.flatMap((spec) => spec.fresh ? clarifyScript() : [repeatClarifyStep()]);
  const { resources, harness, lane } = await clarifyHarness(script);
  for (const spec of specs) {
    await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId: spec.operationId }, BACKGROUND_CONTEXT);
    await lane.drive({ operationId: spec.operationId }, BACKGROUND_CONTEXT);
  }
  const responses = new Map<string, Promise<Response>>();
  for (const spec of specs) responses.set(spec.operationId, responseOf(lane, sessionId, spec.operationId));
  const entries = await resources.session.findEntries(undefined, BACKGROUND_CONTEXT);
  const clarificationIds = entries.flatMap((entry) => {
    if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.isError) return [];
    const details: unknown = entry.message.details;
    if (typeof details !== "object" || details === null || !("candidates" in details)) return [];
    return [entry.seq];
  });
  return {
    response: (operationId) => responses.get(operationId) ?? Promise.reject(new Error(`unknown operation ${operationId}`)),
    readSnapshot: () => readHistoryStorage(resources.session, { offset: 0, limit: 100 }, BACKGROUND_CONTEXT),
    clarificationIds,
    executePick: (candidateId, clarificationId, catalog) => executeCandidatePick({ session: resources.session, lane }, { candidateId, clarificationId }, catalog, sessionId),
    close: () => harness.close(BACKGROUND_CONTEXT),
  };
}

export interface ClarifySequenceLive {
  /** Serve this as the POST response of the operation's own turn: the real
   * SSE the native lane emits, byte-identical to what a reconnect replays. */
  readonly response: (operationId: string) => Promise<Response>;
  /** What a reconnect without an `operation_id` resolves to, mirroring the
   * production gateway: the lane's current operation, or the last one once
   * it settled — `undefined` only while nothing exists at all. */
  readonly latestOperation: () => Promise<string | undefined>;
  readonly readSnapshot: () => Promise<GetSessionHistoryResponse>;
  /** Accepts AND finishes one operation: the page's post is what brings the
   * operation into existence, exactly as the host receives it. */
  readonly drive: (operationId: string) => Promise<unknown>;
  readonly pendingClarificationId: () => Promise<number | undefined>;
  readonly executePick: (candidateId: string, clarificationId: number, catalog: (request: Request) => Promise<Response>) => Promise<SelectionFixture>;
  readonly close: () => Promise<unknown>;
}

/**
 * A sequence of operations the page brings into existence by posting: nothing
 * exists before the first POST (the mount-time restore stream answers empty),
 * `drive(operationId)` accepts and finishes one in one go, and every replay
 * and snapshot follows the host's own storage — so the page's active turns
 * are watched against a truth that never runs ahead of them.
 */
export async function clarifySequenceLive(specs: readonly { readonly operationId: string; readonly fresh: boolean }[], sessionId = "session-native"): Promise<ClarifySequenceLive> {
  const script = specs.flatMap((spec) => spec.fresh ? clarifyScript() : [repeatClarifyStep()]);
  const { resources, harness, lane } = await clarifyHarness(script);
  const prompts = new Map(specs.map((spec) => [spec.operationId, spec]));
  const begin = async (operationId: string) => {
    if (!prompts.has(operationId)) throw new Error(`unknown operation ${operationId}`);
    prompts.delete(operationId);
    await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId }, BACKGROUND_CONTEXT);
    await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  };
  return {
    ...liveWatchFields({ resources, harness, lane }, sessionId),
    drive: begin,
    close: () => harness.close(BACKGROUND_CONTEXT),
  };
}

/** The live fields every watch-backed harness builds the same way — the
 * replay, the reconnect resolution and the pick all read the native lane's
 * own truth, whichever script the harness drives. */
function liveWatchFields(harnessParts: Awaited<ReturnType<typeof clarifyHarness>>, sessionId: string) {
  const { resources, lane } = harnessParts;
  return {
    response: async (operationId: string) => {
      const watch = await watchNativeOperation(lane, operationId, BACKGROUND_CONTEXT);
      if (!watch) throw new Error(`the accepted operation ${operationId} holds no watch`);
      return nativeWatchResponse(watch, sessionId, operationId, new SecretScrub(), undefined);
    },
    latestOperation: async () => {
      /* The lane stores null, not undefined, for an absent operation — the
       * honest type already says so, and a null must fall through exactly
       * like a missing state: only then does an empty session resolve to
       * `undefined`, the stream endpoint's 204 signal. */
      const state = (await resources.session.getValue(laneState("main"), BACKGROUND_CONTEXT))?.value;
      return state?.currentOperationId ?? state?.lastOperationId ?? undefined;
    },
    readSnapshot: () => readHistoryStorage(resources.session, { offset: 0, limit: 100 }, BACKGROUND_CONTEXT),
    pendingClarificationId: async () => projectPilgrimage(await resources.session.findEntries(undefined, BACKGROUND_CONTEXT)).clarification?.id,
    executePick: (candidateId: string, clarificationId: number, pickCatalog: (request: Request) => Promise<Response>) =>
      executeCandidatePick({ session: resources.session, lane }, { candidateId, clarificationId }, pickCatalog, sessionId),
  };
}

export interface OpeningTextRaceLive extends ClarifySequenceLive {
  /** Accepts the operation and sets it driving WITHOUT awaiting completion:
   * the page's own POST is what brings it into existence, and its stream
   * must serve whatever the operation commits while the drive is still
   * parked inside the tool's catalog read. Resolves once the accept lands,
   * so the watch exists before the response is built. */
  readonly begin: (operationId: string) => Promise<void>;
  /** The operation's own completion promise — the drive the page never
   * awaits but a test must, if only so a harness failure surfaces there
   * instead of as an orphaned rejection. */
  readonly completion: (operationId: string) => Promise<unknown>;
  /** Parks the NEXT catalog request (the second operation's resolve) until
   * `resumeCatalog` — the window in which the transcript already holds the
   * opening prose but the clarification answer has not committed yet. */
  readonly pauseNextCatalogRequest: () => void;
  readonly resumeCatalog: () => void;
}

const OPENING_TEXT = "候補を確認します。";

/**
 * The exact repro the kill verdict exists for: the follow-up operation's
 * assistant message opens with PROSE in the same step as its `resolve_anime`
 * tool call (`stopReason: "toolUse"`), so the transcript commits the opening
 * text — tagged with the operation id and `response_data: null` — BEFORE the
 * tool's catalog read returns and long before the clarify answer commits.
 * `pauseNextCatalogRequest` parks that read, holding the window open. */
export async function openingTextRaceLive(sessionId = "session-native"): Promise<OpeningTextRaceLive> {
  const [, respondStep] = clarifyScript();
  if (respondStep === undefined) throw new Error("the clarify script holds no respond step");
  const script = [
    ...clarifyScript(),
    fauxAssistantMessage([fauxText(OPENING_TEXT), fauxToolCall("resolve_anime", { title: "ハルヒ" })], { stopReason: "toolUse" }),
    respondStep,
  ];
  let parked: Promise<void> | undefined;
  let resume: () => void = () => undefined;
  const catalog = disambiguatingCatalog();
  const gatedCatalog = async (request: Request): Promise<Response> => {
    if (parked !== undefined) {
      const gate = parked;
      parked = undefined;
      await gate;
    }
    return catalog(request);
  };
  const { resources, harness, lane } = await clarifyHarness(script, gatedCatalog);
  const known = new Set(["op-1", "op-2"]);
  const drives = new Map<string, Promise<void>>();
  const accept = async (operationId: string) => {
    if (!known.has(operationId) || drives.has(operationId)) throw new Error(`unknown or repeated operation ${operationId}`);
    await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId }, BACKGROUND_CONTEXT);
    const driving: Promise<void> = lane.drive({ operationId }, BACKGROUND_CONTEXT).then(() => undefined);
    drives.set(operationId, driving);
    void driving.catch(() => undefined);
  };
  return {
    ...liveWatchFields({ resources, harness, lane }, sessionId),
    drive: async (operationId) => {
      await accept(operationId);
      await drives.get(operationId);
    },
    begin: accept,
    completion: (operationId) => drives.get(operationId) ?? Promise.reject(new Error(`operation ${operationId} never began`)),
    pauseNextCatalogRequest: () => {
      parked = new Promise<void>((resolve) => { resume = resolve; });
    },
    resumeCatalog: () => { resume(); },
    close: () => harness.close(BACKGROUND_CONTEXT),
  };
}

export interface ClarifyFollowUpLive extends ClarifySequenceLive {
  readonly kind: "cleared" | "kept";
}

/**
 * A restored session whose first operation left a clarify offer open, then
 * the page posts a follow-up WITHOUT picking a candidate:
 * - `cleared` — the visitor typed the full title: the follow-up resolves it
 *   cleanly (`resolve_anime` → resolved) and answers `general_qa`, which the
 *   projection counts as closing the still-open clarification.
 * - `kept` — the visitor typed plain small talk: the follow-up is pure prose
 *   (no tool call at all), so the projection keeps the same clarification
 *   open under the same id.
 * Both share `clarifySequenceLive`'s posting semantics: nothing exists
 * before the first POST, `drive` accepts and finishes one operation, and the
 * snapshots follow the lane's own storage at request time.
 */
export async function clarifyFollowUpLive(kind: "cleared" | "kept", sessionId = "session-native"): Promise<ClarifyFollowUpLive> {
  const followUp = kind === "cleared"
    ? [
        fauxAssistantMessage(fauxToolCall("resolve_anime", { title: "涼宮ハルヒの憂鬱" }), { stopReason: "toolUse" }),
        fauxAssistantMessage(fauxToolCall("respond", { kind: "qa", message: "涼宮ハルヒの憂鬱ですね。" }), { stopReason: "toolUse" }),
      ]
    : [fauxAssistantMessage("こんにちは。何かお手伝いできますか？", { stopReason: "stop" })];
  const script = [...clarifyScript(), ...followUp];
  let calls = 0;
  const catalog = (): Promise<Response> => {
    calls += 1;
    if (calls === 1) return disambiguatingCatalog()(new Request("https://catalog.invalid/resolve"));
    return Promise.resolve(Response.json({ outcome: "resolved", match: { bangumi_id: "115908", title: "涼宮ハルヒの憂鬱", title_cn: "凉宫春日的忧郁" } }));
  };
  const { resources, harness, lane } = await clarifyHarness(script, catalog);
  const operations = new Set(["op-1", "op-2"]);
  const begin = async (operationId: string) => {
    if (!operations.has(operationId)) throw new Error(`unknown operation ${operationId}`);
    operations.delete(operationId);
    await lane.accept({ kind: "prompt", prompt: "ハルヒの聖地", operationId }, BACKGROUND_CONTEXT);
    await lane.drive({ operationId }, BACKGROUND_CONTEXT);
  };
  return {
    ...liveWatchFields({ resources, harness, lane }, sessionId),
    drive: begin,
    kind,
    close: () => harness.close(BACKGROUND_CONTEXT),
  };
}
