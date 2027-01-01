/**
 * Integration suite for `catalog_settlement` on the launch first-fill batches:
 * the batch letter and verified batch counts, batch C's activation proven
 * against the live pointer.
 */
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { databaseDescribe } from "./integration-db";
import { LAUNCH_BATCH_A, LAUNCH_BATCH_B, LAUNCH_BATCH_C } from "../src/ingest/launch-works";
import {
  healthyUpstream, launchQuery, openLaunchPlane, onlySettlement, runLaunchSlot, settlements,
  DAY2_SLOT_A_MS, DAY2_SLOT_C_MS, SLOT_A_MS, SLOT_B_MS, SLOT_C_MS, truncateLaunchPlane,
} from "./settlement-launch-fixture";
import { emitMirroredImport } from "./settlement-import-mirror";
import type { ObjectStore } from "../src/publish/object-store";

import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class WorkerEntrypoint {
    readonly ctx: unknown;
    readonly env: unknown;
    constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; }
  },
}));

let disposePlane: () => Promise<void>;
beforeAll(async () => { disposePlane = await openLaunchPlane(); }, 120_000);
beforeEach(() => truncateLaunchPlane());
afterAll(() => disposePlane());

/** The staging mirror: import the activated snapshot into an empty catalog and prove its settlement reports the production snapshot scope back. */
async function assertShadowMirror(store: ObjectStore, settlement: Record<string, unknown>): Promise<void> {
  await truncateLaunchPlane();
  const importLines: string[] = [];
  await emitMirroredImport(launchQuery(), store, importLines);
  const mirrored = onlySettlement(importLines);
  expect(mirrored).toMatchObject({
    kind: "import", imported: true, activated: true, committedWorks: settlement.snapshotWorks,
    snapshotWorks: settlement.snapshotWorks, snapshotPoints: settlement.snapshotPoints,
    snapshotProvenance: settlement.snapshotProvenance,
    snapshotId: settlement.snapshotId, sourceRunId: settlement.runId,
  });
}

/** Batch C's own settlement: the batch letter, its own seven committed works, the activation bound to its own run. */
function expectBatchCSettlement(settlement: Record<string, unknown>): void {
  expect(settlement).toMatchObject({
    kind: "first_fill", batch: "C", runId: "launch-2026-12-28-c",
    committedWorks: 7, activated: true, failures: 0,
    sourceRunId: "launch-2026-12-28-c",
  });
  expect(settlement.snapshotId).toMatch(/^snap-launch-2026-12-28-c-/);
  expect(LAUNCH_BATCH_A.length + LAUNCH_BATCH_B.length + LAUNCH_BATCH_C.length).toBe(21);
}

/** The whole-fill snapshot scope: the batch keeps its own seven while the 21-work snapshot's totals live in their own fields. */
function expectWholeFillScopes(settlement: Record<string, unknown>): void {
  expect(settlement.snapshotWorks).toBe(21);
  expect(settlement.snapshotPoints).toBe(21);
  expect(settlement.snapshotProvenance).toBeGreaterThanOrEqual(42);
}

/** Drive batch A and batch B in order; batch C is the caller's to run, so its lines stay separable. */
async function fillWholeCatalog(store: ReturnType<typeof inMemoryObjectStore>, sink: (line: string) => void): Promise<void> {
  await runLaunchSlot(store, sink, SLOT_A_MS);
  await runLaunchSlot(store, sink, SLOT_B_MS);
}

/** The day-2 batch-C publish retry's settlement: bound to the real committed run, verified counts, whole-fill snapshot scope. */
function expectDay2RetrySettlement(retry: Record<string, unknown>): void {
  expect(retry).toMatchObject({
    kind: "first_fill", batch: "C", runId: "launch-2026-12-28-c", utcDay: "2026-12-28",
    committedWorks: 7, activated: true, imported: false, failures: 0, scanned: true,
    snapshotWorks: 21, snapshotPoints: 21,
    sourceRunId: "launch-2026-12-28-c",
  });
  expect(String(retry.snapshotId)).toMatch(/^snap-launch-2026-12-28-c-/);
  expect(retry.snapshotProvenance).toBeGreaterThanOrEqual(42);
}

databaseDescribe("launch first-fill settlement", () => {
  it("batch A reports the letter, the batch-scoped counts and no activation", async () => {
    healthyUpstream();
    const lines: string[] = [];
    const store = inMemoryObjectStore();
    await runLaunchSlot(store, (line) => { lines.push(line); }, SLOT_A_MS);
    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({
      kind: "first_fill", batch: "A", runId: "launch-2026-12-28-a", utcDay: "2026-12-28",
      scanned: true, activated: false, imported: false, snapshotId: null, sourceRunId: null,
      committedWorks: 7, failures: 0,
    });
    expect(settlement.points).toBe(7);
    expect(settlement.provenance).toBeGreaterThanOrEqual(14);
  }, 120_000);

  it("batch C verifies the activation once the fill is whole", async () => {
    healthyUpstream();
    const lines: string[] = [];
    const store = inMemoryObjectStore();
    const sink = (line: string): void => { lines.push(line); };
    await fillWholeCatalog(store, sink);
    lines.length = 0;
    await runLaunchSlot(store, sink, SLOT_C_MS);
    const settlement = onlySettlement(lines);
    expectBatchCSettlement(settlement);
    expectWholeFillScopes(settlement);
    await assertShadowMirror(store.store, settlement);
  }, 240_000);

  it("day two: an already-filled batch emits no settlement, and batch C's publish retry settles against the committed run", async () => {
    healthyUpstream();
    const store = inMemoryObjectStore();
    const sinkLines: string[] = [];
    const sink = (line: string): void => { sinkLines.push(line); };
    await fillWholeCatalog(store, sink);
    await runLaunchSlot(store, sink, SLOT_C_MS);
    expect(settlements(sinkLines)).toHaveLength(3);
    expect(sinkLines.filter((line) => line.includes("catalog_launch_slot"))).toHaveLength(3);

    // Day two, batch A's slot: its seven are all committed, nothing runs —
    // and crucially no day-2 line may falsify the batch's settlement.
    sinkLines.length = 0;
    await runLaunchSlot(store, sink, DAY2_SLOT_A_MS);
    expect(settlements(sinkLines)).toEqual([]);
    expect(sinkLines).toEqual([expect.stringContaining("publish_already_active")]);

    // Day two, batch C's slot: the publish retry settles against the REAL
    // committed batch-C run — verified evidence, its own seven, whole-fill totals.
    await runLaunchSlot(store, sink, DAY2_SLOT_C_MS);
    expectDay2RetrySettlement(onlySettlement(sinkLines));
  }, 240_000);
});
