/** @vitest-environment jsdom */
import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { conversationMessagesHandler } from "../../msw/chat-handlers";
import { hiddenToolOperationWatch, textOpeningOperationWatch } from "./_route-watch";
import { chatSearch, renderChatPage } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * A replay that dies behind its hidden plumbing: the stream opens `start`,
 * `start-step` and the `translate_anime_title` input frames — everything
 * `MessageRow` filters — and the connection drops before any answer frame.
 * The transcript's saved rows are the only answer the visitor has, so the
 * replay must never stand in for them.
 */

const SSE_HEADERS = { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" };

/** Whole SSE frames, from the head through the end of the frame carrying
 * `marker`: a cut inside a frame is a frame the parser never sees. */
function framesThrough(sse: string, marker: string): string {
  const start = sse.indexOf(marker);
  if (start < 0) throw new Error(`the replay never shows ${marker}`);
  const end = sse.indexOf("\n\n", start);
  if (end < 0) throw new Error(`the frame carrying ${marker} never closes`);
  return sse.slice(0, end + 2);
}

/** Frames travel one network chunk at a time; a real drop hits AFTER they
 * have been read, never in the same synchronous flush the request opened
 * with. A synchronous enqueue-then-error delivers nothing at all. */
function droppingBody(head: string): ReadableStream<Uint8Array> {
  const frames = head.split("\n\n").filter((frame) => frame !== "").map((frame) => `${frame}\n\n`);
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const frame of frames) {
        controller.enqueue(new TextEncoder().encode(frame));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      controller.error(new Error("connection lost"));
    },
  });
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a replay dropped after only hidden tool frames", () => {
  it("keeps the saved question and answer beside the interruption", async () => {
    const native = await hiddenToolOperationWatch("op-native", "届かなかった回答");
    onTestFinished(native.close);
    const sse = await (await native.response()).text();
    const head = framesThrough(sse, '"type":"tool-input-available"');
    expect(head).not.toContain('"type":"data-response"');
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => new HttpResponse(droppingBody(head), { headers: SSE_HEADERS })));
    server.use(conversationMessagesHandler("session-native", [
      { role: "user", content: "君の名は。の聖地は？", operation_id: "op-native" },
      { role: "assistant", content: "保存された回答です。", operation_id: "op-native" },
    ]));
    renderChatPage(chatSearch({ session: "session-native" }));
    await waitFor(() => { expect(document.querySelector(".chat-interruption")).toBeTruthy(); }, { timeout: 10_000 });
    expect(screen.queryAllByText("君の名は。の聖地は？").length).toBeGreaterThan(0);
    expect(screen.queryAllByText("保存された回答です。").length).toBeGreaterThan(0);
    expect(sse).toContain("translate_anime_title");
  }, 30_000);

  it("keeps the saved answer when the drop follows a bare text-start", async () => {
    const native = await textOpeningOperationWatch("op-native", "届かなかった回答");
    onTestFinished(native.close);
    const sse = await (await native.response()).text();
    const head = framesThrough(sse, '"type":"text-start"');
    expect(head).not.toContain('"type":"text-delta"');
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => new HttpResponse(droppingBody(head), { headers: SSE_HEADERS })));
    server.use(conversationMessagesHandler("session-native", [
      { role: "user", content: "君の名は。の聖地は？", operation_id: "op-native" },
      { role: "assistant", content: "保存された回答です。", operation_id: "op-native" },
    ]));
    renderChatPage(chatSearch({ session: "session-native" }));
    await waitFor(() => { expect(document.querySelector(".chat-interruption")).toBeTruthy(); }, { timeout: 10_000 });
    expect(screen.queryAllByText("保存された回答です。").length).toBeGreaterThan(0);
  }, 30_000);
});
