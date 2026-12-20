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
}

/** The fake with observable call records for assertions. */
export interface MemoryWorkbenchGateway extends WorkbenchGatewayPort {
  readonly sentMessages: string[];
  readonly claimedDevices: string[];
  readonly outboxBatches: CheckInOutboxBatchRequest[];
  readonly savedRoutes: SavedRouteSummary[];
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
  private readonly routeKeys = new Map<string, string>();
  private sequence = 0;

  constructor(options: MemoryWorkbenchOptions) {
    this.auth = options.authStatus ?? { status: "signed_out" };
    this.configuredDraft = options.draft;
    this.streamParts = options.streamParts ?? [];
    this.recognition = options.recognition;
    this.now = options.now ?? (() => Date.now());
    for (const route of options.savedRoutes ?? []) this.savedRoutes.push({ ...route });
  }

  planGuestItinerary(request: GuestItineraryRequest): Promise<ItineraryDraftPart> {
    const draft = this.configuredDraft ?? defaultDraft(request, this.nextId("draft"));
    this.drafts.set(draft.draftId, draft);
    return Promise.resolve(draft);
  }

  swapStop(request: SwapStopRequest): Promise<SwapStopResponse> {
    return Promise.resolve(this.answerSwap(request));
  }

  private answerSwap(request: SwapStopRequest): SwapStopResponse {
    const group = this.findGroup(request.groupId);
    if (group === undefined) return SwapStopResponseSchema.parse({ outcome: "rejected", reason: "session_expired" });
    if (!group.swapCandidates.some((point) => point.id === request.replacementPointId)) {
      return SwapStopResponseSchema.parse({ outcome: "rejected", reason: "not_a_candidate" });
    }
    const undoToken = `${request.sessionId}:${group.groupId}:${request.replacementPointId}`;
    return SwapStopResponseSchema.parse({ outcome: "swapped", group: swappedGroup(group, request.replacementPointId), undoToken });
  }

  openSessionStream(sessionId: string): Promise<SessionStreamTransport> {
    return Promise.resolve(this.transportFor(sessionId));
  }

  recognizeScreenshots(_images: readonly Blob[]): Promise<ScreenshotRecognitionResult> {
    if (this.recognition !== undefined) return Promise.resolve(this.recognition);
    return Promise.resolve({ candidates: [], clarification: FALLBACK_CLARIFICATION });
  }

  saveRoute(draftId: string, title: string): Promise<SavedRouteSummary> {
    const key = `${draftId}:${title}`;
    const existing = this.routeKeys.get(key);
    if (existing !== undefined) return Promise.resolve(this.routeById(existing) ?? this.createRoute(draftId, title, key));
    return Promise.resolve(this.createRoute(draftId, title, key));
  }

  listSavedRoutes(): Promise<readonly SavedRouteSummary[]> {
    return Promise.resolve(this.savedRoutes.map((route) => ({ ...route })));
  }

  deleteSavedRoute(routeId: string): Promise<void> {
    const index = this.savedRoutes.findIndex((route) => route.routeId === routeId);
    if (index >= 0) this.savedRoutes.splice(index, 1);
    return Promise.resolve();
  }

  syncCheckInOutbox(batch: CheckInOutboxBatchRequest): Promise<void> {
    this.outboxBatches.push({ deviceId: batch.deviceId, entries: batch.entries.map((entry) => ({ ...entry })) });
    return Promise.resolve();
  }

  readAuthStatus(): Promise<AuthStatusView> {
    return Promise.resolve({ ...this.auth });
  }

  claimGuestDraft(deviceId: string): Promise<void> {
    if (!this.claimedDevices.includes(deviceId)) this.claimedDevices.push(deviceId);
    return Promise.resolve();
  }

  private createRoute(draftId: string, title: string, key: string): SavedRouteSummary {
    const route: SavedRouteSummary = {
      routeId: this.nextId("route"), title, pointCount: this.drafts.get(draftId)?.totalPointCount ?? 0,
      updatedAt: new Date(this.now()).toISOString(),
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

  private findGroup(groupId: string): CoLocatedStopGroup | undefined {
    for (const draft of this.drafts.values()) {
      const stop = draft.stops.find((item) => item.group.groupId === groupId);
      if (stop !== undefined) return stop.group;
    }
    return undefined;
  }

  private transportFor(_sessionId: string): SessionStreamTransport {
    const parts = this.streamParts;
    const sent = this.sentMessages;
    let closed = false;
    const iterator = async function* (): AsyncGenerator<SessionStreamPartV2> {
      await Promise.resolve();
      for (const part of parts) { if (closed) return; yield part; }
    };
    return { parts: { [Symbol.asyncIterator]: iterator }, send: (text) => { sent.push(text); }, close: () => { closed = true; } };
  }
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

