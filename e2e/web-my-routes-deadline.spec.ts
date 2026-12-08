import type { Locator, Page, TestInfo } from "@playwright/test";
import type { SavedRoute } from "@animichi/contract";
import { expect, test } from "@playwright/test";
import { dictFor } from "../apps/web/src/i18n/dictionaries";
import { SAVED_ROUTES_READ_DEADLINE_MS } from "../apps/web/src/features/my-routes/lib/read-deadline";

/**
 * SUT: the saved-route read's deadline, and what 「マイ巡礼」 shows while that
 * read is in flight — the placeholder animation the owner accepted on
 * 2026-12-03 ("加占位动画（要截图验收）"), and the retryable failure the deadline
 * lands on ("加超时,超时也算一种事件").
 *
 * The users service is stubbed to never answer (`page.route` with no
 * `fulfill`), so time is the only thing that can end the read, and `page.clock`
 * runs that time out. The clock is installed BEFORE the navigation: the
 * deadline is armed when the query first runs, so a clock installed afterwards
 * would not own that timer. The case also waits for the read's request to leave
 * before it fast-forwards (`openHomeWithHeldRead`): arming the deadline and
 * sending the request happen together, and a case that jumps the clock before
 * the request exists jumps past a timer that was never set.
 *
 * The mobile case pins the rule the owner set on 2026-08-23: the splash is
 * released by the read's END, not by the clock. The end here is the deadline's
 * failure, which is also why `/` stays rather than handing off to chat.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
});

/** `auth-session.ts` compares the session JWT's `exp` against `Date.now()`; a
 * fixed starting time keeps the token cache from depending on when a case ran. */
const FIXED_NOW = new Date("2026-09-13T00:00:00Z");
const home = dictFor("ja").home;
const SPLASH = '[data-splash="static"]';

/** The deadline, plus the beat the query takes to publish the failure it
 * caused (the rejection lands on the tick, the notify a tick later). */
const PAST_DEADLINE_MS = SAVED_ROUTES_READ_DEADLINE_MS + 500;

const SAVED: SavedRoute = {
  id: "22222222-2222-4222-8222-222222222222",
  title: "宇治川さんぽ",
  point_ids: ["p1", "p2", "p3"],
  status: "saved",
  saved_at: "2026-08-01T00:00:00.000Z",
  updated_at: "2026-08-02T00:00:00.000Z",
};

/** Three segments, which is all `neon-auth-client.ts` `jwtFromSession` checks;
 * the far-future `exp` keeps the token fresh for the whole case. */
const SESSION_JWT = "eyJhbGciOiJFZERTQSJ9.eyJleHAiOjQxMDI0NDQ4MDB9.c2ln";

async function stubSignedIn(page: Page): Promise<void> {
  await page.route("**/api/auth/get-session", (route) =>
    route.fulfill({
      headers: { "set-auth-jwt": SESSION_JWT },
      json: { session: { token: SESSION_JWT }, user: { id: "e2e-user", email: "fan@example.com" } },
    }),
  );
}

/** A users service that takes the request and never answers it. */
async function holdSavedRoutes(page: Page): Promise<void> {
  await page.route("**/v1/users/saved-routes", () => {
    /* never respond: the read hangs until the deadline ends it */
  });
}

/** Signed in, with the list read hanging, on a controlled clock; an empty
 * popularity ranking so the home's own blocks are what a case reads.
 *
 * Every case goes through the saved-route request before it fast-forwards. The
 * deadline is armed by the query that sends that request — `readUnderDeadline`
 * sets the timer and then calls the read — so a fast-forward that lands before
 * the request has left makes the timer that does not exist yet miss the whole
 * jump, and the real 10 s then outlives the assertions. Awaiting the request is
 * what makes "the clock owns the deadline" true for the case, not incidental. */
async function openHomeWithHeldRead(page: Page): Promise<void> {
  await page.clock.install({ time: FIXED_NOW });
  await stubSignedIn(page);
  await holdSavedRoutes(page);
  await page.route("**/catalog/public/popular*", (route) => route.fulfill({ json: { bangumi: [] } }));
  const readSent = page.waitForRequest("**/v1/users/saved-routes");
  await page.goto("/");
  await readSent;
}

const routesRegion = (page: Page) => page.getByRole("region", { name: home.my_routes_title });

/** The cards the block is standing in for. `RoutesLoading` hides them from a
 * screen reader, so a role query cannot reach them at all and a structural one
 * is the way in; the real cards in the same region are reached by role. */
const placeholderCards = (page: Page) => routesRegion(page).locator("li");

/** One card's height, measured from the box the browser laid out: the point of
 * the assertion is the box, so reading `className` could not stand in for it. */
