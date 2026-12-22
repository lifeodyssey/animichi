/**
 * SUT: the agent-mode conversation seams of the edge-http gateway —
 * transcript hydration, mid-turn reconnect, the clarification selection
 * channel, and the draft lane's expiry rotation. These are the contracts
 * the reload and the chip click live or die by: a resumed session must
 * read its past without firing a turn, a running answer must rejoin
 * without re-asking, a chip click must reach the fox, and a dead v2 draft
 * must never take the live conversation down with it.
 */

import { describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";

type EdgeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const SESSION = "11111111-1111-4111-8111-111111111111";

function sseOf(chunks: readonly unknown[]): string {
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}

function sseStream(chunks: readonly unknown[]): Response {
  return new Response(sseOf(chunks), { status: 200, headers: { "content-type": "text/event-stream" } });
}

interface ScriptedRoutes {
  readonly history?: object | "missing";
  readonly replayChunks?: readonly unknown[];
  readonly chatAnswer?: (request: Request) => Response;
  readonly operationStream?: readonly unknown[];
}

function historyAnswer(history: ScriptedRoutes["history"]): Response {
  if (history === "missing" || history === undefined) return Response.json({ error: { code: "not_found" } }, { status: 404 });
  return Response.json(history);
}

function v2LaneAnswer(routes: ScriptedRoutes): Response {
  return sseStream(routes.replayChunks ?? [{ type: "fox_stage", stage: "recognizing" }]);
}

function conversationAnswer(routes: ScriptedRoutes, url: URL): Response | undefined {
  if (url.pathname.endsWith("/messages")) return historyAnswer(routes.history);
  if (url.pathname.endsWith("/stream")) return sseStream(routes.operationStream ?? []);
  return undefined;
}

function scriptedRoute(routes: ScriptedRoutes, request: Request): Response {
  const url = new URL(request.url);
  if (url.pathname.includes("/v1/conversations/")) return conversationAnswer(routes, url) ?? v2LaneAnswer(routes);
  if (url.pathname === "/v1/chat") return routes.chatAnswer?.(request) ?? sseStream([]);
  if (url.pathname.endsWith("/stream") && url.pathname.includes("/v1/v2/")) return v2LaneAnswer(routes);
  return Response.json({ error: { code: "not_found" } }, { status: 404 });
}

function scriptedGateway(routes: ScriptedRoutes, requests: Request[]) {
  const fetchImpl: EdgeFetch = (input, init) => {
    const request = new Request(input, init);
    requests.push(request.clone());
    return Promise.resolve(scriptedRoute(routes, request));
  };
  return createEdgeHttpWorkbenchGateway({
    baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
    chatHeaders: (offer) => ({ "x-session-id": offer.sessionId, "x-turn-id": offer.turnId }),
  });
}

async function collect(parts: AsyncIterable<SessionStreamPartV2>, count: number): Promise<SessionStreamPartV2[]> {
  const iterator = parts[Symbol.asyncIterator]();
  const seen: SessionStreamPartV2[] = [];
  while (seen.length < count) {
    const next = await iterator.next();
    if (next.done) break;
    if (next.value.type === "fox_stage") continue;
    seen.push(next.value);
  }
  return seen;
}

const HISTORY = {
  messages: [
    { role: "user", content: "宇治の聖地を教えて", created_at: "2026-12-22T00:00:00Z" },
    { role: "assistant", content: "internal", response_data: { message: "宇治はユーフォの舞台です" }, created_at: "2026-12-22T00:00:01Z" },
    { role: "user", content: "半日で回れる？", created_at: "2026-12-22T00:00:02Z" },
    { role: "assistant", content: "internal", response_data: { message: "回れます" }, created_at: "2026-12-22T00:00:03Z" },
  ],
  revision: 4,
  next_offset: null,
  run: null,
};


/* One microtask flush per pending promise hop — the deterministic stand-in
 * for wall-clock waits: the stream pump, the send chain and the queue
 * handoff are all microtask-bound at fixed depth per chunk, so a generous
 * fixed count always outlasts them without touching a real clock. */
async function flushMicrotasks(times = 50): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve();
}

