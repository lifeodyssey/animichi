/**
 * The headless itinerary-session runtime behind the locked seam in
 * `contract.ts`: stream decoding, curation, 6-second undo, the Agent Bridge
 * guardrail, draft persistence, offline check-in outbox helpers, and the
 * retry-safe deferred Neon Auth claim on first save.
 */

import {
  MAX_ITINERARY_POINTS,
  MAX_SWAP_CANDIDATES,
  type RecognizedPoint,
  SessionStreamPartV2Schema,
  UNDO_WINDOW_MS,
  type ItineraryDraftPart,
  type Point,
  type MicroBlock,
  type CoLocatedStopGroup,
  type DurationSplit,
  type SwapStopResponse,
} from "@animichi/contract";
import type { GuestDraftRecord, SessionStreamTransport, V4RuntimePorts } from "../../platform/ports";
import type {
  CommandOrigin,
  DispatchResult,
  ItineraryCommand,
  ItineraryQuery,
  ItineraryQueryResult,
  ItinerarySession,
  ItinerarySessionView,
  PointClusterView,
  SessionSubscriber,
  SessionTurnIntent,
  StageSeed,
} from "./contract";
import { curateClusters } from "./curation";
import { AGENT_GUARD_REASON, isAgentBlocked } from "./guardrail";

const MAX_VISIBLE_MICRO_BLOCKS = 50;
/** The edge worker's per-screenshot byte budget (workers/api session-stream);
 * validated client-side so an oversized pick fails fast instead of round-tripping. */
const SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
const SCREENSHOT_IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp"];

function isValidationErrorCode(reason: string): reason is "unsupported_file" | "file_too_large" | "files_required" {
  return reason === "unsupported_file" || reason === "file_too_large" || reason === "files_required";
}

function screenshotRefusal(files: readonly Blob[]): string | undefined {
  if (files.length === 0) return "files_required";
  const invalid = files.find((file) => !SCREENSHOT_IMAGE_TYPES.includes(file.type) || file.size === 0 || file.size > SCREENSHOT_MAX_BYTES);
  if (invalid === undefined) return undefined;
  return invalid.size > SCREENSHOT_MAX_BYTES ? "file_too_large" : "unsupported_file";
}

/** Inputs the host supplies when creating one Session runtime. */
export interface ItinerarySessionDeps {
  readonly sessionId: string;
  readonly ports: V4RuntimePorts;
  readonly draftId?: string;
  readonly deviceId?: string;
  readonly seed?: StageSeed;
  readonly transport?: SessionStreamTransport;
  readonly now?: () => number;
}

interface UndoState {
  readonly previousClusters: readonly PointClusterView[];
  readonly groupId: string;
  readonly previousAnchorId: string;
  readonly swappedCluster: PointClusterView;
  readonly generation: number;
}

/** Create one headless Itinerary Session. */
export function createItinerarySession(deps: ItinerarySessionDeps): ItinerarySession {
  return new ItinerarySessionRuntime(deps);
}

class ItinerarySessionRuntime implements ItinerarySession {
  private readonly deps: ItinerarySessionDeps;
  private readonly ports: V4RuntimePorts;
  private readonly now: () => number;
  readonly deviceId: string;
  private readonly createdAt: string;
  private readonly subscribers = new Set<SessionSubscriber>();
  private readonly abort = new AbortController();
  private draftId: string;
  private view: ItinerarySessionView;
  private disposed = false;
  private transport: SessionStreamTransport | undefined;
  /* Resolves once the stream attach settles — `undefined` when the open
   * failed. Never rejects: the failure already surfaced through `setError`,
   * and the send verbs read it as `stream_unavailable` instead. */
  private transportReady: Promise<SessionStreamTransport | undefined> = Promise.resolve(undefined);
  private undoTimer: ReturnType<typeof setTimeout> | undefined;
  private undoState: UndoState | undefined;
  private savePromise: Promise<void> | undefined;
  private claimPromise: Promise<void> | undefined;
  private claimed = false;
  private saved = false;
  private writeGeneration = 0;
  private activeWrite: { readonly controller: AbortController; readonly generation: number } | undefined;
  private readonly groupSwapQueues = new Map<string, Promise<void>>();
  private pendingSwap = Promise.resolve();
  private readonly confirmedAnchors = new Map<string, string>();
  private readonly swapGenerations = new Map<string, number>();
  /* The ONE active clarification offer: only its chips may submit, and a
   * newer offer retires it. Everything else about old questions stays —
   * the transcript text is forever; the clickable controls are not. */
  private activeClarification: { readonly clarificationId: number | undefined } | undefined;

