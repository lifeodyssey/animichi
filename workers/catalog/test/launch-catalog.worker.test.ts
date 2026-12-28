/**
 * SUT: the launch first-fill release mode — the slot pass in
 * `src/scheduled/launch-catalog.ts` over injected seams (fake-clock epochs,
 * in-memory verification/publish doubles), the manifest invariants in
 * `src/ingest/launch-works.ts`, the manual-write guards, and the dispatcher's
 * launch routing through `createScheduledHandler`.
 *
 * Durable Postgres behavior (resumable rows, fenced claims, real publish) is
 * the integration suite's; every dependency here is a double, so a pass that
 * reached for anything it was not handed fails loudly.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TTL_REFRESH_CRON, SEED_CRON, DAILY_DISCOVER_CRON } from "../src/cron-config";
import {
  LAUNCH_BATCH_A,
  LAUNCH_BATCH_B,
  LAUNCH_BATCH_C,
  LAUNCH_BATCHES,
  LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY,
  LAUNCH_WORK_IDS,
  launchManifestProblems,
  launchRunId,
  launchSlotAt,
  utcDateOf,
} from "../src/ingest/launch-works";
import {
  LAUNCH_RELEASE_MODE,
  launchBlocksManualIngest,
  launchValidation,
  runLaunchSlotPass,
  type LaunchSlotDependencies,
} from "../src/scheduled/launch-catalog";
import { createScheduledHandler, type CronDependencies } from "../src/scheduled/ingest-schedule";
import { assertIngestEntrypointAllowed, type Env } from "../src/index";
import { Hono } from "hono";
import { mountAdminRoutes, type AcquirePrisma, type AdminDeps, type ResolveDb } from "../src/import/admin-routes";
import { stubEgressSigningKey } from "./egress-stub";
import { EXPORTED_TABLES, type CandidateExport, type ExportKind } from "../src/publish/candidate-export";
import type { PublishResult } from "../src/publish/snapshot";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";

/** The pass's Prisma seam; every launch dependency is injected, so nothing may reach it. */
const query = unreachableCatalogPrisma();

/** Monday 2026-12-28 UTC: the three slot instants and a non-slot one. */
const SLOT_A_MS = Date.UTC(2026, 11, 28, 8, 17);
const SLOT_B_MS = Date.UTC(2026, 11, 28, 10, 17);
const SLOT_C_MS = Date.UTC(2026, 11, 28, 12, 17);
const OFF_SLOT_MS = Date.UTC(2026, 11, 28, 9, 17);
const NEXT_DAY_SLOT_A_MS = Date.UTC(2026, 11, 29, 8, 17);

const PUBLISHED: PublishResult = {
  status: "published",
  replayed: false,
  snapshot: { snapshotId: "snap-1" } as unknown as Extract<PublishResult, { status: "published" }>["snapshot"],
};

/** Launch dependencies whose every seam answers emptiness; overrides per test. */
function launchDeps(overrides: Partial<LaunchSlotDependencies> = {}): LaunchSlotDependencies {
  return {
    verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(new Set<string>()),
    readSlotStatus: vi.fn<LaunchSlotDependencies["readSlotStatus"]>().mockResolvedValue(null),
    readFinalRun: vi.fn<LaunchSlotDependencies["readFinalRun"]>().mockResolvedValue({ runId: "launch-2026-12-28-c", startedAt: "2026-12-28T12:17:00Z" }),
    runBatch: vi.fn<LaunchSlotDependencies["runBatch"]>().mockResolvedValue({ attempted: 7, ingested: 7, skipped: 0, failed: 0 }),
    publish: vi.fn<LaunchSlotDependencies["publish"]>().mockResolvedValue(PUBLISHED),
    gc: vi.fn<LaunchSlotDependencies["gc"]>().mockResolvedValue(undefined),
    nowMs: () => SLOT_A_MS,
    ...overrides,
  };
}

