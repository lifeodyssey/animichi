/**
 * A coherent in-memory wiring of the run ports for protocol tests (#1006):
 * the seeded row is what the pre-claim read returns AND what the claim reads
 * back — with the ledger a successful mark appended — because in the real
 * store both reads observe the same row. A test that needs the row to change
 * mid-flight scripts the ports itself.
 */
import type { RunPorts, RunSnapshot, RunWorkOutcome } from "../../src/ingest/daily-run";
import { spendRequests } from "../../src/ingest/budgets";

export interface Recorder {
  ports: RunPorts;
  calls: () => string[];
  setOutcome: (o: RunWorkOutcome) => void;
  /** Seed the run row as an earlier attempt left it; the claim reads it back. */
  seed: (row: RunSnapshot | null) => void;
  /** How many times the stale-to-failed mark fired. */
  markedCount: () => number;
}

export function runRecorder(leaseMs: number): Recorder {
  const calls: string[] = [];
  const marked: true[] = [];
  let outcome: RunWorkOutcome = { outcome: "ingested" };
  let seeded: RunSnapshot | null = null;
  const ports: RunPorts = {
    readRun: () => Promise.resolve(seeded),
    beginRun: () => {
      calls.push("begin");
      return Promise.resolve({
        lease: { atMs: leaseMs, key: "lease" },
        published: { ...(seeded?.published ?? {}) },
        failures: [
          ...(seeded?.failures ?? []),
          // The append-only mark: the row's own ledger plus the reclaim entry.
          ...(marked.length > 0 ? [{ stage: "reclaim", reason: "stale-reclaimed" } as const] : []),
        ],
      });
    },
    recordRun: (_id, snapshot) => { calls.push("record"); seeded = snapshot; return Promise.resolve(true); },
    ingestWork: (bangumiId, _tier, budget) => { calls.push("ingest:" + bangumiId); spendRequests(budget, 2); return Promise.resolve(outcome); },
    cleanup: () => { calls.push("cleanup"); return Promise.resolve(0); },
    markRunFailed: () => { calls.push("reclaim"); marked.push(true); return Promise.resolve(); },
  };
  return {
    ports,
    calls: () => calls,
    setOutcome: (o) => { outcome = o; },
    seed: (row) => { seeded = row; },
    markedCount: () => marked.length,
  };
}
