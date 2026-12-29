/**
 * The launch first-fill release mode and its resumable batch executor
 * (owner decision 2026-12-28, `docs/ops/anitabi-egress.md` §"Production's first catalog seed").
 *
 * THE RELEASE MODE SWITCH IS THIS FILE. `LAUNCH_RELEASE_MODE` is the single
 * source of truth every production ingest door reads — the cron dispatcher
 * (`./ingest-schedule`), the admin commands (`../import/admin-routes`) and the
 * service-binding entrypoint (`../index`). It is checked in as `"normal"`, so
 * landing this module changes nothing in any environment; flipping production
 * into the fill is a deliberate one-line edit in its own release. Tests never
 * edit the constant: every consumer resolves the mode through an injectable
 * seam that defaults to it.
 *
 * In `"launch-first-fill"` mode, production's hourly `:17` cron does not drain
 * pending work or refresh stale rows. At the three launch slots it runs at
 * most ONE batch — A at 08:17, B at 10:17, C at 12:17 UTC, resolved from the
 * cron event's own `scheduledTime`, never the execution wall clock
 * (`../ingest/launch-works`) — and every other `:17` firing is a no-op the
 * dispatcher short-circuits before opening any connection.
 *
 * THE EXACTLY-ONCE DISCIPLINE. A slot batch is claimed strictly by atomic
 * first insert (`../ingest/run-store` `claimRunRowExclusive`): the first
 * delivery inserts the day's row and owns it, and EVERY later delivery —
 * duplicate cron, manual replay, retry after a mid-fill crash — loses the
 * insert because the row exists, in ANY status. A row that exists at all for
 * today's slot means the slot already fired: partial and failed runs do not
 * re-hammer the same UTC day, and a crashed batch's `running` row is never
 * reclaimed in place — its verified works survive in the catalog, and the
 * next UTC day's matching slot mints a fresh run id, verifies which of the
 * batch's works are still missing (committed catalog rows + provenance, not
 * the old run's ledger) and fills only those. This is deliberately NOT the
 * daily run's UPDATE takeover: `daily-*` rows are resumable on the same day,
 * launch slots are not.
 *
 * THE SINGLE-ATTEMPT DISCIPLINE. The batch runs its upstreams with a
 * zero-retry policy — one attempt per request, for the Bangumi subject and
 * the egress points alike. The egress service relays `Retry-After: 0` on an
 * upstream 429 as the retry poisoning alarm, and a launch batch that retried
 * would hammer exactly what the relay is protecting against; a failed work
 * simply waits for the next UTC day's slot, so nothing is lost by backing
 * off. Normal-mode retries are untouched: the policy lives only in this
 * module's run composition.
 *
 * Publication is the final state of the same pass: only when every one of the
 * 21 manifest works verifies does the pass publish, keyed to the FINAL batch
 * (C) run's own id and start time so a retry replays rather than re-publishes.
 * Verification is unified with what the publish pipeline will export
 * (`../publish/launch-verify`): the cross-work duplicate merge that can erase
 * a work's points at publish time decides survival here too, so a work can
 * never verify against rows the candidate would not carry. The validation
 * (`../publish/launch-validation`) refuses any candidate in which a launch
 * work carries no point, any of the six object kinds is missing or empty, a
 * work lacks its work-scope provenance, or any row references a work or
 * point the export does not carry — the export path itself prunes references
 * to gated-away points (`../publish/export-prune`), so a legitimate gate
 * casualty can never deadlock the publication. Once all 21 works verify,
 * later slots attempt nothing upstream: they only verify and retry the
 * publication, which costs the egress nothing.
 */
import type { CatalogPrisma } from "../db/prisma";
import { fillBatch, readLatestLaunchRun } from "./launch-batch";
import type { UpstreamAccess } from "../ingest/sources";
import { utcDateOf, type RuntimeEnvironment } from "../operational-config";
import {
  LAUNCH_WORK_IDS,
  launchRunId,
  priorBatchesOf,
  resolveLaunchSlot,
  type LaunchBatch,
} from "../ingest/launch-works";
import type { ObjectStore } from "../publish/object-store";
import { publishSnapshot, type PublishResult } from "../publish/snapshot";
import { launchValidation } from "../publish/launch-validation";
import { verifyLaunchWorksMerged } from "../publish/launch-verify";
import { gcSnapshots } from "../publish/snapshot-gc";
import { SNAPSHOT_KEEP } from "./cron-jobs";

export { launchValidation } from "../publish/launch-validation";
import { runLaunchBatch } from "./launch-batch";
export { launchBatchSignal, readLaunchSlotStatus, runLaunchBatch } from "./launch-batch";

/** The release modes the catalog's production ingest surface can be in. */
export type CatalogReleaseMode = "normal" | "launch-first-fill";

