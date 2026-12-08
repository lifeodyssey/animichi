import { dictFor } from "../apps/web/src/i18n/dictionaries";
import { LOCALES } from "../apps/web/src/i18n/locales";
import { termsFor } from "../apps/web/src/i18n/terms-copy";
import { expect, test } from "./fixtures/anonymous-visitor";

/**
 * The way to the legal pages: the doorway footer opens the terms of service,
 * and clause 6 of the terms opens the privacy policy. Desktop width, because a
 * phone at `/` is handed to `/chat` and never sees the footer.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  viewport: { width: 1280, height: 800 },
});

for (const locale of LOCALES) {
  const { landing, privacy } = dictFor(locale);
  const terms = termsFor(locale);

  test.describe(`in ${locale}`, () => {
    test.use({ locale });

    test("the footer leads to the terms, and clause 6 to the privacy policy", { tag: "@browser" }, async ({ page, anonymousVisitor }) => {
      await anonymousVisitor.stubSignedOutSession();
      await page.goto("/");
      await page.getByRole("navigation", { name: landing.footer_nav }).getByRole("link", { name: terms.title }).click();
      await expect(page).toHaveURL(/\/terms$/u);
      await expect(page.getByRole("heading", { level: 1, name: terms.title })).toBeVisible();
      await expect(page.getByRole("heading", { level: 2 })).toHaveCount(9);

      const clause6 = page.locator("section").filter({ has: page.getByRole("heading", { level: 2, name: /^6\. / }) });
      await clause6.getByRole("link", { name: privacy.title }).click();
      await expect(page).toHaveURL(/\/privacy$/u);
      await expect(page.getByRole("heading", { level: 1, name: privacy.title })).toBeVisible();
      await expect(page.getByRole("complementary").getByRole("link")).toHaveAttribute("href", "mailto:support@animichi.com");
    });
  });
}
