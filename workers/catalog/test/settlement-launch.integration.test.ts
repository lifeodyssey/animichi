/**
 * Integration suite for `catalog_settlement` on the launch first-fill batches:
 * the batch letter and verified batch counts, batch C's activation proven
 * against the live pointer.
 */
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";
import { databaseDescribe } from "./integration-db";
import { LAUNCH_BATCH_A, LAUNCH_BATCH_B, LAUNCH_BATCH_C } from "../src/ingest/launch-works";
import {
  healthyUpstream, openLaunchPlane, onlySettlement, runLaunchSlot,
  SLOT_A_MS, SLOT_B_MS, SLOT_C_MS, truncateLaunchPlane,
} from "./settlement-launch-fixture";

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
    await runLaunchSlot(store, sink, SLOT_A_MS);
    await runLaunchSlot(store, sink, SLOT_B_MS);
    lines.length = 0;
    await runLaunchSlot(store, sink, SLOT_C_MS);
    const settlement = onlySettlement(lines);
    expect(settlement).toMatchObject({
      kind: "first_fill", batch: "C", runId: "launch-2026-12-28-c",
      committedWorks: 7, activated: true, failures: 0,
    });
    expect(settlement.sourceRunId).toBe("launch-2026-12-28-c");
    expect(settlement.snapshotId).toMatch(/^snap-launch-2026-12-28-c-/);
    expect(LAUNCH_BATCH_A.length + LAUNCH_BATCH_B.length + LAUNCH_BATCH_C.length).toBe(21);
  }, 240_000);
});
