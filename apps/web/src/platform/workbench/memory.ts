/**
 * In-memory WorkbenchGatewayPort fake: every server conversation the v4
 * runtime has, deterministic and inspectable for Vitest/Storybook/QA.
 */

import {
  CURATED_STOP_LIMIT,
  MAX_ITINERARY_POINTS,
  MAX_SWAP_CANDIDATES,
  SwapStopResponseSchema,
  type CheckInOutboxBatchRequest,
  type CheckInOutboxEntry,
  type CoLocatedStopGroup,
  type GuestItineraryRequest,
  type ItineraryDraftPart,
  type Point,
  type SessionStreamPartV2,
  type SwapStopRequest,
  type SwapStopResponse,
} from "@animichi/contract";
import type {
  AuthStatusView,
  CheckInOutboxEntryResult,
  CheckInOutboxSyncResult,
  SavedRouteSummary,
  ScreenshotRecognitionResult,
  SessionStreamTransport,
  WorkbenchGatewayPort,
} from "../ports";

const ZERO_DURATION = { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } as const;
const FALLBACK_CLARIFICATION = "I could not identify a Point in that screenshot. Which Bangumi or scene is it?";

export interface MemoryWorkbenchOptions {
  readonly authStatus?: AuthStatusView;
  readonly draft?: ItineraryDraftPart;
  readonly streamParts?: readonly SessionStreamPartV2[];
  readonly recognition?: ScreenshotRecognitionResult;
  readonly savedRoutes?: readonly SavedRouteSummary[];
  readonly now?: () => number;
  /** Optional failure injector for per-entry outbox replay tests. */
  readonly failSyncEntry?: (deviceId: string, entry: CheckInOutboxEntry) => string | undefined;
}

/** The fake with observable call records for assertions. */
export interface MemoryWorkbenchGateway extends WorkbenchGatewayPort {
  readonly sentMessages: string[];
  readonly claimedDevices: string[];
  readonly outboxBatches: CheckInOutboxBatchRequest[];
  readonly savedRoutes: SavedRouteSummary[];
  readonly plannedPointIds: string[][];
}

/** Create one isolated in-memory workbench gateway. */
export function createMemoryWorkbenchGateway(options: MemoryWorkbenchOptions = {}): MemoryWorkbenchGateway {
  return new MemoryWorkbenchGatewayImpl(options);
}

class MemoryWorkbenchGatewayImpl implements MemoryWorkbenchGateway {
  readonly sentMessages: string[] = [];
  readonly claimedDevices: string[] = [];
  readonly outboxBatches: CheckInOutboxBatchRequest[] = [];
  readonly savedRoutes: SavedRouteSummary[] = [];
  private readonly auth: AuthStatusView;
  private readonly configuredDraft: ItineraryDraftPart | undefined;
  private readonly streamParts: readonly SessionStreamPartV2[];
  private readonly recognition: ScreenshotRecognitionResult | undefined;
  private readonly now: () => number;
  private readonly drafts = new Map<string, ItineraryDraftPart>();
  private readonly draftPoints = new Map<string, readonly string[]>();
  private readonly routeKeys = new Map<string, string>();
  private readonly appliedCheckIns = new Map<string, CheckInOutboxEntry>();
  private readonly failSyncEntry: MemoryWorkbenchOptions["failSyncEntry"];
  private sequence = 0;

  constructor(options: MemoryWorkbenchOptions) {
    this.auth = options.authStatus ?? { status: "signed_out" };
    this.configuredDraft = options.draft;
    this.streamParts = options.streamParts ?? [];
    this.recognition = options.recognition;
    this.now = options.now ?? (() => Date.now());
    this.failSyncEntry = options.failSyncEntry;
    for (const route of options.savedRoutes ?? []) this.savedRoutes.push({ ...route });
    if (this.configuredDraft !== undefined) this.drafts.set(this.configuredDraft.draftId, this.configuredDraft);
  }

  /* Every plan request as it arrived — the host tests read the real
   * candidate lane through this instead of spying on internals. */
  readonly plannedPointIds: string[][] = [];

