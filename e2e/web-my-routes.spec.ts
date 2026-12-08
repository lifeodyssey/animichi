import type { Page, TestInfo } from "@playwright/test";
import type { SavedRoute } from "@animichi/contract";
import { expect, test } from "@playwright/test";
import { dictFor } from "../apps/web/src/i18n/dictionaries";

/**
 * SUT: the signed-in home (`/`) as the home of the routes a caller saved — every
 * route with the stage it reached and the one step that stage offers, the
 * always-present 「新しい巡礼」 entry into a fresh chat, and the mobile arrival
 * rule: a caller with a route stays on the list, a caller without one is handed
 * to chat.
 *
 * Every transport these cases read is stubbed (`page.route`): the auth session
 * probe, the saved-route list, the popularity ranking, and the two reads
 * `/chat` makes on mount — its health probe and the signed-in sidebar's
 * conversation list. Every case screenshots the state it just asserted, and
 * only once the splash has released; the failed read also keeps the frame it
 * showed before the retry.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
});

/** A fixed browser clock: `auth-session.ts` compares the session JWT's `exp`
 * against `Date.now()`, so a real clock would make the token cache depend on
 * when a case ran. Only `Date` is pinned — timers keep advancing. */
const FIXED_NOW = new Date("2026-09-13T00:00:00Z");

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW);
});

const home = dictFor("ja").home;

const DRAFT: SavedRoute = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "宇治の下書き",
  point_ids: ["p1", "p2"],
  status: "draft",
  saved_at: null,
  updated_at: "2026-07-15T00:00:00.000Z",
};

const SAVED: SavedRoute = {
  id: "22222222-2222-4222-8222-222222222222",
  title: "宇治川さんぽ",
  point_ids: ["p1", "p2", "p3"],
  status: "saved",
  saved_at: "2026-08-01T00:00:00.000Z",
  updated_at: "2026-08-02T00:00:00.000Z",
};

const COMPLETED: SavedRoute = {
  id: "33333333-3333-4333-8333-333333333333",
  title: "扉の旅",
  point_ids: ["p4"],
  status: "completed",
  saved_at: "2026-07-19T00:00:00.000Z",
  updated_at: "2026-07-20T00:00:00.000Z",
};

/** Three segments, which is all `neon-auth-client.ts` `jwtFromSession` checks.
 * The `exp` far ahead is `auth-session.ts`'s cache: with it the token stays
 * fresh for the whole case, so a signed-in session never depends on run time. */
const SESSION_JWT = "eyJhbGciOiJFZERTQSJ9.eyJleHAiOjQxMDI0NDQ4MDB9.c2ln";

/** The auth SDK's session probe, answering with the JWT it hands the app. */
async function stubSignedIn(page: Page): Promise<void> {
  await page.route("**/api/auth/get-session", (route) =>
    route.fulfill({
      headers: { "set-auth-jwt": SESSION_JWT },
      json: { session: { token: SESSION_JWT }, user: { id: "e2e-user", email: "fan@example.com" } },
    }),
  );
}

async function stubSavedRoutes(page: Page, routes: readonly SavedRoute[]): Promise<void> {
  await page.route("**/v1/users/saved-routes", (route) => route.fulfill({ json: { saved_routes: routes } }));
}

/** A signed-in caller with `routes` saved, an empty popularity ranking so the
 * home's own blocks are what a case reads, and `/` loaded on those answers. */
async function openHome(page: Page, routes: readonly SavedRoute[]): Promise<void> {
  await stubSignedIn(page);
  await stubSavedRoutes(page, routes);
  await page.route("**/catalog/public/popular*", (route) => route.fulfill({ json: { bangumi: [] } }));
  await page.goto("/");
}

/** The two reads `/chat` makes the moment it mounts: its health probe, and the
 * conversation list the signed-in sidebar asks for. Without them the page still
 * paints, but in its backend-error shape. */
async function stubChatReads(page: Page): Promise<void> {
  await page.route("**/healthz", (route) => route.fulfill({ json: { status: "ok" } }));
  await page.route("**/v1/conversations", (route) => route.fulfill({ json: [] }));
}

async function captureState(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await expect(page.locator('[data-splash="static"]')).toBeHidden();
  await testInfo.attach(name, { body: await page.screenshot(), contentType: "image/png" });
}

function routeCard(page: Page, route: SavedRoute) {
  return page.getByRole("heading", { level: 3, name: route.title });
}

