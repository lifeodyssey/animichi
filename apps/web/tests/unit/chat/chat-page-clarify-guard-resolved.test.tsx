/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http } from "msw";
import { server } from "../../msw/node";
import { clarifyOperationWatch, crossTurnClarifyWatch } from "./_route-watch";
import { chatNavigationProduction, chatSearch, renderChatPage } from "./_chat-page";
import { setLanguages } from "../_i18n";
import { candidateButton, candidateButtons, HARUHI_LABEL, healthyPick, messagesHandler, replayBytes, watchPosts } from "./_clarify-guard-fixture";

/**
 * The verdict's third failure mode: a card whose offer is already closed
 * this session. Every stream here is a resumed replay — never a turn this
 * page posted — so nothing may treat missing history as a fresh offer.
 */

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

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
    watchPosts(posts, healthyPick(native));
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
    watchPosts(posts, healthyPick(native));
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
