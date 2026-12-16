import { describe, expect, it } from "vitest";
import { runDailyIngestWith, type RunPlan, type RunPorts } from "../src/ingest/daily-run";
import { inMemoryRunStore } from "./fakes/in-memory-run-store";

/**
 * The stale-to-failed mark never drops a younger generation's failures.
 *
 * The boundary, scripted with explicit gates: at 08:00 retry B reads a row
 * stale since 01:00 — empty markers, empty ledger — and is frozen before its
 * mark. A takes the row over, publishes w1, fails w2's quality check and
 * records `partial` with [reclaim, quality]. C takes that row over and DIES
 * mid-ingest: the row stays `running` under C's lease. At 16:00 the store's
 * clock has carried C's lease past the staleness window, and B is released.
 *
 * A replacement ledger is what B read at 08:00: writing it would erase the
 * quality failure A recorded generations of the row later. The append-only
 * mark carries no ledger at all — it adds the reclaim entry to whatever the
 * row holds at execution time — so A's failure survives across both 6-hour
 * windows. The store implements the SQL contract; the statement's append
 * shape itself is pinned in run-store.worker.
 */

const EPOCH = 1_723_000_000_000;
const STALE_MS = 6 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

function planFor(runId: string, works: readonly string[], epochMs: number): RunPlan {
  return {
    runId,
    epochMs,
    discovery: [],
    knownIds: new Set(works),
    tiered: works.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null })),
    policy: {
      staleRunningMs: STALE_MS,
      tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
      newWorkCap: 50,
      keepHistory: 2,
      budget: { workLimit: 35, requestLimit: 10_000 },
    },
  };
}

/** A one-shot gate: `open` releases every waiter. */
function gate(): { open: () => void; wait: () => Promise<void> } {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  return { open: () => { release(); }, wait: () => waiting };
}

interface GenerationsRace {
  readonly store: ReturnType<typeof inMemoryRunStore>;
  readonly resultB: Awaited<ReturnType<typeof runDailyIngestWith>>;
  readonly w2Attempts: number;
}

/**
 * The boundary's interleaving itself: B reads the ancient row at 08:00 and is
 * frozen, A takes it over and records the quality failure, C takes that row
 * over and dies mid-ingest, and two staleness windows later B acts. w2's
 * failure is scripted to happen exactly once, in A's attempt.
 */
async function generationsRace(runId: string): Promise<GenerationsRace> {
  const store = inMemoryRunStore(EPOCH, STALE_MS);
  store.plant(runId, {
    status: "running",
    leaseKey: "lease-0100",
    startedAtMs: EPOCH - 7 * HOUR,
    published: {},
    failures: [],
  });
  // w2's quality failure is NOT reproducible — it happens once, in A's
  // attempt. If the ledger loses it, no retry will ever bring it back:
  // preservation and re-occurrence are different evidence.
  let w2Attempts = 0;
  const w2Once: RunPorts["ingestWork"] = (bangumiId, tier, budget) => {
    if (bangumiId !== "w2") return store.ports.ingestWork(bangumiId, tier, budget);
    w2Attempts += 1;
    return store.ports.ingestWork(bangumiId, tier, budget).then((outcome) =>
      w2Attempts === 1 ? { outcome: "pipelineFailed", stage: "quality", reason: "no coordinates" } : outcome);
  };
  const bHasRead = gate();
  const releaseB = gate();
  const portsB: RunPorts = {
    ...store.ports,
    ingestWork: w2Once,
    readRun: async (id) => {
      const row = await store.ports.readRun(id);
      bHasRead.open();
      return row;
    },
    markRunFailed: async (id) => {
      // B's stale verdict formed at 08:00 on the original row; it acts last.
      await releaseB.wait();
      await store.ports.markRunFailed(id);
    },
  };
  const b = runDailyIngestWith(portsB, planFor(runId, ["w1", "w2", "w3"], EPOCH));
  await bHasRead.wait();

  // A takes the row over: w1 publishes, w2 fails its quality check, partial.
  const a = await runDailyIngestWith({ ...store.ports, ingestWork: w2Once }, planFor(runId, ["w1", "w2"], EPOCH));
  expect(a.status).toBe("partial");

  // C takes the partial row over and dies mid-ingest: the row is running
  // under C's lease, carrying A's ledger — and will itself go stale.
  store.setClock(EPOCH + HOUR);
  const crashing: RunPorts = {
    ...store.ports,
    ingestWork: () => Promise.reject(new Error("worker evicted")),
  };
  const crashExit = await runDailyIngestWith(crashing, planFor(runId, ["w3"], EPOCH + HOUR))
    .then(() => "unexpectedly completed", (error: unknown) => error instanceof Error ? error.message : "unknown");
  expect(crashExit).toBe("worker evicted");
  expect(store.row(runId)?.status).toBe("running");

  // Two full staleness windows later B finally acts.
  store.setClock(EPOCH + 8 * HOUR);
  releaseB.open();
  return { store, resultB: await b, w2Attempts };
}

describe("the stale-to-failed mark is append-only across generations of the row", () => {
  it("a generations-old retry cannot erase a meanwhile attempt's quality failure", async () => {
    const { store, resultB, w2Attempts } = await generationsRace("daily-generations");

    // A's quality failure survived BOTH windows, and BOTH reclaims are on the
    // ledger in order — the second one is the cross-window evidence itself:
    // a mark that skips its append when a reclaim is already present would
    // still satisfy an unordered membership check.
    const failures = store.row("daily-generations")?.failures ?? [];
    expect(failures).toEqual([
      { stage: "reclaim", reason: "stale-reclaimed" },
      { bangumiId: "w2", stage: "quality", reason: "no coordinates" },
      { stage: "reclaim", reason: "stale-reclaimed" },
    ]);
    // B retried w2 — successfully, since the failure does not recur — so the
    // entry above can only be A's original record, preserved by the append.
    expect(resultB.published).toMatchObject({ w1: 1, w2: 1 });
    expect(w2Attempts).toBeGreaterThanOrEqual(2);
  });
});
