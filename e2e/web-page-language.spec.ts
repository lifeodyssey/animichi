import { expect, test, type Page } from "@playwright/test";
import { stubBasemapOutage, stubBlankBasemap } from "./fixtures/blank-basemap";
import { openSavedRoute } from "./fixtures/saved-route";

/**
 * SUT: the one language a page speaks. `/routes/$routeId` is drawn partly by the
 * chat's components, and the 404 and the outermost error page stand outside every
 * route: all three follow the visitor's language, and nothing on them — labels read
 * aloud included — is left in another.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const BRANDS = /Animichi|Anitabi|Google/giu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;
const LATIN_WORD = /[A-Za-z]{3,}/u;

const LANGUAGES = [
  { lang: "ja", browser: "ja-JP", spoken: KANA, foreign: LATIN_WORD, missing: "ページが見つかりません", broken: "エラーが発生しました", fallback: /地図/u },
  { lang: "zh", browser: "zh-CN", spoken: HAN, foreign: new RegExp(`${KANA.source}|${LATIN_WORD.source}`, "u"), missing: "找不到这个页面", broken: "出错了", fallback: /地图/u },
  { lang: "en", browser: "en-US", spoken: LATIN_WORD, foreign: new RegExp(`${KANA.source}|${HAN.source}`, "u"), missing: "Page not found", broken: "Something went wrong", fallback: /map/iu },
] as const;
type PageLanguage = (typeof LANGUAGES)[number];

/** Everything a visitor can read or hear: visible text, and every label and tooltip. */
async function words(page: Page): Promise<string> {
  const all = await page.evaluate(() => {
    const labelled = [...document.body.querySelectorAll("[aria-label], [title], [alt]")].filter((node) => node.closest("[aria-hidden=true]") === null);
    const labels = labelled.flatMap((node) => ["aria-label", "title", "alt"].map((name) => node.getAttribute(name) ?? ""));
    const links = [...document.querySelectorAll("a")].map((link) => link.textContent);
    return [document.body.innerText, ...labels, ...links].join("\n");
  });
  return all.replace(BRANDS, "");
}

async function expectOnly(page: Page, { lang, spoken, foreign }: PageLanguage): Promise<void> {
  await expect(page.locator(".app-splash")).toBeHidden();
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const read = await words(page);
  expect(read).toMatch(spoken);
  expect(read).not.toMatch(foreign);
}

/** A route whose own names belong to no language. */
async function openWordlessRoute(page: Page, search = "", stubBasemap = stubBasemapOutage): Promise<void> {
  await stubBasemap(page);
  await openSavedRoute(page, { places: [{ name: "S1" }, { name: "S2", screenshot: "" }, { name: "S3", screenshot: "/img/gone.png" }], route: { title: "R1" }, search });
  await expect(page.getByRole("listitem")).toHaveCount(3);
}

/** An error no route catches: the settings page refuses a runtime config it cannot
 * read. The session probe is the hydrated client's, so the router hears the address
 * change once it has been sent. */
async function breakSettings(page: Page): Promise<void> {
  await page.route("**/api/auth/get-session*", (route) => route.fulfill({ status: 401, json: { error: "no session" } }));
  const hydrated = page.waitForResponse("**/api/auth/get-session*");
  await page.goto("/");
  await hydrated;
  await page.evaluate(() => {
    Object.assign(window, { __ANIMICHI_RUNTIME_CONFIG__: { schemaVersion: 999 } });
    window.history.pushState(null, "", "/settings");
  });
}

for (const language of LANGUAGES) {
  test.describe(`a visitor whose browser is ${language.browser}`, () => {
    test.use({ locale: language.browser });

    test("reads the route page in that language", async ({ page }) => {
      await openWordlessRoute(page);
      await expect(page.locator(".chat-map-fallback")).toContainText(language.fallback);
      await expectOnly(page, language);
    });

    test("reads the route's map in that language", async ({ page }) => {
      await openWordlessRoute(page, "", stubBlankBasemap);
      await expect(page.locator(".chat-route-pin")).toHaveCount(3);
      await expectOnly(page, language);
    });

    test("reads the 404 in that language", async ({ page }) => {
      await page.goto("/this-route-does-not-exist");
      await expect(page.getByRole("main", { name: "404" })).toContainText(language.missing);
      await expectOnly(page, language);
    });

    test("reads the outermost error page in that language", async ({ page }) => {
      await breakSettings(page);
      await expect(page.locator("#root-error-title")).toHaveText(language.broken);
      await expectOnly(page, language);
    });
  });
}

test.describe("a link that names a language", () => {
  test.use({ locale: "en-US" });

  test("speaks it to a visitor whose browser is in another", async ({ page }) => {
    await openWordlessRoute(page, "?hl=zh");
    await expectOnly(page, LANGUAGES[1]);
  });
});
