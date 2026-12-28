/**
 * SUT: the normal-mode TTL/daily distinct-work coordination —
 * `selectTtlAdmission` in `src/ingest/daily-distinct.ts` and its wiring into
 * `runTtlJob` (`src/scheduled/cron-jobs.ts`). The shared egress ceiling admits
 * 35 distinct work ids per UTC day; the coordination exists so a pre-06:00
 * refresh cannot spend a slot the resumable 06:00 daily publication still
 * needs. The reserve the state carries IS the run's unspent budget — a
 * `partial` or `failed` run re-claims the same day key, so it is owed its
 * remaining works until it completes.
 */
import { describe, expect, it, vi } from "vitest";
import { TTL_BATCH_CAP } from "../src/cron-config";
import { EGRESS_DISTINCT_WORKS_PER_UTC_DAY } from "../src/ingest/daily-distinct";
import { selectTtlAdmission, type DistinctLedgerState } from "../src/ingest/ttl-admission";
import type { IngestResult } from "../src/ingest/ingest-bangumi";
import { runTtlJob, type TtlJobDependencies } from "../src/scheduled/cron-jobs";
import { unreachableCatalogPrisma } from "./fakes/fake-catalog-prisma";

const INGESTED: IngestResult = { status: "ingested", pointCount: 4 };
const query = unreachableCatalogPrisma();

/** A distinct-ledger state for the pure rule: the counted ids plus the daily run's unspent reserve. */
function state(distinctToday: readonly string[], reserveNeeded: number): DistinctLedgerState {
  return { distinctToday: new Set(distinctToday), reserveNeeded };
}

/** The full daily reserve: nothing settled yet, all 35 works of the cap still owed. */
const FULL_RESERVE = 35;

describe("selectTtlAdmission", () => {
  it("admits no new distinct work while the run's full reserve stands", () => {
    // Pre-settlement the reserve IS the run's whole unspent budget: 0 counted
    // plus 35 owed already fills the 35, so a refresh pass admits only ids the
    // day already counts — the original coordination contract.
    const admitted = selectTtlAdmission(["w1", "w2", "w3"], state([], FULL_RESERVE));
    expect(admitted).toEqual([]);
  });

  it("always admits a work the day already counts, whatever the reserve", () => {
    // `w1` costs nothing new and re-admits unconditionally; `w2` is a new id
    // the full reserve blocks — it waits for the run to settle.
    const admitted = selectTtlAdmission(["w1", "w2"], state(["w1"], FULL_RESERVE));
    expect(admitted).toEqual(["w1"]);
  });

  it("stops admitting new distinct works once the ceiling-plus-reserve is spent", () => {
    const counted = Array.from({ length: EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1 }, (_, index) => "old-" + String(index));
    const admitted = selectTtlAdmission(["new-1", "new-2", ...counted], state(counted, 0));
    expect(admitted).toEqual(["new-1", ...counted]);
  });

  it("counts the pass's own admissions against the remainder within one batch", () => {
    const counted = Array.from({ length: EGRESS_DISTINCT_WORKS_PER_UTC_DAY - 1 }, (_, index) => "old-" + String(index));
    const candidates = ["new-1", "new-2", "new-3"];
    const admitted = selectTtlAdmission(candidates, state(counted, 0));
    expect(admitted).toEqual(["new-1"]);
  });

  it("the reserve and the counted ids close the day together", () => {
    // 15 counted + 20 still owed by a partial run = 35: not one new id fits,
    // however much the raw count alone would suggest 20 slots are free.
    const counted = Array.from({ length: 15 }, (_, index) => "old-" + String(index));
    const admitted = selectTtlAdmission(["new-1"], state(counted, 20));
    expect(admitted).toEqual([]);
  });

  it("one slot remains when counted plus reserve is one short of the ceiling", () => {
    const counted = Array.from({ length: 14 }, (_, index) => "old-" + String(index));
    const admitted = selectTtlAdmission(["new-1", "new-2"], state(counted, 20));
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

  it("ingests nothing new once the counted ids plus the reserve fill the day", async () => {
    const counted = Array.from({ length: 15 }, (_, index) => "old-" + String(index));
    const deps = ttlDeps(["w1", "w2"], state(counted, 20));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(0);
    expect(deps.ingestBangumi).not.toHaveBeenCalled();
  });

  it("refreshes counted works first and blocks new ids the reserve does not leave room for", async () => {
    const counted = Array.from({ length: 15 }, (_, index) => "old-" + String(index));
    const deps = ttlDeps(["old-0", "w-new"], state(counted, 20));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(1);
    expect(deps.ingestBangumi).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.ingestBangumi).mock.calls[0]?.[1]).toBe("old-0");
  });

  it("resumes admitting new distinct works once the daily run completed", async () => {
    const deps = ttlDeps(["w1", "w2"], state([], 0));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(2);
    expect(deps.ingestBangumi).toHaveBeenCalledTimes(2);
  });

  it("keeps the batch cap binding after admission filtering", async () => {
    const stale = Array.from({ length: TTL_BATCH_CAP + 2 }, (_, index) => "w" + String(index));
    const deps = ttlDeps(stale, state([], 0));
    const result = await runTtlJob(query, deps);
    expect(result.attempted).toBe(TTL_BATCH_CAP);
  });
});
