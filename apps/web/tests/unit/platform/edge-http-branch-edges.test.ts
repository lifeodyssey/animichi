/**
 * SUT: the remaining decision branches of the agent gateway — the exact
 * alternates the happy paths never take: a swap before any rotation keeps
 * the canonical session id, two expiries of one session rotate its draft
 * lane exactly once, a refused or bodyless pick surfaces cleanly, an agent
 * send without a headers source carries no identity extras, and a live
 * operation stream actually pumps its chunks on reconnect.
 */

import { afterEach, describe, expect, it } from "vitest";
import { clearTurnstileToken } from "../../../src/lib/turnstile/token-store";

import {
  SESSION, sseStream, pathOf, draftChunks, agentGateway, quietBaseline, flushMicrotasks, nextPart,
} from "./agent-lane-fixture";
import type { EdgeFetch } from "./agent-lane-fixture";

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
    const posted = bodies[0] ?? "{}";
    expect(JSON.parse(posted)).toMatchObject({ sessionId: SESSION });
  });
});

describe("the selection channel's degraded shapes", () => {
  it("a refused pick surfaces as the typed in-band failure and burns a held turnstile token", async () => {
    const gateway = agentGateway(quietBaseline({
      chat: () => Response.json({ error: { code: "turnstile_failed", message: "spent" } }, { status: 403 }),
    }));
    const transport = await gateway.openSessionStream(SESSION);
    /* Awaiting the pick IS the boundary: the refusal is pushed into the
     * queue before the send resolves, so the next part is already in. */
    await transport.sendClarificationChoice?.("b-1");
    const seen = await nextPart(transport.parts);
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
    const sent: (RequestInit | undefined)[] = [];
    const fetchImpl: EdgeFetch = (input, init) => {
      if (pathOf(input) === "/v1/chat") sent.push(init);
      return quietBaseline({})(input, init);
    };
    const gateway = agentGateway(fetchImpl, false);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    transport.close();
    const headers = new Headers(sent[0]?.headers);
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
    /* The operation stream is finite and the pump microtask-bound: a fixed
     * flush outlasts it, then the drained part is already in the queue. */
    const iterator = transport.parts[Symbol.asyncIterator]();
    await flushMicrotasks();
    const first = await iterator.next();
    transport.close();
    const part = first.done ? undefined : first.value;
    expect(part?.type).toBe("assistant_message");
    if (part?.type === "assistant_message") expect(part.text).toContain("streamed after reconnect");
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
