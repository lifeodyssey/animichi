/**
 * Screenshot Point recognition shaping for the v2 Session stream. Pure: the
 * caller supplies the screenshot count and candidate Points; this module
 * enforces the contract's non-contradictory count invariants and adds the
 * clarification fallback when nothing was recognized.
 */

import {
  MAX_ITINERARY_POINTS,
  ScreenshotRecognitionPartSchema,
  type RecognizedPoint,
  type ScreenshotRecognitionPart,
} from "@animichi/contract";

/** Fallback question when recognition finds no solid Point candidate. */
export const UNRECOGNIZED_SCREENSHOT_CLARIFICATION =
  "I could not identify a Point in that screenshot. Which Bangumi or scene is it?";

/** Build a contract-valid recognition part; counts can never contradict. */
export function buildScreenshotRecognitionPart(
  screenshotCount: number,
  candidates: readonly RecognizedPoint[],
): ScreenshotRecognitionPart {
  assertScreenshotCount(screenshotCount);
  const recognizedCount = Math.min(candidates.length, screenshotCount, MAX_ITINERARY_POINTS);
  const kept = candidates.slice(0, recognizedCount);
  const clarification = recognizedCount === 0 ? UNRECOGNIZED_SCREENSHOT_CLARIFICATION : undefined;
  return ScreenshotRecognitionPartSchema.parse({
    type: "screenshot_recognition",
    metadata: { screenshotCount, recognizedCount },
    candidates: kept,
    ...(clarification === undefined ? {} : { clarification }),
  });
}

function assertScreenshotCount(screenshotCount: number): void {
  if (!Number.isInteger(screenshotCount) || screenshotCount < 1 || screenshotCount > MAX_ITINERARY_POINTS) {
    throw new RangeError(`screenshotCount must be an integer in 1..${String(MAX_ITINERARY_POINTS)}`);
  }
}
