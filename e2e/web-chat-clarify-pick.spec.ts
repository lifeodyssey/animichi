import { CLARIFY_BLOCK, expect, sendWorkbenchMessage, test, uiMessageStream } from "./fixtures/workbench";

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

test("the chip click itself is the turn — it posts the structured pick and the fox answers", async ({ page, workbenchVisitor }) => {
  /* Devin thread 5's shape: clicking the clarification chip must reach the
   * fox through the deterministic selection channel — empty message parts
   * plus the candidate id and the pending clarification's revision — not
   * die as a local-only state update that never sends anything. */
  const picks: { selected_candidate_ids?: string[]; clarification_id?: number | null }[] = [];
  await page.route("**/v1/chat", (route) => {
    const body = route.request().postDataJSON() as { selected_candidate_ids?: string[]; clarification_id?: number | null };
    const isPick = body.selected_candidate_ids !== undefined;
    if (isPick) picks.push({ selected_candidate_ids: body.selected_candidate_ids, clarification_id: body.clarification_id ?? null });
    const chunks = isPick
      ? [{ type: "data-response", id: "response", data: { intent: "plan_route", data: { itinerary: { ordered_points: ["p1", "p2"] } } } }]
      : [{ type: "data-response", id: "response", data: { intent: "clarify", message: "どちらの日程にしましょう？", data: { clarification_id: 7, candidates: [{ id: "sat", title: "土曜日" }, { id: "sun", title: "日曜日" }] } } }];
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: uiMessageStream(chunks) });
  });
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ハルヒ");
  await expect(page.getByRole("button", { name: "土曜日" })).toBeVisible();

  await page.getByRole("button", { name: "土曜日" }).click();
  /* Zero typed follow-up: the click IS the answer, and the draft the fox
   * builds from the pick lands in the Draft pane on its own. */
  await expect.poll(() => picks).toEqual([{ selected_candidate_ids: ["sat"], clarification_id: 7 }]);
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
  await expect(page.getByText("うまく進みませんでした。もう一度試してください")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a clarification-only answer leaves the composer enabled for the visitor's reply", async ({ page, workbenchVisitor }) => {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/v1/chat", async (route) => {
    await held;
    return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: "data: [DONE]\n\n" });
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