  constructor(deps: ItinerarySessionDeps) {
    this.deps = deps; this.ports = deps.ports;
    this.now = deps.now ?? (() => Date.now());
    this.deviceId = deps.deviceId ?? deps.sessionId;
    this.createdAt = new Date(this.now()).toISOString();
    const seed = initialSeed(deps.seed);
    this.draftId = deps.draftId ?? seed?.draftId ?? deps.sessionId;
    this.view = initialView(deps.sessionId, seed);
    this.startInitial(seed, deps.transport);
  }

  private startInitial(seed: StageSeed | undefined, transport: SessionStreamTransport | undefined): void {
    if (seed !== undefined) void this.persistDraft(seed.clusters);
    this.syncConfirmedAnchors(this.view.clusters);
    this.startStream(transport);
  }

  snapshot(): ItinerarySessionView {
    return this.view;
  }

  query(query: Extract<ItineraryQuery, { type: "total_point_count" }>): Extract<ItineraryQueryResult, { type: "count" }>;
  query(query: Extract<ItineraryQuery, { type: "cluster_of_point" }>): Extract<ItineraryQueryResult, { type: "cluster" | "not_found" }>;
  query(query: Extract<ItineraryQuery, { type: "swap_candidates" }>): Extract<ItineraryQueryResult, { type: "candidates" | "not_found" }>;
  query(query: ItineraryQuery): ItineraryQueryResult {
    if (query.type === "cluster_of_point") return this.clusterContaining(query.pointId);
    if (query.type === "swap_candidates") return this.candidatesFor(query.groupId);
    return { type: "count", count: this.totalPointCount() };
  }

  act(command: ItineraryCommand, origin: CommandOrigin): DispatchResult {
    if (this.disposed) return rejected(command, "session_disposed");
    if (isAgentBlocked(origin, command.type)) return rejected(command, AGENT_GUARD_REASON);
    if (command.type === "swap_anchor") return this.swapAnchor(command, origin);
    if (command.type === "undo") return this.undo(command, origin);
    if (command.type === "answer_clarification") return this.answerClarification(command, origin);
    if (command.type === "save_route") return this.saveRoute(command, origin);
    /* Forged payloads bypass the static union, so the runtime comparison
     * must not narrow away: an unknown command type is rejected fail-closed
     * rather than falling through to a silent dismiss. */
    if ((command.type as string) === "dismiss_error") return this.dismissError(command, origin);
    return rejected(command, "unknown_command");
  }

  async sendMessage(text: string, origin: CommandOrigin): Promise<DispatchResult> {
    const intent: SessionTurnIntent = { type: "send_message", text };
    const gate = this.turnGate(intent, text.trim() === "" ? "message_required" : undefined);
    if (gate !== undefined) return gate;
    this.beginTurn("recognizing");
    return this.deliverMessage(intent, text, origin);
  }

  async planPoints(pointIds: readonly string[], origin: CommandOrigin): Promise<DispatchResult> {
    const intent: SessionTurnIntent = { type: "plan_points", pointIds };
    const gate = this.turnGate(intent, pointIds.length === 0 ? "points_required" : undefined);
    if (gate !== undefined) return gate;
    this.beginTurn("planning");
    return this.deliverPlan(intent, pointIds, origin);
  }

  async recognizeScreenshots(files: readonly Blob[], origin: CommandOrigin): Promise<DispatchResult> {
    const intent: SessionTurnIntent = { type: "recognize_screenshots", fileCount: files.length };
    const gate = this.turnGate(intent, screenshotRefusal(files));
    if (gate !== undefined) return gate;
    this.beginTurn("recognizing");
    return this.deliverRecognition(intent, files, origin);
  }

  /* The synchronous entry conditions of every turn verb, shared: disposal,
   * one-turn-at-a-time, and the verb's own validation refusal. A validation
   * refusal is visitor-visible: it commits the structured error the
   * guidance strip renders, so picking an oversized or non-image file never
   * fails silently. Disposal and in-flight refusals stay silent — there is
   * no workbench left to show them. */
  private turnGate(intent: SessionTurnIntent, validation: string | undefined): DispatchResult | undefined {
    if (this.disposed) return rejected(intent, "session_disposed");
    if (this.view.turnActive === true) return rejected(intent, "turn_in_flight");
    if (validation !== undefined) {
      if (isValidationErrorCode(validation)) this.commit({ error: validation });
      return rejected(intent, validation);
    }
    return undefined;
  }

  /* Turn settlement is verb-completion: `transport.send` resolves only after
   * the whole response has been pushed into the consumed queue (edge-http
   * `sendMessage` awaits `pushAll`), so a response-shaped part can never
   * still be in flight at resolution. Ending here — rather than waiting for
   * an itinerary_draft that a text-only response never carries — is what
   * keeps the composer from locking permanently on a fox_stage-only reply.
   * Because turn_in_flight is the gate for the next verb, no endTurn can
   * ever execute while a LATER turn runs: the later turn could only begin
   * after this one ended. */
  private async sendOnTransport(text: string): Promise<boolean> {
    const transport = await this.transportReady;
    if (this.disposed || transport === undefined) return false;
    try {
      await transport.send(text);
    } catch {
      return false;
    }
    return true;
  }

