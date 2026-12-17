import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures/anonymous-visitor";
import { CHAT_NOTICES } from "./fixtures/chat-notices";
import { historyReplayCopy } from "../apps/web/src/features/chat/history-replay-copy";

// SUT: the chat page's one reading column. Whatever the page says between its
// header and its input box starts on the line the messages start on, at every
// width, and nothing pushes the page sideways.

test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const COLUMN_WIDTH = 860;
const PHONE = { width: 390, height: 844 };
/** The phone's width less the panel's 20px inset on each side. */
const PHONE_COLUMN_WIDTH = 350;
/** Tall enough for an empty conversation to need no scrolling. */
const TALL = { width: 1440, height: 1080 };
/** The conversation's padding, plus, below, the gap its scroll anchor adds. */
const EMPTY_CONVERSATION_GAPS = { above: 24, below: 24 + 12 };
const DESKTOPS = [1280, 1440, 1920, 2560].map((width) => ({ width, height: 900 }));

/** The one conversation list — `.chat-conversation` while it has rows, its
 *  own region where a restore notice stands in for them (a failed or
 *  never-arriving read has no list to measure). `or` matches in DOM order,
 *  and the section always precedes its own list, so the region must be
 *  excluded whenever it HAS the list: only then does `.first()` read the
 *  list itself. Both fill the column. */
const messageList = (page: Page) => {
  const list = page.locator(".chat-conversation");
  const region = page.getByRole("region", { name: historyReplayCopy("ja").heading });
  return list.or(region.filter({ hasNot: list })).first();
};
const inputBox = (page: Page) => page.locator("form").filter({ has: page.getByRole("textbox") });

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error(`Nothing is drawn for ${String(locator)}`);
  return { left: Math.round(box.x), right: Math.round(box.x + box.width), width: Math.round(box.width) };
}

/** How far the page, or the conversation inside it, can be pushed sideways. */
function sidewaysScroll(page: Page): Promise<number> {
  return page.evaluate(() => Math.max(...[document.documentElement, ...document.querySelectorAll(".chat-page, .chat-page *")]
    .filter((element) => element === document.documentElement || getComputedStyle(element).overflowX === "auto")
    .map((element) => element.scrollWidth - element.clientWidth)));
}

for (const notice of CHAT_NOTICES) {
  test(`"${notice.name}" starts where the messages start`, async ({ page, anonymousVisitor }) => {
    await notice.stage(page, anonymousVisitor);
    const shown = notice.locate(page, "ja");
    await expect(shown).toBeVisible();
    for (const viewport of [...DESKTOPS, PHONE]) {
      await page.setViewportSize(viewport);
      const messages = await boxOf(messageList(page)), box = await boxOf(shown);
      const placement = { width: viewport.width, left: box.left, withinRight: box.right <= messages.right, sideways: await sidewaysScroll(page) };
      expect.soft(placement).toEqual({ width: viewport.width, left: messages.left, withinRight: true, sideways: 0 });
    }
  });
}

test("an empty conversation fills the panel from the header to the input box", async ({ page, anonymousVisitor }) => {
  await page.setViewportSize(TALL);
  await anonymousVisitor.enterChat();
  const start = page.locator("section").filter({ has: page.getByRole("heading", { level: 1 }) }).last();
  const { top, bottom } = await start.evaluate((element) => element.getBoundingClientRect());
  const above = top - await page.locator(".chat-page section > header").evaluate((element) => element.getBoundingClientRect().bottom);
  const below = await inputBox(page).evaluate((element) => element.getBoundingClientRect().top) - bottom;
  expect({ above: Math.round(above), below: Math.round(below) }).toEqual(EMPTY_CONVERSATION_GAPS);
});

test.describe("the column itself", () => {
  test.beforeEach(async ({ page, anonymousVisitor }) => {
    const [departure] = CHAT_NOTICES.filter((notice) => notice.name === "departure question");
    await departure?.stage(page, anonymousVisitor);
    await expect(page.locator(".chat-departure")).toBeVisible();
  });

  for (const viewport of DESKTOPS.slice(1)) {
    test(`holds the messages and the input box at ${String(viewport.width)}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      const messages = await boxOf(messageList(page));
      expect(messages.width).toBe(COLUMN_WIDTH);
      expect(await boxOf(inputBox(page))).toEqual(messages);
      expect(await boxOf(page.locator(".chat-departure"))).toEqual(messages);
    });
  }

  test("gives the messages the phone's whole width", async ({ page }) => {
    await page.setViewportSize(PHONE);
    expect((await boxOf(messageList(page))).width).toBe(PHONE_COLUMN_WIDTH);
  });

  test("holds the settled turn's activity", async ({ page }) => {
    await page.setViewportSize({ width: 2560, height: 900 });
    const label = await boxOf(page.locator(".chat-settled__summary > span")), messages = await boxOf(messageList(page));
    expect(label.left).toBeGreaterThanOrEqual(messages.left);
    expect(label.right).toBeLessThanOrEqual(messages.right);
  });
});