/**
 * THE release mode switch — the one line the red-light enablement edit flips.
 * Checked in as `"normal"`: launch first-fill is dark until the dedicated
 * enablement change, and everything downstream reads this constant as their
 * default.
 */
export const LAUNCH_RELEASE_MODE: CatalogReleaseMode = "normal";

/** Whether launch mode blocks production's manual ingest writes (admin commands and the service-binding entrypoint). */
export function launchBlocksManualIngest(environment: RuntimeEnvironment, mode: CatalogReleaseMode = LAUNCH_RELEASE_MODE): boolean {
  return mode === "launch-first-fill" && environment === "production";
}

/** What one launch slot pass did — the dispatcher's batch accounting shape. */
export interface LaunchSlotResult {
  readonly attempted: number;
  readonly ingested: number;
  readonly skipped: number;
  readonly failed: number;
  /**
   * The batch scan of THIS pass — the batch it bound to, its run id, the
   * works verified missing at scan time and the batch's fixed work ids.
   * Present only when a slot actually resolved in this pass (the candidate
   * scan the settlement telemetry reports); absent for a non-slot firing.
   */
  readonly scan?: {
    readonly batch: "A" | "B" | "C";
    /**
     * The run the settlement readback binds to. Normally the run this pass
     * claims (`launch-<date>-<slot>`); on a Batch-C publish retry of a day
     * whose works already committed, the REAL committed Batch-C run id, so
     * the settlement verifies that run's evidence rather than a day that
     * never ran.
     */
    readonly runId: string;
    readonly missing: number;
    readonly works: readonly string[];
  };
}

/**
 * The clock a launch pass resolves its slot and run keys from. `eventMs` is
 * the cron event's own scheduled time — the slot is resolved from it, so a
 * delayed or retried delivery still binds to the slot Cloudflare fired it
 * for; `execMs` is the execution time, the fallback for paths (tests, manual
 * invocations) that carry no event time.
 */
export interface LaunchClock {
  readonly eventMs: number;
  readonly execMs: number;
  /**
   * The pass's own clock, called per use — slot resolution and run keys read
   * the pinned execMs, but the distinct-work reservation resolves its UTC day
   * through THIS function at each reservation, so a pass crossing UTC
   * midnight charges the day its upstream calls actually land in. Absent =
   * the wall clock, which is what the dispatcher always passes.
   */
  readonly nowMs?: () => number;
}

