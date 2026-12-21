import { agentErrorChunks, expect, sendWorkbenchMessage, test, uiMessageStream } from "./fixtures/workbench";

/**
 * Browser ACs of the anonymous `/chat` round-trip on the v4 workbench:
 * the composer sends through the v2 session protocol, the fox's streamed
 * draft lands in the Draft pane, and a failed turn surfaces the localized
 * error guidance rather than a bare error — with a working dismiss.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  serviceWorkers: "block",
});

test("an anonymous visitor completes a full chat round-trip with no login prompt", async ({ page, workbenchVisitor }) => {
  await page.route("**/v1/chat", (route) =>
    route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: uiMessageStream([
      { type: "data-response", id: "response", data: { intent: "plan_route", data: { itinerary: { ordered_points: ["p1", "p2"] } } } },
    ]) }),
  );
  await workbenchVisitor.enterWorkbench();
  /* The capture route is registered LAST so Playwright tries it first: it
   * falls through to the fixture's stream-door stub after recording, which
   * is what keeps the draft landing while the header is observed. */
  const guestTokens: (string | null)[] = [];
  await page.route("**/v1/v2/sessions/*/stream", (route) => {
    if (route.request().method() === "POST") guestTokens.push(route.request().headers()["x-animichi-guest-token"] ?? null);
    return route.fallback();
  });
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
  expect(guestTokens.length).toBe(1);
  expect(guestTokens[0]).toBeTruthy();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the visitor turn echoes into the transcript immediately", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "宇治で半日");
  await expect(page.getByRole("tabpanel", { name: "会話" }).getByText("宇治で半日")).toBeVisible();
});

test("a failed turn surfaces the error guidance and the dismiss button clears it", async ({ page, workbenchVisitor }) => {
  await page.route("**/v1/chat", (route) => route.abort("connectionreset"));
  await workbenchVisitor.enterWorkbench();
  await expect(page.getByRole("button", { name: "エラーを閉じる" })).toHaveCount(0);
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByText("うまく進みませんでした。もう一度試してください")).toBeVisible();
  await expect(page.getByRole("button", { name: "エラーを閉じる" })).toBeVisible();
  await page.getByRole("button", { name: "エラーを閉じる" }).click();
  await expect(page.getByText("うまく進みませんでした。もう一度試してください")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "エラーを閉じる" })).toHaveCount(0);
});

test("a session_error part renders the error guidance in place", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.stubAgentChat(agentErrorChunks());
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByText("うまく進みませんでした。もう一度試してください")).toBeVisible();
});

test("the composer locks while the fox answers and unlocks when the reply settles", async ({ page, workbenchVisitor }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/v1/chat", async (route) => {
    await held;
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: "" });
  });
  await workbenchVisitor.enterWorkbench();
  const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
  await input.fill("ユーフォ");
  await input.press("Enter");
  await expect(input).toBeDisabled();
  release();
  await expect(input).toBeEnabled();
});
