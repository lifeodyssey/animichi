import { z } from "zod";
import { launchAttemptRunId } from "../ingest/launch-works";
import { LAUNCH_ACTOR, LAUNCH_WORKFLOW_RUN } from "../settlement/launch-slot-event";
import { isCalendarDate, isUtcTimestamp } from "./snapshot-fields";

const BODY_LIMIT_BYTES = 4096;
const requestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  utcDay: z.string().refine(isCalendarDate),
  slot: z.enum(["a", "b", "c"]),
  expectedAttempt: z.int().positive(),
  reason: z.string().min(1).max(280).regex(/^[\x20-\x7e\x80-\uFFFF]+$/),
  requestedBy: z.string().regex(LAUNCH_ACTOR),
  requestedAt: z.string().refine(isUtcTimestamp),
  workflowRunId: z.string().regex(LAUNCH_WORKFLOW_RUN).optional(),
  idempotencyKey: z.string(),
});

type LaunchRequest = z.infer<typeof requestSchema>;

function parseRequest(bytes: Uint8Array): LaunchRequest | 422 {
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  const parsed = requestSchema.safeParse(JSON.parse(text));
  if (!parsed.success) return 422;
  const { utcDay, slot, expectedAttempt, idempotencyKey } = parsed.data;
  return idempotencyKey === launchAttemptRunId(utcDay, slot, expectedAttempt) ? parsed.data : 422;
}

async function readBody(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<LaunchRequest | 413 | 422> {
  const bytes = new Uint8Array(BODY_LIMIT_BYTES);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parseRequest(bytes.subarray(0, offset));
    if (offset + value.byteLength > BODY_LIMIT_BYTES) return tooLarge(reader);
    bytes.set(value, offset);
    offset += value.byteLength;
  }
}

function tooLarge(reader?: ReadableStreamDefaultReader<Uint8Array>): 413 {
  void reader?.cancel().catch(() => undefined);
  return 413;
}

export async function readLaunchRequest(request: Request): Promise<LaunchRequest | 413 | 415 | 422> {
  const mediaType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") return 415;
  const stream: ReadableStream<Uint8Array> | null = request.body;
  const reader = stream?.getReader();
  if (Number(request.headers.get("content-length")) > BODY_LIMIT_BYTES) return tooLarge(reader);
  if (!reader) return 422;
  try { return await readBody(reader); }
  catch { return 422; }
  finally { reader.releaseLock(); }
}
