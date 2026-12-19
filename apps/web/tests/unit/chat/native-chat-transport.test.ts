import { describe, expect, it, vi } from "vitest";
import { createSessionTransport, observedResponse } from "../../../src/features/chat/native-chat-transport";
import type { SessionTracker } from "../../../src/features/chat/native-chat-transport";

/** Chromium hands fetch() responses for null-body statuses (204/205/304) a
 * non-null but empty ReadableStream, where the spec-shaped object would carry
 * `body: null`. Node's own constructor refuses that combination, so the test
 * stamps the stream onto the instance the way Chromium exposes it. */
function chromiumNullBodyResponse(status: number): Response {
  const response = new Response(null, { status });
  Object.defineProperty(response, "body", { value: new ReadableStream<Uint8Array>() });
  return response;
}

function oneChunkStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
      controller.close();
    },
  });
}

describe("observedResponse and the null-body statuses", () => {
  it.each([204, 205, 304])("returns a status %i response with a non-null empty stream untouched, never completing a stream", (status) => {
    const response = chromiumNullBodyResponse(status);
    const ended = vi.fn();
    const observed = observedResponse(response, vi.fn(), ended);
    expect(observed).toBe(response);
    expect(ended).not.toHaveBeenCalled();
  });

  it("still observes a streaming 200 answer through to its stream end", async () => {
    const response = new Response(oneChunkStream(), { status: 200 });
    const ended = vi.fn();
    const activity = vi.fn();
    const observed = observedResponse(response, activity, ended);
    expect(observed).not.toBe(response);
    expect(await observed.text()).toContain("data:");
    expect(ended).toHaveBeenCalledOnce();
    expect(activity).toHaveBeenCalledTimes(2);
  });
});

function trackerRef(): { current: SessionTracker } {
  return {
    current: {
      scope: "chat:s-1",
      id: "s-1",
      draftId: undefined,
      turn: undefined,
      pendingPostStream: false,
      replacedOperationId: undefined,
      operationId: undefined,
      ownOperations: new Set(),
      streamEnds: new Set(),
      streamActivity: 0,
      revision: undefined,
      digest: undefined,
      lastHttpStatus: undefined,
      lastErrorCode: undefined,
      lastQuotaResetsAt: undefined,
    },
  };
}

function controlledStream() {
  let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { ctrl = controller; } });
  const push = (text: string) => { ctrl?.enqueue(new TextEncoder().encode(text)); };
  const close = () => { ctrl?.close(); };
  return { stream, push, close };
}

describe("createSessionTransport stream activity decoupling", () => {
  it("updates ref.current.streamActivity on every raw chunk without calling notifyStreamEnd until flush()", async () => {
    const ref = trackerRef();
    const notifyStreamEnd = vi.fn();
    const { stream, push, close } = controlledStream();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(stream, { status: 200, headers: { "x-operation-id": "op-stream-1", "content-type": "text/event-stream" } }),
    );
    const transport = createSessionTransport("http://localhost:3000/v1/chat", ref, notifyStreamEnd);
    const readPromise = transport.reconnectToStream({ chatId: "chat:s-1" });
    const uiStream = await readPromise;
    const reader = uiStream?.getReader();
    push(": keepalive 1\n\n");
    await Promise.resolve();
    const firstActivity = ref.current.streamActivity;
    expect(firstActivity).toBeGreaterThan(0);
    expect(notifyStreamEnd).not.toHaveBeenCalled();
    push(": keepalive 2\n\n");
    push(": keepalive 3\n\n");
    close();
    if (reader) {
      while (!(await reader.read()).done) { /* drain stream */ }
    }
    expect(ref.current.streamEnds.has("op-stream-1")).toBe(true);
    expect(notifyStreamEnd).toHaveBeenCalledTimes(1);
    fetchSpy.mockRestore();
  });
});
