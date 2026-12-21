/**
 * v2 Session stream contract — the clean discriminated union of every part
 * the host may emit on an itinerary Session stream. Unlike the v1 data
 * parts (a `.partial()` envelope union kept for live callers until Wave 3),
 * every arm here is a strict, fully-formed shape: a part either validates
 * whole or it is rejected at the boundary, never silently narrowed.
 */

import { z } from "zod";
import { Point } from "../models.js";
import { CURATED_STOP_LIMIT, MAX_ITINERARY_POINTS } from "./constants.js";
import {
  CoLocatedStopGroupSchema,
  DurationSplitSchema,
} from "./itinerary.js";
import { MicroBlockSchema } from "./micro-blocks.js";

/** The v2 error codes a Session stream may close with. */
export const SessionStreamErrorCodeSchema = z.enum([
  "invalid_input",
  "rate_limited",
  "session_expired",
  "upstream_unavailable",
  "planning_failed",
  "internal",
]);
export type SessionStreamErrorCode = z.infer<typeof SessionStreamErrorCodeSchema>;

/** The fox agent's coarse stage, mirrored into the stream for the UI. */
export const FoxStagePartSchema = z
  .object({
    type: z.literal("fox_stage"),
    stage: z.enum(["recognizing", "planning", "curating"]),
  })
  .strict();

/** One recognized candidate Point out of an uploaded screenshot. */
export const RecognizedPointSchema = z
  .object({
    point: Point,
    confidence: z.number().min(0).max(1),
  })
  .strict();

/**
 * Screenshot recognition: bounded metadata plus the candidate Points the
 * recognition pass believes the screenshot shows. When nothing solid comes
 * out, `clarification` carries the fallback question instead of guesses.
 */
export const ScreenshotRecognitionPartSchema = z
  .object({
    type: z.literal("screenshot_recognition"),
    metadata: z.object({
      screenshotCount: z.number().int().min(1).max(MAX_ITINERARY_POINTS),
      recognizedCount: z.number().int().nonnegative().max(MAX_ITINERARY_POINTS),
    }).strict(),
    candidates: z.array(RecognizedPointSchema).max(MAX_ITINERARY_POINTS),
    clarification: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((part, ctx) => {
    refineRecognitionCount(part.metadata, ctx);
    refineCandidateCount(part.metadata, part.candidates, ctx);
  });

/** Recognition cannot find more Points than the screenshots it read: a count
 * beyond the input is not a recognition result, it is a broken upstream. */
function refineRecognitionCount(metadata: { screenshotCount: number; recognizedCount: number }, ctx: z.RefinementCtx): void {
  if (metadata.recognizedCount > metadata.screenshotCount) {
    ctx.addIssue({ code: "custom", path: ["metadata", "recognizedCount"], message: "recognizedCount must not exceed screenshotCount" });
  }
}

/** The candidates ARE the recognition: more candidates than the recognized
 * count, or a positive count with nothing to show for it, means the metadata
 * and the payload contradict each other, and the part is not a recognition
 * result at all. */
function refineCandidateCount(metadata: { recognizedCount: number }, candidates: readonly unknown[], ctx: z.RefinementCtx): void {
  if (candidates.length > metadata.recognizedCount || (metadata.recognizedCount > 0 && candidates.length === 0)) {
    ctx.addIssue({ code: "custom", path: ["candidates"], message: "candidates must not outnumber recognizedCount, and a positive recognizedCount must carry candidates" });
  }
}

/** One curated stop: its colocated group plus the duration split around it. */
export const CuratedStopSchema = z
  .object({
    group: CoLocatedStopGroupSchema,
    duration: DurationSplitSchema,
  })
  .strict();

/**
 * The curated itinerary draft: at most CURATED_STOP_LIMIT anchors on Stage,
 * the transit/walk/dwell split, and the total Point count over the whole
 * Itinerary, bounded by MAX_ITINERARY_POINTS.
 */
export const ItineraryDraftPartSchema = z
  .object({
    type: z.literal("itinerary_draft"),
    draftId: z.string().min(1),
    stops: z.array(CuratedStopSchema).max(CURATED_STOP_LIMIT),
    duration: DurationSplitSchema,
    totalPointCount: z.number().int().min(1).max(MAX_ITINERARY_POINTS),
  })
  .strict();

/** A micro-block the stream carries inline. */
export const MicroBlockPartSchema = z
  .object({
    type: z.literal("micro_block"),
    block: MicroBlockSchema,
  })
  .strict();

/** One assistant reply on the stream: a whole message identified by its id,
 * so streaming updates re-emit the same id with the accumulated text and the
 * host replaces the bubble in place rather than appending fragments. */
export const AssistantMessagePartSchema = z
  .object({
    type: z.literal("assistant_message"),
    messageId: z.string().min(1),
    text: z.string().min(1),
  })
  .strict();

/** A terminal Session error, with its registered v2 code. */
export const SessionErrorPartSchema = z
  .object({
    type: z.literal("session_error"),
    code: SessionStreamErrorCodeSchema,
    message: z.string().min(1),
    retryable: z.boolean(),
  })
  .strict();

export const SessionStreamPartV2Schema = z.discriminatedUnion("type", [
  FoxStagePartSchema,
  ScreenshotRecognitionPartSchema,
  ItineraryDraftPartSchema,
  MicroBlockPartSchema,
  AssistantMessagePartSchema,
  SessionErrorPartSchema,
]);

export type FoxStagePart = z.infer<typeof FoxStagePartSchema>;
export type RecognizedPoint = z.infer<typeof RecognizedPointSchema>;
export type ScreenshotRecognitionPart = z.infer<typeof ScreenshotRecognitionPartSchema>;
export type CuratedStop = z.infer<typeof CuratedStopSchema>;
export type ItineraryDraftPart = z.infer<typeof ItineraryDraftPartSchema>;
export type MicroBlockPart = z.infer<typeof MicroBlockPartSchema>;
export type AssistantMessagePart = z.infer<typeof AssistantMessagePartSchema>;
export type SessionErrorPart = z.infer<typeof SessionErrorPartSchema>;
export type SessionStreamPartV2 = z.infer<typeof SessionStreamPartV2Schema>;
