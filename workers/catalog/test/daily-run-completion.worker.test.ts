import { describe, expect, it } from "vitest";
import {
  runDailyIngestWith, type RunPlan, type RunPolicy, type RunWorkOutcome,
} from "../src/ingest/daily-run";
import { inMemoryRunStore, type FakeRunRow } from "./fakes/in-memory-run-store";

/**
 * The completion verdict is this attempt's own (#1006 AC6).
 *
 * A run is complete only when every work the cap-truncated selection handed
 * this attempt published. Markers an earlier attempt recorded are the day's
 * accounting — they spend the cap and skip re-ingest — but they never testify
 * for a selection they were not part of. Three boundary shapes pin the exact
 * verdict (prior markers outside the selection / current due / cap / outcomes):
 *
 *   2 / 3 / 35, all three selected succeed   → complete
 *   2 / 3 / 35, two of three fail their fetch → partial, never complete
 *   4 / 4 / 6,  both permitted fetches fail  → failed, never complete
 *
 * The old count comparison misreported every row — the first as `partial`
 * where the day was done, the second and third as `complete` — and a false
 * complete is not cosmetic: the publish gate reads it as authorization.
 */

const EPOCH = 1_723_000_000_000;
const STALE_MS = 15 * 60_000;

function policy(workLimit: number): RunPolicy {
  return {
    staleRunningMs: STALE_MS,
    tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
    newWorkCap: 50,
    keepHistory: 2,
    budget: { workLimit, requestLimit: 10_000 },
  };
}

function plan(runId: string, ordered: readonly string[], workLimit: number): RunPlan {
  return {
    runId,
    epochMs: EPOCH,
    discovery: [],
    knownIds: new Set(ordered),
    tiered: ordered.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null })),
    policy: policy(workLimit),
  };
}

function rowWith(published: readonly string[]): FakeRunRow {
  return {
    status: "partial",
    leaseKey: null,
    startedAtMs: EPOCH,
    published: Object.fromEntries(published.map((id) => [id, 1])),
    failures: [],
  };
}

const FETCH_FAILED: RunWorkOutcome = { outcome: "fetchFailed", source: "anitabi", attempted: ["bangumi", "anitabi"], reason: "500" };

describe("completion is the selected works' own outcome", () => {
  it("completes when every selected work publishes, whatever the prior accounting holds", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-verdict-a", rowWith(["old-1", "old-2"]));

    // old-1/old-2 are not in the inventory: due is exactly the three new works.
    const result = await runDailyIngestWith(store.ports, plan("daily-verdict-a", ["d1", "d2", "d3"], 35));

    expect(result.status).toBe("complete");
    expect(store.ingested).toEqual(["d1", "d2", "d3"]);
  });

  it("never completes when only one of three selected works publishes, even though the marker count would cover the window", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-verdict-b", rowWith(["old-1", "old-2"]));
    // Two of the three selected fetches fail: one of three succeeds — the
    // 1/3 boundary the description above names.
    store.script({ d2: FETCH_FAILED, d3: FETCH_FAILED });

    const result = await runDailyIngestWith(store.ports, plan("daily-verdict-b", ["d1", "d2", "d3"], 35));

    expect(result.status).toBe("partial");
    expect(result.published).toEqual({ "old-1": 1, "old-2": 1, d1: 1 });
  });

  it("a fully failed capped selection is failed, not complete", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-verdict-c", rowWith(["old-1", "old-2", "old-3", "old-4"]));
    // Four prior markers against a cap of six leave exactly two slots; both
    // selected fetches fail. Nothing about the day succeeded.
    store.script({ d1: FETCH_FAILED, d2: FETCH_FAILED });

    const result = await runDailyIngestWith(store.ports, plan("daily-verdict-c", ["d1", "d2", "d3", "d4"], 6));

    expect(result.status).toBe("failed");
    expect(store.ingested).toEqual(["d1", "d2"]);
  });

  it("an empty selection is complete: the day had nothing left to do", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-verdict-d", rowWith(["d1", "d2", "d3"]));

    const result = await runDailyIngestWith(store.ports, plan("daily-verdict-d", ["d1", "d2", "d3"], 35));

    expect(result.status).toBe("complete");
    expect(store.ingested).toEqual([]);
  });

  it("a selection cut short by the request budget is partial, not complete", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    const tight: RunPolicy = { ...policy(10), budget: { workLimit: 10, requestLimit: 3 } };
    const thePlan: RunPlan = { ...plan("daily-verdict-e", ["d1", "d2", "d3"], 10), policy: tight };

    const result = await runDailyIngestWith(store.ports, thePlan);

    expect(result.status).toBe("partial");
    expect(result.firstExhausted).toBe("request");
  });
});
