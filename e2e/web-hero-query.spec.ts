import type { Page } from "@playwright/test";
import { expect, test, UJI_DRAFT, type WorkbenchVisitor } from "./fixtures/workbench";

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
  await page.route("**/v1/v2/sessions/*/messages", (route) => {
    bodies.push(route.request().postDataJSON());
    return route.fulfill({
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
      body: `data: ${JSON.stringify(UJI_DRAFT)}\n\n`,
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
  expect(new URL(page.url()).searchParams.get("q")).toBe(QUERY);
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

test("Back then Forward to /chat?q= does not re-send the query", { tag: "@browser" }, async ({ page, workbenchVisitor }) => {
  const bodies: unknown[] = [];
  await captureMessages(page, bodies);
  await page.goto("/");
  await enter(page, workbenchVisitor, `/chat?q=${encodeURIComponent(QUERY)}`);
  await expect.poll(() => bodies.length).toBe(1);
  await page.goBack();
  await page.goForward();
  await expect(page).toHaveURL(/[?&]q=/u);
  /* The mount effect owns the handoff exactly once per mount; a restored
   * page must never have sent it twice. */
  expect(bodies).toHaveLength(1);
});
