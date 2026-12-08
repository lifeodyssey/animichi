/**
 * The daily run's coordinate-less alarm over the real schema: a whole batch
 * answered without one usable coordinate writes ONE line naming the source, not
 * one per work, and none at all while the hourly drain's own record of that
 * episode is still live. The run parks nothing: a parked row would make the
 * hourly drain fetch every work of the batch again a day later, spending the
 * upstream ceiling on a repeat of an answer that cannot have changed.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { ANITABI_EGRESS_BASE_URL } from "../src/ingest/anitabi-egress";
import { catalogDailyRun, type DailyRunInputs } from "../src/ingest/catalog-daily-run";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import type { AnitabiPoint } from "../src/ingest/sources";
import { dailyPolicy } from "../src/operational-config";
import { stubEgressSigningKey } from "./egress-stub";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";

/** The works one run ingests: every one of them comes back unusable. */
const WORKS = ["930001", "930002", "930003"];

/** The upstream's answer: three points, and not one coordinate. */
const COORDLESS: AnitabiPoint[] = [
  { id: "p1", name: "大吉山", image: "/p1.jpg", ep: 1, s: 60 },
  { id: "p2", name: "宇治橋", image: "/p2.jpg", ep: 1, s: 120 },
  { id: "p3", name: "平等院", image: "/p3.jpg", ep: 3, s: 240 },
];

const NO_COORDINATES_EVENT = "ingest.upstream_no_coordinates";

let pool: pg.Pool;
let query: CatalogPrisma;
let seams: PlaneSeams;
let errors: MockInstance;

/** Bangumi answers; the egress relays the coordinate-less list for any work. */
function answerUpstream(): void {
  stubFetch((url) => (
    url.startsWith(ANITABI_EGRESS_BASE_URL) ? relayedResponse(COORDLESS) : jsonResponse({ name: "work" })
  ));
}

/** The run's discovery inputs: three due works of one tier. */
function inputs(): DailyRunInputs {
  return {
    discovery: [{ source: "current_season", bangumiIds: [...WORKS] }],
    knownIds: new Set(),
    tiered: WORKS.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null })),
  };
}

/** Run the 06:00 job for the day `day` days after the fixture's own. */
async function runDay(day: number): Promise<void> {
  await catalogDailyRun(query, Date.UTC(2026, 11, 8) + day * 86_400_000, inputs(), dailyPolicy(), {
    egressSigningKey: stubEgressSigningKey(),
  });
}

/** The coordinate-less alarm lines the run wrote. */
function alarmLines(): Record<string, unknown>[] {
  return errors.mock.calls
    .map(([record]) => record as Record<string, unknown>)
    .filter((record) => record.event === NO_COORDINATES_EVENT);
}

/** How many singleflight rows the run left behind. */
async function jobRows(): Promise<number> {
  const { rows } = await pool.query<{ n: number }>("select count(*)::int as n from ingest_jobs");
  return rows[0]?.n ?? -1;
}

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
}, 120_000);

beforeEach(async () => {
  await truncateCatalogPool(pool);
  answerUpstream();
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await seams.dispose();
});

databaseDescribe("the daily run's coordinate-less alarm", () => {
  it("writes one line for a whole batch, and parks nothing", async () => {
    await runDay(0);

    expect(alarmLines()).toHaveLength(1);
    expect(alarmLines()[0]).toMatchObject({ upstream: "anitabi" });
    expect(await jobRows()).toBe(0);
  });

  it("stays silent while the hourly drain's record of the episode is still live", async () => {
    await catalogIngestBangumi(query, stubEgressSigningKey()).ingest("930999", {});
    errors.mockClear();

    await runDay(1);

    expect(alarmLines()).toEqual([]);
  });
});
