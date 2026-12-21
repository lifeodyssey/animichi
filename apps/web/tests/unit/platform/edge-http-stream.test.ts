import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import {
  EdgeHttpError,
  GUEST_TOKEN_HEADER,
  MAX_SCREENSHOT_BYTES,
  ScreenshotTooLargeError,
  createEdgeHttpWorkbenchGateway,
  saveRouteIdempotencyKey,
} from "../../../src/platform/workbench/edge-http";
import { createRealWorkerEdge } from "./_real-worker-edge";
import { POINT_A, TEST_DRAFT } from "./fixtures";

function sseFrame(part: SessionStreamPartV2): string {
  return `data: ${JSON.stringify(part)}\n\n`;
}

function chunkedResponse(chunks: readonly Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function tinyChunks(text: string): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += 1) chunks.push(bytes.subarray(offset, offset + 1));
  return chunks;
}

async function readExpected(parts: AsyncIterable<SessionStreamPartV2>, count: number): Promise<SessionStreamPartV2[]> {
  const iterator = parts[Symbol.asyncIterator]();
  const seen: SessionStreamPartV2[] = [];
  while (seen.length < count) {
    const next = await iterator.next();
    if (next.done) break;
    seen.push(next.value);
  }
  return seen;
}

describe("edge-http SSE chunk boundaries", () => {
  it("keeps reading across tiny UTF-8 chunk boundaries and flushes a trailing frame at EOF", async () => {
    const first: SessionStreamPartV2 = { type: "fox_stage", stage: "planning" };
    const second: SessionStreamPartV2 = {
      type: "micro_block",
      block: { kind: "PointHoursNotice", pointId: "a", state: "open", detail: "京都の夜景" },
    };
    const body = sseFrame(first) + `data: ${JSON.stringify(second)}`;
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(chunkedResponse(tinyChunks(body))),
    });
    const transport = await gateway.openSessionStream("s-split");
    const parts = await readExpected(transport.parts, 2);
    const iterator = transport.parts[Symbol.asyncIterator]();
    await expect(iterator.return?.()).resolves.toEqual({ done: true, value: undefined });
    transport.close();
    expect(parts).toEqual([first, second]);
  });

  it("does not terminate the replay queue when a chunk completes no frame", async () => {
    const part: SessionStreamPartV2 = { type: "fox_stage", stage: "curating" };
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(chunkedResponse(tinyChunks(sseFrame(part)))),
    });
    const transport = await gateway.openSessionStream("s-boundary");
    const iterator = transport.parts[Symbol.asyncIterator]();
    const next = await iterator.next();
    transport.close();
    expect(next.done).toBe(false);
    expect(next.value).toEqual(part);
  });
});

describe("edge-http SSE malformed and errored bodies", () => {
  it("ignores malformed frames and ends replay when the body errors", async () => {
    const part: SessionStreamPartV2 = { type: "fox_stage", stage: "planning" };
    const malformed = chunkedResponse(tinyChunks(`data: not-json\n\n${sseFrame(part)}`));
    const first = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(malformed),
    });
    const firstTransport = await first.openSessionStream("s-malformed");
    expect(await readExpected(firstTransport.parts, 1)).toEqual([part]);
    firstTransport.close();

    let pulls = 0;
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulls === 0) {
          pulls += 1;
          controller.enqueue(new TextEncoder().encode(sseFrame(part)));
          return;
        }
        controller.error(new Error("stream broke"));
      },
    });
    const second = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(new Response(broken, { status: 200 })),
    });
    const secondTransport = await second.openSessionStream("s-broken");
    expect(await readExpected(secondTransport.parts, 1)).toEqual([part]);
    for (let tick = 0; tick < 10; tick += 1) await Promise.resolve();
    secondTransport.close();
  });
});

describe("edge-http structured message rejections", () => {
  it("throws a structured error on a rejected message and sends one stable guest token", async () => {
    const seenTokens: string[] = [];
    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      const token = request.headers.get(GUEST_TOKEN_HEADER) ?? "";
      seenTokens.push(token);
      if (request.url.endsWith("/stream")) {
        return Promise.resolve(new Response(sseFrame({ type: "fox_stage", stage: "recognizing" }), { status: 200 }));
      }
      return Promise.resolve(Response.json(
        { error: { code: "invalid_request", message: "bad message" } },
        { status: 400 },
      ));
    };
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl });
    const transport = await gateway.openSessionStream("s-error");
    await expect(transport.send("too long")).rejects.toMatchObject({
      name: "EdgeHttpError",
      status: 400,
      code: "invalid_request",
      serverMessage: "bad message",
    });
    await expect(transport.send("again")).rejects.toBeInstanceOf(EdgeHttpError);
    transport.close();
    expect(seenTokens).toHaveLength(3);
    expect(seenTokens[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set(seenTokens).size).toBe(1);
  });
});

