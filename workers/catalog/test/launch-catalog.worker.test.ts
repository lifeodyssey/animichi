import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
/**
 * SUT: the launch first-fill slot pass — `runLaunchSlotPass` in
 * `src/scheduled/launch-catalog.ts` over injected seams (fake-clock epochs,
 * in-memory verification/publish doubles), plus the manifest invariants in
 * `src/ingest/launch-works.ts`. The exactly-once claim lives INSIDE
 * `runBatch` as an atomic first insert, so the pass level never reads the
 * slot row: these tests pin the pass's orchestration shape, and the durable
 * claim race is the integration suite's.
 */
import { describe, expect, it, vi } from "vitest";
import { LAUNCH_BATCH_A, LAUNCH_BATCH_B, LAUNCH_WORK_IDS } from "../src/ingest/launch-works";
import {
  runLaunchSlotPass,
  type LaunchSlotDependencies,
} from "../src/scheduled/launch-catalog";
import type { PublishResult } from "../src/publish/snapshot";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";

/** The pass's Prisma seam; every launch dependency is injected, so nothing may reach it. */
const query = unreachableCatalogPrisma();

/** Monday 2026-12-28 UTC: the three slot instants and a non-slot one. */
const SLOT_A_MS = Date.UTC(2026, 11, 28, 8, 17);
const SLOT_B_MS = Date.UTC(2026, 11, 28, 10, 17);
const OFF_SLOT_MS = Date.UTC(2026, 11, 28, 9, 17);
const NEXT_DAY_SLOT_A_MS = Date.UTC(2026, 11, 29, 8, 17);

const PUBLISHED: PublishResult = {
  status: "published",
  replayed: false,
  snapshot: { snapshotId: "snap-1" } as unknown as Extract<PublishResult, { status: "published" }>["snapshot"],
};

/**
 * Launch dependencies whose every seam answers its empty shape. Mock budget:
 * only the two seams several tests assert are mocks; the rest are plain
 * fixture functions, and a test needing to observe one overrides it with a
 * `vi.fn()` of its own — no test ever creates more than three mocks.
 */
function launchDeps(overrides: Partial<LaunchSlotDependencies> = {}): LaunchSlotDependencies {
  return {
    verifyWorks: () => Promise.resolve(new Set<string>()),
    readFinalRun: () => Promise.resolve({ runId: "launch-2026-12-28-c", startedAt: "2026-12-28T12:17:00Z" }),
    runBatch: vi.fn<LaunchSlotDependencies["runBatch"]>().mockResolvedValue({ attempted: 7, ingested: 7, skipped: 0, failed: 0, claimed: true }),
    publish: () => Promise.resolve(PUBLISHED),
    gc: vi.fn<LaunchSlotDependencies["gc"]>().mockResolvedValue(undefined),
    nowMs: () => SLOT_A_MS,
    ...overrides,
  };
}

/** A verifyWorks mock answering one verified set, for the tests that assert or re-aim the seam. */
function verifyWorksMock(verified: ReadonlySet<string>) {
  return vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(verified);
}

/** A publish mock answering one outcome, for the tests that assert the publication seam. */
function publishMock(result: PublishResult) {
  return vi.fn<LaunchSlotDependencies["publish"]>().mockResolvedValue(result);
}

/** Every launch work id verified. */
function allVerified(): ReadonlySet<string> {
  return new Set(LAUNCH_WORK_IDS);
}