  planGuestItinerary(request: GuestItineraryRequest): Promise<ItineraryDraftPart> {
    this.plannedPointIds.push([...request.pointIds]);
    const draft = this.configuredDraft ?? defaultDraft(request, this.nextId("draft"));
    this.drafts.set(draft.draftId, draft);
    this.draftPoints.set(draft.draftId, uniquePointIds(request.pointIds));
    return Promise.resolve(draft);
  }

  swapStop(request: SwapStopRequest): Promise<SwapStopResponse> {
    return Promise.resolve(this.answerSwap(request));
  }

  private answerSwap(request: SwapStopRequest): SwapStopResponse {
    const located = this.findGroupLocation(request.groupId);
    if (located === undefined) return rejectedSwap("session_expired");
    if (!located.group.swapCandidates.some((point) => point.id === request.replacementPointId)) {
      return rejectedSwap("not_a_candidate");
    }
    return this.commitSwap(request, located);
  }

  private commitSwap(
    request: SwapStopRequest, located: { readonly draft: ItineraryDraftPart; readonly group: CoLocatedStopGroup },
  ): SwapStopResponse {
    const swapped = swappedGroup(located.group, request.replacementPointId);
    this.storeGroup(located.draft, request.groupId, swapped);
    const undoToken = `${request.sessionId}:${located.group.groupId}:${request.replacementPointId}`;
    return SwapStopResponseSchema.parse({ outcome: "swapped", group: swapped, undoToken });
  }

  openSessionStream(sessionId: string, _signal?: AbortSignal): Promise<SessionStreamTransport> {
    return Promise.resolve(this.transportFor(sessionId));
  }

  recognizeScreenshots(_images: readonly Blob[]): Promise<ScreenshotRecognitionResult> {
    if (this.recognition !== undefined) return Promise.resolve(this.recognition);
    return Promise.resolve({ candidates: [], clarification: FALLBACK_CLARIFICATION });
  }

  saveRoute(draftId: string, title: string, pointIds?: readonly string[], _signal?: AbortSignal): Promise<SavedRouteSummary> {
    const ids = resolvePointIds(pointIds, this.draftPoints.get(draftId));
    if (ids.length === 0) return Promise.reject(new RangeError("saveRoute requires at least one point ID"));
    const key = JSON.stringify({ draftId, title, pointIds: ids });
    const existing = this.routeKeys.get(key);
    if (existing !== undefined) return Promise.resolve(this.routeById(existing) ?? this.createRoute(title, key, ids.length));
    return Promise.resolve(this.createRoute(title, key, ids.length));
  }

  listSavedRoutes(): Promise<readonly SavedRouteSummary[]> {
    return Promise.resolve(this.savedRoutes.map((route) => ({ ...route })));
  }

  deleteSavedRoute(routeId: string): Promise<void> {
    const index = this.savedRoutes.findIndex((route) => route.routeId === routeId);
    if (index >= 0) this.savedRoutes.splice(index, 1);
    return Promise.resolve();
  }

  syncCheckInOutbox(batch: CheckInOutboxBatchRequest, _signal?: AbortSignal): Promise<CheckInOutboxSyncResult> {
    this.outboxBatches.push({ deviceId: batch.deviceId, entries: batch.entries.map((entry) => ({ ...entry })) });
    const results = batch.entries.map((entry) => this.applyCheckIn(batch.deviceId, entry));
    return Promise.resolve({ results });
  }

  readAuthStatus(): Promise<AuthStatusView> {
    return Promise.resolve({ ...this.auth });
  }

  claimGuestDraft(deviceId: string, _signal?: AbortSignal): Promise<void> {
    if (!this.claimedDevices.includes(deviceId)) this.claimedDevices.push(deviceId);
    return Promise.resolve();
  }

