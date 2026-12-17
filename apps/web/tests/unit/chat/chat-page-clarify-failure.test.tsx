/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { clarifySequenceLive, downSelectionCatalog, healthySelectionCatalog } from "./_route-watch";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { setLanguages } from "../_i18n";

/**
 * What a FAILED pick must never do: close the clarification the server still
 * holds open. Both traps run against real native operations — a transport
 * refusal (409, then the visitor simply asks something else) and a business
 * failure the transport cannot see (HTTP 200 whose own envelope declares the
 * selection an error). Every stream here is the native lane's own bytes, and
 * every pick executes through the production `executeSelection`.
 */

const HARUHI_LABEL = "涼宮ハルヒの憂鬱";
const QUESTION = "ハルヒの聖地";

function candidateButtons(): HTMLButtonElement[] {
  return screen.getAllByRole<HTMLButtonElement>("button", { name: HARUHI_LABEL });
}

function candidateButton(): HTMLButtonElement {
  const button = candidateButtons()[0];
  if (!button) throw new Error("no candidate rendered");
  return button;
}

function messagesEndpoint() {
  return http.get(`${TEST_ORIGIN}/v1/conversations/session-native/messages`, async () => {
    const snapshot = await liveRef.current?.readSnapshot();
    return HttpResponse.json(snapshot ?? { messages: [], revision: 1, next_offset: null, pending_clarification_id: null, run: null } as never);
  });
}

/* Shared mutable access to the mounted sequence so the endpoint closure can
 * read the LIVE storage state rather than a frozen fixture. */
const liveRef: { current: Awaited<ReturnType<typeof clarifySequenceLive>> | undefined } = { current: undefined };


async function liveSequence(specs: readonly { readonly operationId: string; readonly fresh: boolean }[]) {
  const live = await clarifySequenceLive(specs);
  onTestFinished(() => { void live.close(); });
  liveRef.current = live;
  server.use(messagesEndpoint());
  /* Nothing exists to resume before the page's first POST: the mount-time
   * restore answers empty exactly as the host does for an operationless
   * conversation, so the composer never locks on a stream of nothing. */
  server.use(http.get(/\/stream(?:\?.*)?$/u, async ({ request }) => {
    const operation = new URL(request.url).searchParams.get("operation_id");
    if (operation === null) return new HttpResponse(null, { status: 204 });
    const response = await live.response(operation);
    return new HttpResponse(response.body, { status: response.status, headers: response.headers });
  }));
  return live;
}

interface PostedBody {
  readonly selected_candidate_ids?: readonly string[];
  readonly clarification_id?: number | null;
}

async function bodyOf(request: Request): Promise<PostedBody> {
  return await request.clone().json() as PostedBody;
}

function isPick(body: PostedBody): boolean {
  return body.clarification_id !== undefined;
}

async function ask(text: string) {
  /* A visitor can only press an ENABLED key: the gate withholds it while a
   * turn is in flight — and it never enables for an empty field — so the key
   * becomes pressable only once BOTH the draft is in and the turn is free. */
  fireEvent.change(screen.getByRole("textbox"), { target: { value: text } });
  await waitFor(() => { expect(screen.getByRole<HTMLButtonElement>("button", { name: "送信" }).disabled).toBe(false); }, { timeout: 10_000 });
  fireEvent.click(screen.getByRole("button", { name: "送信" }));
}

async function typeAndWaitForCard(text: string, total: number) {
  await ask(text);
  await waitFor(() => { expect(candidateButtons().length).toBe(total); }, { timeout: 10_000 });
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { liveRef.current = undefined; document.body.innerHTML = ""; });

