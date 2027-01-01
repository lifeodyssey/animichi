import { describe, expect, it, vi } from "vitest";
import { TTL_REFRESH_CRON, SEED_CRON, DAILY_DISCOVER_CRON } from "../src/cron-config";
import { LAUNCH_RELEASE_MODE, launchBlocksManualIngest } from "../src/scheduled/launch-catalog";
import { createScheduledHandler, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { assertIngestEntrypointAllowed, type Env } from "../src/index";
import { Hono } from "hono";
import { mountAdminRoutes, type AcquirePrisma, type AdminDeps, type ResolveDb } from "../src/import/admin-routes";
import { stubEgressSigningKey } from "./egress-stub";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import type { LaunchSlotDependencies } from "../src/scheduled/launch-catalog";

const query = unreachableCatalogPrisma();
const SLOT_B_MS = Date.UTC(2026, 11, 28, 10, 17);
const SLOT_A_MS = Date.UTC(2026, 11, 28, 8, 17);

function launchDeps(): LaunchSlotDependencies {
  return {
    verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(new Set<string>()),
    readFinalRun: () => Promise.resolve(null),
    runBatch: vi.fn<LaunchSlotDependencies["runBatch"]>().mockResolvedValue({ attempted: 0, ingested: 0, skipped: 0, failed: 0 }),
    publish: () => Promise.resolve({ status: "invalid", reason: "unobserved" }),
    gc: () => Promise.resolve(undefined), nowMs: () => SLOT_B_MS,
  };
}

function cronDeps(overrides: Partial<CronDependencies> = {}): CronDependencies {
  return {
    connectPrisma: connectPrismaFixture,
    ingestBangumi: () => Promise.resolve({ status: "in_progress" }),
    listDoneBangumiIds: () => Promise.resolve(new Set<string>()),
    listDrainableBangumiIds: () => Promise.resolve([]), listStaleBangumiIds: () => Promise.resolve([]),
    runDailyIngest: () => Promise.resolve({ status: "complete", runId: "unobserved", createdAt: "unobserved" }),
    snapshotStore: () => null, publishRun: () => Promise.resolve({ status: "invalid", reason: "unobserved" }),
    gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
    importSource: () => null, runImport: () => Promise.resolve({ status: "invalid", reason: "unobserved" }),
    ...overrides,
  };
}

const connectPrismaFixture: CronDependencies["connectPrisma"] = () => Promise.resolve({ query, dispose: () => Promise.resolve() });

const connectPrismaObserved = () => vi.fn<CronDependencies["connectPrisma"]>().mockImplementation(connectPrismaFixture);

const ENV = { DATABASE_URL: "postgresql://u:p@h/db", ENVIRONMENT: "production" };

describe("release mode switch", () => {
  it("defaults to normal production scheduling and permits manual ingest", () => {
    expect(LAUNCH_RELEASE_MODE).toBe("normal");
    expect(() => { assertIngestEntrypointAllowed("production"); }).not.toThrow();
  });

  it("blocks manual ingest only in production launch mode", () => {
    expect(launchBlocksManualIngest("production", "launch-first-fill")).toBe(true);
    expect(launchBlocksManualIngest("production", "normal")).toBe(false);
    expect(launchBlocksManualIngest("staging", "launch-first-fill")).toBe(false);
    expect(launchBlocksManualIngest("development", "launch-first-fill")).toBe(false);
  });

  it("throws from the service-binding entrypoint guard only in production launch mode", () => {
    expect(() => { assertIngestEntrypointAllowed("production", "launch-first-fill"); }).toThrow(/launch first-fill/);
    expect(() => { assertIngestEntrypointAllowed("production", "normal"); }).not.toThrow();
    expect(() => { assertIngestEntrypointAllowed("staging", "launch-first-fill"); }).not.toThrow();
    expect(() => { assertIngestEntrypointAllowed(undefined, "launch-first-fill"); }).not.toThrow();
  });
});

function cronDepsAt(execMs: number, overrides: Partial<CronDependencies> = {}): CronDependencies {
  return cronDeps({ nowMs: () => execMs, ...overrides });
}

/** Assert a firing opens no Prisma connection and runs no batch. */
async function expectNoConnection(execMs: number, eventMs: number, expected: readonly { event: string; reason: string }[]): Promise<void> {
  const lines: string[] = [];
  const launch = launchDeps();
  const connectPrisma = connectPrismaObserved();
  const deps = cronDepsAt(execMs, { releaseMode: "launch-first-fill", launch, connectPrisma, settlementSink: (line) => { lines.push(line); } });
  await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON, scheduledTime: eventMs }, ENV);
  expect(connectPrisma).not.toHaveBeenCalled();
  expect(launch.verifyWorks).not.toHaveBeenCalled();
  expect(launch.runBatch).not.toHaveBeenCalled();
  expect(lines.map((line) => JSON.parse(line) as unknown)).toMatchObject(expected);
}

