/** Production's first fill (ADR 0015). Cron and manual recovery share the
 * merged verification gate, one fenced claim and a replayable C publication. */
import type { CatalogPrisma } from "../db/prisma";
import {
  LAUNCH_BATCHES, LAUNCH_MAX_ATTEMPTS_PER_SLOT_PER_UTC_DAY, LAUNCH_SLOT_MINUTE, LAUNCH_WORK_IDS,
  launchAttemptRunId, priorBatchesOf, resolveLaunchSlot, type LaunchBatch, type LaunchSlot,
} from "../ingest/launch-works";
import type { UpstreamAccess } from "../ingest/sources";
import { consoleTelemetrySink } from "../media/telemetry";
import { utcDateOf, type RuntimeEnvironment } from "../operational-config";
import { launchValidation } from "../publish/launch-validation";
import { verifyLaunchWorksMerged } from "../publish/launch-verify";
import type { ObjectStore } from "../publish/object-store";
import { publishSnapshot, type PublishResult } from "../publish/snapshot";
import { gcSnapshots } from "../publish/snapshot-gc";
import type { SettlementTelemetry } from "../settlement/emit";
import { emitLaunchSlot, emitMissedLaunch, type LaunchAudit, type LaunchReason, type LaunchWorkFailure, type SlotObservation } from "../settlement/launch-slot-event";
import { readActivation } from "../settlement/settle";
import { SNAPSHOT_KEEP } from "./cron-jobs";
import { readLatestLaunchRun, runLaunchBatch, settlementScan } from "./launch-batch";

export { launchSlotAt } from "../ingest/launch-works";
export { launchValidation } from "../publish/launch-validation";
export { launchBatchSignal, readLaunchSlotStatus, readLatestLaunchRun, runLaunchBatch } from "./launch-batch";

export type CatalogReleaseMode = "normal" | "launch-first-fill";

/** Single production switch for the dispatcher, admin commands and service binding. */
export const LAUNCH_RELEASE_MODE: CatalogReleaseMode = "launch-first-fill";

export function launchBlocksManualIngest(environment: RuntimeEnvironment, mode: CatalogReleaseMode = LAUNCH_RELEASE_MODE): boolean {
  return mode === "launch-first-fill" && environment === "production";
}

export interface LaunchSlotResult {
  readonly attempted: number;
  readonly ingested: number;
  readonly skipped: number;
  readonly failed: number;
  /** Only the winner or a real C publication replay supplies settlement evidence. */
  readonly scan?: {
    readonly batch: "A" | "B" | "C";
    readonly runId: string;
    readonly missing: number;
    /** Only works that survived the same cross-work merge the export uses. */
    readonly works: readonly string[];
  };
  readonly claimed?: boolean;
  readonly runId?: string;
  readonly outcome?: "publish_only" | "no_final_run";
  readonly activated?: boolean;
  readonly reason?: LaunchReason;
  readonly budgetRemaining?: number;
  readonly reclaimed?: boolean;
  readonly failedWorks?: readonly LaunchWorkFailure[];
}

export interface LaunchClock {
  readonly eventMs: number;
  readonly execMs: number;
  /** Reservation day follows each actual work, even across UTC midnight. */
  readonly nowMs?: () => number;
}

interface FinalRun { runId: string; startedAt: string }

export interface LaunchSlotDependencies {
  readonly verifyWorks: (query: CatalogPrisma, ids: readonly string[]) => Promise<ReadonlySet<string>>;
  readonly readFinalRun: (query: CatalogPrisma) => Promise<FinalRun | null>;
  readonly runBatch: typeof runLaunchBatch;
  readonly publish: (query: CatalogPrisma, store: ObjectStore, sourceRunId: string, createdAt: string) => Promise<PublishResult>;
  readonly gc: (store: ObjectStore) => Promise<unknown>;
  readonly nowMs: () => number;
  readonly telemetry?: SettlementTelemetry | null;
}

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

interface Pass {
  query: CatalogPrisma;
  store: ObjectStore | null;
  upstream: UpstreamAccess;
  deps: LaunchSlotDependencies;
  slot: SlotObservation;
  execMs: number;
  executed?: LaunchSlotResult;
}

export function launchSlotForClock(clock: LaunchClock): LaunchBatch | null {
  return resolveLaunchSlot(clock.eventMs, clock.execMs);
}

const NO_WORK = { attempted: 0, ingested: 0, skipped: 0, failed: 0 };

export async function runLaunchSlotPass(
  query: CatalogPrisma, store: ObjectStore | null, upstream: UpstreamAccess, deps: LaunchSlotDependencies,
  clock: LaunchClock = { eventMs: deps.nowMs(), execMs: deps.nowMs() },
): Promise<LaunchSlotResult> {
  const batch = launchSlotForClock(clock);
  if (batch === null) {
    emitMissedLaunch(deps.telemetry, clock);
    return NO_WORK;
  }
  const slot = { batch, source: "cron" as const, attempt: 1, utcDay: utcDateOf(clock.eventMs) };
  const timed = { ...deps, nowMs: clock.nowMs ?? deps.nowMs };
  return observePass({ query, store, upstream, deps: timed, slot, execMs: clock.execMs });
}

export interface ManualCommand extends LaunchAudit {
  readonly utcDay: string;
  readonly slot: LaunchSlot;
  readonly expectedAttempt: number;
  readonly environment: RuntimeEnvironment;
  readonly mode?: CatalogReleaseMode;
}

