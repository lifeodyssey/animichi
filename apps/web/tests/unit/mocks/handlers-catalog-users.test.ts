import {
  AnimeOverview,
  Itinerary,
  ListSavedRoutesResult,
  PopularBangumi,
  SavedRoute,
} from "@animichi/contract";
import { describe, expect, it } from "vitest";
import { MOCK_ORIGIN } from "../../../src/mocks/data";
import { createMockHandlers } from "../../../src/mocks/handlers";
import { server } from "../../msw/node";

const API = MOCK_ORIGIN;

function send(path: string, method: "POST" | "DELETE", body?: unknown): Promise<Response> {
  return fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("mock catalog and saved-route handlers", () => {
  it("serves contract-valid anime overviews and popular series", async () => {
    server.use(...createMockHandlers());
    const overview = AnimeOverview.parse(await (await fetch(`${API}/catalog/public/anime-overview/12345`)).json());
    expect(overview.circles[0]?.region).toBe("宇治");
    expect(overview.points_length).toBe(5);
    const missing = await fetch(`${API}/catalog/public/anime-overview/missing`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "NOT_FOUND" });
    const popular = await (await fetch(`${API}/catalog/public/popular`)).json() as { bangumi: unknown[] };
    expect(PopularBangumi.array().parse(popular.bangumi)).toHaveLength(4);
  });

  it("plans itineraries and rejects malformed requests", async () => {
    server.use(...createMockHandlers());
    const response = await send("/v1/itinerary", "POST", { point_ids: ["uji-keihan", "uji-bridge"] });
    const itinerary = Itinerary.parse(await response.json());
    expect(itinerary.ordered_points.map((point) => point.id)).toEqual(["uji-keihan", "uji-bridge"]);
    expect(itinerary.timed_itinerary.legs).toHaveLength(1);
    expect((await send("/v1/itinerary", "POST", { point_ids: "nope" })).status).toBe(400);
    expect((await send("/v1/itinerary", "POST", "{")).status).toBe(400);
  });

  it("lists, saves, updates, and deletes saved routes", async () => {
    server.use(...createMockHandlers());
    const initial = ListSavedRoutesResult.parse(await (await fetch(`${API}/v1/users/saved-routes`)).json());
    expect(initial.saved_routes).toHaveLength(3);
    expect((await send("/v1/users/saved-routes", "POST", { title: "" })).status).toBe(400);
    expect((await send("/v1/users/saved-routes", "POST", "{")).status).toBe(400);
    const fresh = SavedRoute.parse(await (await send("/v1/users/saved-routes", "POST", {
      title: "新しい巡礼", point_ids: ["hida-station", "hida-suga"], status: "draft",
    })).json());
    expect(fresh.id).toBe("44444444-4444-4444-8444-444444444444");
    expect(fresh.saved_at).toBeNull();
    const updated = SavedRoute.parse(await (await send("/v1/users/saved-routes", "POST", {
      id: "33333333-3333-4333-8333-333333333333", title: "更新したルート", point_ids: ["hida-suga"], status: "saved",
    })).json());
    expect(updated.saved_at).toBe("2026-10-04T09:00:00.000Z");
    const after = ListSavedRoutesResult.parse(await (await fetch(`${API}/v1/users/saved-routes`)).json());
    expect(after.saved_routes.some((route) => route.id === fresh.id)).toBe(true);
    expect(after.saved_routes.find((route) => route.id === updated.id)?.title).toBe("更新したルート");
    expect((await send("/v1/users/saved-routes/44444444-4444-4444-8444-444444444444", "DELETE")).status).toBe(200);
    expect((await send("/v1/users/saved-routes/44444444-4444-4444-8444-444444444444", "DELETE")).status).toBe(404);
  });
});
