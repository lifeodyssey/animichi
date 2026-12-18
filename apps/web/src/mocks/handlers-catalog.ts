import {
  AnimeOverview,
  PopularBangumi,
  RoutePlanningInput,
  type AnimeOverview as AnimeOverviewType,
} from "@animichi/contract";
import { http, HttpResponse } from "msw";
import type { JsonBodyType } from "msw";
import { isMockAuthorizedRequest } from "./auth-source";
import { buildMockItinerary, findAnimeOverview, mockPopular } from "./data";
import { jsonError, jsonHeaders, jsonUnauthorized } from "./http";

function overviewHandler({ params }: { params: { bangumiId?: string | readonly string[] } }): HttpResponse<JsonBodyType> {
  const overview: AnimeOverviewType | undefined = findAnimeOverview(String(params.bangumiId));
  if (overview === undefined) return jsonError(404, "NOT_FOUND", "anime overview not found");
  return HttpResponse.json(AnimeOverview.parse(overview), { headers: jsonHeaders });
}

function popularHandler(): HttpResponse<JsonBodyType> {
  return HttpResponse.json({ bangumi: PopularBangumi.array().parse(mockPopular) }, { headers: jsonHeaders });
}

async function itineraryHandler({ request }: { request: Request }): Promise<HttpResponse<JsonBodyType>> {
  if (!isMockAuthorizedRequest(request)) return jsonUnauthorized();
  const input = RoutePlanningInput.safeParse(await request.json().catch(() => ({})));
  if (!input.success) return jsonError(400, "BAD_REQUEST", "invalid itinerary request");
  return HttpResponse.json(buildMockItinerary(input.data.point_ids), { headers: jsonHeaders });
}

/** Public catalog and route-planning mock endpoints. */
export function catalogHandlers(origin: string) {
  return [
    http.get(`${origin}/catalog/public/anime-overview/:bangumiId`, overviewHandler),
    http.get(`${origin}/catalog/public/popular`, popularHandler),
    http.post(`${origin}/v1/itinerary`, itineraryHandler),
  ];
}
