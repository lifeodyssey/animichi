import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { test, UJI_DRAFT } from "./fixtures/workbench";
import { enterRoute } from "./helpers/route-entry";

/**
 * Issue #1015 AC1: WCAG 2.2 AA on the five critical journeys. We inject
 * axe-core into each representative state and require ZERO serious or
 * critical violations (the WCAG AA bar). Moderate/minor findings are reported
 * but do not fail the gate; the HTML report documents them for triage.
 *
 * Transport is stubbed (the same contract-shaped fixtures the unit suite
 * uses) so the scans are hermetic — no live backend required.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  colorScheme: "light",
  contextOptions: { reducedMotion: "no-preference" },
  serviceWorkers: "block",
});

/**
 * Conformance is a property of the settled page.
 *
 * While the splash is dismissing it composites over everything beneath it and axe
 * reads the blend: one card measured 4.37:1 in CI against the 4.645:1 its
 * tokens actually specify. Individual cases already waited for this; owning it here
 * means none can forget. `toBeHidden` also passes when the splash never mounted, so
 * gate-only scans are unaffected.
 *
 * Entrance fades are the same hazard one layer later: a subtree mid-fade
 * composites toward the page behind it and axe reads the blend — the route
 * card measured its pill at 4.37:1 and the stage copy at 3.69:1 in CI while
 * the tokens specify far higher pairs (both at exactly ~83% alpha, one shared
 * fading ancestor). Finite animations are therefore awaited here too;
 * infinite loops (the skeleton pulse) never settle and are excluded rather
 * than blocking the scan forever.
 */
async function expectPageSettled(page: Page): Promise<void> {
  await expect(page.locator(".app-splash")).toBeHidden();
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getTiming().iterations !== Infinity);
    // allSettled: an animation cancelled mid-flight rejects `finished`, and a
    // cancelled entrance must not fail the scan — it just never settles.
    await Promise.allSettled(finite.map((animation) => animation.finished));
  });
}

async function expectNoSeriousOrCritical(page: Page, label: string, scope?: string): Promise<void> {
  await expectPageSettled(page);
  const builder = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]);
  if (scope !== undefined) builder.include(scope);
  const results = await builder.analyze();
  const blocking = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(blocking, `${label}: axe serious/critical violations`).toEqual([]);
}

/* The v1 Turnstile entry gate retired with the v1 chat page (FE-T3A): the
 * workbench entry carries no challenge gate, so its three scans retired
 * with it. The anonymous workbench itself is scanned below. */

test.describe("WCAG 2.2 AA axe scan of browser journeys", () => {
  test("doorway (`/`)", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(".app-splash")).toBeHidden();
    // The postcard landing (2026-08-30) dropped the `.doorway` wrapper; the
    // search pill is its one action, so the boxed input is the ready signal.
    await expect(page.locator('form[action="/chat"] input[name="q"]')).toBeVisible();
    await expectNoSeriousOrCritical(page, "doorway");
  });

  /** The v4 workbench's one dialog: the deferred-save drawer a guest meets
   * when they tap Save — the v1 login modal retired with the v1 app bar. */
  test("deferred-save drawer", async ({ page, workbenchVisitor }) => {
    await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
    await workbenchVisitor.enterWorkbench();
    const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
    await input.fill("ユーフォ");
    await input.press("Enter");
    await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
    await page.getByRole("button", { name: "旅程を保存する" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await expectNoSeriousOrCritical(page, "deferred-save drawer");
  });

  /** The in-place settings dialog deep-linked at `/settings` (FE-T3C): the
   * Base UI dialog composes the theme, language, BYOK and account sections. */
  test("settings dialog", async ({ page, workbenchVisitor }) => {
    await workbenchVisitor.stubSignedOutSession();
    await page.goto("/settings#api-key");
    const splash = page.locator(".app-splash");
    await expect(splash).toHaveCount(1);
    await expect(splash).toBeHidden();
    const dialog = page.getByRole("dialog", { name: "設定" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { level: 3, name: "APIキー (BYOK)" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "日本語" })).toBeVisible();
    // The legal links are the mobile visitor's only path to the legal pages.
    await expect(dialog.getByRole("link", { name: "利用規約" })).toBeVisible();
    await expect(dialog.getByRole("link", { name: "プライバシーポリシー" })).toBeVisible();
    await expectNoSeriousOrCritical(page, "settings dialog");
    // The 3-palette switcher is interactive inside the same dialog: switching
    // palette swaps only token classes, so the dialog is scanned again in the
    // alternate theme.
    await dialog.getByRole("button", { name: "新緑" }).click();
    await expect(dialog.getByRole("button", { name: "新緑" })).toHaveAttribute("aria-pressed", "true");
    await expectNoSeriousOrCritical(page, "settings dialog shinryoku palette");
  });

  test("chat workbench", async ({ page, workbenchVisitor }) => {
    await workbenchVisitor.enterWorkbench();
    await expectNoSeriousOrCritical(page, "chat workbench");
  });

  test("chat workbench with a settled draft", async ({ page, workbenchVisitor }) => {
    await workbenchVisitor.stubTurnAnswers([UJI_DRAFT]);
    await workbenchVisitor.enterWorkbench();
    const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
    await input.fill("ユーフォ");
    await input.press("Enter");
    await expect(page.getByRole("tabpanel", { name: "下書き" }).getByText("宇治橋")).toBeVisible();
    await expectNoSeriousOrCritical(page, "chat workbench settled draft");
  });
});

test.describe("WCAG 2.2 AA axe scan of catalog journeys", () => {
  test("bangumi directory (empty overview)", async ({ page, workbenchVisitor }) => {
    await page.route("**/catalog/public/anime-overview/*", (route) =>
      route.fulfill({
        json: {
          bangumi_id: "999",
          points_length: 0,
          circles: [],
          scenes: [],
          sample_itineraries: [],
        },
      }),
    );
    await workbenchVisitor.enterWorkbench();
    await enterRoute(page, "/anime/999", "main");
    await expect(page.getByRole("heading", { level: 2, name: "聖地一覧" })).toBeVisible();
    await expectNoSeriousOrCritical(page, "bangumi directory empty");
  });
});

test.describe("WCAG 2.2 AA axe scan of route journeys", () => {
  test("saved-route timetable (empty route)", async ({ page, workbenchVisitor }) => {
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
        json: {
          ordered_points: [],
          point_count: 0,
          timed_itinerary: { stops: [], legs: [], total_minutes: 0, total_distance_m: 0 },
        },
      });
    });
    await workbenchVisitor.enterWorkbench();
    await enterRoute(page, "/routes/22222222-2222-4222-8222-222222222222", "main");
    await expect(page.getByRole("main")).toBeVisible();
    await expectNoSeriousOrCritical(page, "saved-route timetable empty");
  });
});
