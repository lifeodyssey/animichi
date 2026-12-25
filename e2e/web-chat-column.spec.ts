import type { Page } from "@playwright/test";
import { expect, test, sendWorkbenchMessage, UJI_DRAFT } from "./fixtures/workbench";

/**
 * SUT: the `/chat` workbench's layout geometry. The v4 surface is a
 * progressive three-pane workbench, not a single reading column: on desktop
 * the conversation, draft and map sit side by side; on a phone exactly one
 * pane is visible behind the tab switcher, the composer anchors to the
 * viewport bottom, and nothing ever pushes the page sideways.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** How far the page can be pushed sideways — the zero-overflow contract. */
function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

test("desktop opens on Act 1 launchpad and expands into Act 2 split canvas once populated", async ({ page, workbenchVisitor }) => {
  await page.setViewportSize(DESKTOP);
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  await workbenchVisitor.enterWorkbench();
  await expect(page.locator("[data-workbench-act='launchpad']")).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.locator("[data-workbench-act='canvas']")).toBeVisible();
  const stream = await page.locator("#workbench-pane-conversation").boundingBox();
  const map = await page.locator("#workbench-pane-map").boundingBox();
  expect(stream).not.toBeNull();
  expect(map).not.toBeNull();
  expect(Math.round(stream?.x ?? -1)).toBeLessThan(Math.round(map?.x ?? -1));
});

test("the phone shows zero stacked text tabs and scrolls single-pane with inline map preview", async ({ page, workbenchVisitor }) => {
  await page.setViewportSize(PHONE);
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  await workbenchVisitor.enterWorkbench();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await sendWorkbenchMessage(page, "ユーフォ");
  await expect(page.locator("#workbench-pane-draft").getByText("宇治橋")).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  expect(await sidewaysScroll(page)).toBe(0);
});

test("no viewport width pushes the workbench sideways", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.enterWorkbench();
  for (const width of [320, 375, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await sidewaysScroll(page), `width ${String(width)}`).toBe(0);
  }
});
