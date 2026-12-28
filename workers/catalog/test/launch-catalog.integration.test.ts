/**
 * Integration suite for the launch first-fill pass (`src/scheduled/launch-catalog.ts`)
 * against the committed Prisma chain's schema: the durable run rows, per-work
 * verification, the batch-stop failure rule, duplicate-delivery convergence,
 * cross-day missing-work resume, and the whole-fill publication over an
 * in-memory object store. Upstream fetch responses are stubbed at the egress
 * service's own routes — no test reaches a real upstream.
 */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { CatalogPrisma } from "../src/db/prisma";
import {
  LAUNCH_BATCH_A,
  LAUNCH_BATCH_B,
  LAUNCH_WORK_IDS,
  launchRunId,
} from "../src/ingest/launch-works";
import {
  productionLaunchDependencies,
  runLaunchSlotPass,
  verifyLaunchWorks,
  type LaunchSlotDependencies,
} from "../src/scheduled/launch-catalog";
import { readPointer } from "../src/publish/pointer";
import {
  databaseDescribe,
  openPlaneSeams,
  truncateCatalogPool,
  type PlaneSeams,
} from "./integration-db";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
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
const SLOT_B_MS = Date.UTC(2026, 11, 28, 10, 17);
const SLOT_C_MS = Date.UTC(2026, 11, 28, 12, 17);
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

/** Record every fetch; fail the works in `failing` with an upstream refusal shape. */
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
      if (failing.has(id)) return jsonResponse({ error: "upstream 403" });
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
  it("stops the batch at the first failure, never re-hammers the day, and fills only missing works the next day", async () => {
    await truncateCatalogPool(pool);
    const failing = new Set(LAUNCH_BATCH_A.slice(1, 2));
    const upstream = trackUpstream(failing);
    const dayOne = launchRunId("2026-12-28", "a");

    const first = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(SLOT_A_MS));
    expect(first.ingested).toBe(1);
    expect(await ingestedLaunchWorks(LAUNCH_BATCH_A)).toEqual(LAUNCH_BATCH_A.slice(0, 1));
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set(LAUNCH_BATCH_A.slice(0, 1)));
    expect(["partial", "failed"]).toContain(await runStatus(dayOne));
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
    expect(resumed.ingested).toBe(LAUNCH_BATCH_A.length - 1);
    expect(await ingestedLaunchWorks(LAUNCH_BATCH_A)).toEqual([...LAUNCH_BATCH_A].sort());
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set(LAUNCH_BATCH_A));
    assertNoThumbnailFetch(upstream.requested());
  }, 120_000);
});

databaseDescribe("launch batch failure modes", () => {
  it("a work whose upstream answers zero points stops the batch without ingesting", async () => {
    await truncateCatalogPool(pool);
    stubFetch((url) => {
      if (url.includes("/v0/subjects/")) return jsonResponse({ name: "Empty Work" });
      if (url.includes("/anitabi/points/")) return relayedResponse([]);
      throw new Error(`unexpected upstream url: ${url}`);
    });

    const result = await runLaunchSlotPass(query, null, { egressSigningKey: stubEgressSigningKey() }, depsAt(SLOT_A_MS));
    expect(result.ingested).toBe(0);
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

databaseDescribe("launch batch ordering and whole-fill publication", () => {
  it("blocks B while A is incomplete, then publishes only after all 21 works verify", async () => {
    await truncateCatalogPool(pool);
    const upstream = trackUpstream();
    const key = { egressSigningKey: stubEgressSigningKey() };
    const objectStore = inMemoryObjectStore();

    // A and B on their slots; C is blocked until both are verified.
    await runLaunchSlotPass(query, objectStore.store, key, depsAt(SLOT_A_MS));
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set(LAUNCH_BATCH_A));
    const beforeB = upstream.requested().length;
    await runLaunchSlotPass(query, objectStore.store, key, depsAt(SLOT_C_MS));
    expect(upstream.requested().length).toBe(beforeB);
    expect(await runStatus(launchRunId("2026-12-28", "c"))).toBeNull();

    await runLaunchSlotPass(query, objectStore.store, key, depsAt(SLOT_B_MS));
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set([...LAUNCH_BATCH_A, ...LAUNCH_BATCH_B]));

    // After B but before C, the fill is partial: nothing is activated.
    const pointerBeforeC = await readPointer(objectStore.store);
    expect(pointerBeforeC.current).toBeNull();

    await runLaunchSlotPass(query, objectStore.store, key, depsAt(SLOT_C_MS));
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set(LAUNCH_WORK_IDS));
    const pointer = await readPointer(objectStore.store);
    expect(pointer.current).not.toBeNull();

    // A later slot verifies and replays the publication without spending one upstream fetch.
    const beforeReplay = upstream.requested().length;
    await runLaunchSlotPass(query, objectStore.store, key, depsAt(Date.UTC(2026, 11, 29, 10, 17)));
    expect(upstream.requested().length).toBe(beforeReplay);
    const afterReplay = await readPointer(objectStore.store);
    expect(afterReplay.current).toBe(pointer.current);
    assertNoThumbnailFetch(upstream.requested());
  }, 180_000);
});
