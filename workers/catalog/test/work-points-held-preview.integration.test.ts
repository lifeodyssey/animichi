/**
 * The preview an uncovered work gets: what its last answer already holds, and
 * the upstream only when nothing is on record.
 *
 * The 06:00 run writes the raw answer and leaves no park behind, so a work it
 * fetched without a usable coordinate has nothing published and no resting
 * record. Asked for points, the read would otherwise fetch a `/lite` preview
 * per request — a hundred readers spend the hourly ceiling the full fetches
 * share. What the run already stored answers instead. A work nobody has
 * fetched yet has nothing on record, and still gets the upstream's fast
 * preview.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import { pointsByBangumiId, workPointsDb } from "../src/adapters/inbound/work-points";
import { Budget } from "../src/ingest/budgets";
import type { CatalogPrisma } from "../src/db/prisma";
import { ANITABI_EGRESS_BASE_URL } from "../src/ingest/anitabi-egress";
import { ingestRunWork } from "../src/ingest/run-ingest";
import type { FetchLike } from "../src/ingest/sources";
import { stubEgressSigningKey } from "./egress-stub";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";

const WORK = "276";
const SUBJECT = { id: 276, name: "響け！ユーフォニアム" };
const RUN_ID = "daily-held-preview";

/** What the run's full-payload route answers: twelve points, and not one coordinate. */
const COORDLESS = Array.from({ length: 12 }, (_, index) => ({
  id: `p${String(index + 1)}`,
  name: `点${String(index + 1)}`,
  image: `/p${String(index + 1)}.jpg`,
  ep: index + 1,
  s: 60 * (index + 1),
}));

/** The ten the read path serves out of that answer, in its order. */
const HELD = COORDLESS.slice(0, 10).map((point) => point.id);

/** What the upstream's fast preview answers for a work nothing has fetched. */
const LITE = Array.from({ length: 10 }, (_, index) => ({
  id: `lite${String(index + 1)}`,
  name: `预览点${String(index + 1)}`,
  image: `/lite${String(index + 1)}.jpg`,
  geo: [34.85 + index / 1000, 135.8 + index / 1000],
}));

let pool: pg.Pool;
let query: CatalogPrisma;
let seams: PlaneSeams;
let errors: MockInstance;
let requested: string[] = [];

const POINTS_URL = `${ANITABI_EGRESS_BASE_URL}/anitabi/points/${WORK}`;
const LITE_URL = `${ANITABI_EGRESS_BASE_URL}/anitabi/lite/${WORK}`;

/** The upstream as the read path meets it: the subject, the full payload `points` answers, and the first-ten preview. */
function upstreamAnswering(points: Awaited<ReturnType<FetchLike>>): FetchLike {
  return (url) => {
    requested.push(url);
    if (url.includes("/v0/subjects/")) return Promise.resolve(answered(SUBJECT));
    if (url === LITE_URL) return Promise.resolve(answered(liteBody(), relayedHeader()));
    return Promise.resolve(points);
  };
}

function answered(body: unknown, headers?: { get(name: string): string | null }) {
  return { ok: true, status: 200, headers, json: () => Promise.resolve(body) };
}

/** Records every URL the read path asks for; the full payload it answers has not one coordinate. */
const heldFetch = upstreamAnswering(answered(COORDLESS, relayedHeader()));

/** Records every URL the read path asks for; the egress refuses the full payload on its ceiling. */
const refusedFetch = upstreamAnswering({
  ok: false, status: 429, json: () => Promise.resolve(null),
  headers: { get: (name) => ({ "x-egress-response": "refused-here", "x-egress-refusal": "ceiling" })[name] ?? null },
});

function relayedHeader(): { get(name: string): string | null } {
  return { get: (name) => (name === "x-egress-response" ? "relayed-upstream" : null) };
}

function liteBody(): { litePoints: unknown[]; pointsLength: number } {
  return { litePoints: LITE, pointsLength: LITE.length * 8 };
}

/** The 06:00 run's own fetch: the full payload for the work, the subject for Bangumi. */
function dailyRunFetch(url: string): Response {
  return url.startsWith(ANITABI_EGRESS_BASE_URL) ? relayedResponse(COORDLESS) : jsonResponse(SUBJECT);
}

/** Fetch the work the way the scheduled run does: raw answer written, nothing parked. */
async function runDay(): Promise<void> {
  stubFetch(dailyRunFetch);
  await ingestRunWork(query, WORK, RUN_ID, new Budget({ workLimit: 1, requestLimit: 4 }), {
    egressSigningKey: stubEgressSigningKey(),
  });
}

/** The work's singleflight row, as the read left it. */
async function jobStatus(): Promise<string | undefined> {
  const { rows } = await pool.query<{ status: string }>(
    "select status from ingest_jobs where work_id = $1", [WORK],
  );
  return rows[0]?.status;
}

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
}, 120_000);

beforeEach(async () => {
  await truncateCatalogPool(pool);
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  requested = [];
});

afterEach(() => {
  errors.mockRestore();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  await seams.dispose();
});

/** The anitabi requests among everything a read asked for: the egress is where the ceiling counts them. */
const anitabiRequests = () => requested.filter((url) => url.startsWith(ANITABI_EGRESS_BASE_URL));

databaseDescribe("reading a work whose raw answer is already on record", () => {
  it("serves the first ten points the run stored, and asks the upstream for the work once however often it is read", async () => {
    await runDay();
    requested = [];
    const port = workPointsDb(query, stubEgressSigningKey());

    for (let read = 0; read < 3; read++) await pointsByBangumiId(port, WORK, { fetchImpl: heldFetch });

    expect(anitabiRequests()).toEqual([POINTS_URL]);
  });

  it("serves those ten points, and leaves the work parked for the drain", async () => {
    await runDay();
    const port = workPointsDb(query, stubEgressSigningKey());

    const result = await pointsByBangumiId(port, WORK, { fetchImpl: heldFetch });

    expect(result.partial).toBe(true);
    expect(result.rows.map((row) => row.id)).toEqual(HELD);
    expect(await jobStatus()).toBe("failed");
  });

  it("asks the upstream for a preview only when the whole work could not be fetched and nothing is on record", async () => {
    const port = workPointsDb(query, stubEgressSigningKey());

    const result = await pointsByBangumiId(port, WORK, { fetchImpl: refusedFetch });

    expect(anitabiRequests()).toEqual([POINTS_URL, LITE_URL]);
    expect(result.rows.map((row) => row.id)).toEqual(LITE.map((point) => point.id));
  });
});
