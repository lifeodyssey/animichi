import { describe, expect, it } from "vitest";
import { runDailyIngestWith, type RunPlan, type RunPorts } from "../src/ingest/daily-run";
import { publishAfterRun } from "../src/publish/daily-snapshot";
import type { PublishResult } from "../src/publish/snapshot";
import { inMemoryRunStore } from "./fakes/in-memory-run-store";
import { inMemoryObjectStore } from "./fakes/in-memory-object-store";

/**
 * A lost lease is not a completion: the fenced write answering zero rows must
 * never reach the publish gate as `complete`.
 *
 * The interleaving, scripted with explicit gates: the zombie attempt claims
 * the day's row and pauses at its terminal write. A second retry finds the
 * zombie's lease stale, reclaims the row, fails its own work and records
 * `failed`. The zombie resumes: its fenced write matches nothing — the row no
 * longer carries its lease — so its attempt is NOT the run. Before the fence
 * reported the hit, the zombie answered its own local `complete` anyway, and
 * the real publish gate read that as authorization: a snapshot published for a
 * day the database recorded as failed.
 *
 * With the hit threaded back, the zombie answers the row's authoritative
 * state — the second retry's `failed` — and the publish task count stays zero.
 * No sleeps: every ordering below is guaranteed by a gate.
 */

const EPOCH = 1_723_000_000_000;
const STALE_MS = 15 * 60_000;

function policy(): RunPlan["policy"] {
  return {
    staleRunningMs: STALE_MS,
    tierIntervals: { high: 86_400_000, medium: 604_800_000, low: 2_592_000_000 },
    newWorkCap: 50,
    keepHistory: 2,
    budget: { workLimit: 35, requestLimit: 10_000 },
  };
}

function planFor(runId: string, works: readonly string[], epochMs: number = EPOCH): RunPlan {
  return {
    runId,
    epochMs,
    discovery: [],
    knownIds: new Set(works),
    tiered: works.map((bangumiId) => ({ bangumiId, tier: "high" as const, lastIngestedAtMs: null })),
    policy: policy(),
  };
}

/** A one-shot gate: `open` releases every waiter. */
function gate(): { open: () => void; wait: () => Promise<void> } {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  return { open: () => { release(); }, wait: () => waiting };
}

interface ZombieRace {
  readonly store: ReturnType<typeof inMemoryRunStore>;
  readonly zombieSnapshot: Awaited<ReturnType<typeof runDailyIngestWith>>;
  readonly winnerSnapshot: Awaited<ReturnType<typeof runDailyIngestWith>>;
}

/**
 * The lost-lease interleaving itself: the zombie claims and freezes at its
 * terminal write, the clock moves past the staleness threshold, the retry
 * reclaims, fails its own work and records, then the zombie's write resumes
 * into a row that no longer carries its lease.
 */
async function zombieRace(runId: string): Promise<ZombieRace> {
  const store = inMemoryRunStore(EPOCH, STALE_MS);
  store.plant(runId, {
    status: "running",
    leaseKey: "ancient-lease",
    startedAtMs: EPOCH - 60 * 60_000,
    published: {},
    failures: [],
  });
  const zombiePaused = gate();
  const winnerDone = gate();
  const zombiePorts: RunPorts = {
    ...store.ports,
    recordRun: async (id, snapshot, lease) => {
      // Everything the zombie attempts is done; hold only its terminal write.
      zombiePaused.open();
      await winnerDone.wait();
      return store.ports.recordRun(id, snapshot, lease);
    },
  };
  const zombie = runDailyIngestWith(zombiePorts, planFor(runId, ["z1"]));
  // The zombie owns the row and is frozen at its write; the retry's row is
  // stale only after the threshold, so the clock moves past it. Both clock
  // moves are deterministic steps of the scripted store, not wall time.
  await zombiePaused.wait();
  store.setClock(EPOCH + 8 * 60 * 60_000);
  store.script({ z1: { outcome: "fetchFailed", source: "bangumi", attempted: ["bangumi"] as const, reason: "500" } });
  const winnerSnapshot = await runDailyIngestWith(store.ports, planFor(runId, ["z1"], EPOCH + 8 * 60 * 60_000));
  winnerDone.open();
  const zombieSnapshot = await zombie;
  return { store, zombieSnapshot, winnerSnapshot };
}

describe("a fenced write matching zero rows never reaches the publish gate as complete", () => {
  it("the zombie's lost write answers the row's authoritative state and publishes nothing", async () => {
    const { store, zombieSnapshot, winnerSnapshot } = await zombieRace("daily-lost");
    const publishCalls: string[] = [];
    const publishedResults: PublishResult[] = [];

    // The zombie's own attempt succeeded — z1 ingests cleanly by default —
    // yet its answer is NOT the complete it computed: the write hit nothing,
    // so the answer is the row's authoritative state, the winner's failed.
    expect(zombieSnapshot.status).toBe("failed");
    expect(store.row("daily-lost")?.status).toBe("failed");

    // The real publish gate over both outcomes: nothing is publishable.
    const { store: objects } = inMemoryObjectStore();
    for (const snapshot of [zombieSnapshot, winnerSnapshot]) {
      await publishAfterRun(objects, {
        runDailyIngest: () => Promise.resolve({
          status: snapshot.status,
          runId: "daily-lost",
          createdAt: new Date(snapshot.startedAtMs ?? EPOCH).toISOString(),
        }),
        publishRun: (target, runId, createdAt) => {
          publishCalls.push(runId + "@" + createdAt);
          const unreachable: PublishResult = { status: "invalid", reason: "unreachable in this test" };
          publishedResults.push(unreachable);
          return Promise.resolve(unreachable);
        },
        gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
      });
    }
    expect(publishCalls).toEqual([]);
    expect(publishedResults).toEqual([]);
  });

  it("a lost write over a row that vanished entirely answers failed, never the local verdict", async () => {
    // The defensive end of the lost-lease path: the fenced write missed AND
    // the re-read finds no row at all. Even then the answer is failed — the
    // attempt's own complete never survives the loss of its lease.
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    const ports: RunPorts = {
      ...store.ports,
      recordRun: () => Promise.resolve(false),
      readRun: () => Promise.resolve(null),
    };

    const snapshot = await runDailyIngestWith(ports, planFor("daily-gone", ["w1"]));

    expect(snapshot.status).toBe("failed");
    expect(snapshot.published).toEqual({ w1: 1 });
  });

  it("a row whose write HIT still answers its own complete", async () => {
    // The control: with no contender, the same attempt's fenced write hits its
    // lease and the outcome is the attempt's own — the hit is what authorizes
    // the verdict, not the local computation alone.
    const store = inMemoryRunStore(EPOCH, STALE_MS);

    const snapshot = await runDailyIngestWith(store.ports, planFor("daily-owned", ["w1"]));

    expect(snapshot.status).toBe("complete");
    expect(store.row("daily-owned")?.published).toEqual({ w1: 1 });
  });
});