  private async deliverMessage(intent: SessionTurnIntent, text: string, origin: CommandOrigin): Promise<DispatchResult> {
    if (!await this.sendOnTransport(text)) return this.failTurn(intent, "upstream_unavailable");
    if (this.disposed) return rejected(intent, "session_disposed");
    this.endTurn();
    return this.accepted(intent, origin);
  }

  private async fetchPlan(pointIds: readonly string[]): Promise<ItineraryDraftPart | undefined> {
    try {
      return await this.ports.workbench.planGuestItinerary({ pointIds: [...pointIds] }, this.deps.sessionId);
    } catch {
      return undefined;
    }
  }

  private async deliverPlan(intent: SessionTurnIntent, pointIds: readonly string[], origin: CommandOrigin): Promise<DispatchResult> {
    const draft = await this.fetchPlan(pointIds);
    if (draft === undefined) return this.failTurn(intent, "upstream_unavailable");
    if (this.disposed) return rejected(intent, "session_disposed");
    this.applyDraft(draft);
    this.endTurn();
    return this.accepted(intent, origin);
  }

  private async fetchRecognition(files: readonly Blob[]): Promise<{ readonly candidates: readonly RecognizedPoint[]; readonly clarification?: string } | undefined> {
    try {
      return await this.ports.workbench.recognizeScreenshots(files);
    } catch {
      return undefined;
    }
  }

  private async deliverRecognition(intent: SessionTurnIntent, files: readonly Blob[], origin: CommandOrigin): Promise<DispatchResult> {
    const result = await this.fetchRecognition(files);
    if (result === undefined) return this.failTurn(intent, "upstream_unavailable");
    if (this.disposed) return rejected(intent, "session_disposed");
    this.commit({ recognizedCandidates: result.candidates, recognitionClarification: result.clarification });
    this.endTurn();
    return this.accepted(intent, origin);
  }

  subscribe(subscriber: SessionSubscriber): () => void {
    if (this.disposed) return () => undefined;
    this.subscribers.add(subscriber);
    return () => { this.subscribers.delete(subscriber); };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abort.abort();
    this.clearUndoTimer();
    this.undoState = undefined;
    this.transport?.close();
    this.transport = undefined;
    this.subscribers.clear();
  }

  private swapAnchor(command: Extract<ItineraryCommand, { type: "swap_anchor" }>, origin: CommandOrigin): DispatchResult {
    const target = this.findSwapTarget(command.groupId);
    if (target === undefined) return rejected(command, "unknown_group");
    const replacement = target.cluster.swapCandidates.find((point) => point.id === command.replacementPointId);
    if (replacement === undefined) return rejected(command, "not_a_candidate");
    return this.commitSwap(target, replacement, command, origin);
  }

  private findSwapTarget(groupId: string): { readonly index: number; readonly cluster: PointClusterView } | undefined {
    const index = this.view.clusters.findIndex((cluster) => cluster.groupId === groupId);
    const cluster = this.view.clusters[index];
    return index < 0 || cluster === undefined ? undefined : { index, cluster };
  }

  private commitSwap(
    target: { readonly index: number; readonly cluster: PointClusterView }, replacement: Point,
    command: Extract<ItineraryCommand, { type: "swap_anchor" }>, origin: CommandOrigin,
  ): DispatchResult {
    const generation = this.nextSwapGeneration(command.groupId);
    const swapped = swapCluster(target.cluster, replacement);
    this.startSwap(target.index, swapped, command.groupId, target.cluster.anchorPoint.id, generation);
    this.enqueueSwap(command.groupId, () => this.persistSwap(command.groupId, replacement.id, target.cluster, generation));
    return this.accepted(command, origin);
  }

  private startSwap(index: number, swapped: PointClusterView, groupId: string, previousAnchorId: string, generation: number): void {
    const nextClusters = replaceCluster(this.view.clusters, index, swapped);
    const until = this.beginUndo(this.view.clusters, groupId, previousAnchorId, swapped, generation);
    this.commit({ clusters: nextClusters, undoAvailableUntil: until });
    void this.persistDraft(nextClusters);
  }

  private undo(command: Extract<ItineraryCommand, { type: "undo" }>, origin: CommandOrigin): DispatchResult {
    const state = this.undoState;
    if (state === undefined) return rejected(command, "nothing_to_undo");
    if (this.isUndoExpired()) return this.expiredUndo(command);
    this.applyUndo(state);
    return this.accepted(command, origin);
  }

