/**
 * The points read leaves a coordinate-less ingest parked and serves no raw rows.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { pointsByBangumiId } from "../src/adapters/inbound/http/work-points";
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

/** What the full-payload route answers: twelve points, and not one coordinate. */
const COORDLESS = Array.from({ length: 12 }, (_, index) => ({
  id: `p${String(index + 1)}`,
  name: `点${String(index + 1)}`,
  image: `/p${String(index + 1)}.jpg`,
  ep: index + 1,
  s: 60 * (index + 1),
}));

let pool: pg.Pool;
let query: CatalogPrisma;
let seams: PlaneSeams;
let errors: MockInstance;
let requested: string[] = [];

/** Bangumi answers; every other route is recorded, and answers the coordinate-less list. */
const countingFetch: FetchLike = (url) => {
  requested.push(url);
  if (!url.startsWith(EGRESS_HOST)) {
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(BANGUMI) });
  }
  return Promise.resolve({ ok: true, status: 200, headers: RELAYED, json: () => Promise.resolve(COORDLESS) });
};

/** Park the work the way the drain does: one ingest, answered without coordinates. */
async function parkWork(): Promise<void> {
  await catalogIngestBangumi(query, stubEgressSigningKey()).ingest(WORK, { fetchImpl: countingFetch });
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
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await parkWork();
  vi.stubGlobal("fetch", countingFetch);
  requested = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  errors.mockRestore();
});

afterAll(async () => {
  await seams.dispose();
});

databaseDescribe("reading a work parked behind a coordinate-less answer", () => {
  it("serves a sync in progress: none of the answer's points has a position to put on a map", async () => {
    const result = await pointsByBangumiId(query, WORK);

    expect(result).toMatchObject({ rows: [], partial: true });
  });

  it("asks the upstream nothing, however often the work is read", async () => {
    for (let read = 0; read < 3; read++) await pointsByBangumiId(query, WORK);

    expect(requested).toEqual([]);
  });

  it("leaves the park exactly as the drain recorded it", async () => {
    const parked = await jobRow();
    await pointsByBangumiId(query, WORK);

    expect(await jobRow()).toEqual(parked);
    expect(parked).toMatchObject({ status: "failed", error_code: "no_coordinates" });
  });
});
