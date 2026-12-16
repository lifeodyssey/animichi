import { describe, expect, it } from "vitest";
import {
  runDailyIngestWith, type RunPlan, type RunPolicy, type RunPorts, type RunSnapshot,
} from "../src/ingest/daily-run";
import { dailyPolicy } from "../src/operational-config";
import { DAILY_WORK_CAP } from "../src/cron-config";

/**
 * The daily run's work cap as a HARD bound on what one run id ever fetches.
 *
 * A run is retry-resumable by design (#1006 AC1): a partial run is retried with
 * the same stable run id, resuming past the works it already published. The cap
 * binds the RUN, not one attempt — a retry must deduct what earlier attempts
 * already ingested, or a drifting discovery inventory lets one day crawl past
 * the ceiling arithmetic `src/cron-config.ts` justifies to the upstream.
 *
 * A narrower failure the same protocol owns: deducting published works BEFORE
 * capping the selection (instead of after) lets a retry whose published works
 * lead the tiered order starve its own cap — the remaining slots go unused.
 */

const EPOCH = 1_723_000_000_000;

function policy(workLimit: number): RunPolicy {
  return {
    staleRunningMs: 15 * 60_000,
    tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
    newWorkCap: 50,
    keepHistory: 2,
    budget: { workLimit, requestLimit: 10_000 },
  };
}

/** The tiered inventory, with any priority works ordered first the way a drifting inventory orders them. */
function tiered(ids: readonly string[], priority: readonly string[] = []): RunPlan["tiered"] {
  const ordered = [...priority, ...ids.filter((id) => !priority.includes(id))];
  return ordered.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null }));
}

interface Harness {
  ports: RunPorts;
  /** Every work ever ingested under the run id, across attempts. */
  ingested: string[];
  /** Persist the row a partial attempt left behind: `works` published, status partial. */
  leavePartial(works: readonly string[]): void;
}

/**
 * A faithful in-memory run row: beginRun claims it, recordRun persists the
 * snapshot, ingestWork charges the budget the way `ingestRunWork` does — one
 * work, two requests, an `ingested` outcome. `ingested` tracks the day across
 * attempts, because the ceiling binds the run id, not one invocation.
 */
function harness(): Harness {
  const ingested: string[] = [];
  let row: RunSnapshot | null = null;
  const ports: RunPorts = {
    readRun: () => Promise.resolve(row),
    beginRun: () => Promise.resolve(EPOCH),
    recordRun: (_id, snapshot) => { row = snapshot; return Promise.resolve(); },
    ingestWork: (bangumiId, _tier, budget) => {
      budget.spend({ work: 1, requests: 2 });
      ingested.push(bangumiId);
      return Promise.resolve({ outcome: "ingested" });
    },
    cleanup: () => Promise.resolve(0),
    markRunFailed: () => Promise.resolve(),
  };
  return {
    ports,
    ingested,
    leavePartial: (works) => {
      ingested.push(...works);
      row = {
        status: "partial",
        targets: null,
        sources: {},
        budgetUsed: { workUsed: works.length, requestUsed: works.length * 2 },
        firstExhausted: null,
        failures: [],
        published: Object.fromEntries(works.map((id) => [id, 1])),
        startedAtMs: EPOCH,
      };
    },
  };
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

describe("the work cap binds the run across retries, not one attempt", () => {
  it("a retry under a drifting inventory never carries the day past its cap", async () => {
    const h = harness();
    // First attempt: 3 of the 5-cap published before it ended partial.
    h.leavePartial(["p1", "p2", "p3"]);

    // Retry: the inventory has drifted — enough new higher-priority works
    // arrived that the published ones fell out of the selection window
    // entirely (a new season's works enter the fast tier ahead of the
    // historical sweep's).
    const retried = await runDailyIngestWith(
      h.ports,
      plan("daily-cap-a", ["n1", "n2", "n3", "n4", "n5", "p1", "p2", "p3", "w1"], 5, ["n1", "n2", "n3", "n4", "n5"]),
    );

    expect(new Set(h.ingested).size).toBeLessThanOrEqual(5);
    expect(Object.keys(retried.published).length).toBeLessThanOrEqual(5);
  });

  it("a retry still spends the slots its published works did not use", async () => {
    const h = harness();
    // 2 of the 3-cap published; the third work never got its slot.
    h.leavePartial(["w1", "w2"]);

    const retried = await runDailyIngestWith(h.ports, plan("daily-cap-b", ["w1", "w2", "w3"], 3));

    expect(h.ingested).toContain("w3");
    expect(new Set(h.ingested).size).toBe(3);
    expect(retried.status).toBe("complete");
  });
});

describe("the production daily policy's cap", () => {
  it("never ingests more works in one run than the single-source constant", async () => {
    const production = dailyPolicy();
    const ids = Array.from({ length: production.budget.workLimit + 25 }, (_, index) => `cap-${String(index)}`);
    const h = harness();
    const thePlan: RunPlan = {
      runId: "daily-cap-prod",
      epochMs: EPOCH,
      discovery: [],
      knownIds: new Set(ids),
      tiered: tiered(ids),
      policy: production,
    };
    await runDailyIngestWith(h.ports, thePlan);

    expect(h.ingested.length).toBe(DAILY_WORK_CAP);
    expect(new Set(h.ingested).size).toBeLessThanOrEqual(DAILY_WORK_CAP);
  });
});
