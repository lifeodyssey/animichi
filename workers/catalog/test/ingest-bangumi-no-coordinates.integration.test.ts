/**
 * A source that sends points and not one coordinate: the 2026-12-08 test
 * environment fetched 86 points, stored none, and the cron logged
 * `ingested=1`, so nothing was stored while the cron reported a success and
 * every reader request queued the same fetch again. Over the real drain and
 * real Postgres, such an answer parks the work failed for a day, its reason
 * names the points it was told about, the source raises one alarm line however
 * many works answer that way, and the points a work already published stay.
 *
 * The anitabi arm is the egress service relaying an upstream answer, marked the
 * way the service marks it; the answer carries every documented field (ep, id,
 * image, name, origin, originLink, originURL, s) and no `geo`.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi, type MockInstance } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { PENDING_DRAIN_BATCH_CAP, TTL_REFRESH_CRON } from "../src/cron-config";
import { ANITABI_EGRESS_BASE_URL } from "../src/ingest/anitabi-egress";
import { listDoneBangumiIds, listDrainableBangumiIds, listStaleBangumiIds } from "../src/ingest/cron-queries";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import { seedPendingJobs } from "./fixtures/job-claim";
import type { FetchLike } from "../src/ingest/sources";
import { createScheduledHandler, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { stubEgressSigningKey } from "./egress-stub";
import { databaseDescribe, openPlaneSeams, truncateCatalogPool, type PlaneSeams } from "./integration-db";

const WORK = "276";
const EGRESS_HOST = ANITABI_EGRESS_BASE_URL;
const RELAYED = { get: (name: string) => (name === "x-egress-response" ? "relayed-upstream" : null) };
const BANGUMI = { id: 276, name: "響け！ユーフォニアム" };

/** The upstream's answer: every field the API documents, and no `geo`. */
const COORDLESS = [
  { id: "p1", name: "大吉山", image: "/p1.jpg", ep: 1, s: 60, origin: "", originLink: "", originURL: "" },
  { id: "p2", name: "宇治橋", image: "/p2.jpg", ep: 1, s: 120, origin: "", originLink: "", originURL: "" },
  { id: "p3", name: "平等院", image: "/p3.jpg", ep: 3, s: 240, origin: "", originLink: "", originURL: "" },
];

/** The same upstream two releases earlier, when its points still carried `geo`. */
const WITH_GEO = [
  { id: "p1", name: "大吉山", geo: [34.8894, 135.8077], ep: 1, s: 60 },
  { id: "p2", name: "宇治橋", geo: [34.8932, 135.8073], ep: 1, s: 120 },
];

let pool: pg.Pool;
let query: CatalogPrisma;
let seams: PlaneSeams;
let errors: MockInstance;
let logs: MockInstance;

/** Bangumi answers normally; Anitabi answers `points` through the egress. */
function answering(points: readonly unknown[]): FetchLike {
  return (url) =>
    Promise.resolve(
      url.startsWith(EGRESS_HOST)
        ? { ok: true, status: 200, headers: RELAYED, json: () => Promise.resolve(points) }
        : { ok: true, status: 200, json: () => Promise.resolve(BANGUMI) },
    );
}

/** Distinct point ids per work, so each work's source answer is its own point set. */
function answeringFor(workId: string, points: readonly unknown[]): FetchLike {
  return answering(points.map((point) => {
    const record = point as Record<string, unknown>;
    return { ...record, id: `${workId}-${String(record.id)}` };
  }));
}

const dependencies: CronDependencies = {
  releaseMode: "normal",
  connectPrisma: () => Promise.resolve({ query, dispose: () => Promise.resolve() }),
  ingestBangumi: (catalogDb, id, upstream) =>
    catalogIngestBangumi(catalogDb, upstream.egressSigningKey).ingest(id, {
      fetchImpl: answeringFor(id, COORDLESS),
      signal: upstream.signal,
    }),
  listDoneBangumiIds,
  listDrainableBangumiIds,
  listStaleBangumiIds,
  runDailyIngest: () => Promise.resolve({ status: "complete", runId: "unused", createdAt: "unused" }),
  snapshotStore: () => null,
  publishRun: () => Promise.resolve({ status: "invalid", reason: "unused" }),
  gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
  importSource: () => null,
  runImport: () => Promise.resolve({ status: "invalid", reason: "unused" }),
};

