/**
 * Per-environment schedule guard (issue #1016, AC1) — unit test.
 *
 * Proves production alone runs upstream ingest, staging owns daily import,
 * only production may drain pending work, and handlers fail closed on a wrong-
 * routed cron (a staging env receiving an ingest event no-ops; any env
 * receiving the import cron without an import source no-ops). Also pins the
 * operational defaults from the spec (§314) in the operational-config module.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DAILY_DISCOVER_CRON,
  DAILY_IMPORT_CRON,
  DAILY_WORK_CAP,
  PENDING_DRAIN_BATCH_CAP,
  PENDING_DRAIN_CRON,
  SEED_CRON,
  TTL_BATCH_CAP,
  TTL_REFRESH_CRON,
} from "../src/cron-config";
import { cronKind, guardCron } from "../src/import/schedule";
import { createScheduledHandler, type CronDependencies } from "../src/scheduled/ingest-schedule";
import {
  PRODUCTION_STALE_SECONDS,
  STAGING_STALE_SECONDS,
  allowsImportCron,
  allowsIngestCron,
  allowsPendingDrainCron,
  dailyPolicy,
  hourlyIngestBudget,
  runtimeEnvironment,
} from "../src/operational-config";
import { snapshotSourceFor } from "../src/import/snapshot-source";
import { makeSnapshotBucket } from "./fakes/snapshot-bucket";
import { fakeSnapshotSource } from "./fakes/fake-snapshot-source";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";

/**
 * The cron's Prisma seam. Every dependency in these cases is injected, so this
 * seam is never reached — building it unreachable is what proves the wiring used
 * the injected one rather than dialing out.
 */
const query = unreachableCatalogPrisma();

const PROD = { DATABASE_URL: "postgresql://u:p@host/db", ENVIRONMENT: "production" };
const STAGING = { DATABASE_URL: "postgresql://u:p@host/staging", ENVIRONMENT: "staging" };

