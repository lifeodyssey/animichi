/** @vitest-environment jsdom */
import { act, render, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { useChatSession } from "../../../src/features/chat/use-chat-session";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { server } from "../../msw/node";

function controlledSseStream() {
  let ctrl: ReadableStreamDefaultController<Uint8Array> | undefined;
  const stream = new ReadableStream<Uint8Array>({ start(controller) { ctrl = controller; } });
  const push = (chunk: string) => { ctrl?.enqueue(new TextEncoder().encode(chunk)); };
  const close = () => { ctrl?.close(); };
  return { stream, push, close };
}

describe("useChatSession root render isolation on raw byte chunks", () => {
  it("performs zero root re-renders on raw keepalive chunks and notifies once on stream flush", async () => {
    const { stream, push, close } = controlledSseStream();
    let resolveOpened: (() => void) | undefined;
    const opened = new Promise<void>((resolve) => { resolveOpened = resolve; });
    server.use(http.get(`${TEST_ORIGIN}/v1/conversations/s-keepalive/stream`, () => {
      resolveOpened?.();
      return new HttpResponse(stream, { status: 200, headers: { "content-type": "text/event-stream", "x-operation-id": "op-ka-1" } });
    }));
    let renders = 0;
    let latest: ReturnType<typeof useChatSession> | undefined;
    function Probe() {
      renders += 1;
      latest = useChatSession(`${TEST_ORIGIN}/v1/chat`, "s-keepalive", true);
      return null;
    }
    render(<Probe />);
    await opened;
    await waitFor(() => { expect(latest?.streamActivityOf()).toBeGreaterThan(0); });
    const rendersBeforeChunks = renders;
    const activityBeforeChunks = latest?.streamActivityOf() ?? 0;
    act(() => {
      push(": keepalive 1\n\n");
      push(": keepalive 2\n\n");
      push(": keepalive 3\n\n");
    });
    await waitFor(() => { expect(latest?.streamActivityOf()).toBeGreaterThanOrEqual(activityBeforeChunks); });
    expect(renders).toBe(rendersBeforeChunks);
    expect(latest?.streamEndCount).toBe(0);
    act(() => { close(); });
    await waitFor(() => { expect(latest?.streamEndCount).toBe(1); });
    expect(latest?.streamEnded("op-ka-1")).toBe(true);
  });
});