/** Every launch work id verified. */
function allVerified(): ReadonlySet<string> {
  return new Set(LAUNCH_WORK_IDS);
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("launch manifest", () => {
  it("holds 21 unique positive work ids across three batches of seven", () => {
    expect(launchManifestProblems()).toEqual([]);
    expect(LAUNCH_WORK_IDS).toHaveLength(LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY);
    expect(new Set(LAUNCH_WORK_IDS).size).toBe(LAUNCH_WORK_IDS.length);
    expect(LAUNCH_BATCHES.map((batch) => [batch.slot, batch.hourUtc, batch.bangumiIds.length])).toEqual([
      ["a", 8, 7], ["b", 10, 7], ["c", 12, 7],
    ]);
  });

  it("carries the exact launch first-fill ids the operations document pins", () => {
    expect([...LAUNCH_BATCH_A]).toEqual(["160209", "259", "485", "927", "1424", "1608", "27364"]);
    expect([...LAUNCH_BATCH_B]).toEqual(["55113", "58949", "115908", "152091", "211089", "216371", "216372"]);
    expect([...LAUNCH_BATCH_C]).toEqual(["240038", "269235", "280837", "283643", "362577", "386195", "404480"]);
  });
});

describe("launch slot arithmetic", () => {
  it("maps each :17 slot hour to its batch and nothing else", () => {
    expect(launchSlotAt(SLOT_A_MS)?.slot).toBe("a");
    expect(launchSlotAt(SLOT_B_MS)?.slot).toBe("b");
    expect(launchSlotAt(SLOT_C_MS)?.slot).toBe("c");
    expect(launchSlotAt(OFF_SLOT_MS)).toBeNull();
    expect(launchSlotAt(Date.UTC(2026, 11, 28, 8, 18))).toBeNull();
  });

  it("keys the run row by UTC date and slot", () => {
    expect(utcDateOf(SLOT_A_MS)).toBe("2026-12-28");
    expect(launchRunId("2026-12-28", "b")).toBe("launch-2026-12-28-b");
  });
});

describe("launch slot pass", () => {
  it("is a silent no-op outside the three slots", async () => {
    const deps = launchDeps({ nowMs: () => OFF_SLOT_MS });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(result).toEqual({ attempted: 0, ingested: 0, skipped: 0, failed: 0 });
    expect(deps.verifyWorks).not.toHaveBeenCalled();
    expect(deps.runBatch).not.toHaveBeenCalled();
  });

  it("runs batch A for all seven works when nothing is verified", async () => {
    const deps = launchDeps();
    await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).toHaveBeenCalledTimes(1);
    const [, runId, missing] = vi.mocked(deps.runBatch).mock.calls[0] ?? [];
    expect(runId).toBe("launch-2026-12-28-a");
    expect(missing).toEqual(LAUNCH_BATCH_A);
  });

  it("blocks batch B while any batch A work is unverified", async () => {
    const verified = new Set([...LAUNCH_BATCH_A.slice(0, 6)]);
    const deps = launchDeps({
      nowMs: () => SLOT_B_MS,
      verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(verified),
    });
    await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).not.toHaveBeenCalled();
  });

  it("runs batch B once every batch A work verifies", async () => {
    const verified = new Set([...LAUNCH_BATCH_A]);
    const deps = launchDeps({
      nowMs: () => SLOT_B_MS,
      verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(verified),
    });
    await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).toHaveBeenCalledTimes(1);
    const [, runId, missing] = vi.mocked(deps.runBatch).mock.calls[0] ?? [];
    expect(runId).toBe("launch-2026-12-28-b");
    expect(missing).toEqual(LAUNCH_BATCH_B);
  });

});

describe("launch slot resume keys", () => {
  it("does not re-run a slot that already has a durable row today", async () => {
    const deps = launchDeps({
      readSlotStatus: vi.fn<LaunchSlotDependencies["readSlotStatus"]>().mockResolvedValue("partial"),
    });
    await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).not.toHaveBeenCalled();
  });

  it("mints a new run id for the next UTC day's matching slot", async () => {
    const deps = launchDeps({ nowMs: () => NEXT_DAY_SLOT_A_MS });
    await runLaunchSlotPass(query, null, {}, deps);
    const [, runId] = vi.mocked(deps.runBatch).mock.calls[0] ?? [];
    expect(runId).toBe("launch-2026-12-29-a");
  });

  it("fills only the works still missing, not the whole batch", async () => {
    const verified = new Set(LAUNCH_BATCH_A.slice(0, 2));
    const deps = launchDeps({
      verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(verified),
    });
    await runLaunchSlotPass(query, null, {}, deps);
    const [, , missing] = vi.mocked(deps.runBatch).mock.calls[0] ?? [];
    expect(missing).toEqual(LAUNCH_BATCH_A.slice(2));
  });

});

