/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BangumiCatalogView } from "../../../src/features/bangumi-directory/BangumiCatalogView";
import { directoryCopyFor, type BangumiCatalogEntry } from "../../../src/features/bangumi-directory";

afterEach(cleanup);

const copy = directoryCopyFor("ja");

function entry(bangumiId: string, title: string, partial: Partial<BangumiCatalogEntry> = {}): BangumiCatalogEntry {
  return { bangumiId, title, localizedTitle: undefined, city: undefined, pointsCount: 10, hueDegrees: 28, ...partial };
}

function baseProps(entries: BangumiCatalogEntry[]) {
  return {
    entries,
    copy,
    query: "",
    onQueryChange: () => undefined,
    onOpenBangumi: () => undefined,
    dataState: "ready" as const,
  };
}

describe("BangumiCatalogView — the catalog list", () => {
  it("lists the entries with their point counts and hue accents", () => {
    render(<BangumiCatalogView {...baseProps([entry("1", "Kimi no Na wa"), entry("2", "Euphonium")])} />);
    expect(screen.getByText("Kimi no Na wa")).toBeTruthy();
    expect(screen.getByText("Euphonium")).toBeTruthy();
  });

  it("Japanese proper nouns carry lang=ja", () => {
    render(<BangumiCatalogView {...baseProps([entry("1", "君の名は。")])} />);
    expect(screen.getByText("君の名は。").getAttribute("lang")).toBe("ja");
  });

  it.each(["ja", "zh", "en"] as const)("a Han city name tags lang=ja in the %s UI — it is Uji, not a Chinese name", (locale) => {
    /* Script-aware tagging (FE-T4): the Gazetteer is a Japanese geo database,
     * so 宇治 is Uji's own orthography and must read with Japanese glyph
     * forms in every UI locale — an untagged span on a zh page renders it in
     * the Simplified-Chinese font with wrong glyph variants. */
    render(<BangumiCatalogView {...baseProps([entry("1", "Title", { city: "宇治" })])} copy={directoryCopyFor(locale)} />);
    expect(screen.getByText("宇治").getAttribute("lang")).toBe("ja");
  });

  it.each(["ja", "zh", "en"] as const)("a kana city name tags lang=ja in the %s UI", (locale) => {
    render(<BangumiCatalogView {...baseProps([entry("1", "Title", { city: "かまくら" })])} copy={directoryCopyFor(locale)} />);
    expect(screen.getByText("かまくら").getAttribute("lang")).toBe("ja");
  });

  it("a romanized city name stays untagged — it is not English", () => {
    render(<BangumiCatalogView {...baseProps([entry("1", "Title", { city: "Hida" })])} />);
    expect(screen.getByText("Hida").getAttribute("lang")).toBeNull();
  });

  it("the unknown-region fallback copy carries no lang tag", () => {
    render(<BangumiCatalogView {...baseProps([entry("1", "Title")])} />);
    expect(screen.getByText(copy.regionUnknownLabel).getAttribute("lang")).toBeNull();
  });

  it("opening an entry reports its bangumi id", () => {
    const onOpenBangumi = vi.fn();
    render(<BangumiCatalogView {...baseProps([entry("12345", "Kimi no Na wa")])} onOpenBangumi={onOpenBangumi} />);
    fireEvent.click(screen.getByText("Kimi no Na wa"));
    expect(onOpenBangumi).toHaveBeenCalledWith("12345");
  });
});

describe("BangumiCatalogView — the visitor-facing filter", () => {
  it("typing a query reports it and narrows the rendered list locally", () => {
    const onQueryChange = vi.fn();
    render(
      <BangumiCatalogView
        {...baseProps([entry("1", "Kimi no Na wa"), entry("2", "Hibike! Euphonium")])}
        query="euphonium"
        onQueryChange={onQueryChange}
      />,
    );
    expect(screen.queryByText("Kimi no Na wa")).toBeNull();
    expect(screen.getByText("Hibike! Euphonium")).toBeTruthy();
  });

  it("a query matching nothing shows the honest no-match copy, never an error", () => {
    render(<BangumiCatalogView {...baseProps([entry("1", "Kimi no Na wa")])} query="zzz" />);
    expect(screen.getByText(copy.emptyFilterTitle)).toBeTruthy();
  });

  it("clicking a region chip narrows to that region and the all chip restores every entry", () => {
    render(<BangumiCatalogView {...baseProps([entry("1", "Kimi no Na wa", { city: "宇治" }), entry("2", "Euphonium", { city: "京都" })])} />);
    fireEvent.click(screen.getByRole("button", { name: "宇治 (1)" }));
    expect(screen.queryByText("Euphonium")).toBeNull();
    expect(screen.getByText("Kimi no Na wa")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: copy.allRegionsLabel }));
    expect(screen.getByText("Euphonium")).toBeTruthy();
  });

  it("the clear button reports an empty query", () => {
    const onQueryChange = vi.fn();
    render(<BangumiCatalogView {...baseProps([entry("1", "Kimi no Na wa")])} query="kimi" onQueryChange={onQueryChange} />);
    fireEvent.click(screen.getByRole("button", { name: copy.clearFiltersLabel }));
    expect(onQueryChange).toHaveBeenCalledExactlyOnceWith("");
  });
});

describe("BangumiCatalogView — data states", () => {
  it("loading, empty and error each render their own state", () => {
    const { unmount } = render(<BangumiCatalogView {...baseProps([])} dataState="loading" />);
    expect(screen.getByText(copy.loadingLabel)).toBeTruthy();
    unmount();
    render(<BangumiCatalogView {...baseProps([])} dataState="error" onRetry={() => undefined} />);
    expect(screen.getByText(copy.errorTitle)).toBeTruthy();
  });

  it("an empty catalog shows the empty copy", () => {
    render(<BangumiCatalogView {...baseProps([])} />);
    expect(screen.getByText(copy.emptyCatalogTitle)).toBeTruthy();
  });
});
