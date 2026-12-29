import { describe, expect, it, vi } from "vitest";
import { Budget } from "../src/ingest/budgets";
import { PENDING_DRAIN_CRON, TTL_REFRESH_CRON } from "../src/cron-config";
import {
  createScheduledHandler,
  type CronDependencies,
} from "../src/scheduled/ingest-schedule";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { runPendingDrainJob, type PendingDrainJobDependencies } from "../src/scheduled/cron-jobs";

/**
 * The cron's Prisma seam. Every dependency below is injected, so this seam is
 * never reached — a build of it that is asserted unreachable is what proves the
 * wiring used the injected one.
 */
const query = unreachableCatalogPrisma();
const DATABASE_URL = "postgresql://user:password@catalog.example/animichi";

const INGESTED = { status: "ingested", pointCount: 2 } as const;
const BASE_DEPENDENCIES: CronDependencies = {
  releaseMode: "normal",
  connectPrisma: () => Promise.resolve({ query, dispose: () => Promise.resolve() }),
  ingestBangumi: () => Promise.resolve(INGESTED),
  listDoneBangumiIds: () => Promise.resolve(new Set()),
  listDrainableBangumiIds: () => Promise.resolve([]),
  listStaleBangumiIds: () => Promise.resolve([]),
  runDailyIngest: () => Promise.resolve({ status: "complete", runId: "daily-test", createdAt: "2026-08-29T00:00:00Z" }),
  snapshotStore: () => null,
  publishRun: () => Promise.resolve({ status: "invalid", reason: "unused" }),
  gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
  importSource: () => null,
  runImport: () => Promise.resolve({ status: "invalid", reason: "unused" }),
};

function dependencies(overrides: Partial<CronDependencies>): CronDependencies {
  return { ...BASE_DEPENDENCIES, ...overrides };
}

function ingestMock() {
  return vi.fn<CronDependencies["ingestBangumi"]>().mockResolvedValue(INGESTED);
}

describe("scheduled pending drain", () => {
  it("ignores the retired staging drain even with pending work", async () => {
    const ingestBangumi = ingestMock();
    const deps = dependencies({ ingestBangumi, listDrainableBangumiIds: () => Promise.resolve(["pending-1"]) });
    await createScheduledHandler(deps)({ cron: PENDING_DRAIN_CRON }, { DATABASE_URL, ENVIRONMENT: "staging" });
    expect(ingestBangumi).not.toHaveBeenCalled();
  });

  it("drains pending work before stale work in production's TTL pass", async () => {
    const ingestBangumi = ingestMock();
    const deps = dependencies({
      ingestBangumi,
      listDrainableBangumiIds: () => Promise.resolve(["pending-1"]),
      listStaleBangumiIds: () => Promise.resolve(["stale-1"]),
    });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON }, { DATABASE_URL, ENVIRONMENT: "production" });
    expect(ingestBangumi.mock.calls[0]?.[0]).toBe(query);
    expect(ingestBangumi.mock.calls.map((call) => call[1])).toEqual(["pending-1", "stale-1"]);
  });

  it("stops before a work that does not fit the shared budget", async () => {
    const ingestBangumi = ingestMock();
    const deps: PendingDrainJobDependencies = {
      ingestBangumi,
      listDrainableBangumiIds: () => Promise.resolve(["pending-1", "pending-2"]),
    };
    const budget = new Budget({ workLimit: 1, requestLimit: 2 });

    const result = await runPendingDrainJob(query, deps, budget);

    expect(result).toEqual({ attempted: 1, ingested: 1, skipped: 0, failed: 0 });
    expect(ingestBangumi).toHaveBeenCalledTimes(1);
  });
});
