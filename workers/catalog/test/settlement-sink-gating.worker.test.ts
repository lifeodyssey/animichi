/**
 * SUT: the settlement sink wiring of the cron pass (`settlementTelemetry` in
 * `src/scheduled/cron-pass.ts`): the three sink states must never be
 * conflated. An UNDEFINED sink is the deployed default (`console.log`); an
 * explicit NULL is the caller's deliberate opt-out, honored with NO fallback
 * on every pipeline kind. A positive control pins that the same pass DOES
 * emit when the sink is wired, so the zero lines of the null case are the
 * guard's work and never a broken emission path.
 */
import { describe, expect, it, vi } from "vitest";
import { DAILY_DISCOVER_CRON, DAILY_IMPORT_CRON } from "../src/cron-config";
import { createScheduledHandler, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { fakeCatalogPrisma } from "./fakes/fake-catalog-prisma";

const query = fakeCatalogPrisma([]);

function settlementLines(calls: readonly unknown[][]): string[] {
  return calls
    .map(([line]) => String(line))
    .filter((line) => line.includes('"catalog_settlement"'));
}

function dependencies(overrides: Partial<CronDependencies>): CronDependencies {
  return {
    connectPrisma: () => Promise.resolve({ query, dispose: () => Promise.resolve() }),
    ingestBangumi: () => Promise.resolve({ status: "ingested", pointCount: 0 }),
    listDoneBangumiIds: () => Promise.resolve(new Set<string>()),
    listDrainableBangumiIds: () => Promise.resolve([]),
    listStaleBangumiIds: () => Promise.resolve([]),
    runDailyIngest: () => Promise.resolve({
      status: "complete", runId: "daily-2026-12-29", createdAt: "2026-12-29T06:00:00Z",
      scan: { due: 1, attempted: 1 },
    }),
    snapshotStore: () => null,
    publishRun: () => Promise.resolve({ status: "invalid", reason: "no store" }),
    gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
    importSource: () => ({
      currentManifest: () => Promise.resolve(null),
      readObject: () => Promise.resolve(null),
    }),
    runImport: () => Promise.resolve({ status: "invalid", reason: "no snapshot to import" }),
    ...overrides,
  };
}

const PRODUCTION = { DATABASE_URL: "postgresql://u:x@h/db", ENVIRONMENT: "production" };
const STAGING = { DATABASE_URL: "postgresql://u:x@h/db", ENVIRONMENT: "staging" };

async function productionDaily(overrides: Partial<CronDependencies>): Promise<readonly unknown[][]> {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    await createScheduledHandler(dependencies(overrides))(
      { cron: DAILY_DISCOVER_CRON, scheduledTime: Date.UTC(2026, 11, 29, 6, 0) }, PRODUCTION,
    );
    return logSpy.mock.calls.slice();
  } finally {
    logSpy.mockRestore();
  }
}

describe("the settlement sink's three states", () => {
  it("a wired sink receives the daily settlement — the positive control", async () => {
    const lines: string[] = [];
    await productionDaily({ settlementSink: (line) => { lines.push(line); } });
    expect(lines.filter((line) => line.includes('"catalog_settlement"'))).toHaveLength(1);
  });

  it("an undefined sink falls back to console.log on the production daily pass", async () => {
    const calls = await productionDaily({});
    expect(settlementLines(calls)).toHaveLength(1);
  });

  it("an explicit null sink emits zero console lines on the production daily pass", async () => {
    const calls = await productionDaily({ settlementSink: null });
    expect(settlementLines(calls)).toEqual([]);
  });

  it("a wired sink receives the staging import settlement — the positive control", async () => {
    const lines: string[] = [];
    await createScheduledHandler(dependencies({ settlementSink: (line) => { lines.push(line); } }))(
      { cron: DAILY_IMPORT_CRON, scheduledTime: Date.UTC(2026, 11, 29, 3, 0) }, STAGING,
    );
    expect(lines.filter((line) => line.includes('"catalog_settlement"'))).toHaveLength(1);
  });

  it("an explicit null sink emits zero console lines on the staging import pass", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    let calls: readonly unknown[][] = [];
    try {
      await createScheduledHandler(dependencies({ settlementSink: null }))(
        { cron: DAILY_IMPORT_CRON, scheduledTime: Date.UTC(2026, 11, 29, 3, 0) }, STAGING,
      );
      calls = logSpy.mock.calls.slice();
    } finally {
      logSpy.mockRestore();
    }
    expect(settlementLines(calls)).toEqual([]);
  });
});