describe("edge-http retry-after and stream-open rejections", () => {
  it("reads Retry-After from a rate-limit rejection envelope", async () => {
    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      if (request.url.endsWith("/stream")) {
        return Promise.resolve(new Response(sseFrame({ type: "fox_stage", stage: "recognizing" }), { status: 200 }));
      }
      return Promise.resolve(Response.json(
        { error: { code: "rate_limited", message: "wait", retry_after_seconds: 9 } },
        { status: 429, headers: { "Retry-After": "9" } },
      ));
    };
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl });
    const transport = await gateway.openSessionStream("s-limited");
    await expect(transport.send("burst")).rejects.toMatchObject({ status: 429, code: "rate_limited", retryAfterSeconds: 9 });
    transport.close();
  });

  it("throws a structured error when the initial stream GET is rejected", async () => {
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => Promise.resolve(Response.json({ error: { code: "forbidden", message: "no" } }, { status: 403 })),
    });
    await expect(gateway.openSessionStream("s-denied")).rejects.toMatchObject({ status: 403, code: "forbidden" });
  });

  it("parses Retry-After from the header when an error body is not JSON", async () => {
    const fetchImpl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      if (request.url.endsWith("/stream")) {
        return Promise.resolve(new Response(sseFrame({ type: "fox_stage", stage: "recognizing" }), { status: 200 }));
      }
      return Promise.resolve(new Response("busy", { status: 429, headers: { "Retry-After": "12" } }));
    };
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl });
    const transport = await gateway.openSessionStream("s-header-limit");
    await expect(transport.send("burst")).rejects.toMatchObject({ status: 429, code: undefined, retryAfterSeconds: 12 });
    transport.close();
  });
});

describe("edge-http configured headers and default fetch", () => {
  it("uses supplied headers and the global fetch by default", async () => {
    const seen: Headers[] = [];
    const withHeaders = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      headers: () => Promise.resolve({ "X-Custom": "yes" }),
      fetchImpl: (input, init) => {
        seen.push(new Request(input, init).headers);
        return Promise.resolve(new Response(sseFrame({ type: "fox_stage", stage: "recognizing" }), { status: 200 }));
      },
    });
    const transport = await withHeaders.openSessionStream("s-headers");
    transport.close();
    expect(seen[0]?.get("X-Custom")).toBe("yes");

    const fetchSpy = vi.fn().mockResolvedValue(new Response(sseFrame({ type: "fox_stage", stage: "recognizing" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const defaultGateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test" });
      const defaultTransport = await defaultGateway.openSessionStream("s-default-fetch");
      expect(await readExpected(defaultTransport.parts, 1)).toEqual([{ type: "fox_stage", stage: "recognizing" }]);
      defaultTransport.close();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("edge-http screenshot payloads", () => {
  it("round-trips a screenshot larger than 512 bytes intact through the real v2 handler", async () => {
    const bytes = Uint8Array.from({ length: 20_001 }, (_, index) => (index * 37) % 256);
    const seen: { dataBase64: string; byteLength: number; mediaType: string }[][] = [];
    const edge = createRealWorkerEdge({
      draft: TEST_DRAFT,
      recognizer: { recognize: (images) => { seen.push([...images]); return [{ point: POINT_A, confidence: 0.8 }]; } },
    });
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: edge.fetchImpl });
    const result = await gateway.recognizeScreenshots([new Blob([bytes], { type: "image/png" })]);
    expect(result.candidates.map((candidate) => candidate.point.id)).toEqual(["a"]);
    expect(seen[0]?.[0]?.byteLength).toBe(bytes.byteLength);
    expect(seen[0]?.[0]?.mediaType).toBe("image/png");
    const decoded = Uint8Array.from(atob(seen[0]?.[0]?.dataBase64 ?? ""), (char) => char.charCodeAt(0));
    expect(decoded).toEqual(bytes);
  });

  it("rejects an oversized screenshot with a typed error before calling the network", async () => {
    let called = false;
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: () => { called = true; return Promise.resolve(new Response("{}")); },
    });
    const oversized = new Blob([new Uint8Array(MAX_SCREENSHOT_BYTES + 1)], { type: "image/png" });
    await expect(gateway.recognizeScreenshots([oversized])).rejects.toBeInstanceOf(ScreenshotTooLargeError);
    expect(called).toBe(false);
  });
});

describe("edge-http swap-safe saveRoute idempotency", () => {
  it("derives distinct keys for ordered point swaps while identical retries collide", () => {
    const original = saveRouteIdempotencyKey("s-1", "Kyoto", ["a", "b"]);
    expect(saveRouteIdempotencyKey("s-1", "Kyoto", ["a", "b"])).toBe(original);
    expect(saveRouteIdempotencyKey("s-1", "Kyoto", ["b", "a"])).not.toBe(original);
  });

  it("creates a fresh route for a same-title swapped route and replays identical saves", async () => {
    const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: edge.fetchImpl });
    const first = await gateway.saveRoute("draft-1", "Kyoto", ["a", "b"]);
    const swapped = await gateway.saveRoute("draft-1", "Kyoto", ["b", "a"]);
    expect(swapped.routeId).not.toBe(first.routeId);
    expect(edge.savedRouteBodies).toEqual([
      { title: "Kyoto", point_ids: ["a", "b"] },
      { title: "Kyoto", point_ids: ["b", "a"] },
    ]);
    const replay = await gateway.saveRoute("draft-1", "Kyoto", ["a", "b"]);
    expect(replay.routeId).toBe(first.routeId);
    expect(edge.savedRouteBodies.slice(0, 2)).toEqual([
      { title: "Kyoto", point_ids: ["a", "b"] },
      { title: "Kyoto", point_ids: ["b", "a"] },
    ]);
  });
});
