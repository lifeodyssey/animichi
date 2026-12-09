import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures/anonymous-visitor";

// SUT: the peeking fox. Its picture is cut straight along the right and the
// bottom, so wherever it appears those two sides have to meet an edge it can
// peek from behind, and it must cover nothing a visitor reads or presses.

test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

/** The last is a 2048×768 window at 200% zoom: the shortest sidebar there is. */
const VIEWPORTS = [[1440, 900], [1280, 720], [1024, 768], [1024, 384]].map(([width = 0, height = 0]) => ({ width, height }));
const SESSION_JWT = "eyJhbGciOiJFZERTQSJ9.eyJleHAiOjQxMDI0NDQ4MDB9.c2ln";

interface Corner { readonly right: number; readonly bottom: number }

const fox = (page: Page) => page.locator('img[src*="fox-peek"]');

/** How far, in pixels, the fox's two cut sides are from the corner's edges. */
async function gapsToCorner(page: Page, corner: Corner): Promise<Corner> {
  const { right, bottom } = await fox(page).evaluate((picture) => picture.getBoundingClientRect());
  return { right: Math.abs(corner.right - right), bottom: Math.abs(corner.bottom - bottom) };
}

/** The words of every one of `neighbours` the fox's picture lies over. */
async function coveredByFox(page: Page, neighbours: Locator): Promise<string[]> {
  const picture = await fox(page).evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect);
  return neighbours.evaluateAll((elements, box) => elements.filter((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return left < box.right && right > box.left && top < box.bottom && bottom > box.top;
  }).map((element) => element.textContent), picture);
}

async function expectInCorner(page: Page, corner: Corner, neighbours: Locator): Promise<void> {
  await expect(fox(page)).toBeInViewport({ ratio: 1 });
  const gaps = await gapsToCorner(page, corner);
  expect.soft(gaps.right).toBeLessThan(1);
  expect.soft(gaps.bottom).toBeLessThan(1);
  expect.soft(await coveredByFox(page, neighbours)).toEqual([]);
}

/** The sidebar's right border, and the line above its login button. */
function sidebarCorner(sidebar: Locator): Promise<Corner> {
  return sidebar.evaluate((aside) => ({
    right: aside.getBoundingClientRect().left + aside.clientLeft + aside.clientWidth,
    bottom: aside.lastElementChild?.getBoundingClientRect().top ?? Number.NaN,
  }));
}

async function openEmptyHome(page: Page): Promise<void> {
  await page.route("**/api/auth/get-session", (route) =>
    route.fulfill({ headers: { "set-auth-jwt": SESSION_JWT }, json: { session: { token: SESSION_JWT }, user: { id: "e2e-user", email: "fan@example.com" } } }),
  );
  await page.route("**/v1/users/saved-routes", (route) => route.fulfill({ json: { saved_routes: [] } }));
  await page.route("**/catalog/public/popular*", (route) => route.fulfill({ json: { bangumi: [] } }));
  await page.goto("/");
  await expect(page.locator('[data-splash="static"]')).toBeHidden();
}

for (const viewport of VIEWPORTS) {
  test.describe(`at ${String(viewport.width)}×${String(viewport.height)}`, () => {
    test.use({ viewport });

    test("the fox peeks from the corner of a guest's sidebar", async ({ page, anonymousVisitor }) => {
      await anonymousVisitor.stubSignedOutSession();
      await anonymousVisitor.enterChat();
      const sidebar = page.getByRole("complementary");
      await expect(sidebar.locator("p")).toBeInViewport({ ratio: 1 });
      await expectInCorner(page, await sidebarCorner(sidebar), sidebar.locator("p, a, button"));
      await sidebar.getByRole("button").click({ trial: true });
      await sidebar.getByRole("link").last().click({ trial: true });
    });

    test("the fox peeks from the corner of an empty route list", async ({ page }) => {
      await openEmptyHome(page);
      const card = fox(page).locator("..");
      await expect(card.locator("p")).toBeInViewport({ ratio: 1 });
      const { right, bottom } = await card.evaluate((element) => element.getBoundingClientRect());
      await expectInCorner(page, { right, bottom }, card.locator("p"));
      const tip = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [right - 1, bottom - 1] as const);
      expect(tip, "the card's rounding trims the picture").not.toBe("IMG");
    });
  });
}
