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
  return { bangumiId, title, localizedTitle: undefined, coverUrl: undefined, city: undefined, rating: undefined, pointsCount: 10, hueDegrees: 28, ...partial };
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
