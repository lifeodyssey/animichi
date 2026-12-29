/**
 * The refusal alarm over the real drain and real Postgres (#1784): a source
 * refusing every request raises one alarm, however many jobs it refuses. The
 * upstream is a fetch double answering Anitabi with a 403. The same suite holds
 * the refusal episode and a coordinate-less one apart: they share the ledger's
 * mechanism but not its rows.
 */
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { PENDING_DRAIN_BATCH_CAP, TTL_REFRESH_CRON } from "../src/cron-config";
import { listDoneBangumiIds, listDrainableBangumiIds, listStaleBangumiIds } from "../src/ingest/cron-queries";
import { catalogIngestBangumi } from "../src/ingest/ingest-bangumi";
import { IngestErrorCode } from "../src/ingest/ingest-failure";
import { seedPendingJobs } from "./fixtures/job-claim";
import type { UpstreamReport } from "../src/ingest/upstream-alarm";
import type { FetchLike } from "../src/ingest/sources";
import { createScheduledHandler, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { ANITABI_EGRESS_BASE_URL } from "../src/ingest/anitabi-egress";
import { stubEgressSigningKey } from "./egress-stub";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";

/**
 * The anitabi arm here is the egress service relaying the upstream's own 403
 * (#1792): the answer comes back marked `relayed-upstream`, which is what keeps
 * it an UPSTREAM refusal — the alarm, the 24h park and the "talk to them"
 * guidance all belong to that world, not to our own service's refusals.
 */
const REFUSING_HOST = ANITABI_EGRESS_BASE_URL;

/** The relayed marker; a refusal of ours would instead carry `refused-here`. */
const RELAYED = { get: (name: string) => (name === "x-egress-response" ? "relayed-upstream" : null) };

let pool: pg.Pool;
let query: CatalogPrisma;
let seams: PlaneSeams;
let raised: UpstreamReport[] = [];
let refusedRequests = 0;
/** How the upstream answers this test's works; each case says what it is up against. */
let answer: FetchLike = refusing;

/** The work this suite refuses; every other work it answers without a coordinate. */
const REFUSED_WORK = "470000";

/** The subject route's answer. */
const SUBJECT = { id: 276, name: "響け！ユーフォニアム" };

/** The points of a coordinate-less answer: three, and not one coordinate. */
const COORDLESS = [
  { id: "p1", name: "大吉山", image: "/p1.jpg", ep: 1, s: 60 },
  { id: "p2", name: "宇治橋", image: "/p2.jpg", ep: 1, s: 120 },
  { id: "p3", name: "平等院", image: "/p3.jpg", ep: 3, s: 240 },
];

type Answer = Awaited<ReturnType<FetchLike>>;

/** A relayed 200 the egress hands back marked. */
function answered(body: unknown): Answer {
  return { ok: true, status: 200, headers: RELAYED, json: () => Promise.resolve(body) };
}

/** Bangumi answers; Anitabi answers every request with a bot-protection 403. */
function refusing(url: string): Promise<Answer> {
  if (!url.startsWith(REFUSING_HOST)) return Promise.resolve(answered(SUBJECT));
  refusedRequests += 1;
  return Promise.resolve({ ok: false, status: 403, headers: RELAYED, json: () => Promise.resolve(null) });
}

/** Refusing one work and answering another without a coordinate: both episodes live at once. */
function refusingOneAndCoordinateLess(url: string): Promise<Answer> {
  if (!url.startsWith(REFUSING_HOST)) return Promise.resolve(answered(SUBJECT));
  if (url.includes(`/anitabi/points/${REFUSED_WORK}`)) return refusing(url);
  return Promise.resolve(answered(COORDLESS));
}

const alarm = { upstreamAlarm: (report: UpstreamReport) => { raised.push(report); } };

const dependencies: CronDependencies = {
    releaseMode: "normal",
    connectPrisma: () => Promise.resolve({ query, dispose: () => Promise.resolve() }),
  ingestBangumi: (catalogDb, id, upstream) =>
    catalogIngestBangumi(catalogDb, upstream.egressSigningKey, alarm).ingest(id, { fetchImpl: answer, signal: upstream.signal }),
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

/** Run the production hourly pass after pass, as the hourly cron would, until nothing is drainable. */
async function drainEverything(count: number): Promise<void> {
  const passes = Math.ceil(count / PENDING_DRAIN_BATCH_CAP);
  const drain = createScheduledHandler(dependencies);
  for (let pass = 0; pass < passes; pass++) {
    await drain({ cron: TTL_REFRESH_CRON }, {
      DATABASE_URL: "postgresql://suite-owned/test",
      ENVIRONMENT: "production",
      INGEST_SIGNING_KEY: stubEgressSigningKey(),
    });
  }
}

async function refusedRows(): Promise<{ stage: string; error: string; parked_hours: number }[]> {
  const { rows } = await pool.query(
    "SELECT stage, error, ROUND(EXTRACT(EPOCH FROM negative_cached_until - finished_at) / 3600)::int AS parked_hours"
    + " FROM ingest_jobs WHERE status = 'failed' AND error_code = 'upstream_refused'",
  );
  return rows as { stage: string; error: string; parked_hours: number }[];
}

beforeAll(async () => { seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query; }, 120_000);

beforeEach(async () => {
  await truncateCatalogPool(pool);
  raised = [];
  refusedRequests = 0;
  answer = refusing;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => { vi.restoreAllMocks(); });

afterAll(async () => {
  await seams.dispose();
});

databaseDescribe("the refusal alarm on real Postgres (#1784)", () => {
  it("raises exactly one alarm for one refused job and parks the row as a refusal", async () => {
    await parkWorks(1);

    await drainEverything(1);

    expect(raised).toHaveLength(1);
    expect(raised[0]).toMatchObject({ upstream: "anitabi", workId: "470000" });
    const [row] = await refusedRows();
    expect(row).toMatchObject({ stage: "fetch:anitabi", parked_hours: 24 });
    expect(row?.error).toContain("retrying will not help");
  });

  it("keeps the two episodes apart: a live refusal does not silence a coordinate-less answer", async () => {
    answer = refusingOneAndCoordinateLess;
    await parkWorks(2);

    await drainEverything(2);

    const codes = raised.map((report) => report.code);
    expect(codes).toEqual([IngestErrorCode.UpstreamRefused, IngestErrorCode.NoCoordinates]);
  });

  it("raises one alarm, not a hundred, when a hundred jobs are refused the same way", async () => {
    await parkWorks(100);

    await drainEverything(100);

    expect(await refusedRows()).toHaveLength(100);
    expect(refusedRequests).toBe(100);
    expect(raised).toHaveLength(1);
  });
});