/** Transport-free recovery. Only a skipped first attempt bypasses cron lateness. */
export async function runManualLaunchAttempt(
  query: CatalogPrisma, store: ObjectStore | null, upstream: UpstreamAccess, deps: LaunchSlotDependencies, command: ManualCommand,
): Promise<LaunchSlotResult> {
  const execMs = deps.nowMs();
  const slot = manualSlot(command, execMs);
  const telemetry = deps.telemetry === null ? null : {
    environment: command.environment, sink: deps.telemetry?.sink ?? consoleTelemetrySink(),
  };
  const pass = { query, store, upstream, deps: { ...deps, telemetry }, slot, execMs };
  return observePass(pass, manualCommandRefusal(command, slot, execMs));
}

export function manualSlot(command: ManualCommand, execMs: number): SlotObservation {
  const batch = LAUNCH_BATCHES.find((candidate) => candidate.slot === command.slot);
  if (!batch) throw new RangeError("Invalid launch slot");
  return { batch, source: "manual", attempt: command.expectedAttempt, utcDay: utcDateOf(execMs),
    requestedBy: command.requestedBy, workflowRunId: command.workflowRunId };
}

export function manualCommandRefusal(command: ManualCommand, slot: SlotObservation, execMs: number): LaunchReason | undefined {
  if (command.environment !== "production") return "manual_not_production";
  if ((command.mode ?? LAUNCH_RELEASE_MODE) !== "launch-first-fill") return "manual_not_launch_mode";
  if (command.utcDay !== slot.utcDay) return "utc_day_mismatch";
  if (!Number.isSafeInteger(slot.attempt) || slot.attempt < 1) return "attempt_invalid";
  if (slot.attempt > LAUNCH_MAX_ATTEMPTS_PER_SLOT_PER_UTC_DAY) return "manual_attempt_limit";
  const start = new Date(execMs).setUTCHours(slot.batch.hourUtc, LAUNCH_SLOT_MINUTE, 0, 0);
  if (slot.attempt === 1 && execMs < start) return "attempt_invalid";
  return undefined;
}

async function observePass(pass: Pass, refusal?: LaunchReason): Promise<LaunchSlotResult> {
  let result: LaunchSlotResult | undefined;
  try {
    result = refusal ? { ...NO_WORK, reason: refusal } : await verifyAndRun(pass);
    return result;
  } finally {
    const duration = Math.max(0, pass.deps.nowMs() - pass.execMs);
    const observed = result ?? { ...(pass.executed ?? NO_WORK), reason: "unexpected_error" };
    emitLaunchSlot(pass.deps.telemetry, pass.slot, observed, duration);
  }
}

async function verifyAndRun(pass: Pass): Promise<LaunchSlotResult> {
  const { query, deps, slot } = pass;
  const verified = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  const missing = slot.batch.bangumiIds.filter((id) => !verified.has(id));
  slot.missing = missing.length;
  slot.verifiedWorks = verified.size;
  if (verified.size === LAUNCH_WORK_IDS.length) return publishOnly(pass);
  if (!priorsComplete(slot.batch, verified)) return { ...NO_WORK, reason: "prior_batch_incomplete" };
  if (missing.length === 0) return { ...NO_WORK, reason: "nothing_missing" };
  return fillBatch(pass, missing);
}

function priorsComplete(batch: LaunchBatch, verified: ReadonlySet<string>): boolean {
  return priorBatchesOf(batch).every((prior) => prior.bangumiIds.every((id) => verified.has(id)));
}

async function fillBatch(pass: Pass, missing: readonly string[]): Promise<LaunchSlotResult> {
  const { query, deps, slot, upstream, execMs } = pass;
  const id = launchAttemptRunId(slot.utcDay, slot.batch.slot, slot.attempt);
  const result = await deps.runBatch(query, id, missing, upstream, execMs, deps.nowMs);
  const runId = result.runId ?? id;
  if (!result.claimed) return { ...result, runId, reason: result.reason ?? "already_claimed" };
  pass.executed = { ...result, runId };
  const after = await deps.verifyWorks(query, LAUNCH_WORK_IDS);
  const works = slot.batch.bangumiIds.filter((work) => after.has(work));
  const scan = settlementScan(slot.batch, runId, missing.length, null, works);
  const publication = after.size === LAUNCH_WORK_IDS.length ? await publishWhenWhole(pass) : undefined;
  return { ...result, scan, runId, reason: publication?.reason ?? result.reason };
}

async function publishOnly(pass: Pass): Promise<LaunchSlotResult> {
  const publication = await publishWhenWhole(pass);
  const { batch } = pass.slot;
  if (!publication.run) return { ...NO_WORK, reason: publication.reason, outcome: publication.reason === "no_final_run" ? "no_final_run" : undefined };
  const scan = settlementScan(batch, undefined, 0, publication.run, batch.bangumiIds);
  const result = { ...NO_WORK, scan, runId: publication.run.runId, reason: publication.reason };
  if (publication.reason === "publish_already_active") return result;
  return { ...result, outcome: "publish_only", activated: !publication.reason };
}

/** A replay always binds to the persisted C key and timestamp, even from A or B. */
async function publishWhenWhole({ query, store, deps }: Pass): Promise<{ run?: FinalRun; reason?: LaunchReason }> {
  if (!store) return { reason: "no_snapshot_store" };
  const run = await deps.readFinalRun(query);
  if (!run) return { reason: "no_final_run" };
  if ((await readActivation(store, run.runId)).activated) {
    await deps.gc(store);
    return { run, reason: "publish_already_active" };
  }
  const published = await deps.publish(query, store, run.runId, run.startedAt);
  if (published.status !== "published" || !(await readActivation(store, run.runId)).activated) return { run, reason: "publish_invalid" };
  await deps.gc(store);
  return { run };
}

export async function publishLaunchSnapshot(
  query: CatalogPrisma, store: ObjectStore, sourceRunId: string, createdAt: string,
): Promise<PublishResult> {
  return publishSnapshot({ query, store }, { sourceRunId, createdAt }, launchValidation);
}
