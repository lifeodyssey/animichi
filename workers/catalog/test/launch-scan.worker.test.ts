/**
 * SUT: the launch slot pass's settlement scan record — WHEN a scan exists at
 * all, and which run id its readback binds to. An already-filled batch's
 * later-day slot never invents a settlement for a day that never ran; a
 * batch-C publish retry binds to the real committed run so the re-activation
 * is observable against real evidence.
 */
import { describe, expect, it } from "vitest";
import { LAUNCH_BATCH_A, LAUNCH_BATCH_C, LAUNCH_WORK_IDS } from "../src/ingest/launch-works";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { runLaunchSlotPass } from "../src/scheduled/launch-catalog";
import type { PublishResult } from "../src/publish/snapshot";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";
import type { LaunchSlotDependencies } from "../src/scheduled/launch-catalog";

const query = unreachableCatalogPrisma();
const NEXT_DAY_SLOT_A_MS = Date.UTC(2026, 11, 29, 8, 17);
const SLOT_C_MS = Date.UTC(2026, 11, 28, 12, 17);
const NEXT_DAY_SLOT_C_MS = Date.UTC(2026, 11, 29, 12, 17);

const PUBLISHED: PublishResult = {
  status: "published",
  replayed: true,
  snapshot: { snapshotId: "snap-1" } as unknown as Extract<PublishResult, { status: "published" }>["snapshot"],
};

function scanDeps(overrides: Partial<LaunchSlotDependencies>): LaunchSlotDependencies {
  return {
    verifyWorks: () => Promise.resolve(new Set<string>()),
    readFinalRun: () => Promise.resolve({ runId: "launch-2026-12-28-c-r2", startedAt: "2026-12-28T12:17:00Z" }),
    runBatch: () => Promise.resolve({ attempted: 0, ingested: 0, skipped: 0, failed: 0, claimed: true }),
    publish: () => Promise.resolve(PUBLISHED),
    gc: () => Promise.resolve(undefined),
    nowMs: () => NEXT_DAY_SLOT_A_MS,
    ...overrides,
  };
}

describe("launch slot settlement scans", () => {
  it("an already-filled batch's later-day slot leaves no scan record at all", async () => {
    const verified = new Set([...LAUNCH_BATCH_A]);
    const lines: string[] = [];
    const telemetry = { environment: "production" as const, sink: (line: string) => { lines.push(line); } };
    const deps = scanDeps({ verifyWorks: () => Promise.resolve(verified), telemetry });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(lines).toEqual([expect.stringContaining("nothing_missing")]);
    expect(result.scan).toBeUndefined();
  });

  it("a partial batch's later-day slot still scans the day+slot run it claims", async () => {
    const verified = new Set([...LAUNCH_BATCH_A.slice(0, 3)]);
    const deps = scanDeps({
      verifyWorks: () => Promise.resolve(verified),
      runBatch: () => Promise.resolve({ attempted: 4, ingested: 4, failed: 0, skipped: 0, claimed: true, runId: "launch-2026-12-29-a-r2" }),
    });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(result.scan).toMatchObject({ batch: "A", runId: "launch-2026-12-29-a-r2", missing: 4 });
  });

  it("a batch C publish retry binds the scan to the committed final run, not the retry day", async () => {
    const all = new Set(LAUNCH_WORK_IDS);
    const deps = scanDeps({ nowMs: () => NEXT_DAY_SLOT_C_MS, verifyWorks: () => Promise.resolve(all) });
    const result = await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, deps);
    expect(result.scan).toMatchObject({ batch: "C", runId: "launch-2026-12-28-c-r2", missing: 0 });
  });

  it("batch C filled while another batch is incomplete leaves no scan and no publish", async () => {
    // Batch C's own seven are all committed, but batch B is not: the fill is
    // not whole, there is no publication to retry, and a filled batch never
    // invents a settlement for a day that ran nothing.
    const verified = new Set(LAUNCH_BATCH_A.concat(LAUNCH_BATCH_C));
    const deps = scanDeps({ nowMs: () => SLOT_C_MS, verifyWorks: () => Promise.resolve(verified) });
    const result = await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, deps);
    expect(result.scan).toBeUndefined();
  });

  it("a whole fill without a snapshot store publishes nothing and binds no retry scan", async () => {
    // The publication guard's first refusal: no store configured — the scan
    // has no committed run to bind because publication could not run at all.
    const all = new Set(LAUNCH_WORK_IDS);
    const deps = scanDeps({ nowMs: () => SLOT_C_MS, verifyWorks: () => Promise.resolve(all) });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(result.scan).toBeUndefined();
  });

  it("a whole fill whose final run row never committed publishes nothing and binds no retry scan", async () => {
    // The second refusal: the store exists but batch C's row does not — the
    // publication key is unknown, and a scan binding nothing must not exist.
    const all = new Set(LAUNCH_WORK_IDS);
    const deps = scanDeps({
      nowMs: () => SLOT_C_MS,
      verifyWorks: () => Promise.resolve(all),
      readFinalRun: () => Promise.resolve(null),
    });
    const result = await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, deps);
    expect(result.scan).toBeUndefined();
    expect(result.outcome).toBe("no_final_run");
  });
});