function deps(overrides: Partial<CronDependencies> = {}): CronDependencies {
  return {
    connectPrisma: vi.fn<CronDependencies["connectPrisma"]>().mockResolvedValue({ query, dispose: () => Promise.resolve() }),
    ingestBangumi: vi.fn<CronDependencies["ingestBangumi"]>().mockResolvedValue({ status: "ingested", pointCount: 4 }),
    listDoneBangumiIds: () => Promise.resolve(new Set()),
    listDrainableBangumiIds: vi.fn<CronDependencies["listDrainableBangumiIds"]>().mockResolvedValue([]),
    listStaleBangumiIds: () => Promise.resolve([]),
    runDailyIngest: () => Promise.resolve({ status: "complete", runId: "daily-2026-08-14", createdAt: "t" }),
    snapshotStore: () => null,
    publishRun: () => Promise.resolve({ status: "invalid", reason: "unused" }),
    gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
    importSource: snapshotSourceFor,
    runImport: vi.fn<CronDependencies["runImport"]>().mockResolvedValue({ status: "imported", snapshotId: "snap-daily-1" }),
    settlementSink: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("cron classification (AC1)", () => {
  it("classifies the cron strings", () => {
    expect(cronKind(SEED_CRON)).toBe("seed");
    expect(cronKind(TTL_REFRESH_CRON)).toBe("ttl");
    expect(cronKind(PENDING_DRAIN_CRON)).toBe("pendingDrain");
    expect(cronKind(DAILY_DISCOVER_CRON)).toBe("dailyDiscover");
    expect(cronKind(DAILY_IMPORT_CRON)).toBe("dailyImport");
  });

  it("classifies an unknown cron as unknown", () => {
    expect(cronKind("0 0 * * *")).toBe("unknown");
  });
});

describe("environment guard (AC1)", () => {
  it("allows ingest crons only in production", () => {
    expect(allowsIngestCron("production")).toBe(true);
    expect(allowsIngestCron("staging")).toBe(false);
    expect(allowsIngestCron("development")).toBe(false);
    expect(guardCron(cronKind(SEED_CRON), "staging").denied).toBe(true);
    expect(guardCron(cronKind(DAILY_DISCOVER_CRON), "production").denied).toBe(false);
  });

  it("denies an unknown cron in any environment (fail-closed)", () => {
    expect(guardCron("unknown", "production").denied).toBe(true);
    expect(guardCron("unknown", "staging").denied).toBe(true);
    expect(guardCron("unknown", "development").denied).toBe(true);
  });

  it("allows the import cron only in staging", () => {
    expect(allowsImportCron("staging")).toBe(true);
    expect(allowsImportCron("production")).toBe(false);
    expect(guardCron(cronKind(DAILY_IMPORT_CRON), "production").denied).toBe(true);
    expect(guardCron(cronKind(DAILY_IMPORT_CRON), "development").denied).toBe(true);
    expect(guardCron(cronKind(DAILY_IMPORT_CRON), "staging").denied).toBe(false);
  });

  it("allows pending work only in production", () => {
    expect(allowsPendingDrainCron("staging")).toBe(false);
    expect(allowsPendingDrainCron("production")).toBe(true);
    expect(allowsPendingDrainCron("development")).toBe(false);
    expect(guardCron(cronKind(PENDING_DRAIN_CRON), "development").denied).toBe(true);
  });
});

describe("runtimeEnvironment (operational config)", () => {
  it("fails closed to development on malformed/absent values", () => {
    expect(runtimeEnvironment("production")).toBe("production");
    expect(runtimeEnvironment("staging")).toBe("staging");
    expect(runtimeEnvironment(undefined)).toBe("development");
    expect(runtimeEnvironment("prod")).toBe("development");
    expect(runtimeEnvironment("")).toBe("development");
  });
});

describe("operational defaults (§314)", () => {
  it("pins production stale at 36h and staging stale at 48h in operational-config", () => {
    expect(PRODUCTION_STALE_SECONDS).toBe(36 * 60 * 60);
    expect(STAGING_STALE_SECONDS).toBe(48 * 60 * 60);
  });

  it("bounds the hourly pass and the daily run by works and upstream requests alone", () => {
    const hourlyWorks = PENDING_DRAIN_BATCH_CAP + TTL_BATCH_CAP;
    expect(hourlyIngestBudget()).toEqual({ workLimit: hourlyWorks, requestLimit: hourlyWorks * 2 });
    expect(dailyPolicy().budget).toEqual({ workLimit: DAILY_WORK_CAP, requestLimit: 400 });
  });
});

describe("scheduled handler per-environment dispatch (AC1)", () => {
  it("no-ops an ingest cron that reaches a staging environment (fail-closed)", async () => {
    const handle = deps();
    const ingest = vi.mocked(handle.ingestBangumi);
    await createScheduledHandler(handle)({ cron: SEED_CRON }, STAGING);
    expect(ingest).not.toHaveBeenCalled();
  });

  it("runs the seed cron in normal production mode", async () => {
    const handle = deps({ releaseMode: "normal" });
    await createScheduledHandler(handle)({ cron: SEED_CRON }, PROD);
    // The seed pass ingests every checked-in title (SEED_BANGUMI, 10 works)
    // that listDoneBangumiIds (mocked empty) doesn't already report done —
    // one call per bangumi id, over the connected Prisma seam.
    expect(handle.ingestBangumi).toHaveBeenCalledTimes(10);
    const calls = vi.mocked(handle.ingestBangumi).mock.calls;
    expect(calls[0]?.[0]).toBe(query);
    expect(calls[0]?.[1]).toBe("160209");
    expect(calls[9]?.[0]).toBe(query);
    expect(calls[9]?.[1]).toBe("328609");
  });

  it("runs the import cron in staging through the injected import runner", async () => {
    const handle = deps();
    const PROD_SNAPSHOT = fakeSnapshotSource().source;
    await createScheduledHandler(handle)({ cron: DAILY_IMPORT_CRON }, { ...STAGING, PROD_SNAPSHOT });
    expect(handle.runImport).toHaveBeenCalledTimes(1);
    expect(handle.ingestBangumi).not.toHaveBeenCalled();
  });

  it("no-ops the import cron in production", async () => {
    const handle = deps();
    await createScheduledHandler(handle)({ cron: DAILY_IMPORT_CRON }, PROD);
    expect(handle.runImport).not.toHaveBeenCalled();
  });

  it("no-ops the pending drain in development", async () => {
    const handle = deps();
    await createScheduledHandler(handle)({ cron: PENDING_DRAIN_CRON }, { DATABASE_URL: PROD.DATABASE_URL });
    expect(handle.listDrainableBangumiIds).not.toHaveBeenCalled();
  });

  it.each([PENDING_DRAIN_CRON, DAILY_IMPORT_CRON])("ignores %s before opening a staging database", async (cron) => {
    const handle = deps();
    const env = { ENVIRONMENT: "staging", SNAPSHOT_BUCKET: makeSnapshotBucket() };
    await createScheduledHandler(handle)({ cron }, env);
    expect(handle.connectPrisma).not.toHaveBeenCalled();
    expect(handle.runImport).not.toHaveBeenCalled();
    expect(handle.ingestBangumi).not.toHaveBeenCalled();
  });

  it("never selects staging R2 or falls back to it when RPC fails", async () => {
    const local = { ...STAGING, SNAPSHOT_BUCKET: makeSnapshotBucket() };
    expect(snapshotSourceFor(local)).toBeNull();
    const service = fakeSnapshotSource().source;
    service.currentManifest = () => Promise.reject(new Error("RPC unavailable"));
    await expect(snapshotSourceFor({ ...local, PROD_SNAPSHOT: service })?.currentManifest()).rejects.toThrow("RPC unavailable");
  });
});
