import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./fixtures/anonymous-visitor";
import { enterRoute } from "./helpers/route-entry";

/**
 * A route is its owner's: a visitor with no signed-in session who opens one is
 * told it is available after sign-in, with the login one press away, instead of
 * meeting the error page. The gateway's own 401 is stubbed so the scan is hermetic.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  colorScheme: "light",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const ROUTE_PATH = "/routes/22222222-2222-4222-8222-222222222222";

test("a signed-out visitor opening a saved route is offered the login, not an error", async ({ page, anonymousVisitor }) => {
  await page.route("**/v1/users/saved-routes", (route) =>
    route.fulfill({ status: 401, json: { error: { code: "unauthorized", message: "Valid credentials required." } } }),
  );
  await anonymousVisitor.stubSignedOutSession();
  await anonymousVisitor.enterChat();
  await expect(page.getByRole("textbox")).toBeVisible();
  await enterRoute(page, ROUTE_PATH, "#route-sign-in-title");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("ログイン後に使えます");
  await page.getByRole("button", { name: "ログインして続ける" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking, "sign-in required: axe serious/critical violations").toEqual([]);
});
