import { describe, expect, it } from "vitest";
import { runDailyIngestWith, type RunPlan, type RunPorts } from "../src/ingest/daily-run";
import { inMemoryRunStore } from "./fakes/in-memory-run-store";

/**
 * The stale takeover is fenced: a slow loser never displaces a live owner.
 *
 * The race, scripted with explicit gates rather than timing: retries A and B
 * both read the same stale running row. A marks it failed, claims it and
 * starts ingesting. B's own mark — its stale verdict long since formed — is
 * deliberately held until AFTER A's claim. Unfenced, that mark turns A's fresh
 * row `failed`, B's claim then matches the not-running row, and both ingest
 * the day, each overwriting the other's completion. Fenced, B's mark matches
 * nothing — the row stopped being the stale running one when A claimed it — so
 * B loses at its own claim and the day has exactly one owner.
 *
 * The store is the in-memory implementation of the SQL contract
 * (`fakes/in-memory-run-store.ts`); the SQL shape itself is pinned in
 * run-store-fencing.worker.test.ts. No sleeps, no timing assertions.
 */

const EPOCH = 1_723_000_000_000;
const STALE_MS = 15 * 60_000;

function plan(runId: string, epochMs: number): RunPlan {
  return {
    runId,
    epochMs,
    discovery: [],
    knownIds: new Set(["w1"]),
    tiered: [{ bangumiId: "w1", tier: "high", lastIngestedAtMs: null }],
    policy: {
      staleRunningMs: STALE_MS,
      tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
      newWorkCap: 50,
      keepHistory: 2,
      budget: { workLimit: 10, requestLimit: 10_000 },
    },
  };
}

/** A one-shot gate: `open` releases every waiter. */
function gate(): { open: () => void; wait: () => Promise<void> } {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  return { open: () => { release(); }, wait: () => waiting };
}

interface Race {
  readonly a: Promise<unknown>;
  readonly b: Promise<unknown>;
}

/**
 * Two concurrent attempts over the scripted interleaving: B's stale mark is
 * held until A owns the row, and the winner's ingest is held until both claims
 * have resolved — so the dangerous ordering is guaranteed, not scheduled.
 */
function race(runId: string, epochMs: number): Race & { store: ReturnType<typeof inMemoryRunStore> } {
  const store = inMemoryRunStore(epochMs, STALE_MS);
  store.plant(runId, {
    status: "running",
    leaseKey: "dead-lease",
    startedAtMs: epochMs - 60 * 60_000,
    published: {},
    failures: [],
  });
  const aClaimed = gate();
  const bothClaimed = gate();
  let claims = 0;
  const counted = (ports: RunPorts): RunPorts => ({
    ...ports,
    beginRun: async (id) => {
      const lease = await ports.beginRun(id);
      claims += 1;
      if (lease !== false) aClaimed.open();
      if (claims === 2) bothClaimed.open();
      return lease;
    },
  });
  const winner: RunPorts = {
    ...counted(store.ports),
    ingestWork: async (bangumiId, tier, budget) => {
      await bothClaimed.wait();
      return store.ports.ingestWork(bangumiId, tier, budget);
    },
  };
  const loser: RunPorts = {
    ...counted(store.ports),
    markRunFailed: async (id, failures) => {
      await aClaimed.wait();
      await store.ports.markRunFailed(id, failures);
    },
  };
  return {
    store,
    a: runDailyIngestWith(winner, plan(runId, epochMs)),
    b: runDailyIngestWith(loser, plan(runId, epochMs)),
  };
}

describe("the stale takeover is fenced against a concurrent retry", () => {
  it("a loser observing the same stale row can neither re-mark it nor displace the winner", async () => {
    const { store, a, b } = race("daily-race", EPOCH);

    const [resultA, resultB] = await Promise.all([a, b]);

    // Exactly one attempt owned the day; the loser stopped at its claim.
    const outcomes = [resultA, resultB] as { status: string }[];
    expect(outcomes.filter((r) => r.status === "complete").length).toBe(1);
    expect(store.ingested.filter((id) => id === "w1").length).toBe(1);
    // The row carries exactly one terminal completion, written by the owner.
    const row = store.row("daily-race");
    expect(row?.status).toBe("complete");
    expect(row?.published).toEqual({ w1: 1 });
  });

  it("a fresh running row is skipped without a mark, a claim or an ingest", async () => {
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-claim", {
      status: "running",
      leaseKey: "live-lease",
      startedAtMs: EPOCH - 1000,
      published: {},
      failures: [],
    });

    const result = await runDailyIngestWith(store.ports, plan("daily-claim", EPOCH));

    expect(result.status).toBe("running");
    expect(store.ingested).toEqual([]);
    expect(store.row("daily-claim")?.leaseKey).toBe("live-lease");
  });
});
