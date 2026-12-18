import { describe, expect, it, vi } from "vitest";
import { observedResponse } from "../../../src/features/chat/native-chat-transport";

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
