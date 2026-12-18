/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { expectAbandonedRequests } from "../../msw/in-flight-requests";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { clarifyOperationLive, clarifyOperationWatch, healthySelectionCatalog } from "./_route-watch";
import { chatSearch, renderChatPage } from "./_chat-page";
import { setLanguages } from "../_i18n";
import { candidateButton, HARUHI_LABEL, messagesHandler, watchPosts } from "./_clarify-guard-fixture";

/**
 * The verdict's first two failure modes, each with the page watching a REAL
 * native replay: a restore whose snapshot predates the verdict, and a verdict
 * that never arrives. Every stream here is a resumed replay — never a turn
 * this page posted — so nothing may treat missing history as a fresh offer.
 */

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a restore whose snapshot caught the operation still running", () => {
  it("re-reads the verdict only once the operation's stream truly ends, never while its headers are still pending", async () => {
    /* The exact r6 order: the page's history read answers immediately with
     * the MID-OPERATION snapshot while the reconnect sits waiting for its
     * response headers. Only the operation ending — driven live through the
     * production harness — may open the one re-read. */
    const live = await clarifyOperationLive("op-live");
    onTestFinished(() => { void live.close(); });
    const count = { reads: 0 };
    server.use(messagesHandler("session-native", () => live.readSnapshot(), count));
    let releaseHeaders: () => void = () => undefined;
    const headersGate = new Promise<void>((resolve) => { releaseHeaders = resolve; });
    server.use(http.get(/\/stream(?:\?.*)?$/u, async () => {
      await headersGate;
      const response = await live.response();
      return new HttpResponse(response.body, { status: response.status, headers: response.headers });
    }));
    renderChatPage(chatSearch({ session: "session-native" }));
    await waitFor(() => { expect(count.reads).toBe(1); }, { timeout: 10_000 });
    /* The verdict read has answered; the stream is still headerless. Any
     * re-read now would consume the one latch with the SAME running verdict. */
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(count.reads).toBe(1);
    const liveClarificationId = await live.drive();
    releaseHeaders();
    await screen.findByRole("button", { name: HARUHI_LABEL }, { timeout: 10_000 });
    const posts: Request[] = [];
    watchPosts(posts, (candidateId) => live.executePick(candidateId, healthySelectionCatalog(), liveClarificationId));
    await waitFor(() => { expect((candidateButton()).disabled).toBe(false); }, { timeout: 10_000 });
    expect(count.reads).toBe(2);
    fireEvent.click(candidateButton());
    await waitFor(() => { expect(posts.length).toBe(1); }, { timeout: 10_000 });
    const body = await posts[0]?.json() as Record<string, unknown>;
    expect(typeof body.clarification_id).toBe("number");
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
    watchPosts(posts, () => Promise.reject(new Error("a read-only card must never post")));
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
    watchPosts(posts, () => Promise.reject(new Error("a read-only card must never post")));
    await waitFor(() => { expect((candidateButton()).disabled).toBe(true); }, { timeout: 10_000 });
    fireEvent.click(candidateButton());
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(posts).toEqual([]);
  }, 30_000);
});
