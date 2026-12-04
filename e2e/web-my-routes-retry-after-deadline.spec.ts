import type { Page, TestInfo } from "@playwright/test";
import type { SavedRoute } from "@animichi/contract";
import { expect, test } from "@playwright/test";
import { dictFor } from "../apps/web/src/i18n/dictionaries";
import { SAVED_ROUTES_READ_DEADLINE_MS } from "../apps/web/src/features/my-routes/lib/read-deadline";

/**
 * SUT: `/` on a phone once the saved-route read's deadline has released the
 * splash — what the retry does to a home the visitor is already looking at.
 *
 * The first answer decides the arrival (owner 2026-12-04): a failed read or a
 * list stays, an empty list hands a phone to chat. From then on the decision is
 * kept for the rest of the visit, so the retry only refreshes the list in
 * place: it neither re-covers the page with the splash (a read in flight would
 * otherwise lower `data-splash-release` again) nor sends the visitor to chat
 * when the re-read comes back empty — the empty state is what they see.
 *
 * Time is the only thing that can end the first read, so the users service is
 * stubbed to never answer and `page.clock` runs the deadline out. The clock is
 * installed BEFORE the navigation, and each case waits for the read's request
 * to leave before fast-forwarding: the deadline is armed when the query first
 * runs, so a jump that lands before the request exists misses the timer it was
 * meant to fire (see `web-my-routes-deadline.spec.ts`).
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
});

/** `auth-session.ts` compares the session JWT's `exp` against `Date.now()`; a
 * fixed starting time keeps the token cache from depending on when a case ran. */
const FIXED_NOW = new Date("2026-09-13T00:00:00Z");
const home = dictFor("ja").home;
const SPLASH = '[data-splash="static"]';
const SAVED_ROUTES = "**/v1/users/saved-routes";

/** The deadline, plus the beat the query takes to publish the failure it
 * caused (the rejection lands on the tick, the notify a tick later). */
const PAST_DEADLINE_MS = SAVED_ROUTES_READ_DEADLINE_MS + 500;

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
  await page.route(SAVED_ROUTES, () => {
    /* never respond: the read hangs until the deadline ends it */
  });
}

/** Signed in, with the list read hanging, on a controlled clock; an empty
 * popularity ranking so the home's own blocks are what a case reads. */
async function openHomeWithHeldRead(page: Page): Promise<void> {
  await page.clock.install({ time: FIXED_NOW });
  await stubSignedIn(page);
  await holdSavedRoutes(page);
  await page.route("**/catalog/public/popular*", (route) => route.fulfill({ json: { bangumi: [] } }));
  const readSent = page.waitForRequest(SAVED_ROUTES);
  await page.goto("/");
  await readSent;
}

/** The service recovers underneath the page; only the retry can reach it. */
async function answerSavedRoutesWith(page: Page, savedRoutes: readonly SavedRoute[]): Promise<void> {
  await page.unroute(SAVED_ROUTES);
  await page.route(SAVED_ROUTES, (route) => route.fulfill({ json: { saved_routes: savedRoutes } }));
}

const routesRegion = (page: Page) => page.getByRole("region", { name: home.my_routes_title });

/** Assert the state first, then keep it: a screenshot of something unasserted
 * proves nothing. The splash is waited out first, because a covered page would
 * be what the screenshot shows instead of the state. */
async function captureState(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await expect(page.locator(SPLASH)).toBeHidden();
  await testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" });
}

test.describe("the retry on a phone that has already reached the home list", () => {
  test("refreshes in place under the released splash instead of covering the page again", async ({ page }, testInfo) => {
    await openHomeWithHeldRead(page);
    const region = routesRegion(page);
    await page.clock.fastForward(PAST_DEADLINE_MS);
    await expect(region.getByRole("button", { name: home.my_routes_retry })).toBeVisible();
    // The failure is what released the splash onto the retry.
    await expect(page.locator(SPLASH)).toBeHidden();
    const retried = page.waitForRequest(SAVED_ROUTES);
    await region.getByRole("button", { name: home.my_routes_retry }).click();
    // The re-read is on the wire and still unanswered: what the case asserts is
    // the read in flight, not a list that has landed.
    await retried;
    await expect(region.getByRole("status")).toHaveText(home.my_routes_loading);
    await expect(region.locator('[data-slot="skeleton"]').first()).toBeVisible();
    await expect(region.getByRole("alert")).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe("/");
    await captureState(page, testInfo, "retry-in-flight-keeps-home");
  });

  test("lands an empty re-read on / with the empty state, not in chat", async ({ page }, testInfo) => {
    await openHomeWithHeldRead(page);
    const region = routesRegion(page);
    await page.clock.fastForward(PAST_DEADLINE_MS);
    await expect(region.getByRole("button", { name: home.my_routes_retry })).toBeVisible();
    await answerSavedRoutesWith(page, []);
    await region.getByRole("button", { name: home.my_routes_retry }).click();
    await expect(region.getByText(home.my_routes_empty)).toBeVisible();
    await expect(region.getByRole("link", { name: home.new_pilgrimage })).toBeVisible();
    await expect(region.getByRole("status")).toHaveCount(0);
    // The first arrival with no route goes to chat; this one already saw home.
    expect(new URL(page.url()).pathname).toBe("/");
    await captureState(page, testInfo, "retry-empty-stays-home");
  });
});