  private applyUndo(state: UndoState): void {
    this.clearUndoTimer();
    this.undoState = undefined;
    const generation = this.nextSwapGeneration(state.groupId);
    this.commit({ clusters: state.previousClusters, undoAvailableUntil: undefined });
    void this.persistDraft(state.previousClusters);
    this.enqueueSwap(state.groupId, () => this.persistUndoSwap(state, generation));
  }

  private nextSwapGeneration(groupId: string): number {
    const next = (this.swapGenerations.get(groupId) ?? 0) + 1;
    this.swapGenerations.set(groupId, next);
    return next;
  }

  private currentSwapGeneration(groupId: string): number {
    return this.swapGenerations.get(groupId) ?? 0;
  }

  private enqueueSwap(groupId: string, work: () => Promise<void>): void {
    const previous = this.groupSwapQueues.get(groupId) ?? Promise.resolve();
    const next = previous.then(work, work).catch(() => undefined);
    this.groupSwapQueues.set(groupId, next);
    this.pendingSwap = Promise.all([this.pendingSwap, next]).then(() => undefined);
  }

  private async persistSwap(groupId: string, replacementPointId: string, previousCluster: PointClusterView, generation: number): Promise<void> {
    if (this.disposed) return;
    try {
      const response = await this.ports.workbench.swapStop({ sessionId: this.view.sessionId, groupId, replacementPointId });
      this.applySwapResponse(groupId, replacementPointId, previousCluster, generation, response);
    } catch {
      this.rollbackSwap(groupId, previousCluster, generation, "upstream_unavailable");
    }
  }

  private applySwapResponse(groupId: string, replacementPointId: string, previousCluster: PointClusterView, generation: number, response: SwapStopResponse): void {
    if (response.outcome === "swapped") {
      this.confirmedAnchors.set(groupId, replacementPointId);
      this.reconcileIfCurrent(groupId, generation, response.group);
      return;
    }
    this.rejectSwapResponse(groupId, previousCluster, generation, response.reason);
  }

  private reconcileIfCurrent(groupId: string, generation: number, group: CoLocatedStopGroup): void {
    if (this.currentSwapGeneration(groupId) !== generation) return;
    this.reconcileServerGroup(groupId, group);
  }

  private rejectSwapResponse(groupId: string, previousCluster: PointClusterView, generation: number, reason: SwapRejectReason): void {
    if (this.currentSwapGeneration(groupId) !== generation) return;
    this.confirmedAnchors.set(groupId, previousCluster.anchorPoint.id);
    this.rollbackSwap(groupId, previousCluster, generation, swapErrorCode(reason));
  }

  private async persistUndoSwap(state: UndoState, generation: number): Promise<void> {
    if (this.disposed) return;
    if (this.confirmedAnchors.get(state.groupId) === state.previousAnchorId) return;
    try {
      const response = await this.ports.workbench.swapStop({ sessionId: this.view.sessionId, groupId: state.groupId, replacementPointId: state.previousAnchorId });
      this.applyUndoSwapResponse(state, generation, response);
    } catch {
      this.revertUndoFailure(state, generation, "upstream_unavailable");
    }
  }

  private applyUndoSwapResponse(state: UndoState, generation: number, response: SwapStopResponse): void {
    if (response.outcome === "swapped") {
      this.confirmedAnchors.set(state.groupId, state.previousAnchorId);
      this.reconcileIfCurrent(state.groupId, generation, response.group);
      return;
    }
    this.revertUndoFailure(state, generation, swapErrorCode(response.reason));
  }

  private revertUndoFailure(state: UndoState, generation: number, errorCode: NonNullable<ItinerarySessionView["error"]>): void {
    if (this.disposed || this.currentSwapGeneration(state.groupId) !== generation) return;
    const clusters = this.replaceGroupClusters(state.groupId, state.swappedCluster);
    this.commit({ clusters, error: errorCode, undoAvailableUntil: undefined });
    void this.persistDraft(clusters);
  }

  private reconcileServerGroup(groupId: string, group: CoLocatedStopGroup): void {
    if (this.disposed) return;
    const current = this.view.clusters.find((cluster) => cluster.groupId === groupId);
    if (current === undefined) return;
    const next = clusterFromServerGroup(group, current.duration);
    if (sameCluster(current, next)) return;
    const clusters = this.replaceGroupClusters(groupId, next);
    this.commit({ clusters });
    void this.persistDraft(clusters);
  }

  private rollbackSwap(groupId: string, previousCluster: PointClusterView, generation: number, errorCode: NonNullable<ItinerarySessionView["error"]>): void {
    if (this.disposed || this.currentSwapGeneration(groupId) !== generation) return;
    if (!this.view.clusters.some((cluster) => cluster.groupId === groupId)) return;
    const clusters = this.replaceGroupClusters(groupId, previousCluster);
    const cleared = this.clearUndoForGroup(groupId, generation);
    this.commit({ clusters, error: errorCode, undoAvailableUntil: cleared ? undefined : this.view.undoAvailableUntil });
    void this.persistDraft(clusters);
  }