test("a caller with no route still gets the new-pilgrimage entry and the ranking", async ({ page }, testInfo) => {
  await openHome(page, []);
  await expect(page.getByText(home.my_routes_empty)).toBeVisible();
  await expect(page.getByRole("link", { name: home.new_pilgrimage })).toHaveAttribute("href", "/chat");
  await expect(page.getByRole("heading", { name: home.popular_title })).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(0);
  await captureState(page, testInfo, "no-routes");
});

test("a draft is in the drafting stage and resumes in its own chat", async ({ page }, testInfo) => {
  await openHome(page, [DRAFT]);
  await expect(routeCard(page, DRAFT)).toBeVisible();
  await expect(page.getByText(home.stage_draft)).toBeVisible();
  await expect(page.getByText(`${String(DRAFT.point_ids.length)} ${home.route_points}`)).toBeVisible();
  await expect(page.getByRole("link", { name: home.next_resume })).toHaveAttribute("href", `/chat?route=${DRAFT.id}`);
  await captureState(page, testInfo, "draft");
});

test("a saved route is ready to go and opens its detail page", async ({ page }, testInfo) => {
  await openHome(page, [SAVED]);
  await expect(routeCard(page, SAVED)).toBeVisible();
  await expect(page.getByText(home.stage_saved)).toBeVisible();
  await expect(page.getByRole("link", { name: home.next_start })).toHaveAttribute("href", `/routes/${SAVED.id}?hl=ja`);
  await captureState(page, testInfo, "saved");
});

test("a walked route looks back from its detail page", async ({ page }, testInfo) => {
  await openHome(page, [COMPLETED]);
  await expect(routeCard(page, COMPLETED)).toBeVisible();
  await expect(page.getByText(home.stage_completed)).toBeVisible();
  await expect(page.getByRole("link", { name: home.next_revisit })).toHaveAttribute("href", `/routes/${COMPLETED.id}?hl=ja`);
  await captureState(page, testInfo, "walked");
});

test("the list puts the most recently edited route first", async ({ page }, testInfo) => {
  await openHome(page, [DRAFT, COMPLETED, SAVED]);
  await expect(routeCard(page, SAVED)).toBeVisible();
  const titles = await page.getByRole("heading", { level: 3 }).allInnerTexts();
  expect(titles).toEqual([SAVED.title, COMPLETED.title, DRAFT.title]);
  await captureState(page, testInfo, "newest-first");
});

test("a failed read says so and the retry reads the list again", async ({ page }, testInfo) => {
  let reads = 0;
  await stubSignedIn(page);
  await page.route("**/catalog/public/popular*", (route) => route.fulfill({ json: { bangumi: [] } }));
  await page.route("**/v1/users/saved-routes", (route) => {
    reads += 1;
    return route.fulfill({ status: 500, json: { defined: true, code: "INTERNAL_SERVER_ERROR", status: 500, message: "users unavailable" } });
  });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText(home.my_routes_error);
  await captureState(page, testInfo, "failed");
  // The service recovers underneath the page; only the retry can reach it.
  await page.unroute("**/v1/users/saved-routes");
  await stubSavedRoutes(page, [SAVED]);
  await page.getByRole("button", { name: home.my_routes_retry }).click();
  await expect(routeCard(page, SAVED)).toBeVisible();
  expect(reads).toBe(1);
  await captureState(page, testInfo, "retried");
});

test.describe("mobile arrival", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

  test("stays on the route list when the caller owns a route", async ({ page }, testInfo) => {
    await openHome(page, [DRAFT, COMPLETED, SAVED]);
    await expect(routeCard(page, SAVED)).toBeVisible();
    // The released splash is the proof `/` is the destination: without the
    // release the mobile hold keeps it covering the page for 30s.
    await expect(page.locator('[data-splash="static"]')).toBeHidden();
    expect(new URL(page.url()).pathname).toBe("/");
    await captureState(page, testInfo, "mobile-routes");
  });

  test("hands a caller with no route to a chat page both its reads answered", async ({ page }, testInfo) => {
    await stubChatReads(page);
    const health = page.waitForResponse((response) => response.url().endsWith("/healthz"));
    const conversations = page.waitForResponse((response) => response.url().endsWith("/v1/conversations"));
    await openHome(page, []);
    await page.waitForURL("**/chat");
    // The composer is enabled only outside the A5 backend-unreachable shape
    // (entry-state.ts), which is what a stubbed health probe buys. A signed-in
    // visitor meets no Turnstile gate: `ChatEntryGate` hands them the page.
    await expect(page.locator("main.chat-page")).toBeVisible();
    await expect(page.getByRole("textbox")).toBeEnabled();
    expect(await (await health).json()).toEqual({ status: "ok" });
    expect(await (await conversations).json()).toEqual([]);
    await captureState(page, testInfo, "mobile-chat");
  });
});
