import { describe, expect, it } from "vitest";
import { runDailyIngestWith, type RunPlan, type RunPorts, type RunWorkOutcome } from "../src/ingest/daily-run";
import { canSpendWork } from "../src/ingest/budgets";
import { inMemoryRunStore } from "./fakes/in-memory-run-store";

/**
 * The concurrent stale takeover plans from the CLAIM's readback, not the read.
 *
 * The race, scripted with explicit gates rather than timing: retries A and B
 * both read the same stale running row, empty markers, empty ledger. A claims
 * it, ingests its 35-work inventory — the first work fails its quality check,
 * the other 34 publish — and records `partial`. Only then is B released.
 *
 * The old protocol planned B from its pre-claim read: a zero count, an empty
 * ledger, 35 fresh works to ingest — the day climbed to 69 distinct published
 * works (over twice the ceiling the upstream agreement prices) and the write
 * erased A's 34 markers and its quality failure. Planning from the claim's own
 * readback, B inherits the day's real accounting: the ledger is full, the cap
 * binds the RUN and not one attempt, so B re-ingests nothing of A's and admits
 * exactly the remaining one new work. The final row keeps A's 34 markers, the
 * quality failure and the reclaim entry.
 *
 * The store is the in-memory implementation of the SQL contract; the
 * statements themselves are pinned in run-store-fencing. No sleeps, no timing
 * assertions — every ordering below is guaranteed by a gate.
 */

const EPOCH = 1_723_000_000_000;
const STALE_MS = 15 * 60_000;

/** A's inventory: 35 works, the first of which fails its quality check. */
const A_WORKS = Array.from({ length: 35 }, (_, i) => "a" + String(i + 1));
/**
 * B's inventory: the same 35 plus 35 new season works. B's tiered list leads
 * with the season drift — the selection order is the caller's input, and the
 * race is about the COUNT B is allowed, not about which due work it prefers.
 */
const B_WORKS = [...A_WORKS, ...Array.from({ length: 35 }, (_, i) => "n" + String(i + 1))];
const B_TIERED_ORDER = [...Array.from({ length: 35 }, (_, i) => "n" + String(i + 1)), ...A_WORKS];

function policy(workLimit: number): RunPlan["policy"] {
  return {
    staleRunningMs: STALE_MS,
    tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
    newWorkCap: 50,
    keepHistory: 2,
    budget: { workLimit, requestLimit: 10_000 },
  };
}

function planFor(runId: string, works: readonly string[], tieredOrder: readonly string[] = works): RunPlan {
  return {
    runId,
    epochMs: EPOCH,
    discovery: [],
    knownIds: new Set(works),
    tiered: tieredOrder.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null })),
    policy: policy(35),
  };
}

/** A one-shot gate: `open` releases every waiter. */
function gate(): { open: () => void; wait: () => Promise<void> } {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  return { open: () => { release(); }, wait: () => waiting };
}

/** A's outcomes: the first work fails its quality check, the rest publish. */
function outcomeFor(bangumiId: string): RunWorkOutcome {
  if (bangumiId === "a1") return { outcome: "pipelineFailed", stage: "quality", reason: "no coordinates" };
  return { outcome: "ingested" };
}

interface RaceSetup {
  readonly store: ReturnType<typeof inMemoryRunStore>;
  readonly a: Promise<unknown>;
  readonly b: Promise<unknown>;
  readonly bIngested: string[];
}

/**
 * A and B over the exact dangerous interleaving: both read the stale row
 * before either marks it, B is frozen until A's record lands, then B proceeds
 * with its drifting inventory. The first-read happens-before edge is built by
 * holding A's mark until B's read has returned.
 */
