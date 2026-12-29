/**
 * The shared fixture of the `catalog_settlement` daily integration suites: the
 * production cron pass wiring over disposable Postgres, the seeded daily
 * catalog with its upstream answers, and the settlement-line extraction the
 * suites assert on. Not a test file — both settlement-daily suites import it.
 */
import pg from "pg";
import { expect, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import { createScheduledHandler, ingestOnPass, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { listDoneBangumiIds, listDrainableBangumiIds, listStaleBangumiIds } from "../src/ingest/cron-queries";
import { runDailyJob, SNAPSHOT_KEEP } from "../src/scheduled/cron-jobs";
import { publishSnapshot } from "../src/publish/snapshot";
import { gcSnapshots } from "../src/publish/snapshot-gc";
import { DAILY_DISCOVER_CRON } from "../src/cron-config";
import {
  openPlaneSeams, planeDatabaseUrl, truncateCatalogPool, type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { catalogDailyRun } from "../src/ingest/catalog-daily-run";
import { buildDailyInventory } from "../src/ingest/daily-discovery";
import { dailyPolicy } from "../src/operational-config";
import { stubEgressSigningKey } from "./egress-stub";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
  },
}));

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

/** Open the plane's seams and expose them to this fixture's helpers; the suite owns the matching dispose. */
export async function openSettlementPlane(): Promise<() => Promise<void>> {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  return () => seams.dispose();
}

/** The plane's SQL pool, for the seeds and assertions the fixture's helpers do not own. */
export function settlementPool(): pg.Pool {
  return pool;
}

/** The plane's catalog query seam, for direct pipeline calls (the import mirror). */
export function settlementQuery(): CatalogPrisma {
  return query;
}

/**
 * The fixed UTC day every daily settlement run keys on — noon UTC, far from
 * either midnight edge, so consecutive passes of one test can never straddle
 * the day boundary no matter when the suite runs. The seed timestamps read
 * relative to THIS epoch, never the wall clock, so the tiering arithmetic is
 * identical on every machine.
 */
export const SETTLEMENT_DAY_MS = Date.UTC(2026, 11, 29, 12, 0);

/** The daily ingest pinned to the fixture day: the same production composition, one explicit epoch. */
async function runPinnedDaily(q: CatalogPrisma, upstream: Parameters<CronDependencies["runDailyIngest"]>[1]): Promise<Awaited<ReturnType<typeof runDailyJob>>> {
  const inventory = await buildDailyInventory(q);
  return catalogDailyRun(q, SETTLEMENT_DAY_MS, inventory, dailyPolicy(), upstream);
}

/** Reset the catalog tables between examples. */
export async function truncateSettlementPlane(): Promise<void> {
  await truncateCatalogPool(pool);
}

export interface Settlement {
  kind: string; runId: string; utcDay: string; due: number; attempted: number;
  committedWorks: number; points: number; provenance: number; failures: number;
  snapshotWorks: number | null; snapshotPoints: number | null; snapshotProvenance: number | null;
  scanned: boolean; activated: boolean; imported: boolean;
  snapshotId: string | null; sourceRunId: string | null; batch: string | null;
}

export function settlements(lines: readonly string[]): Settlement[] {
  return lines.map((line) => JSON.parse(line) as { event: string })
    .filter((record) => record.event === "catalog_settlement") as unknown as Settlement[];
}

/** The one settlement the pass emitted; the assertion fails when it emitted none or several. */
export function onlySettlement(lines: readonly string[]): Settlement {
  const found = settlements(lines);
  expect(found).toHaveLength(1);
  const [settlement] = found;
  if (settlement === undefined) throw new Error("unreachable: the length was pinned");
  return settlement;
}

/** The production wiring of the daily pass, with only the seams the suite must own replaced. */
export function productionDeps(store: ReturnType<typeof inMemoryObjectStore> | null, sink: (line: string) => void): CronDependencies {
  return {
    releaseMode: "normal",
    connectPrisma: () => Promise.resolve({ query, dispose: () => Promise.resolve() }),
    ingestBangumi: ingestOnPass,
    listDoneBangumiIds,
    listDrainableBangumiIds,
    listStaleBangumiIds,
    runDailyIngest: runPinnedDaily,
    snapshotStore: () => store === null ? null : store.store,
    publishRun: (q, s, sourceRunId, createdAt) => publishSnapshot({ query: q, store: s }, { sourceRunId, createdAt }),
    gcSnapshots: (s) => gcSnapshots(s, SNAPSHOT_KEEP),
    importSource: () => null,
    runImport: () => Promise.resolve({ status: "invalid", reason: "unused" }),
    settlementSink: sink,
  };
}

