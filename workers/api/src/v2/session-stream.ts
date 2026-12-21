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
import { buildScreenshotRecognitionPart, screenshotImagesOf, screenshotCountOf } from "./screenshot.ts";
import { EMPTY_SCREENSHOT_RECOGNIZER, type V2ScreenshotRecognizer } from "./screenshot-recognizer.ts";
import { InvalidInputError } from "./plan-error.ts";

export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const MAX_SCREENSHOT_DATA_CHARS = Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4;

/** Request ceiling for a turn carrying one maximum-size screenshot. */
export const V2_MAX_SCREENSHOT_BODY_BYTES = MAX_SCREENSHOT_DATA_CHARS + 128 * 1024;

/** One bounded screenshot payload carried by the recognition stream turn. */
export const V2ScreenshotImageSchema = z.object({
  mediaType: z.string().min(1).max(64),
  byteLength: z.number().int().nonnegative().max(MAX_SCREENSHOT_BYTES),
  dataBase64: z.string().max(MAX_SCREENSHOT_DATA_CHARS),
}).strict();

/** Screenshot metadata/candidates a POST stream may carry for recognition. */
export const V2ScreenshotInputSchema = z.object({
  screenshotCount: z.number().int().min(1).max(MAX_ITINERARY_POINTS).optional(),
  screenshots: z.array(V2ScreenshotImageSchema).min(1).max(MAX_ITINERARY_POINTS).optional(),
  candidates: z.array(RecognizedPointSchema).max(MAX_ITINERARY_POINTS).optional(),
}).strict().superRefine(refineScreenshotInput);
type V2ScreenshotInput = z.infer<typeof V2ScreenshotInputSchema>;

function refineScreenshotInput(input: V2ScreenshotInput, ctx: z.RefinementCtx): void {
  if (input.screenshotCount === undefined && input.screenshots === undefined) {
    ctx.addIssue({ code: "custom", path: ["screenshots"], message: "screenshots or screenshotCount is required" });
  }
  if (input.screenshotCount !== undefined && input.screenshots !== undefined && input.screenshotCount !== input.screenshots.length) {
    ctx.addIssue({ code: "custom", path: ["screenshotCount"], message: "screenshotCount must match screenshots length" });
  }
}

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
  recognizer: V2ScreenshotRecognizer = EMPTY_SCREENSHOT_RECOGNIZER,
): Promise<SessionStreamPartV2[]> {
  const parts: SessionStreamPartV2[] = [];
  if (body.screenshots !== undefined) await pushRecognition(parts, body.screenshots, recognizer);
  const draft = body.request === undefined ? undefined : await pushPlan(parts, body.request, plan);
  if (body.microBlocks !== undefined) pushMicroBlocks(parts, body.microBlocks);
  else if (draft !== undefined) pushDefaultMicroBlock(parts, draft);
  if (body.error !== undefined) parts.push(SessionErrorPartSchema.parse({ type: "session_error", ...body.error }));
  if (parts.length === 0) parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "planning" }));
  return parts.map((part) => SessionStreamPartV2Schema.parse(part));
}

async function pushRecognition(
  parts: SessionStreamPartV2[],
  input: V2ScreenshotInput,
  recognizer: V2ScreenshotRecognizer,
): Promise<void> {
  parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "recognizing" }));
  const count = screenshotCountOf(input);
  const candidates = input.candidates ?? await recognizer.recognize(screenshotImagesOf(input, count));
  parts.push(buildScreenshotRecognitionPart(count, candidates));
}

async function pushPlan(
  parts: SessionStreamPartV2[],
  request: NonNullable<V2StreamBody["request"]>,
  plan: (request: NonNullable<V2StreamBody["request"]>) => Promise<ItineraryDraftPart>,
): Promise<ItineraryDraftPart | undefined> {
  parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "planning" }));
  const outcome = await planOrError(plan, request);
  if (outcome.kind === "invalid_input") {
    parts.push(invalidInputPart());
    return undefined;
  }
  if (outcome.kind === "failed") {
    parts.push(planningFailedPart());
    return undefined;
  }
  return acceptPlannedDraft(parts, outcome.draft);
}

function acceptPlannedDraft(parts: SessionStreamPartV2[], draft: ItineraryDraftPart): ItineraryDraftPart | undefined {
  const checked = ItineraryDraftPartSchema.safeParse(draft);
  if (!checked.success) {
    parts.push(planningFailedPart());
    return undefined;
  }
  parts.push(SessionStreamPartV2Schema.parse({ type: "fox_stage", stage: "curating" }));
  parts.push(checked.data);
  return checked.data;
}

type PlanOutcome =
  | { readonly kind: "draft"; readonly draft: ItineraryDraftPart }
  | { readonly kind: "invalid_input" }
  | { readonly kind: "failed" };

async function planOrError(
  plan: (request: NonNullable<V2StreamBody["request"]>) => Promise<ItineraryDraftPart>,
  request: NonNullable<V2StreamBody["request"]>,
): Promise<PlanOutcome> {
  try {
    return { kind: "draft", draft: await plan(request) };
  } catch (error: unknown) {
    if (error instanceof InvalidInputError) return { kind: "invalid_input" };
    return { kind: "failed" };
  }
}

function pushDefaultMicroBlock(parts: SessionStreamPartV2[], draft: ItineraryDraftPart): void {
  const block = { kind: "TransitWalkStrip" as const, transitMinutes: draft.duration.transitMinutes, walkMinutes: draft.duration.walkMinutes };
  parts.push(MicroBlockPartSchema.parse({ type: "micro_block", block }));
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

/** A non-retryable refusal when none of the requested Point ids are known. */
export function invalidInputPart(): SessionStreamPartV2 {
  return SessionErrorPartSchema.parse({
    type: "session_error",
    code: "invalid_input",
    message: "No known Points matched the request.",
    retryable: false,
  });
}
