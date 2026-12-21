import { expect, test } from "./fixtures/workbench";

/**
 * Issue #1337's browser contract, re-pointed at the v4 workbench: the way
 * back from `/settings` is the router link that carries `?session=`, and the
 * workbench resumes THAT session — the replay stream reconnects under the
 * carried id instead of minting a fresh one, in one document all the way.
 * The v1 publication leg (the chat writing its assigned id into the address
 * bar) retired with the v1 chat page; the workbench's session id is the
 * visitor's own mount-scoped identity, and `?session=` is how a link hands
 * one in.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
});

const SESSION_ID = "e2e-carried-session";

test("the settings back link returns to the carried session, in one document", async ({ page, workbenchVisitor }) => {
  let documentLoads = 0;
  page.on("domcontentloaded", () => { documentLoads += 1; });
  const streamSessions: string[] = [];
  await workbenchVisitor.stubSignedOutSession();
  await workbenchVisitor.stubAuthStatus();
  await page.route("**/v1/v2/sessions/*/stream", (route) => {
    const match = /\/v1\/v2\/sessions\/([^/]+)\/stream/u.exec(route.request().url());
    streamSessions.push(match?.[1] ?? "");
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: "" });
  });

  await page.goto(`/settings?session=${SESSION_ID}`);
  await expect(page.getByRole("link", { name: /チャットに戻る|back to chat|返回/iu })).toBeVisible();
  await expect(page.getByRole("link", { name: /チャットに戻る|back to chat|返回/iu })).toHaveAttribute("href", new RegExp(`session=${SESSION_ID}`, "u"));

  await page.getByRole("link", { name: /チャットに戻る|back to chat|返回/iu }).click();
  await expect(page).toHaveURL(new RegExp(`[?&]session=${SESSION_ID}(&|$)`, "u"));
  await expect(page.locator("[data-workbench]")).toBeVisible();

  /* Resumed, not restarted: the stream the mount opens belongs to the
   * carried session, and the round trip never reloaded the document. */
  await expect.poll(() => streamSessions).toContain(SESSION_ID);
  expect(streamSessions.every((id) => id === SESSION_ID || id === "")).toBe(true);
  expect(documentLoads).toBe(1);
});

test("the workbench composer is live after the round trip", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.stubSignedOutSession();
  await workbenchVisitor.stubAuthStatus();
  await workbenchVisitor.stubReplayStream();
  await page.goto(`/settings?session=${SESSION_ID}`);
  await page.getByRole("link", { name: /チャットに戻る|back to chat|返回/iu }).click();
  await expect(page.locator("[data-workbench]")).toBeVisible();
  const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
  await expect(input).toBeEnabled();
  await input.fill("宇治で半日");
  await expect(input).toHaveValue("宇治で半日");
});