describe("the native transcript hydration", () => {
  it("reads persisted rows as renderable bubbles with zero chat POSTs", async () => {
    const requests: Request[] = [];
    const gateway = scriptedGateway({ history: HISTORY }, requests);
    const snapshot = await gateway.readConversationHistory?.(SESSION);
    expect(snapshot?.messages.map((entry) => [entry.role, entry.text])).toEqual([
      ["user", "宇治の聖地を教えて"],
      ["assistant", "宇治はユーフォの舞台です"],
      ["user", "半日で回れる？"],
      ["assistant", "回れます"],
    ]);
    expect(requests.every((request) => new URL(request.url).pathname !== "/v1/chat")).toBe(true);
  });

  it("a 404 reads as an empty transcript — a minted session with no turns yet", async () => {
    const gateway = scriptedGateway({ history: "missing" }, []);
    expect(await gateway.readConversationHistory?.(SESSION)).toEqual({ messages: [] });
  });

  it("reconnects a running operation through the stream door without posting a turn", async () => {
    const requests: Request[] = [];
    const running = { ...HISTORY, run: { run_id: "op-1", status: "running" } };
    const gateway = scriptedGateway({
      history: running,
      operationStream: [{ type: "data-response", id: "response", data: { intent: "general_qa", message: "rejoined answer" } }],
    }, requests);
    const transport = await gateway.openSessionStream(SESSION);
    const parts = await collect(transport.parts, 1);
    transport.close();
    expect(parts[0]).toMatchObject({ type: "assistant_message", text: "rejoined answer" });
    const operationGet = requests.find((request) => request.url.includes("operation_id=op-1"));
    expect(operationGet?.method).toBe("GET");
    expect(requests.every((request) => new URL(request.url).pathname !== "/v1/chat")).toBe(true);
  });
});

describe("the clarification selection channel", () => {
  it("posts the chip click as a structured pick with the pending clarification id", async () => {
    const requests: Request[] = [];
    const clarify = { intent: "clarify", message: "どちら？", data: { clarification_id: 7, candidates: [{ id: "b-1", title: "Season 1" }, { id: "b-2", title: "Season 2" }] } };
    let turn = 0;
    const gateway = scriptedGateway({
      chatAnswer: () => {
        turn += 1;
        return turn === 1
          ? sseStream([{ type: "data-response", id: "response", data: clarify }])
          : sseStream([{ type: "data-response", id: "response", data: { intent: "general_qa", message: "Season 2 it is" } }]);
      },
    }, requests);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("ユーフォ");
    await collect(transport.parts, 2);
    await transport.sendClarificationChoice?.("b-2", 7);
    const parts = await collect(transport.parts, 1);
    transport.close();
    expect(parts[0]).toMatchObject({ type: "assistant_message", text: "Season 2 it is" });
    const picks = requests.filter((request) => new URL(request.url).pathname === "/v1/chat");
    expect(picks).toHaveLength(2);
    const body = await picks[1]?.json() as { selected_candidate_ids?: string[]; clarification_id?: number; messages: { parts: unknown[] }[] };
    expect(body.selected_candidate_ids).toEqual(["b-2"]);
    expect(body.clarification_id).toBe(7);
    expect(body.messages[0]?.parts).toEqual([]);
  });
});

describe("the expired draft lane rotation", () => {
  it("an expired v2 replay never closes the shared transport, and the next plan rotates to a fresh lane", async () => {
    const requests: Request[] = [];
    const gateway = scriptedGateway({
      replayChunks: [{ type: "session_error", code: "session_expired", message: "expired", retryable: false }],
      chatAnswer: () => sseStream([{ type: "data-response", id: "response", data: { intent: "general_qa", message: "still alive" } }]),
    }, requests);
    const transport = await gateway.openSessionStream(SESSION);
    /* The expiry part must never reach the queue: waiting on it would hang,
     * so the proof is that a send STILL round-trips after the replay died. */
    await flushMicrotasks();
    await transport.send("Wednesday follow-up");
    const parts = await collect(transport.parts, 1);
    transport.close();
    expect(parts[0]).toMatchObject({ type: "assistant_message", text: "still alive" });
    const posts = requests.filter((request) => new URL(request.url).pathname === "/v1/chat");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.headers.get("x-session-id")).toBe(SESSION);
  });

  it("the plan after an expiry writes against the rotated draft session, not the dead one", async () => {
    const requests: Request[] = [];
    const gateway = scriptedGateway({
      replayChunks: [{ type: "session_error", code: "session_expired", message: "expired", retryable: false }],
    }, requests);
    const transport = await gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    transport.close();
    await gateway.planGuestItinerary({ pointIds: ["a", "b"] }, SESSION).catch(() => undefined);
    const planPost = requests.find((request) => request.method === "POST" && request.url.includes("/v1/v2/sessions/"));
    expect(planPost).toBeDefined();
    expect(planPost?.url.includes(`/v1/v2/sessions/${SESSION}/`)).toBe(false);
  });
});
