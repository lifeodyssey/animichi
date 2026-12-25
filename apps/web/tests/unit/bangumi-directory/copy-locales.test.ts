import { describe, expect, it } from "vitest";
import { directoryCopyFor, minutesText } from "../../../src/features/bangumi-directory";

describe("directoryCopyFor — one honest table per locale", () => {
  it("ja counts and episodes read in japanese", () => {
    const copy = directoryCopyFor("ja");
    expect(copy.pointsCountLabel(42)).toBe("42 箇所");
    expect(copy.episodeLabel(3)).toBe("第3話");
    expect(copy.selectedCountLabel(2, 50)).toBe("2 件選択中");
    expect(copy.stopsCountLabel(5)).toBe("5 箇所");
  });

  it("zh counts and episodes read in chinese", () => {
    const copy = directoryCopyFor("zh");
    expect(copy.pointsCountLabel(42)).toContain("42");
    expect(copy.episodeLabel(3)).toContain("3");
    expect(copy.transitUnit).not.toBe(directoryCopyFor("ja").transitUnit);
  });

  it("en counts and episodes read in english", () => {
    const copy = directoryCopyFor("en");
    expect(copy.pointsCountLabel(42)).toContain("42");
    expect(copy.episodeLabel(3)).toContain("3");
    expect(copy.walkUnit).not.toBe(directoryCopyFor("ja").walkUnit);
  });

  it("each locale carries its own units so transit and walk never blur", () => {
    for (const locale of ["ja", "zh", "en"] as const) {
      const copy = directoryCopyFor(locale);
      expect(copy.transitUnit).not.toBe(copy.walkUnit);
      expect(copy.minutesUnit.length).toBeGreaterThan(0);
    }
  });

  it("minutesText composes the localized minutes unit", () => {
    expect(minutesText(30, directoryCopyFor("ja").minutesUnit)).toBe("30 分");
  });
});

function assertLocaleComplete(locale: "ja" | "zh" | "en"): void {
  const copy = directoryCopyFor(locale);
  for (const [key, value] of Object.entries(copy)) {
    if (typeof value === "string") expect(value.length, key).toBeGreaterThan(0);
  }
  expect(copy.pointsCountLabel(3).length).toBeGreaterThan(0);
  expect(copy.episodeLabel(2).length).toBeGreaterThan(0);
  expect(copy.selectedCountLabel(1, 50).length).toBeGreaterThan(0);
  expect(copy.stopsCountLabel(4).length).toBeGreaterThan(0);
}

describe("the copy tables are complete in every locale", () => {
  it("no copy key is empty in any locale", () => {
    for (const locale of ["ja", "zh", "en"] as const) assertLocaleComplete(locale);
  });

  it("the count phrasing differs across locales as designed", () => {
    expect(directoryCopyFor("ja").episodeLabel(2)).not.toBe(directoryCopyFor("zh").episodeLabel(2));
    expect(directoryCopyFor("zh").episodeLabel(2)).not.toBe(directoryCopyFor("en").episodeLabel(2));
  });
});

/* The same regexes e2e/web-page-language.spec.ts sweeps the rendered page
 * with, applied to the source of every copy the directory can draw: the zh
 * table carries no kana and no latin word, the en table carries no kana and
 * no Han. Copy is a table, so the table itself is what must obey the law. */
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;
const LATIN_WORD = /[A-Za-z]{3,}/u;

/* Every string the table can emit: constants verbatim, count phrases with a
 * sample count shaped for their arity. */
function copyStrings(copy: ReturnType<typeof directoryCopyFor>): readonly string[] {
  return [
    ...Object.values(copy).filter((value): value is string => typeof value === "string"),
    copy.pointsCountLabel(3), copy.episodeLabel(2), copy.selectedCountLabel(1, 50), copy.stopsCountLabel(4),
  ];
}

describe("the copy tables are pure in their own script", () => {
  it("zh carries zero kana and zero latin words", () => {
    for (const text of copyStrings(directoryCopyFor("zh"))) {
      expect(text).not.toMatch(KANA);
      expect(text).not.toMatch(LATIN_WORD);
    }
  });

  it("en carries zero kana and zero Han", () => {
    for (const text of copyStrings(directoryCopyFor("en"))) {
      expect(text).not.toMatch(KANA);
      expect(text).not.toMatch(HAN);
    }
  });
});
