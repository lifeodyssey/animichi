/** @vitest-environment jsdom */
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { clarifySequenceLive } from "./_route-watch";
import { answerQuestionsAndPicks, ask, candidateButtons, cardStates, observedStates, olderCard } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";
import { holdLaterReads, newestCard, revealTab } from "./_clarify-remount-fixture";

/**
 * The tab-switch path: the production client's automatic `visibilitychange`
 * revalidation is already in flight — frozen at the first clarification's
 * verdict — when the second question's newer offer publishes. Releasing the
 * stale read must not rewind the cache, and the remount must never re-arm
 * the old card.
 */

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a visibility revalidation in flight when the newer offer publishes", () => {
  it("keeps the newest verdict through the rewind and across the remount — the newest card submits, the old one never posts", async () => {
    /* The tab-switch path r8 replayed: the production client's automatic
     * `visibilitychange` revalidation is already in flight — frozen at the
     * first clarification's verdict — when the second question's newer offer
     * publishes. Releasing the stale read must not rewind the cache, and the
     * remount must never re-arm the old card. */
    const live = await clarifySequenceLive([
      { operationId: "op-1", fresh: true },
      { operationId: "op-2", fresh: true },
    ]);
    onTestFinished(() => { void live.close(); });
    const heldReads = holdLaterReads(live);
    const picks: Request[] = [];
    answerQuestionsAndPicks(live, ["op-1", "op-2"], picks);
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const first = visit.mount();
    await ask("ハルヒの聖地");
    await waitFor(() => { expect(cardStates()).toEqual([false]); }, { timeout: 10_000 });
    /* The tab hides and becomes visible again — the full cycle the
     * production client's own focus manager keys its revalidation on, held
     * mid-flight frozen at the 27 verdict. */
    revealTab();
    await waitFor(() => { expect(heldReads.reads).toBe(2); }, { timeout: 10_000 });
    await ask("もう一度、別ので");
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    heldReads.release();
    /* The rewind lands: the cache keeps the NEWEST verdict — the stale
     * read's 27 never replaces the published 81. */
    const newest = await live.pendingClarificationId();
    await waitFor(() => {
      const cached = visit.client.getQueriesData<{ pendingClarificationId?: number | null }>({ queryKey: ["chat", "history"] })
        .map(([, page]) => page?.pendingClarificationId).at(-1);
      expect(cached).toBe(newest);
    }, { timeout: 10_000 });
    first.unmount();
    visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBeGreaterThanOrEqual(1); }, { timeout: 10_000 });
    expect(await observedStates(700)).not.toContainEqual([false, true]);
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    fireEvent.click(olderCard());
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(picks).toHaveLength(0);
    fireEvent.click(newestCard());
    await waitFor(() => { expect(picks).toHaveLength(1); }, { timeout: 10_000 });
    await waitFor(() => { expect(candidateButtons().every((button) => button.disabled)).toBe(true); }, { timeout: 10_000 });
  }, 30_000);
});
