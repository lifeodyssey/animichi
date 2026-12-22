/**
 * SUT: Probes 4A and 4B — the mount's history discipline: hydration and
 * the active-run reconnect execute exactly one read whether they overlap
 * or sequence, a live turn invalidates the mount snapshot, and a paginated
 * anonymous reload never resends the spent single-use Turnstile token.
 */

import { describe, expect, it } from "vitest";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import type { ConversationHistorySnapshot } from "../../../src/platform/ports";
import { SESSION, flushMicrotasks, pathOf, sseStream } from "./agent-lane-fixture";

function historyOf(gateway: { readonly readConversationHistory?: (sessionId: string, signal?: AbortSignal) => Promise<ConversationHistorySnapshot> }): (sessionId: string) => Promise<ConversationHistorySnapshot> {
  const read = gateway.readConversationHistory?.bind(gateway);
  if (read === undefined) throw new Error("history lane missing");
  return read;
}

describe("Probe 4A: the sequential eviction never double-reads", () => {
  it("hydration settling BEFORE the replay opens still shares one GET", async () => {
    /* The exact probe: the replay stream's headers arrive LATE, so the
     * hydration read has fully resolved — and been evicted from the
     * in-flight map — before the active-run attach ever asks. The mount
     * snapshot must answer that second ask from memory: one GET total. */
    let historyGets = 0;
    let openReplay: (response: Response) => void = () => undefined;
    const replayGate = new Promise<Response>((done) => { openReplay = () => { done(sseStream([])); }; });
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const path = pathOf(input);
      if (path.includes("/v1/conversations/") && path.includes("/messages")) {
        historyGets += 1;
        return Response.json({ messages: [], revision: 0, next_offset: null });
      }
      if (path.includes("/v1/v2/sessions/") && init?.method !== "POST") return replayGate;
      return sseStream([]);
    };
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
      chatHeaders: () => ({ "x-turnstile": "single-use-token" }),
    });
    const opening = gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    /* Hydration alone, fully settled, BEFORE the replay gate opens. */
    await historyOf(gateway)(SESSION);
    expect(historyGets).toBe(1);
    openReplay(sseStream([]));
    const transport = await opening;
    await flushMicrotasks();
    transport.close();
    expect(historyGets).toBe(1);
  });

});

describe("the post-close read never re-populates the cache", () => {
  it("a read in flight at close settles WITHOUT writing — the next read hits the network", async () => {
    /* The minor: `close()` invalidates the snapshot, but the read that
     * was already traveling writes its result on settle, resurrecting
     * exactly what the close killed. The epoch guard must drop it. */
    let historyGets = 0;
    let releaseRead: (response: Response) => void = () => undefined;
    const readGate = new Promise<Response>((done) => { releaseRead = done; });
    const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
      const path = pathOf(input);
      if (path.includes("/v1/conversations/") && path.includes("/messages")) {
        historyGets += 1;
        if (historyGets === 1) {
          await Promise.resolve();
          return readGate;
        }
        await Promise.resolve();
        return Response.json({ messages: [], revision: 0, next_offset: null });
      }
      return sseStream([]);
    };
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl, chatMode: "agent", chatHeaders: () => ({}),
    });
    const transport = await gateway.openSessionStream(SESSION);
    const readHistory = historyOf(gateway);
    const pending = readHistory(SESSION);
    await flushMicrotasks();
    /* Close BEFORE the read settles: the invalidation must outlive the
     * in-flight read, not be overwritten by it. */
    transport.close();
    releaseRead(Response.json({ messages: [], revision: 0, next_offset: null }));
    await pending;
    await flushMicrotasks();
    expect(historyGets).toBe(1);
    await readHistory(SESSION);
    expect(historyGets).toBe(2);
  });
});

describe("the mount snapshot invalidation", () => {
  it("a live turn invalidates the mount snapshot — the next read hits the network", async () => {
    let historyGets = 0;
    const fetchImpl = async (input: RequestInfo | URL): Promise<Response> => {
      const path = pathOf(input);
      if (path.includes("/v1/conversations/") && path.includes("/messages")) {
        historyGets += 1;
        await Promise.resolve();
        return Response.json({ messages: [], revision: 0, next_offset: null });
      }
      return sseStream([]);
    };
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl, chatMode: "agent", chatHeaders: () => ({}),
    });
    await historyOf(gateway)(SESSION);
    const transport = await gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    await transport.send("moved on");
    await flushMicrotasks();
    transport.close();
    await historyOf(gateway)(SESSION);
    expect(historyGets).toBe(2);
  });
});

describe("Probe 4B: the paginated anonymous reload burns the token once", () => {
  it("the single-use token rides ONLY page one — both pages pass the strict verifier", async () => {
    /* The strict cross-isolate double: verifying a token that was already
     * spent answers 403, because siteverify accepts it exactly once and a
     * different isolate never saw the first verification. */
    const spent = new Set<string>();
    const tokenPages: (string | null)[] = [];
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const path = pathOf(input);
      if (!path.includes("/v1/conversations/")) return await Promise.resolve(sseStream([]));
      const headers = new Headers(init?.headers);
      const token = headers.get("cf-turnstile-response");
      if (token !== null) {
        if (spent.has(token)) return Response.json({ error: { code: "turnstile_failed" } }, { status: 403 });
        spent.add(token);
      }
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const offset = Number(url.searchParams.get("offset") ?? "0");
      tokenPages.push(token);
      const rows = offset === 0
        ? Array.from({ length: 100 }, (_, index) => ({ role: "user", content: `row-${String(index)}`, created_at: "t" }))
        : [{ role: "user", content: "tail", created_at: "t" }];
      return Response.json({ messages: rows, revision: 1, next_offset: offset === 0 ? 100 : null });
    };
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
      chatHeaders: () => ({ "cf-turnstile-response": "single-use-token" }),
    });
    const snapshot = await historyOf(gateway)(SESSION);
    expect(snapshot.messages).toHaveLength(101);
    expect(spent.size).toBe(1);
    expect(tokenPages[0]).toBe("single-use-token");
    expect(tokenPages[1]).toBeNull();
  });
});
