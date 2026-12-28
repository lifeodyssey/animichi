/**
 * SUT: the normal-mode TTL/daily distinct-work coordination —
 * `selectTtlAdmission` in `src/ingest/daily-distinct.ts` and its wiring into
 * `runTtlJob` (`src/scheduled/cron-jobs.ts`). The shared egress ceiling admits
 * 35 distinct work ids per UTC day; the coordination exists so a pre-06:00
 * refresh cannot spend a slot the 06:00 daily publication still needs.
 */
import { describe, expect, it, vi } from "vitest";
import { TTL_BATCH_CAP } from "../src/cron-config";
import { EGRESS_DISTINCT_WORKS_PER_UTC_DAY, selectTtlAdmission, type DistinctLedgerState } from "../src/ingest/daily-distinct";
import type { IngestResult } from "../src/ingest/ingest-bangumi";
import { runTtlJob, type TtlJobDependencies } from "../src/scheduled/cron-jobs";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";

const INGESTED: IngestResult = { status: "ingested", pointCount: 4 };
const query = unreachableCatalogPrisma();

/** A distinct-ledger state for the pure rule. */
function state(distinctToday: readonly string[], dailyRunSettled: boolean): DistinctLedgerState {
  return { distinctToday: new Set(distinctToday), dailyRunSettled };
}

describe("selectTtlAdmission", () => {
  it("admits no new distinct work while the daily run has not settled", () => {
    const admitted = selectTtlAdmission(["w1", "w2", "w3"], state([], false));
    expect(admitted).toEqual([]);
  });

  it("always admits a work the day already counts, even before the run settles", () => {
    const admitted = selectTtlAdmission(["w1", "w2"], state(["w1"], false));
    expect(admitted).toEqual(["w1"]);
  });

  it("spends the post-settlement remainder in batch order", () => {
    const admitted = selectTtlAdmission(["w1", "w2", "w3"], state([], true));
    expect(admitted).toEqual(["w1", "w2", "w3"]);
  });

  it("stops admitting new distinct works once the day is spent", () => {
    const spent = Array.from({ length: EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1 }, (_, index) => "old-" + String(index));
    const admitted = selectTtlAdmission(["new-1", "new-2", ...spent], state(spent, true));
    expect(admitted).toEqual(["new-1", ...spent]);
  });

  it("counts the pass's own admissions against the remainder within one batch", () => {
    const spent = Array.from({ length: EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1 }, (_, index) => "old-" + String(index));
    const candidates = ["new-1", "new-2", "new-3"];
    const admitted = selectTtlAdmission(candidates, state(spent, true));
    expect(admitted).toEqual(["new-1"]);
  });
});

describe("runTtlJob distinct-work coordination", () => {
  function ttlDeps(stale: readonly string[], ledger: DistinctLedgerState): TtlJobDependencies {
    return {
      listStaleBangumiIds: vi.fn<TtlJobDependencies["listStaleBangumiIds"]>().mockResolvedValue(stale),
      ingestBangumi: vi.fn<TtlJobDependencies["ingestBangumi"]>().mockResolvedValue(INGESTED),
      distinctLedger: vi.fn<NonNullable<TtlJobDependencies["distinctLedger"]>>().mockResolvedValue(ledger),
    };
  }

  it("ingests nothing new before the daily run settles", async () => {
    const deps = ttlDeps(["w1", "w2"], state([], false));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(0);
    expect(deps.ingestBangumi).not.toHaveBeenCalled();
  });

  it("still refreshes works the day already counts before 06:00", async () => {
    const deps = ttlDeps(["w1", "w2"], state(["w1"], false));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(1);
    expect(deps.ingestBangumi).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.ingestBangumi).mock.calls[0]?.[1]).toBe("w1");
  });

  it("resumes admitting new distinct works once the daily run is terminal", async () => {
    const deps = ttlDeps(["w1", "w2"], state([], true));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(2);
    expect(deps.ingestBangumi).toHaveBeenCalledTimes(2);
  });

  it("keeps the batch cap binding after admission filtering", async () => {
    const stale = Array.from({ length: TTL_BATCH_CAP + 2 }, (_, index) => "w" + String(index));
    const deps = ttlDeps(stale, state([], true));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(TTL_BATCH_CAP);
  });
});