  private clearUndoForGroup(groupId: string, generation: number): boolean {
    if (this.undoState?.groupId !== groupId || this.undoState.generation !== generation) return false;
    this.clearUndoTimer();
    this.undoState = undefined;
    return true;
  }

  private replaceGroupClusters(groupId: string, next: PointClusterView): PointClusterView[] {
    return this.view.clusters.map((cluster) => cluster.groupId === groupId ? next : cluster);
  }

  private syncConfirmedAnchors(clusters: readonly PointClusterView[]): void {
    this.confirmedAnchors.clear();
    for (const cluster of clusters) this.confirmedAnchors.set(cluster.groupId, cluster.anchorPoint.id);
  }

  private expiredUndo(command: Extract<ItineraryCommand, { type: "undo" }>): DispatchResult {
    this.clearUndoTimer();
    this.undoState = undefined;
    this.commit({ undoAvailableUntil: undefined });
    return rejected(command, "undo_expired");
  }

  private isUndoExpired(): boolean {
    const until = this.view.undoAvailableUntil;
    return until === undefined || this.now() > until;
  }

  /* The chip click is a real turn on the native tier: the deterministic
   * selection channel carries the pick to the fox and its answer streams
   * back through the same transport. The synchronous contract never
   * changes — validation and acceptance stay immediate — while the send
   * lifecycle begins, settles and fails through the same begin/end/fail
   * path every other turn uses. Transports without a selection channel
   * (the v2 door, memory fakes) keep the legacy local-only behavior. */
  private answerClarification(command: Extract<ItineraryCommand, { type: "answer_clarification" }>, origin: CommandOrigin): DispatchResult {
    if (!this.hasChoice(command.choiceId)) return rejected(command, "unknown_choice");
    this.commit({});
    void this.sendClarificationChoice(command.choiceId);
    return this.accepted(command, origin);
  }

  /* Settlement reads the send's outcome: success ENDS the turn and retires
   * the answered chips (unless the stream already replaced them with a
   * newer question); a retryable failure retains everything — the chips
   * stay exactly where the visitor can tap them again. */
  private settleClarificationSend(sent: boolean, clarificationId: number | undefined): void {
    if (this.disposed) return;
    if (!sent) { this.commit({ turnActive: false, error: "upstream_unavailable" }); return; }
    this.retireAnsweredOffer(clarificationId);
    this.endTurn();
  }

  private retireAnsweredOffer(clarificationId: number | undefined): void {
    if (this.activeClarification === undefined) return;
    if (this.activeClarification.clarificationId !== clarificationId) return;
    this.activeClarification = undefined;
    this.commit({ microBlocks: this.view.microBlocks.filter((block) => block.kind !== "ClarifyChoiceChips") });
  }

  private async sendClarificationChoice(choiceId: string): Promise<void> {
    const transport = await this.transportReady;
    if (this.disposed || transport?.sendClarificationChoice === undefined) return;
    if (this.view.turnActive === true) return;
    const offer = this.activeOffer();
    const clarificationId = offer?.kind === "ClarifyChoiceChips" ? offer.clarificationId : undefined;
    this.beginTurn("planning");
    const sent = await transport.sendClarificationChoice(choiceId, clarificationId).then(() => true, () => false);
    this.settleClarificationSend(sent, clarificationId);
  }

  /* Only the ACTIVE offer's chips answer: retirement drops superseded
   * rows off the rail, so this scan can never see them — and the revision
   * rides the click so the edge can refuse a mismatched stale submit. */
  private activeOffer(): MicroBlock | undefined {
    return this.view.microBlocks.find((block) => block.kind === "ClarifyChoiceChips");
  }

  private hasChoice(choiceId: string): boolean {
    const offer = this.activeOffer();
    return offer?.kind === "ClarifyChoiceChips" && offer.choices.some((choice) => choice.id === choiceId);
  }

  private saveRoute(command: Extract<ItineraryCommand, { type: "save_route" }>, origin: CommandOrigin): DispatchResult {
    const title = command.title.trim();
    if (title === "") return rejected(command, "title_required");
    if (pointIdsOf(this.view.clusters).length === 0) return rejected(command, "no_points");
    this.startDeferredSave(title);
    this.commit({});
    return this.accepted(command, origin);
  }

  private dismissError(command: Extract<ItineraryCommand, { type: "dismiss_error" }>, origin: CommandOrigin): DispatchResult {
    this.commit({ error: undefined });
    return this.accepted(command, origin);
  }

  private startDeferredSave(title: string): void {
    if (this.savePromise !== undefined || this.saved) return;
    const work = this.performSave(title);
    this.savePromise = work;
    void work.catch(() => { this.savePromise = undefined; });
  }

