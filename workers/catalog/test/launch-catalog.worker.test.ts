/**
 * SUT: the launch first-fill slot pass — `runLaunchSlotPass` in
 * `src/scheduled/launch-catalog.ts` over injected seams (fake-clock epochs,
 * in-memory verification/publish doubles), plus the manifest invariants in
 * `src/ingest/launch-works.ts`. The exactly-once claim lives INSIDE
 * `runBatch` as an atomic first insert, so the pass level never reads the
 * slot row: these tests pin the pass's orchestration shape, and the durable
 * claim race is the integration suite's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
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

/** Launch dependencies whose every seam answers emptiness; overrides per test. */
function launchDeps(overrides: Partial<LaunchSlotDependencies> = {}): LaunchSlotDependencies {
  return {
    verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(new Set<string>()),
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

describe("launch slot pass", () => {
  it("is a silent no-op outside the three slots", async () => {
    const deps = launchDeps({ nowMs: () => OFF_SLOT_MS });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(result).toEqual({ attempted: 0, ingested: 0, skipped: 0, failed: 0 });
    expect(deps.verifyWorks).not.toHaveBeenCalled();
    expect(deps.runBatch).not.toHaveBeenCalled();
  });

  it("binds the slot to the event's scheduled time, not the execution time", async () => {
    const deps = launchDeps({ nowMs: () => OFF_SLOT_MS });
    const clock = { eventMs: SLOT_B_MS, execMs: Date.UTC(2026, 11, 28, 10, 18, 30) };
    const verified = new Set([...LAUNCH_BATCH_A]);
    vi.mocked(deps.verifyWorks).mockResolvedValue(verified);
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
  it("leaves the exactly-once decision inside runBatch — the pass never reads the slot row", async () => {
    // A slot that already fired is declined by the atomic claim inside
    // runBatch; the pass hands the batch over without any read of its own,
    // so the two-deliveries-race has no check-then-act window.
    const declined = { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
    const deps = launchDeps({
      runBatch: vi.fn<LaunchSlotDependencies["runBatch"]>().mockResolvedValue(declined),
    });
    const result = await runLaunchSlotPass(query, null, {}, deps);
    expect(deps.runBatch).toHaveBeenCalledTimes(1);
    expect(result).toEqual(declined);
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

  it("does not publish a partial fill even when a batch just ran", async () => {
    const deps = launchDeps();
    await runLaunchSlotPass(query, {} as never, {}, deps);
    expect(deps.runBatch).toHaveBeenCalledTimes(1);
    expect(deps.publish).not.toHaveBeenCalled();
  });

  it("invokes publish for a whole fill and reports its refusal without throwing", async () => {
    // Explicit both ways: the pass MUST call publish once the fill is whole
    // (a skipped publish can no longer pass this test as a silent success),
    // and a refusal is logged rather than thrown or garbage-collected.
    const publish = vi.fn<LaunchSlotDependencies["publish"]>().mockResolvedValue({ status: "invalid", reason: "gate" });
    const deps = launchDeps({
      verifyWorks: vi.fn<LaunchSlotDependencies["verifyWorks"]>().mockResolvedValue(allVerified()),
      publish,
    });
    await expect(runLaunchSlotPass(query, {} as never, {}, deps)).resolves.toBeDefined();
    expect(publish).toHaveBeenCalledTimes(1);
    const [, , sourceRunId] = publish.mock.calls[0] ?? [];
    expect(sourceRunId).toBe("launch-2026-12-28-c");
    expect(deps.gc).not.toHaveBeenCalled();
  });
});
