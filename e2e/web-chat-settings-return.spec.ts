import { expect, test } from "./fixtures/workbench";

/**
 * Issue #1337's browser contract, re-pointed at the v4 workbench over
 * FE-T3C's in-place settings dialog: `/settings` hosts the dialog on its own
 * URL, both ways back — the dialog's back anchor and its close control —
 * land on `/chat` carrying `?session=`, and the workbench resumes THAT
 * session: the replay stream reconnects under the carried id instead of
 * minting a fresh one, in one document all the way. The v1 publication leg
 * (the chat writing its assigned id into the address bar) retired with the
 * v1 chat page; the workbench's session id is the visitor's own mount-scoped
 * identity, and `?session=` is how a link hands one in.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
});

const SESSION_ID = "e2e-carried-session";
const BACK_LINK = /会話にもどる|返回对话|Back to the conversation/u;

test("the settings back anchor returns to the carried session, in one document", async ({ page, workbenchVisitor }) => {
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
  const settingsDialog = page.getByRole("dialog", { name: /設定|设置|Settings/u });
  await expect(settingsDialog).toBeVisible();
  /* The way back is computed inside the dialog — the modal backdrop inerts
   * the host page behind it, so the anchor lives in the dialog body. Its
   * raw href carries the session for modified clicks; a plain click is the
   * router's in-place navigation. */
  const backAnchor = settingsDialog.getByRole("link", { name: BACK_LINK });
  await expect(backAnchor).toBeVisible();
  await expect(backAnchor).toHaveAttribute("href", new RegExp(`session=${SESSION_ID}`, "u"));
  await backAnchor.click();

  await expect(page).toHaveURL(new RegExp(`[?&]session=${SESSION_ID}(&|$)`, "u"));
  await expect(page.locator("[data-workbench]")).toBeVisible();

  /* Resumed, not restarted: the stream the mount opens belongs to the
   * carried session, and the round trip never reloaded the document. */
  await expect.poll(() => streamSessions).toContain(SESSION_ID);
  expect(streamSessions.every((id) => id === SESSION_ID || id === "")).toBe(true);
  expect(documentLoads).toBe(1);
});

test("the dialog close control returns to the carried session too, and the composer is live", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.stubSignedOutSession();
  await workbenchVisitor.stubAuthStatus();
  await workbenchVisitor.stubReplayStream();
  await page.goto(`/settings?session=${SESSION_ID}`);
  const settingsDialog = page.getByRole("dialog", { name: /設定|设置|Settings/u });
  await expect(settingsDialog).toBeVisible();
  await settingsDialog.getByRole("button", { name: /閉じる|关闭|Close/u }).click();
  await expect(settingsDialog).toBeHidden();

  await expect(page).toHaveURL(new RegExp(`[?&]session=${SESSION_ID}(&|$)`, "u"));
  await expect(page.locator("[data-workbench]")).toBeVisible();
  const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
  await expect(input).toBeEnabled();
  await input.fill("宇治で半日");
  await expect(input).toHaveValue("宇治で半日");
});
