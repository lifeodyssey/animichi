/**
 * The itinerary-session seam contract — the deep module boundary Wave 1–3
 * build against. Everything here is a type or an interface: no JSX, no CSS,
 * no React runtime import, so both the stage implementation and the host
 * adapters can compile against this file alone and evolve in parallel.
 *
 * Vocabulary is ADR-0002: Point, Bangumi, Itinerary, SavedRoute, Session.
 */

import type {
  DurationSplit,
  MicroBlock,
  Point,
  RecognizedPoint,
  SessionStreamErrorCode,
} from "@animichi/contract";

export type { MicroBlock } from "@animichi/contract";
export type { SessionStreamErrorCode } from "@animichi/contract";

/** Who issued a command: the visitor, the fox agent, or the host itself. */
export type CommandOrigin =
  | "user"
  | "agent"
  | "host"
  | {
      readonly source?: unknown;
      readonly details?: { readonly source?: unknown };
    };

/** One colocated cluster as the Stage sees it: an anchor plus its members. */
export interface PointClusterView {
  readonly groupId: string;
  readonly anchorPoint: Point;
  readonly memberPoints: readonly Point[];
  readonly swapCandidates: readonly Point[];
  readonly duration: DurationSplit;
}

/** What the Stage needs to open a Session before any stream part arrives. */
export interface StageSeed {
  readonly sessionId: string;
  readonly draftId: string;
  readonly clusters: readonly PointClusterView[];
  readonly totalPointCount: number;
}

/** The immutable view of the Session every subscriber renders from. */
export interface ItinerarySessionView {
  readonly sessionId: string;
  /** `idle` is the fresh-session rest posture: no turn is running and the
   * composer must stay reachable. `recognizing`/`planning`/`curating` are
   * the in-turn stages; `settled` the after-draft posture. */
  readonly stage: "idle" | "recognizing" | "planning" | "curating" | "settled";
  readonly seed: StageSeed | undefined;
  readonly clusters: readonly PointClusterView[];
  readonly microBlocks: readonly MicroBlock[];
  /** The fox's replies so far, one entry per message id: streaming updates
   * re-emit the same id with the accumulated text, so the host replaces the
   * bubble in place instead of appending fragments. Optional so seeds and
   * fixtures written before the agent-chat wave can omit it. */
  readonly assistantMessages?: readonly { readonly id: string; readonly text: string }[];
  /** Screenshot-recognition candidates of the latest recognition turn.
   * Optional so fixtures and seeds built before recognition can omit it. */
  readonly recognizedCandidates?: readonly RecognizedPoint[];
  /** The fox's fallback clarification the recognition pass returned — the
   * visitor reads it as the transcript's recognition note. */
  readonly recognitionClarification?: string;
  /** Stream errors come from the edge's enum; client-side attachment
   * validation adds its own three structured codes so picking an oversized
   * or non-image file is never invisible. */
  readonly error: SessionStreamErrorCode | "unsupported_file" | "file_too_large" | "files_required" | undefined;
  readonly undoAvailableUntil: number | undefined;
  /** True while a send/plan/recognize turn is actively running — the one
   * honest signal for composer blocking, immune to server replay posture.
   * Optional so pre-turn fixtures can omit it; absence never means busy. */
  readonly turnActive?: boolean;
  readonly revision: number;
}

/** Every state-changing verb the Session accepts, discriminated on `type`. */
export type ItineraryCommand =
  | { readonly type: "swap_anchor"; readonly groupId: string; readonly replacementPointId: string }
  | { readonly type: "undo" }
  | { readonly type: "answer_clarification"; readonly choiceId: string }
  | { readonly type: "save_route"; readonly title: string }
  | { readonly type: "dismiss_error" };

/** Read-only lookups the Session answers synchronously from its snapshot. */
export type ItineraryQuery =
  | { readonly type: "cluster_of_point"; readonly pointId: string }
  | { readonly type: "swap_candidates"; readonly groupId: string }
  | { readonly type: "total_point_count" };

/** The typed answer to a query: absence is explicit, never undefined-as-any. */
export type ItineraryQueryResult =
  | { readonly type: "cluster"; readonly cluster: PointClusterView }
  | { readonly type: "candidates"; readonly candidates: readonly Point[] }
  | { readonly type: "count"; readonly count: number }
  | { readonly type: "not_found" };

