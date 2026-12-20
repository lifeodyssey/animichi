/**
 * v2 Itinerary schemas — the bounded wire shapes of the guest planning
 * Session: the plan request, colocated stop groups, duration splits, stop
 * swaps, and the offline check-in outbox. ADR-0002 vocabulary throughout:
 * Point, Bangumi, Itinerary, SavedRoute, Session.
 */

import { z } from "zod";
import { LatLng, Pacing, Point } from "../models.js";
import {
  MAX_CHECK_IN_NOTE_CHARS,
  MAX_ITINERARY_POINTS,
  MAX_ORIGIN_LABEL_CHARS,
  MAX_SWAP_CANDIDATES,
} from "./constants.js";

/** The longest point id the guest planner accepts, mirroring the v1 door. */
export const MAX_POINT_ID_CHARS = 128;

/** A guest itinerary request: a bounded set of Point ids plus trip shape. */
export const GuestItineraryRequestSchema = z
  .object({
    pointIds: z.array(z.string().min(1).max(MAX_POINT_ID_CHARS)).min(1).max(MAX_ITINERARY_POINTS),
    origin: z.union([LatLng, z.string().min(1).max(MAX_ORIGIN_LABEL_CHARS)]).optional(),
    pacing: Pacing.optional(),
  })
  .strict();
export type GuestItineraryRequest = z.infer<typeof GuestItineraryRequestSchema>;

/**
 * One colocated stop group: Points within COLOCATION_RADIUS_METERS of the
 * anchor collapse into a single Stage stop. The anchor itself is one of the
 * members; swap candidates are the alternate Points the visitor may put in
 * the anchor's place, bounded by MAX_SWAP_CANDIDATES.
 */
export const CoLocatedStopGroupSchema = z
  .object({
    groupId: z.string().min(1),
    anchorPointId: z.string().min(1),
    points: z.array(Point).min(1).max(MAX_ITINERARY_POINTS),
    swapCandidates: z.array(Point).max(MAX_SWAP_CANDIDATES),
  })
  .strict()
  .superRefine((group, ctx) => {
    refineAnchorMembership(group, ctx);
  });

/** The anchor names the stop the group is currently anchored on, so an
 * anchor id no point carries makes the whole group unsatisfiable: nothing
 * the host renders could be the anchor. Swap candidates carry no further
 * cross-field invariant — which candidate may replace the anchor is the
 * host's runtime decision, not the wire shape's. */
function refineAnchorMembership(group: { anchorPointId: string; points: readonly { id: string }[] }, ctx: z.RefinementCtx): void {
  if (group.points.every((point) => point.id !== group.anchorPointId)) {
    ctx.addIssue({ code: "custom", path: ["anchorPointId"], message: "anchorPointId must name one of the group's points" });
  }
}
export type CoLocatedStopGroup = z.infer<typeof CoLocatedStopGroupSchema>;

/** How one leg or stop spends its time, in whole minutes per mode. */
export const DurationSplitSchema = z
  .object({
    transitMinutes: z.number().int().nonnegative(),
    walkMinutes: z.number().int().nonnegative(),
    dwellMinutes: z.number().int().nonnegative(),
  })
  .strict();
export type DurationSplit = z.infer<typeof DurationSplitSchema>;

/** A swap of one group stop's anchor for one of its swap candidates. */
export const SwapStopRequestSchema = z
  .object({
    sessionId: z.string().min(1),
    groupId: z.string().min(1),
    replacementPointId: z.string().min(1),
  })
  .strict();
export type SwapStopRequest = z.infer<typeof SwapStopRequestSchema>;

/** The host's answer to a swap: the accepted group or a typed refusal. */
export const SwapStopResponseSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("swapped"),
    group: CoLocatedStopGroupSchema,
    undoToken: z.string().min(1),
  }),
  z.object({
    outcome: z.literal("rejected"),
    reason: z.enum(["unknown_group", "not_a_candidate", "session_expired"]),
  }),
]);
export type SwapStopResponse = z.infer<typeof SwapStopResponseSchema>;

/**
 * One offline check-in the guest device recorded while disconnected. The
 * photo, if any, is uploaded separately; this entry carries only its facts.
 */
export const CheckInOutboxEntrySchema = z
  .object({
    entryId: z.string().min(1),
    pointId: z.string().min(1),
    checkedInAt: z.iso.datetime(),
    position: LatLng.optional(),
    photoKey: z.string().min(1).optional(),
    note: z.string().max(MAX_CHECK_IN_NOTE_CHARS).optional(),
  })
  .strict();
export type CheckInOutboxEntry = z.infer<typeof CheckInOutboxEntrySchema>;

/** The outbox sync batch: entries in the device order they were recorded. */
export const CheckInOutboxBatchRequestSchema = z
  .object({
    deviceId: z.string().min(1),
    entries: z.array(CheckInOutboxEntrySchema).min(1).max(MAX_ITINERARY_POINTS),
  })
  .strict();
export type CheckInOutboxBatchRequest = z.infer<typeof CheckInOutboxBatchRequestSchema>;
