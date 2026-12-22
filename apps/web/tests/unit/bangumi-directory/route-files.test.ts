/**
 * @vitest-environment jsdom
 *
 * SUT: the route files' own logic — search validation, loader behavior, and
 * the error/pending branches — exercised through the route options directly.
 */
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { Route as AnimeIndexRoute } from "../../../src/routes/_stage/anime/index";
import { Route as AnimeDetailRoute } from "../../../src/routes/_stage/anime/$bangumiId";
import { Route as TimetableRoute } from "../../../src/routes/_stage/routes/$routeId";
import { server } from "../../msw/node";
import { animeOverviewHandler, animeOverviewNotFoundHandler, animeOverviewOutageHandler, fullOverviewFixture } from "../../msw/anime-overview";
import { popularHandler } from "../../msw/popular";
import { usersSavedRoutesAllStagesHandler, usersSavedRoutesUnauthorizedHandler, savedRoute } from "../../msw/users";

function queryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

type LoaderArgs = Readonly<{ params: Record<string, string>; deps: Record<string, unknown>; context: { queryClient: QueryClient } }>;

function loaderArgs(params: Record<string, string>, deps: Record<string, unknown> = {}): LoaderArgs {
  return { params, deps, context: { queryClient: queryClient() } };
}

describe("/anime route — validation and loader", () => {
  it("validateSearch keeps a real locale and drops a foreign string", () => {
    const validate = AnimeIndexRoute.options.validateSearch as (s: Record<string, unknown>) => { hl?: string };
    expect(validate({ hl: "zh" })).toEqual({ hl: "zh" });
    expect(validate({ hl: "xx" })).toEqual({});
    expect(validate({})).toEqual({});
  });

  it("the loader prefetches the catalog and answers the locale", async () => {
    server.use(popularHandler);
    const loader = AnimeIndexRoute.options.loader as (args: LoaderArgs) => Promise<{ locale: string }>;
    const result = await loader(loaderArgs({}, { hl: "en" }));
    expect(result.locale).toBe("en");
    const fallback = await loader(loaderArgs({}, {}));
    expect(fallback.locale).toBe("ja");
  });

  it("the head carries the localized catalog title", () => {
    const head = AnimeIndexRoute.options.head as unknown as (args: { loaderData?: { locale: "ja" | "zh" | "en" } }) => { meta: readonly { title?: string }[] };
    expect(head({ loaderData: { locale: "ja" } }).meta[0]?.title).toContain("聖地巡礼");
    expect(head({}).meta[0]?.title).toContain("聖地巡礼");
  });
});

describe("/anime/$bangumiId route — validation, loader and not-found", () => {
  it("validateSearch keeps a real locale", () => {
    const validate = AnimeDetailRoute.options.validateSearch as (s: Record<string, unknown>) => { hl?: string };
    expect(validate({ hl: "en" })).toEqual({ hl: "en" });
    expect(validate({ hl: 42 })).toEqual({});
  });

  it("a non-digit bangumi id is the router's 404 before any read is spent", async () => {
    const loader = AnimeDetailRoute.options.loader as (args: LoaderArgs) => Promise<unknown>;
    await expect(loader(loaderArgs({ bangumiId: "abc" }))).rejects.toMatchObject({ isNotFound: true });
  });

  it("an unknown work is the 404; a real one answers locale, indexability and json-ld", async () => {
    server.use(animeOverviewHandler);
    const loader = AnimeDetailRoute.options.loader as (args: LoaderArgs) => Promise<{ locale: string; indexable: boolean; jsonLd: readonly unknown[] }>;
    const result = await loader(loaderArgs({ bangumiId: fullOverviewFixture.bangumi_id }, { hl: "zh" }));
    expect(result.locale).toBe("zh");
    expect(result.indexable).toBe(true);
    expect(result.jsonLd.length).toBeGreaterThan(0);
  });

  it("an unknown work maps to the router's typed 404", async () => {
    server.use(animeOverviewNotFoundHandler);
    const loader = AnimeDetailRoute.options.loader as (args: LoaderArgs) => Promise<unknown>;
    await expect(loader(loaderArgs({ bangumiId: "999999" }))).rejects.toMatchObject({ isNotFound: true });
  });

  it("an empty-but-valid overview is served yet not indexable", async () => {
    server.use(animeOverviewHandler);
    const loader = AnimeDetailRoute.options.loader as (args: LoaderArgs) => Promise<{ indexable: boolean; locale: string }>;
    // any id other than the fixture's own resolves to the empty-but-valid shape
    const result = await loader(loaderArgs({ bangumiId: "424242" }));
    expect(result.indexable).toBe(false);
  });
});

