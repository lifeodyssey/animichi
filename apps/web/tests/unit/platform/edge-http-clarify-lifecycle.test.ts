/**
 * SUT: the clarification revision discipline at the gateway — a stale chip
 * submission mismatched against the pending revision is refused, a completed
 * pick closes the pending question, and a failure retains it; plus the
 * reload re-arm of a server-pending clarification.
 */

import { describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import type { ClarificationPickOutcome } from "../../../src/platform/ports";
import {
  SESSION, flushMicrotasks, nextPart, pathOf, quietBaseline, sseStream, agentGateway,
} from "./agent-lane-fixture";

function clarifyChunks(id: number, question: string): readonly unknown[] {
  const candidates = [{ id: "sat", title: "Satou" }, { id: "kum", title: "Kumiko" }];
  return [{ type: "data-response", id: "response", data: { intent: "clarify", message: question, data: { clarification_id: id, candidates, reason: "anime_ambiguity" } } }];
}

function pickBodiesOf(bodies: string[]): (input: RequestInfo | URL, init?: RequestInit) => Response | undefined {
  return (input, init) => {
    if (pathOf(input) !== "/v1/chat" || typeof init?.body !== "string" || !init.body.includes("pick-")) return undefined;
    bodies.push(init.body);
    return sseStream([{ type: "data-response", id: "response", data: { intent: "plan_selected", success: true, message: "done" } }]);
  };
}

function clarifyGateway(bodies: string[], answer: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  return agentGateway((input, init) => {
    const picked = pickBodiesOf(bodies)(input, init);
    if (picked !== undefined) return Promise.resolve(picked);
    return answer(input, init);
  });
}

async function openWithClarify(gateway: ReturnType<typeof agentGateway>): Promise<{ parts: AsyncIterable<SessionStreamPartV2>; send: (choiceId: string, clarificationId?: number) => Promise<ClarificationPickOutcome>; close: () => void }> {
  const transport = await gateway.openSessionStream(SESSION);
  await transport.send("uji?");
  await flushMicrotasks();
  for (;;) {
    const part = await nextPart(transport.parts);
    if (part?.type === "micro_block") break;
  }
  const sendChoice = transport.sendClarificationChoice?.bind(transport);
  if (sendChoice === undefined) throw new Error("selection channel missing");
  return { parts: transport.parts, send: sendChoice, close: () => { transport.close(); } };
}

function answeringChat(chunks: readonly unknown[]): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (input, init) => {
    if (pathOf(input) === "/v1/chat") return Promise.resolve(sseStream(chunks));
    return quietBaseline({})(input, init);
  };
}

describe("the clarification revision discipline", () => {
  it("a pick naming the pending revision posts the exact clarification_id", async () => {
    const bodies: string[] = [];
    const gateway = clarifyGateway(bodies, answeringChat(clarifyChunks(2, "second ask")));
    const lane = await openWithClarify(gateway);
    await lane.send("sat", 2);
    lane.close();
    expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({ selected_candidate_ids: ["sat"], clarification_id: 2 });
  });

  it("a pick naming a SUPERSEDED revision never reaches the wire", async () => {
    /* The conversation moved on: revision 1's chips are retired, and a
     * stale submit must not silently substitute the newer question. */
    const bodies: string[] = [];
    const gateway = clarifyGateway(bodies, answeringChat(clarifyChunks(2, "second ask")));
    const lane = await openWithClarify(gateway);
    await lane.send("sat", 1);
    lane.close();
    expect(bodies).toHaveLength(0);
  });

  it("a completed pick clears the pending revision — a repeat submit dies", async () => {
    const bodies: string[] = [];
    const gateway = clarifyGateway(bodies, answeringChat(clarifyChunks(2, "second ask")));
    const lane = await openWithClarify(gateway);
    await lane.send("sat", 2);
    await lane.send("sat", 2);
    lane.close();
    expect(bodies).toHaveLength(1);
  });

  it("a failed pick retains the pending revision so the retry can fire", async () => {
    const bodies: string[] = [];
    let picks = 0;
    const gateway = agentGateway((input, init) => {
      const path = pathOf(input);
      if (path === "/v1/chat" && typeof init?.body === "string" && init.body.includes("pick-")) {
        picks += 1;
        bodies.push(init.body);
        return Promise.resolve(sseStream([{ type: "error", errorText: "upstream died" }]));
      }
      if (path === "/v1/chat") return Promise.resolve(sseStream(clarifyChunks(2, "second ask")));
      return quietBaseline({})(input, init);
    });
    const lane = await openWithClarify(gateway);
    await lane.send("sat", 2);
    await lane.send("sat", 2);
    lane.close();
    expect(picks).toBe(2);
  });
});

describe("the untagged fossil click", () => {
  it("an untagged pick while a revision is pending fires ZERO posts and reports retained", async () => {
    /* The probe: pending revision 2 exists, and a click that names no
     * revision must not silently substitute the newer question — it dies
     * on the client, honestly, before any wire is touched. */
    const bodies: string[] = [];
    const gateway = clarifyGateway(bodies, answeringChat(clarifyChunks(2, "second ask")));
    const lane = await openWithClarify(gateway);
    const verdict = await lane.send("sat", undefined);
    lane.close();
    expect(verdict).toBe("retained");
    expect(bodies).toHaveLength(0);
  });
});

describe("the reload re-arm", () => {
  it("a history snapshot carrying a pending clarification seeds the selection channel", async () => {
    /* The page never reloaded for the fox: the server's open question
     * must answer a post-reload chip click exactly as before. */
    const bodies: string[] = [];
    const history = {
      messages: [
        { role: "user", content: "uji?", created_at: "t" },
        { role: "assistant", content: "Which one?", created_at: "t", response_data: { intent: "clarify", message: "Which one?", data: { clarification_id: 7, candidates: [{ id: "sat", title: "Satou" }, { id: "kum", title: "Kumiko" }] } } },
      ],
      revision: 1, next_offset: null, pending_clarification_id: 7,
    };
    const gateway = agentGateway((input, init) => {
      const path = pathOf(input);
      if (path.includes("/v1/conversations/") && path.endsWith("/messages")) return Promise.resolve(Response.json(history));
      const picked = pickBodiesOf(bodies)(input, init);
      if (picked !== undefined) return Promise.resolve(picked);
      return quietBaseline({})(input, init);
    });
    const readHistory = gateway.readConversationHistory?.bind(gateway);
    if (readHistory === undefined) throw new Error("history lane missing");
    const snapshot = await readHistory(SESSION);
    expect(snapshot.pendingClarification?.clarificationId).toBe(7);
    const transport = await gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    const sendChoice = transport.sendClarificationChoice?.bind(transport);
    if (sendChoice === undefined) throw new Error("selection channel missing");
    await sendChoice("sat", 7);
    transport.close();
    expect(JSON.parse(bodies[0] ?? "{}")).toMatchObject({ clarification_id: 7 });
  });
});
