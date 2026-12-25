/**
 * The v4 runtime outbound ports — the five boundaries of `apps/web` that
 * have two or more real adapters behind them. A port exists here only when
 * both a browser/production adapter and at least one other adapter (native,
 * test, or offline) genuinely implement it; single-consumer conveniences
 * like a clock or an EXIF stripper are functions, not ports.
 *
 * This module is type-only: no adapter is imported here, so the dependency
 * arrow stays inverted — adapters depend on the port, never the reverse.
 */

import type {
  CheckInOutboxBatchRequest,
  GuestItineraryRequest,
  ItineraryDraftPart,
  Point,
  RecognizedPoint,
  SessionStreamPartV2,
  SwapStopRequest,
  SwapStopResponse,
} from "@animichi/contract";
import type { GeoPlatform } from "./geo";

export type { GeoPlatform } from "./geo";

/** A SavedRoute as the workbench lists and reloads it. */
export interface SavedRouteSummary {
  readonly routeId: string;
  readonly title: string;
  readonly pointCount: number;
  readonly updatedAt: string;
}

/** The outcome of recognizing screenshots into candidate Points. */
export interface ScreenshotRecognitionResult {
  readonly candidates: readonly RecognizedPoint[];
  readonly clarification: string | undefined;
}

/** Per-entry server verdict for one offline check-in outbox replay. */
export type CheckInOutboxEntryStatus = "accepted" | "already_applied" | "failed";

/** One entry's result inside an outbox sync answer. */
export interface CheckInOutboxEntryResult {
  readonly entryId: string;
  readonly status: CheckInOutboxEntryStatus;
  readonly reason?: string;
}

/** Server answer for one outbox sync batch. */
export interface CheckInOutboxSyncResult {
  readonly results: readonly CheckInOutboxEntryResult[];
}

/** The live stream transport for one Session. */
/** A clarification pick has THREE endings, not two: `settled` is the
 * validated verdict confirming success — only then do the answered chips
 * retire; `retained` is the server answering in prose without success (or
 * never answering) — the question stays open exactly as it was, with no
 * error banner, because nothing broke; `failed` is a transport or stream
 * failure — the chips stay AND the retryable error shows. */
export type ClarificationPickOutcome = "settled" | "retained" | "failed";

export interface SessionStreamTransport {
  /** The ordered parts as they arrive; ends when the host ends the turn. */
  readonly parts: AsyncIterable<SessionStreamPartV2>;
  /** Send one guest message into the open turn; resolves once the server accepted it. */
  send(text: string): Promise<void>;
  /* A clarification chip click is a TURN of its own on the native agent
   * tier: the deterministic selection channel carries the candidate id and
   * the pending clarification's revision, and the fox's answer streams back
   * into this same transport. Optional because the v2 door has no selection
   * channel — memory fakes and v2 callers never implement it. */
  /* `true` only when the server confirmed the selection; `false` on any
   * retryable failure — non-2xx, an in-stream error, a transport error or
   * a stale-revision refusal — so the chips survive for the retry. */
  sendClarificationChoice?(choiceId: string, clarificationId?: number): Promise<ClarificationPickOutcome>;
  /** Close the transport; the iterable terminates on the next tick. */
  close(): void;
}

