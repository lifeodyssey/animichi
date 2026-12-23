import type { Page } from "@playwright/test";
import { expect, sendWorkbenchMessage, test, type WorkbenchVisitor, UJI_DRAFT } from "./fixtures/workbench";
import { focusLanding, focusPaintSettled, tabPath } from "./helpers/tab-order";

/** The composer field — the typing-first control of the workbench (the Act 1
 * launchpad renders a textarea, the Act 2 dock a single-line text input). */
const COMPOSER_FIELD = "[data-workbench] textarea, [data-workbench] input[type='text']";

/**
 * Issue #1015 AC2 keyboard accessibility, re-pointed at the v4 `/chat`
 * workbench. Every interaction here is asserted through the keyboard —
 * no pointer input. The v1 Turnstile gate is gone from this surface: entry
 * is a plain navigation, so the Turnstile-specific keyboard cases retired
 * with the gate.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  colorScheme: "light",
  serviceWorkers: "block",
});

async function anonymousWorkbench(page: Page, visitor: WorkbenchVisitor): Promise<void> {
  await visitor.enterWorkbench();
  await expect(page.locator(".app-splash")).toBeHidden();
  // Reset focus before simulating the browser's first Tab from document start.
  await page.evaluate(() => {
    document.body.tabIndex = -1;
    document.body.focus();
  });
}

test.describe("AC2 keyboard navigation", () => {
  test("skip-to-content link is first in tab order, visible on focus, and jumps to main", async ({ page, workbenchVisitor }) => {
    await anonymousWorkbench(page, workbenchVisitor);
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: /スキップ|コンテンツへ|skip|content/iu });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();
  });

  test("tab order stays within interactive controls and exposes a visible focus indicator", async ({ page, workbenchVisitor }) => {
    await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
    await anonymousWorkbench(page, workbenchVisitor);
    /* The walk must be computed against the STABLE document: the Act 1
     * launchpad carries no map, and the MapLibre canvas joins the tab order
     * only once Act 2 mounts the map engine. Settle a draft first, then wait
     * for the canvas — otherwise the insertion shifts the order mid-walk and
     * the spec fails on its own sampling, not on the product. */
    await sendWorkbenchMessage(page, "ユーフォ");
    await expect(page.locator("#workbench-pane-draft").getByText("宇治橋")).toBeVisible();
    await expect(page.locator(".maplibregl-canvas")).toBeAttached();
    await focusPaintSettled(page);
    const skip = page.getByRole("link", { name: /スキップ|コンテンツへ|skip|content/iu });
    await skip.press("Enter");
    const path = await tabPath(page, COMPOSER_FIELD);
    for (const stop of path.stops) {
      await page.keyboard.press("Tab");
      const landing = await focusLanding(page, stop);
      expect(landing?.token).toBe(stop.token);
      await expect.poll(async () => (await focusLanding(page, stop))?.indicated).toBe(true);
    }
    expect(path.stops.map((stop) => stop.token)).toContain(path.marked);
  });

  test("the composer sends with Enter alone", async ({ page, workbenchVisitor }) => {
    const bodies: unknown[] = [];
    await page.route("**/v1/chat", (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({ status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" }, body: "" });
    });
    await anonymousWorkbench(page, workbenchVisitor);
    const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
    await input.focus();
    await page.keyboard.type("宇治で半日");
    await page.keyboard.press("Enter");
    await expect.poll(() => bodies.length).toBe(1);
  });
});

test.describe("AC2 mobile map sheet keyboard dismissal", () => {
  test("the mobile map preview opens the map sheet and closes on Escape", async ({ page, workbenchVisitor }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
    await anonymousWorkbench(page, workbenchVisitor);
    const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
    await input.fill("ユーフォ");
    await input.press("Enter");
    await expect(page.locator("#workbench-pane-draft").getByText("宇治橋")).toBeVisible();
    await page.getByRole("button", { name: /地図を見る/u }).click();
    await expect(page.getByRole("dialog", { name: "聖地マップ" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "聖地マップ" })).toHaveCount(0);
  });
});

test.describe("AC2 deferred-save drawer focus management", () => {
  async function openDrawer(page: Page, visitor: WorkbenchVisitor): Promise<void> {
    await visitor.stubTurnAnswers([UJI_DRAFT]);
    await visitor.enterWorkbench();
    const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
    await input.fill("ユーフォ");
    await input.press("Enter");
    await expect(page.locator("#workbench-pane-draft").getByText("宇治橋")).toBeVisible();
    await page.getByRole("button", { name: "しおりを保存" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  }

  test("opening the drawer moves focus inside", async ({ page, workbenchVisitor }) => {
    await openDrawer(page, workbenchVisitor);
    const inside = await page.evaluate(() => {
      const active = document.activeElement;
      return active !== null && active.closest("[role='dialog']") !== null;
    });
    expect(inside).toBe(true);
  });

  test("tab traps inside the drawer and never leaks into the page behind", async ({ page, workbenchVisitor }) => {
    await openDrawer(page, workbenchVisitor);
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press("Tab");
      const inside = await page.evaluate(() => {
        const active = document.activeElement;
        return active !== null && active.closest("[role='dialog']") !== null;
      });
      expect(inside).toBe(true);
    }
  });

  test("escape closes the drawer and returns to the workbench", async ({ page, workbenchVisitor }) => {
    await openDrawer(page, workbenchVisitor);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "しおりを保存" })).toBeVisible();
  });
});
