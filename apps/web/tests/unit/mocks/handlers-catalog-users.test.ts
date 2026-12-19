/**
 * @vitest-environment jsdom
 */
import {
  AnimeOverview,
  Itinerary,
  ListSavedRoutesResult,
  PopularBangumi,
  SavedRoute,
} from "@animichi/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_AUTH_HEADER } from "../../../src/mocks/auth-source";
import { MOCK_ORIGIN } from "../../../src/mocks/data";
import { createMockHandlers } from "../../../src/mocks/handlers";
import { MOCK_SAVED_ROUTES_KEY } from "../../../src/mocks/saved-route-store";
import { resetMockSessionMemory } from "../../../src/lib/dev-mock-session-storage";
import { server } from "../../msw/node";

const API = MOCK_ORIGIN;
const SEED_ID = "33333333-3333-4333-8333-333333333333";

function send(path: string, method: "GET" | "POST" | "DELETE", body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${API}${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function signed(path: string, method: "GET" | "POST" | "DELETE", body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return send(path, method, body, { Authorization: MOCK_AUTH_HEADER, ...headers });
}

beforeEach(() => {
  globalThis.sessionStorage.clear();
  resetMockSessionMemory();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mock catalog handlers", () => {
  it("serves contract-valid overviews and popular series", async () => {
    server.use(...createMockHandlers());
    const overview = AnimeOverview.parse(await (await fetch(`${API}/catalog/public/anime-overview/12345`)).json());
    expect(overview.circles[0]?.region).toBe("宇治");
    expect((await send("/catalog/public/anime-overview/missing", "GET")).status).toBe(404);
    const popular = await (await fetch(`${API}/catalog/public/popular`)).json() as { bangumi: unknown[] };
    expect(PopularBangumi.array().parse(popular.bangumi)).toHaveLength(4);
  });

  it("requires mock auth for itineraries and plans signed-in points", async () => {
    server.use(...createMockHandlers());
    const unauthorized = await send("/v1/itinerary", "POST", { point_ids: ["uji-keihan"] });
    expect(unauthorized.status).toBe(401);
    expect(await unauthorized.json()).toEqual({ error: { code: "unauthorized", message: "Valid credentials required." } });
    const response = await signed("/v1/itinerary", "POST", { point_ids: ["uji-keihan", "uji-bridge"] });
    const itinerary = Itinerary.parse(await response.json());
    expect(itinerary.ordered_points.map((point) => point.id)).toEqual(["uji-keihan", "uji-bridge"]);
    expect(itinerary.timed_itinerary.legs).toHaveLength(1);
    expect((await signed("/v1/itinerary", "POST", { point_ids: "nope" })).status).toBe(400);
  });
});

describe("mock saved-route handlers", () => {
  it("rejects signed-out saved-route calls with the contract unauthorized envelope", async () => {
    server.use(...createMockHandlers());
    for (const [path, method, body] of [
      ["/v1/users/saved-routes", "GET", undefined],
      [`/v1/users/saved-routes/${SEED_ID}`, "GET", undefined],
      ["/v1/users/saved-routes", "POST", { title: "x", point_ids: [], status: "saved" }],
      [`/v1/users/saved-routes/${SEED_ID}`, "DELETE", undefined],
    ] as const) {
      const response = await send(path, method, body);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: { code: "unauthorized", message: "Valid credentials required." } });
    }
  });

});

describe("mock saved-route CRUD", () => {
  it("keeps distinct creates, dedupes idempotent retries, updates by id, and survives a new handler set", async () => {
    server.use(...createMockHandlers());
    const initial = ListSavedRoutesResult.parse(await (await signed("/v1/users/saved-routes", "GET")).json());
    expect(initial.saved_routes).toHaveLength(3);
    expect((await signed("/v1/users/saved-routes", "POST", { title: "" })).status).toBe(400);

    const payload = { title: "新しい巡礼", point_ids: ["hida-station", "hida-suga"], status: "draft" };
    const fresh = SavedRoute.parse(await (await signed("/v1/users/saved-routes", "POST", payload, { "Idempotency-Key": "key-a" })).json());
    expect(fresh.saved_at).toBeNull();
    const retry = SavedRoute.parse(await (await signed("/v1/users/saved-routes", "POST", payload, { "Idempotency-Key": "key-a" })).json());
    expect(retry.id).toBe(fresh.id);
    const conflict = await signed("/v1/users/saved-routes", "POST", { ...payload, title: "別物" }, { "Idempotency-Key": "key-a" });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });

    const second = SavedRoute.parse(await (await signed("/v1/users/saved-routes", "POST", {
      title: "二本目", point_ids: ["tokyo-suga"], status: "saved",
    })).json());
    expect(second.id).not.toBe(fresh.id);
    expect(second.id).not.toBe(SEED_ID);
    expect(globalThis.sessionStorage.getItem(MOCK_SAVED_ROUTES_KEY)).toContain(fresh.id);

    const updated = SavedRoute.parse(await (await signed("/v1/users/saved-routes", "POST", {
      id: SEED_ID, title: "更新したルート", point_ids: ["hida-suga"], status: "saved",
    })).json());
    expect(updated.title).toBe("更新したルート");

    server.use(...createMockHandlers());
    const after = ListSavedRoutesResult.parse(await (await signed("/v1/users/saved-routes", "GET")).json());
    expect(after.saved_routes).toHaveLength(5);
    expect(after.saved_routes.some((route) => route.id === fresh.id)).toBe(true);
    expect(after.saved_routes.some((route) => route.id === second.id)).toBe(true);
    expect(after.saved_routes.find((route) => route.id === SEED_ID)?.title).toBe("更新したルート");
    const single = SavedRoute.parse(await (await signed(`/v1/users/saved-routes/${SEED_ID}`, "GET")).json());
    expect(single.title).toBe("更新したルート");
    expect((await signed("/v1/users/saved-routes/44444444-4444-4444-8444-444444444444", "GET")).status).toBe(404);
    expect((await signed(`/v1/users/saved-routes/${fresh.id}`, "DELETE")).status).toBe(200);
    expect((await signed(`/v1/users/saved-routes/${fresh.id}`, "DELETE")).status).toBe(404);
    expect((await signed("/v1/users/saved-routes", "POST", { id: "44444444-4444-4444-8444-444444444444", title: "なし", point_ids: [], status: "saved" })).status).toBe(404);
  });

  it("keeps a newly saved route visible when sessionStorage writes quota-fail", async () => {
    server.use(...createMockHandlers());
    await signed("/v1/users/saved-routes", "GET");
    const stale = globalThis.sessionStorage.getItem(MOCK_SAVED_ROUTES_KEY);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("quota", "QuotaExceededError"); });
    const fresh = SavedRoute.parse(await (await signed("/v1/users/saved-routes", "POST", {
      title: "quota 中の保存", point_ids: ["hida-station"], status: "saved",
    })).json());
    const after = ListSavedRoutesResult.parse(await (await signed("/v1/users/saved-routes", "GET")).json());
    expect(after.saved_routes.some((route) => route.id === fresh.id)).toBe(true);
    expect(globalThis.sessionStorage.getItem(MOCK_SAVED_ROUTES_KEY)).toBe(stale);
  });
});
