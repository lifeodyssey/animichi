import { expect, test, sendWorkbenchMessage } from "./fixtures/workbench";
import { enterRoute } from "./helpers/route-entry";

test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  colorScheme: "light",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const emptyAnimeOverview = {
  bangumi_id: "999",
  points_length: 0,
  circles: [],
  scenes: [],
  sample_itineraries: [],
};

test.describe("AC4 loading/streaming state on the v4 workbench", () => {
  test("an in-flight turn is announced through the polite transcript region and locks the composer", async ({ page, workbenchVisitor }) => {
    await page.route("**/v1/v2/sessions/*/messages", () => {
      /* never respond: the turn stays in flight for the duration of the test */
    });
    await workbenchVisitor.enterWorkbench();
    const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
    await input.fill("宇治");
    await input.press("Enter");
    /* The transcript is a polite live log (FE-T3A): state changes announce
     * through it, and the composer input disables while the fox answers —
     * the honest busy signal of the v4 surface. */
    await expect(page.locator('[aria-live="polite"]').first()).toBeAttached();
    await expect(input).toBeDisabled();
    await expect(page.getByText("場面を読み取っています")).toBeVisible();
  });

  test("the working guidance settles back to rest when the reply lands", async ({ page, workbenchVisitor }) => {
    await workbenchVisitor.stubTurnAnswers([]);
    await workbenchVisitor.enterWorkbench();
    await sendWorkbenchMessage(page, "宇治");
    await expect(page.getByText("場面を読み取っています")).toHaveCount(0);
    const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
    await expect(input).toBeEnabled();
  });
});

test.describe("AC4 empty states (no animation dependence)", () => {
  test("bangumi directory empty overview shows understandable prose", async ({ page, workbenchVisitor }) => {
    await page.route("**/catalog/public/anime-overview/*", (route) =>
      route.fulfill({ json: emptyAnimeOverview }),
    );
    await workbenchVisitor.enterWorkbench();
    await expect(page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first()).toBeVisible();
    await enterRoute(page, "/anime/999", "main");
    /* FE-T3D's empty directory is a level-2 section heading plus a polite
     * status sentence — the empty case carries no page-level h1. */
    await expect(page.getByRole("heading", { level: 2, name: "聖地一覧" })).toBeVisible();
    await expect(page.getByRole("status")).toBeVisible();
    const body = await page.locator("main").innerText();
    expect(body.trim().length).toBeGreaterThan(0);
  });

  test("saved-route timetable empty route shows understandable prose", async ({ page, workbenchVisitor }) => {
    await page.route("**/v1/users/saved-routes", (route) =>
      route.fulfill({
        json: {
          saved_routes: [
            {
              id: "22222222-2222-4222-8222-222222222222",
              title: "Blank draft",
              point_ids: [],
              status: "saved",
              saved_at: null,
              updated_at: "2026-07-18T00:00:00.000Z",
            },
          ],
        },
      }),
    );
    await page.route("**/v1/itinerary", (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      return route.fulfill({
        json: { ordered_points: [], point_count: 0,
          timed_itinerary: { stops: [], legs: [], total_minutes: 0, total_distance_m: 0 } },
      });
    });
    await workbenchVisitor.enterWorkbench();
    await expect(page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first()).toBeVisible();
    await enterRoute(page, "/routes/22222222-2222-4222-8222-222222222222", "main");
    const body = await page.locator("main").innerText();
    expect(body.trim().length).toBeGreaterThan(0);
  });
});

test.describe("AC4 error states", () => {
  test("bangumi directory outage error is announced and reachable by keyboard", async ({ page, workbenchVisitor }) => {
    await page.route("**/catalog/public/anime-overview/*", (route) =>
      route.fulfill({
        status: 500,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: { code: "INTERNAL_SERVER_ERROR", message: "catalog unavailable" } }),
      }),
    );
    await workbenchVisitor.enterWorkbench();
    await enterRoute(page, "/anime/999", "main");
    /* FE-T3D's outage surface announces itself as an alert with a retry —
     * the alert role is the announcement, not a heading. */
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("button", { name: "もう一度試す" })).toBeVisible();
  });
});
