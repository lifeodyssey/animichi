import { expect, test, sendWorkbenchMessage, UJI_DRAFT } from "./fixtures/workbench";

/**
 * Browser ACs of point selection on the v4 workbench: tapping a stop in one
 * pane selects it in BOTH — the draft row presses, and the map pane's
 * accessible Point list marks it `aria-current="location"` — so the visitor
 * reads one selection state across the whole surface.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  serviceWorkers: "block",
});

async function draftReady(page: Parameters<typeof sendWorkbenchMessage>[0], visitor: { stubTurnAnswers: (parts: readonly unknown[]) => Promise<void>; enterWorkbench: () => Promise<void> }): Promise<void> {
  await visitor.stubTurnAnswers([UJI_DRAFT]);
  await visitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
}

test("tapping a draft stop marks it current in the map pane's accessible list", async ({ page, workbenchVisitor }) => {
  await draftReady(page, workbenchVisitor);
  const draft = page.getByRole("tabpanel", { name: "下書き" });
  const anchor = draft.getByRole("button", { name: /宇治橋/u }).first();
  await expect(page.getByRole("tabpanel", { name: "地図" }).locator("[aria-current='location']")).toHaveCount(0);
  await anchor.click();
  await expect(anchor).toHaveAttribute("aria-pressed", "true");
  const mapPane = page.getByRole("tabpanel", { name: "地図" });
  await expect(mapPane.locator("[aria-current='location']")).toHaveCount(1);
  await expect(mapPane.locator("[aria-current='location']")).toContainText("宇治橋");
});

test("tapping a stop in the map list presses the draft row of the same stop", async ({ page, workbenchVisitor }) => {
  await draftReady(page, workbenchVisitor);
  const mapPane = page.getByRole("tabpanel", { name: "地図" });
  /* Keyboard activation: at this viewport the collapsed MapLibre attribution
   * control overlays the first row's center pixel, so the operability proof
   * is focus+Enter — the same activation path a keyboard visitor takes. */
  const row = mapPane.getByRole("button", { name: /宇治橋/u }).first();
  await row.focus();
  await row.press("Enter");
  const draft = page.getByRole("tabpanel", { name: "下書き" });
  await expect(draft.getByRole("button", { name: /宇治橋/u }).first()).toHaveAttribute("aria-pressed", "true");
});

test("selection survives a follow-up turn instead of being reset by the stream", async ({ page, workbenchVisitor }) => {
  await draftReady(page, workbenchVisitor);
  await page.getByRole("tabpanel", { name: "下書き" }).getByRole("button", { name: /宇治橋/u }).first().click();
  await sendWorkbenchMessage(page, "もう少しゆっくりにして");
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByRole("button", { name: /宇治橋/u }).first()).toHaveAttribute("aria-pressed", "true");
});
