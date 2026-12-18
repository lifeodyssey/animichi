/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { clarifySequenceLive, healthySelectionCatalog } from "./_route-watch";
import { ask, candidateButtons, cardStates } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * The attribution-lane leak: turn one's POST answered well (a native,
 * fully-stamped stream — `pendingPostStream` never used, never cleared), and
 * turn two's POST is REFUSED with a 500. Meanwhile the mount-time reconnect
 * GET — already in flight when the page first mounted — arrives LATE,
 * replaying round one's operation. A lane the successful turn left open
 * would claim that replayed stream as the failed turn's own answer: the
 * superseded clarification would publish over the server's newer verdict,
 * the cache would rewind, and a remount would re-arm the dead card. The lane
 * must die with its own turn, so the replay publishes nothing and the newer
 * verdict survives.
 */

interface PostedBody {
  readonly clarification_id?: number | null;
}

/** One deferred door: the first GET /stream response waits for `release()`. */
function deferred(): { readonly release: () => void; readonly gate: Promise<void> } {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  return { release: open, gate };
}

/** The native lane's endpoints with the overrides the repro needs: the
 * mount-time reconnect GET — issued the moment the page mounts, in flight
 * through both POSTs exactly as production holds it — waits at the door,
 * and the page's second POST answers 500 while its first drives op-2
 * natively. The GET resolves its operation at REQUEST time like the wire
 * would: round one's, which is the lane's latest when the page mounts. */
function serveRepro(live: Awaited<ReturnType<typeof clarifySequenceLive>>, door: { readonly release: () => void; readonly gate: Promise<void> }, picks: Request[]) {
  server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => HttpResponse.json(await live.readSnapshot() as never)));
  let streamCalls = 0;
  server.use(http.get(/\/stream(?:\?.*)?$/u, async ({ request }) => {
    streamCalls += 1;
    const operation = new URL(request.url).searchParams.get("operation_id") ?? await live.latestOperation();
    if (operation === undefined) return new HttpResponse(null, { status: 204 });
    const response = await live.response(operation);
    if (streamCalls === 1) await door.gate;
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
  const posts: string[] = [];
  server.use(http.post(CHAT_URL, async ({ request }) => {
    const body = await request.clone().json() as PostedBody;
    if (body.clarification_id !== undefined) {
      picks.push(request.clone());
      const pick = await live.executePick("115908", body.clarification_id ?? 0, healthySelectionCatalog());
      return new HttpResponse(await pick.bytes(), { headers: pick.headers });
    }
    posts.push("turn");
    if (posts.length === 1) {
      await live.drive("op-2");
      const response = await live.response("op-2");
      return new HttpResponse(response.body, { status: response.status, headers: response.headers });
    }
    return HttpResponse.json({ error: { code: "internal_error", message: "internal_error" } }, { status: 500 });
  }));
}

/** The newest clarification id the lane's own storage holds open. */
async function liveVerdict(live: Awaited<ReturnType<typeof clarifySequenceLive>>): Promise<number | undefined> {
  return await live.pendingClarificationId();
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a late replayed stream after this page's turn was refused", () => {
  it("never resurrects the superseded clarification: the lane dies with the failed turn", async () => {
    const live = await clarifySequenceLive([
      { operationId: "op-1", fresh: true },
      { operationId: "op-2", fresh: true },
    ]);
    onTestFinished(() => { void live.close(); });
    /* Round one completed BEFORE the visit: its history snapshot carries the
     * first clarification (id A) and the mount-time reconnect replays it. */
    await live.drive("op-1");
    const verdictA = await liveVerdict(live);
    const door = deferred();
    const picks: Request[] = [];
    serveRepro(live, door, picks);
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const first = visit.mount();
    /* The held GET means the FIRST card arrives through history alone. */
    await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
    /* Turn one: the page's own POST drives op-2 natively, fully stamped —
     * its stream publishes verdict B (83 in this fixture) into the cache. */
    await ask("もう一度、別ので");
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    const verdictB = await liveVerdict(live);
    expect(verdictB).not.toBe(verdictA);
    /* Turn two: REFUSED. From here the cache is observed continuously: the
     * rewind the leaked lane publishes is transient in the worst case — a
     * warrant re-read corrects it — so only a subscriber in place BEFORE the
     * replay settles can prove the publish never rewrote the verdict. */
    const verdicts: (number | null | undefined)[] = [];
    const unsubscribe = visit.client.getQueryCache().subscribe((event) => {
      if (event.type !== "updated") return;
      const key = event.query.queryKey as readonly unknown[];
      if (key[0] === "chat" && key[1] === "history") verdicts.push((event.query.state.data as { pendingClarificationId?: number | null } | undefined)?.pendingClarificationId);
    });
    await ask("さらに別ので");
    /* The 500 settles the turn before the composer opens again. */
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>("button", { name: "送信" }).disabled).toBe(false); }, { timeout: 10_000 });
    /* NOW the held replay answers — round one's stream folded into the
     * settled page. A leaked lane claims it for the refused turn, publishes
     * verdict A over verdict B; the closed lane lets it pass as content. */
    door.release();
    await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>("button", { name: "送信" }).disabled).toBe(false); }, { timeout: 10_000 });
    expect(verdicts).not.toContain(verdictA);
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    first.unmount();
    unsubscribe();
    /* The remount meets the publish in the cache: the newest card stays
     * pressable, the superseded one stays dead — and clicking it posts
     * nothing, ever. */
    const second = visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    const dead = candidateButtons()[0];
    if (dead === undefined) throw new Error("the superseded card is gone");
    fireEvent.click(dead);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(picks).toHaveLength(0);
    second.unmount();
  }, 30_000);
});