/** One transcript row of the native conversation, reduced to what the workbench renders. */
export interface ConversationTranscriptEntry {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** The one clarification the server says is still open for the resumed
 * conversation, reduced to exactly what a reloaded chip row needs: its
 * question, the choices it offered, and the revision a pick must name. */
export interface PendingClarificationView {
  readonly question: string;
  readonly clarificationId: number | undefined;
  readonly choices: readonly { readonly id: string; readonly label: string }[];
}

/** What a resumed session's persisted conversation carries: the transcript
 * rows in order, plus the id of a run still in flight (so the transport can
 * reconnect its stream instead of starting a new turn), plus the pending
 * clarification the server still considers open — the ONLY warrant a
 * reloaded chip row may be clickable under. */
/** One selectable spot a completed search left behind — the reload
 * hydration restores them as the same micro-block the live stream renders. */
export interface RestoredSearchResultPoint {
  readonly id: string;
  readonly name: string;
}

export interface ConversationHistorySnapshot {
  readonly messages: readonly ConversationTranscriptEntry[];
  readonly activeRunId?: string;
  readonly pendingClarification?: PendingClarificationView;
  /* The latest completed search's validated spots: reloading a conversation
   * that ended in a nearby search restores the selectable buttons the
   * transcript alone cannot carry — never replaying the search itself. */
  readonly restoredSearchResults?: readonly RestoredSearchResultPoint[];
}

/** Neon Auth state, deferred until the browser answers it. */
export type AuthStatusView =
  | { readonly status: "pending" }
  | { readonly status: "signed_out" }
  | { readonly status: "signed_in"; readonly accountId: string };

/**
 * Port 1 — the workbench gateway: every server conversation the v4
 * runtime has. Implementations: the deployed edge gateway, the local dev
 * Worker, and the in-memory test double.
 */
export interface WorkbenchGatewayPort {
  /** Plan a guest itinerary. With `sessionId`, the plan rides the
   * session-scoped stream so the edge records the draft against the session
   * — an immediate swap then has a stored draft to swap against; without it
   * the plan is the standalone catalog-shaped door (backwards compatible). */
  planGuestItinerary(request: GuestItineraryRequest, sessionId?: string): Promise<ItineraryDraftPart>;
  swapStop(request: SwapStopRequest): Promise<SwapStopResponse>;
  openSessionStream(sessionId: string, signal?: AbortSignal): Promise<SessionStreamTransport>;
  /* The native conversation's persisted transcript — the reload hydration
   * seam. Optional because only the production agent tier persists a
   * transcript: memory fakes and v2-only doubles have nothing to read. */
  readConversationHistory?(sessionId: string, signal?: AbortSignal): Promise<ConversationHistorySnapshot>;
  recognizeScreenshots(images: readonly Blob[]): Promise<ScreenshotRecognitionResult>;
  saveRoute(draftId: string, title: string, pointIds?: readonly string[], signal?: AbortSignal): Promise<SavedRouteSummary>;
  listSavedRoutes(): Promise<readonly SavedRouteSummary[]>;
  deleteSavedRoute(routeId: string): Promise<void>;
  syncCheckInOutbox(batch: CheckInOutboxBatchRequest, signal?: AbortSignal): Promise<CheckInOutboxSyncResult>;
  readAuthStatus(): Promise<AuthStatusView>;
  claimGuestDraft(deviceId: string, signal?: AbortSignal): Promise<void>;
}

/** One guest draft as the guest store persists it locally. */
export interface GuestDraftRecord {
  readonly draftId: string;
  readonly createdAt: string;
  readonly pointIds: readonly string[];
  readonly clustersJson: string;
}

/** One offline check-in waiting in the device outbox. */
export interface OfflineCheckInEntry {
  readonly entryId: string;
  readonly pointId: string;
  readonly checkedInAt: string;
  readonly photoKey: string | undefined;
  readonly note: string | undefined;
  /** The walk the stamp was minted under (the `/walk/<id>` URL id). The
   * outbox is browser-wide, so replay and display are scoped by it — a stamp
   * of walk A must never upload under walk B's device key. Entries from
   * before scoping carry no routeId and replay under the caller's key. */
  readonly routeId?: string;
}

export interface GuestStoreWriteOptions {
  readonly signal?: AbortSignal;
}

/**
 * Port 2 — the guest store: the device-local record of a guest's draft
 * and check-in outbox. Implementations: IndexedDB in the browser, SQLite
 * in the native shell, in-memory in tests.
 */
export interface GuestStorePort {
  readDraft(): Promise<GuestDraftRecord | undefined>;
  writeDraft(record: GuestDraftRecord, options?: GuestStoreWriteOptions): Promise<void>;
  clearDraft(): Promise<void>;
  appendCheckIn(entry: OfflineCheckInEntry): Promise<void>;
  readCheckInOutbox(): Promise<readonly OfflineCheckInEntry[]>;
  dropCheckIns(entryIds: readonly string[]): Promise<void>;
}

/** A geographic focus target: one Point or a bounding box of many. */
export interface MapFocusTarget {
  readonly center: readonly [lng: number, lat: number];
  readonly zoom: number;
  readonly padding?: MapPadding;
}

export interface MapPadding {
  readonly top: number;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}

export interface MapBoundsTarget {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
  /** Asymmetric viewport padding (px) reserved for floating overlays such as
   * the Act 2 gallery postcard, so no pin ever lands beneath the card. */
  readonly padding?: MapPadding;
}

/** The map's current readiness, as the host reports it. */
export type MapSurfaceStatus = "loading" | "ready" | "failed";

/**
 * Port 3 — the persistent map surface. The mount is long-lived: the Stage
 * repositions it instead of remounting it, and the 60fps camera animation
 * loop stays inside the adapter — the port only ever receives discrete
 * focus and bounds commands. `firstSymbolId` is the insertion contract
 * every overlay layer honors so labels always render above data.
 * Implementations: MapLibre in the browser, the native map in the shell,
 * and a no-op double in tests.
 */
export interface MapSurfacePort {
  mount(container: HTMLElement): Promise<void>;
  unmount(): void;
  status(): MapSurfaceStatus;
  syncPoints(points: readonly Point[], firstSymbolId: string | undefined, selectedPointId?: string, routeColor?: string): void;
  focus(target: MapFocusTarget): void;
  fitBounds(bounds: MapBoundsTarget): void;
}

/** The export payload for one share card, EXIF already stripped upstream. */
export interface ShareCardPayload {
  readonly draftId: string;
  readonly title: string;
  readonly sanitizedPhotoBlob: Blob | undefined;
}

/**
 * Port 4 — the share/export surface: renders the 9:16 share card. The
 * blob it receives is already EXIF-stripped — sanitization is a caller's
 * duty, never re-done here. Implementations: the browser canvas exporter
 * and the native share sheet.
 */
export interface ShareExportPort {
  exportCard(payload: ShareCardPayload): Promise<Blob>;
  shareCard(blob: Blob, title: string): Promise<void>;
}

/**
 * The five outbound ports of the v4 runtime, bundled. Wave 1+ wires one
 * concrete set per environment; the deep modules behind
 * `itinerary-session/contract.ts` consume only this bundle.
 */
export interface V4RuntimePorts {
  readonly workbench: WorkbenchGatewayPort;
  readonly guestStore: GuestStorePort;
  readonly mapSurface: MapSurfacePort;
  readonly shareExport: ShareExportPort;
  readonly geo: GeoPlatform;
}
