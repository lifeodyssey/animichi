/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { expectAbandonedRequests } from "../../msw/in-flight-requests";
import { CHAT_URL, streamText } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { sseResponse } from "../../msw/chat-sse";
import { clarifyOperationInFlight, clarifyOperationWatch, crossTurnClarifyWatch } from "./_route-watch";
import { chatNavigationProduction, chatSearch, renderChatPage } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * The verdict's three failure modes, each with the page watching a REAL
 * native replay: a restore whose snapshot predates the verdict, a verdict
 * that never arrives, and a card whose offer is already closed this session.
 * Every stream here is a resumed replay — never a turn this page posted — so
 * nothing may treat missing history as a fresh offer.
 */

const HARUHI_LABEL = "涼宮ハルヒの憂鬱";

type Snapshot = Awaited<ReturnType<typeof clarifyOperationInFlight>>["finalSnapshot"];

function messagesHandler(sessionId: string, serve: () => Promise<Snapshot> | Snapshot, count?: { reads: number }) {
  return http.get(`${TEST_ORIGIN}/v1/conversations/${sessionId}/messages`, async () => {
    if (count) count.reads += 1;
    return HttpResponse.json(await serve() as never);
  });
}

/* The pick's turn must COMPLETE for the success verdict to land: the search
 * recording is a complete valid stream, so the settle watcher sees the turn
 * go active and return error-free. The response echoes the conversation it
 * answered in, the way the selection endpoint names its own session. */
function watchPosts(posts: Request[]) {
  server.use(http.post(CHAT_URL, ({ request }) => {
    posts.push(request.clone());
    const sessionId = request.headers.get("x-session-id") ?? "session-native";
    return sseResponse(streamText("search", { sessionId }), { extraHeaders: { "x-session-id": sessionId } });
  }));
}

/** One recorded replay, served byte-identically however often the page
 * reconnects: the native edge projects the same committed operation into
 * every resume read, so the bytes never depend on which read arrived first. */
function replayBytes(make: () => Promise<Response>): () => Promise<HttpResponse<ReadableStream<Uint8Array>>> {
  let bytes: Promise<string> | undefined;
  return async () => {
    bytes ??= (await make()).text();
    return sseResponse(await bytes);
  };
}

function candidateButtons(): HTMLButtonElement[] {
  return screen.getAllByRole<HTMLButtonElement>("button", { name: HARUHI_LABEL });
}

function candidateButton(index = 0): HTMLButtonElement {
  const button = candidateButtons()[index];
  if (!button) throw new Error("no candidate rendered");
  return button;
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a restore whose snapshot caught the operation still running", () => {
  it("unlocks the clarify card once the stream settles and the verdict is re-read", async () => {
    const native = await clarifyOperationInFlight("op-live");
    onTestFinished(() => { void native.close(); });
    const count = { reads: 0 };
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => native.response()));
    server.use(messagesHandler("session-native", () => count.reads === 1 ? native.runningSnapshot : native.finalSnapshot, count));
    renderChatPage(chatSearch({ session: "session-native" }));
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    await waitFor(() => { expect(count.reads).toBeGreaterThanOrEqual(2); }, { timeout: 10_000 });
    const posts: Request[] = [];
    watchPosts(posts);
    await waitFor(() => { expect((candidateButton()).disabled).toBe(false); }, { timeout: 10_000 });
    fireEvent.click(candidateButton());
    await waitFor(() => { expect(posts.length).toBe(1); }, { timeout: 10_000 });
    const body = await posts[0]?.json() as Record<string, unknown>;
    expect(body.clarification_id).toBe(native.clarificationId);
  }, 30_000);

  it("never re-reads history for a replay whose snapshot was already final", async () => {
    const native = await clarifyOperationWatch("op-settled");
    onTestFinished(() => { void native.close(); });
    const count = { reads: 0 };
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => native.response()));
    server.use(messagesHandler("session-native", () => ({
      messages: [], revision: 1, next_offset: null, pending_clarification_id: native.clarificationId,
      run: { run_id: "op-settled", status: "succeeded" },
    }), count));
    renderChatPage(chatSearch({ session: "session-native" }));
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    await waitFor(() => { expect((candidateButton()).disabled).toBe(false); }, { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(count.reads).toBe(1);
  }, 30_000);
});

