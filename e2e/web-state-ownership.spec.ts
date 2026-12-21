import type { Locator, Page } from "@playwright/test";
import { chatDictFor } from "../apps/web/src/features/chat/i18n";
import { expect, test, type AnonymousVisitor } from "./fixtures/anonymous-visitor";

/**
 * Issue #1009 AC3 + AC5 (parent spec #1004) browser evidence: the two durable
 * frontend state values keep exactly one owner. The v4 theme (3 palettes x
 * 3 appearances, re-enabled in FE-T3C) is owned by the typed storage adapter
 * (features/config/lib/theme-storage.ts). BYOK is a stable settings anchor
 * (`/settings#api-key`), not duplicated panel state, and the route survives
 * reload unchanged.
 *
 * Settings is now the in-place Base UI dialog (FE-T3C): `/settings` deep-links
 * straight into it, so its heading is the dialog title, not a page h1. The
 * legacy plain-string "night" / "day" values migrate forward into the v4
 * document's dark / light appearances — the bootstrap script resolves them
 * before first paint.
 *
 * The storage key is pinned here deliberately: it is the wire contract the
 * pre-hydration bootstrap script embeds, and importing the adapter under test
 * would let app and spec drift together (same rationale as
 * web-hero-query.spec.ts's pinned callback path).
 */
const THEME_STORAGE_KEY = "animichi-theme";
const ja = chatDictFor("ja");

/**
 * Owner 2026-08-23: the landing that used to carry the fixed day/night pill is
 * deleted, and `/` is a doorway that navigates itself away. Preferences now
 * live on the dedicated settings page.
 */
const PREFERENCES_URL = "/settings";

test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
});

/**
 * Seed a night theme unconditionally, and only after the page has navigated:
 * the seed must not run before first load (that would let the app's own theme
 * choice be overwritten) and must not be conditional (a later persisted day
 * must survive the reload because it is the visitor's choice, not because the
 * seed happened to guard on the key).
 */
async function seedNight(page: Page): Promise<void> {
  await page.evaluate((key: string) => {
    window.localStorage.setItem(key, "night");
  }, THEME_STORAGE_KEY);
}

/**
 * The legacy plain-string "night" migrates forward (FE-T3C): the bootstrap
 * script resolves it to the dark appearance before first paint — `data-theme`
 * is the legacy mirror of the v4 attribute layer, so night is the correct
 * stamp for a migrated dark choice — and the settings dialog opens with the
 * dark appearance pill selected.
 */
test("a seeded legacy night migrates into the dark appearance", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
  await anonymousVisitor.stubSignedOutSession();
  await page.goto(PREFERENCES_URL);
  await seedNight(page);
  await page.reload();
  await expect(page.getByRole("dialog", { name: "設定" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night");
  await expect(page.getByRole("button", { name: "くらい" })).toHaveAttribute("aria-pressed", "true");
});

/**
 * The BYOK setup address is a real route plus an anchor, so no open/closed
 * state exists to synchronize. Anonymous auth is stubbed and the section is
 * asserted before and after reload.
 */
async function openByokDeepLink(page: Page, visitor: AnonymousVisitor): Promise<void> {
  await visitor.stubSignedOutSession();
  await page.goto("/settings#api-key");
  await expect(page.locator("#api-key")).toBeVisible();
}

async function expectByokDeepLink(page: Page, section: Locator): Promise<void> {
  await expect(section).toBeVisible();
  await expect(page).toHaveURL(/\/settings#api-key$/);
}

test("the stable BYOK settings deep link survives reload", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
  await openByokDeepLink(page, anonymousVisitor);
  const section = page.locator("#api-key");
  await expectByokDeepLink(page, section);
  await page.reload();
  await expectByokDeepLink(page, section);
});

test("the rightmost chat setting entry opens the settings dialog route", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
  await anonymousVisitor.stubSignedOutSession();
  await anonymousVisitor.enterChat();
  const settings = page.getByRole("link", { name: ja.appbar.settings });
  await expect(settings).toHaveAttribute("href", "/settings");
  await settings.click();
  await expect(page).toHaveURL(/\/settings(\?|#|$)/u);
  await expect(page.getByRole("dialog", { name: "設定" })).toBeVisible();
});
