/**
 * @vitest-environment jsdom
 */
import { renderHook } from "@testing-library/react";
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { useRecomputeTurn } from "../../../src/features/chat/selection/use-recompute-turn";
import type { ChatSession } from "../../../src/features/chat/use-chat-session";

type ChatStub = Readonly<{
  sendSelectedPoints: ReturnType<typeof vi.fn>;
  status: string;
  error: Error | undefined;
  messages: readonly unknown[];
}>;

function chatStub(status: string, error?: Error, messages: readonly unknown[] = []): ChatStub {
  return { sendSelectedPoints: vi.fn(), status, error, messages };
}

function renderTurn(initial: ChatStub) {
  return renderHook(({ chat }: { chat: ChatStub }) => useRecomputeTurn(chat as unknown as ChatSession), {
    initialProps: { chat: initial },
  });
}

describe("use-recompute-turn", () => {
  it("never fires the bypass with an empty selection", () => {
    const chat = chatStub("ready");
    const { result } = renderTurn(chat);
    act(() => {
      result.current.fire([]);
    });
    expect(chat.sendSelectedPoints).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
    expect(result.current.lastSentIds).toBeUndefined();
  });

  it("refuses to fire while another turn is in flight (shared status gate, W1 #1220)", () => {
    const chat = chatStub("streaming");
    const { result } = renderTurn(chat);
    act(() => {
      result.current.fire(["a", "b"]);
    });
    expect(chat.sendSelectedPoints).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
    expect(result.current.lastSentIds).toBeUndefined();
  });

});

describe("use-recompute-turn settlement", () => {
  it("sends the body, tracks the sent ids, and settles back to idle on success", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderTurn(chat);
    act(() => {
      result.current.fire(["a", "b"]);
    });
    expect(chat.sendSelectedPoints).toHaveBeenCalledExactlyOnceWith({ selected_point_ids: ["a", "b"] });
    expect(result.current.status).toBe("busy");
    rerender({ chat: { ...chat, status: "streaming" } });
    rerender({ chat: { ...chat, status: "ready" } });
    expect(result.current.status).toBe("idle");
    expect(result.current.lastSentIds).toEqual(["a", "b"]);
  });

  it("reports failed on a settled error and clears once a new turn goes active", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderTurn(chat);
    act(() => {
      result.current.fire(["a"]);
    });
    rerender({ chat: { ...chat, status: "submitted" } });
    rerender({ chat: { ...chat, status: "error", error: new Error("boom") } });
    expect(result.current.status).toBe("failed");
    rerender({ chat: { ...chat, status: "submitted" } });
    expect(result.current.status).toBe("idle");
  });

  // Race guard: fire() flips to busy before the SDK reports "submitted". An
  // error instance that was ALREADY exposed when the turn fired is the stale
  // residue errors are (the SDK only clears them on a successful send), never
  // this turn's outcome, so it settles nothing.
  it("ignores the error instance that was already exposed when the turn fired", () => {
    const stale = new Error("stale");
    const chat = chatStub("ready", stale);
    const { result, rerender } = renderTurn(chat);
    act(() => {
      result.current.fire(["a"]);
    });
    rerender({ chat: { ...chat, status: "ready", error: stale } });
    expect(result.current.status).toBe("busy");
  });

  // The inverse of the race guard: an error that appears only after the fire
  // is terminal evidence on its own — an instant refusal completes inside one
  // React batch since `@ai-sdk/react` 4.0.211, so no active render may ever
  // commit for the turn that failed.
  it("settles failed when the refusal completes without any active render", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderTurn(chat);
    act(() => {
      result.current.fire(["a"]);
    });
    rerender({ chat: { ...chat, status: "error", error: new Error("409") } });
    expect(result.current.status).toBe("failed");
  });

});

// Answer evidence is the assistant's voice, not the transcript growing: the
// pick's own user echo already appends past the firing point, and a length
// check alone would read it as the answer and settle a turn the host never
// answered (PRRT_kwDOQfXFOM7GsTTh).
describe("use-recompute-turn answer evidence", () => {
  it("stays busy while only the pick's own user echo sits past the firing point", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderTurn(chat);
    act(() => {
      result.current.fire(["a"]);
    });
    const echoOnly = [{ id: "u-1", role: "user", parts: [] }];
    rerender({ chat: { ...chat, messages: echoOnly } });
    expect(result.current.status).toBe("busy");
  });

  it("settles idle once an assistant message arrives past the firing point", () => {
    const chat = chatStub("ready");
    const { result, rerender } = renderTurn(chat);
    act(() => {
      result.current.fire(["a"]);
    });
    const echoOnly = [{ id: "u-1", role: "user", parts: [] }];
    rerender({ chat: { ...chat, messages: echoOnly } });
    expect(result.current.status).toBe("busy");
    const answer = { id: "a-1", role: "assistant", parts: [{ type: "text", text: "done" }] };
    rerender({ chat: { ...chat, messages: [...echoOnly, answer] } });
    expect(result.current.status).toBe("idle");
  });
});

// The mirror image of the batched refusal: a fast-stream successful answer
// can land in the SAME commit as the busy flip. Here the fake SDK mutates the
// chat synchronously INSIDE the send, so the first busy render already
// carries both the user question and the assistant answer. A firing point
// captured from that render would land after the answer and the turn would
// never settle — the boundary captured before the send, which is what the fix
// wires, is the only one the answer can be measured against (r1 BLOCKER 1
// regression).
describe("use-recompute-turn same-batch success", () => {
  it("settles idle when the SDK answer mutates synchronously inside the same batch", () => {
    const answer = { id: "a-1", role: "assistant", parts: [{ type: "text", text: "done" }] };
    const question = { id: "u-1", role: "user", parts: [] };
    const chat = chatStub("ready");
    const liveMessages: unknown[] = [];
    const mutable = { ...chat, messages: liveMessages as readonly unknown[] };
    mutable.sendSelectedPoints.mockImplementation(() => { liveMessages.push(question, answer); });
    const { result, rerender } = renderTurn(mutable);
    act(() => {
      result.current.fire(["a", "b"]);
    });
    rerender({ chat: mutable });
    expect(result.current.status).toBe("idle");
    expect(result.current.lastSentIds).toEqual(["a", "b"]);
  });
});
