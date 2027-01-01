/**
 * The launch first-fill release mode and its resumable batch executor
 * (owner decision 2026-12-28, `docs/ops/anitabi-egress.md` §"Production's first catalog seed").
 *
 * THE RELEASE MODE SWITCH IS THIS FILE. `LAUNCH_RELEASE_MODE` is the single
 * source of truth every production ingest door reads — the cron dispatcher
 * (`./ingest-schedule`), the admin commands (`../import/admin-routes`) and the
 * service-binding entrypoint (`../index`). Production runs the first fill
 * until a separately approved release restores normal ingestion (ADR 0015).
 * Tests can inject either mode.
 *
 * In `"launch-first-fill"` mode, production's hourly `:17` cron does not drain
 * pending work or refresh stale rows. At the three launch slots it runs at
 * most ONE batch — A at 08:17, B at 10:17, C at 12:17 UTC, resolved from the
 * cron event's own `scheduledTime`, never the execution wall clock
 * (`../ingest/launch-works`) — and every other `:17` firing is a no-op the
 * dispatcher short-circuits before opening any connection.
 *
 * Cron always claims attempt one. Every attempt owns one durable row,
 * and only verified catalog works can be skipped across attempts.
 * Only transient failures get one retry. A system refusal ends the batch.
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
import { readActivation } from "../settlement/settle";
import type { RuntimeEnvironment } from "../operational-config";
import {
  LAUNCH_WORK_IDS,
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
import { runLaunchBatch, settlementScan } from "./launch-batch";
export { launchBatchSignal, readLaunchSlotStatus, runLaunchBatch } from "./launch-batch";

/** The release modes the catalog's production ingest surface can be in. */
export type CatalogReleaseMode = "normal" | "launch-first-fill";

export const LAUNCH_RELEASE_MODE: CatalogReleaseMode = "launch-first-fill";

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
    /**
     * The batch's works that PASSED the merged publish verification at scan
     * time — the only works the settlement readback may count. A work whose
     * points merged away behind another work's, or whose commit never
     * landed, is not in this list even though its rows exist, so a partial
     * batch can never read back as a complete one.
     */
    readonly works: readonly string[];
  };
  /**
   * Present and true only when this pass's batch ACTUALLY claimed and ran —
   * the atomic first insert won and the run executed. A lost claim, a gated
   * prior batch and a nothing-missing fill leave it absent, which is exactly
   * the line between a settlement scan and no settlement at all.
   */
  readonly claimed?: boolean;
  readonly runId?: string;
  readonly outcome?: "publish_only" | "no_final_run";
  readonly activated?: boolean;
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
  /**
   * Ingest one batch's missing works through the durable run machinery,
   * atomically claimed once per RUN ID — a numbered attempt id (`-rN`, see
   * `launchAttemptRunId`) is a separate claim, not a same-day duplicate.
   */
  readonly runBatch: (query: CatalogPrisma, runId: string, missing: readonly string[], upstream: UpstreamAccess) => Promise<LaunchSlotResult>;
  /** Publish the launch snapshot through the launch validator. */
  readonly publish: (query: CatalogPrisma, store: ObjectStore, sourceRunId: string, createdAt: string) => Promise<PublishResult>;
  /** Reclaim recycled snapshot objects after an activation — an already-active replay included; idempotent. */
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
  const verified = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  if (verified.size === LAUNCH_WORK_IDS.length) return publishOnly(query, store, deps, batch);
  if (!priorsComplete(batch, verified)) return noWork();
  const result = await fillBatch(query, batch, verified, upstream, deps, resolved.eventMs);
  if (!result.claimed) return result;
  const after = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  if (after.size === LAUNCH_WORK_IDS.length) await publishWhenWhole(query, store, deps);
  const missing = batch.bangumiIds.filter((id) => !verified.has(id)).length;
  const works = batch.bangumiIds.filter((id) => after.has(id));
  const scan = settlementScan(batch, result.runId, missing, null, works);
  return { ...result, scan };
}

async function publishOnly(
  query: CatalogPrisma,
  store: ObjectStore | null,
  deps: LaunchSlotDependencies,
  batch: LaunchBatch,
): Promise<LaunchSlotResult> {
  const publication = await publishWhenWhole(query, store, deps);
  if (publication === null) return noWork();
  if (publication === "no_final_run") return { ...noWork(), outcome: publication };
  const scan = settlementScan(batch, undefined, 0, publication, batch.bangumiIds);
  if (publication.alreadyActive) return scan === undefined ? noWork() : { ...noWork(), scan };
  return { ...noWork(), outcome: "publish_only", activated: publication.activated, scan };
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

/** A slot pass that changed nothing reports zeroes; a batch that ran reports its own counts. */
function noWork(): LaunchSlotResult {
  return { attempted: 0, ingested: 0, skipped: 0, failed: 0 };
}

/** Whether every work of every batch before this one is verified (batch A gates on nothing). */
function priorsComplete(batch: LaunchBatch, verified: ReadonlySet<string>): boolean {
  return priorBatchesOf(batch).every((prior) => prior.bangumiIds.every((id) => verified.has(id)));
}

interface LaunchPublication {
  readonly runId: string;
  readonly startedAt: string;
  readonly activated: boolean;
  readonly alreadyActive?: true;
}

/** Preserve C settlement evidence even when the live pointer makes another publication unnecessary. */
async function publishWhenWhole(
  query: CatalogPrisma,
  store: ObjectStore | null,
  deps: LaunchSlotDependencies,
): Promise<LaunchPublication | "no_final_run" | null> {
  if (store === null) {
    console.error("[launch] all 21 works verified but no snapshot store is configured; publication waits");
    return null;
  }
  const finalRun = await deps.readFinalRun(query);
  if (finalRun === null) {
    console.error("[launch] all 21 works verified but no batch C run row exists; publication key is unknown");
    return "no_final_run";
  }
  if ((await readActivation(store, finalRun.runId)).activated) {
    // The activating pass may have stopped before its own reclamation (a
    // cancelled or crashed delivery after the pointer flipped). A replay that
    // returns here without sweeping would leave those objects forever, so the
    // replay finishes the cleanup instead of skipping it.
    await deps.gc(store);
    return { ...finalRun, activated: true, alreadyActive: true };
  }
  return publishAndVerify(query, store, deps, finalRun);
}

async function publishAndVerify(
  query: CatalogPrisma,
  store: ObjectStore,
  deps: LaunchSlotDependencies,
  finalRun: { runId: string; startedAt: string },
): Promise<LaunchPublication> {
  const result = await deps.publish(query, store, finalRun.runId, finalRun.startedAt);
  if (result.status !== "published") {
    console.error(`[launch] publication not activated (${result.status}): ${result.reason}`);
    return { ...finalRun, activated: false };
  }
  const { activated } = await readActivation(store, finalRun.runId);
  if (!activated) return { ...finalRun, activated };
  console.log(`[launch] snapshot ${result.snapshot.snapshotId} active (replayed=${String(result.replayed)})`);
  await deps.gc(store);
  return { ...finalRun, activated };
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
