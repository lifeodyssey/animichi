/** @vitest-environment jsdom */
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { clarifySequenceLive } from "./_route-watch";
import type { ClarifySequenceLive } from "./_route-watch";
import { answerQuestions, ask, candidateButtons, cardStates, olderCard, serveLiveLane } from "./_clarify-page-live";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * Mixed sources under one open clarification: a card RESTORED from history
 * or replayed over GET, then a NEWER clarification this page posts itself.
 * The newer offer kills every older id the moment it streams — regardless of
 * which source the older card rode — because one session holds at most one
 * open clarification and the server's projection can never reopen a
 * superseded one. Once a newer snapshot covers the operation, the server's
 * own verdict is the authority again.
 */

/** The server's own live verdict, awaiting the lane. */
async function newestIdOf(live: ClarifySequenceLive): Promise<number | undefined> {
  return await live.pendingClarificationId();
}

async function clickDeadOlderCard(picks: readonly Request[]) {
  fireEvent.click(olderCard());
  await new Promise((resolve) => setTimeout(resolve, 700));
  expect(picks).toHaveLength(0);
}

async function expectOlderDeadNewerLive() {
  await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
  await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

async function mountWithRestoredCard(operations: readonly string[]) {
  const live = await clarifySequenceLive([
    { operationId: "op-1", fresh: true },
    { operationId: "op-2", fresh: true },
  ]);
  onTestFinished(() => { void live.close(); });
  /* op-1 completed on a PREVIOUS visit: history carries it, and the
   * mount-time reconnect replays its card over GET — two rows, one id. */
  await live.drive("op-1");
  serveLiveLane(live);
  const picks: Request[] = [];
  answerQuestions(live, operations, picks);
  const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
  visit.mount();
  await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
  await waitFor(() => { expect(cardStates()).toEqual([false]); }, { timeout: 10_000 });
  return { live, picks, visit };
}

describe("a restored or replayed older card after this page posts a newer clarification", () => {
  it("kills every older id the moment the newer offer streams — history rows, GET replays and earlier posts alike", async () => {
    const { live, picks, visit } = await mountWithRestoredCard(["op-2"]);
    /* The page asks anew; op-2's fresher offer arrives WITHOUT any history
     * refresh. Both older rows — whatever they rode — die on the spot. */
    await ask("もう一度、別ので");
    await expectOlderDeadNewerLive();
    await clickDeadOlderCard(picks);
    /* After the verdict refresh confirms the newer id, the picture is
     * unchanged: the server itself now names the same authority. */
    await visit.client.invalidateQueries({ queryKey: ["chat", "history"] });
    const newest = await newestIdOf(live);
    await waitFor(() => {
      const pages = visit.client.getQueriesData<{ pendingClarificationId?: number | null }>({ queryKey: ["chat", "history"] });
      expect(pages.some(([, page]) => page?.pendingClarificationId === newest)).toBe(true);
    }, { timeout: 10_000 });
    await waitFor(() => { expect(cardStates()).toEqual([true, false]); }, { timeout: 10_000 });
    await clickDeadOlderCard(picks);
  }, 30_000);

});
