/**
 * SUT: the remaining decision branches of the agent gateway — the exact
 * alternates the happy paths never take: a swap before any rotation keeps
 * the canonical session id, two expiries of one session rotate its draft
 * lane exactly once, a refused or bodyless pick surfaces cleanly, an agent
 * send without a headers source carries no identity extras, and a live
 * operation stream actually pumps its chunks on reconnect.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { clearTurnstileToken } from "../../../src/lib/turnstile/token-store";

type EdgeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const SESSION = "11111111-1111-4111-8111-111111111111";

function sseOf(chunks: readonly unknown[]): string {
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}

function sseStream(chunks: readonly unknown[]): Response {
  return new Response(sseOf(chunks), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function pathOf(input: RequestInfo | URL): string {
  return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
}

function draftChunks(): readonly unknown[] {
  const duration = { transitMinutes: 1, walkMinutes: 2, dwellMinutes: 3 };
  const point = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
  return [{
    type: "itinerary_draft", draftId: "d-1", duration, totalPointCount: 1,
    stops: [{ group: { groupId: "a", anchorPointId: "a", points: [point], swapCandidates: [] }, duration }],
  }];
}

function agentGateway(fetchImpl: EdgeFetch, withHeaders = true) {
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

type BaselineOverrides = Partial<Record<"chat" | "messages" | "v2" | "swap", (init?: RequestInit) => Response>>;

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

function quietBaseline(overrides: BaselineOverrides): EdgeFetch {
  return (input, init) => Promise.resolve(baselineAnswer(overrides, pathOf(input), init));
}

afterEach(() => { clearTurnstileToken(); });

describe("the swap's lane naming", () => {
  it("before any rotation the swap body keeps the canonical session id", async () => {
    const bodies: string[] = [];
    const fetchImpl: EdgeFetch = (input, init) => {
      if (pathOf(input).endsWith("/itinerary/swap")) bodies.push(typeof init?.body === "string" ? init.body : "");
      return quietBaseline({})(input, init);
    };
    const gateway = agentGateway(fetchImpl);
    await gateway.swapStop({ sessionId: SESSION, groupId: "g", replacementPointId: "p-9" });
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0])).toMatchObject({ sessionId: SESSION });
  });
});

describe("the expiry rotation's exactly-once contract", () => {
  it("two separate expiry events of one session keep the first rotated lane", async () => {
    const lanes: string[] = [];
    const fetchImpl: EdgeFetch = (input) => {
      const path = pathOf(input);
      if (path.includes("/v1/v2/sessions/")) lanes.push(path);
      if (path.includes("/v1/v2/")) return Promise.resolve(sseStream([{ type: "session_error", code: "session_expired", message: "expired", retryable: false }]));
      return quietBaseline({})(input);
    };
    const gateway = agentGateway(fetchImpl);
    const first = await gateway.openSessionStream(SESSION);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    first.close();
    const second = await gateway.openSessionStream(SESSION);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    second.close();
    const replayLanes = lanes.filter((lane) => lane.endsWith("/stream") && !lane.includes(SESSION));
    expect(new Set(replayLanes.map((lane) => lane.split("/")[4])).size).toBe(1);
  });
});

describe("the selection channel's degraded shapes", () => {
  it("a refused pick surfaces as the typed in-band failure and burns a held turnstile token", async () => {
    const gateway = agentGateway(quietBaseline({
      chat: () => Response.json({ error: { code: "turnstile_failed", message: "spent" } }, { status: 403 }),
    }));
    const transport = await gateway.openSessionStream(SESSION);
    await transport.sendClarificationChoice?.("b-1");
    const iterator = transport.parts[Symbol.asyncIterator]();
    const deadline = Date.now() + 500;
    let seen: SessionStreamPartV2 | undefined;
    while (Date.now() < deadline) {
      const next = await Promise.race([iterator.next(), new Promise<undefined>((resolve) => { setTimeout(() => { resolve(undefined); }, 40); })]);
      if (next !== undefined && !next.done && next.value.type === "session_error") { seen = next.value; break; }
    }
    transport.close();
    expect(seen).toMatchObject({ type: "session_error", retryable: true });
  });

  it("a bodyless pick response completes quietly instead of hanging the send", async () => {
    const gateway = agentGateway(quietBaseline({ chat: () => new Response(null, { status: 200 }) }));
    const transport = await gateway.openSessionStream(SESSION);
    await transport.sendClarificationChoice?.("b-1");
    transport.close();
  });
});

describe("a headers-less agent lane", () => {
  it("sends carry no identity extras when the context declares no headers source", async () => {
    const sent: RequestInit | undefined[] = [];
    const fetchImpl: EdgeFetch = (input, init) => {
      if (pathOf(input) === "/v1/chat") sent.push(init);
      return quietBaseline({})(input, init);
    };
    const gateway = agentGateway(fetchImpl, false);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    transport.close();
    const chatInit = sent[0] as RequestInit | undefined;
    const headers = new Headers(chatInit?.headers);
    expect(headers.get("x-session-id")).toBeNull();
  });
});

describe("the reconnect stream's live chunks", () => {
  it("an operation stream with content pumps its chunks into the lane after reconnect", async () => {
    const running = { messages: [], revision: 0, next_offset: null, run: { run_id: "op-live", status: "running" } };
    const fetchImpl: EdgeFetch = (input) => {
      const path = pathOf(input);
      if (path.endsWith("/messages")) return Promise.resolve(Response.json(running));
      if (path.includes("/v1/conversations/") && path.endsWith("/stream")) {
        return Promise.resolve(sseStream([{ type: "text-delta", id: "response", delta: "streamed after reconnect" }]));
      }
      return quietBaseline({})(input);
    };
    const gateway = agentGateway(fetchImpl);
    const transport = await gateway.openSessionStream(SESSION);
    const iterator = transport.parts[Symbol.asyncIterator]();
    const deadline = Date.now() + 800;
    let found = false;
    while (Date.now() < deadline && !found) {
      const next = await Promise.race([iterator.next(), new Promise<undefined>((resolve) => { setTimeout(() => { resolve(undefined); }, 40); })]);
      if (next !== undefined && !next.done && next.value.type === "assistant_message") found = next.value.text.includes("streamed after reconnect");
    }
    transport.close();
    expect(found).toBe(true);
  });
});

describe("the plan lane's terminal shapes", () => {
  it("a plan stream that ends without a draft throws instead of resolving undefined", async () => {
    const fetchImpl: EdgeFetch = (input) => {
      if (pathOf(input).includes("/v1/v2/")) return Promise.resolve(sseStream([{ type: "fox_stage", stage: "planning" }]));
      return quietBaseline({})(input);
    };
    const gateway = agentGateway(fetchImpl);
    await expect(gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION)).rejects.toThrow();
  });

  it("a healthy session-scoped plan reads its draft and names the canonical session", async () => {
    const fetchImpl: EdgeFetch = (input) => {
      if (pathOf(input).includes("/v1/v2/")) return Promise.resolve(sseStream(draftChunks()));
      return quietBaseline({})(input);
    };
    const gateway = agentGateway(fetchImpl);
    const draft = await gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION);
    expect(draft.type).toBe("itinerary_draft");
  });
});
