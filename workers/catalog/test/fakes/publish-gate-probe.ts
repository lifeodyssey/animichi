/**
 * The real publishAfterRun with the publish step replaced by a counting
 * double: what the lost-lease suites need is never the snapshot itself but
 * the exact number of times the gate authorized one (#1006).
 */
import { publishAfterRun } from "../../src/publish/daily-snapshot";
import type { RunSnapshot } from "../../src/ingest/daily-run";
import { inMemoryObjectStore } from "./in-memory-object-store";

export interface PublishGateProbe {
  /** Run the real publish gate over one outcome, counting publish invocations. */
  run: (snapshot: RunSnapshot, runId: string, fallbackMs: number) => Promise<void>;
  /** Every publishRun invocation, in order. */
  readonly calls: readonly string[];
}

/** The probe over the real gate. */
export function publishGateProbe(): PublishGateProbe {
  const calls: string[] = [];
  const run = async (snapshot: RunSnapshot, runId: string, fallbackMs: number): Promise<void> => {
    const { store } = inMemoryObjectStore();
    await publishAfterRun(store, {
      runDailyIngest: () => Promise.resolve({
        status: snapshot.status,
        runId,
        createdAt: new Date(snapshot.startedAtMs ?? fallbackMs).toISOString(),
      }),
      publishRun: (_target, id, createdAt) => {
        calls.push(id + "@" + createdAt);
        return Promise.resolve({ status: "invalid", reason: "unreachable in this test" });
      },
      gcSnapshots: () => Promise.resolve({ deleted: 0, retained: [] }),
    });
  };
  return { run, calls };
}
