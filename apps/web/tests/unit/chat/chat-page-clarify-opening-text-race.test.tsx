/** @vitest-environment jsdom */
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { CHAT_URL } from "../../msw/chat-handlers";
import { healthySelectionCatalog, openingTextRaceLive } from "./_route-watch";
import type { OpeningTextRaceLive } from "./_route-watch";
import { ask, candidateButtons, cardStates, observedStates, olderCard } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * The exact rewind the opening prose enables: the follow-up operation's
 * assistant message carries its opening TEXT on the same operation id with
 * `response_data: null`, committed while the tool's catalog read is still
 * parked — before the clarify answer exists. A visibility refetch reading
 * that mid-operation snapshot lands AFTER the newer verdict publishes, and
 * its bytes alone can never prove they postdate the publish: only the
 * operation's committed STRUCTURED answer is evidence. Without it the stale
 * verdict rewinds the cache, the remount re-arms the dead card, and its
 * click posts an id the server already superseded.
 */

function newestCard(): HTMLButtonElement {
  const card = candidateButtons().at(-1);
  if (card === undefined) throw new Error("no newest card rendered");
  return card;
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

/** The tab-return the production client's focus manager revalidates on. */
function revealTab() {
  fireEvent(window, new Event("visibilitychange"));
}

/** The production gateway's reconnect: a bare GET resolves to the lane's
 * current or most recent operation, answering 204 only while nothing exists. */
function serveStreamReplays(live: OpeningTextRaceLive) {
  server.use(http.get(/\/stream(?:\?.*)?$/u, async ({ request }) => {
    const operation = new URL(request.url).searchParams.get("operation_id") ?? await live.latestOperation();
    if (operation === undefined) return new HttpResponse(null, { status: 204 });
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
}

interface HeldReads {
  readonly reads: number;
  /** The snapshot the SECOND read captured at REQUEST time — frozen before
   * the publish, exactly the bytes it will deliver after the release. */
  readonly captured: { messages?: { role?: string; operation_id?: string; response_data?: unknown }[]; pending_clarification_id?: number | null } | undefined;
  readonly release: () => void;
}

/** The messages endpoint holding exactly the SECOND read until `release` —
 * its snapshot frozen at REQUEST time, so the race is decided by when the
 * read began, not by when the test lets it through. Every LATER read flows
 * immediately: the visibility refetch alone must be the one racing byte
 * stream, or a younger read landing first would overwrite the rewind the
 * test exists to expose. */
function holdSecondRead(live: OpeningTextRaceLive): HeldReads {
  let releaseHold: (() => void) | undefined;
  const hold = new Promise<void>((resolve) => { releaseHold = resolve; });
  const state = { reads: 0, captured: undefined as HeldReads["captured"], release: () => { releaseHold?.(); } };
  server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => {
    state.reads += 1;
    const snapshot = await live.readSnapshot();
    if (state.reads !== 2) return HttpResponse.json(snapshot as never);
    state.captured = snapshot as never;
    await hold;
    return HttpResponse.json(snapshot as never);
  }));
  return state;
}

/** The page's questions become the lane's operations IN FLIGHT: the POST
 * answers the live stream immediately — the operation finishes whenever its
 * catalog read unblocks, exactly as the host serves it. Picks execute. */
function answerQuestionsLive(live: OpeningTextRaceLive, operations: readonly string[], picks: Request[]) {
  const pending = [...operations];
  server.use(http.post(CHAT_URL, async ({ request }) => {
    const body = await request.clone().json() as { clarification_id?: number | null };
    if (body.clarification_id !== undefined) {
      picks.push(request.clone());
      const pick = await live.executePick("115908", body.clarification_id ?? 0, healthySelectionCatalog());
      return new HttpResponse(await pick.bytes(), { headers: pick.headers });
    }
    const operation = pending.shift();
    if (operation === undefined) return HttpResponse.json({ error: "unscripted question" }, { status: 500 });
    await live.begin(operation);
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
}

interface RaceVisit {
  readonly live: OpeningTextRaceLive;
  readonly heldReads: HeldReads;
  readonly picks: Request[];
  readonly visit: ReturnType<typeof chatNavigationProduction>;
  readonly first: { unmount: () => void };
}

/** Round one plus the second question up to the parked catalog read: the
 * transcript ends in op-2's opening prose with `response_data: null` while
 * the verdict is still the first offer's — the exact stale shape. */
async function stageParkedProse(race: RaceVisit): Promise<number | undefined> {
  await ask("ハルヒの聖地");
  await waitFor(() => { expect(cardStates()).toEqual([false]); }, { timeout: 10_000 });
  const verdictA = await race.live.pendingClarificationId();
  race.live.pauseNextCatalogRequest();
  await ask("もう一度、別ので");
  await waitFor(async () => {
    const snapshot = await race.live.readSnapshot();
    const last = snapshot.messages.at(-1);
    expect(last?.operation_id).toBe("op-2");
  }, { timeout: 10_000 });
  return verdictA;
}

/** The visibility refetch must have READ the stale shape: its verdict is
 * still the first offer's and its last row is op-2's bare prose. */
async function expectStaleCapture(race: RaceVisit, verdictA: number | undefined): Promise<void> {
  revealTab();
  await waitFor(() => { expect(race.heldReads.reads).toBe(2); }, { timeout: 10_000 });
  const captured = race.heldReads.captured;
  expect(captured?.pending_clarification_id).toBe(verdictA);
  const opening = captured?.messages?.at(-1);
  expect(opening?.role).toBe("assistant");
  expect(opening?.operation_id).toBe("op-2");
  expect(opening?.response_data ?? null).toBeNull();
}

/** Every verdict the history cache carries after this point, logged
 * synchronously: a rewind is a cache write no converging read erases. */
function watchVerdictTrail(race: RaceVisit): (number | null | undefined)[] {
  const trail: (number | null | undefined)[] = [];
  const unsubscribe = race.visit.client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const key: unknown = event.query.queryKey;
    if (!Array.isArray(key) || key[0] !== "chat" || key[1] !== "history") return;
    trail.push((event.query.state.data as { pendingClarificationId?: number | null } | undefined)?.pendingClarificationId);
  });
  onTestFinished(unsubscribe);
  return trail;
}

/** The decisive remount over the SAME client: the old card stays dead —
 * zero pick posts — while the newest offer submits to a 200. */
async function expectRemountPicksOnlyNewest(race: RaceVisit, verdictB: number | undefined): Promise<void> {
  race.first.unmount();
  race.visit.mount();
  await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
  expect(await observedStates(700)).not.toContainEqual([false, true]);
  await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
  fireEvent.click(olderCard());
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(race.picks).toHaveLength(0);
  fireEvent.click(newestCard());
  await waitFor(() => { expect(race.picks).toHaveLength(1); }, { timeout: 10_000 });
  const posted = await race.picks[0]?.clone().json() as { clarification_id?: number };
  expect(posted.clarification_id).toBe(verdictB);
  await waitFor(() => { expect(candidateButtons().every((button) => button.disabled)).toBe(true); }, { timeout: 10_000 });
}

describe("a visibility revalidation that caught only the opening prose of the newer operation", () => {
  it("never rewinds the published verdict: prose without a structured answer is no coverage", async () => {
    const live = await openingTextRaceLive();
    onTestFinished(() => { void live.close(); });
    const heldReads = holdSecondRead(live);
    serveStreamReplays(live);
    const picks: Request[] = [];
    answerQuestionsLive(live, ["op-1", "op-2"], picks);
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const mounted = visit.mount();
    const race: RaceVisit = { live, heldReads, picks, visit, first: mounted };
    const verdictA = await stageParkedProse(race);
    await expectStaleCapture(race, verdictA);
    /* Let the operation finish: the newer offer streams and publishes, and
     * every LATER read — the running-restore one included — flows through
     * first, so the frozen read is the YOUNGEST response when it lands. */
    live.resumeCatalog();
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    const verdictB = await live.pendingClarificationId();
    expect(verdictB).not.toBe(verdictA);
    await live.completion("op-2");
    await new Promise((resolve) => setTimeout(resolve, 700));
    const trail = watchVerdictTrail(race);
    heldReads.release();
    /* The frozen read lands: the cache must never carry the OLDER verdict
     * again — the published one survives in its place. */
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(trail).not.toContain(verdictA);
    expect(await observedStates(700)).not.toContainEqual([true, true]);
    expect(cardStates()).toEqual([true, false]);
    await expectRemountPicksOnlyNewest(race, verdictB);
  }, 30_000);
});
