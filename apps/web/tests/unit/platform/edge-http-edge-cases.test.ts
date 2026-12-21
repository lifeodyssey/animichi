import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import {
  GUEST_TOKEN_HEADER,
  GUEST_TOKEN_STORAGE_KEY,
  createEdgeHttpWorkbenchGateway,
} from "../../../src/platform/workbench/edge-http";
import { createRealWorkerEdge } from "./_real-worker-edge";
import { TEST_DRAFT } from "./fixtures";

function sseFrame(part: SessionStreamPartV2): string {
  return `data: ${JSON.stringify(part)}\n\n`;
}

function requestUrl(input: RequestInfo | URL): string {
  if (input instanceof Request) return input.url;
  if (input instanceof URL) return input.href;
  return input;
}

function authFetch(seen: string[]): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (input, init) => {
    seen.push(new Request(input, init).headers.get(GUEST_TOKEN_HEADER) ?? "");
    return Promise.resolve(Response.json({ status: "signed_out" }));
  };
}

describe("edge-http transport and URL fallbacks", () => {
  it("supports default options and relative URLs for an empty base", async () => {
    const seen: string[] = [];
    const fetchStub = (input: RequestInfo | URL): Promise<Response> => {
      seen.push(requestUrl(input));
      return Promise.resolve(Response.json({ status: "signed_out" }));
    };
    vi.stubGlobal("fetch", fetchStub);
    try {
      await createEdgeHttpWorkbenchGateway().readAuthStatus();
      const emptyBase = createEdgeHttpWorkbenchGateway({ baseUrl: "", fetchImpl: fetchStub });
      await emptyBase.readAuthStatus();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(seen).toEqual(["/v1/v2/auth/status", "/v1/v2/auth/status"]);
  });

  it("persists the guest token in the default localStorage when available", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
    });
    const seen: string[] = [];
    try {
      const first = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: authFetch(seen) });
      await first.readAuthStatus();
      const second = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: authFetch(seen) });
      await second.readAuthStatus();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(seen[1]).toBe(seen[0]);
    expect(values.get(GUEST_TOKEN_STORAGE_KEY)).toBe(seen[0]);
  });

  it("closes an already-aborted stream signal and accepts a null replay body", async () => {
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(new Response(null, { status: 200 })),
    });
    const controller = new AbortController();
    controller.abort();
    const aborted = await gateway.openSessionStream("s-aborted", controller.signal);
    aborted.close();
    expect((await aborted.parts[Symbol.asyncIterator]().next()).done).toBe(true);
    const closed = await gateway.openSessionStream("s-closed");
    closed.close();
    expect((await closed.parts[Symbol.asyncIterator]().next()).done).toBe(true);
  });
});

describe("edge-http recognition edge inputs", () => {
  it("returns the fallback clarification for no images and for an empty server answer", async () => {
    const seen: unknown[][] = [];
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: async (input, init) => {
        const body = await new Request(input, init).json() as { screenshots: unknown[] };
        seen.push(body.screenshots);
        return Response.json({ candidates: [] });
      },
      guestToken: "token",
    });
    expect((await gateway.recognizeScreenshots([])).clarification).toContain("could not identify");
    const result = await gateway.recognizeScreenshots([new Blob(["a"]), new Blob(["b"])]);
    expect(result.candidates).toEqual([]);
    expect(result.clarification).toContain("could not identify");
    expect(seen[0]).toHaveLength(2);
  });
});

describe("edge-http stream edge frames", () => {
  it("skips ping/empty/invalid frames and stops pushing after session_expired", async () => {
    const valid = sseFrame({ type: "fox_stage", stage: "planning" });
    const body = `event: ping\n\ndata:\n\ndata: {"type":"fox_stage","stage":"bogus"}\n\n${valid}`;
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(new Response(body, { status: 200 })),
    });
    const transport = await gateway.openSessionStream("s-frames");
    const first = await transport.parts[Symbol.asyncIterator]().next();
    transport.close();
    expect(first.value).toEqual({ type: "fox_stage", stage: "planning" });

    const expired = sseFrame({ type: "session_error", code: "session_expired", message: "gone", retryable: true });
    const expiredGateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(new Response(`${expired}${valid}`, { status: 200 })),
    });
    const expiredTransport = await expiredGateway.openSessionStream("s-expired");
    const iterator = expiredTransport.parts[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ type: "session_error", code: "session_expired" });
    expect((await iterator.next()).done).toBe(true);
    expiredTransport.close();
  });

  it("handles null message bodies and an aborted send signal", async () => {
    let posts = 0;
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: (input) => {
        const request = new Request(input);
        if (request.url.endsWith("/stream")) return Promise.resolve(new Response(null, { status: 200 }));
        posts += 1;
        return Promise.resolve(new Response(sseFrame({ type: "fox_stage", stage: "planning" }), { status: 200 }));
      },
    });
    const transport = await gateway.openSessionStream("s-send");
    transport.close();
    await transport.send("after close");
    expect(posts).toBe(1);

    const nullMessage = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(new Response(null, { status: 200 })),
    });
    const quiet = await nullMessage.openSessionStream("s-quiet");
    await quiet.send("hello");
    quiet.close();
  });
});

describe("edge-http response validation and saved-route point resolution", () => {
  it("rejects invalid response schemas and reads partial error envelopes", async () => {
    const invalid = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(Response.json({ status: "nonsense" })),
    });
    await expect(invalid.readAuthStatus()).rejects.toThrow("Invalid response");

    const envelope = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: (_input, init) => Promise.resolve(init?.method === "DELETE"
        ? Response.json({ error: {} }, { status: 500, headers: { "Retry-After": "soon" } })
        : Response.json({ status: "signed_out" })),
    });
    await expect(envelope.deleteSavedRoute("r-1")).rejects.toMatchObject({
      status: 500, code: undefined, serverMessage: undefined, retryAfterSeconds: undefined,
    });

    let calls = 0;
    const malformed = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => {
        calls += 1;
        return Promise.resolve(Response.json(calls === 1 ? [] : {}, { status: 400 }));
      },
    });
    await expect(malformed.readAuthStatus()).rejects.toMatchObject({ status: 400, code: undefined });
    await expect(malformed.readAuthStatus()).rejects.toMatchObject({ status: 400, code: undefined });
  });

  it("uses recorded point ids when saveRoute omits them and rejects when none exist", async () => {
    const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: edge.fetchImpl, guestToken: "token" });
    await gateway.planGuestItinerary({ pointIds: ["a", "b"] });
    const saved = await gateway.saveRoute("draft-1", "Kyoto");
    expect(saved.pointCount).toBe(2);
    await expect(gateway.saveRoute("missing-draft", "Kyoto")).rejects.toThrow("at least one point ID");
  });
});
