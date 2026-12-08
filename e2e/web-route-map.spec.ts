import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures/anonymous-visitor";
import { stubBasemapOutage, stubBlankBasemap } from "./fixtures/blank-basemap";
import { filled, obscured, overlapping, pictureOf, placed } from "./fixtures/map-picture";
import { ROUTE_SURFACES, askForRoute } from "./fixtures/route-surfaces";
import type { PlannedPlace } from "./fixtures/saved-route";

/**
 * SUT: the map of a route, on the chat's route card and on a saved route's page.
 * It looks closely at the stops: all of them in view and filling it, their pins apart
 * and clear of the map's own button, still so when the window changes shape.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const PHONE_ON_ITS_SIDE = { width: 844, height: 390 };
const SAME_PLACE_PX = 1;
const CREDITS_BUTTON = ".maplibregl-ctrl-attrib-button";
const CREDITS = /OpenStreetMap contributors/u;

/** Three stops, sixteen minutes on foot. */
const SHORT_WALK: readonly PlannedPlace[] = [
  { name: "宇治橋", lat: 34.8931, lng: 135.8069 },
  { name: "宇治神社", lat: 34.8921, lng: 135.8113 },
  { name: "大吉山展望台", lat: 34.8902, lng: 135.8158 },
];
const ONE_STOP: readonly PlannedPlace[] = [{ name: "宇治橋", lat: 34.8931, lng: 135.8069 }];
const ONE_SPOT_TWICE: readonly PlannedPlace[] = [...ONE_STOP, { name: "宇治橋の碑", lat: 34.8931, lng: 135.8069 }];
const HUNDRED_METRES: readonly PlannedPlace[] = [...ONE_STOP, { name: "宇治橋東詰", lat: 34.8931, lng: 135.808 }];
/** As near as two stops come: the planner makes one stop of anything nearer. */
const FIFTY_METRES: readonly PlannedPlace[] = [...ONE_STOP, { name: "橋姫神社", lat: 34.8931, lng: 135.80745 }];
const TENS_OF_KM: readonly PlannedPlace[] = [...ONE_STOP, { name: "姫路城", lat: 34.8394, lng: 134.6939 }, { name: "大津港", lat: 35.0116, lng: 135.8642 }];
const FIFTY_STOPS: readonly PlannedPlace[] = Array.from({ length: 50 }, (_, index) => ({
  name: `スポット${String(index + 1)}`, lat: 34.88 + (index % 7) * 0.004, lng: 135.78 + Math.floor(index / 7) * 0.006,
}));

async function seriousFaults(page: Page, within: string): Promise<string[]> {
  await expect(page.locator(".app-splash")).toBeHidden();
  const { violations } = await new AxeBuilder({ page }).include(within).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  return violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id }) => id);
}

const CLOSE_LOOKS = ROUTE_SURFACES.flatMap((surface) => [DESKTOP, PHONE].map((viewport) => ({ ...surface, viewport })));

for (const { name, show, viewport } of CLOSE_LOOKS) {
  test.describe(`${name}, ${String(viewport.width)}px wide`, () => {
    test.use({ viewport });
    test.beforeEach(async ({ page }) => { await stubBlankBasemap(page); });

    test("a short walk fills the map, its pins apart", async ({ page, anonymousVisitor }) => {
      await show(page, anonymousVisitor, { places: SHORT_WALK });
      const picture = await pictureOf(page, 3);
      expect(filled(picture)).toBeGreaterThanOrEqual(0.5);
      expect(overlapping(picture)).toEqual([]);
      expect(obscured(picture)).toEqual([]);
    });

    for (const [gap, places] of [["a hundred metres", HUNDRED_METRES], ["fifty metres", FIFTY_METRES]] as const) {
      test(`two stops ${gap} apart have two pins apart`, async ({ page, anonymousVisitor }) => {
        await show(page, anonymousVisitor, { places });
        const picture = await pictureOf(page, 2);
        expect(overlapping(picture)).toEqual([]);
        expect(obscured(picture)).toEqual([]);
      });
    }

    for (const [route, places] of [["one stop", ONE_STOP], ["two stops on one spot", ONE_SPOT_TWICE], ["fifty stops", FIFTY_STOPS], ["stops tens of kilometres apart", TENS_OF_KM]] as const) {
      test(`${route}: every pin is in plain view`, async ({ page, anonymousVisitor }) => {
        await show(page, anonymousVisitor, { places });
        expect(obscured(await pictureOf(page, places.length))).toEqual([]);
      });
    }
  });
}

