/**
 * The SSE decoding lane of the edge adapter: frame splitting over a chunked
 * byte stream, CRLF normalization, contract validation per frame. Zero
 * network knowledge — everything here is pure over one ReadableStream, so
 * the grammar is provable without a single fetch.
 */

import { SessionStreamPartV2Schema, type SessionStreamPartV2 } from "@animichi/contract";

export async function* sseParts(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<SessionStreamPartV2> {
  for await (const frame of sseFrames(body, signal)) {
    const part = parseSsePart(frame);
    if (part !== undefined) yield part;
  }
}

export async function* sseFrames(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<string> {
  const decoder = new SseDecoder(body);
  for (let frame = await decoder.next(); frame !== undefined; frame = await decoder.next()) {
    if (signal.aborted) return;
    yield frame;
  }
}

class SseDecoder {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private readonly frames: string[] = [];
  private buffer = "";
  private finished = false;

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  async next(): Promise<string | undefined> {
    for (;;) {
      const pending = this.frames.shift();
      if (pending !== undefined) return pending;
      if (this.finished) return undefined;
      await this.readChunk();
    }
  }

  private async readChunk(): Promise<void> {
    const chunk = await nextChunk(this.reader);
    if (chunk === undefined) {
      this.finishDecoding();
      return;
    }
    this.pushDecoded(this.decoder.decode(chunk, { stream: true }));
  }

  private pushDecoded(text: string): void {
    const split = splitFrames(this.buffer + text);
    this.buffer = split.rest;
    this.frames.push(...split.frames);
  }

  private finishDecoding(): void {
    this.finished = true;
    this.pushDecoded(this.decoder.decode());
    const trailing = this.buffer.trim();
    this.buffer = "";
    if (trailing !== "") this.frames.push(trailing);
  }
}

async function nextChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<Uint8Array | undefined> {
  try {
    const chunk = await reader.read();
    return chunk.done ? undefined : chunk.value;
  } catch {
    return undefined;
  }
}

function splitFrames(text: string): { readonly frames: string[]; readonly rest: string } {
  const pieces = text.replace(/\r\n/g, "\n").split("\n\n");
  const rest = pieces.pop() ?? "";
  return { frames: pieces, rest };
}

function parseSsePart(frame: string): SessionStreamPartV2 | undefined {
  const payload = ssePayload(frame);
  if (payload === undefined) return undefined;
  try {
    const parsed = SessionStreamPartV2Schema.safeParse(JSON.parse(payload));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function ssePayload(frame: string): string | undefined {
  const payload = frame.split("\n").filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart()).join("\n");
  return payload === "" ? undefined : payload;
}