async function cardHeight(card: Locator): Promise<number> {
  return await card.evaluate((element) => element.getBoundingClientRect().height);
}

/** A read that lands must not move the list: the card that arrives is the size
 * of the placeholder that stood in its place, in either of the frame's two
 * directions (a desktop row and a phone column). One pixel of slack is a
 * rendering rounding, not a second layout. */
function expectSameCardHeight(landed: number, placeholder: number): void {
  expect(Math.abs(landed - placeholder)).toBeLessThanOrEqual(1);
}

/** Assert the state first, then keep it: a screenshot of something unasserted
 * proves nothing. The splash is waited out because a covered page would
 * screenshot the splash instead of the state. */
async function captureState(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await expect(page.locator(SPLASH)).toBeHidden();
  await testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" });
}

test("a hanging read shows route-shaped placeholders until the deadline ends it", async ({ page }, testInfo) => {
  await openHomeWithHeldRead(page);
  const region = routesRegion(page);
  // The title never blinks (owner 2026-12-02 #5), and the read announces itself
  // once: the placeholders are hidden from a screen reader.
  await expect(region.getByRole("heading", { level: 2, name: home.my_routes_title })).toBeVisible();
  await expect(region.getByRole("status")).toHaveText(home.my_routes_loading);
  await expect(region.locator('[data-slot="skeleton"]').first()).toBeVisible();
  await expect(region.getByRole("heading", { level: 3 })).toHaveCount(0);
  await expect(region.getByRole("button", { name: home.my_routes_retry })).toHaveCount(0);
  await captureState(page, testInfo, "loading-placeholder");

  await page.clock.fastForward(PAST_DEADLINE_MS);
  await expect(region.getByRole("alert")).toContainText(home.my_routes_error);
  await expect(region.getByRole("button", { name: home.my_routes_retry })).toBeVisible();
  await expect(region.getByRole("status")).toHaveCount(0);
  await captureState(page, testInfo, "deadline-retry");
});

test("the retry after the deadline reads the list again and lands on it", async ({ page }, testInfo) => {
  await openHomeWithHeldRead(page);
  const region = routesRegion(page);
  await expect(placeholderCards(page).first()).toBeVisible();
  const placeholderHeight = await cardHeight(placeholderCards(page).first());
  await page.clock.fastForward(PAST_DEADLINE_MS);
  await expect(region.getByRole("button", { name: home.my_routes_retry })).toBeVisible();
  // The service recovers underneath the page; only the retry can reach it.
  await page.unroute("**/v1/users/saved-routes");
  await page.route("**/v1/users/saved-routes", (route) => route.fulfill({ json: { saved_routes: [SAVED] } }));
  await region.getByRole("button", { name: home.my_routes_retry }).click();
  await expect(region.getByRole("heading", { level: 3, name: SAVED.title })).toBeVisible();
  await expect(region.getByRole("alert")).toHaveCount(0);
  await expect(region.locator('[data-slot="skeleton"]')).toHaveCount(0);
  expectSameCardHeight(await cardHeight(region.getByRole("listitem").first()), placeholderHeight);
  await captureState(page, testInfo, "retried-after-deadline");
});

test.describe("mobile arrival when the read never answers", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("the deadline releases the splash onto the retry instead of handing off", async ({ page }, testInfo) => {
    await openHomeWithHeldRead(page);
    const region = routesRegion(page);
    await expect(region.getByRole("status")).toHaveText(home.my_routes_loading);
    await expect(placeholderCards(page).first()).toBeVisible();
    const placeholderHeight = await cardHeight(placeholderCards(page).first());
    // Still covered: an unanswered read has not decided where `/` sends them.
    await expect(page.locator(SPLASH)).toBeAttached();

    await page.clock.fastForward(PAST_DEADLINE_MS);
    await expect(region.getByRole("alert")).toContainText(home.my_routes_error);
    // The released splash is the proof `/` is the destination; the failure is
    // what released it, and the hand-off to chat never happened.
    await expect(page.locator(SPLASH)).toBeHidden();
    expect(new URL(page.url()).pathname).toBe("/");
    await testInfo.attach("mobile-deadline-retry", { body: await page.screenshot(), contentType: "image/png" });
    // A phone stacks the summary over its step, so the two cards must match
    // there too: the frame is the same and both of its directions are pinned.
    await page.unroute("**/v1/users/saved-routes");
    await page.route("**/v1/users/saved-routes", (route) => route.fulfill({ json: { saved_routes: [SAVED] } }));
    await region.getByRole("button", { name: home.my_routes_retry }).click();
    await expect(region.getByRole("heading", { level: 3, name: SAVED.title })).toBeVisible();
    expectSameCardHeight(await cardHeight(region.getByRole("listitem").first()), placeholderHeight);
  });
});
