/**
 * SUT: the release-mode switch's consumers — `launchBlocksManualIngest` and
 * the service-binding guard, the dispatcher's launch routing through
 * `createScheduledHandler` (including the non-slot short-circuit that must
 * never open a connection), and the admin commands' manual-write guard.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TTL_REFRESH_CRON, SEED_CRON, DAILY_DISCOVER_CRON } from "../src/cron-config";
import {
  LAUNCH_RELEASE_MODE,
  launchBlocksManualIngest,
} from "../src/scheduled/launch-catalog";
import { createScheduledHandler, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { assertIngestEntrypointAllowed, type Env } from "../src/index";
import { Hono } from "hono";
import { mountAdminRoutes, type AcquirePrisma, type AdminDeps, type ResolveDb } from "../src/import/admin-routes";
import { stubEgressSigningKey } from "./egress-stub";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import type { LaunchSlotDependencies } from "../src/scheduled/launch-catalog";

const query = unreachableCatalogPrisma();
const SLOT_B_MS = Date.UTC(2026, 11, 28, 10, 17);

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

/** Launch pass doubles: verify-driven, no database anywhere. */
function launchDeps(): LaunchSlotDependencies {
  return {
    verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(new Set<string>()),
    readFinalRun: vi.fn<LaunchSlotDependencies["readFinalRun"]>().mockResolvedValue(null),
    runBatch: vi.fn<LaunchSlotDependencies["runBatch"]>().mockResolvedValue({ attempted: 0, ingested: 0, skipped: 0, failed: 0 }),
    publish: vi.fn<LaunchSlotDependencies["publish"]>(),
    gc: vi.fn<LaunchSlotDependencies["gc"]>(),
    nowMs: () => SLOT_B_MS,
  };
}

function cronDeps(overrides: Partial<CronDependencies> = {}): CronDependencies {
  return {
    connectPrisma: vi.fn<CronDependencies["connectPrisma"]>().mockResolvedValue({ query, dispose: () => Promise.resolve() }),
    ingestBangumi: vi.fn<CronDependencies["ingestBangumi"]>(),
    listDoneBangumiIds: vi.fn<CronDependencies["listDoneBangumiIds"]>().mockResolvedValue(new Set<string>()),
    listDrainableBangumiIds: vi.fn<CronDependencies["listDrainableBangumiIds"]>().mockResolvedValue([]),
    listStaleBangumiIds: vi.fn<CronDependencies["listStaleBangumiIds"]>().mockResolvedValue([]),
    runDailyIngest: vi.fn<CronDependencies["runDailyIngest"]>(),
    snapshotStore: vi.fn<CronDependencies["snapshotStore"]>().mockReturnValue(null),
    publishRun: vi.fn<CronDependencies["publishRun"]>(),
    gcSnapshots: vi.fn<CronDependencies["gcSnapshots"]>(),
    importSource: vi.fn<CronDependencies["importSource"]>().mockReturnValue(null),
    runImport: vi.fn<CronDependencies["runImport"]>(),
    ...overrides,
  };
}

const ENV = { DATABASE_URL: "postgresql://u:p@h/db", ENVIRONMENT: "production" };

