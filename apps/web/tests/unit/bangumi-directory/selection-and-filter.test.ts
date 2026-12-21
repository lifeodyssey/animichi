import { describe, expect, it } from "vitest";
import {
  MAX_HANDOFF_POINTS,
  entryMatchesQuery,
  filterCatalogEntries,
  normalizeQuery,
  pruneSelection,
  selectionIsFull,
  togglePointSelection,
  type BangumiCatalogEntry,
  type DirectoryPointRow,
} from "../../../src/features/bangumi-directory";

function entry(partial: Partial<BangumiCatalogEntry>): BangumiCatalogEntry {
  return { bangumiId: "1", title: "T", localizedTitle: undefined, coverUrl: undefined, city: undefined, rating: undefined, pointsCount: 3, hueDegrees: 28, ...partial };
}

function row(pointId: string): DirectoryPointRow {
  return { pointId, name: pointId, episode: undefined, timeSeconds: undefined, city: undefined, latitude: 1, longitude: 1 };
}

describe("togglePointSelection", () => {
  it("adds a fresh point and drops a selected one", () => {
    expect(togglePointSelection([], "p1")).toEqual(["p1"]);
    expect(togglePointSelection(["p1", "p2"], "p1")).toEqual(["p2"]);
  });

  it("refuses the point past the handoff cap without dropping existing picks", () => {
    const full = Array.from({ length: MAX_HANDOFF_POINTS }, (_, i) => `p${String(i)}`);
    expect(togglePointSelection(full, "extra")).toEqual(full);
    expect(togglePointSelection(full, "p0")).toHaveLength(MAX_HANDOFF_POINTS - 1);
  });
});

describe("selectionIsFull / pruneSelection", () => {
  it("full at exactly the cap, and not before", () => {
    expect(selectionIsFull(Array.from({ length: MAX_HANDOFF_POINTS - 1 }, (_, i) => `p${String(i)}`))).toBe(false);
    expect(selectionIsFull(Array.from({ length: MAX_HANDOFF_POINTS }, (_, i) => `p${String(i)}`))).toBe(true);
  });

  it("prune drops ids no longer present in the rows, in order", () => {
    const rows = [row("a"), row("c")];
    expect(pruneSelection(["a", "b", "c"], rows)).toEqual(["a", "c"]);
  });
});

describe("filterCatalogEntries", () => {
  const entries = [
    entry({ bangumiId: "1001", title: "Kimi no Na wa", localizedTitle: "你的名字", city: "Hida" }),
    entry({ bangumiId: "1002", title: "Hibike! Euphonium", city: "Uji" }),
    entry({ bangumiId: "1003", title: "Yama no Susume", localizedTitle: "向山进发" }),
  ];

  it("an empty query returns every entry unchanged", () => {
    expect(filterCatalogEntries(entries, "")).toHaveLength(3);
    expect(filterCatalogEntries(entries, "   ")).toHaveLength(3);
  });

  it("matches case-insensitively across title, localized title and city", () => {
    expect(filterCatalogEntries(entries, "euphonium")).toHaveLength(1);
    expect(filterCatalogEntries(entries, "你的名字")).toHaveLength(1);
    expect(filterCatalogEntries(entries, "UJI")).toHaveLength(1);
  });

  it("a non-matching query returns an empty list, never an error", () => {
    expect(filterCatalogEntries(entries, "zzz-not-a-work")).toEqual([]);
  });

  it("normalizeQuery trims and lowercases", () => {
    expect(normalizeQuery("  Eupho ")).toBe("eupho");
  });

  it("an entry always matches the empty query directly", () => {
    const first = entries[0];
    if (first === undefined) throw new Error("fixture empty");
    expect(entryMatchesQuery(first, "")).toBe(true);
    expect(entryMatchesQuery(first, "zzz")).toBe(false);
  });

  it("entries without a localized title or city still match on the title alone", () => {
    const bare = entry({ bangumiId: "9", title: "Solo" });
    expect(filterCatalogEntries([bare], "solo")).toHaveLength(1);
  });
});