function race(runId: string): RaceSetup {
  const store = inMemoryRunStore(EPOCH, STALE_MS);
  store.plant(runId, {
    status: "running",
    leaseKey: "dead-lease",
    startedAtMs: EPOCH - 60 * 60_000,
    published: {},
    failures: [],
  });
  const bHasRead = gate();
  const aIsDone = gate();
  const bIngested: string[] = [];

  const portsA: RunPorts = {
    ...store.ports,
    markRunFailed: async (id, failures) => {
      // Both attempts must read the same stale row before either proceeds.
      await bHasRead.wait();
      await store.ports.markRunFailed(id, failures);
    },
    ingestWork: async (bangumiId, tier, budget) => {
      if (!canSpendWork(budget)) return { outcome: "exhausted" };
      budget.spend({ work: 1, requests: 2 });
      store.ingested.push(bangumiId);
      return Promise.resolve(outcomeFor(bangumiId));
    },
  };
  const portsB: RunPorts = {
    ...store.ports,
    readRun: async (id) => {
      const row = await store.ports.readRun(id);
      bHasRead.open();
      return row;
    },
    markRunFailed: async (id, failures) => {
      // B's verdict formed on the pre-claim read; A must finish before B acts.
      await aIsDone.wait();
      await store.ports.markRunFailed(id, failures);
    },
    ingestWork: async (bangumiId, tier, budget) => {
      if (!canSpendWork(budget)) return { outcome: "exhausted" };
      budget.spend({ work: 1, requests: 2 });
      bIngested.push(bangumiId);
      store.ingested.push(bangumiId);
      return Promise.resolve(outcomeFor(bangumiId));
    },
  };

  const a = runDailyIngestWith(portsA, planFor(runId, A_WORKS)).then((result) => {
    aIsDone.open();
    return result;
  });
  return { store, a, b: runDailyIngestWith(portsB, planFor(runId, B_WORKS, B_TIERED_ORDER)), bIngested };
}

describe("a concurrent stale takeover inherits the row's authoritative accounting", () => {
  it("B consumes only the cap's remainder, never re-ingests A's works, and A's markers and failures survive", async () => {
    const { store, a, b, bIngested } = race("daily-ledger-race");

    const [resultA, resultB] = await Promise.all([a, b]);

    // A ran its inventory: 34 published, one quality failure → partial.
    expect(resultA).toMatchObject({ status: "partial" });
    // B planned from the readback: the day's ledger is 34 full, so of its 35
    // new works exactly the cap's remainder — one — was admitted. Never 35.
    expect(bIngested).toHaveLength(1);
    expect(bIngested[0]).toBe("n1");
    // No work A published was re-ingested.
    expect(bIngested.filter((id) => id.startsWith("a"))).toEqual([]);
    // The day's distinct successful ingestions never exceed the work cap.
    const distinct = new Set(store.ingested.filter((id) => id !== "a1"));
    expect(distinct.size).toBeLessThanOrEqual(35);
    // The final row keeps A's 34 markers plus B's one: the accounting the
    // retry overwrote wholesale in the unfixed protocol.
    const row = store.row("daily-ledger-race");
    expect(Object.keys(row?.published ?? {}).length).toBe(35);
    expect(row?.published.a2).toBeDefined();
    expect(row?.published.a35).toBeDefined();
    // A's quality failure and the reclaim entry survive B's write.
    const failures = row?.failures ?? [];
    expect(failures).toContainEqual({ bangumiId: "a1", stage: "quality", reason: "no coordinates" });
    expect(failures).toContainEqual({ stage: "reclaim", reason: "stale-reclaimed" });
    // B's own verdict is over its own selection, which published in full.
    expect(resultB).toMatchObject({ status: "complete" });
  });

  it("the pre-claim read no longer drives the plan: the readback does", async () => {
    // The differential pin: if the attempt planned from its initial read (the
    // old protocol) rather than the claim's readback, B would ingest all 35 of
    // its new works — the count below is the exact defect the race documents.
    const { store, a, b } = race("daily-ledger-pin");

    await Promise.all([a, b]);

    expect(store.ingested.filter((id) => id.startsWith("n"))).toHaveLength(1);
    expect(Object.keys(store.row("daily-ledger-pin")?.published ?? {}).length).toBe(35);
  });
});

describe("the insert-contention path obeys the same constraint", () => {
  it("two concurrent first attempts on an empty day produce exactly one owner", async () => {
    // No row exists for either attempt: both race to INSERT. The loser's
    // insert clashes on the unique key and its claim is false — the identical
    // not-owner outcome the reclaim path hands a loser — so it ingests
    // nothing and writes nothing. The readback constraint is trivially safe
    // here because a false claim plans nothing at all.
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    const works = ["c1", "c2"];

    const [first, second] = await Promise.all([
      runDailyIngestWith(store.ports, planFor("daily-insert-race", works)),
      runDailyIngestWith(store.ports, planFor("daily-insert-race", works)),
    ]);

    const statuses = [first, second].map((snapshot) => snapshot.status).sort();
    expect(statuses).toEqual(["complete", "running"]);
    expect(store.ingested).toEqual(["c1", "c2"]);
    expect(store.row("daily-insert-race")?.published).toEqual({ c1: 1, c2: 1 });
  });
});
