import { describe, expect, it } from "vitest";
import { chatDictFor } from "../../src/features/chat/i18n";
import { dictFor } from "../../src/i18n/dictionaries";
import { LOCALES, type Locale } from "../../src/i18n/locales";
import { termsFor } from "../../src/i18n/terms-copy";

/**
 * Four surfaces tell the visitor what happens to their own model key: clause 5
 * of the terms, the privacy policy, the settings page and the chat notice. The
 * key is kept in the browser and crosses our server on its way to the model
 * service, and is never written down there. A surface that drops one of the
 * three facts contradicts the other surfaces.
 */
const FACTS: Record<Locale, readonly RegExp[]> = {
  ja: [/ブラウザ/u, /サーバー(?:を経由|を通)/u, /データベースや(?:チャット|会話の)履歴に(?:は保存しない|保存することはありません)/u],
  zh: [/浏览器/u, /经过我们的服务器/u, /不会.*存进数据库或聊天记录/u],
  en: [/in your browser/u, /through our servers/u, /(?:do not|don't) save it in our database or in chat history/u],
};

/** What the surfaces used to claim: that the key never leaves the browser. */
const BROWSER_ONLY = /只(?:保存|留)在|だけに保存|にとどまり|(?:stays?|only) in (?:this|your) browser/u;

function keyStatements(locale: Locale): Record<string, string> {
  const dict = dictFor(locale);
  return {
    terms: termsFor(locale).sections[4]?.body ?? "",
    privacy: dict.privacy.browser_body,
    settings: dict.settings.apiKeyDescription,
    chat: chatDictFor(locale).byok.upsellPrivacy,
  };
}

const CASES = LOCALES.flatMap((locale) =>
  Object.entries(keyStatements(locale)).map(([surface, statement]) => ({ locale, surface, statement })),
);

describe("what becomes of the visitor's own model key", () => {
  it.each(CASES)("$surface states all three facts in $locale", ({ locale, statement }) => {
    expect(FACTS[locale].filter((fact) => !fact.test(statement))).toEqual([]);
  });

  it.each(CASES)("$surface does not say the key stays in the browser in $locale", ({ statement }) => {
    expect(statement).not.toMatch(BROWSER_ONLY);
  });
});
