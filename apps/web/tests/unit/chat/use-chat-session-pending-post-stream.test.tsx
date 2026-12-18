/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { useChatSession } from "../../../src/features/chat/use-chat-session";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { streamText } from "../../msw/chat-stream-base";
import { SSE_HEADERS } from "../../msw/chat-sse";

/* The fallback-attribution lane's own bookkeeping: only the stream answering
 * THIS page's POST may open it, only an unstamped stream may claim through
 * it, and nothing may inherit it — not the next turn, not a refusal, not a
 * stream that ends without an assistant message. Each case posts through the
 * real transport and then reconnects to a STAMPED foreign operation whose
 * stream must never be claimed: `postedTurn()` stays unattributed and the
 * operation stays outside `ownOperations`. */

/** A POST answer the server stamps NOWHERE: no x-operation-id header, no
 * start frame carrying one — exactly what the fallback lane exists for. */
function unstampedAnswer(stream: string, sessionId = "session-native"): Response {
  return new HttpResponse(stream, { headers: { ...SSE_HEADERS, "x-session-id": sessionId } });
}

/** A completed assistant answer without any operation stamp, for the claim-positive control. */
function unstampedCompletion(): string {
  return [
    `data: ${JSON.stringify({ type: "text-start", id: "assistant-unstamped" })}`,
    `data: ${JSON.stringify({ type: "text-delta", id: "assistant-unstamped", delta: "承知しました。" })}`,
    `data: ${JSON.stringify({ type: "text-end", id: "assistant-unstamped" })}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
}

/** An unstamped stream that ends WITHOUT any assistant message: a start-step
 * and an error, nothing more — the lane must close with it. */
function unstampedErrorEnd(): string {
  return [
    "data: {\"type\":\"start-step\"}",
    `data: ${JSON.stringify({ type: "error", errorText: "model failed" })}`,
    "data: [DONE]",
    "",
  ].join("\n\n");
}

/** Serve the stamped foreign operation the reconnect replays: its own start
 * frame names op-foreign, so a claimed lane would be visible immediately. */
function serveForeignReplay() {
  let count = 0;
  server.use(http.get("*/v1/conversations/:sessionId/stream", () => {
    count += 1;
    return new HttpResponse(streamText("search", { sessionId: "session-native" }), {
      headers: { ...SSE_HEADERS, "x-session-id": "session-native", "x-operation-id": "op-foreign" },
    });
  }));
  return { count: () => count };
}

async function postThenReconnect(postResponse: () => Response) {
  server.use(http.post(CHAT_URL, () => postResponse()));
  const view = renderHook(() => useChatSession(CHAT_URL, "session-native"));
  await act(async () => { await view.result.current.sendMessage({ text: "質問" }); });
  await act(async () => { await view.result.current.resumeStream(); });
  return view;
}

it("a follow-up POST inherits nothing: the refusal leaves the lane closed and the replay is never claimed", async () => {
  serveForeignReplay();
  const posts: (() => Response)[] = [() => unstampedAnswer(unstampedCompletion()), () => HttpResponse.json({ error: "busy" }, { status: 500 })];
  server.use(http.post(CHAT_URL, () => (posts.shift() ?? (() => HttpResponse.error()))()));
  const view = renderHook(() => useChatSession(CHAT_URL, "session-native"));
  await act(async () => { await view.result.current.sendMessage({ text: "最初の質問" }); });
  /* The unstamped answer DID claim its own assistant message: the lane works. */
  expect(view.result.current.postedTurn()?.operationId).toBeDefined();
  await act(async () => { await view.result.current.sendMessage({ text: "次の質問" }); });
  expect(view.result.current.lastHttpStatus()).toBe(500);
  await act(async () => { await view.result.current.resumeStream(); });
  /* The foreign replay is NOT the failed turn's answer: nothing may claim it. */
  expect(view.result.current.operationIdOf()).toBe("op-foreign");
  expect(view.result.current.postedTurn()?.operationId).toBeUndefined();
  expect(view.result.current.isOwnOperation("op-foreign")).toBe(false);
});

it("an unstamped stream ending without an assistant message closes its lane: the replay is never claimed", async () => {
  serveForeignReplay();
  const view = await postThenReconnect(() => unstampedAnswer(unstampedErrorEnd()));
  await waitFor(() => { expect(view.result.current.operationIdOf()).toBe("op-foreign"); });
  expect(view.result.current.postedTurn()?.operationId).toBeUndefined();
  expect(view.result.current.isOwnOperation("op-foreign")).toBe(false);
});

it("a claimed unstamped stream stays attributed: the positive control never regresses", async () => {
  serveForeignReplay();
  const view = await postThenReconnect(() => unstampedAnswer(unstampedCompletion()));
  const claimed = view.result.current.postedTurn()?.operationId;
  expect(claimed).toBeDefined();
  expect(view.result.current.isOwnOperation(claimed ?? "")).toBe(true);
});
