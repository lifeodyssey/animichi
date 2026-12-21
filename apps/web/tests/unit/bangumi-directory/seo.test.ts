import type { AnimeOverview } from "@animichi/contract";
import { describe, expect, it } from "vitest";
import {
  bangumiAlternates,
  bangumiHead,
  buildBangumiJsonLd,
  catalogHead,
} from "../../../src/features/bangumi-directory";

const ORIGIN = "https://animichi.example";

describe("bangumiAlternates — the closed hreflang graph", () => {
  it("covers all three locales plus x-default, reciprocal on one page", () => {
    const links = bangumiAlternates(ORIGIN, "123");
    const langs = links.map((link) => link.hrefLang).sort();
    expect(langs).toEqual(["en", "ja", "x-default", "zh"]);
    const rels = new Set(links.map((link) => link.rel));
    expect(rels.size).toBe(1);
  });

  it("x-default falls back to the japanese variant", () => {
    const fallback = bangumiAlternates(ORIGIN, "123").find((link) => link.hrefLang === "x-default");
    expect(fallback?.href).toBe(`${ORIGIN}/anime/123`);
  });
});

describe("bangumiHead", () => {
  it("an indexable work carries no noindex directive", () => {
    const head = bangumiHead("ja", "123", ORIGIN, { indexable: true, jsonLd: [] });
    expect(head.meta.some((meta) => meta.content === "noindex")).toBe(false);
  });

  it("an empty overview is noindex — thin content never enters the index", () => {
    const head = bangumiHead("ja", "123", ORIGIN, { indexable: false, jsonLd: [] });
    expect(head.meta.some((meta) => meta.content === "noindex")).toBe(true);
  });

  it("the hreflang closure is the only link set — the canonical identity lives in the JSON-LD @id", () => {
    const head = bangumiHead("zh", "123", ORIGIN, { indexable: true, jsonLd: [] });
    expect(new Set(head.links.map((link) => link.rel)).size).toBe(1);
    expect(head.links.length).toBe(4);
  });

  it("a head built without json-ld emits no scripts", () => {
    const head = bangumiHead("ja", "123", ORIGIN, { indexable: true });
    expect(head.scripts).toEqual([]);
  });

  it("scripts round-trip the json-ld the loader produced", () => {
    const node = { "@type": "WebPage" as const, "@id": `${ORIGIN}/anime/123` };
    const head = bangumiHead("ja", "123", ORIGIN, { indexable: true, jsonLd: [node] });
    expect(head.scripts.length).toBeGreaterThan(0);
    expect(head.scripts[0]?.children).toContain("WebPage");
  });
});

describe("buildBangumiJsonLd", () => {
  const overview: AnimeOverview = {
    bangumi_id: "123",
    circles: [],
    scenes: [],
    sample_itineraries: [],
    points_length: 0,
    points: [],
  };

  it("produces the creative-work node plus the breadcrumb trail", () => {
    const nodes = buildBangumiJsonLd(overview, "ja", ORIGIN);
    const types = nodes.map((node) => node["@type"]);
    expect(types).toContain("CreativeWork");
    expect(types).toContain("BreadcrumbList");
  });

  it("never fabricates facts the wire does not carry: no rating key without a rating", () => {
    const nodes = buildBangumiJsonLd(overview, "ja", ORIGIN);
    const serialized = JSON.stringify(nodes);
    expect(serialized).not.toContain("aggregateRating");
  });

  it("the unique facts carry the work's real circle and scene counts", () => {
    const withCircles: AnimeOverview = {
      ...overview,
      circles: [{ region: "Hida", count: 3, lat: 1, lng: 1 }],
      scenes: [],
      points_length: 4,
    };
    const serialized = JSON.stringify(buildBangumiJsonLd(withCircles, "ja", ORIGIN));
    expect(serialized).toContain("pilgrimageSpotCount");
    expect(serialized).toContain("Hida");
  });

  it("the canonical identity of the page is the locale-free work url", () => {
    const nodes = buildBangumiJsonLd(overview, "ja", ORIGIN);
    const work = nodes.find((node) => node["@type"] === "CreativeWork");
    expect(work?.["@id"]).toBe(`${ORIGIN}/anime/123`);
    expect(work?.url).toBe(`${ORIGIN}/anime/123`);
  });
});

describe("catalogHead", () => {
  it("the catalog is always indexable and titled in the visitor's language", () => {
    const head = catalogHead("ja");
    expect(head.meta.some((meta) => meta.content === "noindex")).toBe(false);
    expect(head.meta.some((meta) => typeof meta.title === "string" && meta.title.includes("聖地巡礼"))).toBe(true);
  });

  it("the detail titles carry locale-native keyword sets, not one set translated", () => {
    expect(catalogHead("zh").meta[0]?.title).not.toBe(catalogHead("ja").meta[0]?.title);
  });
});
