/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { clarifySequenceLive } from "./_route-watch";
import type { ClarifySequenceLive } from "./_route-watch";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * One session holds at most ONE open clarification at a time. When the page
 * itself asks twice and each answer clarifies anew, the second offer
 * supersedes the first: the older card's candidates die the moment the newer
 * card streams — before any verdict refresh — because the server's projection
 * can never reopen what a newer pending offer replaced. Everything here is
 * the page's own active posting against the native lane's real storage.
 */

const HARUHI_LABEL = "涼宮ハルヒの憂鬱";

function candidateButtons(): HTMLButtonElement[] {
  return screen.getAllByRole<HTMLButtonElement>("button", { name: HARUHI_LABEL });
}

function firstCard(): HTMLButtonElement {
  const card = candidateButtons()[0];
  if (card === undefined) throw new Error("no card rendered yet");
  return card;
}

interface PostedBody {
  readonly clarification_id?: number | null;
}

async function bodyOf(request: Request): Promise<PostedBody> {
  return await request.clone().json() as PostedBody;
}

function isPickBody(body: PostedBody): boolean {
  return body.clarification_id !== undefined;
}

async function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>("button", { name: "送信" }).disabled).toBe(false); }, { timeout: 10_000 });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
}

/** Two freshly-resolved clarifications in one session, posted by the page itself. */
function mountTwoClarifies(live: ClarifySequenceLive, picks: Request[]) {
  server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => HttpResponse.json(await live.readSnapshot() as never)));
  server.use(http.get(/\/stream(?:\?.*)?$/u, async ({ request }) => {
    const operation = new URL(request.url).searchParams.get("operation_id");
    if (operation === null) return new HttpResponse(null, { status: 204 });
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
  const questions = ["op-1", "op-2"];
  server.use(http.post(CHAT_URL, async ({ request }) => {
    if (isPickBody(await bodyOf(request))) { picks.push(request.clone()); return HttpResponse.json({ error: "unscripted pick" }, { status: 500 }); }
    const operation = questions.shift() ?? "op-2";
    await live.drive(operation);
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
  const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
  visit.mount();
  return visit;
}

/** The two rendered cards, old first. */
function bothCards() {
  const buttons = candidateButtons();
  if (buttons.length !== 2) throw new Error(`expected two cards, found ${String(buttons.length)}`);
  const [older, newer] = buttons;
  if (older === undefined || newer === undefined) throw new Error("both cards must be present");
  return { older, newer };
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

describe("a newer own clarification superseding the older one", () => {
  it("kills the older card the moment the newer offer streams, before any verdict refresh", async () => {
    const live = await clarifySequenceLive([
      { operationId: "op-1", fresh: true },
      { operationId: "op-2", fresh: true },
    ]);
    onTestFinished(() => { void live.close(); });
    const picks: Request[] = [];
    const visit = mountTwoClarifies(live, picks);
    await ask("ハルヒの聖地");
    await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
    /* The first card is the page's own newest offer under a snapshot that
     * cannot know it: it must be clickable — the positive control. */
    await waitFor(() => { expect(firstCard().disabled).toBe(false); }, { timeout: 10_000 });
    await ask("もう一度、別ので");
    await waitFor(() => { expect(candidateButtons().length).toBe(2); }, { timeout: 10_000 });
    const { older, newer } = bothCards();
    /* BEFORE any verdict refresh: the newer offer may pick, the older is dead. */
    await waitFor(() => { expect(newer.disabled).toBe(false); }, { timeout: 10_000 });
    await waitFor(() => { expect(older.disabled).toBe(true); }, { timeout: 10_000 });
    fireEvent.click(older);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(picks).toHaveLength(0);
    /* After the verdict confirms the newer id, nothing changes: the newer
     * still picks, the older still sends nothing. */
    await visit.client.invalidateQueries({ queryKey: ["chat", "history"] });
    await waitFor(() => {
      const pending = visit.client.getQueryCache().find({ queryKey: ["chat", "history"] })?.state.data as { pendingClarificationId?: number | null } | undefined;
      expect(pending?.pendingClarificationId).not.toBeNull();
    }, { timeout: 10_000 });
    await waitFor(() => { expect(newer.disabled).toBe(false); }, { timeout: 10_000 });
    expect(older.disabled).toBe(true);
    fireEvent.click(older);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(picks).toHaveLength(0);
  }, 30_000);
});
