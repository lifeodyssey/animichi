/**
 * The settlement emission drivers: when each pipeline kind emits its one
 * `catalog_settlement` summary, and with what inputs.
 *
 * Emission is gated on two things:
 *
 *   - a telemetry environment (production/staging — development never emits,
 *     matching the media contract);
 *   - a REAL SCAN having executed in this invocation. A reused complete row,
 *     a lost claim and a denied cron never emit: a `due === 0` line with
 *     `scanned: true` is only ever the truth of a genuine empty scan.
 *
 * Every driver is failure-isolated: a throwing readback or sink is swallowed
 * whole, so telemetry can never corrupt a commit, an activation or the cron
 * pass itself — the settlement is observability, never a pipeline stage.
 */
import type { CatalogPrisma } from "../db/prisma";
import type { ObjectStore } from "../publish/object-store";
import { telemetryEnvironment, type TelemetrySink } from "../media/telemetry";
import type { RuntimeEnvironment } from "../operational-config";
import type { DailyRunOutcome } from "../publish/daily-snapshot";
import { assembleRunSettlement, emitSettlement } from "./settle";

/** The telemetry context every settlement emission reads: environment and sink. */
export interface SettlementTelemetry {
  readonly environment: RuntimeEnvironment;
  readonly sink: TelemetrySink;
}

/** The UTC day one run id is keyed to (`daily-YYYY-MM-DD`, `launch-YYYY-MM-DD-x`, `canary-YYYY-MM-DD`). */
export function utcDayOfRunId(runId: string): string {
  const match = /(\d{4}-\d{2}-\d{2})/.exec(runId);
  return match?.[1] ?? "";
}

/**
 * Emit the daily-pipeline settlement for one finished pass — the production
 * cron's `dailyDiscover`, the manual full ingest and the canary all land here,
 * differing only in `kind`. Nothing emits when the pass never scanned (a
 * reused row or a lost claim), because then there is nothing new to settle —
 * EXCEPT the one scanless pass with real new evidence: a same-day retry that
 * reused the complete run row yet ACTIVATED the snapshot fresh (`publishedFresh`),
 * which settles the run row's committed truth rather than a scan.
 */
export async function emitRunSettlement(
  query: CatalogPrisma,
  telemetry: SettlementTelemetry,
  store: ObjectStore | null,
  kind: "daily" | "canary",
  outcome: DailyRunOutcome,
  durationMs: number,
): Promise<void> {
  if (outcome.scan === undefined && outcome.publishedFresh !== true) return;
  await isolated(async () => {
    const env = telemetryEnvironment(telemetry.environment);
    if (env === undefined) return;
    // The scan path is the fresh attempt's own record. The publishedFresh
    // path is a same-day retry that reused the complete row yet activated
    // fresh: zero upstream ingests ran here, `due` is DERIVED from the run
    // row's published works so `committedWorks === due` holds exactly, and
    // `scanned` stays true only for the empty completed run (due 0 is only
    // ever the truth of a genuine scan), false for the non-empty retry.
    const event = await assembleRunSettlement(query, {
      env,
      kind,
      runId: outcome.runId,
      utcDay: utcDayOfRunId(outcome.runId),
      batch: null,
      scanned: outcome.scan !== undefined,
      due: outcome.scan?.due,
      attempted: outcome.scan?.attempted ?? 0,
      durationMs,
      store,
    });
    emitSettlement(telemetry.sink, event);
  });
}

/** The launch slot pass's scan record: the batch it bound to and the works it verified missing. */
export interface LaunchScan {
  readonly batch: "A" | "B" | "C";
  readonly runId: string;
  readonly missing: number;
  readonly works: readonly string[];
}

/**
 * Emit the first-fill settlement for one launch slot pass. The batch letters
 * are the contract's UPPERCASE `A`/`B`/`C`, the counts verify against the
 * batch's fixed work ids, and batch C's activation is verified against the
 * live pointer — `sourceRunId` must equal this run's id for `activated`.
 */
export async function emitFirstFillSettlement(
  query: CatalogPrisma,
  telemetry: SettlementTelemetry,
  store: ObjectStore | null,
  scan: LaunchScan,
  attempted: number,
  durationMs: number,
): Promise<void> {
  await isolated(async () => {
    const env = telemetryEnvironment(telemetry.environment);
    if (env === undefined) return;
    const event = await assembleRunSettlement(query, {
      env,
      kind: "first_fill",
      runId: scan.runId,
      utcDay: utcDayOfRunId(scan.runId),
      batch: scan.batch,
      scanned: true,
      due: scan.missing,
      attempted,
      durationMs,
      works: scan.works,
      store,
    });
    emitSettlement(telemetry.sink, event);
  });
}

/** Telemetry is observability: a failure in it must never reach the pipeline it observes. */
async function isolated(emit: () => Promise<void>): Promise<void> {
  try {
    await emit();
  } catch {
    // A settlement that cannot verify itself is dropped, never faked and never thrown through.
  }
}