describe("launch slot pass", () => {
  it("is a silent no-op outside the three slots", async () => {
    const verifyWorks = verifyWorksMock(new Set<string>());
    const deps = launchDeps({ nowMs: () => OFF_SLOT_MS, verifyWorks });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(result).toEqual({ attempted: 0, ingested: 0, skipped: 0, failed: 0 });
    expect(verifyWorks).not.toHaveBeenCalled();
    expect(deps.runBatch).not.toHaveBeenCalled();
  });

  it("binds the slot to the event's scheduled time, not the execution time", async () => {
    const deps = launchDeps({
      nowMs: () => OFF_SLOT_MS,
      verifyWorks: () => Promise.resolve(new Set([...LAUNCH_BATCH_A])),
    });
    const clock = { eventMs: SLOT_B_MS, execMs: Date.UTC(2026, 11, 28, 10, 18, 30) };
    await runLaunchSlotPass(query, null, {}, deps, clock);
    const [, runId] = vi.mocked(deps.runBatch).mock.calls[0] ?? [];
    expect(runId).toBe("launch-2026-12-28-b");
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
    const deps = launchDeps({ nowMs: () => SLOT_B_MS, verifyWorks: () => Promise.resolve(verified) });
    await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).not.toHaveBeenCalled();
  });

  it("runs batch B once every batch A work verifies", async () => {
    const verified = new Set([...LAUNCH_BATCH_A]);
    const deps = launchDeps({ nowMs: () => SLOT_B_MS, verifyWorks: () => Promise.resolve(verified) });
    await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).toHaveBeenCalledTimes(1);
    const [, runId, missing] = vi.mocked(deps.runBatch).mock.calls[0] ?? [];
    expect(runId).toBe("launch-2026-12-28-b");
    expect(missing).toEqual(LAUNCH_BATCH_B);
  });
});

describe("launch slot resume keys", () => {
  it("a lost claim produces no scan at all — the winner's settlement is the run's only truth", async () => {
    // A slot that already fired is declined by the atomic claim inside
    // runBatch; the pass hands the batch over without any read of its own,
    // so the two-deliveries-race has no check-then-act window. The loser
    // reports zero counts and no scan: a scan bound to a run this pass
    // never executed would falsify the real attempt's line.
    const declined = { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
    const deps = launchDeps();
    vi.mocked(deps.runBatch).mockResolvedValue(declined);
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(result).toMatchObject({ ...declined, reason: "already_claimed" });
    expect(result.scan).toBeUndefined();
  });

  it("a batch gated on an incomplete prior batch produces no scan", async () => {
    // Batch B fires while batch A is incomplete: nothing ran, nothing may
    // settle — a scan here would read back a run row that does not exist.
    const verified = new Set([...LAUNCH_BATCH_A.slice(0, 3)]);
    const sink = vi.fn();
    const deps = launchDeps({ nowMs: () => SLOT_B_MS, verifyWorks: () => Promise.resolve(verified), telemetry: { environment: "production", sink } });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledWith(expect.stringContaining("prior_batch_incomplete"));
    expect(result.scan).toBeUndefined();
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
      verifyWorks: () => Promise.resolve(verified),
    });
    await runLaunchSlotPass(query, null, {}, deps);
    const [, , missing] = vi.mocked(deps.runBatch).mock.calls[0] ?? [];
    expect(missing).toEqual(LAUNCH_BATCH_A.slice(2));
  });
});

describe("launch slot publication", () => {
  it("withholds GC when publish reports success but no active pointer can be read back", async () => {
    const publish = publishMock(PUBLISHED);
    const deps = launchDeps({ verifyWorks: () => Promise.resolve(allVerified()), publish });
    await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, deps);
    expect(deps.runBatch).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(1);
    const [, , sourceRunId, createdAt] = publish.mock.calls[0] ?? [];
    expect(sourceRunId).toBe("launch-2026-12-28-c");
    expect(createdAt).toBe("2026-12-28T12:17:00Z");
    expect(deps.gc).not.toHaveBeenCalled();
  });

  it("does not publish a partial fill even when a batch just ran", async () => {
    const publish = publishMock(PUBLISHED);
    const deps = launchDeps({ publish });
    await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, deps);
    expect(deps.runBatch).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it("invokes publish for a whole fill and reports its refusal without throwing", async () => {
    // Explicit both ways: the pass MUST call publish once the fill is whole
    // (a skipped publish can no longer pass this test as a silent success),
    // and a refusal is logged rather than thrown or garbage-collected.
    const publish = publishMock({ status: "invalid", reason: "gate" });
    const deps = launchDeps({
      verifyWorks: () => Promise.resolve(allVerified()),
      publish,
    });
    const result = await runLaunchSlotPass(query, inMemoryObjectStore().store, {}, deps);
    expect(result).toMatchObject({ outcome: "publish_only", activated: false });
    expect(publish).toHaveBeenCalledTimes(1);
    const [, , sourceRunId] = publish.mock.calls[0] ?? [];
    expect(sourceRunId).toBe("launch-2026-12-28-c");
    expect(deps.gc).not.toHaveBeenCalled();
  });
});
