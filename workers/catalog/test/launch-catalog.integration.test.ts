/**
 * Integration suite for the launch first-fill pass (`src/scheduled/launch-catalog.ts`)
 * against the committed Prisma chain's schema: the durable run rows, per-work
 * verification, the per-work failure rule, duplicate-delivery convergence,
 * cross-day missing-work resume, and the whole-fill publication over an
 * in-memory object store. Upstream fetch responses are stubbed at the egress
 * service's own routes — no test reaches a real upstream.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import {
  LAUNCH_BATCH_A,
  LAUNCH_WORK_IDS,
  launchRunId,
} from "../src/ingest/launch-works";
import {
  productionLaunchDependencies,
  readLatestLaunchRun,
  runLaunchSlotPass,
  type LaunchSlotDependencies,
} from "../src/scheduled/launch-catalog";
import { verifyLaunchWorksMerged as verifyLaunchWorks } from "../src/publish/launch-verify";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { jsonResponse, relayedResponse, stubFetch } from "./integration-upstream-stubs";
import { stubEgressSigningKey } from "./egress-stub";
import type pg from "pg";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

/** Monday 2026-12-28 UTC slot instants; the day after for the resume. */
const SLOT_A_MS = Date.UTC(2026, 11, 28, 8, 17);
const NEXT_SLOT_A_MS = Date.UTC(2026, 11, 29, 8, 17);

let seams: PlaneSeams;
let pool: pg.Pool;
let query: CatalogPrisma;

beforeAll(async () => {
  seams = await openPlaneSeams();
  pool = seams.pool;
  query = seams.query;
  if (process.env.LAUNCH_TEST_QUIET === "1") {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  }
}, 120_000);

afterAll(async () => {
  await seams.dispose();
});

/** Record every fetch; fail the works in `failing` with a relayed 503. */
function trackUpstream(failing: ReadonlySet<string> = new Set()): { requested: () => readonly string[] } {
  const requested: string[] = [];
  // A per-work index, assigned in first-request order: each work's point
  // carries its OWN coordinates because the publish quality gate merges
  // same-episode duplicates within its radius across the whole export, so a
  // shared fixture coordinate would collapse every work's point into one.
  const indices = new Map<string, number>();
  stubFetch((url) => {
    requested.push(url);
    if (url.includes("/v0/subjects/")) {
      return jsonResponse({ name: "Launch Work", name_cn: "发布作品", eps: 12 });
    }
    if (url.includes("/anitabi/points/")) {
      const id = url.split("/anitabi/points/")[1] ?? "";
      if (failing.has(id)) return new Response("", { status: 503, headers: { "x-egress-response": "relayed-upstream", "retry-after": "0" } });
      if (!indices.has(id)) indices.set(id, indices.size);
      const spread = (indices.get(id) ?? 0) / 100;
      return relayedResponse([
        { id: "gate-" + id, name: "正門", lat: 34.6571 + spread, lng: 135.9486 + spread, ep: 1, s: 30 },
      ]);
    }
    throw new Error(`unexpected upstream url: ${url}`);
  });
  return { requested: () => requested };
}

/** The production launch seams with the clock pinned to one epoch. */
function depsAt(epochMs: number): LaunchSlotDependencies {
  return { ...productionLaunchDependencies(), nowMs: () => epochMs };
}

/** The durable status of one launch run row. */
async function runStatus(runId: string): Promise<string | null> {
  const { rows } = await pool.query("SELECT status FROM catalog_runs WHERE run_id = $1", [runId]);
  return (rows[0] as { status: string } | undefined)?.status ?? null;
}

/** Count the distinct launch-batch works that landed catalog rows. */
async function ingestedLaunchWorks(ids: readonly string[]): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM bangumi WHERE id = ANY($1) ORDER BY id",
    [[...ids]],
  );
  return rows.map((row) => row.id);
}

function assertNoThumbnailFetch(requested: readonly string[]): void {
  expect(requested.filter((url) => url.includes("/anitabi/thumb/"))).toEqual([]);
  expect(requested.filter((url) => url.includes("/anitabi/lite/"))).toEqual([]);
}

