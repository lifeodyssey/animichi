/**
 * Integration suite for the launch whole-fill publication over an in-memory
 * object store: the batches gate in order, nothing activates before all 21
 * works verify, and a later slot replays the publication with zero upstream
 * spend. Shares the pass-level harness of `launch-catalog.integration.test.ts`.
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
  type LaunchSlotDependencies,
} from "../src/scheduled/launch-catalog";
import { verifyLaunchWorksMerged as verifyLaunchWorks } from "../src/publish/launch-verify";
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

function assertNoThumbnailFetch(requested: readonly string[]): void {
  expect(requested.filter((url) => url.includes("/anitabi/thumb/"))).toEqual([]);
  expect(requested.filter((url) => url.includes("/anitabi/lite/"))).toEqual([]);
}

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

    await runLaunchSlotPass(query, null, key, depsAt(SLOT_C_MS));
    const calls = upstream.requested().length;
    const runs = () => pool.query("SELECT run_id FROM catalog_runs ORDER BY run_id");
    const before = await runs();
    const gc = vi.fn(productionLaunchDependencies().gc);
    const replay = await runLaunchSlotPass(query, objectStore.store, key, { ...depsAt(SLOT_C_MS), gc });
    expect(gc).toHaveBeenCalledTimes(1);
    expect(replay).toMatchObject({ outcome: "publish_only", activated: true, scan: { runId: "launch-2026-12-28-c" } });
    expect((await runs()).rows).toEqual(before.rows);
    expect(upstream.requested()).toHaveLength(calls);
    expect(await verifyLaunchWorks(query, LAUNCH_WORK_IDS)).toEqual(new Set(LAUNCH_WORK_IDS));
    const pointer = await readPointer(objectStore.store);
    expect(pointer.current).not.toBeNull();

    // A later slot verifies and replays the publication without spending one upstream fetch.
    const beforeReplay = upstream.requested().length;
    const publish = vi.fn(productionLaunchDependencies().publish);
    const replayGc = vi.fn(productionLaunchDependencies().gc);
    await runLaunchSlotPass(query, objectStore.store, key, { ...depsAt(Date.UTC(2026, 11, 29, 10, 17)), publish, gc: replayGc });
    expect(publish).not.toHaveBeenCalled();
    // An already-active replay still reclaims: the pass that activated may have
    // stopped before its own GC, and nothing else would ever sweep those objects.
    expect(replayGc).toHaveBeenCalledTimes(1);
    expect(upstream.requested().length).toBe(beforeReplay);
    const afterReplay = await readPointer(objectStore.store);
    expect(afterReplay.current).toBe(pointer.current);
    assertNoThumbnailFetch(upstream.requested());
  }, 180_000);
});
