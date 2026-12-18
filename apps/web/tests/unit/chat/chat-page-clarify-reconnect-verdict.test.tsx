/** @vitest-environment jsdom */
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { healthySelectionCatalog, openingTextRaceLive } from "./_route-watch";
import type { OpeningTextRaceLive } from "./_route-watch";
import { ask, candidateButtons } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * The settings-detour repro: round one completed before the visit, so the
 * production client's 30-second-fresh history cache carries its FINAL run.
 * The visitor's ambiguous follow-up has produced nothing when they switch
 * away and back, so the remount meets a cache hit, no revalidation fires,
 * and the reconnect stream alone delivers the new clarify card. Because that
 * operation is nothing this mount posted AND the cached snapshot cannot
 * cover it, the page must re-read the verdict once — never more, and never
 * for an operation the snapshot already knows.
 */

function newestCard(): HTMLButtonElement {
  const card = candidateButtons().at(-1);
  if (card === undefined) throw new Error("no newest card rendered");
  return card;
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

/** Counting reads of the history endpoint: the revalidation must fire
 * exactly once for the uncovered replayed operation. */
function countReads(live: OpeningTextRaceLive): { readonly reads: () => number } {
  const state = { count: 0, reads: () => state.count };
  server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => {
    state.count += 1;
    return HttpResponse.json(await live.readSnapshot() as never);
  }));
  return state;
}

/** The follow-up POST begins the operation in flight: the parked catalog
 * read keeps it short of its clarify answer until the visitor is gone. */
function answerFollowUp(live: OpeningTextRaceLive, picks: Request[]) {
  server.use(http.post(CHAT_URL, async ({ request }) => {
    const body = await request.clone().json() as { clarification_id?: number | null };
    if (body.clarification_id !== undefined) {
      picks.push(request.clone());
      const pick = await live.executePick("115908", body.clarification_id ?? 0, healthySelectionCatalog());
      return new HttpResponse(await pick.bytes(), { headers: pick.headers });
    }
    await live.begin("op-2");
    const response = await live.response("op-2");
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a clarify card arriving only through the reconnect stream", () => {
  it("re-reads the verdict once for the uncovered operation and the card picks", async () => {
    const live = await openingTextRaceLive();
    onTestFinished(() => { void live.close(); });
    /* Round one settled BEFORE the visit: its final snapshot is what the
     * fresh cache will keep serving across the detour. */
    await live.drive("op-1");
    const reads = countReads(live);
    serveStreamReplays(live);
    const picks: Request[] = [];
    answerFollowUp(live, picks);
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const first = visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
    live.pauseNextCatalogRequest();
    await ask("もう一度、別ので");
    /* The question's operation exists — the parked catalog read keeps the
     * clarify answer from committing — and THEN the detour happens. */
    await waitFor(async () => { expect(await live.latestOperation()).toBe("op-2"); }, { timeout: 10_000 });
    first.unmount();
    live.resumeCatalog();
    await live.completion("op-2");
    const verdictB = await live.pendingClarificationId();
    visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
    /* The replayed operation is uncovered by the cached snapshot: exactly
     * one extra verdict read re-arms the newest card. */
    await waitFor(() => { expect(newestCard().disabled).toBe(false); }, { timeout: 10_000 });
    expect(reads.reads()).toBe(2);
    fireEvent.click(newestCard());
    await waitFor(() => { expect(picks).toHaveLength(1); }, { timeout: 10_000 });
    const posted = await picks[0]?.clone().json() as { clarification_id?: number };
    expect(posted.clarification_id).toBe(verdictB);
  }, 30_000);
});