describe("release mode switch", () => {
  it("is checked in as normal so landing the launch code activates nothing", () => {
    expect(LAUNCH_RELEASE_MODE).toBe("normal");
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

describe("launch-mode cron routing", () => {
  it("denies the seed and daily discovery crons in production launch mode", async () => {
    const deps = cronDeps({ releaseMode: "launch-first-fill", launch: launchDeps() });
    await createScheduledHandler(deps)({ cron: SEED_CRON }, ENV);
    await createScheduledHandler(deps)({ cron: DAILY_DISCOVER_CRON }, ENV);
    expect(deps.listDoneBangumiIds).not.toHaveBeenCalled();
    expect(deps.runDailyIngest).not.toHaveBeenCalled();
  });

  it("routes a slot-hour :17 firing to the launch slot pass instead of the TTL job", async () => {
    const launch = launchDeps();
    const deps = cronDeps({ releaseMode: "launch-first-fill", launch });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON, scheduledTime: SLOT_B_MS }, ENV);
    expect(launch.verifyWorks).toHaveBeenCalled();
    expect(deps.listStaleBangumiIds).not.toHaveBeenCalled();
    expect(deps.listDrainableBangumiIds).not.toHaveBeenCalled();
  });

  it("short-circuits a non-slot :17 firing before opening any Prisma connection", async () => {
    const launch = launchDeps();
    const deps = cronDeps({ releaseMode: "launch-first-fill", launch });
    const offSlot = Date.UTC(2026, 11, 28, 15, 17);
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON, scheduledTime: offSlot }, ENV);
    expect(deps.connectPrisma).not.toHaveBeenCalled();
    expect(launch.verifyWorks).not.toHaveBeenCalled();
  });

  it("keeps normal-mode routing untouched when the mode stays normal", async () => {
    const deps = cronDeps({ launch: launchDeps() });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON, scheduledTime: SLOT_B_MS }, ENV);
    expect(deps.listDrainableBangumiIds).toHaveBeenCalled();
    expect(deps.launch?.verifyWorks).not.toHaveBeenCalled();
  });
});

describe("launch-mode manual write guard", () => {
  const COMPLETE = { status: "complete", runId: "daily-2026-08-14", createdAt: "2026-08-14T00:00:00Z" } as const;

  function mountedAdminApp(mode: "normal" | "launch-first-fill") {
    const runFull = vi.fn<AdminDeps["runFull"]>().mockResolvedValue(COMPLETE);
    const runCanary = vi.fn<AdminDeps["runCanary"]>().mockResolvedValue(COMPLETE);
    const resolveDb = vi.fn<ResolveDb>().mockResolvedValue({ connStr: "postgresql://catalog.invalid/animichi" });
    const acquirePrisma = vi.fn<AcquirePrisma>().mockResolvedValue({ query, dispose: () => Promise.resolve() });
    const app = new Hono<{ Bindings: Env }>();
    mountAdminRoutes(app, { deps: { runFull, runCanary }, resolveDb, acquirePrisma, nowClock: () => 1_700_000_000_000, releaseMode: mode });
    return { app, runFull, runCanary, resolveDb };
  }

  function adminEnv(environment: string): Env {
    return { ENVIRONMENT: environment, CATALOG_ADMIN_TOKEN: "ops-token", INGEST_SIGNING_KEY: stubEgressSigningKey() };
  }

  function postAdmin(app: Hono<{ Bindings: Env }>, path: string, environment: string): Promise<Response> {
    const request = app.request(path, { method: "POST", headers: { authorization: "Bearer ops-token" } }, adminEnv(environment));
    return Promise.resolve(request);
  }

  it.each(["/catalog/admin/full-ingest", "/catalog/admin/canary"])("refuses %s with 403 in production launch mode before touching the database", async (path) => {
    const mounted = mountedAdminApp("launch-first-fill");
    const res = await postAdmin(mounted.app, path, "production");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "manual ingest is disabled while production is in launch first-fill mode" });
    expect(mounted.resolveDb).not.toHaveBeenCalled();
    expect(mounted.runFull).not.toHaveBeenCalled();
    expect(mounted.runCanary).not.toHaveBeenCalled();
  });

  it.each(["/catalog/admin/full-ingest", "/catalog/admin/canary"])("leaves %s reachable in staging launch mode", async (path) => {
    const mounted = mountedAdminApp("launch-first-fill");
    const res = await postAdmin(mounted.app, path, "staging");
    expect(res.status).toBe(200);
  });

  it("leaves production admin commands reachable in normal mode", async () => {
    const mounted = mountedAdminApp("normal");
    const res = await postAdmin(mounted.app, "/catalog/admin/full-ingest", "production");
    expect(res.status).toBe(200);
    expect(mounted.runFull).toHaveBeenCalledOnce();
  });
});
