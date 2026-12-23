import { expect, test, sendWorkbenchMessage } from "./fixtures/workbench";

/**
 * Browser ACs of the v4 workbench error posture: every failure — a dead
 * transport, a terminal stream error — surfaces in-character guidance in
 * the visitor's language, never a bare error or a blank surface; validation
 * refusals name their own cause; and the dismiss control appears exactly
 * for the duration of the error.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  serviceWorkers: "block",
});

const GENERIC_ERROR = "うまく進みませんでした。もう一度試してください";
const UNSUPPORTED_FILE = "画像ファイルを選んでください（PNG・JPEG・WebP）";

test("a dead transport surfaces the error guidance with dismiss, and the echo survives", async ({ page, workbenchVisitor }) => {
  await page.route("**/v1/chat", (route) => route.abort("connectionreset"));
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByText(GENERIC_ERROR)).toBeVisible();
  await expect(page.locator("#workbench-pane-conversation").getByText("ユーフォ")).toBeVisible();
  await expect(page.getByRole("button", { name: "エラーを閉じる" })).toBeVisible();
  await page.getByRole("button", { name: "エラーを閉じる" }).click();
  await expect(page.getByText(GENERIC_ERROR)).toHaveCount(0);
});

test("a terminal upstream_unavailable part renders the same in-character guidance", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.stubTurnAnswers([{ type: "session_error", code: "upstream_unavailable", message: "backend down", retryable: true }]);
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByText(GENERIC_ERROR)).toBeVisible();
  await expect(page.getByText(/backend down/u)).toHaveCount(0);
});

test("a non-image attachment refuses locally with its own cause, before any network traffic", async ({ page, workbenchVisitor }) => {
  const recognizeCalls: string[] = [];
  await page.route("**/v1/v2/screenshots/recognize", (route) => {
    recognizeCalls.push(route.request().url());
    return route.fulfill({ json: { candidates: [] } });
  });
  await workbenchVisitor.enterWorkbench();
  const input = page.locator("input[type='file']");
  await input.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.getByText(UNSUPPORTED_FILE)).toBeVisible();
  expect(recognizeCalls).toEqual([]);
});

test("no dismiss control exists in the idle, working or settled posture", async ({ page, workbenchVisitor }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/v1/chat", async (route) => {
    await held;
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: "data: {\"type\":\"tool-input-start\",\"toolCallId\":\"t\",\"toolName\":\"resolve_anime\"}\n\ndata: [DONE]\n\n" });
  });
  await workbenchVisitor.enterWorkbench();
  await expect(page.getByRole("button", { name: "エラーを閉じる" })).toHaveCount(0);
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByText("場面を読み取っています")).toBeVisible();
  await expect(page.getByRole("button", { name: "エラーを閉じる" })).toHaveCount(0);
  release();
  await expect(page.getByText("場面を読み取っています")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "エラーを閉じる" })).toHaveCount(0);
});

test("the workbench renders even when the replay stream is unreachable", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.stubSignedOutSession();
  await workbenchVisitor.stubAuthStatus();
  await page.route("**/v1/v2/sessions/*/stream", (route) => route.abort("connectionreset"));
  const composer = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
  await page.goto("/chat");
  await expect(composer).toBeVisible();
  await expect(composer).toBeEnabled();
});
