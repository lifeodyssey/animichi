/**
 * The screenshot upload lane of the edge adapter: the byte ceilings, base64
 * encoding, the byte-budgeted batching that mirrors the edge's per-request
 * JSON budget, and the merge of per-batch recognition answers. Zero network
 * knowledge — everything here is pure over Blobs and payload records.
 */

import { MAX_ITINERARY_POINTS, type RecognizedPoint } from "@animichi/contract";
import type { ScreenshotRecognitionResult } from "../ports";

const BASE64_CHUNK_BYTES = 0x2000;

export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
const MAX_SCREENSHOT_DATA_CHARS = Math.ceil(MAX_SCREENSHOT_BYTES / 3) * 4;
/** Mirrors the edge's V2_MAX_SCREENSHOT_BODY_BYTES per-request JSON budget. */
export const MAX_RECOGNIZE_REQUEST_BYTES = MAX_SCREENSHOT_DATA_CHARS + 128 * 1024;
export const RECOGNIZE_ENVELOPE_BYTES = new TextEncoder().encode(JSON.stringify({ screenshots: [] })).byteLength;

/** Raised before upload when a screenshot exceeds the documented 5 MiB ceiling. */
export class ScreenshotTooLargeError extends Error {
  readonly byteLength: number;
  readonly maxBytes: number;

  constructor(byteLength: number) {
    super(`Screenshot is ${String(byteLength)} bytes; the maximum is ${String(MAX_SCREENSHOT_BYTES)}`);
    this.name = "ScreenshotTooLargeError";
    this.byteLength = byteLength;
    this.maxBytes = MAX_SCREENSHOT_BYTES;
  }
}

export interface ScreenshotPayload {
  readonly mediaType: string;
  readonly byteLength: number;
  readonly dataBase64: string;
}

export const UNRECOGNIZED_CLARIFICATION = "I could not identify a Point in that screenshot. Which Bangumi or scene is it?";

export async function screenshotPayloads(images: readonly Blob[]): Promise<readonly ScreenshotPayload[]> {
  return await Promise.all(images.slice(0, MAX_ITINERARY_POINTS).map(toScreenshotPayload));
}

export interface BatchState {
  readonly batches: ScreenshotPayload[][];
  current: ScreenshotPayload[];
  bytes: number;
}

export function batchScreenshotPayloads(payloads: readonly ScreenshotPayload[]): ScreenshotPayload[][] {
  const encoder = new TextEncoder();
  const state: BatchState = { batches: [], current: [], bytes: RECOGNIZE_ENVELOPE_BYTES };
  for (const payload of payloads) pushPayload(state, encoder, payload);
  if (state.current.length > 0) state.batches.push(state.current);
  return state.batches;
}

function pushPayload(state: BatchState, encoder: TextEncoder, payload: ScreenshotPayload): void {
  const itemBytes = encoder.encode(JSON.stringify(payload)).byteLength;
  const separator = state.current.length === 0 ? 0 : 1;
  if (state.current.length > 0 && state.bytes + separator + itemBytes > MAX_RECOGNIZE_REQUEST_BYTES) closeBatch(state);
  state.bytes += (state.current.length === 0 ? 0 : 1) + itemBytes;
  state.current.push(payload);
}

function closeBatch(state: BatchState): void {
  state.batches.push(state.current);
  state.current = [];
  state.bytes = RECOGNIZE_ENVELOPE_BYTES;
}

export function mergedRecognition(
  candidates: readonly RecognizedPoint[], clarification: string | undefined,
): ScreenshotRecognitionResult {
  const kept = candidates.slice(0, MAX_ITINERARY_POINTS);
  const merged = kept.length > 0 ? undefined : clarification ?? UNRECOGNIZED_CLARIFICATION;
  return { candidates: kept, clarification: merged };
}

async function toScreenshotPayload(image: Blob): Promise<ScreenshotPayload> {
  if (image.size > MAX_SCREENSHOT_BYTES) throw new ScreenshotTooLargeError(image.size);
  const bytes = new Uint8Array(await image.arrayBuffer());
  const mediaType = image.type === "" ? "application/octet-stream" : image.type;
  return { mediaType, byteLength: bytes.byteLength, dataBase64: encodeBase64(bytes) };
}

function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES)));
  }
  return btoa(parts.join(""));
}
