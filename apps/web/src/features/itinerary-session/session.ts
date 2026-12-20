/**
 * The headless itinerary-session runtime behind the locked seam in
 * `contract.ts`: stream decoding, curation, 6-second undo, the Agent Bridge
 * guardrail, draft persistence, offline check-in outbox helpers, and the
 * retry-safe deferred Neon Auth claim on first save.
 */

import {
  MAX_ITINERARY_POINTS,
  MAX_SWAP_CANDIDATES,
  SessionStreamPartV2Schema,
  UNDO_WINDOW_MS,
  type ItineraryDraftPart,
  type Point,
  type MicroBlock,
  type CoLocatedStopGroup,
  type DurationSplit,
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
  StageSeed,
} from "./contract";
import { curateClusters } from "./curation";
import { AGENT_GUARD_REASON, isAgentBlocked } from "./guardrail";

const MAX_VISIBLE_MICRO_BLOCKS = 50;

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
}

/** Create one headless Itinerary Session. */
export function createItinerarySession(deps: ItinerarySessionDeps): ItinerarySession {
  return new ItinerarySessionRuntime(deps);
}

class ItinerarySessionRuntime implements ItinerarySession {
  private readonly deps: ItinerarySessionDeps;
  private readonly ports: V4RuntimePorts;
  private readonly now: () => number;
  private readonly deviceId: string;
  private readonly createdAt: string;
  private readonly subscribers = new Set<SessionSubscriber>();
  private readonly abort = new AbortController();
  private draftId: string;
  private view: ItinerarySessionView;
  private disposed = false;
  private transport: SessionStreamTransport | undefined;
  private undoTimer: ReturnType<typeof setTimeout> | undefined;
  private undoState: UndoState | undefined;
  private savePromise: Promise<void> | undefined;
  private claimPromise: Promise<void> | undefined;
  private claimed = false;
  private saved = false;
  private writeGeneration = 0;
  private activeWrite: { readonly controller: AbortController; readonly generation: number } | undefined;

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
    this.startStream(transport);
  }

  snapshot(): ItinerarySessionView {
    return this.view;
  }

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
    return this.dismissError(command, origin);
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
    const nextClusters = replaceCluster(this.view.clusters, target.index, swapCluster(target.cluster, replacement));
    const until = this.beginUndo(this.view.clusters);
    this.commit({ clusters: nextClusters, undoAvailableUntil: until });
    void this.persistDraft(nextClusters);
    return this.accepted(command, origin);
  }

  private undo(command: Extract<ItineraryCommand, { type: "undo" }>, origin: CommandOrigin): DispatchResult {
    const state = this.undoState;
    if (state === undefined) return rejected(command, "nothing_to_undo");
    if (this.isUndoExpired()) return this.expiredUndo(command);
    this.clearUndoTimer();
    this.undoState = undefined;
    this.commit({ clusters: state.previousClusters, undoAvailableUntil: undefined });
    void this.persistDraft(state.previousClusters);
    return this.accepted(command, origin);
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

  private answerClarification(command: Extract<ItineraryCommand, { type: "answer_clarification" }>, origin: CommandOrigin): DispatchResult {
    if (!this.hasChoice(command.choiceId)) return rejected(command, "unknown_choice");
    this.commit({});
    return this.accepted(command, origin);
  }

  private hasChoice(choiceId: string): boolean {
    return this.view.microBlocks.some((block) => block.kind === "ClarifyChoiceChips" && block.choices.some((choice) => choice.id === choiceId));
  }

  private saveRoute(command: Extract<ItineraryCommand, { type: "save_route" }>, origin: CommandOrigin): DispatchResult {
    const title = command.title.trim();
    if (title === "") return rejected(command, "title_required");
    const pointIds = pointIdsOf(this.view.clusters);
    if (pointIds.length === 0) return rejected(command, "no_points");
    this.startDeferredSave(title, pointIds);
    this.commit({});
    return this.accepted(command, origin);
  }

  private dismissError(command: Extract<ItineraryCommand, { type: "dismiss_error" }>, origin: CommandOrigin): DispatchResult {
    this.commit({ error: undefined });
    return this.accepted(command, origin);
  }

  private startDeferredSave(title: string, pointIds: readonly string[]): void {
    if (this.savePromise !== undefined || this.saved) return;
    const work = this.performSave(title, pointIds);
    this.savePromise = work;
    void work.catch(() => { this.savePromise = undefined; });
  }

  private async performSave(title: string, pointIds: readonly string[]): Promise<void> {
    if (this.isDisposed()) return;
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
    void opening.then((transport) => { this.attach(transport); }, () => { if (!this.disposed) this.setError("upstream_unavailable"); });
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
    if (this.disposed) return;
    const parsed = SessionStreamPartV2Schema.safeParse(raw);
    if (!parsed.success) return;
    const part = parsed.data;
    if (part.type === "fox_stage") this.commit({ stage: part.stage });
    else if (part.type === "itinerary_draft") this.applyDraft(part);
    else if (part.type === "micro_block") this.applyMicroBlock(part.block);
    else if (part.type === "session_error") this.applyError(part.code);
  }

  private applyDraft(draft: ItineraryDraftPart): void {
    const clusters = curateClusters(clustersFromDraft(draft));
    const totalPointCount = Math.min(draft.totalPointCount, MAX_ITINERARY_POINTS);
    const seed: StageSeed = { sessionId: this.view.sessionId, draftId: draft.draftId, clusters, totalPointCount };
    this.draftId = draft.draftId;
    this.commit({ stage: "settled", seed, clusters });
    void this.persistDraft(clusters);
  }

  private applyMicroBlock(block: MicroBlock): void {
    const microBlocks = [...this.view.microBlocks, block].slice(-MAX_VISIBLE_MICRO_BLOCKS);
    this.commit({ microBlocks });
  }

  private applyError(code: Extract<ItinerarySessionView["error"], string>): void {
    this.commit({ error: code });
    this.transport?.close();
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

  private beginUndo(previousClusters: readonly PointClusterView[]): number {
    this.clearUndoTimer();
    this.undoState = { previousClusters };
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
    if (this.disposed) return Promise.resolve();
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

  private commit(patch: Partial<Omit<ItinerarySessionView, "revision">>): void {
    if (this.disposed) return;
    this.view = { ...this.view, ...patch, revision: this.view.revision + 1 };
    for (const subscriber of [...this.subscribers]) subscriber(this.view);
  }

  private accepted(command: ItineraryCommand, origin: CommandOrigin): DispatchResult {
    return { type: "accepted", command, origin, revision: this.view.revision };
  }
}

function rejected(command: ItineraryCommand, reason: string): DispatchResult {
  return { type: "rejected", command, reason };
}

function forwardAbort(parent: AbortSignal, child: AbortController): () => void {
  if (parent.aborted) {
    child.abort();
    return () => undefined;
  }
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
  const stage: ItinerarySessionView["stage"] = seed === undefined ? "recognizing" : "curating";
  const base = { sessionId, stage, seed, clusters: seed?.clusters ?? [], microBlocks: [], error: undefined, undoAvailableUntil: undefined };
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

function pointIdsOf(clusters: readonly PointClusterView[]): string[] {
  const ids = clusters.flatMap((cluster) => [cluster.anchorPoint.id, ...cluster.memberPoints.map((point) => point.id)]);
  return [...new Set(ids)].slice(0, MAX_ITINERARY_POINTS);
}
