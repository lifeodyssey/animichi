/** Shared agent-lane test harness: the scripted baseline edge, the SSE
 * encoding, and the deterministic microtask flush every lane test waits on. */

import type { SessionStreamPartV2 } from "@animichi/contract";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";

export type EdgeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export const SESSION = "11111111-1111-4111-8111-111111111111";

export function sseOf(chunks: readonly unknown[]): string {
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}

export function sseStream(chunks: readonly unknown[]): Response {
  return new Response(sseOf(chunks), { status: 200, headers: { "content-type": "text/event-stream" } });
}

export function pathOf(input: RequestInfo | URL): string {
  return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
}

export function expiredStream(): Response {
  return sseStream([{ type: "session_error", code: "session_expired", message: "expired", retryable: false }]);
}

export function draftChunks(): readonly unknown[] {
  const duration = { transitMinutes: 1, walkMinutes: 2, dwellMinutes: 3 };
  const point = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
  return [{
    type: "itinerary_draft", draftId: "d-1", duration, totalPointCount: 1,
    stops: [{ group: { groupId: "a", anchorPointId: "a", points: [point], swapCandidates: [] }, duration }],
  }];
}

export function agentGateway(fetchImpl: EdgeFetch, withHeaders = true) {
  return createEdgeHttpWorkbenchGateway({
    baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
    ...(withHeaders ? { chatHeaders: (offer) => ({ "x-session-id": offer.sessionId }) } : {}),
  });
}

function swapAnswer(): Response {
  const point = { id: "p-9", name: "Point Nine", bangumi_id: "b-1", screenshot_url: "p.jpg", latitude: 35, longitude: 135 };
  const group = { groupId: "g", anchorPointId: "p-9", points: [point], swapCandidates: [] };
  return Response.json({ outcome: "swapped", group, undoToken: "undo-1" });
}

export type BaselineOverrides = Partial<Record<"chat" | "messages" | "v2" | "swap", (init?: RequestInit) => Response>>;

function missingHistory(): Response {
  return Response.json({ error: {} }, { status: 404 });
}

function laneAnswer(override: ((init?: RequestInit) => Response) | undefined, init: RequestInit | undefined, fallback: () => Response): Response {
  return override?.(init) ?? fallback();
}

function baselineAnswer(overrides: BaselineOverrides, path: string, init?: RequestInit): Response {
  if (path.endsWith("/itinerary/swap")) return laneAnswer(overrides.swap, init, swapAnswer);
  if (path === "/v1/chat") return laneAnswer(overrides.chat, init, () => sseStream([]));
  if (path.endsWith("/messages")) return laneAnswer(overrides.messages, init, missingHistory);
  return laneAnswer(overrides.v2, init, () => sseStream([]));
}

export function quietBaseline(overrides: BaselineOverrides): EdgeFetch {
  return (input, init) => Promise.resolve(baselineAnswer(overrides, pathOf(input), init));
}

/* One microtask flush per pending promise hop — the deterministic stand-in
 * for wall-clock waits: the stream pump, the send chain and the queue
 * handoff are all microtask-bound at fixed depth per chunk. */
export async function flushMicrotasks(times = 50): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

/* The next part of a queue whose producer already settled: awaiting the
 * producer IS the boundary, so no clock is needed to know the part is in. */
export async function nextPart(parts: AsyncIterable<SessionStreamPartV2>): Promise<SessionStreamPartV2 | undefined> {
  const next = await parts[Symbol.asyncIterator]().next();
  return next.done ? undefined : next.value;
}

/* A v2 lane scripted by which lane the request names: the canonical lane
 * and each rotation can answer differently, which is the only way the
 * re-rotation contract is observable at all. */
export function lanedV2(lanes: string[], script: (lane: string) => Response): EdgeFetch {
  return (input, init) => {
    const path = pathOf(input);
    if (path.includes("/v1/v2/sessions/")) {
      lanes.push(path);
      return Promise.resolve(script(path.split("/")[4] ?? ""));
    }
    return quietBaseline({})(input, init);
  };
}