  private async performSave(title: string): Promise<void> {
    await this.pendingSwap;
    if (this.isDisposed()) return;
    const pointIds = pointIdsOf(this.view.clusters);
    await this.claimGuestDraft();
    if (this.isDisposed()) return;
    await this.ports.workbench.saveRoute(this.draftId, title, pointIds, this.abort.signal);
    if (this.isDisposed()) return;
    this.saved = true;
  }

  private isDisposed(): boolean {
    return this.disposed;
  }

  private claimGuestDraft(): Promise<void> {
    if (this.claimed) return Promise.resolve();
    this.claimPromise ??= this.ports.workbench.claimGuestDraft(this.deviceId, this.abort.signal).then(
      () => { this.finishClaim(); },
      (error: unknown) => { this.claimPromise = undefined; throw error; },
    );
    return this.claimPromise;
  }

  private finishClaim(): void {
    this.claimed = true;
    this.claimPromise = undefined;
  }

  private startStream(provided: SessionStreamTransport | undefined): void {
    const opening = provided === undefined
      ? this.ports.workbench.openSessionStream(this.deps.sessionId, this.abort.signal)
      : Promise.resolve(provided);
    this.transportReady = opening.then((transport) => this.attachAndResolve(transport), () => {
      this.failStreamOpen();
      return undefined;
    });
  }

  private attachAndResolve(transport: SessionStreamTransport): SessionStreamTransport {
    this.attach(transport);
    return transport;
  }

  private failStreamOpen(): undefined {
    if (!this.disposed) this.setError("upstream_unavailable");
    return undefined;
  }

  private attach(transport: SessionStreamTransport): void {
    if (this.disposed) {
      transport.close();
      return;
    }
    this.transport = transport;
    void this.consume(transport);
  }

  private async consume(transport: SessionStreamTransport): Promise<void> {
    try {
      await this.readParts(transport);
    } catch {
      if (!this.disposed) this.setError("upstream_unavailable");
    }
  }

  private async readParts(transport: SessionStreamTransport): Promise<void> {
    for await (const raw of transport.parts) {
      if (this.disposed) return;
      this.applyPart(raw);
    }
  }

  private applyPart(raw: unknown): void {
    const parsed = SessionStreamPartV2Schema.safeParse(raw);
    if (!parsed.success) return;
    const part = parsed.data;
    /* A fox_stage is meaningful only where work exists: inside an active
     * turn, or for a seeded session whose refinement continues server-side.
     * On a fresh untouched session the GET replay's `recognizing` is noise —
     * no draft, no message, no turn — and the idle posture must hold. */
    if (part.type === "fox_stage") this.applyFoxStage(part.stage);
    else if (part.type === "itinerary_draft") this.applyDraft(part);
    else if (part.type === "micro_block") this.applyMicroBlock(part.block);
    else if (part.type === "assistant_message") this.applyAssistantMessage(part.messageId, part.text);
    else if (part.type === "session_error") this.applyError(part.code);
  }

  private applyFoxStage(stage: "recognizing" | "planning" | "curating" | "settled"): void {
    if (this.view.turnActive !== true && this.view.clusters.length === 0) return;
    this.commit({ stage });
  }

  private applyDraft(draft: ItineraryDraftPart): void {
    const clusters = curateClusters(clustersFromDraft(draft));
    const totalPointCount = Math.min(draft.totalPointCount, MAX_ITINERARY_POINTS);
    const seed: StageSeed = { sessionId: this.view.sessionId, draftId: draft.draftId, clusters, totalPointCount };
    this.draftId = draft.draftId;
    this.syncConfirmedAnchors(clusters);
    this.commit({ stage: "settled", seed, clusters });
    void this.persistDraft(clusters);
  }

  /* Streaming re-emits the same id with the accumulated text, so an existing
   * entry is replaced in place and only a genuinely new message appends. */
  private applyAssistantMessage(messageId: string, text: string): void {
    const current = this.view.assistantMessages ?? [];
    const existing = current.findIndex((message) => message.id === messageId);
    const entry = { id: messageId, text };
    const assistantMessages = existing === -1 ? [...current, entry] : current.map((message) => message.id === messageId ? entry : message);
    this.commit({ assistantMessages });
  }

  /* A new clarification offer supersedes every older one: the previous
   * chips retire off the rail entirely — their question text already
   * lives in the transcript — so a stale chip can never answer the wrong
   * revision. Every other micro-block simply appends. */
  private applyMicroBlock(block: MicroBlock): void {
    if (block.kind !== "ClarifyChoiceChips") {
      this.commit({ microBlocks: [...this.view.microBlocks, block].slice(-MAX_VISIBLE_MICRO_BLOCKS) });
      return;
    }
    const kept = this.view.microBlocks.filter((existing) => existing.kind !== "ClarifyChoiceChips");
    this.activeClarification = { clarificationId: block.clarificationId };
    this.commit({ microBlocks: [...kept, block].slice(-MAX_VISIBLE_MICRO_BLOCKS) });
  }

