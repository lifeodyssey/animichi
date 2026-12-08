/**
 * The read path for a work resting behind a coordinate-less park: it still
 * serves the work's first points from the L1 preview, and it never asks the
 * upstream for the whole payload — that request could only come back the same
 * way, and the park says not to spend it. The work stays parked: reading it
 * claims nothing and writes nothing.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { pointsByBangumiId, workPointsDb } from "../src/adapters/inbound/work-points";
import type { CatalogPrisma } from "../src/db/prisma";
import { ANITABI_EGRESS_BASE_URL } from "../src/ingest/anitabi-egress";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import type { FetchLike } from "../src/ingest/sources";
import { stubEgressSigningKey } from "./egress-stub";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";

const WORK = "276";
const EGRESS_HOST = ANITABI_EGRESS_BASE_URL;
const RELAYED = { get: (name: string) => (name === "x-egress-response" ? "relayed-upstream" : null) };
const BANGUMI = { id: 276, name: "響け！ユーフォニアム" };

/** What the full-payload route answers: points, and not one coordinate. */
const COORDLESS = [
  { id: "p1", name: "大吉山", ep: 1, s: 60 },
  { id: "p2", name: "宇治橋", ep: 1, s: 120 },
  { id: "p3", name: "平等院", ep: 3, s: 240 },
];

/** The L1 preview: the first ten points, with their coordinates. */
const LITE_POINTS = Array.from({ length: 10 }, (_, index) => ({
  id: `p${String(index + 1)}`,
  name: `spot ${String(index + 1)}`,
  image: `/p${String(index + 1)}.jpg`,
  ep: index + 1,
  s: 60 * (index + 1),
  geo: [34.85 + index / 1000, 135.8 + index / 1000],
}));

let pool: pg.Pool;
let query: CatalogPrisma;
let seams: PlaneSeams;
let errors: MockInstance;
let fullPayloadRequests = 0;

/** Bangumi answers; the lite route answers the preview; the full route is counted and answered coordless. */
const readFetch: FetchLike = (url) => {
  if (!url.startsWith(EGRESS_HOST)) {
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(BANGUMI) });
  }
  if (url.includes("/anitabi/lite/")) {
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: RELAYED,
      json: () => Promise.resolve({ litePoints: LITE_POINTS, pointsLength: 86 }),
    });
  }
  fullPayloadRequests += 1;
  return Promise.resolve({ ok: true, status: 200, headers: RELAYED, json: () => Promise.resolve(COORDLESS) });
};

/** Park the work the way the drain does: one ingest, answered without coordinates. */
async function parkWork(): Promise<void> {
  await catalogIngestBangumi(query, stubEgressSigningKey()).ingest(WORK, { fetchImpl: readFetch });
}

interface JobRow {
  status: string;
  error_code: string | null;
  negative_cached_until: Date | null;
}

/** The work's singleflight row, as the store has it. */
async function jobRow(): Promise<JobRow | undefined> {
  const { rows } = await pool.query<JobRow>(
    "select status, error_code, negative_cached_until from ingest_jobs where work_id = $1",
    [WORK],
  );
  return rows[0];
}

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
}, 120_000);

beforeEach(async () => {
  await truncateCatalogPool(pool);
  fullPayloadRequests = 0;
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await parkWork();
  fullPayloadRequests = 0;
});

afterEach(() => {
  errors.mockRestore();
});

afterAll(async () => {
  await seams.dispose();
});

databaseDescribe("reading a work parked behind a coordinate-less answer", () => {
  it("serves its first ten points from the preview", async () => {
    const port = workPointsDb(query, stubEgressSigningKey());

    const result = await pointsByBangumiId(port, WORK, { fetchImpl: readFetch });

    expect(result.partial).toBe(true);
    expect(result.rows.map((row) => row.id)).toEqual(LITE_POINTS.map((point) => point.id));
  });

  it("never asks the upstream for the whole payload", async () => {
    const port = workPointsDb(query, stubEgressSigningKey());

    await pointsByBangumiId(port, WORK, { fetchImpl: readFetch });

    expect(fullPayloadRequests).toBe(0);
  });

  it("leaves the park exactly as the drain recorded it", async () => {
    const parked = await jobRow();
    const port = workPointsDb(query, stubEgressSigningKey());

    await pointsByBangumiId(port, WORK, { fetchImpl: readFetch });

    expect(await jobRow()).toEqual(parked);
    expect(parked).toMatchObject({ status: "failed", error_code: "no_coordinates" });
  });
});
