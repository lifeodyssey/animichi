import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import pg from "pg";
import { databaseDescribe, directPoolConfig, planeDatabaseUrl, truncateCatalogPool } from "./integration-db";
import { call, getPublic, type OverviewBody, type RouteBody } from "./catalog-integration-client";
import { seed } from "./fixtures/integration-suite-seed";

// The Node integration pool has no workerd runtime; stub the runtime module so
// `src/index.ts` (which now exports the `IngestEntrypoint` named entrypoint)
// loads in plain Node.
vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;

    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

/**
 * End-to-end proof for the wired Catalog service (Wave 2 capstone).
 *
 * Boots the REAL Hono `app` (from src/index.ts) against the suite database on
 * the hermetic Docker arm, with `DATABASE_URL` set to it.
 * Each call goes through the
 * full wire: HTTP POST -> OpenAPIHandler -> router (context.db) -> adapters/inbound/http/* handler
 * -> plan -> PostGIS query -> response. This is the integration that the
 * Worker-runtime test cannot do (workerd has no TCP sockets).
 *
 * The wire is PLAIN JSON / OpenAPI — exactly what packages/contract/openapi.json
 * speaks (the retired Python `backend/clients/catalog_client.py` spoke the same
 * wire; today's consumers are the edge's TS agent tier and apps/web): the request body IS
 * the raw input object (`{lat,lng,radius_m}` / `{point_ids}`) and the response IS
 * the raw output (top-level `{rows}` / `Itinerary`), NOT the RPCHandler `{json: ...}` envelope. This proves
 * real contract conformance: it would FAIL against the old RPCHandler.
 *
 * Schema comes from the committed Prisma chain, cloned into the suite database.
 */

let pool: pg.Pool;

beforeAll(async () => {
  pool = new pg.Pool(directPoolConfig(planeDatabaseUrl()));
  await truncateCatalogPool(pool);
  await seed(pool);
}, 120_000);

afterEach(() => {
  // `restoreAllMocks` does NOT undo `stubGlobal` — without `unstubAllGlobals` a
  // fetch stub leaks into every later test in the file. Both are needed.
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await pool.end();
});

/**
 * The nearby assertions drive the REAL endpoint: since #1628 the geo read runs
 * through the Prisma adapter (`src/adapters/outbound/nearby-points.ts`) and the
 * per-request Prisma runtime the Hono middleware acquires, so the assertion
 * intent is kept and the statement under it is the one the Worker issues — not a
 * mirror written here. The Prisma-plane specifics (metric, plan, runtime
 * lifetime) are `nearby-metric.integration.test.ts` and
 * `nearby-runtime.integration.test.ts`.
 */
interface NearbyRow {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  distance_m: number;
}

async function nearbyRows(lat: number, lng: number, radiusM: number): Promise<NearbyRow[]> {
  const out = await call<{ rows: NearbyRow[] }>("nearby", { lat, lng, radius_m: radiusM });
  return out.rows;
}

async function assertNearbyHit(): Promise<void> {
  const rows = await nearbyRows(36.1019, 139.6586, 1000);
  expect(rows.map((r) => r.id)).toEqual(["washinomiya", "washinomiya-torii"]);
  const [nearest, farther] = rows;
  expect(nearest?.distance_m).toBeGreaterThanOrEqual(0);
  expect(farther?.distance_m).toBeGreaterThan(nearest?.distance_m ?? Number.NaN);
}

async function assertNearbyMiss(): Promise<void> {
  const rows = await nearbyRows(35.0, 135.0, 1000);
  expect(rows).toHaveLength(0);
}

async function assertRoute(): Promise<void> {
  const out = await routeOut();
  expect(out.point_count).toBeGreaterThan(0);
  expect(out.ordered_points.length).toBe(out.point_count);
  expect(out.timed_itinerary.stops.length).toBeGreaterThan(0);
  expect(out.timed_itinerary.total_minutes).toBeGreaterThan(0);
}

async function routeOut(): Promise<RouteBody> {
  return call<RouteBody>("itinerary", { point_ids: ["washinomiya", "washinomiya-torii"] });
}

async function assertOverviewHit(): Promise<void> {
  const res = await getPublic("anime-overview/3302");
  expect(res.headers.get("Cache-Control")).toContain("s-maxage");
  const body = await res.json<OverviewBody>();
  expect(body.points_length).toBe(3);
  expect(body.circles.map((c) => [c.region, c.count])).toEqual([["Kamakura", 2], ["Hakone", 1]]);
  expect(body.scenes[0]).toMatchObject({ id: "ov-kama-1", shot_count: 2, city: "Kamakura" });
  expect(body.sample_itineraries[0]).toEqual({ region: "Kamakura", point_ids: ["ov-kama-1", "ov-kama-2"] });
}

async function assertOverviewEmpty(): Promise<void> {
  const res = await getPublic("anime-overview/999998");
  expect(await res.json()).toEqual(emptyOverviewBody());
}

function emptyOverviewBody() {
  /* The seeded work's own title rides the overview since FE-T4 r2 (B5) —
   * the identity read answers for every existing work, empty or not. */
  return { bangumi_id: "999998", points_length: 0, circles: [], scenes: [], sample_itineraries: [], points: [], title: "Empty Overview Work" };
}

async function assertOverview404(): Promise<void> {
  const res = await getPublic("anime-overview/999999", 404);
  expect(await res.json()).toMatchObject({ code: "WORK_NOT_FOUND", status: 404 });
}

databaseDescribe("Catalog public animeOverview (anonymous GET, cache-tagged)", () => {
  it("returns bubble aggregation + 名場面 ranking + sample routes for a known work", assertOverviewHit);
  it("returns an empty-but-valid overview for a known zero-spot work", assertOverviewEmpty);
  it("returns a typed 404 for an unknown work", assertOverview404);
});

databaseDescribe("Catalog API end-to-end (Hono app + OpenAPIHandler + PostGIS plans)", () => {
  it("nearby returns points within the radius, nearest first with distance_m", assertNearbyHit);
  it("nearby excludes points outside the radius", assertNearbyMiss);
  it("planItinerary returns a timed itinerary over the selected points (top-level Itinerary)", assertRoute);
});