  /* The reload re-arm: the server's open question becomes the active
   * offer — same retirement semantics as a streamed one, because for the
   * fox the conversation never paused. */
  restoreClarification(offer: { readonly question: string; readonly clarificationId: number | undefined; readonly choices: readonly { readonly id: string; readonly label: string }[] }): void {
    if (this.disposed) return;
    const chips = { kind: "ClarifyChoiceChips" as const, question: offer.question, choices: [...offer.choices] };
    this.applyMicroBlock(offer.clarificationId === undefined ? chips : { ...chips, clarificationId: offer.clarificationId });
  }

  /* Only session_expired is terminal: every other stream error is a failed
   * TURN, and the in-character guidance copy tells the visitor to try again —
   * a retry that rides this same transport. Closing it here would abort the
   * signal every future transport.send shares, turning one recoverable
   * failure into a dead composer until the next reload. The edge mirrors the
   * split: edge-http closes its queue only on session_expired. */
  private applyError(code: Extract<ItinerarySessionView["error"], string>): void {
    this.commit({ error: code });
    if (code === "session_expired") this.transport?.close();
  }

  private setError(code: "upstream_unavailable"): void {
    this.commit({ error: code });
  }

  private clusterContaining(pointId: string): ItineraryQueryResult {
    const cluster = this.view.clusters.find((item) =>
      item.anchorPoint.id === pointId || item.memberPoints.some((point) => point.id === pointId));
    return cluster === undefined ? { type: "not_found" } : { type: "cluster", cluster };
  }

  private candidatesFor(groupId: string): ItineraryQueryResult {
    const cluster = this.view.clusters.find((item) => item.groupId === groupId);
    return cluster === undefined ? { type: "not_found" } : { type: "candidates", candidates: cluster.swapCandidates };
  }

  private totalPointCount(): number {
    const seedCount = this.view.seed?.totalPointCount;
    const counted = this.view.clusters.reduce((total, cluster) => total + 1 + cluster.memberPoints.length, 0);
    return Math.min(seedCount ?? counted, MAX_ITINERARY_POINTS);
  }

  private beginUndo(previousClusters: readonly PointClusterView[], groupId: string, previousAnchorId: string, swappedCluster: PointClusterView, generation: number): number {
    this.clearUndoTimer();
    this.undoState = { previousClusters, groupId, previousAnchorId, swappedCluster, generation };
    this.undoTimer = setTimeout(() => { this.expireUndo(); }, UNDO_WINDOW_MS);
    return this.now() + UNDO_WINDOW_MS;
  }

  private expireUndo(): void {
    this.undoTimer = undefined;
    this.undoState = undefined;
    if (!this.disposed && this.view.undoAvailableUntil !== undefined) this.commit({ undoAvailableUntil: undefined });
  }

  private clearUndoTimer(): void {
    if (this.undoTimer !== undefined) clearTimeout(this.undoTimer);
    this.undoTimer = undefined;
  }

  private persistDraft(clusters: readonly PointClusterView[]): Promise<void> {
    const { controller, generation } = this.beginWrite();
    const unlink = forwardAbort(this.abort.signal, controller);
    const record: GuestDraftRecord = { draftId: this.draftId, createdAt: this.createdAt, pointIds: pointIdsOf(clusters), clustersJson: JSON.stringify(clusters) };
    return this.writeDraftFenced(record, controller.signal, generation).finally(unlink);
  }

  private beginWrite(): { readonly controller: AbortController; readonly generation: number } {
    this.activeWrite?.controller.abort();
    const controller = new AbortController();
    const generation = this.writeGeneration + 1;
    this.writeGeneration = generation;
    this.activeWrite = { controller, generation };
    return { controller, generation };
  }

  private writeDraftFenced(record: GuestDraftRecord, signal: AbortSignal, generation: number): Promise<void> {
    let write: Promise<void>;
    try {
      write = Promise.resolve(this.ports.guestStore.writeDraft(record, { signal }));
    } catch {
      this.finishWrite(generation);
      return Promise.resolve();
    }
    return write.catch(() => undefined).finally(() => { this.finishWrite(generation); });
  }

  private finishWrite(generation: number): void {
    if (this.activeWrite?.generation === generation) this.activeWrite = undefined;
  }

  private beginTurn(stage: "recognizing" | "planning"): void {
    this.commit({ stage, turnActive: true, error: undefined });
  }

  private endTurn(): void {
    if (this.view.turnActive) this.commit({ turnActive: false });
  }

  private failTurn(intent: SessionTurnIntent, errorCode: "upstream_unavailable"): DispatchResult {
    this.commit({ turnActive: false, error: errorCode });
    return rejected(intent, errorCode);
  }

