import { http, HttpResponse } from "msw";
import type { HttpHandler, JsonBodyType } from "msw";
import { AnimeOverview, AnimeOverviewInput } from "@animichi/contract";
import { orpcErrorResponse } from "./contract-handler";
import { TEST_ORIGIN } from "./fixtures";

/**
 * Contract-typed MSW swimlane for the public `catalog.animeOverview` GET route.
 *
 * Same discipline as `contract-handler.ts`, adapted to a GET with a path
 * param: the path segment is `parse()`d with the contract input schema and
 * every body is `parse()`d with the output schema — no hand-written JSON.
 */
export const ANIME_OVERVIEW_PATH = `${TEST_ORIGIN}/catalog/public/anime-overview/:bangumi_id`;

/** A known anime with spots across three cities; circles arrive unsorted. */
/**
 * The fixture's Hida scene, named rather than reached for by index: the scene
 * ranking suite builds a four-deep ranking out of it, and a test must not have
 * to guard against an empty `scenes` array to do so.
 */
export const hidaFurukawaStation = {
  id: "scene-2",
  name: "Hida Furukawa Station",
  screenshot_url: "https://cdn.test/scene-2.jpg",
  shot_count: 2,
  lat: 36.2381,
  lng: 137.1863,
  city: "Hida",
  origin: "バンダイチャンネル",
  origin_url: "https://www.b-ch.com/ttl/index.php?ttl_c=1",
};

/** The fixture's directory rows, one per published point of the work, in the
 * scene order the catalog projects them (`episode`, `time_seconds`, `id`). */
export const fullDirectoryPointsFixture = [
  { id: "p4", name: "Suga Shrine Stairs", screenshot_url: "https://cdn.test/scene-1.jpg", episode: 1, time_seconds: 62, lat: 35.6852, lng: 139.7195, city: "Tokyo", origin: "Anitabi", origin_url: "https://anitabi.cn/map#google=1" },
  { id: "p5", name: "Yotsuya Station", screenshot_url: null, episode: 1, time_seconds: 240, lat: 35.6860, lng: 139.7298, city: "Tokyo" },
  { id: "p1", name: "Hida Furukawa Station", screenshot_url: "https://cdn.test/scene-2.jpg", episode: 2, time_seconds: 12, lat: 36.2381, lng: 137.1863, city: "Hida", origin: "バンダイチャンネル", origin_url: "https://www.b-ch.com/ttl/index.php?ttl_c=1" },
  { id: "p2", name: "Keta Wakamiya Shrine", screenshot_url: null, episode: 2, time_seconds: 90, lat: 36.2389, lng: 137.1901, city: "Hida" },
  { id: "p3", name: "Miyagawa Morning Market", screenshot_url: null, episode: 3, time_seconds: 40, lat: 36.1408, lng: 137.2521, city: "Takayama" },
  { id: "p6", name: "Takayama Old Town", screenshot_url: null, episode: 3, time_seconds: 55, lat: 36.1412, lng: 137.2525, city: "Takayama" },
] as const;

export const fullOverviewFixture = {
  bangumi_id: "123",
  points_length: 6,
  circles: [
    { region: "Tokyo", count: 2, lat: 35.6812, lng: 139.7671 },
    { region: "Takayama", count: 3, lat: 36.1408, lng: 137.2521 },
    { region: "Hida", count: 1, lat: 36.2381, lng: 137.1863 },
  ],
  scenes: [
    hidaFurukawaStation,
    {
      id: "scene-1",
      name: "Suga Shrine Stairs",
      screenshot_url: "https://cdn.test/scene-1.jpg",
      shot_count: 5,
      lat: 35.6852,
      lng: 139.7195,
      city: "Tokyo",
      origin: "Anitabi",
      origin_url: "https://anitabi.cn/map#google=1",
    },
  ],
  sample_itineraries: [
    { region: "Takayama", point_ids: ["p1", "p2", "p3"] },
    { region: "Tokyo", point_ids: ["p4", "p5"] },
  ],
  points: [...fullDirectoryPointsFixture],
} satisfies AnimeOverview;

/** A cataloged id with zero pilgrimage spots: empty-but-valid, per contract. */
export function emptyOverviewFixture(bangumiId: string): AnimeOverview {
  return {
    bangumi_id: bangumiId,
    points_length: 0,
    circles: [],
    scenes: [],
    sample_itineraries: [],
    points: [],
  };
}

function overviewFor(bangumiId: string): AnimeOverview {
  return bangumiId === fullOverviewFixture.bangumi_id
    ? fullOverviewFixture
    : emptyOverviewFixture(bangumiId);
}

function respond(rawId: string | readonly string[] | undefined): HttpResponse<JsonBodyType> {
  const parsed = AnimeOverviewInput.safeParse({ bangumi_id: rawId });
  if (!parsed.success) {
    return orpcErrorResponse({ code: "BAD_REQUEST", status: 400, message: parsed.error.message });
  }
  const body = AnimeOverview.parse(overviewFor(parsed.data.bangumi_id));
  return HttpResponse.json(body as JsonBodyType);
}

/** Default handler: the fixture anime for "123", empty-but-valid otherwise. */
export const animeOverviewHandler: HttpHandler = http.get(ANIME_OVERVIEW_PATH, ({ params }) =>
  respond(params.bangumi_id),
);

/** A catalog that 404s every id, as it will for unknown works (WORK_NOT_FOUND). */
export const animeOverviewNotFoundHandler: HttpHandler = http.get(ANIME_OVERVIEW_PATH, () =>
  orpcErrorResponse({
    code: "WORK_NOT_FOUND",
    status: 404,
    message: "No pilgrimage points for this work",
  }),
);

/** A generic gateway 404 (HTML, no typed envelope): NOT an unknown work. */
export const animeOverviewGatewayNotFoundHandler: HttpHandler = http.get(
  ANIME_OVERVIEW_PATH,
  () =>
    new HttpResponse("<html><body>404 Not Found</body></html>", {
      status: 404,
      headers: { "content-type": "text/html" },
    }),
);

/** An always-failing handler for loader error-path tests. */
export const animeOverviewOutageHandler: HttpHandler = http.get(ANIME_OVERVIEW_PATH, () =>
  orpcErrorResponse({ code: "INTERNAL_SERVER_ERROR", status: 500, message: "catalog unavailable" }),
);
