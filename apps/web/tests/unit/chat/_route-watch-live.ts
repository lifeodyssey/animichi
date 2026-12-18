import { BACKGROUND_CONTEXT } from "@earendil-works/pi-agent-core/harness/context";
import { laneState } from "@earendil-works/pi-agent-core/harness/session";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { projectPilgrimage } from "../../../../../packages/agent/src/pilgrimage-projection";
import type { GetSessionHistoryResponse } from "@animichi/contract/session-history-contract";
import { nativeWatchResponse, watchNativeOperation } from "../../../../../workers/api/src/agent/views/watch-response";
import { readHistoryStorage } from "../../../../../workers/api/src/agent/views/history";
import { SecretScrub } from "../../../../../workers/api/src/agent/egress/secret-scrub";
import { clarifyHarness, clarifyScript, disambiguatingCatalog, executeCandidatePick, repeatClarifyStep } from "./_route-watch-clarify";
import type { SelectionFixture } from "./_route-watch-clarify";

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