  private applyCheckIn(deviceId: string, entry: CheckInOutboxEntry): CheckInOutboxEntryResult {
    const reason = this.failSyncEntry?.(deviceId, entry);
    if (reason !== undefined) return { entryId: entry.entryId, status: "failed", reason };
    const key = `${deviceId}:${entry.entryId}`;
    if (this.appliedCheckIns.has(key)) return { entryId: entry.entryId, status: "already_applied" };
    this.appliedCheckIns.set(key, { ...entry });
    return { entryId: entry.entryId, status: "accepted" };
  }

  private createRoute(title: string, key: string, pointCount: number): SavedRouteSummary {
    const route: SavedRouteSummary = {
      routeId: this.nextId("route"), title, pointCount, updatedAt: new Date(this.now()).toISOString(),
    };
    this.savedRoutes.push(route);
    this.routeKeys.set(key, route.routeId);
    return route;
  }

  private routeById(routeId: string): SavedRouteSummary | undefined {
    return this.savedRoutes.find((route) => route.routeId === routeId);
  }

  private nextId(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${String(this.sequence)}`;
  }

  private findGroupLocation(groupId: string): { readonly draft: ItineraryDraftPart; readonly group: CoLocatedStopGroup } | undefined {
    for (const draft of this.drafts.values()) {
      const stop = draft.stops.find((item) => item.group.groupId === groupId);
      if (stop !== undefined) return { draft, group: stop.group };
    }
    return undefined;
  }

  private storeGroup(draft: ItineraryDraftPart, groupId: string, group: CoLocatedStopGroup): void {
    const stops = draft.stops.map((stop) => stop.group.groupId === groupId ? { ...stop, group } : stop);
    this.drafts.set(draft.draftId, { ...draft, stops });
  }

  private transportFor(_sessionId: string): SessionStreamTransport {
    let closed = false;
    const sent = this.sentMessages;
    return {
      parts: partsIterable(this.streamParts, () => closed),
      send: (text) => { sent.push(text); return Promise.resolve(); },
      close: () => { closed = true; },
    };
  }
}

function partsIterable(parts: readonly SessionStreamPartV2[], isClosed: () => boolean): AsyncIterable<SessionStreamPartV2> {
  const iterator = async function* (): AsyncGenerator<SessionStreamPartV2> {
    await Promise.resolve();
    for (const part of parts) { if (isClosed()) return; yield part; }
  };
  return { [Symbol.asyncIterator]: iterator };
}

function rejectedSwap(reason: "session_expired" | "not_a_candidate"): SwapStopResponse {
  return SwapStopResponseSchema.parse({ outcome: "rejected", reason });
}

function resolvePointIds(explicit: readonly string[] | undefined, recorded: readonly string[] | undefined): string[] {
  return explicit === undefined ? uniquePointIds(recorded ?? []) : uniquePointIds(explicit);
}

function defaultDraft(request: GuestItineraryRequest, draftId: string): ItineraryDraftPart {
  const points = uniquePointIds(request.pointIds).slice(0, MAX_ITINERARY_POINTS).map(syntheticPoint);
  const groups = points.map(singletonGroup);
  const stops = groups.slice(0, CURATED_STOP_LIMIT).map((group) => ({ group, duration: { ...ZERO_DURATION } }));
  return { type: "itinerary_draft", draftId, stops, duration: { ...ZERO_DURATION }, totalPointCount: points.length };
}

function uniquePointIds(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

function syntheticPoint(id: string): Point {
  return { id, name: id, bangumi_id: "memory", screenshot_url: "", latitude: 0, longitude: 0 };
}

function singletonGroup(point: Point): CoLocatedStopGroup {
  return { groupId: point.id, anchorPointId: point.id, points: [point], swapCandidates: [] };
}

function swappedGroup(group: CoLocatedStopGroup, replacementPointId: string): CoLocatedStopGroup {
  const oldAnchor = group.points.find((point) => point.id === group.anchorPointId);
  const remaining = group.swapCandidates.filter((point) => point.id !== replacementPointId);
  const swapCandidates = [oldAnchor, ...remaining]
    .filter((point): point is Point => point !== undefined)
    .slice(0, MAX_SWAP_CANDIDATES);
  return { ...group, anchorPointId: replacementPointId, swapCandidates };
}
