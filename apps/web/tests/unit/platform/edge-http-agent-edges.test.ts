/**
 * SUT: the refusal and fallback edges of the agent-mode gateway — the
 * shapes the happy-path tests never produce: history reads that fail or
 * answer garbage, reconnect streams that die before they attach, picks
 * whose clarification was never seen, expired lanes rotating exactly once,
 * and the adapter's own partial-chunk grammar. Each branch decides whether
 * a degraded upstream reads as a typed, recoverable failure or a crash.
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

function gatewayOver(fetchImpl: EdgeFetch, chatHeaders?: Record<string, string>) {
  return createEdgeHttpWorkbenchGateway({
    baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
    ...(chatHeaders === undefined ? {} : { chatHeaders: (offer) => ({ "x-session-id": offer.sessionId, ...chatHeaders }) }),
  });
}

async function drain(parts: AsyncIterable<SessionStreamPartV2>, count: number): Promise<SessionStreamPartV2[]> {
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

describe("the transcript read's failure shapes", () => {
  it("a non-404 refusal throws the typed edge error", async () => {
    const gateway = gatewayOver(() => Promise.resolve(Response.json({ error: { code: "forbidden" } }, { status: 403 })), {});
    await expect(gateway.readConversationHistory?.(SESSION)).rejects.toMatchObject({ status: 403 });
  });

  it("a payload that does not parse as history throws instead of hydrating garbage", async () => {
    const gateway = gatewayOver(() => Promise.resolve(Response.json({ nope: true })), {});
    await expect(gateway.readConversationHistory?.(SESSION)).rejects.toThrow("Invalid response");
  });

  it("works without a chat headers source — the v2-only unit shape", async () => {
    const gateway = gatewayOver((input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith("/messages")) return Promise.resolve(Response.json({ error: {} }, { status: 404 }));
      return Promise.resolve(sseStream([]));
    });
    expect(await gateway.readConversationHistory?.(SESSION)).toEqual({ messages: [] });
  });
});

describe("the reconnect's degraded shapes", () => {
  it("a dead operation stream door leaves the lane quiet instead of crashing", async () => {
    const history = {
      messages: [], revision: 0, next_offset: null,
      run: { run_id: "op-dead", status: "running" },
    };
    const gateway = gatewayOver((input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname.endsWith("/messages")) return Promise.resolve(Response.json(history));
      if (url.pathname.includes("/v1/conversations/")) return Promise.resolve(Response.json({ error: {} }, { status: 500 }));
      return Promise.resolve(sseStream([]));
    }, {});
    const transport = await gateway.openSessionStream(SESSION);
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    transport.close();
  });

  it("a pick fired without any remembered clarification carries a null revision and the raw id label", async () => {
    const bodies: unknown[] = [];
    const gateway = gatewayOver((input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/v1/chat") { bodies.push(JSON.parse(typeof init?.body === "string" ? init.body : "{}")); return Promise.resolve(sseStream([])); }
      if (url.pathname.endsWith("/messages")) return Promise.resolve(Response.json({ error: {} }, { status: 404 }));
      return Promise.resolve(sseStream([]));
    }, {});
    const transport = await gateway.openSessionStream(SESSION);
    await transport.sendClarificationChoice?.("never-seen");
    transport.close();
    const pick = bodies[0] as { selected_candidate_ids?: string[]; clarification_id?: null };
    expect(pick.selected_candidate_ids).toEqual(["never-seen"]);
    expect(pick.clarification_id).toBeNull();
  });
});

describe("the selection channel's refusal shape", () => {
  it("a refused pick surfaces as the same typed in-band failure as any refused turn", async () => {
    const gateway = gatewayOver((input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.pathname === "/v1/chat") return Promise.resolve(Response.json({ error: { code: "overloaded" } }, { status: 503 }));
      if (url.pathname.endsWith("/messages")) return Promise.resolve(Response.json({ error: {} }, { status: 404 }));
      return Promise.resolve(sseStream([]));
    }, {});
    const transport = await gateway.openSessionStream(SESSION);
    await transport.sendClarificationChoice?.("b-1");
    const parts = await drain(transport.parts, 1);
    transport.close();
    expect(parts[0]).toMatchObject({ type: "session_error", retryable: true });
  });
});

describe("the draft lane rotates exactly once per expiry", () => {
  it("a second expiry of the same session keeps the first rotation instead of churning lanes", async () => {
    const paths: string[] = [];
    const gateway = gatewayOver((input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      paths.push(url.pathname);
      if (url.pathname === "/v1/chat") return Promise.resolve(sseStream([]));
      if (url.pathname.endsWith("/messages")) return Promise.resolve(Response.json({ error: {} }, { status: 404 }));
      return Promise.resolve(sseStream([{ type: "session_error", code: "session_expired", message: "expired", retryable: false }]));
    }, {});
    const first = await gateway.openSessionStream(SESSION);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
    first.close();
    await gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION).catch(() => undefined);
    const lanes = paths.filter((path) => path.includes("/v1/v2/sessions/") && !path.includes(SESSION));
    expect(new Set(lanes.map((lane) => lane.split("/")[4])).size).toBeLessThanOrEqual(1);
  });
});
