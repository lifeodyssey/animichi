/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL, conversationMessagesHandler } from "../../msw/chat-handlers";
import { proseOperationWatch } from "./_route-watch";
import { chatSearch, renderChatPage } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * A reopened conversation whose clarification was answered turns ago: the old
 * clarify card replays as a settled transcript row. Its candidates belong to
 * a clarification revision the host closed with the answer, so the row is
 * evidence — never a live pick channel.
 */

const HARUHI = { id: "115908", title: "涼宮ハルヒの憂鬱", title_cn: "凉宫春日的忧郁" };
const YUKI = { id: "117696", title: "長門有希ちゃんの消失" };
const HARUHI_LABEL = "涼宮ハルヒの憂鬱(凉宫春日的忧郁)";

function clarifyData(): Record<string, unknown> {
  return {
    intent: "clarify", success: true, status: "ok", message: "どちらの作品ですか？",
    data: { reason: "anime_ambiguity", clarification_id: 4, candidates: [HARUHI, YUKI] },
  };
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a reopened conversation whose clarification was long since answered", () => {
  it("shows the old clarify card read-only: no candidate click can send its stale id", async () => {
    const native = await proseOperationWatch("op-reply", "西宮をめぐる一日です。");
    onTestFinished(native.close);
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => native.response()));
    const posts: Request[] = [];
    server.use(http.post(CHAT_URL, ({ request }) => { posts.push(request.clone()); return new HttpResponse(null, { status: 500 }); }));
    server.use(conversationMessagesHandler("session-native", [
      { role: "user", content: "ハルヒの聖地", operation_id: "op-clarify" },
      { role: "assistant", content: "どちらの作品ですか？", response_data: clarifyData(), operation_id: "op-clarify" },
      { role: "user", content: "涼宮ハルヒの憂鬱", operation_id: "op-reply" },
      { role: "assistant", content: "西宮をめぐる一日です。", operation_id: "op-reply" },
    ]));
    renderChatPage(chatSearch({ session: "session-native" }));
    const option = await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    await waitFor(() => { expect(screen.queryAllByText("西宮をめぐる一日です。").length).toBeGreaterThan(0); }, { timeout: 10_000 });
    expect((option as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(option);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(posts).toEqual([]);
  }, 30_000);
});
