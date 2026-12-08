/**
 * @vitest-environment jsdom
 */
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "../../msw/node";
import { plannedItineraryFixture, ROUTE_PLANNING_URL } from "../../msw/fixtures";

const { authHeaders } = vi.hoisted(() => ({ authHeaders: vi.fn() }));
vi.mock("../../../src/lib/auth/auth-session", () => ({ authHeaders }));

import { routePlanning } from "../../../src/api/orpc";

afterEach(() => {
  authHeaders.mockReset();
});

interface Seen { authorization: string | null; body: unknown }

function recordRequests(seen: Seen[]): void {
  server.use(
    http.post(ROUTE_PLANNING_URL, async ({ request }) => {
      seen.push({ authorization: request.headers.get("authorization"), body: await request.json() });
      return HttpResponse.json(plannedItineraryFixture);
    }),
  );
}

/**
 * `routePlanning()` is the transport to the gateway's signed-in itinerary door:
 * it posts to `/v1/itinerary` (not the catalog's private path) and carries the
 * session's bearer token like `users()` does.
 */
describe("routePlanning() transport", () => {
  it("posts the plan to /v1/itinerary with the signed-in Bearer token", async () => {
    authHeaders.mockResolvedValue({ Authorization: "Bearer jwt-plan" });
    const seen: Seen[] = [];
    recordRequests(seen);
    await routePlanning().planItinerary.call({ point_ids: ["p1", "p2"] });
    expect(seen).toEqual([{ authorization: "Bearer jwt-plan", body: { point_ids: ["p1", "p2"] } }]);
  });

  it("sends no Authorization header when signed out", async () => {
    authHeaders.mockResolvedValue({});
    const seen: Seen[] = [];
    recordRequests(seen);
    await routePlanning().planItinerary.call({ point_ids: ["p1"] });
    expect(seen.map((request) => request.authorization)).toEqual([null]);
  });
});
