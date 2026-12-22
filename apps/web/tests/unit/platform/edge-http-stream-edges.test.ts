/**
 * SUT: the mid-flight and refusal edges of the agent stream lane — the
 * frames a stream only shows when the upstream degrades: malformed SSE
 * payloads dropped without a ripple, signals that cut the pump mid-frame,
 * and the exact Turnstile-refusal envelopes that must burn the held token
 * so the retry waits for a fresh solve.
 */

import { afterEach, describe, expect, it } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { clearTurnstileToken, currentTurnstileToken, rememberTurnstileToken } from "../../../src/lib/turnstile/token-store";

type EdgeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const SESSION = "11111111-1111-4111-8111-111111111111";

function sseStream(chunks: readonly unknown[]): Response {
  const body = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function gatewayOver(fetchImpl: EdgeFetch) {
  return createEdgeHttpWorkbenchGateway({
    baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
    chatHeaders: (offer) => ({ "x-session-id": offer.sessionId }),
  });
}

function pathOf(input: RequestInfo | URL): string {
  return new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).pathname;
}

/* The baseline trio: a quiet replay stream, an empty transcript, and the
 * chat lane the turn rides — overridden per test. */
function baseline(chatResponse: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>): EdgeFetch {
  return (input, init) => {
    const path = pathOf(input);
    if (path === "/v1/chat") return chatResponse(input, init);
    if (path.endsWith("/messages")) return Promise.resolve(Response.json({ error: {} }, { status: 404 }));
    return Promise.resolve(sseStream([]));
  };
}

async function firstError(parts: AsyncIterable<SessionStreamPartV2>): Promise<SessionStreamPartV2 | undefined> {
  for await (const part of parts) if (part.type === "session_error") return part;
  return undefined;
}

afterEach(() => { clearTurnstileToken(); });

describe("the turnstile refusal ladder burns the held token", () => {
  it("turnstile_required clears the store so the retry re-arms the widget", async () => {
    rememberTurnstileToken("burn-me");
    const gateway = gatewayOver(baseline(() => Promise.resolve(
      Response.json({ error: { code: "turnstile_required", message: "prove yourself" } }, { status: 403 }),
    )));
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    expect(currentTurnstileToken()).toBeUndefined();
    transport.close();
  });

  it("turnstile_failed burns the token the same way — a spent token never retries", async () => {
    rememberTurnstileToken("burn-me-too");
    const gateway = gatewayOver(baseline(() => Promise.resolve(
      Response.json({ error: { code: "turnstile_failed", message: "spent" } }, { status: 403 }),
    )));
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    expect(currentTurnstileToken()).toBeUndefined();
    transport.close();
  });

  it("a refusal without a structured envelope still surfaces as a typed error with the status as its message", async () => {
    const gateway = gatewayOver(baseline(() => Promise.resolve(new Response("oops", { status: 502 }))));
    const transport = await gateway.openSessionStream(SESSION);
    void transport.send("hi");
    const error = await firstError(transport.parts);
    transport.close();
    expect(error).toMatchObject({ type: "session_error", message: "502", retryable: true });
  });
});

/* The queue never self-closes on an empty stream, so silence is asserted
 * as it truly is: within the pump window NOTHING materializes, where a
 * fabricated part would have surfaced in tens of milliseconds. */
async function nothingMaterializes(parts: AsyncIterable<SessionStreamPartV2>, windowMs = 60): Promise<readonly SessionStreamPartV2[]> {
  const iterator = parts[Symbol.asyncIterator]();
  const seen: SessionStreamPartV2[] = [];
  const pull = async (): Promise<void> => {
    const next = await iterator.next();
    if (!next.done) { seen.push(next.value); return pull(); }
    return undefined;
  };
  await Promise.race([pull(), new Promise((resolve) => { setTimeout(resolve, windowMs); })]);
  return seen.filter((part) => part.type !== "fox_stage");
}

describe("the malformed-frame silence", () => {
  it("frames that fail the envelope grammar drop without a ripple in the queue", async () => {
    const malformed = new Response(
      "data: not-json-at-all\n\ndata: {}\n\ndata: [DONE]\n\n",
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
    const gateway = gatewayOver(baseline(() => Promise.resolve(malformed)));
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    const seen = await nothingMaterializes(transport.parts);
    transport.close();
    expect(seen).toEqual([]);
  });

  it("a stream with no body at all never pumps anything", async () => {
    const gateway = gatewayOver(baseline(() => Promise.resolve(new Response(null, { status: 200 }))));
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("hi");
    const seen = await nothingMaterializes(transport.parts);
    transport.close();
    expect(seen).toEqual([]);
  });
});

describe("the mid-stream abort", () => {
  it("closing the lane mid-frame stops the pump — frames written after close never land", async () => {
    /* The writer's own clock drives the frames: the first lands before
     * close, the second is written only after — and must never surface. */
    let write: ((chunk: object) => void) | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const encoder = new TextEncoder();
        write = (chunk) => { controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)); };
      },
    });
    const gateway = gatewayOver(baseline(() => Promise.resolve(new Response(stream, { status: 200 }))));
    const transport = await gateway.openSessionStream(SESSION);
    void transport.send("hi");
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    write?.({ type: "text-delta", id: "response", delta: "first" });
    await new Promise((resolve) => { setTimeout(resolve, 30); });
    transport.close();
    write?.({ type: "text-delta", id: "response", delta: " second" });
    const seen = await nothingMaterializes(transport.parts, 80);
    const assistant = seen.filter((part) => part.type === "assistant_message").map((part) => "text" in part ? part.text : "");
    expect(assistant.some((text) => text.includes("second"))).toBe(false);
    expect(assistant.some((text) => text.includes("first"))).toBe(true);
  });
});
