/**
 * v2 Session stream wire builders. Every emitted part is parsed by the
 * contract's strict v2 discriminated union before it reaches the transport;
 * a caller cannot hand the host a half-formed or contradictory part.
 */

import { z } from "zod";
import {
  GuestItineraryRequestSchema,
  MAX_ITINERARY_POINTS,
  MicroBlockPartSchema,
  MicroBlockSchema,
  RecognizedPointSchema,
  SessionErrorPartSchema,
  SessionStreamErrorCodeSchema,
  SessionStreamPartV2Schema,
  ItineraryDraftPartSchema,
  type ItineraryDraftPart,
  type SessionStreamPartV2,
} from "@animichi/contract";
import { buildScreenshotRecognitionPart } from "./screenshot.ts";

/** Screenshot metadata/candidates a POST stream may carry for recognition. */
export const V2ScreenshotInputSchema = z.object({
  screenshotCount: z.number().int().min(1).max(MAX_ITINERARY_POINTS),
  candidates: z.array(RecognizedPointSchema).max(MAX_ITINERARY_POINTS).optional(),
}).strict();

/** Optional terminal error a caller may ask the stream to emit. */
export const V2SessionErrorInputSchema = z.object({
  code: SessionStreamErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
}).strict();

/** POST body of a v2 Session stream turn. */
export const V2StreamBodySchema = z.object({
  request: GuestItineraryRequestSchema.optional(),
  screenshots: V2ScreenshotInputSchema.optional(),
  microBlocks: z.array(MicroBlockSchema).max(MAX_ITINERARY_POINTS).optional(),
  error: V2SessionErrorInputSchema.optional(),
}).strict();
export type V2StreamBody = z.infer<typeof V2StreamBodySchema>;

/** Build the ordered, contract-validated parts of one v2 Session stream. */
export async function buildStreamParts(
  body: V2StreamBody,
  plan: (request: NonNullable<V2StreamBody["request"]>) => Promise<ItineraryDraftPart>,
): Promise<SessionStreamPartV2[]> {
  const parts: SessionStreamPartV2[] = [];
  if (body.screenshots !== undefined) pushRecognition(parts, body.screenshots);
  if (body.request !== undefined) await pushPlan(parts, body.request, plan);
  if (body.microBlocks !== undefined) pushMicroBlocks(parts, body.microBlocks);
  if (body.error !== undefined) parts.push(SessionErrorPartSchema.parse({ type: "session_error", ...body.error }));
  if (parts.length === 0) parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "planning" }));
  return parts.map((part) => SessionStreamPartV2Schema.parse(part));
}

function pushRecognition(parts: SessionStreamPartV2[], input: z.infer<typeof V2ScreenshotInputSchema>): void {
  parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "recognizing" }));
  parts.push(buildScreenshotRecognitionPart(input.screenshotCount, input.candidates ?? []));
}

async function pushPlan(
  parts: SessionStreamPartV2[],
  request: NonNullable<V2StreamBody["request"]>,
  plan: (request: NonNullable<V2StreamBody["request"]>) => Promise<ItineraryDraftPart>,
): Promise<void> {
  parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "planning" }));
  const draft = await planOrError(plan, request);
  if (draft === undefined) {
    parts.push(planningFailedPart());
    return;
  }
  const checked = ItineraryDraftPartSchema.safeParse(draft);
  if (!checked.success) {
    parts.push(planningFailedPart());
    return;
  }
  parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "curating" }));
  parts.push(checked.data);
}

async function planOrError(
  plan: (request: NonNullable<V2StreamBody["request"]>) => Promise<ItineraryDraftPart>,
  request: NonNullable<V2StreamBody["request"]>,
): Promise<ItineraryDraftPart | undefined> {
  try {
    return await plan(request);
  } catch {
    return undefined;
  }
}

function pushMicroBlocks(parts: SessionStreamPartV2[], blocks: readonly z.infer<typeof MicroBlockSchema>[]): void {
  for (const block of blocks) parts.push(MicroBlockPartSchema.parse({ type: "micro_block", block }));
}

/** One SSE frame per part, in order. */
export function encodeSse(parts: readonly SessionStreamPartV2[]): string {
  return parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");
}

/** The SSE response the v2 stream route answers. */
export function sseResponse(parts: readonly SessionStreamPartV2[]): Response {
  return new Response(encodeSse(parts), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" },
  });
}

/** A plan-failure part appended when catalog planning cannot answer. */
export function planningFailedPart(): SessionStreamPartV2 {
  return SessionErrorPartSchema.parse({
    type: "session_error",
    code: "planning_failed",
    message: "Itinerary planning is unavailable right now.",
    retryable: true,
  });
}