describe("a pick the transport refused (409), followed by a plain question", () => {
  it("never resolves the still-open clarification: both same-id cards stay open", async () => {
    const live = await liveSequence([
      { operationId: "op-1", fresh: true },
      { operationId: "op-2", fresh: false },
    ]);
    const posts: Request[] = [];
    let answeredOp1 = false;
    server.use(http.post(CHAT_URL, async ({ request }) => {
      posts.push(request.clone());
      const body = await bodyOf(request);
      if (isPick(body)) return HttpResponse.json({ error: { code: "turn_in_flight", message: "turn in flight" } }, { status: 409 });
      if (!answeredOp1) {
        answeredOp1 = true;
        await live.drive("op-1");
        const response = await live.response("op-1");
        return new HttpResponse(response.body, { status: response.status, headers: response.headers });
      }
      await live.drive("op-2");
      const response = await live.response("op-2");
      return new HttpResponse(response.body, { status: response.status, headers: response.headers });
    }));
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    visit.mount();
    await typeAndWaitForCard(QUESTION, 1);
    /* The pick is refused; the card re-arms. */
    fireEvent.click(candidateButton());
    await waitFor(() => { expect(posts.length).toBe(2); }, { timeout: 10_000 });
    await waitFor(() => { expect(candidateButton().disabled).toBe(false); }, { timeout: 10_000 });
    /* The visitor simply asks something else; the model re-projects the SAME
     * still-open id into a second card. Neither card may close. */
    await typeAndWaitForCard("もう少し教えて", 2);
    await waitFor(() => { expect(candidateButtons().every((button) => !button.disabled)).toBe(true); }, { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(candidateButtons().every((button) => !button.disabled)).toBe(true);
    /* And a retry of the same pick still carries the still-open id — the
     * fourth post, after question, refused pick and plain question. */
    fireEvent.click(candidateButton());
    await waitFor(() => { expect(posts.length).toBe(4); }, { timeout: 10_000 });
    const retryBody = await bodyOf(posts[3] as Request);
    const firstId = await live.pendingClarificationId();
    expect(retryBody.clarification_id).toBe(firstId);
    expect(typeof retryBody.clarification_id).toBe("number");
  }, 30_000);
});

describe("a pick the business layer refused (HTTP 200, success false)", () => {
  it("re-arms the candidates and never resolves — retryable even across an immediate remount", async () => {
    const live = await liveSequence([{ operationId: "op-1", fresh: true }]);
    const posts: Request[] = [];
    server.use(http.post(CHAT_URL, async ({ request }) => {
      posts.push(request.clone());
      const body = await bodyOf(request);
      if (!isPick(body)) {
        await live.drive("op-1");
        const response = await live.response("op-1");
        return new HttpResponse(response.body, { status: response.status, headers: response.headers });
      }
      /* The catalog is down: `executeSelection` itself settles the selection
       * as an error whose HTTP answer is still 200 — the business failure. */
      const pick = await live.executePick(body.selected_candidate_ids?.[0] ?? "115908", body.clarification_id ?? 0, downSelectionCatalog());
      return new HttpResponse(await pick.bytes(), { headers: pick.headers });
    }));
    const visit = chatNavigationProduction(chatSearch({ session: "session-native" }));
    const first = visit.mount();
    await typeAndWaitForCard(QUESTION, 1);
    fireEvent.click(candidateButton());
    await waitFor(() => { expect(posts.length).toBe(2); }, { timeout: 10_000 });
    /* The business failure re-opens the card: a retry is possible right away. */
    await waitFor(() => { expect(candidateButton().disabled).toBe(false); }, { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(candidateButton().disabled).toBe(false);
    /* The same verdict must survive an immediate remount over the SAME client:
     * nothing resolved, so nothing may close. */
    /* The first mount's verdict read predates everything this page did: it
     * is invalidated here exactly the way the resolution invalidates it after
     * a real pick — otherwise the 30-second production cache would keep the
     * remount looking at a conversation that does not exist yet. */
    first.unmount();
    await visit.client.invalidateQueries({ queryKey: ["chat", "history"] });
    visit.mount();
    await waitFor(() => { expect(candidateButtons().length).toBe(1); }, { timeout: 10_000 });
    await waitFor(() => { expect(screen.getByRole<HTMLTextAreaElement>("textbox").disabled).toBe(false); }, { timeout: 10_000 });
    expect(candidateButton().disabled).toBe(false);
    /* And the retried pick, now against a healthy catalog, resolves it for real. */
    server.use(http.post(CHAT_URL, async ({ request }) => {
      posts.push(request.clone());
      const body = await bodyOf(request);
      if (!isPick(body)) return HttpResponse.json({ error: "unscripted" }, { status: 500 });
      const pick = await live.executePick(body.selected_candidate_ids?.[0] ?? "115908", body.clarification_id ?? 0, healthySelectionCatalog());
      return new HttpResponse(await pick.bytes(), { headers: pick.headers });
    }));
    fireEvent.click(candidateButton());
    await waitFor(() => { expect(posts.length).toBe(3); }, { timeout: 10_000 });
    await waitFor(() => { expect(candidateButton().disabled).toBe(true); }, { timeout: 10_000 });
  }, 30_000);
});
