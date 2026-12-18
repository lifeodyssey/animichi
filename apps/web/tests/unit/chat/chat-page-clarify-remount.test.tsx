/** @vitest-environment jsdom */
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { clarifySequenceLive } from "./_route-watch";
import { answerQuestions, ask, candidateButtons, cardStates, observedStates, serveLiveLane } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";
import { clickDeadOlderCard, expectCachedVerdict, expectNewestOnlyLive, mountRestoredThenAskNew, mountThroughSecondOffer, newestCard, olderCardsPostNothing } from "./_clarify-remount-fixture";

/**
 * Remounting the page over the SAME production QueryClient — the shape of
 * Back/Forward, a settings round trip, a full page reload within the cache's
 * lifetime. The publish the first mount wrote is what the second mount reads:
 * never the thirty-second-old snapshot that predates the page's own post, so
 * a new clarification is never locked by it and an old one never re-armed.
 */

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a remount over the same QueryClient after this page posted a newer clarification", () => {
  it("never shows the old card as the interactive one — the publish, not the stale cache, greets the remount", async () => {
    const { picks, visit, first } = await mountRestoredThenAskNew(["op-2"]);
    first.unmount();
    visit.mount();
    /* The failure mode `[false, true]` — the OLD card interactive, the new
     * one locked — must never appear, not even transiently while the verdict
     * re-verifies: the publish already wrote the newest id into the cache the
     * first render reads. */
    await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
    expect(await observedStates(700)).not.toContainEqual([false, true]);
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    await clickDeadOlderCard(picks);
  }, 30_000);

  it("never lets a stale refetch verdict outrank the newest own offer once it has streamed", async () => {
    /* The exact race the kill verdict exists for, replayed honestly: the
     * remount's invalidation refetch is IN FLIGHT — its content frozen at the
     * pre-op-3 storage — while the composer is already unlocked by the stale
     * cache and the visitor asks again. op-3's newer offer streams and
     * publishes, then the frozen read RESOLVES and overwrites the verdict
     * with the older id. Without the kill verdict the superseded card is
     * interactive again and its click posts the dead id. */
    const { live, heldReads, picks, visit, first } = await mountThroughSecondOffer();
    first.unmount();
    const second = visit.mount();
    /* The remount's refetch is now in flight and HELD; the stale cache keeps
     * the composer open, exactly as production's stale-while-revalidate does. */
    await waitFor(() => { expect(heldReads.reads).toBe(2); }, { timeout: 10_000 });
    await waitFor(() => { expect(candidateButtons().length).toBeGreaterThanOrEqual(1); }, { timeout: 10_000 });
    await ask("さらに別ので");
    /* op-3's offer must arrive even while the frozen read is outstanding. */
    await waitFor(() => { expect(cardStates().some((state) => !state)).toBe(true); }, { timeout: 10_000 });
    const beforeRelease = cardStates();
    expect(beforeRelease.filter((state) => !state)).toHaveLength(1);
    heldReads.release();
    /* After the frozen verdict lands, EXACTLY the newest offer stays live:
     * every older card — whichever read or replay carried it — is dead. */
    await waitFor(() => {
      const states = cardStates();
      expect(states.length).toBeGreaterThanOrEqual(2);
      expect(states.filter((state) => !state)).toHaveLength(1);
      expect(states.at(-1)).toBe(false);
    }, { timeout: 10_000 });
    await olderCardsPostNothing(picks);
    /* The verdict the cache holds after the rewind is STILL the newest id —
     * the stale read's older one never lands. */
    await expectCachedVerdict(visit.client, await live.pendingClarificationId());
    /* The decisive second remount — the step r8's repro exposes: the rewind
     * preserved out of the cache, the second mount never offers the old id
     * as the interactive one, and the newest offer submits to a 200. */
    second.unmount();
    visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBeGreaterThanOrEqual(2); }, { timeout: 10_000 });
    await expectNewestOnlyLive();
    await olderCardsPostNothing(picks);
    fireEvent.click(newestCard());
    await waitFor(() => { expect(picks).toHaveLength(1); }, { timeout: 10_000 });
    await waitFor(() => { expect(candidateButtons().every((button) => button.disabled)).toBe(true); }, { timeout: 10_000 });
  }, 30_000);
});

describe("a remount over the same QueryClient with no pick at all", () => {
  it("keeps the very first posted clarification interactive — the empty first read never locks it", async () => {
    const live = await clarifySequenceLive([{ operationId: "op-1", fresh: true }]);
    onTestFinished(() => { void live.close(); });
    /* Nothing exists before the first POST: the restore reads `[0, null, null]`
     * exactly, and that empty verdict is what the thirty-second cache holds. */
    serveLiveLane(live);
    const picks: Request[] = [];
    answerQuestions(live, ["op-1"], picks);
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const first = visit.mount();
    await ask("ハルヒの聖地");
    await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
    await waitFor(() => { expect(cardStates()).toEqual([false]); }, { timeout: 10_000 });
    /* Unmount immediately, remount over the SAME client: the publish — not
     * any test-side invalidation — is what the second mount reads, so the
     * card is interactive from the first frame instead of locked behind the
     * pre-post empty verdict. */
    first.unmount();
    visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
    const seen = await observedStates(700);
    expect(seen).not.toContainEqual([true]);
    await waitFor(() => { expect(cardStates()).toEqual([false]); }, { timeout: 10_000 });
  }, 30_000);
});
