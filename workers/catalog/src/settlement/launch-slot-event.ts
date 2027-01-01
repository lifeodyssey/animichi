import type { ClaimRefusal } from "../ingest/launch-attempts";
import { LAUNCH_WORK_IDS, launchSlotAt, parseLaunchRunId, type LaunchBatch } from "../ingest/launch-works";
import { emitLine, telemetryEnvironment } from "../media/telemetry";
import { utcDateOf } from "../operational-config";
import type { LaunchClock, LaunchSlotResult } from "../scheduled/launch-catalog";
import type { SettlementTelemetry } from "./emit";

export type LaunchReason = ClaimRefusal | "attempt_invalid" | "utc_day_mismatch" | "manual_not_production"
  | "manual_not_launch_mode" | "prior_batch_incomplete" | "nothing_missing" | "daily_attempt_budget"
  | "egress_ceiling" | "egress_refused" | "work_failures" | "distinct_admission_denied" | "deadline"
  | "publish_invalid" | "no_final_run" | "no_snapshot_store" | "publish_already_active"
  | "unexpected_error" | "late_delivery" | "cross_day_delivery";

export interface LaunchWorkFailure {
  bangumiId: string;
  stage: "fetch" | "enrich" | "quality";
  reasonCode: LaunchReason;
}

export const LAUNCH_ACTOR = /^[A-Za-z0-9_.[\]-]{1,100}$/;
export const LAUNCH_WORKFLOW_RUN = /^[A-Za-z0-9_.:/#-]{1,200}$/;

export interface LaunchAudit {
  requestedBy?: string;
  workflowRunId?: string;
}

export interface SlotObservation extends LaunchAudit {
  source: "cron" | "manual";
  utcDay: string;
  batch: LaunchBatch;
  attempt: number;
  missing?: number;
  verifiedWorks?: number;
}

const SKIPPED_REASONS = new Set<LaunchReason>(["already_claimed", "nothing_missing", "publish_already_active"]);
const FAILED_REASONS = new Set<LaunchReason>(["unexpected_error", "no_snapshot_store", "publish_invalid"]);

function outcome(source: SlotObservation["source"], result: LaunchSlotResult) {
  const { reason } = result;
  if (reason) {
    if (SKIPPED_REASONS.has(reason)) return "skipped";
    if (FAILED_REASONS.has(reason)) return "failed";
    if (reason === "no_final_run") return "refused";
  }
  if (result.outcome === "publish_only") return "publish_only";
  if (result.claimed) return reason === undefined && result.failed === 0 ? "executed" : "failed";
  return source === "cron" ? "skipped" : "refused";
}

/** Only manifest identifiers, fixed codes and counters cross the logging boundary. */
function counters(slot: SlotObservation, result: LaunchSlotResult) {
  const failures = result.failedWorks ?? [];
  return {
    attempted: result.attempted, ingested: result.ingested, failed: result.failed,
    skipped: slot.missing === undefined ? 0 : slot.batch.bangumiIds.length - slot.missing,
    missing: slot.missing ?? null, verifiedWorks: slot.verifiedWorks ?? null,
    budgetRemaining: result.budgetRemaining ?? null, reclaimed: result.reclaimed ?? false,
    failedWorks: failures.filter((work) => LAUNCH_WORK_IDS.includes(work.bangumiId))
      .map(({ bangumiId, stage, reasonCode }) => ({ bangumiId, stage, reasonCode })),
  };
}

function audit(slot: SlotObservation) {
  return {
    requestedBy: slot.requestedBy && LAUNCH_ACTOR.test(slot.requestedBy) ? slot.requestedBy : null,
    workflowRunId: slot.workflowRunId && LAUNCH_WORKFLOW_RUN.test(slot.workflowRunId) ? slot.workflowRunId : null,
  };
}

export function emitLaunchSlot(
  telemetry: SettlementTelemetry | null | undefined, slot: SlotObservation, result: LaunchSlotResult, durationMs: number,
): void {
  if (!telemetry) return;
  const env = telemetryEnvironment(telemetry.environment);
  if (env === undefined) return;
  const id = result.runId ?? "";
  const attempt = Number.isSafeInteger(slot.attempt) && slot.attempt >= 1 ? slot.attempt : null;
  emitLine(telemetry.sink, {
    event: "catalog_launch_slot", env, source: slot.source, utcDay: slot.utcDay, batch: slot.batch.slot.toUpperCase(),
    ...audit(slot), attempt, runId: parseLaunchRunId(id) === null ? null : id, durationMs,
    outcome: outcome(slot.source, result), reason: result.reason ?? null, ...counters(slot, result),
  });
}

export function emitMissedLaunch(telemetry: SettlementTelemetry | null | undefined, clock: LaunchClock): void {
  const batch = launchSlotAt(clock.eventMs);
  if (batch === null) return;
  const utcDay = utcDateOf(clock.eventMs);
  const reason = utcDay === utcDateOf(clock.execMs) ? "late_delivery" : "cross_day_delivery";
  emitLaunchSlot(telemetry, { batch, utcDay, source: "cron", attempt: 1 },
    { attempted: 0, ingested: 0, failed: 0, skipped: 0, reason }, 0);
}
