/**
 * @vitest-environment jsdom
 *
 * SUT: `BangumiDetailView` — the `/anime/$bangumiId` work headline by locale
 * (C2): zh headlines `title_cn` without `lang="ja"` and demotes the distinct
 * Japanese original to a `lang="ja"` subtitle; ja/en keep the Japanese title.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BangumiDetailView } from "../../../src/features/bangumi-directory/BangumiDetailView";
import { directoryCopyFor } from "../../../src/features/bangumi-directory";

afterEach(cleanup);

const BASE = {
  bangumiId: "12345",
  hueDegrees: 120,
  rows: [],
  selectedPointIds: [],
  onSelectionChange: () => undefined,
  onStartItinerary: () => undefined,
  dataState: "ready" as const,
};

const TITLES = { workTitle: "響け！ユーフォニアム", workTitleCn: "吹响吧！上低音号" };

function renderFor(locale: "ja" | "zh" | "en", overrides: Partial<typeof TITLES> = {}) {
  render(<BangumiDetailView {...BASE} {...TITLES} {...overrides} locale={locale} copy={directoryCopyFor(locale)} />);
}

describe("BangumiDetailView work title by locale (C2)", () => {
  it("zh headlines title_cn without lang=ja and keeps the Japanese original as a lang=ja subtitle", () => {
    renderFor("zh");
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("吹响吧！上低音号");
    expect(heading.getAttribute("lang")).toBeNull();
    expect(screen.getByText("響け！ユーフォニアム", { selector: "p" }).getAttribute("lang")).toBe("ja");
  });

  it.each(["ja", "en"] as const)("%s keeps the Japanese title as the lang=ja headline with no subtitle", (locale) => {
    renderFor(locale);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("響け！ユーフォニアム");
    expect(heading.getAttribute("lang")).toBe("ja");
    expect(screen.queryByText("響け！ユーフォニアム", { selector: "p" })).toBeNull();
  });

  it("zh falls back to the Japanese title when title_cn is absent", () => {
    renderFor("zh", { workTitleCn: undefined });
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("響け！ユーフォニアム");
    expect(heading.getAttribute("lang")).toBe("ja");
  });

  it("zh omits the subtitle when title_cn repeats the Japanese title", () => {
    renderFor("zh", { workTitleCn: "響け！ユーフォニアム" });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("響け！ユーフォニアム");
    expect(screen.queryByText("響け！ユーフォニアム", { selector: "p" })).toBeNull();
  });

  it("renders a bare bangumiId fallback without a lang attribute", () => {
    renderFor("ja", { workTitle: undefined });
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("12345");
    expect(heading.getAttribute("lang")).toBeNull();
  });
});
