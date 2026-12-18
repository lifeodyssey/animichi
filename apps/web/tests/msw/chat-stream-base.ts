import { readFileSync } from "node:fs";
import { join } from "node:path";
import { http } from "msw";
import type { HttpHandler } from "msw";
import { sseResponse } from "./chat-sse";
import { TEST_ORIGIN } from "./fixtures";

export const CHAT_URL = `${TEST_ORIGIN}/v1/chat`;
export const HEALTHZ_URL = `${TEST_ORIGIN}/healthz`;

/** Every recording ends with one final full envelope frame. */
export const FINAL_FRAME_MARKER = 'data: {"type":"data-response"';

/** Offset of the final-frame marker; `last` picks the final occurrence. */
export function finalFrameOffset(recorded: string, last = false): number {
  return last ? recorded.lastIndexOf(FINAL_FRAME_MARKER) : recorded.indexOf(FINAL_FRAME_MARKER);
}

/** The recording up to (excluding) its first final data-response frame. */
export function recordingHead(name: ChatStreamFixture): string {
  const recorded = chatStreamFixture(name);
  return recorded.slice(0, finalFrameOffset(recorded));
}

/** Vitest runs with cwd = apps/web; the recordings live in the contract package. */
const FIXTURE_DIR = join(process.cwd(), "..", "..", "packages", "contract", "fixtures", "chat-stream");

export type ChatStreamFixture = "search" | "clarify" | "error";

export function chatStreamFixture(name: ChatStreamFixture): string {
  return readFileSync(join(FIXTURE_DIR, `${name}.sse`), "utf8");
}

export interface ChatStreamOptions {
  /** Patch the recorded final frame's `session_id` (the recordings carry their own). */
  readonly sessionId?: string;
  /** Patch the recorded final frame's Session offer (TURN-4 #955). */
  readonly sessionOffer?: { readonly revision?: number; readonly digest?: string };
  /** Observe each request hitting the chat endpoint (headers assertions). */
  readonly spy?: (request: Request) => void;
  /** Corrupt the recorded final frame (type-invalid `success`) to probe schema guards. */
  readonly malformedFinal?: boolean;
  /** Serve this handler for a single request only (msw one-time handler). */
  readonly once?: boolean;
}

/** Map the recorded final envelope's `data`; any other line passes through. */
export function mapFinalFrameData(line: string, apply: (data: Record<string, unknown>) => Record<string, unknown>): string {
  if (!line.startsWith(FINAL_FRAME_MARKER)) return line;
  const frame = JSON.parse(line.slice("data: ".length)) as { data: Record<string, unknown> };
  if (!("success" in frame.data)) return line;
  frame.data = apply(frame.data);
  return `data: ${JSON.stringify(frame)}`;
}

function patchSessionIdLine(line: string, sessionId: string): string {
  return mapFinalFrameData(line, (data) => ({ ...data, session_id: sessionId }));
}

function patchOfferLine(line: string, offer: NonNullable<ChatStreamOptions["sessionOffer"]>): string {
  return mapFinalFrameData(line, (data) => ({
    ...data,
    ...(offer.revision === undefined ? {} : { revision: offer.revision }),
    ...(offer.digest === undefined ? {} : { session_digest: offer.digest }),
  }));
}

export function patchSessionId(text: string, sessionId?: string, offer?: ChatStreamOptions["sessionOffer"]): string {
  if (!sessionId && !offer) return text;
  return text
    .split("\n")
    .map((line) => (sessionId ? patchSessionIdLine(line, sessionId) : line))
    .map((line) => (offer ? patchOfferLine(line, offer) : line))
    .join("\n");
}

function corruptFinalFrame(text: string, malformed?: boolean): string {
  if (!malformed) return text;
  return text.replace('"success":true', '"success":"yep"');
}

export function streamText(name: ChatStreamFixture, options: ChatStreamOptions): string {
  return corruptFinalFrame(
    patchSessionId(chatStreamFixture(name), options.sessionId, options.sessionOffer),
    options.malformedFinal,
  );
}

/** The operation a POSTed turn opens. The recordings predate the native
 * tier's `x-operation-id`/`start.messageId` identity, so the harness derives
 * it exactly the way the production edge makes it stable: one operation per
 * turn idempotency key, so a resent turn lands in the SAME operation. */
function turnOperationId(request: Request): string {
  return `op-${request.headers.get("x-turn-id") ?? "anonymous"}`;
}

/** Stamp the stream's opening frame with the operation id, matching the
 * production `start` frame whose `messageId` IS the operation id. */
function stampStreamIdentity(body: string, operationId: string): string {
  return body.replace('data: {"type":"start"}', `data: {"type":"start","messageId":"${operationId}"}`);
}

/** The session the response answers under: the edge echoes the client's own
 * id when the offer names one (a minted conversation keeps its identity) and
 * assigns one only when the client sent none. */
function responseSessionId(request: Request, body: string): string {
  return request.headers.get("x-session-id") ?? /"session_id":"([^"]+)"/.exec(body)?.[1] ?? "s-fixture";
}

/** A chat POST that observes the request, then streams a prebuilt SSE body
 * under the operation identity the native edge stamps on its own responses.
 * The final frame's `session_id` echoes the same conversation the header
 * names — the host never disagrees with itself across body and headers. */
export function chatStreamPost(body: string, options: ChatStreamOptions = {}): HttpHandler {
  return http.post(
    CHAT_URL,
    ({ request }) => {
      options.spy?.(request);
      const operationId = turnOperationId(request);
      const sessionId = responseSessionId(request, body);
      const headers = { "x-operation-id": operationId, "x-session-id": sessionId };
      return sseResponse(stampStreamIdentity(patchSessionId(body, sessionId), operationId), { extraHeaders: headers });
    },
    { once: options.once === true },
  );
}
