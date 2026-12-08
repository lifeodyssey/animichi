import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * A route is its owner's: a visitor with no signed-in session who opens one is
 * told to sign in to see it, with the login one press away, instead of meeting
 * the error page. The route loads in the browser only (`ssr: false`), so a
 * document load reaches it and the gateway's own 401 can be stubbed.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  colorScheme: "light",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const ROUTE_PATH = "/routes/22222222-2222-4222-8222-222222222222";
const WINDOW_HEIGHT = 800;
const MIDDLE_TOLERANCE_PX = 40;

async function openSignedOut(page: Page): Promise<void> {
  await page.route("**/v1/users/saved-routes", (route) =>
    route.fulfill({ status: 401, json: { error: { code: "unauthorized", message: "Valid credentials required." } } }),
  );
  await page.goto(`${ROUTE_PATH}?hl=ja`);
  await expect(page.locator("#route-sign-in-title")).toBeVisible();
}

test("a signed-out visitor opening a saved route is offered the login, not an error", async ({ page }) => {
  await openSignedOut(page);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("ログインするとこのルートを見られます");
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking, "sign-in required: axe serious/critical violations").toEqual([]);
});

[1280, 1920].forEach((width) => {
  test(`the sign-in page sits in the middle of a ${String(width)}px wide window`, async ({ page }) => {
    await page.setViewportSize({ width, height: WINDOW_HEIGHT });
    await openSignedOut(page);
    const title = await page.getByRole("heading", { level: 1 }).boundingBox();
    const first = await page.locator(".eyebrow").boundingBox();
    const last = await page.getByRole("link", { name: "ホームに戻る" }).boundingBox();
    const titleMiddle = title ? title.x + title.width / 2 : Number.NaN;
    expect(titleMiddle).toBeCloseTo(width / 2, 0);
    const contentMiddle = first && last ? (first.y + last.y + last.height) / 2 : Number.NaN;
    expect(Math.abs(contentMiddle - WINDOW_HEIGHT / 2)).toBeLessThan(MIDDLE_TOLERANCE_PX);
  });
});