describe("a replayed card whose verdict never arrives", () => {
  function closedOfferHarness() {
    return clarifyOperationWatch("op-closed").then((native) => {
      onTestFinished(() => { void native.close(); });
      server.use(http.get(/\/stream(?:\?.*)?$/u, () => native.response()));
      return native;
    });
  }

  it("stays read-only while the history read is still pending", async () => {
    await closedOfferHarness();
    expectAbandonedRequests(1);
    server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, () => new Promise<HttpResponse<never>>(() => undefined)));
    renderChatPage(chatSearch({ session: "session-native" }));
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    const posts: Request[] = [];
    watchPosts(posts);
    expect((candidateButton()).disabled).toBe(true);
    fireEvent.click(candidateButton());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(posts).toEqual([]);
  }, 30_000);

  it("stays read-only when the history read fails", async () => {
    const native = await closedOfferHarness();
    expect(native.clarificationId).toBeGreaterThan(0);
    server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, () => HttpResponse.json({ error: "down" }, { status: 500 })));
    renderChatPage(chatSearch({ session: "session-native" }));
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    const posts: Request[] = [];
    watchPosts(posts);
    await waitFor(() => { expect((candidateButton()).disabled).toBe(true); }, { timeout: 10_000 });
    fireEvent.click(candidateButton());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(posts).toEqual([]);
  }, 30_000);
});

async function staysClosed(button: HTMLButtonElement, posts: readonly Request[]): Promise<void> {
  await waitFor(() => { expect(button.disabled).toBe(true); }, { timeout: 10_000 });
  fireEvent.click(button);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(posts).toHaveLength(1);
}

describe("a clarification this session already resolved", () => {
  it("closes the same id on every card the moment the pick succeeds", async () => {
    const native = await crossTurnClarifyWatch("op-a", "op-b");
    onTestFinished(() => { void native.close(); });
    server.use(http.get(/\/stream(?:\?.*)?$/u, () => native.response()));
    const picks: Request[] = [];
    server.use(messagesHandler("session-native", () => picks.length === 0 ? native.firstSnapshot : { ...native.firstSnapshot, pending_clarification_id: null }));
    renderChatPage(chatSearch({ session: "session-native" }));
    await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
    const posts: Request[] = picks;
    watchPosts(posts);
    await waitFor(() => { expect(candidateButtons().every((button) => !button.disabled)).toBe(true); }, { timeout: 10_000 });
    const firstCardButton = candidateButton();
    fireEvent.click(firstCardButton);
    await waitFor(() => { expect(posts.length).toBe(1); }, { timeout: 10_000 });
    const body = await posts[0]?.json() as Record<string, unknown>;
    expect(body.clarification_id).toBe(native.clarificationId);
    const secondCardButton = candidateButtons().find((button) => button !== firstCardButton) ?? candidateButton(1);
    await staysClosed(secondCardButton, posts);
  }, 30_000);

  it("stays read-only across an immediate unmount and remount on the production cache", async () => {
    const native = await clarifyOperationWatch("op-pick");
    onTestFinished(() => { void native.close(); });
    server.use(http.get(/\/stream(?:\?.*)?$/u, replayBytes(() => native.response())));
    /* The verdict read keeps answering with the STALE id — the 30-second
     * production cache would serve it on the remount — so only the
     * resolution's own cache write can keep the card closed. */
    const picks: Request[] = [];
    server.use(messagesHandler("session-native", () => ({
      messages: [], revision: 1, next_offset: null,
      pending_clarification_id: native.clarificationId,
      run: { run_id: "op-pick", status: "succeeded" },
    })));
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const first = visit.mount();
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    const posts: Request[] = picks;
    watchPosts(posts);
    await waitFor(() => { expect((candidateButton()).disabled).toBe(false); }, { timeout: 10_000 });
    fireEvent.click(candidateButton());
    await waitFor(() => { expect(posts.length).toBe(1); }, { timeout: 10_000 });
    await waitFor(() => { expect((candidateButton()).disabled).toBe(true); }, { timeout: 10_000 });
    first.unmount();
    visit.mount();
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    /* Assert only once the resumed stream has SETTLED: while it is still
     * arriving the in-flight send lock disables every control anyway, which
     * would certify nothing about the resolution. */
    await waitFor(() => { expect(screen.getByRole<HTMLTextAreaElement>("textbox").disabled).toBe(false); }, { timeout: 10_000 });
    expect((candidateButton()).disabled).toBe(true);
    fireEvent.click(candidateButton());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(posts).toHaveLength(1);
  }, 30_000);
});
