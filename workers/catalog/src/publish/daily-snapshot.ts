/**
 * Daily immutable-snapshot publish after a successful catalog run (issue #1012, AC3).
 *
 * publishAfterRun runs the daily ingest, then — and only when the run finished
 * complete AND a snapshot store is present — publishes the day's immutable
 * snapshot (export -> stage -> validate -> activate) before scheduling the
 * N / N-1 reachability GC. The runId and createdAt are taken from the completed
 * run's own outcome (never recomputed from the wall clock), so the snapshot id
 * matches the run that produced it. A partial or failed run never publishes
 * (AC6), and a publish that does not activate logs its run id, status and
 * reason and schedules no GC. The ingest, publish, and gc steps are injected so
 * the gate is worker-testable.
 *
 * Each port closes over its own seam rather than receiving one: the run and the
 * snapshot publish are both Prisma plans over the pass's runtime (#1630), so a
 * port that took a database handle would have to name a seam the pass does not
 * have.
 */
import type { RunStatus } from "../ingest/daily-run";
import type { ObjectStore } from "./object-store";
import type { PublishResult } from "./snapshot";
import type { GcResult } from "./snapshot-gc";

/** The completed daily run's identity + status, threaded into the snapshot publish. */
export interface DailyRunOutcome {
  status: RunStatus;
  runId: string;
  createdAt: string;
  /**
   * The candidate scan of THIS invocation's fresh attempt — present only when
   * a real scan executed here; absent for a reused complete row, a lost claim
   * and a skipped resume, which is exactly how the settlement telemetry tells
   * a genuine `due === 0` empty scan from a pass that never scanned.
   */
  scan?: { due: number; attempted: number };
  /**
   * Present and true only when THIS pass reused an already-complete run row
   * (no scan) and still ACTIVATED a snapshot fresh — the publish replay did
   * not fire, the candidate was exported, validated and committed in this
   * invocation. That is the one no-scan pass with real new evidence, which
   * the settlement telemetry must not suppress; an ordinary replay and a
   * publish that never activated carry nothing.
   */
  readonly publishedFresh?: boolean;
}

/** The injectable daily publish collaborators: the daily discover pass's dependencies, each closed over its seam. */
export interface DailyPublishPorts {
  runDailyIngest: () => Promise<DailyRunOutcome>;
  publishRun: (store: ObjectStore, sourceRunId: string, createdAt: string) => Promise<PublishResult>;
  gcSnapshots: (store: ObjectStore) => Promise<GcResult>;
}

/** Publish + GC the day's snapshot, gated to a fully successful run. */
export async function publishAfterRun(
  store: ObjectStore | null,
  ports: DailyPublishPorts,
): Promise<DailyRunOutcome> {
  const outcome = await ports.runDailyIngest();
  if (store === null || outcome.status !== "complete") return outcome;
  const result = await ports.publishRun(store, outcome.runId, outcome.createdAt);
  if (result.status !== "published") {
    logNotActivated(outcome.runId, result);
    return outcome;
  }
  await ports.gcSnapshots(store);
  if (outcome.scan === undefined && !result.replayed) return { ...outcome, publishedFresh: true };
  return outcome;
}

/** A publish that did not activate says why: its run, its status and its reason, nothing more. */
function logNotActivated(runId: string, result: Exclude<PublishResult, { status: "published" }>): void {
  console.error(`[dailyPublish] run ${runId} not activated (${result.status}): ${result.reason}`);
}
