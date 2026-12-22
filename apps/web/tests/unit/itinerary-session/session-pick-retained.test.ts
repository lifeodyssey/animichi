/**
 * SUT: the `retained` pick ending — the server answers the pick in prose
 * WITHOUT success (a visitor picking an anime with zero mapped spots:
 * HTTP 200, `data-response` `success: false`, NO SSE error frame) and the
 * conversation keeps its choices exactly where they were: no error
 * banner, no retirement, the gateway's pending revision still open — so
 * the next pick can fire.
 */

import { describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { SESSION, flushMicrotasks, pathOf, quietBaseline, sseStream } from "../platform/agent-lane-fixture";
import { makeRuntime } from "./fixtures";

const USER = "user" as const;

function clarifyChunk(): unknown {
  const candidates = [{ id: "anime-a", title: "Anime A" }, { id: "anime-b", title: "Anime B" }];
  return { type: "data-response", id: "response", data: { intent: "clarify", message: "which?", data: { clarification_id: 7, candidates } } };
}

function answerChunk(success: boolean, text: string): unknown {
  return { type: "data-response", id: "response", data: { intent: "search_nearby", status: success ? "ok" : "empty", success, message: text, data: { results: { kind: "nearby", rows: [], row_count: 0 } } } };
}

function chipsOf(session: { snapshot: () => { microBlocks: readonly { kind: string }[] } }): number {
  return session.snapshot().microBlocks.filter((block) => block.kind === "ClarifyChoiceChips").length;
}

/* The real edge with a scripted wire: pick one answers success:false in
 * prose with a clean finish — the exact selectionStream shape — and pick
 * two answers success:true. */
function realGateway(refusedFirst: boolean) {
  const picks: string[] = [];
  const gateway = createEdgeHttpWorkbenchGateway({
    baseUrl: "https://edge.test",
    chatMode: "agent",
    chatHeaders: () => ({}),
    fetchImpl: (input, init) => {
      const path = pathOf(input);
      if (path === "/v1/chat" && typeof init?.body === "string" && init.body.includes("pick-")) {
        picks.push(init.body);
        const first = picks.length === 1 && refusedFirst;
        return Promise.resolve(sseStream([answerChunk(!first, first ? "no spots for that one" : "planned")]));
      }
      if (path === "/v1/chat") return Promise.resolve(sseStream([clarifyChunk()]));
      return quietBaseline({})(input, init);
    },
  });
  return { gateway, picks };
}

async function sessionWithChips(gateway: ReturnType<typeof createEdgeHttpWorkbenchGateway>) {
  const { ports } = makeRuntime();
  const session = createItinerarySession({ sessionId: SESSION, ports: { ...ports, workbench: gateway } });
  await flushMicrotasks();
  await session.sendMessage("uji?", USER);
  await vi.waitFor(() => { expect(chipsOf(session)).toBe(1); });
  return session;
}

describe("the retained pick: HTTP 200 success:false refuses in prose", () => {
  it("keeps the chips and the pending revision with NO error, then the retry settles", async () => {
    const { gateway, picks } = realGateway(true);
    const session = await sessionWithChips(gateway);
    /* First pick: the zero-mapped-spots answer — refusal text renders,
     * turn ends, NO bogus upstream error, and the choices stay. */
    session.act({ type: "answer_clarification", choiceId: "anime-a" }, USER);
    await vi.waitFor(() => { expect(session.snapshot().turnActive).toBe(false); });
    await flushMicrotasks();
    expect(session.snapshot().error).toBeUndefined();
    expect(chipsOf(session)).toBe(1);
    expect((session.snapshot().assistantMessages ?? []).some((message) => message.text.includes("no spots"))).toBe(true);
    /* The pending revision survived: a second pick naming id 7 fires —
     * had the gateway retired it, the exact-match guard would refuse. */
    session.act({ type: "answer_clarification", choiceId: "anime-b" }, USER);
    await vi.waitFor(() => { expect(chipsOf(session)).toBe(0); });
    expect(picks).toHaveLength(2);
    expect(picks.every((body) => body.includes("\"clarification_id\":7"))).toBe(true);
    expect(session.snapshot().error).toBeUndefined();
    expect((session.snapshot().assistantMessages ?? []).some((message) => message.text.includes("planned"))).toBe(true);
    session.dispose();
  });

  it("a verdictless HTTP 200 stream is retained too — the chips stay open", async () => {
    /* No data-response verdict at all: a clean 200 means NOTHING about
     * settlement, so the question must survive exactly as it was. */
    const { ports } = makeRuntime();
    const verdictlessGateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", chatMode: "agent", chatHeaders: () => ({}),
      fetchImpl: (input, init) => {
        const path = pathOf(input);
        if (path === "/v1/chat" && typeof init?.body === "string" && init.body.includes("pick-")) {
          return Promise.resolve(sseStream([{ type: "text-delta", id: "t1", delta: "hmm" }]));
        }
        if (path === "/v1/chat") return Promise.resolve(sseStream([clarifyChunk()]));
        return quietBaseline({})(input, init);
      },
    });
    const session = createItinerarySession({ sessionId: SESSION, ports: { ...ports, workbench: verdictlessGateway } });
    await flushMicrotasks();
    await session.sendMessage("uji?", USER);
    await vi.waitFor(() => { expect(chipsOf(session)).toBe(1); });
    session.act({ type: "answer_clarification", choiceId: "anime-a" }, USER);
    await vi.waitFor(() => { expect(session.snapshot().turnActive).toBe(false); });
    await flushMicrotasks();
    expect(session.snapshot().error).toBeUndefined();
    expect(chipsOf(session)).toBe(1);
    session.dispose();
  });
});