/** One asynchronous turn intent, distinct from the synchronous commands:
 * these complete over the network, so they run through the Session's async
 * verbs rather than `act`. */
export type SessionTurnIntent =
  | { readonly type: "send_message"; readonly text: string }
  | { readonly type: "plan_points"; readonly pointIds: readonly string[] }
  | { readonly type: "recognize_screenshots"; readonly fileCount: number };

/** The outcome of dispatching one command through `act` or one async turn
 * verb — `accepted` carries the post-commit revision; `rejected` names the
 * reason and guarantees no mutation happened. */
export type DispatchResult =
  | {
      readonly type: "accepted";
      readonly command: ItineraryCommand | SessionTurnIntent;
      readonly origin: CommandOrigin;
      readonly revision: number;
    }
  | { readonly type: "rejected"; readonly command: ItineraryCommand | SessionTurnIntent; readonly reason: string };

/** One subscriber: called with the new immutable view after every revision. */
export type SessionSubscriber = (view: ItinerarySessionView) => void;

/**
 * The deep module itself: a small, complete interface over the whole
 * itinerary Session lifecycle. Implementations own every detail behind it —
 * stream decoding, undo windows, colocation arithmetic — none of which
 * appears in these types.
 */
export interface ItinerarySession {
  /** The current immutable view; never null, never mutated in place. */
  snapshot(): ItinerarySessionView;
  /** Answer a read-only query against the current view — the result type
   * follows the query type exactly, so callers never defend against
   * impossible shapes. */
  query(query: Extract<ItineraryQuery, { type: "total_point_count" }>): Extract<ItineraryQueryResult, { type: "count" }>;
  query(query: Extract<ItineraryQuery, { type: "cluster_of_point" }>): Extract<ItineraryQueryResult, { type: "cluster" | "not_found" }>;
  query(query: Extract<ItineraryQuery, { type: "swap_candidates" }>): Extract<ItineraryQueryResult, { type: "candidates" | "not_found" }>;
  query(query: ItineraryQuery): ItineraryQueryResult;
  /** The device identity the Session claims its guest draft under. */
  readonly deviceId: string;
  /** Dispatch one command; the result is the synchronous acceptance verdict. */
  act(command: ItineraryCommand, origin: CommandOrigin): DispatchResult;
  /** Send one visitor message through the Session's own live stream: the
   * response parts flow into the SAME transport the Session consumes, so the
   * draft updates are observable state, never a detached side channel. */
  sendMessage(text: string, origin: CommandOrigin): Promise<DispatchResult>;
  /** Plan a guest itinerary for explicit Point ids and apply the returned
   * draft into the Session state; failures surface in `view.error`. */
  planPoints(pointIds: readonly string[], origin: CommandOrigin): Promise<DispatchResult>;
  /** Recognize screenshots into candidate Points; validation failures and
   * network failures surface in `view.error`, never as unhandled rejections. */
  recognizeScreenshots(files: readonly Blob[], origin: CommandOrigin): Promise<DispatchResult>;
  /** Re-arm the one clarification the server still holds open after a
   * reload: its question, choices and revision render as the active chip
   * row exactly as if the page never left. Offer-less and superseded
   * clarifications must never reach this verb — the server's verdict is
   * the only authority that may call it. */
  restoreClarification(offer: { readonly question: string; readonly clarificationId: number | undefined; readonly choices: readonly { readonly id: string; readonly label: string }[] }): void;
  /** Restore the latest completed search's selectable spots after a reload:
   * they render as the same micro-block the live stream produced, and tapping
   * one rides the real `planPoints` lane. Never replays the search, never
   * auto-plans — and the same staleness guard as `restoreClarification`
   * applies, because a conversation that moved owns its own blocks. */
  restoreSearchResults(points: readonly { readonly id: string; readonly name: string }[]): void;
  /** Subscribe to revisions; returns the unsubscribe function. */
  subscribe(subscriber: SessionSubscriber): () => void;
  /** Release every resource; the Session answers nothing after this. */
  dispose(): void;
}