/** The injectable seams one launch slot pass uses; production binds the durable defaults below. */
export interface LaunchSlotDependencies {
  /** Verify which launch works already carry committed points + provenance, unified with the publish merge. */
  readonly verifyWorks: (query: CatalogPrisma, bangumiIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** The final batch's most recent run identity (id + persisted start), or null while C never ran. */
  readonly readFinalRun: (query: CatalogPrisma) => Promise<{ runId: string; startedAt: string } | null>;
  /** Ingest one batch's missing works through the durable run machinery, atomically claimed once per day. */
  readonly runBatch: (query: CatalogPrisma, runId: string, missing: readonly string[], upstream: UpstreamAccess) => Promise<LaunchSlotResult>;
  /** Publish the launch snapshot through the launch validator. */
  readonly publish: (query: CatalogPrisma, store: ObjectStore, sourceRunId: string, createdAt: string) => Promise<PublishResult>;
  /** Reclaim recycled snapshot objects after a successful publish. */
  readonly gc: (store: ObjectStore) => Promise<unknown>;
  /** The clock the slot arithmetic and run keys are read from. */
  readonly nowMs: () => number;
}

/** The production seams: the durable queries and runners this module implements. */
export function productionLaunchDependencies(): LaunchSlotDependencies {
  return {
    verifyWorks: verifyLaunchWorksMerged,
    readFinalRun: readLatestLaunchRun,
    runBatch: runLaunchBatch,
    publish: publishLaunchSnapshot,
    gc: (store) => gcSnapshots(store, SNAPSHOT_KEEP),
    nowMs: () => Date.now(),
  };
}

/**
 * One `:17` pass in launch mode. Silent no-op outside the three slots —
 * resolved from the event's scheduled time first, so a delayed redelivery of
 * the slot's firing still runs the slot, and a duplicate delivery of the same
 * firing converges on the atomic claim rather than the wall clock. Inside a
 * slot: verify first — a complete fill never re-ingests — then run today's
 * batch once for the works still missing, then publish when the fill is
 * whole.
 */
export async function runLaunchSlotPass(
  query: CatalogPrisma,
  store: ObjectStore | null,
  upstream: UpstreamAccess,
  deps: LaunchSlotDependencies,
  clock?: LaunchClock,
): Promise<LaunchSlotResult> {
  const resolved = clock ?? { eventMs: deps.nowMs(), execMs: deps.nowMs() };
  const batch = launchSlotForClock(resolved);
  if (batch === null) return noWork();
  const epochMs = resolved.eventMs;
  const verified = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  let result = noWork();
  if (verified.size < LAUNCH_WORK_IDS.length && priorsComplete(batch, verified)) {
    result = await fillBatch(query, batch, verified, upstream, deps, epochMs);
  }
  const after = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  const publication = after.size === LAUNCH_WORK_IDS.length ? await publishWhenWhole(query, store, deps) : null;
  const missingCount = batch.bangumiIds.filter((id) => !verified.has(id)).length;
  const scan = settlementScan(batch, utcDateOf(epochMs), missingCount, publication);
  if (scan === undefined) return result;
  return { ...result, scan };
}

/**
 * The batch this pass binds to: the unified slot resolution
 * (`../ingest/launch-works` `resolveLaunchSlot`) — exact event-time slot,
 * same UTC date, within the lateness bound. The dispatcher's pre-connection
 * short-circuit and this pass read the SAME resolution, so a delivery the
 * short-circuit lets through is never re-decided differently here.
 */
export function launchSlotForClock(clock: LaunchClock): LaunchBatch | null {
  return resolveLaunchSlot(clock.eventMs, clock.execMs);
}

/**
 * Whether THIS pass leaves a settlement scan at all. A slot that still has
 * works missing always reports (its run is the day+slot claim it makes); a
 * slot whose batch is already filled reports NOTHING — the completed run's
 * earlier-day settlement is the batch's truth, and a day that never ran has
 * no evidence a settlement could verify — EXCEPT Batch C firing a publish
 * retry, which binds its readback to the real committed Batch-C run so the
 * re-activation is observable against real evidence.
 */
function settlementScan(
  batch: LaunchBatch,
  date: string,
  missingCount: number,
  publication: { runId: string; startedAt: string } | null,
): NonNullable<LaunchSlotResult["scan"]> | undefined {
  const batchLetter = batch.slot.toUpperCase() as "A" | "B" | "C";
  if (missingCount > 0) {
    return { batch: batchLetter, runId: launchRunId(date, batch.slot), missing: missingCount, works: batch.bangumiIds };
  }
  if (batch.slot !== "c" || publication === null) return undefined;
  return { batch: batchLetter, runId: publication.runId, missing: 0, works: batch.bangumiIds };
}

/** A slot pass that changed nothing reports zeroes; a batch that ran reports its own counts. */
function noWork(): LaunchSlotResult {
  return { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
}

/** Whether every work of every batch before this one is verified (batch A gates on nothing). */
function priorsComplete(batch: LaunchBatch, verified: ReadonlySet<string>): boolean {
  return priorBatchesOf(batch).every((prior) => prior.bangumiIds.every((id) => verified.has(id)));
}

/**
 * Publish when the fill is whole: keyed to the final batch's durable run so a
 * retry replays. Returns the committed Batch-C run the publication keyed on,
 * or null when publication could not bind (no store, no run row) — the scan
 * logic reads exactly that distinction.
 */
async function publishWhenWhole(
  query: CatalogPrisma,
  store: ObjectStore | null,
  deps: LaunchSlotDependencies,
): Promise<{ runId: string; startedAt: string } | null> {
  if (store === null) {
    console.error("[launch] all 21 works verified but no snapshot store is configured; publication waits");
    return null;
  }
  const finalRun = await deps.readFinalRun(query);
  if (finalRun === null) {
    console.error("[launch] all 21 works verified but no batch C run row exists; publication key is unknown");
    return null;
  }
  const result = await deps.publish(query, store, finalRun.runId, finalRun.startedAt);
  if (result.status !== "published") {
    console.error(`[launch] publication not activated (${result.status}): ${result.reason}`);
    return finalRun;
  }
  console.log(`[launch] snapshot ${result.snapshot.snapshotId} active (replayed=${String(result.replayed)})`);
  await deps.gc(store);
  return finalRun;
}

/** The launch publication: the publish pipeline under the launch validator. */
export async function publishLaunchSnapshot(
  query: CatalogPrisma,
  store: ObjectStore,
  sourceRunId: string,
  createdAt: string,
): Promise<PublishResult> {
  return publishSnapshot({ query, store }, { sourceRunId, createdAt }, launchValidation);
}

/** The durable final-run read, re-exported: it lives with the batch executor, the pass-level surface keeps it. */
export { readLatestLaunchRun } from "./launch-batch";

/** The launch slot arithmetic re-exported for the dispatcher's non-slot short-circuit. */
export { launchSlotAt } from "../ingest/launch-works";