databaseDescribe("launch batch resume across UTC days", () => {
  it("continues after one persistent 503, never re-hammers the day, and fills only missing works the next day", async () => {
    await truncateCatalogPool(pool);
    const failing = new Set(LAUNCH_BATCH_A.slice(1, 2));
    const upstream = trackUpstream(failing);
    const dayOne = launchRunId("2026-12-28", "a");

    const first = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(SLOT_A_MS));
    const good = LAUNCH_BATCH_A.filter((id) => !failing.has(id));
    expect(first).toMatchObject({ attempted: 7, ingested: 6, failed: 1 });
    expect(upstream.requested().filter((url) => url.endsWith("/points/259"))).toHaveLength(2);
    expect(await ingestedLaunchWorks(LAUNCH_BATCH_A)).toEqual([...good].sort());
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set(good));
    expect(await runStatus(dayOne)).toBe("partial");
    const ledger = await pool.query<{ failures: unknown }>("SELECT failures FROM catalog_runs WHERE run_id = $1", [dayOne]);
    expect(ledger.rows[0]?.failures).toEqual([expect.objectContaining({ bangumiId: "259", stage: "fetch" })]);
    const dayOneRequests = upstream.requested().length;

    // The same UTC day never re-runs the slot, however many times cron delivers it.
    for (let delivery = 0; delivery < 2; delivery += 1) {
      const repeat = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(SLOT_A_MS));
      expect(repeat.attempted).toBe(0);
    }
    expect(upstream.requested().length).toBe(dayOneRequests);

    // The next UTC day's slot resumes, filling only the works still missing.
    failing.clear();
    const resumed = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(NEXT_SLOT_A_MS));
    expect(resumed.ingested).toBe(1);
    expect(await ingestedLaunchWorks(LAUNCH_BATCH_A)).toEqual([...LAUNCH_BATCH_A].sort());
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set(LAUNCH_BATCH_A));
    assertNoThumbnailFetch(upstream.requested());
  }, 120_000);
});

databaseDescribe("launch batch failure modes", () => {
  it("a work whose upstream answers zero points does not stop the batch", async () => {
    await truncateCatalogPool(pool);
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Empty Work" });
      if (url.includes("/anitabi/points/")) return relayedResponse([]);
      throw new Error(`unexpected upstream url: ${url}`);
    });

    const result = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(SLOT_A_MS));
    expect(result).toMatchObject({ attempted: 7, ingested: 0, failed: 7 });
    expect(await ingestedLaunchWorks(LAUNCH_BATCH_A)).toEqual([]);
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set());
  }, 120_000);

  it("a stuck running row never completes the day nor blocks the next day's fill", async () => {
    await truncateCatalogPool(pool);
    const upstream = trackUpstream();
    const dayOne = launchRunId("2026-12-28", "a");
    // The eviction simulation: the row is the live-running claim its holder
    // never settled — written directly, as the crash itself would leave it.
    await pool.query("INSERT INTO catalog_runs (run_id, status, started_at) VALUES ($1, 'running', now())", [dayOne]);

    const sameDay = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(SLOT_A_MS));
    expect(sameDay.attempted).toBe(0);
    expect(await ingestedLaunchWorks(LAUNCH_BATCH_A)).toEqual([]);

    const nextDay = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(NEXT_SLOT_A_MS));
    expect(nextDay.ingested).toBe(LAUNCH_BATCH_A.length);
    expect(await ingestedLaunchWorks(LAUNCH_BATCH_A)).toEqual([...LAUNCH_BATCH_A].sort());
    expect(upstream.requested().filter((url) => url.includes("/anitabi/points/"))).toHaveLength(LAUNCH_BATCH_A.length);
  }, 180_000);
});

databaseDescribe("the final launch run's persisted start stamp", () => {
  it("reads back as strict ISO-8601 UTC through the timestamptz codec, not Postgres display text", async () => {
    await truncateCatalogPool(pool);
    await pool.query(`INSERT INTO catalog_runs (run_id, status, started_at) VALUES
      ('launch-2026-12-28-c', 'complete', timestamptz '2026-12-28 12:17:03.456+00'),
      ('launch-2026-12-28-c-r10', 'complete', timestamptz '2026-12-28 12:17:03.456+00'),
      ('launch-2026-12-29-c-r02', 'complete', timestamptz '2026-12-29 12:17:00+00'),
      ('launch-2026-12-30-a', 'complete', timestamptz '2026-12-30 08:17:00+00')`);
    const latest = await readLatestLaunchRun(query);
    expect(latest?.runId).toBe("launch-2026-12-28-c-r10");
    expect(latest?.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);
    expect(latest?.startedAt.startsWith("2026-12-28T12:17:")).toBe(true);
  }, 60_000);
});
