import { fireEvent, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { healthySelectionCatalog } from "./_route-watch";
import type { ClarifySequenceLive } from "./_route-watch";

/**
 * Page-level helpers for the mixed/remount clarify suites: the native lane's
 * live storage served over the page's own endpoints, plus the small DOM
 * vocabulary every case shares. Nothing here is a test — cases live in the
 * suites that import this.
 */

export const HARUHI_LABEL = "涼宮ハルヒの憂鬱";

export function candidateButtons(): HTMLButtonElement[] {
  return screen.getAllByRole<HTMLButtonElement>("button", { name: HARUHI_LABEL });
}

export function cardStates(): boolean[] {
  return candidateButtons().map((button) => button.disabled);
}

export function olderCard(): HTMLButtonElement {
  const card = candidateButtons()[0];
  if (card === undefined) throw new Error("no older card rendered");
  return card;
}

/** Sample the rendered card states across a quiet window: the interactivity
 * the visitor would meet at every moment, not a single point sample. */
export async function observedStates(windowMs: number): Promise<boolean[][]> {
  const seen: boolean[][] = [];
  for (let step = 0; step < 7; step += 1) {
    if (candidateButtons().length > 0) seen.push(cardStates());
    await new Promise((resolve) => setTimeout(resolve, Math.floor(windowMs / 7)));
  }
  return seen;
}

export async function ask(text: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>("button", { name: "送信" }).disabled).toBe(false); }, { timeout: 10_000 });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
}

export interface PostedBody {
  readonly clarification_id?: number | null;
}

async function bodyOf(request: Request): Promise<PostedBody> {
  return await request.clone().json() as PostedBody;
}

/** The native lane's live storage served over the page's own endpoints: the
 * messages read answers whatever the storage holds AT REQUEST TIME, and the
 * stream replays the operation the reconnect asks for. */
export function serveLiveLane(live: ClarifySequenceLive) {
  server.use(http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => HttpResponse.json(await live.readSnapshot() as never)));
  server.use(http.get(/\/stream(?:\?.*)?$/u, async ({ request }) => {
    /* The production gateway (`native-stream.ts`) resolves a bare reconnect
     * to the lane's current or most recent operation, answering 204 only
     * while nothing exists at all. */
    const operation = new URL(request.url).searchParams.get("operation_id") ?? await live.latestOperation();
    if (operation === undefined) return new HttpResponse(null, { status: 204 });
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
}

async function serveQuestion(live: ClarifySequenceLive, pending: string[]): Promise<Response> {
  const operation = pending.shift();
  if (operation === undefined) return HttpResponse.json({ error: "unscripted question" }, { status: 500 });
  await live.drive(operation);
  const response = await live.response(operation);
  return new HttpResponse(response.body, { status: response.status, headers: response.headers });
}

/** The page's questions become the lane's operations in order; picks are
 * counted and deliberately never answered, so a click on a dead card is
 * visible as exactly one forbidden request. */
export function answerQuestions(live: ClarifySequenceLive, operations: readonly string[], picks: Request[]) {
  const pending = [...operations];
  server.use(http.post(CHAT_URL, async ({ request }) => {
    const body = await bodyOf(request);
    if (body.clarification_id !== undefined) {
      picks.push(request.clone());
      return HttpResponse.json({ error: "unscripted pick" }, { status: 500 });
    }
    return serveQuestion(live, pending);
  }));
}

/** The same wiring, except the pick actually executes: the production
 * `executeSelection` over a healthy catalog, so a click on the LIVE card
 * succeeds end to end exactly as the server answers it. */
export function answerQuestionsAndPicks(live: ClarifySequenceLive, operations: readonly string[], picks: Request[]) {
  const pending = [...operations];
  server.use(http.post(CHAT_URL, async ({ request }) => {
    const body = await bodyOf(request);
    if (body.clarification_id !== undefined) {
      picks.push(request.clone());
      const pick = await live.executePick("115908", body.clarification_id ?? 0, healthySelectionCatalog());
      return new HttpResponse(await pick.bytes(), { headers: pick.headers });
    }
    return serveQuestion(live, pending);
  }));
}
