/** @vitest-environment jsdom */
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { clarifySequenceLive } from "./_route-watch";
import { answerQuestions, ask, candidateButtons, cardStates, observedStates, olderCard, serveLiveLane } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * Remounting the page over the SAME production QueryClient — the shape of
 * Back/Forward, a settings round trip, a full page reload within the cache's
 * lifetime. The publish the first mount wrote is what the second mount reads:
 * never the thirty-second-old snapshot that predates the page's own post, so
 * a new clarification is never locked by it and an old one never re-armed.
 */

async function clickDeadOlderCard(picks: readonly Request[]) {
  fireEvent.click(olderCard());
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(picks).toHaveLength(0);
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

async function mountRestoredThenAskNew(operations: readonly string[]) {
  const live = await clarifySequenceLive([
    { operationId: "op-1", fresh: true },
    { operationId: "op-2", fresh: true },
  ]);
  onTestFinished(() => { void live.close(); });
  await live.drive("op-1");
  serveLiveLane(live);
  const picks: Request[] = [];
  answerQuestions(live, operations, picks);
  const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
  const first = visit.mount();
  await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
  await waitFor(() => { expect(cardStates()).toEqual([false]); }, { timeout: 10_000 });
  await ask("もう一度、別ので");
  await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
  await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
  return { live, picks, visit, first };
}

/** The messages endpoint serving the FIRST read live and holding every later
 * one until `release` — the shape of a refetch that went out before the page's
 * next post but resolves only after the post's answer streamed. */
function holdLaterReads(live: Awaited<ReturnType<typeof clarifySequenceLive>>) {
  let releaseHold: (() => void) | undefined;
  const hold = new Promise<void>((resolve) => { releaseHold = resolve; });
  const state = { reads: 0, release: () => { releaseHold?.(); } };
  server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => {
    state.reads += 1;
    const snapshot = await live.readSnapshot();
    if (state.reads === 1) return HttpResponse.json(snapshot as never);
    await hold;
    return HttpResponse.json(snapshot as never);
  }));
  serveStreamReplays(live);
  return state;
}

/** Every read live: the messages endpoint answers whatever the storage holds. */
function serveStreamReplays(live: Awaited<ReturnType<typeof clarifySequenceLive>>) {
  server.use(http.get(/\/stream(?:\?.*)?$/u, async ({ request }) => {
    const operation = new URL(request.url).searchParams.get("operation_id");
    if (operation === null) return new HttpResponse(null, { status: 204 });
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
}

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
    const live = await clarifySequenceLive([
      { operationId: "op-1", fresh: true },
      { operationId: "op-2", fresh: true },
      { operationId: "op-3", fresh: true },
    ]);
    onTestFinished(() => { void live.close(); });
    await live.drive("op-1");
    const heldReads = holdLaterReads(live);
    const picks: Request[] = [];
    answerQuestions(live, ["op-2", "op-3"], picks);
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const first = visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
    await ask("もう一度、別ので");
    await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    first.unmount();
    visit.mount();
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
    for (const button of candidateButtons().slice(0, -1)) fireEvent.click(button);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(picks).toHaveLength(0);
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
