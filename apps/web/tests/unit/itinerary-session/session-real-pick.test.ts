/**
 * SUT: Probe C — the REAL edge adapter wired to the REAL session. A
 * retryable failure inside the pick stream must RETAIN the chips in the
 * real wiring — the failure mode the void-resolving adapter hid — and the
 * retry against a succeeding stream must retire them.
 */

import { describe, expect, it, vi } from "vitest";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { SESSION, flushMicrotasks, pathOf, quietBaseline, sseStream } from "../platform/agent-lane-fixture";
import { makeRuntime } from "./fixtures";

const USER = "user" as const;

function clarifyChunk(): unknown {
  const candidates = [{ id: "sat", title: "Satou" }, { id: "kum", title: "Kumiko" }];
  return { type: "data-response", id: "response", data: { intent: "clarify", message: "which?", data: { clarification_id: 7, candidates } } };
}

function successAnswer(): unknown {
  return { type: "data-response", id: "response", data: { intent: "search_nearby", status: "ok", success: true, message: "done", data: { results: { kind: "nearby", rows: [], row_count: 0 } } } };
}

/* The real edge with a scripted wire: the first pick stream carries an
 * error event, every later one a clean success — exactly the probe's
 * retry-then-succeed script. */
function realGateway() {
  let picks = 0;
  const gateway = createEdgeHttpWorkbenchGateway({
    baseUrl: "https://edge.test",
    chatMode: "agent",
    chatHeaders: () => ({}),
    fetchImpl: (input, init) => {
      const path = pathOf(input);
      if (path === "/v1/chat" && typeof init?.body === "string" && init.body.includes("pick-")) {
        picks += 1;
        return Promise.resolve(sseStream(picks === 1 ? [{ type: "error", errorText: "upstream died" }] : [successAnswer()]));
      }
      if (path === "/v1/chat") return Promise.resolve(sseStream([clarifyChunk()]));
      return quietBaseline({})(input, init);
    },
  });
  return { gateway, picksOf: () => picks };
}

function chipsCount(session: { snapshot: () => { microBlocks: readonly { kind: string }[] } }): number {
  return session.snapshot().microBlocks.filter((block) => block.kind === "ClarifyChoiceChips").length;
}

describe("Probe C: the real adapter retains the chips on a retryable failure", () => {
  it("an in-stream error keeps the chips and the retry retires them", async () => {
    const { gateway, picksOf } = realGateway();
    const { ports } = makeRuntime();
    const realPorts = { ...ports, workbench: gateway };
    const session = createItinerarySession({ sessionId: SESSION, ports: realPorts });
    await flushMicrotasks();
    await session.sendMessage("uji?", USER);
    await vi.waitFor(() => { expect(chipsCount(session)).toBe(1); });
    const active = session.snapshot().microBlocks.find((block) => block.kind === "ClarifyChoiceChips");
    expect(active?.kind === "ClarifyChoiceChips" ? active.clarificationId : 0).toBe(7);
    /* The failing pick: the real adapter resolves FALSE, the session must
     * read that as a retryable failure — error surfaces, chips stay. */
    session.act({ type: "answer_clarification", choiceId: "sat" }, USER);
    await vi.waitFor(() => { expect(session.snapshot().error).toBe("upstream_unavailable"); });
    expect(chipsCount(session)).toBe(1);
    /* The retry against a succeeding stream: accepted, retired. */
    session.act({ type: "dismiss_error" }, USER);
    session.act({ type: "answer_clarification", choiceId: "sat" }, USER);
    await vi.waitFor(() => { expect(chipsCount(session)).toBe(0); });
    expect(picksOf()).toBe(2);
    expect(session.snapshot().error).toBeUndefined();
    session.dispose();
  });
});
