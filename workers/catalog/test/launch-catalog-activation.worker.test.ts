/**
 * SUT: the launch slot pass's ACTIVATED publication settlement — the two
 * branches of `publishWhenWhole` in `src/scheduled/launch-catalog.ts` that
 * answer a pointer naming this run: a first activation (publish, read the
 * pointer back, then reclaim) and a replay that finds the release already
 * active (publish nothing, still reclaim) — at the final slot, whose run the
 * settlement scan binds to, and at an earlier slot, which leaves no scan at
 * all. The unactivated answers live in `launch-catalog.worker.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { LAUNCH_WORK_IDS } from "../src/ingest/launch-works";
import { runLaunchSlotPass, type LaunchSlotDependencies } from "../src/scheduled/launch-catalog";
import { manifestKey } from "../src/publish/snapshot-store";
import { POINTER_KEY, type SnapshotPointer } from "../src/publish/pointer";
import type { SnapshotManifest } from "../src/publish/manifest";
import type { ObjectStore, ObjectStoreEntry } from "../src/publish/object-store";
import type { PublishResult } from "../src/publish/snapshot";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";

/** The pass's Prisma seam; every launch dependency is injected, so nothing may reach it. */
const query = unreachableCatalogPrisma();

/** Monday 2026-12-28 12:17 UTC: slot C, the batch whose run the publication is keyed to. */
const SLOT_C_MS = Date.UTC(2026, 11, 28, 12, 17);

/** The same Monday 08:17 UTC: slot A, an earlier slot whose pass binds to no settlement scan. */
const SLOT_A_MS = Date.UTC(2026, 11, 28, 8, 17);
/** The final batch's run identity, exactly as `readFinalRun` answers it. */
const FINAL_RUN = { runId: "launch-2026-12-28-c", startedAt: "2026-12-28T12:17:00Z" };

/** The activated snapshot this run publishes, and the publish answer carrying it. */
const MANIFEST: SnapshotManifest = {
  schemaVersion: "1",
  snapshotId: "snap-1",
  sourceRunId: FINAL_RUN.runId,
  createdAt: FINAL_RUN.startedAt,
  objects: [],
  counts: { works: 21, points: 1, aliases: 0, series: 0, provenance: 1, media: 0 },
  compatibility: { min: "1", max: "1" },
};
const PUBLISHED: PublishResult = { status: "published", snapshot: MANIFEST, replayed: false };

/** Seed the store with the pointer plus its manifest, exactly as a real activation leaves it. */
async function activate(store: ObjectStore): Promise<void> {
  const pointer: SnapshotPointer = { current: MANIFEST.snapshotId, previous: null, gcBeforeMs: 0, recentTasks: [] };
  const json = (value: unknown): ObjectStoreEntry => ({
    body: new TextEncoder().encode(JSON.stringify(value)).slice().buffer,
    contentType: "application/json",
  });
  await store.put(POINTER_KEY, json(pointer));
  await store.put(manifestKey(MANIFEST.snapshotId), json(MANIFEST));
}

/** Dependencies for an already-whole fill: nothing may run upstream, and GC is observable. */
function launchDeps(overrides: Partial<LaunchSlotDependencies> = {}): LaunchSlotDependencies {
  return {
    verifyWorks: () => Promise.resolve(new Set(LAUNCH_WORK_IDS)),
    readFinalRun: () => Promise.resolve(FINAL_RUN),
    runBatch: () => {
      throw new Error("a whole fill must not run a batch");
    },
    publish: () => Promise.resolve(PUBLISHED),
    gc: vi.fn<LaunchSlotDependencies["gc"]>().mockResolvedValue(undefined),
    nowMs: () => SLOT_C_MS,
    ...overrides,
  };
}

describe("the launch slot pass's activated publication", () => {
  it("publishes, reads the activation back from the pointer, then reclaims", async () => {
    const { store } = inMemoryObjectStore();
    const publish = vi.fn<LaunchSlotDependencies["publish"]>(async (_query, target) => {
      await activate(target);
      return PUBLISHED;
    });
    const sink = vi.fn();
    const deps = launchDeps({ publish, telemetry: { environment: "production", sink } });
    const result = await runLaunchSlotPass(query, store, {}, deps);
    expect(sink).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"outcome":"publish_only"'));
    expect(publish).toHaveBeenCalledTimes(1);
    expect(deps.gc).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ outcome: "publish_only", activated: true });
  });

  it("a replay that finds the release already active publishes nothing and still reclaims", async () => {
    const { store } = inMemoryObjectStore();
    await activate(store);
    const publish = vi.fn<LaunchSlotDependencies["publish"]>().mockResolvedValue(PUBLISHED);
    const deps = launchDeps({ publish });
    const result = await runLaunchSlotPass(query, store, {}, deps);
    expect(publish).not.toHaveBeenCalled();
    expect(deps.gc).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ scan: { batch: "C", runId: FINAL_RUN.runId, missing: 0 } });
    expect(result.outcome).toBeUndefined();
  });
  it("a replay at an earlier slot reclaims and leaves no settlement scan behind", async () => {
    const { store } = inMemoryObjectStore();
    await activate(store);
    const publish = vi.fn<LaunchSlotDependencies["publish"]>().mockResolvedValue(PUBLISHED);
    const sink = vi.fn();
    const deps = launchDeps({ publish, nowMs: () => SLOT_A_MS, telemetry: { environment: "production", sink } });
    const result = await runLaunchSlotPass(query, store, {}, deps);
    expect(publish).not.toHaveBeenCalled();
    expect(deps.gc).toHaveBeenCalledTimes(1);
    expect(sink).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('"outcome":"skipped"'));
    expect(result).toMatchObject({ reason: "publish_already_active", attempted: 0, ingested: 0, skipped: 0, failed: 0 });
  });
});
