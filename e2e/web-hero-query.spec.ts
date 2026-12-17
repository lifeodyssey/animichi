import type { Page } from "@playwright/test";
import { expect, test, type AnonymousVisitor } from "./fixtures/anonymous-visitor";
import { RECORDING_SESSION_ID, SSE_HEADERS, chatStreamRecording } from "./fixtures/chat-stream";
import { anySessionMessagesRoute, messagesRoute } from "./fixtures/conversation-routes";
import { solveTurnstileEntry } from "./helpers/turnstile";

/**
 * The former landing hero is gone. These are the same entry-query contracts
 * exercised through their live owner now: `/chat?q=` auto-sends the decoded
 * query and keeps reserved characters inside the query value.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
});

const QUERY = "君の名は。 & #";

/** The entry's stubs, then the document load alone: these cases pass the gate
 * themselves, with their own token, because the query auto-sends on that pass. */
async function loadChat(page: Page, visitor: AnonymousVisitor, query?: string): Promise<void> {
  await visitor.stubSignedOutSession();
  await visitor.stubEntryTransport();
  const path = query === undefined ? "/chat" : `/chat?q=${encodeURIComponent(query)}`;
  await page.goto(path);
}

async function solveChallenge(page: Page): Promise<void> {
  await solveTurnstileEntry(page, "e2e-query-token");
}

test("a typed /chat query auto-sends with reserved characters intact", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
  const bodies: unknown[] = [];
  await page.route("**/v1/chat", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, headers: SSE_HEADERS, body: chatStreamRecording("search") });
  });
  await loadChat(page, anonymousVisitor, QUERY);
  await solveChallenge(page);

  await expect.poll(() => bodies.length).toBe(1);
  expect(new URL(page.url()).searchParams.get("q")).toBe(QUERY);
  expect(JSON.stringify(bodies[0])).toContain(QUERY);
  await expect(page.getByText("宇治の聖地を2件、徒歩ルートにまとめました。")).toBeVisible();
});

test("a plain /chat entry does not invent an auto-send query", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
  const bodies: unknown[] = [];
  await page.route("**/v1/chat", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, headers: SSE_HEADERS, body: chatStreamRecording("search") });
  });
  await loadChat(page, anonymousVisitor);
  await solveChallenge(page);
  await expect(page.getByRole("textbox")).toBeVisible();
  expect(bodies).toEqual([]);
  await expect(page.getByText("宇治の聖地を2件、徒歩ルートにまとめました。")).toHaveCount(0);
});

/**
 * #1512 AC2. `useAutoSend`'s guard is a ref, so a remount gets a fresh one and
 * cannot itself be what stops a second send. What stops it is the address bar:
 * the id the backend assigns is published into `?session=` (`#1337`), and the
 * auto-send is gated on that being absent. Back then Forward restores the
 * REPLACED entry, so the returning page reads a session and never re-sends.
 *
 * The stub serves the recording unpatched: every recording carries the id the
 * deployed agent always assigns (`workers/api/src/agent/views/public-content.ts`
 * takes `sessionId: string` and writes it into the envelope), so the page's
 * publication into `?session=` is measured off the product's own frame rather
 * than off an id this spec chose (#1903).
 *
 * `replays` is the witness that the Forward leg really re-entered the page: a
 * page restored whole from the back/forward cache would keep the ref, pass this
 * for a reason that has nothing to do with the gate, and survive its mutation.
 */
test("Back then Forward to /chat?q= does not re-send the hero query", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
  const bodies: unknown[] = [];
  const replays: string[] = [];
  await page.route("**/v1/chat", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({ status: 200, headers: SSE_HEADERS, body: chatStreamRecording("search") });
  });
  await page.route(messagesRoute(RECORDING_SESSION_ID), (route) => {
    replays.push(route.request().url());
    return route.fulfill({ json: { messages: [], revision: 1, next_offset: null } });
  });
  await page.route(`**/v1/conversations/${RECORDING_SESSION_ID}/stream`, (route) =>
    route.fulfill({ status: 204 }));

  await page.goto("/");
  await loadChat(page, anonymousVisitor, QUERY);
  await solveChallenge(page);
  await expect.poll(() => bodies.length).toBe(1);
  await expect(page).toHaveURL(new RegExp(`[?&]session=${RECORDING_SESSION_ID}(&|$)`, "u"));
  expect(replays).toEqual([]);

  await page.goBack();
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`[?&]session=${RECORDING_SESSION_ID}(&|$)`, "u"));
  await solveChallenge(page);
  await expect.poll(() => replays.length).toBe(1);
  expect(bodies).toHaveLength(1);
});

/**
 * #1901 AC4: the window the card exists for. The hero answer has NOT landed
 * when the visitor goes Back and Forward — the POST's response is still held.
 * The page minted the conversation id before sending, so the address already
 * carries `?session=`, and the Forward leg reattaches with the reconnect GET
 * instead of asking again: exactly one request body to `/v1/chat`, and the
 * answer appears from the reconnected stream.
 */
test("Back then Forward before the answer lands reattaches to the same answer", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
  const bodies: unknown[] = [];
  const reconnects: string[] = [];
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/v1/chat", async (route) => {
    bodies.push(route.request().postDataJSON());
    await held;
    return route.fulfill({ status: 200, headers: SSE_HEADERS, body: chatStreamRecording("search") });
  });
  await page.route("**/v1/conversations/*/stream", (route) => {
    reconnects.push(route.request().url());
    return route.fulfill({ status: 200, headers: SSE_HEADERS, body: chatStreamRecording("search") });
  });
  await page.route(anySessionMessagesRoute, (route) =>
    route.fulfill({ json: { messages: [], revision: 1, next_offset: null } }));

  await page.goto("/");
  await loadChat(page, anonymousVisitor, QUERY);
  await solveChallenge(page);
  await expect.poll(() => bodies.length).toBe(1);
  await expect(page).toHaveURL(/[?&]session=[0-9a-f-]{36}(&|$)/u);

  await page.goBack();
  await page.goForward();
  await solveChallenge(page);
  await expect.poll(() => reconnects.length).toBe(1);
  expect(bodies).toHaveLength(1);
  await expect(page.getByText("宇治の聖地を2件、徒歩ルートにまとめました。").first()).toBeVisible();
  release();
});
