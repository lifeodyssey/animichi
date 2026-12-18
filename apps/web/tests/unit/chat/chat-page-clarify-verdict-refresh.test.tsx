/** @vitest-environment jsdom */
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { clarifyFollowUpLive, healthySelectionCatalog } from "./_route-watch";
import type { ClarifyFollowUpLive } from "./_route-watch";
import { ask, candidateButtons, serveLiveLane } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * A restored conversation whose clarify offer is still open answers TWO kinds
 * of typed follow-up very differently: typing the full title CLOSES the offer
 * server-side (the search answer carries no clarification), while plain small
 * talk leaves it open. The page learns neither from the stream itself — both
 * are non-clarify turns — so once the page's own turn settles without a new
 * offer it must re-read the server's verdict exactly once, letting the
 * authoritative `pending_clarification_id` decide whether the older card
 * dies (zero expired picks) or keeps picking.
 */

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

function card(): HTMLButtonElement {
  const button = candidateButtons()[0];
  if (button === undefined) throw new Error("no clarify card rendered");
  return button;
}

/* Registered AFTER the lane's own read route so this counting wrapper —
 * server.use prepends, and the last registration matches first — counts
 * every read the page makes instead of shadowing none of them. */
function countReads(live: ClarifyFollowUpLive, state: { count: number; readonly reads: () => number }) {
  server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => {
    state.count += 1;
    return HttpResponse.json(await live.readSnapshot() as never);
  }));
}

function readCounter(): { count: number; readonly reads: () => number } {
  const state = { count: 0, reads: () => state.count };
  return state;
}

function answerLane(live: ClarifyFollowUpLive, picks: Request[]) {
  const operations = ["op-2"];
  server.use(http.post(CHAT_URL, async ({ request }) => {
    const body = await request.clone().json() as { clarification_id?: number | null };
    if (body.clarification_id !== undefined) {
      picks.push(request.clone());
      const pick = await live.executePick("115908", body.clarification_id ?? 0, healthySelectionCatalog());
      return new HttpResponse(await pick.bytes(), { headers: pick.headers });
    }
    const operation = operations.shift();
    if (operation === undefined) return HttpResponse.json({ error: "unscripted question" }, { status: 500 });
    await live.drive(operation);
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
}

async function mountRestoredClarify(live: ClarifyFollowUpLive, reads: { count: number; readonly reads: () => number }, picks: Request[]) {
  serveLiveLane(live);
  countReads(live, reads);
  answerLane(live, picks);
  chatNavigationProduction(chatSearch({ session: "session-native" })).mount();
  await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
  await waitFor(() => { expect(card().disabled).toBe(false); }, { timeout: 10_000 });
}

describe("a typed follow-up after restoring an open clarification", () => {
  it("kills the older card once the full-title answer closes the offer", async () => {
    const live = await clarifyFollowUpLive("cleared");
    onTestFinished(() => { void live.close(); });
    await live.drive("op-1");
    const reads = readCounter();
    const picks: Request[] = [];
    await mountRestoredClarify(live, reads, picks);
    await ask("涼宮ハルヒの憂鬱");
    /* The non-clarify answer settles; the re-read verdict names nothing
     * pending, so the older card goes dead and stays dead. */
    await waitFor(() => { expect(card().disabled).toBe(true); }, { timeout: 10_000 });
    await waitFor(() => { expect(reads.reads()).toBe(2); }, { timeout: 10_000 });
    fireEvent.click(card());
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(picks).toHaveLength(0);
    expect(card().disabled).toBe(true);
  }, 30_000);

  it("keeps the older card armed while small talk leaves the offer open", async () => {
    const live = await clarifyFollowUpLive("kept");
    onTestFinished(() => { void live.close(); });
    await live.drive("op-1");
    const reads = readCounter();
    const picks: Request[] = [];
    await mountRestoredClarify(live, reads, picks);
    await ask("こんにちは");
    /* The re-read verdict still names the same id: the card never dies. */
    await waitFor(() => { expect(reads.reads()).toBe(2); }, { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(card().disabled).toBe(false);
    fireEvent.click(card());
    await waitFor(() => { expect(picks).toHaveLength(1); }, { timeout: 10_000 });
  }, 30_000);
});