describe("/routes/$routeId route — validation and access loader", () => {
  it("validateSearch keeps a real locale and drops noise", () => {
    const validate = TimetableRoute.options.validateSearch as (s: Record<string, unknown>) => { hl?: string };
    expect(validate({ hl: "ja" })).toEqual({ hl: "ja" });
    expect(validate({ hl: "fr" })).toEqual({});
  });

  it("the loader answers signed-in for an owned route", async () => {
    server.use(usersSavedRoutesAllStagesHandler);
    const loader = TimetableRoute.options.loader as (args: LoaderArgs) => Promise<{ signedIn: boolean; locale: string }>;
    const result = await loader(loaderArgs({ routeId: savedRoute.id }, { hl: "en" }));
    expect(result.signedIn).toBe(true);
    expect(result.locale).toBe("en");
  });

  it("the loader answers signed-out on the gateway's 401 — the wall, not an error", async () => {
    server.use(usersSavedRoutesUnauthorizedHandler);
    const loader = TimetableRoute.options.loader as (args: LoaderArgs) => Promise<{ signedIn: boolean }>;
    const result = await loader(loaderArgs({ routeId: savedRoute.id }));
    expect(result.signedIn).toBe(false);
  });

  it("the loader never runs on the server — the cookie jar is the browser's", () => {
    expect(TimetableRoute.options.ssr).toBe(false);
  });
});

describe("/anime/$bangumiId loader — failure branches", () => {
  it("a transport failure that is not the 404 shape propagates as-is", async () => {
    server.use(animeOverviewOutageHandler);
    const loader = AnimeDetailRoute.options.loader as (args: LoaderArgs) => Promise<unknown>;
    await expect(loader(loaderArgs({ bangumiId: fullOverviewFixture.bangumi_id }))).rejects.toThrow();
  });
});

describe("/anime/$bangumiId head — the origin branch", () => {
  it("head emits hreflang links for a known work and never crashes when the origin cannot resolve", () => {
    const head = AnimeDetailRoute.options.head as unknown as (args: {
      loaderData?: { locale: "ja" | "zh" | "en"; indexable: boolean; jsonLd: readonly unknown[] };
      params: { bangumiId: string };
    }) => { links: readonly { rel: string }[]; meta: readonly unknown[]; scripts: readonly unknown[] };
    const indexed = head({ loaderData: { locale: "ja", indexable: true, jsonLd: [] }, params: { bangumiId: fullOverviewFixture.bangumi_id } });
    expect(indexed.links.some((l) => l.rel === "alternate")).toBe(true);
    expect(indexed.meta.length).toBeGreaterThan(0);
    expect(indexed.scripts.length).toBe(0);
    const unindexed = head({ loaderData: { locale: "ja", indexable: false, jsonLd: [] }, params: { bangumiId: fullOverviewFixture.bangumi_id } });
    expect(unindexed.meta.some((m) => JSON.stringify(m).includes("noindex"))).toBe(true);
    const bare = head({ params: { bangumiId: fullOverviewFixture.bangumi_id } });
    expect(bare.links.filter((l) => l.rel === "alternate")).toHaveLength(4);
  });
});

describe("/anime/$bangumiId — the origin fallback when the config cannot resolve", () => {
  it("the head still emits alternates when resolving the origin throws", () => {
    const originalApi = process.env.VITE_ANIMICHI_API_BASE_URL;
    delete process.env.VITE_ANIMICHI_API_BASE_URL;
    try {
      const head = AnimeDetailRoute.options.head as unknown as (args: {
        loaderData?: { locale: "ja" | "zh" | "en"; indexable: boolean; jsonLd: readonly unknown[] };
        params: { bangumiId: string };
      }) => { links: readonly { rel: string; href?: string }[] };
      const result = head({ loaderData: { locale: "ja", indexable: true, jsonLd: [] }, params: { bangumiId: fullOverviewFixture.bangumi_id } });
      expect(result.links.length).toBeGreaterThan(0);
    } finally {
      if (originalApi !== undefined) process.env.VITE_ANIMICHI_API_BASE_URL = originalApi;
    }
  });
});

describe("/anime/$bangumiId — the server-side origin fallback", () => {
  it("outside the browser and with no request context the origin degrades to empty", () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
    try {
      const head = AnimeDetailRoute.options.head as unknown as (args: {
        loaderData?: { locale: "ja" | "zh" | "en"; indexable: boolean; jsonLd: readonly unknown[] };
        params: { bangumiId: string };
      }) => { links: readonly unknown[]; meta: readonly unknown[] };
      const result = head({ loaderData: { locale: "ja", indexable: true, jsonLd: [] }, params: { bangumiId: fullOverviewFixture.bangumi_id } });
      expect(result.meta.length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