  private commit(patch: Partial<Omit<ItinerarySessionView, "revision">>): void {
    if (this.disposed) return;
    this.view = { ...this.view, ...patch, revision: this.view.revision + 1 };
    for (const subscriber of [...this.subscribers]) subscriber(this.view);
  }

  private accepted(command: ItineraryCommand | SessionTurnIntent, origin: CommandOrigin): DispatchResult {
    return { type: "accepted", command, origin, revision: this.view.revision };
  }
}

function rejected(command: ItineraryCommand | SessionTurnIntent, reason: string): DispatchResult {
  return { type: "rejected", command, reason };
}

function forwardAbort(parent: AbortSignal, child: AbortController): () => void {
  const forward = (): void => { child.abort(); };
  parent.addEventListener("abort", forward, { once: true });
  return () => { parent.removeEventListener("abort", forward); };
}

function initialSeed(seed: StageSeed | undefined): StageSeed | undefined {
  if (seed === undefined) return undefined;
  const clusters = curateClusters(seed.clusters);
  const totalPointCount = Math.min(seed.totalPointCount, MAX_ITINERARY_POINTS);
  return { sessionId: seed.sessionId, draftId: seed.draftId, clusters, totalPointCount };
}

function initialView(sessionId: string, seed: StageSeed | undefined): ItinerarySessionView {
  const stage: ItinerarySessionView["stage"] = seed === undefined ? "idle" : "curating";
  const base = { sessionId, stage, seed, clusters: seed?.clusters ?? [], microBlocks: [], recognizedCandidates: [], error: undefined, undoAvailableUntil: undefined, turnActive: false };
  return { ...base, revision: 0 };
}

function clustersFromDraft(draft: ItineraryDraftPart): PointClusterView[] {
  return draft.stops.map((stop) => clusterFromStop(stop.group, stop.duration));
}

function clusterFromStop(group: CoLocatedStopGroup, duration: DurationSplit): PointClusterView {
  const anchorPoint = group.points.reduce((found, point) => (point.id === group.anchorPointId ? point : found));
  const memberPoints = group.points.filter((point) => point.id !== anchorPoint.id);
  const swapCandidates = group.swapCandidates.filter((candidate) => candidate.id !== anchorPoint.id).slice(0, MAX_SWAP_CANDIDATES);
  return { groupId: group.groupId, anchorPoint, memberPoints, swapCandidates, duration };
}

function swapCluster(cluster: PointClusterView, replacement: Point): PointClusterView {
  const oldAnchor = cluster.anchorPoint;
  const memberPoints = [oldAnchor, ...cluster.memberPoints.filter((point) => point.id !== replacement.id)];
  const remaining = cluster.swapCandidates.filter((point) => point.id !== replacement.id);
  const swapCandidates = [oldAnchor, ...remaining].slice(0, MAX_SWAP_CANDIDATES);
  return { ...cluster, anchorPoint: replacement, memberPoints, swapCandidates };
}

function replaceCluster(clusters: readonly PointClusterView[], index: number, next: PointClusterView): PointClusterView[] {
  return clusters.map((cluster, current) => (current === index ? next : cluster));
}

function clusterFromServerGroup(group: CoLocatedStopGroup, duration: DurationSplit): PointClusterView {
  const anchorPoint = group.points.reduce((found, point) => (point.id === group.anchorPointId ? point : found));
  return {
    groupId: group.groupId, anchorPoint, duration,
    memberPoints: group.points.filter((point) => point.id !== anchorPoint.id),
    swapCandidates: group.swapCandidates,
  };
}

function sameCluster(left: PointClusterView, right: PointClusterView): boolean {
  return left.groupId === right.groupId
    && left.anchorPoint.id === right.anchorPoint.id
    && samePointIds(left.memberPoints, right.memberPoints)
    && samePointIds(left.swapCandidates, right.swapCandidates)
    && left.duration.transitMinutes === right.duration.transitMinutes
    && left.duration.walkMinutes === right.duration.walkMinutes
    && left.duration.dwellMinutes === right.duration.dwellMinutes;
}

function samePointIds(left: readonly Point[], right: readonly Point[]): boolean {
  return left.length === right.length && left.every((point, index) => point.id === right[index]?.id);
}

type SwapRejectReason = Extract<SwapStopResponse, { outcome: "rejected" }>["reason"];

function swapErrorCode(reason: SwapRejectReason): NonNullable<ItinerarySessionView["error"]> {
  return reason === "session_expired" ? "session_expired" : "invalid_input";
}

function pointIdsOf(clusters: readonly PointClusterView[]): string[] {
  const ids = clusters.flatMap((cluster) => [cluster.anchorPoint.id, ...cluster.memberPoints.map((point) => point.id)]);
  return [...new Set(ids)].slice(0, MAX_ITINERARY_POINTS);
}
