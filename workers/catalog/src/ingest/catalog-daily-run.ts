/**
 * Production composition of the daily discovery + ingest run (#1006).
 *
 * Wires the run protocol (daily-run.ts) to this request's Prisma runtime: run
 * persistence over catalog_runs (run-store.ts), per-work ingest with provenance
 * + raw-history capture (run-ingest.ts), and bounded raw-history cleanup
 * (raw-history.ts). The caller supplies the epoch clock and the discovery inputs
 * + known/tiered works so the scheduled handler owns upstream discovery while the
 * run owns the durable protocol.
 *
 * Every collaborator below is a plan over the shared contract, so the run takes
 * ONE seam — the request's {@link CatalogPrisma} — rather than a database handle
 * per module.
 */
import { dailyRunKey, type DiscoveryInput } from "./discovery";
import { runDailyIngestWith, type RunPlan, type RunPolicy, type RunPorts } from "./daily-run";
import type { DailyRunOutcome } from "../publish/daily-snapshot";
import type { TieredWork } from "./tiers";
import { beginRunRow, markRunFailedRow, readRunRow, recordRunRow } from "./run-store";
import { cleanupRawHistory } from "./raw-history";
import { ingestRunWork } from "./run-ingest";
import { JobStore } from "./jobs";
import { coordinateLessAlarm } from "./run-alarm";
import { consoleUpstreamAlarm } from "./upstream-alarm";
import type { UpstreamAccess } from "./sources";
import type { CatalogPrisma } from "../db/prisma";

/** Inputs the scheduled handler resolves before the run starts. */
export interface DailyRunInputs {
  discovery: readonly DiscoveryInput[];
  knownIds: ReadonlySet<string>;
  tiered: readonly TieredWork[];
}

/**
 * Run the daily ingest for `epochMs`; returns the run outcome (id + createdAt) so
 * the published snapshot matches the run that produced it (issue #1012).
 * `upstream` carries the egress signing key and the pass's deadline signal.
 */
export async function catalogDailyRun(
  query: CatalogPrisma,
  epochMs: number,
  inputs: DailyRunInputs,
  policy: RunPolicy,
  upstream: UpstreamAccess = {},
  runId: string = dailyRunKey(epochMs),
): Promise<DailyRunOutcome> {
  const plan: RunPlan = { runId, epochMs, discovery: inputs.discovery, knownIds: inputs.knownIds, tiered: inputs.tiered, policy };
  const ports = catalogPorts(query, runId, policy.keepHistory, upstream, policy.staleRunningMs);
  const run = await runDailyIngestWith({ ...ports, ingestWork: alarmingIngest(query, ports.ingestWork) }, plan);
  // A completed run reused from the store keeps its persisted start time so a
  // same-day retry replays that run's publish instead of minting a new snapshot.
  const createdAtMs = run.startedAtMs ?? epochMs;
  return { status: run.status, runId, createdAt: new Date(createdAtMs).toISOString(), scan: run.scan };
}

/**
 * Ingest one work, then let the run's one-line alarm speak for a coordinate-less
 * answer (./run-alarm). The run's own ledger records the work's failure either
 * way; the alarm is about the source, and the hourly drain's live record of it
 * silences the run.
 */
function alarmingIngest(query: CatalogPrisma, ingest: RunPorts["ingestWork"]): RunPorts["ingestWork"] {
  const alarm = coordinateLessAlarm(new JobStore(query), consoleUpstreamAlarm());
  return async (bangumiId, tier, budget) => {
    const outcome = await ingest(bangumiId, tier, budget);
    if (outcome.outcome === "pipelineFailed" && outcome.noCoordinates !== undefined) {
      await alarm.noCoordinates(bangumiId, outcome.noCoordinates);
    }
    return outcome;
  };
}

/** The staleness window the mark-failed fence uses when a caller does not name the policy's own. */
const DEFAULT_STALE_RUNNING_MS = 6 * 60 * 60 * 1000;

/** The RunPorts bound to one request's Prisma runtime for one run id (#1792: egress required for anitabi). */
export function catalogPorts(
  query: CatalogPrisma,
  runId: string,
  keepHistory: number,
  upstream: UpstreamAccess = {},
  policyStaleMs = DEFAULT_STALE_RUNNING_MS,
): RunPorts {
  return {
    readRun: (id) => readRunRow(query, id),
    beginRun: (id) => beginRunRow(query, id),
    recordRun: (id, snapshot, lease) => recordRunRow(query, id, snapshot, lease),
    ingestWork: (bangumiId, tier, budget) => ingestRunWork(query, bangumiId, runId, budget, upstream),
    cleanup: (id) => cleanupRawHistory(query, id, keepHistory),
    markRunFailed: async (id) => { await markRunFailedRow(query, id, policyStaleMs); },
  };
}