async function parkWorks(count: number): Promise<void> {
  await seedPendingJobs(pool, Array.from({ length: count }, (_, index) => String(470000 + index)));
}

/** Run the hourly drain until it has looked at `count` works. */
async function drainEverything(count: number): Promise<void> {
  const pass = createScheduledHandler(dependencies);
  const env = {
    DATABASE_URL: "postgresql://suite-owned/test",
    ENVIRONMENT: "production",
    INGEST_SIGNING_KEY: stubEgressSigningKey(),
  };
  for (const _ of Array.from({ length: Math.ceil(count / PENDING_DRAIN_BATCH_CAP) }, (_, index) => index)) {
    await pass({ cron: TTL_REFRESH_CRON }, env);
  }
}

/** The cron's completion lines, as one searchable list. */
function cronLines(): string[] {
  return logs.mock.calls.map(([line]) => String(line));
}

/** The structured alarm records the default alarm wrote. */
function alarmRecords(): Record<string, unknown>[] {
  return errors.mock.calls
    .map(([first]) => first as unknown)
    .filter((first): first is Record<string, unknown> => typeof first === "object" && first !== null);
}

interface ParkedRow {
  stage: string | null;
  error: string | null;
  error_code: string | null;
  parked_hours: number;
}

/** Every coordinate-less park on record, oldest work first. */
async function parkedRows(): Promise<ParkedRow[]> {
  const { rows } = await pool.query<ParkedRow>(
    `select stage, error, error_code,
            round(extract(epoch from negative_cached_until - finished_at) / 3600)::int as parked_hours
       from ingest_jobs
      where status = 'failed' and error_code = 'no_coordinates'
      order by work_id`,
  );
  return rows;
}

/** The points this work currently serves. */
async function pointCount(workId: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    "select count(*)::int as count from points where bangumi_id = $1",
    [workId],
  );
  return rows[0]?.count ?? 0;
}

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
}, 120_000);

beforeEach(async () => {
  await truncateCatalogPool(pool);
  errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  logs = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  errors.mockRestore();
  logs.mockRestore();
});

afterAll(async () => {
  await seams.dispose();
});

databaseDescribe("a source answering with points and no coordinates", () => {
  it("parks the work failed for a day, and the reason names the points it sent", async () => {
    await parkWorks(1);

    await drainEverything(1);

    expect(cronLines()).toContain("ttl cron: attempted=1 ingested=0 skipped=0 failed=1");
    const [parked] = await parkedRows();
    expect(parked).toMatchObject({ stage: "fetch:anitabi", error_code: "no_coordinates", parked_hours: 24 });
    expect(parked?.error).toContain("3 points");
  });

  it("raises one alarm line for the source, however many works answer that way", async () => {
    await parkWorks(3);

    await drainEverything(3);

    expect(await parkedRows()).toHaveLength(3);
    const alarms = alarmRecords().filter((record) => record.event === "ingest.upstream_no_coordinates");
    expect(alarms).toHaveLength(1);
    expect(alarms[0]).toMatchObject({ upstream: "anitabi" });
  });

  it("keeps the points a work already published", async () => {
    const ingest = catalogIngestBangumi(query, stubEgressSigningKey());
    await expect(ingest.ingest(WORK, { fetchImpl: answering(WITH_GEO) })).resolves.toMatchObject({
      status: "ingested",
      pointCount: 2,
    });

    await expect(ingest.ingest(WORK, { fetchImpl: answering(COORDLESS) })).resolves.toMatchObject({ status: "failed" });

    expect(await pointCount(WORK)).toBe(2);
  });
});
