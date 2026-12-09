import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { stubBasemapOutage, stubBlankBasemap } from "./fixtures/blank-basemap";
import { THREE_PLACES, openSavedRoute, type PlannedPlace } from "./fixtures/saved-route";

/**
 * SUT: `/routes/$routeId` for a signed-in visitor — the plan of the route they
 * saved, drawn as the chat's route card draws it: each stop in walking order with
 * its time and its frame from the show, and the trail on a map.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  colorScheme: "light",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SWIPE = 200;
const SWIPE_STEP = 10;
const PLACEHOLDER = /準備(?:中|しています)/u;

const LONG_NAME = "京阪電気鉄道宇治線宇治駅前のバスのりばから見える宇治橋西詰交差点と通圓茶屋のある風景".repeat(2);
const UNEVEN_PLACES: readonly PlannedPlace[] = [
  { name: "宇治橋" },
  { name: "写真なし", screenshot: "" },
  { name: "写真が消えた", screenshot: "/img/gone.png" },
  { name: "時刻なし", arrive: "", depart: "" },
  { name: LONG_NAME },
];
const FIFTY_PLACES: readonly PlannedPlace[] = Array.from({ length: 50 }, (_, index) => ({ name: `スポット${String(index + 1)}` }));

const stops = (page: Page) => page.getByRole("list", { name: "ルートのタイムライン" }).getByRole("listitem");
const pins = (page: Page) => page.locator(".chat-route-pin");

function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

/** The pictures a visitor would see as a broken image. */
function brokenPictures(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.src));
}

/** Each stop's left edge of its name: one column when every stop is laid out alike. */
async function nameColumns(page: Page): Promise<number[]> {
  const lefts = await page.locator(".chat-itinerary__name").evaluateAll((names) => names.map((name) => Math.round(name.getBoundingClientRect().left)));
  return [...new Set(lefts)];
}

test.describe("the stops of a saved route", () => {
  test.beforeEach(async ({ page }) => { await stubBlankBasemap(page); });

  test("a three-stop route lists every stop in walking order with its time, picture and walk", async ({ page }) => {
    await openSavedRoute(page, { places: THREE_PLACES });
    await expect(stops(page).locator(".chat-itinerary__name")).toHaveText(["宇治橋", "宇治神社", "大吉山展望台"]);
    await expect(stops(page).locator("time")).toHaveText(["09:00–09:20", "09:25–09:45", "09:51–10:11"]);
    await expect(stops(page).getByText(/^徒歩/u)).toHaveText(["徒歩5分", "徒歩6分"]);
    const pictures = await stops(page).locator("img").evaluateAll((images) => images.map((image) => new URL((image as HTMLImageElement).src).pathname));
    expect(pictures).toEqual(["/img/p1.png", "/img/p2.png", "/img/p3.png"]);
    await expect(page.getByRole("main")).not.toContainText(PLACEHOLDER);
  });

  test("the stops have no serious accessibility violation", async ({ page }) => {
    await openSavedRoute(page, { places: UNEVEN_PLACES });
    await expect(stops(page)).toHaveCount(UNEVEN_PLACES.length);
    await expect(page.locator(".app-splash")).toBeHidden();
    const results = await new AxeBuilder({ page }).include(".chat-itinerary__timeline").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
    expect(results.violations.filter(({ impact }) => impact === "serious" || impact === "critical")).toEqual([]);
  });

  for (const viewport of [DESKTOP, PHONE]) {
    test(`stops with something missing stay in line at ${String(viewport.width)}px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openSavedRoute(page, { places: UNEVEN_PLACES });
      await expect(stops(page)).toHaveCount(UNEVEN_PLACES.length);
      await expect(page.getByRole("img", { name: /^写真が消えた · / })).toBeVisible();
      expect(await nameColumns(page)).toHaveLength(1);
      expect(await brokenPictures(page)).toEqual([]);
      expect(await overflow(page)).toBe(0);
    });

    test(`a fifty-stop route fits a ${String(viewport.width)}px window`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openSavedRoute(page, { places: FIFTY_PLACES });
      await expect(stops(page)).toHaveCount(50);
      await stops(page).last().scrollIntoViewIfNeeded();
      await expect(stops(page).last()).toContainText("スポット50");
      expect(await nameColumns(page)).toHaveLength(1);
      expect(await overflow(page)).toBe(0);
    });
  }

  test("a route with no place in it keeps the sentence for an empty route", async ({ page }) => {
    await openSavedRoute(page, { places: [], route: { point_ids: [] } });
    await expect(page.getByText("このルートにはまだ地点がありません")).toBeVisible();
    await expect(page.getByRole("img", { name: "ルートマップ" })).toHaveCount(0);
  });

  test("a walked route keeps its completed badge", async ({ page }) => {
    await openSavedRoute(page, { places: THREE_PLACES, route: { status: "completed" } });
    await expect(page.getByText(/^完走 /u)).toBeVisible();
    await expect(stops(page)).toHaveCount(3);
  });
});

test.describe("the trail of a saved route", () => {
  test("the map numbers every stop where it is and joins them in walking order", async ({ page }) => {
    await stubBlankBasemap(page);
    await openSavedRoute(page, { places: THREE_PLACES });
    await expect(pins(page)).toHaveText(["1", "2", "3"]);
    // Each stop lies east of the one before it, so a pin out of place or out of order breaks the sequence.
    const lefts = await pins(page).evaluateAll((all) => all.map((pin) => pin.getBoundingClientRect().left));
    expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
    expect(new Set(lefts.map(Math.round)).size).toBe(3);
    const line = await page.locator(".chat-route-map__line").getAttribute("points");
    expect(line?.split(" ")).toHaveLength(3);
  });

  test("a map that cannot load says so and offers the map app, as in chat", async ({ page }) => {
    await stubBasemapOutage(page);
    await openSavedRoute(page, { places: THREE_PLACES });
    const fallback = page.locator(".chat-map-fallback");
    await expect(fallback.getByRole("status")).toBeVisible();
    await expect(fallback.getByRole("link")).toHaveAttribute("href", /query=34\.8931,135\.79$/u);
    await expect(stops(page)).toHaveCount(3);
  });
});

/** One finger drawn up the page, touch by touch: the browser's synthesized scroll
 * gesture moves the page on macOS and did nothing on the Linux runner. */
async function swipeUp(page: Page, { x, y }: Readonly<{ x: number; y: number }>): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  for (let drawn = SWIPE_STEP; drawn <= SWIPE; drawn += SWIPE_STEP)
    await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - drawn }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test.describe("on a phone", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test("a swipe that starts on the map scrolls the page", async ({ page }) => {
    await stubBlankBasemap(page);
    await openSavedRoute(page, { places: FIFTY_PLACES });
    await expect(pins(page)).toHaveCount(50);
    const map = await page.getByRole("img", { name: "ルートマップ" }).boundingBox();
    const start = { x: Math.round((map?.x ?? 0) + (map?.width ?? 0) / 2), y: Math.round((map?.y ?? 0) + (map?.height ?? 0) / 2) };
    await swipeUp(page, start);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  });
});