it("keeps staging silent when a launch tick has no database binding", async () => {
  const sink = vi.fn();
  const handler = createScheduledHandler(cronDepsAt(SLOT_A_MS, { releaseMode: "launch-first-fill", settlementSink: sink }));
  await expect(handler({ cron: TTL_REFRESH_CRON }, { ENVIRONMENT: "staging" })).rejects.toThrow("database not configured");
  expect(sink).not.toHaveBeenCalled();
});
it("reports a failed slot even when the database connection fails", async () => {
  const lines: string[] = [];
  const deps = cronDepsAt(SLOT_A_MS, {
    releaseMode: "launch-first-fill",
    connectPrisma: () => Promise.reject(new Error("postgres://private")),
    settlementSink: (line) => { lines.push(line); },
  });
  await expect(createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON }, ENV)).rejects.toThrow("postgres");
  expect(lines).toEqual([expect.stringContaining("unexpected_error")]);
  expect(lines[0]).not.toContain("private");
});

describe("launch-mode cron routing", () => {
  it("denies the seed and daily discovery crons in production launch mode", async () => {
    const listDoneBangumiIds = vi.fn<CronDependencies["listDoneBangumiIds"]>().mockResolvedValue(new Set<string>());
    const runDailyIngest = vi.fn<CronDependencies["runDailyIngest"]>();
    const deps = cronDepsAt(SLOT_B_MS, { releaseMode: "launch-first-fill", launch: launchDeps(), listDoneBangumiIds, runDailyIngest });
    await createScheduledHandler(deps)({ cron: SEED_CRON }, ENV);
    await createScheduledHandler(deps)({ cron: DAILY_DISCOVER_CRON }, ENV);
    expect(listDoneBangumiIds).not.toHaveBeenCalled();
    expect(runDailyIngest).not.toHaveBeenCalled();
  });

  it("routes a slot firing delivered one minute late to the launch slot pass instead of the TTL job", async () => {
    const launch = launchDeps();
    const oneMinuteLate = SLOT_A_MS + 60_000;
    const listStaleBangumiIds = vi.fn<CronDependencies["listStaleBangumiIds"]>().mockResolvedValue([]);
    const listDrainableBangumiIds = vi.fn<CronDependencies["listDrainableBangumiIds"]>().mockResolvedValue([]);
    const deps = cronDepsAt(oneMinuteLate, { releaseMode: "launch-first-fill", launch, listStaleBangumiIds, listDrainableBangumiIds });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON, scheduledTime: SLOT_A_MS }, ENV);
    expect(vi.mocked(launch.runBatch).mock.calls[0]?.[1]).toBe("launch-2026-12-28-a");
    expect(listStaleBangumiIds).not.toHaveBeenCalled();
    expect(listDrainableBangumiIds).not.toHaveBeenCalled();
  });

  it("short-circuits a non-slot :17 firing before opening any Prisma connection", async () => {
    const launch = launchDeps();
    const offSlot = Date.UTC(2026, 11, 28, 15, 17);
    const connectPrisma = connectPrismaObserved();
    const deps = cronDepsAt(offSlot, { releaseMode: "launch-first-fill", launch, connectPrisma });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON, scheduledTime: offSlot }, ENV);
    expect(connectPrisma).not.toHaveBeenCalled();
    expect(launch.verifyWorks).not.toHaveBeenCalled();
  });

  it("a non-slot event delayed into a slot hour opens no Prisma connection and runs no batch", async () => {
    await expectNoConnection(SLOT_A_MS, Date.UTC(2026, 11, 28, 7, 17), []);
  });

  it("a previous-day slot event delivered the next morning opens no Prisma connection and runs no batch", async () => {
    await expectNoConnection(Date.UTC(2026, 11, 29, 7, 59), SLOT_A_MS, [{ event: "catalog_launch_slot", reason: "cross_day_delivery" }]);
  });

  it("a slot event delivered past the lateness bound opens no Prisma connection", async () => {
    await expectNoConnection(SLOT_A_MS + 16 * 60_000, SLOT_A_MS, [{ event: "catalog_launch_slot", reason: "late_delivery" }]);
  });

  it("drains pending work by default even during a launch slot", async () => {
    const launch = launchDeps();
    const listDrainableBangumiIds = vi.fn<CronDependencies["listDrainableBangumiIds"]>().mockResolvedValue([]);
    const deps = cronDepsAt(SLOT_B_MS, { launch, listDrainableBangumiIds });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON, scheduledTime: SLOT_B_MS }, ENV);
    expect(listDrainableBangumiIds).toHaveBeenCalled();
    expect(launch.verifyWorks).not.toHaveBeenCalled();
  });
});

