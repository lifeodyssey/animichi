import { describe, expect, it } from "vitest";
import {
  runDailyIngestWith, type RunPlan, type RunPolicy,
} from "../src/ingest/daily-run";
import { dailyPolicy } from "../src/operational-config";
import { DAILY_WORK_CAP } from "../src/cron-config";
import { inMemoryRunStore, type FakeRunRow } from "./fakes/in-memory-run-store";

/**
 * The daily run's work cap as a HARD bound on what one run id ever fetches.
 *
 * A run is retry-resumable by design (#1006 AC1): a partial run is retried with
 * the same stable run id, resuming past the works it already published. The cap
 * binds the RUN, not one attempt — a retry must deduct what earlier attempts
 * already ingested, or a drifting discovery inventory lets one day crawl past
 * the ceiling arithmetic `src/cron-config.ts` justifies to the upstream.
 *
 * The store is the in-memory implementation of the run-store contract
 * (`fakes/in-memory-run-store.ts`): the protocol under test is the real one.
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

/** The tiered inventory, with priority works ordered first the way a drifting inventory orders them. */
function tiered(ids: readonly string[], priority: readonly string[] = []): RunPlan["tiered"] {
  const ordered = [...priority, ...ids.filter((id) => !priority.includes(id))];
  return ordered.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null }));
}

function plan(runId: string, ids: readonly string[], workLimit: number, priority: readonly string[] = []): RunPlan {
  return {
    runId,
    epochMs: EPOCH,
    discovery: [],
    knownIds: new Set(ids),
    tiered: tiered(ids, priority),
    policy: policy(workLimit),
  };
}

/** A row as an earlier partial attempt left it: `works` published, status partial. */
function partialRow(works: readonly string[]): FakeRunRow {
  return {
    status: "partial",
    leaseKey: null,
    startedAtMs: EPOCH,
    published: Object.fromEntries(works.map((id) => [id, 1])),
    failures: [],
  };
}

describe("the work cap binds the run across retries, not one attempt", () => {
  it("a retry under a drifting inventory never carries the day past its cap", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-cap-a", partialRow(["p1", "p2", "p3"]));
    store.ingested.push("p1", "p2", "p3");

    // The inventory has drifted: enough new higher-priority works arrived that
    // the published ones fell out of the selection window entirely (a new
    // season's works enter the fast tier ahead of the historical sweep's).
    const drifted = ["n1", "n2", "n3", "n4", "n5"];
    const retried = await runDailyIngestWith(
      store.ports,
      plan("daily-cap-a", [...drifted, "p1", "p2", "p3", "w1"], 5, drifted),
    );

    expect(new Set(store.ingested).size).toBeLessThanOrEqual(5);
    expect(Object.keys(retried.published).length).toBeLessThanOrEqual(5);
  });

  it("a retry still spends the slots its published works did not use", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-cap-b", partialRow(["w1", "w2"]));
    store.ingested.push("w1", "w2");

    const retried = await runDailyIngestWith(store.ports, plan("daily-cap-b", ["w1", "w2", "w3"], 3));

    expect(store.ingested).toContain("w3");
    expect(new Set(store.ingested).size).toBe(3);
    expect(retried.status).toBe("complete");
  });
});

describe("the production daily policy's cap", () => {
  it("never ingests more works in one run than the single-source constant", async () => {
    const production = dailyPolicy();
    const ids = Array.from({ length: production.budget.workLimit + 25 }, (_, index) => `cap-${String(index)}`);
    const store = inMemoryRunStore(EPOCH, production.staleRunningMs);
    const thePlan: RunPlan = {
      runId: "daily-cap-prod",
      epochMs: EPOCH,
      discovery: [],
      knownIds: new Set(ids),
      tiered: tiered(ids),
      policy: production,
    };
    await runDailyIngestWith(store.ports, thePlan);

    expect(store.ingested.length).toBe(DAILY_WORK_CAP);
    expect(new Set(store.ingested).size).toBeLessThanOrEqual(DAILY_WORK_CAP);
  });
});
