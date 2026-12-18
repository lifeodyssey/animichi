import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import type { AgentLane } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { projectPilgrimage } from "../../../../../packages/agent/src/pilgrimage-projection";
import { executeSelection, SELECTION_ENTRY, selectionEntryData } from "../../../../../packages/agent/src/selection";
import { createCatalogClient } from "../../../../../packages/agent/src/catalog-client";
import type { GetSessionHistoryResponse } from "@animichi/contract/session-history-contract";
import { fixture, pilgrimageHarnessFor } from "../../../../../packages/agent/test/native-tool-fixture";
import { nativeWatchResponse, watchNativeOperation } from "../../../../../workers/api/src/agent/views/watch-response";
import { selectionStream } from "../../../../../workers/api/src/agent/views/selection-stream";
import { readHistoryStorage } from "../../../../../workers/api/src/agent/views/history";
import { SecretScrub } from "../../../../../workers/api/src/agent/egress/secret-scrub";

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

const HARUHI_CANDIDATES = [
  { bangumi_id: "115908", title: "涼宮ハルヒの憂鬱", title_cn: "凉宫春日的忧郁", points_count: 3 },
  { bangumi_id: "117696", title: "長門有希ちゃんの消失", points_count: 1 },
];

export function clarifyScript() {
  return [
    fauxAssistantMessage(fauxToolCall("resolve_anime", { title: "ハルヒ" }), { stopReason: "toolUse" }),
    fauxAssistantMessage(fauxToolCall("respond", { kind: "clarify", reason: "anime_ambiguity", message: "どちらの作品ですか？" }), { stopReason: "toolUse" }),
  ];
}

/** The re-projection step of a follow-up operation: no fresh resolve, just the
 * same open offer answered again — exactly what `respond` does when the
 * projection still names the first clarification. */
export function repeatClarifyStep(): ReturnType<typeof fauxAssistantMessage> {
  const step = clarifyScript()[1];
  if (step === undefined) throw new Error("the clarify script holds no respond step");
  return step;
}

export function disambiguatingCatalog(): (request: Request) => Promise<Response> {
  return () => Promise.resolve(Response.json({ outcome: "needs_disambiguation", reason: "anime_ambiguity", candidates: HARUHI_CANDIDATES }));
}

export async function clarifyHarness(script = clarifyScript(), catalog: (request: Request) => Promise<Response> = disambiguatingCatalog()) {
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