describe("launch-mode manual write guard", () => {
  const COMPLETE = { status: "complete", runId: "daily-2026-08-14", createdAt: "2026-08-14T00:00:00Z" } as const;
  const MANUAL_PATHS = ["/catalog/admin/full-ingest", "/catalog/admin/canary"];

  function mountedAdminApp(mode?: "normal" | "launch-first-fill") {
    const runFull = vi.fn<AdminDeps["runFull"]>().mockResolvedValue(COMPLETE);
    const runCanary = vi.fn<AdminDeps["runCanary"]>().mockResolvedValue(COMPLETE);
    const resolveDb = vi.fn<ResolveDb>().mockResolvedValue({ connStr: "postgresql://catalog.invalid/animichi" });
    const acquirePrisma: AcquirePrisma = () => Promise.resolve({ query, dispose: () => Promise.resolve() });
    const app = new Hono<{ Bindings: Env }>();
    mountAdminRoutes(app, { deps: { runFull, runCanary }, resolveDb, acquirePrisma, nowClock: () => 1_700_000_000_000, releaseMode: mode });
    return { app, runFull, runCanary, resolveDb };
  }

  function adminEnv(environment: string): Env {
    return { ENVIRONMENT: environment, CATALOG_ADMIN_TOKEN: "ops-token", INGEST_SIGNING_KEY: stubEgressSigningKey() };
  }

  function postAdmin(app: Hono<{ Bindings: Env }>, path: string, environment: string): Promise<Response> {
    return Promise.resolve(app.request(path, { method: "POST", headers: { authorization: "Bearer ops-token" } }, adminEnv(environment)));
  }

  it.each(MANUAL_PATHS)("refuses %s with 403 in production launch mode before touching the database", async (path) => {
    const mounted = mountedAdminApp("launch-first-fill");
    const res = await postAdmin(mounted.app, path, "production");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "manual ingest is disabled while production is in launch first-fill mode" });
    expect(mounted.resolveDb).not.toHaveBeenCalled();
    expect(mounted.runFull).not.toHaveBeenCalled();
    expect(mounted.runCanary).not.toHaveBeenCalled();
  });

  it.each(MANUAL_PATHS)("leaves %s reachable in staging launch mode", async (path) => {
    const mounted = mountedAdminApp("launch-first-fill");
    const res = await postAdmin(mounted.app, path, "staging");
    expect(res.status).toBe(200);
  });

  it.each([["full-ingest", "runFull"], ["canary", "runCanary"]] as const)("runs production %s by default", async (command, runner) => {
    const mounted = mountedAdminApp();
    expect((await postAdmin(mounted.app, "/catalog/admin/" + command, "production")).status).toBe(200);
    expect(mounted[runner]).toHaveBeenCalledOnce();
  });
});
