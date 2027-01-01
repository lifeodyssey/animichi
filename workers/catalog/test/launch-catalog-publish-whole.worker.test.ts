/**
 * SUT: the post-fill publication of `runLaunchSlotPass` in
 * `src/scheduled/launch-catalog.ts` — a batch whose fill completes the 21-work
 * set publishes in the SAME pass that ingested it, and the settlement scan of
 * that pass still reports the works it started with as missing.
 */
import { describe, expect, it, vi } from "vitest";
import { LAUNCH_BATCH_A, LAUNCH_BATCH_B, LAUNCH_BATCH_C, LAUNCH_WORK_IDS } from "../src/ingest/launch-works";
import { runLaunchSlotPass, type LaunchSlotDependencies } from "../src/scheduled/launch-catalog";
import type { SnapshotManifest } from "../src/publish/manifest";
import type { PublishResult } from "../src/publish/snapshot";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

/** The pass's Prisma seam; every launch dependency is injected, so nothing may reach it. */
const query = unreachableCatalogPrisma();
/** Monday 2026-12-28 12:17 UTC: slot C, whose priors (A and B) this pass must find complete. */
const SLOT_C_MS = Date.UTC(2026, 11, 28, 12, 17);
/** The final batch's run identity, exactly as `readFinalRun` answers it. */
const FINAL_RUN = { runId: "launch-2026-12-28-c", startedAt: "2026-12-28T12:17:00Z" };
/** The snapshot this run publishes, and the publish answer carrying it. */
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
/** The works verified before this pass: batches A and B whole, batch C still missing. */
const PRIORS: ReadonlySet<string> = new Set([...LAUNCH_BATCH_A, ...LAUNCH_BATCH_B]);

/** Dependencies for a pass that fills the last batch: the second verification sees all 21 works. */
function launchDeps(publish: LaunchSlotDependencies["publish"]): LaunchSlotDependencies {
  return {
    verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>()
      .mockResolvedValueOnce(PRIORS)
      .mockResolvedValueOnce(new Set(LAUNCH_WORK_IDS)),
    readFinalRun: () => Promise.resolve(FINAL_RUN),
    runBatch: () =>
      Promise.resolve({ attempted: 7, ingested: 7, skipped: 0, failed: 0, claimed: true, runId: FINAL_RUN.runId }),
    publish,
    gc: vi.fn<LaunchSlotDependencies["gc"]>().mockResolvedValue(undefined),
    nowMs: () => SLOT_C_MS,
  };
}

describe("the launch slot pass's publication after its own fill", () => {
  it("publishes in the same pass once the fill completes all 21 works", async () => {
    const { store } = inMemoryObjectStore();
    const publish = vi.fn<LaunchSlotDependencies["publish"]>().mockResolvedValue(PUBLISHED);
    const result = await runLaunchSlotPass(query, store, {}, launchDeps(publish));
    // The seam is asserted by identity: a deep comparison would walk the
    // unreachable Prisma double and read its refusing builder.
    const [publishQuery, publishStore, sourceRunId, createdAt] = publish.mock.calls[0] ?? [];
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publishQuery).toBe(query);
    expect(publishStore).toBe(store);
    expect([sourceRunId, createdAt]).toEqual([FINAL_RUN.runId, FINAL_RUN.startedAt]);
    expect(result.claimed).toBe(true);
    expect(result.scan).toEqual({ batch: "C", runId: FINAL_RUN.runId, missing: 7, works: [...LAUNCH_BATCH_C] });
  });
});
