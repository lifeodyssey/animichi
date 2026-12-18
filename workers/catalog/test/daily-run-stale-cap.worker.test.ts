import { describe, expect, it } from "vitest";
import { runDailyIngestWith, type RunPlan, type RunPolicy } from "../src/ingest/daily-run";
import { inMemoryRunStore } from "./fakes/in-memory-run-store";

/**
 * The stale takeover keeps the run's published accounting (#1006 AC1).
 *
 * The scenario, on a fixed clock:
 *   06:00 — the day's run ingests 34 works; the 35th fetch fails. Partial.
 *   07:00 — a retry claims the row and dies mid-attempt, before recording
 *           anything. The row is left `running` with the 07:00 lease.
 *   14:00 — the season's inventory has drifted: 35 NEW works now lead the
 *           selection. The row's lease is past the staleness window, so this
 *           retry reclaims it as stale.
 *
 * The cap binds the run id: with the 34 markers carried through the takeover,
 * the day has exactly one slot left. Dropping them at the reclaim (the old
 * behavior) zeroed the count and let the retry fetch another 35 — 69 distinct
 * works in one day, twice the cap the upstream ceiling arithmetic justifies.
 */

const T06 = Date.parse("2026-08-14T06:00:00.000Z");
const T07 = Date.parse("2026-08-14T07:00:00.000Z");
const T14 = Date.parse("2026-08-14T14:00:00.000Z");
const STALE_MS = 6 * 60 * 60 * 1000;
const CAP = 35;

function policy(): RunPolicy {
  return {
    staleRunningMs: STALE_MS,
    tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
    newWorkCap: 50,
    keepHistory: 2,
    budget: { workLimit: CAP, requestLimit: 10_000 },
  };
}

function ids(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}${String(index + 1)}`);
}

function plan(runId: string, epochMs: number, ordered: readonly string[]): RunPlan {
  return {
    runId,
    epochMs,
    discovery: [],
    knownIds: new Set(ordered),
    tiered: ordered.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null })),
    policy: policy(),
  };
}

describe("a stale takeover after an abandoned retry", () => {
  it("carries the published markers through the reclaim, capping the day at its budget", async () => {
    const store = inMemoryRunStore(T06, STALE_MS);
    const morning = ids("w", CAP);
    store.script({ w35: { outcome: "fetchFailed", source: "anitabi", attempted: ["bangumi", "anitabi"], reason: "500" } });

    // 06:00 — 34 publish, w35's fetch fails: partial, 34 markers.
    const first = await runDailyIngestWith(store.ports, plan("daily-2026-08-14", T06, morning));
    expect(first.status).toBe("partial");
    expect(Object.keys(first.published).length).toBe(34);

    // 07:00 — the retry claims the row and dies before its first ingest.
    store.setClock(T07);
    store.restoreIngest();
    store.replaceIngest(() => Promise.reject(new Error("worker evicted")));
    await expect(runDailyIngestWith(store.ports, plan("daily-2026-08-14", T07, morning))).rejects.toThrow("worker evicted");
    expect(store.row("daily-2026-08-14")?.status).toBe("running");

    // 14:00 — the lease is stale and the inventory drifted: 35 season works lead.
    store.setClock(T14);
    store.restoreIngest();
    const drifted = [...ids("n", CAP), ...morning];
    const third = await runDailyIngestWith(store.ports, plan("daily-2026-08-14", T14, drifted));

    // The day's total distinct fetch count never exceeds the cap: the retry
    // had exactly one slot left, and it went to the drifted inventory's leader.
    expect(new Set(store.ingested).size).toBeLessThanOrEqual(CAP + 1);
    const retried = store.ingested.filter((id) => id.startsWith("n"));
    expect(retried).toEqual(["n1"]);
    expect(third.status).toBe("complete");
    expect(Object.keys(third.published).length).toBe(CAP);
    // The reclaim is on the row's ledger: the takeover recorded what it did.
    expect(store.row("daily-2026-08-14")?.failures).toContainEqual({ stage: "reclaim", reason: "stale-reclaimed" });
  });

  it("a stale row with no published accounting resumes as a fresh capped run", async () => {
    const store = inMemoryRunStore(T06, STALE_MS);
    store.plant("daily-x", {
      status: "running",
      leaseKey: "old-lease",
      startedAtMs: T06,
      published: {},
      failures: [],
    });
    store.setClock(T14);

    const result = await runDailyIngestWith(store.ports, plan("daily-x", T14, ids("f", 4)));

    expect(result.status).toBe("complete");
    expect(Object.keys(result.published).length).toBe(4);
  });
});
