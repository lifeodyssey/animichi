/**
 * SUT: the v2-only mode's terminal expiry grammar — the behavior r11 kept
 * and r12 must NOT have disturbed: in v2 mode an expired draft lane IS the
 * conversation, so the expiry part reaches the Session, the queue closes
 * with it, and a plan carrying the expiry throws the typed error without
 * any rotation or retry. The differential proof against the agent mode's
 * healing behavior lives in edge-http-rotation.test.ts.
 */

import { describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { SESSION, sseStream, pathOf, expiredStream, draftChunks, flushMicrotasks } from "./agent-lane-fixture";
import type { EdgeFetch } from "./agent-lane-fixture";

function v2Gateway(fetchImpl: EdgeFetch) {
  return createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl, chatMode: "v2" });
}

function v2Lanes(script: (path: string, init?: RequestInit) => Response): EdgeFetch {
  return (input, init) => Promise.resolve(script(pathOf(input), init));
}

describe("the v2 mode's expiry stays terminal", () => {
  it("an expired replay pushes the terminal part and closes the queue — no rotation, no swallowing", async () => {
    const seen: SessionStreamPartV2[] = [];
    const gateway = v2Gateway(v2Lanes((path) => path.includes("/v1/v2/") ? expiredStream() : sseStream([])));
    const transport = await gateway.openSessionStream(SESSION);
    for await (const part of transport.parts) seen.push(part);
    transport.close();
    const error = seen.find((part) => part.type === "session_error");
    expect(error).toMatchObject({ code: "session_expired", retryable: false });
  });

  it("a session-scoped plan carrying the expiry throws the typed error — zero retry POSTs", async () => {
    const posts: string[] = [];
    const gateway = v2Gateway(v2Lanes((path, init) => {
      if (init?.method === "POST") posts.push(path);
      return path.includes("/v1/v2/") ? expiredStream() : sseStream([]);
    }));
    await expect(gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION)).rejects.toMatchObject({ code: "session_expired" });
    expect(posts).toHaveLength(1);
  });

  it("a healthy v2 plan still reads its draft — the retry path never touches v2", async () => {
    const posts: string[] = [];
    const gateway = v2Gateway(v2Lanes((path, init) => {
      if (init?.method === "POST") posts.push(path);
      return path.includes("/v1/v2/") ? sseStream(draftChunks()) : sseStream([]);
    }));
    const draft = await gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION);
    expect(draft.type).toBe("itinerary_draft");
    expect(posts).toHaveLength(1);
  });

  it("a plan POST refused at the door throws the typed error before any stream reading", async () => {
    const gateway = v2Gateway(v2Lanes((path) => path.includes("/v1/v2/")
      ? Response.json({ error: { code: "overloaded" } }, { status: 503 })
      : sseStream([])));
    await expect(gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION)).rejects.toMatchObject({ status: 503 });
  });
});

describe("the plan door's refusal shapes in agent mode", () => {
  it("a non-OK plan POST surfaces as the failure part, not a thrown exception", async () => {
    const { agentGateway } = await import("./agent-lane-fixture");
    /* The turn-lane plan rides the chat answer: refusing the plan POST
     * degrades to the typed failure part inside the conversation — while
     * the replay GET that opened the lane stays healthy. */
    const chatChunks = [{ type: "data-response", id: "response", data: { intent: "plan_route", data: { itinerary: { ordered_points: ["a"] } } } }];
    const withChat: EdgeFetch = (input, init) => {
      const path = pathOf(input);
      if (path === "/v1/chat") return Promise.resolve(sseStream(chatChunks));
      if (path.includes("/v1/v2/") && init?.method === "POST") return Promise.resolve(Response.json({ error: {} }, { status: 500 }));
      return Promise.resolve(sseStream([]));
    };
    const agent = agentGateway(withChat);
    const transport = await agent.openSessionStream(SESSION);
    await transport.send("plan it");
    await flushMicrotasks();
    const parts: SessionStreamPartV2[] = [];
    const iterator = transport.parts[Symbol.asyncIterator]();
    const first = await iterator.next();
    if (!first.done) parts.push(first.value);
    transport.close();
    expect(parts.some((part) => part.type === "session_error")).toBe(true);
  });
});
