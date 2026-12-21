/**
 * @vitest-environment jsdom
 *
 * SUT: the api-layer query hooks behind the directory routes — keying, the
 * reads they perform through MSW, and the shared-cache contract of the
 * detail read.
 */
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  POPULAR_LIMIT_MAX,
  bangumiDirectoryOptions,
  listSavedRoutesOptions,
  planTimetableOptions,
  popularCatalogOptions,
} from "../../../src/api/hooks/use-bangumi-directory";
import { animeOverviewOptions } from "../../../src/api/hooks/use-anime-overview";
import { server } from "../../msw/node";
import { animeOverviewHandler, fullOverviewFixture } from "../../msw/anime-overview";
import { popularHandler } from "../../msw/popular";
import { usersSavedRoutesAllStagesHandler, savedRoute } from "../../msw/users";
import { routePlanningItineraryHandler } from "../../msw/route-planning-itinerary";

function queryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

async function run<T>(options: { queryKey: readonly unknown[]; queryFn?: unknown }): Promise<T> {
  const client = queryClient();
  const result = await client.query(options as never);
  return result as T;
}

describe("popularCatalogOptions", () => {
  it("keys by the wire-cap limit so the index read never collides with a smaller home read", () => {
    expect(popularCatalogOptions().queryKey).toEqual(["catalog", "popular", POPULAR_LIMIT_MAX]);
  });

  it("reads the full ranking through the catalog popular procedure", async () => {
    server.use(popularHandler);
    const result = await run<{ bangumi: readonly { title: string }[] }>(popularCatalogOptions());
    expect(result.bangumi.map((row) => row.title)).toEqual(["Your Name", "Euphonium"]);
  });
});

describe("bangumiDirectoryOptions — the shared-cache contract", () => {
  it("IS the shared anime-overview options, so the loader prefetch and the hook hydrate one entry", () => {
    expect(bangumiDirectoryOptions("123").queryKey).toEqual(animeOverviewOptions("123").queryKey);
  });

  it("reads the overview with its directory points through MSW", async () => {
    server.use(animeOverviewHandler);
    const result = await run<typeof fullOverviewFixture>(bangumiDirectoryOptions(fullOverviewFixture.bangumi_id));
    expect(result.points.length).toBeGreaterThan(0);
    expect(result.points_length).toBe(fullOverviewFixture.points_length);
  });
});

describe("listSavedRoutesOptions / planTimetableOptions", () => {
  it("reads the caller's saved routes through the users door", async () => {
    server.use(usersSavedRoutesAllStagesHandler);
    const result = await run<{ saved_routes: readonly { id: string }[] }>(listSavedRoutesOptions());
    expect(result.saved_routes.some((route) => route.id === savedRoute.id)).toBe(true);
  });

  it("plans the timetable over the route's point ids through the itinerary door", async () => {
    server.use(routePlanningItineraryHandler);
    const result = await run<{ timed_itinerary: { stops: readonly unknown[] } }>(planTimetableOptions(["p1", "p2"]));
    expect(result.timed_itinerary.stops.length).toBeGreaterThan(0);
  });

  it("copies the point ids into the input so a caller's array never mutates underneath", () => {
    const ids = ["p1"];
    const options = planTimetableOptions(ids);
    ids.push("p2");
    const input = (options as { input?: { point_ids: readonly string[] } }).input;
    expect(input?.point_ids).toEqual(["p1"]);
  });
});
