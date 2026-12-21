/**
 * SUT: the agent-chat mode of the edge-http workbench gateway. Behavioral
 * contracts: visitor text posts to `POST /v1/chat` with the canonical
 * session id, per-send turn id and the chat headers source's credentials;
 * the UIMessage answer stream lands in the SAME transport queue as v2 parts
 * (stages, assistant text, drafts, clarify chips, typed failures); and a
 * non-2xx refusal surfaces as an in-band typed error rather than a throw.
 */

import { describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { createRealWorkerEdge } from "./_real-worker-edge";
import { TEST_DRAFT } from "./fixtures";

type EdgeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const SESSION = "11111111-1111-4111-8111-111111111111";

function sseOf(chunks: readonly unknown[]): string {
  return chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
}

function agentStream(chunks: readonly unknown[]): Response {
  return new Response(sseOf(chunks), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function agentGateway(chatAnswer: (request: Request) => Response | Promise<Response>, sent: Request[], chatHeaders?: Record<string, string>) {
  const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
  const fetchImpl: EdgeFetch = async (input, init) => {
    const request = new Request(input, init);
    if (new URL(request.url).pathname === "/v1/chat") {
      sent.push(request.clone());
      return chatAnswer(request);
    }
    return edge.fetchImpl(request);
  };
  const gateway = createEdgeHttpWorkbenchGateway({
    baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
    chatHeaders: (offer) => ({ "x-session-id": offer.sessionId, "x-turn-id": offer.turnId, ...chatHeaders }),
  });
  return { gateway, edge };
}

/* The replay lane emits its own fox_stage noise ahead of the live parts —
 * collect until `count` parts of interest (anything that is not a bare
 * fox_stage) have arrived, so each case reads exactly what the agent turn
 * produced. */
async function collect(transport: { parts: AsyncIterable<SessionStreamPartV2>; close: () => void }, count: number): Promise<SessionStreamPartV2[]> {
  const iterator = transport.parts[Symbol.asyncIterator]();
  const seen: SessionStreamPartV2[] = [];
  while (seen.length < count) {
    const next = await iterator.next();
    if (next.done) break;
    if (next.value.type === "fox_stage") continue;
    seen.push(next.value);
  }
  return seen;
}

describe("the agent-chat turn", () => {
  it("posts the v1 envelope with the canonical session id and turn id, and the fox answer lands as stream parts", async () => {
    const sent: Request[] = [];
    const answer = { intent: "general_qa", message: "宇治はユーフォの舞台です" };
    const { gateway } = agentGateway(() => agentStream([{ type: "data-response", id: "response", data: answer }]), sent);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("宇治の聖地を教えて");
    const parts = await collect(transport, 1);
    transport.close();
    expect(parts[0]).toMatchObject({ type: "assistant_message", text: "宇治はユーフォの舞台です" });
    expect((parts[0] as { messageId: string }).messageId.endsWith("/response")).toBe(true);
    const chat = sent[0];
    expect(chat?.method).toBe("POST");
    expect(chat?.headers.get("x-session-id")).toBe(SESSION);
    expect(chat?.headers.get("x-turn-id")?.startsWith("turn-")).toBe(true);
    const body = await chat?.json() as { messages: { parts: { text: string }[] }[] };
    expect(body.messages[0]?.parts[0]?.text).toBe("宇治の聖地を教えて");
  });

  it("streams text deltas as one growing assistant message", async () => {
    const { gateway } = agentGateway(() => agentStream([
      { type: "text-delta", id: "m-1", delta: "宇治橋" },
      { type: "text-delta", id: "m-1", delta: "へ" },
    ]), []);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    const parts = await collect(transport, 2);
    transport.close();
    expect(parts.map((part) => part.type)).toEqual(["assistant_message", "assistant_message"]);
    expect(parts[0]).toMatchObject({ text: "宇治橋" });
    expect(parts[1]).toMatchObject({ text: "宇治橋へ" });
    /* In-turn updates share one bubble id; cross-turn namespacing is what
     * prefixes it — both parts of the same turn carry the same one. */
    expect((parts[0] as { messageId: string }).messageId).toBe((parts[1] as { messageId: string }).messageId);
  });

  it("plans itinerary answers through the session-scoped door so the draft lands recorded", async () => {
    const answer = { intent: "plan_route", data: { itinerary: { ordered_points: ["a", "b"] } } };
    const { gateway } = agentGateway(() => agentStream([
      { type: "tool-input-start", toolCallId: "t1", toolName: "plan_route" },
      { type: "data-response", id: "response", data: answer },
    ]), []);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("プランして");
    const parts = await collect(transport, 1);
    transport.close();
    const draft = parts.find((part) => part.type === "itinerary_draft");
    expect(draft?.type).toBe("itinerary_draft");
    /* The swap contract behind Devin thread 3: the recorded draft answers
     * an immediate swap with swapped, not a rollback. */
    const swapped = await gateway.swapStop({ sessionId: SESSION, groupId: "a", replacementPointId: "b" });
    expect(swapped.outcome).toBe("swapped");
  });

});

describe("agent-turn failures and clarification", () => {
  it("emits clarify chips for a clarification answer", async () => {
    const answer = { intent: "clarify", message: "どちらですか？", data: { candidates: [
      { id: "2800", title: "ユーフォ1" }, { id: "2967", title: "ユーフォ2" },
    ] } };
    const { gateway } = agentGateway(() => agentStream([{ type: "data-response", id: "response", data: answer }]), []);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("ユーフォ");
    const parts = await collect(transport, 2);
    transport.close();
    const chips = parts.find((part) => part.type === "micro_block");
    expect(chips).toMatchObject({ type: "micro_block", block: { kind: "ClarifyChoiceChips" } });
  });

  it("surfaces stream error chunks and HTTP refusals as typed in-band failures, never throws", async () => {
    const { gateway } = agentGateway(() => agentStream([{ type: "error", errorText: "model down" }]), []);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    const parts = await collect(transport, 1);
    transport.close();
    expect(parts[0]).toEqual({ type: "session_error", code: "upstream_unavailable", message: "model down", retryable: true });
  });

  it("classifies a 429 refusal as rate_limited in-band", async () => {
    const { gateway } = agentGateway(() => Response.json({ error: { code: "anon_quota_exhausted", message: "quota" } }, { status: 429 }), []);
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    const parts = await collect(transport, 1);
    transport.close();
    expect(parts[0]).toMatchObject({ type: "session_error", code: "rate_limited", retryable: true });
  });
});
