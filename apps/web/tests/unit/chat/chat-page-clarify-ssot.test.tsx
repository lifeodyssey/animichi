/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL, conversationMessagesHandler } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { sseResponse } from "../../msw/chat-sse";
import { clarifyOperationWatch, proseOperationWatch } from "./_route-watch";
import { chatSearch, renderChatPage } from "./_chat-page";
import { setLanguages } from "../_i18n";
import type { HistoryRowFixture } from "../../msw/chat-handlers";

/**
 * The server's `pending_clarification_id` is the ONE verdict every clarify
 * card answers to — never the row's age. `native-selection.ts` commits a
 * successful pick without opening a new model operation, so a reopened
 * conversation's replay keeps offering the ORIGINAL clarify card after its
 * id closed, and only the verdict tells that card from a live offer.
 */

/* The server projection keeps only the original title — no translation
 * rides the clarify card. */
const HARUHI_LABEL = "涼宮ハルヒの憂鬱";

function clarifyRows(clarificationId: number): readonly HistoryRowFixture[] {
  return [
    { role: "user", content: "ハルヒの聖地", operation_id: "op-clarify" },
    { role: "assistant", content: "どちらの作品ですか？", operation_id: "op-clarify", response_data: {
      intent: "clarify", success: true, status: "ok", message: "どちらの作品ですか？",
      data: { reason: "anime_ambiguity", clarification_id: clarificationId, candidates: [
        { id: "115908", title: "涼宮ハルヒの憂鬱" },
        { id: "117696", title: "長門有希ちゃんの消失" },
      ] },
    } },
  ];
}

function historyWithVerdict(rows: readonly HistoryRowFixture[], pendingClarificationId: number | null) {
  return http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, () =>
    HttpResponse.json({
      messages: rows.map((row, index) => ({
        role: row.role, content: row.content, response_data: row.response_data ?? null,
        created_at: `2026-08-01T00:00:${String(index).padStart(2, "0")}Z`,
        ...(row.operation_id === undefined ? {} : { operation_id: row.operation_id }),
      })),
      revision: rows.length, next_offset: null, pending_clarification_id: pendingClarificationId,
    }));
}

function watchPosts(posts: Request[]) {
  server.use(http.post(CHAT_URL, ({ request }) => {
    posts.push(request.clone());
    return sseResponse('data: {"type":"error","errorText":"unused"}\n\n');
  }));
}

function optionButton(): HTMLElement {
  return screen.getByRole("button", { name: HARUHI_LABEL });
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

async function openClarifyReplay(verdict: (id: number) => number | null) {
  const native = await clarifyOperationWatch("op-clarify");
  onTestFinished(() => { void native.close(); });
  server.use(http.get(/\/stream(?:\?.*)?$/u, () => native.response()));
  server.use(historyWithVerdict(clarifyRows(native.clarificationId), verdict(native.clarificationId)));
  renderChatPage(chatSearch({ session: "session-native" }));
  await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
  return native;
}

describe("the replayed offer the server still holds open", () => {
  it("lets its candidates send a pick under the verdict's own id", async () => {
    const native = await openClarifyReplay((id) => id);
    const posts: Request[] = [];
    watchPosts(posts);
    await waitFor(() => { expect((optionButton() as HTMLButtonElement).disabled).toBe(false); }, { timeout: 10_000 });
    fireEvent.click(optionButton());
    await waitFor(() => { expect(posts.length).toBe(1); }, { timeout: 10_000 });
    const body = await posts[0]?.json() as Record<string, unknown>;
    expect(body.clarification_id).toBe(native.clarificationId);
    expect(body.selected_candidate_ids).toEqual(["115908"]);
  }, 30_000);

  it("stays clickable when the replay dies before its first frame", async () => {
    const native = await clarifyOperationWatch("op-clarify");
    onTestFinished(() => { void native.close(); });
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => new HttpResponse(new ReadableStream<Uint8Array>({
      start(controller) { controller.error(new Error("connection lost")); },
    }), { headers: { "content-type": "text/event-stream" } })));
    server.use(historyWithVerdict(clarifyRows(native.clarificationId), native.clarificationId));
    renderChatPage(chatSearch({ session: "session-native" }));
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    expect((optionButton() as HTMLButtonElement).disabled).toBe(false);
  }, 30_000);
});

describe("the replayed offer a successful pick already closed", () => {
  it("is read-only and can never send its stale id again", async () => {
    const native = await openClarifyReplay(() => null);
    expect(native.clarificationId).toBeGreaterThan(0);
    const posts: Request[] = [];
    watchPosts(posts);
    await waitFor(() => { expect((optionButton() as HTMLButtonElement).disabled).toBe(true); }, { timeout: 10_000 });
    fireEvent.click(optionButton());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(posts).toEqual([]);
  }, 30_000);
});

describe("the offer a later plain-prose turn never resolved", () => {
  it("keeps its transcript card clickable with the verdict's id", async () => {
    const native = await clarifyOperationWatch("op-clarify");
    onTestFinished(() => { void native.close(); });
    const followUp = await proseOperationWatch("op-followup", "別のおはなしです。");
    onTestFinished(() => { void followUp.close(); });
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => followUp.response()));
    server.use(historyWithVerdict([
      ...clarifyRows(native.clarificationId),
      { role: "user", content: "ついでの質問", operation_id: "op-followup" },
      { role: "assistant", content: "別のおはなしです。", operation_id: "op-followup" },
    ], native.clarificationId));
    const posts: Request[] = [];
    renderChatPage(chatSearch({ session: "session-native" }));
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    watchPosts(posts);
    expect((optionButton() as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(optionButton());
    await waitFor(() => { expect(posts.length).toBe(1); }, { timeout: 10_000 });
    const body = await posts[0]?.json() as Record<string, unknown>;
    expect(body.clarification_id).toBe(native.clarificationId);
  }, 30_000);
});

describe("a settled row whose verdict never arrived", () => {
  it("stays read-only rather than guessing", async () => {
    const native = await clarifyOperationWatch("op-clarify");
    onTestFinished(() => { void native.close(); });
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => native.response()));
    server.use(conversationMessagesHandler("session-native", [...clarifyRows(native.clarificationId)]));
    renderChatPage(chatSearch({ session: "session-native" }));
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    expect((optionButton() as HTMLButtonElement).disabled).toBe(true);
  }, 30_000);
});
