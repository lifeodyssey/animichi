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
  readonly stage: "recognizing" | "planning" | "curating" | "settled";
  readonly seed: StageSeed | undefined;
  readonly clusters: readonly PointClusterView[];
  readonly microBlocks: readonly MicroBlock[];
  readonly error: SessionStreamErrorCode | undefined;
  readonly undoAvailableUntil: number | undefined;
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

/** The outcome of dispatching one command through `act`. */
export type DispatchResult =
  | {
      readonly type: "accepted";
      readonly command: ItineraryCommand;
      readonly origin: CommandOrigin;
      readonly revision: number;
    }
  | { readonly type: "rejected"; readonly command: ItineraryCommand; readonly reason: string };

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
  /** Answer a read-only query against the current view. */
  query(query: ItineraryQuery): ItineraryQueryResult;
  /** Dispatch one command; the result is the synchronous acceptance verdict. */
  act(command: ItineraryCommand, origin: CommandOrigin): DispatchResult;
  /** Subscribe to revisions; returns the unsubscribe function. */
  subscribe(subscriber: SessionSubscriber): () => void;
  /** Release every resource; the Session answers nothing after this. */
  dispose(): void;
}
