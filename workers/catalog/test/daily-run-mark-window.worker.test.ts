import { describe, expect, it } from "vitest";
import { runDailyIngestWith, type RunPlan, type RunPorts } from "../src/ingest/daily-run";
import { inMemoryRunStore } from "./fakes/in-memory-run-store";
import { publishGateProbe } from "./fakes/publish-gate-probe";

/**
 * The narrow window between the stale-to-failed mark and the re-stamp: the
 * row still carries the zombie lease's exact timestamp, so a fence on the
 * timestamp alone would hit. The completion write's `running` guard is what
 * refuses it — the row the mark sealed is a run the zombie no longer owns.
 *
 * The interleaving, scripted with explicit gates: the zombie claims and
 * pauses at its terminal write. The retry's mark lands — row `failed`, lease
 * untouched — and stops there. The zombie's write resumes into the window:
 * it must match zero rows, answer the row's authoritative `failed`, and
 * publish nothing. No sleeps: every ordering below is guaranteed by a gate.
 */

const EPOCH = 1_723_000_000_000;
const STALE_MS = 15 * 60_000;

function planFor(runId: string, epochMs: number): RunPlan {
  return {
    runId,
    epochMs,
    discovery: [],
    knownIds: new Set(["z1"]),
    tiered: [{ bangumiId: "z1", tier: "high", lastIngestedAtMs: null }],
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

describe("the completion write is refused while the row is marked, before the re-stamp", () => {
  it("a write in the window between the mark and the re-stamp is refused: the row is failed, lease or no lease", async () => {
    // The narrow window: the retry's mark has sealed the row `failed` but its
    // claim has not re-stamped the lease yet, so the row still carries the
    // zombie lease's exact timestamp. A fence on the timestamp alone would
    // hit here — the status guard is what makes the write match zero rows.
    const store = inMemoryRunStore(EPOCH, STALE_MS);
    store.plant("daily-window", {
      status: "running",
      leaseKey: "ancient-lease",
      startedAtMs: EPOCH - 60 * 60_000,
      published: {},
      failures: [],
    });
    const zombiePaused = gate();
    const marked = gate();
    const zombiePorts: RunPorts = {
      ...store.ports,
      recordRun: async (id, snapshot, lease) => {
        zombiePaused.open();
        await marked.wait();
        return store.ports.recordRun(id, snapshot, lease);
      },
    };
    const zombie = runDailyIngestWith(zombiePorts, planFor("daily-window", EPOCH));
    await zombiePaused.wait();
    store.setClock(EPOCH + 8 * 60 * 60_000);

    // The retry marks the row failed and stops before its claim.
    await store.ports.markRunFailed("daily-window");
    expect(store.row("daily-window")?.status).toBe("failed");
    marked.open();

    // The zombie's lease still names the row's exact timestamp, yet the write
    // is refused: the row is not running. No publish, no ledger regression.
    const zombieSnapshot = await zombie;
    expect(zombieSnapshot.status).toBe("failed");
    expect(store.row("daily-window")?.status).toBe("failed");
    expect(store.row("daily-window")?.failures).toContainEqual({ stage: "reclaim", reason: "stale-reclaimed" });
    const probe = publishGateProbe();
    await probe.run(zombieSnapshot, "daily-window", EPOCH);
    expect(probe.calls).toEqual([]);

    // And the retry itself completes unharmed.
    const winner = await runDailyIngestWith(store.ports, planFor("daily-window", EPOCH + 8 * 60 * 60_000));
    expect(winner.status).toBe("complete");
  });

});
