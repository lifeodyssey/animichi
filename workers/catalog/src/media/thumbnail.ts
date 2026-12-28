import type { AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { validRaster, rasterType } from "./raster";
import type { Photo } from "./image-response";

const MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024;
const INITIAL_BUFFER_BYTES = 16 * 1024;

interface Source {
  body: ReadableStream<Uint8Array> | null;
  type: string | undefined | null;
  length: number | null;
}

export async function thumbnail(source: Source, plan: AnitabiImagePlan, signal: AbortSignal): Promise<Photo | null> {
  const contentType = rasterType(source.type);
  if (!contentType || !source.body || !allowedLength(source.length)) {
    await cancelBody(source.body);
    return null;
  }
  const body = await boundedBytes(source.body, MAX_THUMBNAIL_BYTES, signal);
  if (source.length !== null && body.byteLength !== source.length) return null;
  return validRaster(new DataView(body), contentType, plan) ? { body, contentType } : null;
}

function allowedLength(length: number | null): boolean {
  return length === null || (Number.isSafeInteger(length) && length > 0 && length <= MAX_THUMBNAIL_BYTES);
}

export async function cancelBody(body: { cancel(): Promise<unknown> } | null): Promise<void> {
  await body?.cancel().catch(() => undefined);
}

// R2 get has no signal parameter. Stop waiting at the deadline and release
// any late body without starting another read or touching the request's DB.
type WithBody = { body: ReadableStream<Uint8Array> | null } | null;

export function receive<T extends WithBody>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => { reject(new Error("media deadline")); };
    signal.addEventListener("abort", abort, { once: true });
    void pending.then((answer) => timely(answer, signal))
      .finally(() => { signal.removeEventListener("abort", abort); })
      .then(resolve, reject);
  });
}

function timely<T extends WithBody>(answer: T, signal: AbortSignal): T {
  if (signal.aborted) void cancelBody(answer?.body ?? null);
  signal.throwIfAborted();
  return answer;
}

// A geometric buffer bounds memory even when a stream yields millions of tiny
// chunks. No response header controls the allocation or relaxes the byte cap.
class BodyBuffer {
  private bytes: Uint8Array<ArrayBuffer>;
  private used = 0;

  constructor(private readonly limit: number) {
    this.bytes = new Uint8Array(Math.min(limit, INITIAL_BUFFER_BYTES));
  }

  append(chunk: Uint8Array): void {
    const end = this.used + chunk.byteLength;
    if (end > this.limit) throw new RangeError("media body exceeds byte limit");
    if (end > this.bytes.length) this.grow(end);
    this.bytes.set(chunk, this.used);
    this.used = end;
  }

  private grow(end: number): void {
    const size = Math.min(this.limit, Math.max(end, this.bytes.length * 2));
    const next = new Uint8Array(size);
    next.set(this.bytes);
    this.bytes = next;
  }

  finish(): ArrayBuffer {
    return this.bytes.buffer.slice(0, this.used);
  }
}

// R2 streams do not take a signal. Cancelling the locked reader also unblocks
// a read that has stopped making progress, including on a client disconnect.
export async function boundedBytes(body: ReadableStream<Uint8Array>, limit: number, signal: AbortSignal) {
  if (signal.aborted) await cancelBody(body);
  signal.throwIfAborted();
  const reader = body.getReader();
  const abort = () => { void cancelBody(reader); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await readBody(reader, limit, signal);
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}

async function readBody(reader: ReadableStreamDefaultReader<Uint8Array>, limit: number, signal: AbortSignal) {
  try {
    return await drain(reader, new BodyBuffer(limit), signal);
  } catch (error) {
    if (!signal.aborted) await cancelBody(reader);
    throw error;
  }
}

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>, buffer: BodyBuffer, signal: AbortSignal) {
  signal.throwIfAborted();
  let chunk = await reader.read();
  while (!chunk.done) {
    signal.throwIfAborted();
    buffer.append(chunk.value);
    chunk = await reader.read();
  }
  signal.throwIfAborted();
  return buffer.finish();
}
