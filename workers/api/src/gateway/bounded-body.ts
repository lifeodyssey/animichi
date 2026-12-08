/**
 * A request body read with a byte ceiling: the refusal comes before the whole
 * body is held, whether the caller declared its length or streamed past it.
 * `declaredBodyTooLarge` is the cheap first look at `Content-Length`; the read
 * itself counts bytes as they arrive and cancels the stream at the ceiling.
 */

export type BodyProbe = { kind: "ok"; bytes: Uint8Array } | { kind: "too_large" };
interface BodyReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(): Promise<void>;
  releaseLock(): void;
}
type BodyStep = BodyProbe | { kind: "continue"; length: number };

export function declaredBodyTooLarge(request: Request, maxBytes: number): boolean {
  const length = request.headers.get("content-length");
  return length !== null && /^\d+$/.test(length) && Number(length) > maxBytes;
}

function joinBodyChunks(chunks: Uint8Array[], length: number): Uint8Array {
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function cancelBody(reader: BodyReader): Promise<BodyStep> {
  await reader.cancel();
  return { kind: "too_large" };
}

async function readBodyChunk(reader: BodyReader, chunks: Uint8Array[], length: number, maxBytes: number): Promise<BodyStep> {
  const { done, value } = await reader.read();
  if (done) return { kind: "ok", bytes: joinBodyChunks(chunks, length) };
  if (!value) return { kind: "continue", length };
  const nextLength = length + value.byteLength;
  if (nextLength > maxBytes) return cancelBody(reader);
  chunks.push(value);
  return { kind: "continue", length: nextLength };
}

async function collectBody(reader: BodyReader, maxBytes: number): Promise<BodyProbe> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const step = await readBodyChunk(reader, chunks, length, maxBytes);
    if (step.kind !== "continue") return step;
    length = step.length;
  }
}

/** The body's bytes, or `too_large` once it passes `maxBytes`. */
export async function readBoundedBody(request: Request, maxBytes: number): Promise<BodyProbe> {
  if (!request.body) return { kind: "ok", bytes: new Uint8Array() };
  const reader: BodyReader = request.body.getReader();
  try {
    return await collectBody(reader, maxBytes);
  } finally {
    reader.releaseLock();
  }
}
