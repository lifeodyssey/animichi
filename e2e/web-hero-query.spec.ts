import type { Page } from "@playwright/test";
import { expect, test, uiMessageStream, type WorkbenchVisitor } from "./fixtures/workbench";

/**
 * The `/chat?q=` handoff contract on the v4 workbench: the decoded query
 * auto-sends exactly once per mount through the v2 message protocol, with
 * reserved characters intact; a plain `/chat` entry invents nothing; and
 * going Back then Forward does not re-send the handoff.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
});

const QUERY = "君の名は。 & #";

async function captureMessages(page: Page, bodies: unknown[]): Promise<void> {
  await page.route("**/v1/chat", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
      body: uiMessageStream([{ type: "data-response", id: "response", data: { intent: "plan_route", data: { itinerary: { ordered_points: ["p1", "p2"] } } } }]),
    });
  });
}

async function enter(page: Page, visitor: WorkbenchVisitor, path: string): Promise<void> {
  await visitor.stubSignedOutSession();
  await visitor.stubAuthStatus();
  await visitor.stubReplayStream();
  await page.goto(path);
  await expect(page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first()).toBeVisible();
}

test("a typed /chat query auto-sends with reserved characters intact", { tag: "@browser" }, async ({ page, workbenchVisitor }) => {
  const bodies: unknown[] = [];
  await captureMessages(page, bodies);
  await enter(page, workbenchVisitor, `/chat?q=${encodeURIComponent(QUERY)}`);
  await expect.poll(() => bodies.length).toBe(1);
  /* The query is a one-shot handoff: once dispatched it comes off the URL
   * (so a reload never re-sends it), and the session the turn ran in is
   * what the address bar preserves instead. */
  expect(new URL(page.url()).searchParams.get("q")).toBeNull();
  expect(new URL(page.url()).searchParams.get("session")).toMatch(/^[0-9a-f-]{36}$/u);
  expect(JSON.stringify(bodies[0])).toContain(QUERY);
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
});

test("a plain /chat entry does not invent an auto-send query", { tag: "@browser" }, async ({ page, workbenchVisitor }) => {
  const bodies: unknown[] = [];
  await captureMessages(page, bodies);
  await enter(page, workbenchVisitor, "/chat");
  await expect(page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first()).toBeVisible();
  expect(bodies).toEqual([]);
});

test("Back then Forward after a ?q= entry does not re-send the query", { tag: "@browser" }, async ({ page, workbenchVisitor }) => {
  const bodies: unknown[] = [];
  await captureMessages(page, bodies);
  await page.goto("/");
  await enter(page, workbenchVisitor, `/chat?q=${encodeURIComponent(QUERY)}`);
  await expect.poll(() => bodies.length).toBe(1);
  await page.goBack();
  await page.goForward();
  /* The consumed query came off the same history entry replaceState edited,
   * so the forward-restored entry names only the session — a restored page
   * can never re-send the one-shot handoff. */
  await expect(page).toHaveURL(/[?&]session=/u);
  expect(bodies).toHaveLength(1);
});
