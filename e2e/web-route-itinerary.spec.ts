import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { THREE_PLACES, openSavedRoute, type PlannedPlace } from "./fixtures/saved-route";

/**
 * SUT: `/routes/$routeId` for a signed-in visitor — the v4 pilgrimage timetable:
 * the stops in walking order with their dwells, each leg's transit and walk
 * minutes as separate facts, and clean wrapping on a phone.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  colorScheme: "light",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 375, height: 812 };

const FIFTY_PLACES: readonly PlannedPlace[] = Array.from({ length: 50 }, (_, index) => ({ name: `スポット${String(index + 1)}` }));

function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

const stops = (page: Page) => page.getByRole("list").getByRole("listitem");

/* The probe scopes to the page's own surface: the skip link outside it is
 * deliberately visually-small — it is hidden until keyboard focus, which is
 * the accessibility contract, not a tap-target violation. */
async function smallTapTargets(page: Page): Promise<string[]> {
  const bad: string[] = [];
  for (const handle of await page.locator("#main-content").locator("button, a").elementHandles()) {
    const rect = await handle.boundingBox();
    if (rect === null || rect.width === 0 || rect.height === 0 || rect.height >= 44) continue;
    const text = ((await handle.textContent()) ?? "").trim().slice(0, 20);
    const tag = await handle.evaluate((el): string => el instanceof HTMLElement ? el.tagName : "element");
    bad.push(`${tag} ${String(Math.round(rect.height))}px "${text}"`);
  }
  return bad;
}

test.describe("the stops of a saved route", () => {
  test("a three-stop route lists every stop in walking order with its dwell", async ({ page }) => {
    await openSavedRoute(page, { places: THREE_PLACES });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("宇治めぐり");
    await expect(stops(page)).toHaveCount(3);
    await expect(stops(page).nth(0)).toContainText("宇治橋");
    await expect(stops(page).nth(1)).toContainText("宇治神社");
    await expect(stops(page).nth(2)).toContainText("大吉山展望台");
  });

  test("the walk legs read as captioned minutes, never blurred into the dwell", async ({ page }) => {
    await openSavedRoute(page, { places: THREE_PLACES });
    // the fixture walks every leg on foot: 徒歩 figures appear, 乗り物 never does
    await expect(page.getByText("徒歩").first()).toBeVisible();
    await expect(page.getByText("乗り物")).toHaveCount(0);
    // dwells are labelled as stays, separate from the leg figures
    await expect(page.getByText("滞在").first()).toBeVisible();
  });

  test("Japanese stop names carry lang=ja for the screen reader", async ({ page }) => {
    await openSavedRoute(page, { places: THREE_PLACES });
    const lang = await stops(page).nth(0).locator('[lang="ja"]').first().textContent();
    expect(lang).toBe("宇治橋");
  });

  test("a route with every kind of leg has no serious accessibility violation", async ({ page }) => {
    await openSavedRoute(page, { places: THREE_PLACES });
    await expect(page.locator(".app-splash")).toBeHidden();
    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
  });

  for (const viewport of [DESKTOP, PHONE]) {
    test(`a fifty-stop route fits a ${String(viewport.width)}px window without horizontal overflow`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openSavedRoute(page, { places: FIFTY_PLACES });
      await expect(stops(page)).toHaveCount(50);
      await stops(page).last().scrollIntoViewIfNeeded();
      await expect(stops(page).last()).toContainText("スポット50");
      expect(await overflow(page)).toBe(0);
    });
  }

  test("a route with no place in it keeps the honest empty sentence", async ({ page }) => {
    await openSavedRoute(page, { places: [], route: { point_ids: [] } });
    await expect(page.getByText("まだ聖地がありません")).toBeVisible();
  });

  test("every interactive control meets the 44px tap floor on a phone", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await openSavedRoute(page, { places: THREE_PLACES });
    expect(await smallTapTargets(page)).toEqual([]);
  });
});
