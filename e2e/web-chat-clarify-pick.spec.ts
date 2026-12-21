import { expect, test, sendWorkbenchMessage, CLARIFY_BLOCK, UJI_DRAFT } from "./fixtures/workbench";

/**
 * Browser ACs of the clarify journey on the v4 workbench: the fox's
 * ClarifyChoiceChips micro-block renders inline in the transcript, picking
 * a chip is accepted by the Session without an error posture or stray
 * network traffic, and the visitor's follow-up turn flows to the edge and
 * lands the draft in the Draft pane.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  serviceWorkers: "block",
});

test("the clarify chips render inline from the streamed micro-block", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.stubTurnAnswers([CLARIFY_BLOCK]);
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ハルヒ");
  await expect(page.getByRole("button", { name: "土曜日" })).toBeVisible();
  await expect(page.getByRole("button", { name: "日曜日" })).toBeVisible();
});

test("picking a chip keeps the session in a clean posture and the follow-up reaches the edge", async ({ page, workbenchVisitor }) => {
  const texts: string[] = [];
  await page.route("**/v1/v2/sessions/*/messages", (route) => {
    const body = route.request().postDataJSON() as { text?: string };
    if (typeof body.text === "string") texts.push(body.text);
    /* The first turn asks which day; the follow-up lands the draft. */
    const parts = texts.length === 1 ? [CLARIFY_BLOCK] : [UJI_DRAFT];
    const body2 = parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: body2 });
  });
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ハルヒ");
  await expect(page.getByRole("button", { name: "土曜日" })).toBeVisible();

  /* Pick the chip, then send the follow-up the choice implies — the edge
   * sees the visitor's own words, the draft lands, and no error posture
   * ever appears. */
  await page.getByRole("button", { name: "土曜日" }).click();
  await expect(page.getByText("うまく進みませんでした。もう一度試してください")).toHaveCount(0);
  await sendWorkbenchMessage(page, "土曜日でお願い");
  await expect.poll(() => texts).toEqual(["ハルヒ", "土曜日でお願い"]);
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a clarification-only answer leaves the composer enabled for the visitor's reply", async ({ page, workbenchVisitor }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/v1/v2/sessions/*/messages", async (route) => {
    await held;
    const frame = `data: ${JSON.stringify({ type: "fox_stage", stage: "planning" })}\n\n`;
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: frame });
  });
  await workbenchVisitor.enterWorkbench();
  const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
  await sendWorkbenchMessage(page, "ハルヒ");
  await expect(input).toBeDisabled();
  release();
  await expect(input).toBeEnabled();
  /* The production text-only reply settles on `planning`: the strip must not
   * pulse working guidance forever after the turn has ended. */
  await expect(page.getByText("巡る順番を考えています")).toHaveCount(0);
});
