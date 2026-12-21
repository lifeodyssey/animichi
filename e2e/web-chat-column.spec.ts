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

test("desktop shows the three panes side by side", async ({ page, workbenchVisitor }) => {
  await page.setViewportSize(DESKTOP);
  await workbenchVisitor.enterWorkbench();
  await expect(page.getByRole("tabpanel", { name: "会話" })).toBeVisible();
  await expect(page.getByRole("tabpanel", { name: "下書き" })).toBeVisible();
  await expect(page.getByRole("tabpanel", { name: "地図" })).toBeVisible();
  const conversation = await page.getByRole("tabpanel", { name: "会話" }).boundingBox();
  const draft = await page.getByRole("tabpanel", { name: "下書き" }).boundingBox();
  expect(conversation).not.toBeNull();
  expect(draft).not.toBeNull();
  expect(Math.round(conversation?.x ?? -1)).toBeLessThan(Math.round(draft?.x ?? -1));
});

test("the phone shows exactly one pane and the composer anchors to the bottom", async ({ page, workbenchVisitor }) => {
  await page.setViewportSize(PHONE);
  await workbenchVisitor.enterWorkbench();
  await expect(page.getByRole("tabpanel", { name: "会話" })).toBeVisible();
  await expect(page.getByRole("tabpanel", { name: "下書き" })).toBeHidden();
  await expect(page.getByRole("tabpanel", { name: "地図" })).toBeHidden();
  const composer = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
  const box = await composer.boundingBox();
  expect(box).not.toBeNull();
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(PHONE.height * 0.6);
  expect(await sidewaysScroll(page)).toBe(0);
});

test("the tab switcher moves the visible pane on the phone", async ({ page, workbenchVisitor }) => {
  await page.setViewportSize(PHONE);
  await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
  await workbenchVisitor.enterWorkbench();
  await sendWorkbenchMessage(page, "ユーフォ");
  await page.getByRole("tab", { name: "下書き" }).click();
  await expect(page.getByRole("tabpanel", { name: "下書き" })).toBeVisible();
  await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
  await expect(page.getByRole("tabpanel", { name: "会話" })).toBeHidden();
  expect(await sidewaysScroll(page)).toBe(0);
});

test("no viewport width pushes the workbench sideways", async ({ page, workbenchVisitor }) => {
  await workbenchVisitor.enterWorkbench();
  for (const width of [320, 375, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await sidewaysScroll(page), `width ${String(width)}`).toBe(0);
  }
});