describe("launch slot publication", () => {
  it("publishes without any batch run once all 21 works verify", async () => {
    const deps = launchDeps({
      verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(allVerified()),
    });
    await runLaunchSlotPass(query, {} as never, {}, deps);
    expect(deps.runBatch).not.toHaveBeenCalled();
    expect(deps.publish).toHaveBeenCalledTimes(1);
    const [, , sourceRunId, createdAt] = vi.mocked(deps.publish).mock.calls[0] ?? [];
    expect(sourceRunId).toBe("launch-2026-12-28-c");
    expect(createdAt).toBe("2026-12-28T12:17:00Z");
    expect(deps.gc).toHaveBeenCalledTimes(1);
  });

  it("neither ingests nor publishes while the fill is incomplete and the slot already ran", async () => {
    const deps = launchDeps({
      readSlotStatus: vi.fn<LaunchSlotDependencies["readSlotStatus"]>().mockResolvedValue("complete"),
    });
    await runLaunchSlotPass(query, {} as never, {}, deps);
    expect(deps.runBatch).not.toHaveBeenCalled();
    expect(deps.publish).not.toHaveBeenCalled();
  });

  it("does not publish a partial fill even when a batch just ran", async () => {
    const deps = launchDeps();
    await runLaunchSlotPass(query, {} as never, {}, deps);
    expect(deps.runBatch).toHaveBeenCalledTimes(1);
    expect(deps.publish).not.toHaveBeenCalled();
  });

  it("reports a publication refusal without throwing", async () => {
    const deps = launchDeps({
      verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(allVerified()),
      publish: vi.fn<LaunchSlotDependencies["publish"]>().mockResolvedValue({ status: "invalid", reason: "gate" }),
    });
    await expect(runLaunchSlotPass(query, {} as never, {}, deps)).resolves.toBeDefined();
    expect(deps.gc).not.toHaveBeenCalled();
  });
});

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

  it("denies the seed and daily discovery crons in production launch mode", async () => {
    const deps = cronDeps({ releaseMode: "launch-first-fill", launch: launchDeps() });
    await createScheduledHandler(deps)({ cron: SEED_CRON }, ENV);
    await createScheduledHandler(deps)({ cron: DAILY_DISCOVER_CRON }, ENV);
    expect(deps.listDoneBangumiIds).not.toHaveBeenCalled();
    expect(deps.runDailyIngest).not.toHaveBeenCalled();
  });

  it("routes the :17 cron to the launch slot pass instead of the TTL job", async () => {
    const launch = launchDeps();
    const deps = cronDeps({ releaseMode: "launch-first-fill", launch });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON }, ENV);
    expect(launch.verifyWorks).toHaveBeenCalled();
    expect(deps.listStaleBangumiIds).not.toHaveBeenCalled();
    expect(deps.listDrainableBangumiIds).not.toHaveBeenCalled();
  });

  it("keeps normal-mode routing untouched when the mode stays normal", async () => {
    const deps = cronDeps({ launch: launchDeps() });
    await createScheduledHandler(deps)({ cron: TTL_REFRESH_CRON }, ENV);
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

describe("launch validation", () => {
  function encode(rows: readonly unknown[]): ArrayBuffer {
    return new TextEncoder().encode(JSON.stringify(rows)).buffer as ArrayBuffer;
  }

  function candidate(overrides: Partial<Record<ExportKind, readonly unknown[]>>): CandidateExport {
    const kinds: Record<ExportKind, readonly unknown[]> = {
      works: LAUNCH_WORK_IDS.map((id) => ({ id })),
      points: LAUNCH_WORK_IDS.map((id) => ({ bangumiId: id })),
      aliases: [],
      series: [],
      provenance: LAUNCH_WORK_IDS.map((id) => ({ workId: id })),
      media: [],
      ...overrides,
    };
    const objects = (Object.entries(kinds) as [ExportKind, readonly unknown[]][]).map(([kind, rows]) => ({
      kind, key: "p/" + kind + ".json", body: encode(rows), hash: "h", sizeBytes: 1,
    }));
    return { objects, counts: { works: 0, points: 0, aliases: 0, series: 0, provenance: 0, media: 0 }, exportedTables: EXPORTED_TABLES };
  }

  it("accepts a candidate carrying every launch work with publishable points", async () => {
    await expect(launchValidation(candidate({}))).resolves.toEqual({ valid: true });
  });

  it("refuses a candidate missing a launch work", async () => {
    const works = LAUNCH_WORK_IDS.slice(1).map((id) => ({ id }));
    const verdict = await launchValidation(candidate({ works }));
    expect(verdict).toEqual({ valid: false, reason: "launch work missing from candidate: 160209" });
  });

  it("refuses a candidate whose launch work has no publishable point", async () => {
    const points = LAUNCH_WORK_IDS.slice(1).map((id) => ({ bangumiId: id }));
    const verdict = await launchValidation(candidate({ points }));
    expect(verdict).toEqual({ valid: false, reason: "launch work carries no publishable point in candidate: 160209" });
  });

  it("refuses a candidate missing an object kind", async () => {
    const export_ = candidate({});
    const objects = export_.objects.filter((object) => object.kind !== "series");
    const verdict = await launchValidation({ ...export_, objects });
    expect(verdict).toEqual({ valid: false, reason: "candidate missing object kinds: series" });
  });

  it("refuses a candidate whose point references an unexported work", async () => {
    const points = [...LAUNCH_WORK_IDS.map((id) => ({ bangumiId: id })), { bangumiId: "999999" }];
    const verdict = await launchValidation(candidate({ points }));
    expect(verdict).toEqual({ valid: false, reason: "point references unexported work: 999999" });
  });
});