/** Run the production daily discover cron over the suite database. */
export async function runDaily(store: ReturnType<typeof inMemoryObjectStore> | null, sink: (line: string) => void, scheduledTime?: number): Promise<void> {
  const event: { cron: string; scheduledTime?: number } = { cron: DAILY_DISCOVER_CRON };
  if (scheduledTime !== undefined) event.scheduledTime = scheduledTime;
  await createScheduledHandler(productionDeps(store, sink))(
    event,
    { DATABASE_URL: planeDatabaseUrl(), ENVIRONMENT: "production", INGEST_SIGNING_KEY: stubEgressSigningKey() },
  );
}

/**
 * Run the daily pass twice in one day with the FIRST publish attempt
 * suppressed: `publishRun` answers `invalid` exactly once, then the real
 * publish runs. The retry therefore reuses the complete run row and must
 * activate fresh — the `publishedFresh` settlement path's integration proof.
 * Returns the first pass's lines and the retry pass's lines separately.
 */
export async function runDailyWithFirstPublishSuppressed(
  store: ReturnType<typeof inMemoryObjectStore> | null,
  firstSink: (line: string) => void,
  retrySink: (line: string) => void,
): Promise<void> {
  let attempts = 0;
  const wire = (sink: (line: string) => void): CronDependencies => ({
    ...productionDeps(store, sink),
    publishRun: (q, s, sourceRunId, createdAt) => {
      attempts += 1;
      if (attempts === 1) return Promise.resolve({ status: "invalid", reason: "suppressed first attempt" });
      return publishSnapshot({ query: q, store: s }, { sourceRunId, createdAt });
    },
  });
  await createScheduledHandler(wire(firstSink))(
    { cron: DAILY_DISCOVER_CRON },
    { DATABASE_URL: planeDatabaseUrl(), ENVIRONMENT: "production", INGEST_SIGNING_KEY: stubEgressSigningKey() },
  );
  await createScheduledHandler(wire(retrySink))(
    { cron: DAILY_DISCOVER_CRON },
    { DATABASE_URL: planeDatabaseUrl(), ENVIRONMENT: "production", INGEST_SIGNING_KEY: stubEgressSigningKey() },
  );
}

/** Seed known works with raw history so the daily inventory tiers them due; the upstream answers every fetch. */
export async function seedDailyCatalog(ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    await pool.query("INSERT INTO bangumi (id, title) VALUES ($1, $2)", [id, "work " + id]);
    await pool.query(
      "INSERT INTO raw_anitabi (work_id, payload, fetched_at) VALUES ($1, '[]'::jsonb, $2::timestamptz)",
      [id, new Date(SETTLEMENT_DAY_MS - 2 * 24 * 60 * 60 * 1000).toISOString()],
    );
  }
  const spread = new Map<string, number>();
  stubFetch((url) => {
    if (url.includes("/calendar")) return jsonResponse([]);
    if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Work", eps: 12 });
    if (url.includes("/anitabi/points/")) {
      const id = url.split("/anitabi/points/")[1] ?? "";
      if (!spread.has(id)) spread.set(id, spread.size);
      const offset = (spread.get(id) ?? 0) / 100;
      return relayedResponse([{ id: "pt-" + id, name: "gate", lat: 36.1 + offset, lng: 139.6 + offset, ep: 1, s: 30 }]);
    }
    throw new Error(`unexpected upstream url: ${url}`);
  });
}

/** The settlement's counts against the database's own: points and works scoped to the run's catalog, provenance whole. */
export async function assertCountsMatchDatabase(settlement: Settlement, ids: readonly string[]): Promise<void> {
  const { rows: points } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM points WHERE bangumi_id = ANY($1)", [ids]);
  expect(settlement.points).toBe(Number(points[0]?.n));
  expect(settlement.points).toBeGreaterThan(0);
  const { rows: works } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM bangumi WHERE id = ANY($1)", [ids]);
  expect(settlement.committedWorks).toBe(Number(works[0]?.n));
  const { rows: provenance } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM catalog_provenance");
  expect(settlement.provenance).toBe(Number(provenance[0]?.n));
  expect(settlement.provenance).toBeGreaterThan(0);
}