for (const { name, show } of ROUTE_SURFACES) {
  test.describe(`${name}, on a phone`, () => {
    test.use({ viewport: PHONE });
    test.beforeEach(async ({ page }) => { await stubBlankBasemap(page); });

    test("turned on its side, shows the map it would have opened with", async ({ page, anonymousVisitor }) => {
      await page.setViewportSize(PHONE_ON_ITS_SIDE);
      await show(page, anonymousVisitor, { places: SHORT_WALK });
      const opened = placed(await pictureOf(page, 3));
      await page.setViewportSize(PHONE);
      await show(page, anonymousVisitor, { places: SHORT_WALK });
      await pictureOf(page, 3);
      await page.setViewportSize(PHONE_ON_ITS_SIDE);
      await expect(async () => {
        const turned = placed(await pictureOf(page, 3));
        expect(turned.map((at, index) => Math.abs(at - (opened[index] ?? Number.NaN)) <= SAME_PLACE_PX)).toEqual(opened.map(() => true));
      }).toPass({ timeout: 5000 });
    });
  });
}

for (const { name, show } of ROUTE_SURFACES) {
  test.describe(`${name}, whose map it is`, () => {
    test.use({ hasTouch: true });
    test.beforeEach(async ({ page, anonymousVisitor }) => {
      await stubBlankBasemap(page);
      await show(page, anonymousVisitor, { places: SHORT_WALK });
      await pictureOf(page, 3);
    });

    test("is told to a click", async ({ page }) => {
      await page.locator(CREDITS_BUTTON).click();
      await expect(page.getByText(CREDITS)).toBeVisible();
    });

    test("is told to a tap", async ({ page }) => {
      await page.locator(CREDITS_BUTTON).tap();
      await expect(page.getByText(CREDITS)).toBeVisible();
    });

    test("is told to a keyboard", async ({ page }) => {
      const button = page.getByRole("group").getByLabel("地図の出典");
      await expect(async () => {
        await page.keyboard.press("Tab");
        await expect(button).toBeFocused({ timeout: 50 });
      }).toPass({ timeout: 10_000, intervals: [0] });
      await page.keyboard.press("Enter");
      await expect(page.getByText(CREDITS)).toBeVisible();
    });
  });
}

for (const { name, show, card } of ROUTE_SURFACES) {
  test.describe(`${name}, read aloud`, () => {
    test("has no serious fault with its map", async ({ page, anonymousVisitor }) => {
      await stubBlankBasemap(page);
      await show(page, anonymousVisitor, { places: SHORT_WALK });
      await pictureOf(page, 3);
      expect(await seriousFaults(page, card)).toEqual([]);
    });

    test("has no serious fault when the map cannot load", async ({ page, anonymousVisitor }) => {
      await stubBasemapOutage(page);
      await show(page, anonymousVisitor, { places: SHORT_WALK });
      await expect(page.locator(".chat-map-fallback")).toBeVisible();
      expect(await seriousFaults(page, card)).toEqual([]);
    });
  });
}

test.describe("places the plan left out", () => {
  test.beforeEach(async ({ page }) => { await stubBlankBasemap(page); });

  test("do not draw the map away from the route, and show only where it looks", async ({ page, anonymousVisitor }) => {
    const leftOut = [{ name: "平等院", lat: 34.8915, lng: 135.8095 }, { name: "姫路城", lat: 34.8394, lng: 134.6939 }];
    await askForRoute(page, anonymousVisitor, { places: SHORT_WALK, leftOut });
    expect(filled(await pictureOf(page, 3))).toBeGreaterThanOrEqual(0.5);
    await expect(page.locator(".chat-map-pin--dimmed")).toHaveCount(1);
  });
});
