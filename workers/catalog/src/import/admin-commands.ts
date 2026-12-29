/**
 * Protected canary + full-ingest commands (issue #1016, AC5).
 *
 * Staging runs no automatic upstream crawler (§183), but a Catalog developer
 * must be able to exercise the crawler changes through an EXPLICIT protected
 * command. fullIngest runs the same production daily pipeline (catalogDailyRun
 * with the production daily policy + discovery inventory) and mirrors the
 * production cron's publish-after-run gate; canary runs a fixed regression set
 * plus a deterministic daily rotating sample through the same pipeline with a
 * bounded policy, ingest-only. Both are exposed as admin routes guarded by
 * CATALOG_ADMIN_TOKEN and reject public/unauthorized callers.
 */
import type { CatalogPrisma } from "../db/prisma";
import { catalogDailyRun } from "../ingest/catalog-daily-run";
import { buildDailyInventory, type SeasonalResolver } from "../ingest/daily-discovery";
import { dailyPolicy } from "../operational-config";
import { distinctReservation } from "../ingest/daily-distinct";
import type { DailyRunInputs } from "../ingest/catalog-daily-run";
import type { RunPolicy } from "../ingest/daily-run";
import { publishAfterRun, type DailyPublishPorts } from "../publish/daily-snapshot";
import { publishSnapshot } from "../publish/snapshot";
import { gcSnapshots } from "../publish/snapshot-gc";
import type { ObjectStore } from "../publish/object-store";
import type { DailyRunOutcome } from "../publish/daily-snapshot";
import type { TierName, TieredWork } from "../ingest/tiers";
import type { UpstreamAccess } from "../ingest/sources";
import { bangumiSeasonResolver, SNAPSHOT_KEEP } from "../scheduled/cron-jobs";
import { emitRunSettlement, type SettlementTelemetry } from "../settlement/emit";

/** A clock seam so the rotating canary selection is deterministic in tests. */
export type Clock = () => number;

/** Fixed regression works exercised by every canary run. */
export const CANARY_FIXED_WORKS = ["2815", "3302", "70379"];

/** A pool from which the daily rotating sample is drawn deterministically. */
export const CANARY_ROTATING_POOL = ["371", "4177", "114", "3595"];

const CANARY_TIER: TierName = "high";

/**
 * The canary work set: the fixed regression works plus one rotating sample
 * chosen by the UTC day (epochMs injected — no wall-clock timing asserts).
 */
export function canarySelection(epochMs: number): readonly TieredWork[] {
  const day = Math.floor(epochMs / 86_400_000);
  const rotating = CANARY_ROTATING_POOL[day % CANARY_ROTATING_POOL.length];
  const ids = [...CANARY_FIXED_WORKS, ...(rotating === undefined ? [] : [rotating])];
  return ids.map((bangumiId) => ({ bangumiId, tier: CANARY_TIER, lastIngestedAtMs: null }));
}

/** A bounded policy so a canary exercises the pipeline without a full crawl. */
export function canaryPolicy(): RunPolicy {
  const base = dailyPolicy();
  return { ...base, newWorkCap: 5, budget: { workLimit: 6, requestLimit: 40 } };
}

/**
 * Run the explicit full ingest through the production daily pipeline (AC5).
 *
 * Mirrors the production cron exactly: it runs the same downstream daily
 * pipeline (discovery inventory + catalogDailyRun under the production daily
 * policy) and then, when the run completes AND a snapshot store is present,
 * publishes the immutable snapshot and GCs the N/N-1 pool — the same
 * publish-after-run gate the dailyDiscover cron performs. The controlled epoch
 * keeps scheduling deterministic in tests; the store is threaded from the route.
 *
 * The run and the snapshot publish it can trigger are one seam: this request's
 * {@link CatalogPrisma} runtime (#1630).
 */
export async function fullIngest(
  query: CatalogPrisma,
  epochMs: number,
  store: ObjectStore | null,
  seasonalResolver: SeasonalResolver = bangumiSeasonResolver(),
  upstream: UpstreamAccess,
  telemetry?: SettlementTelemetry,
  nowMs: () => number = Date.now,
): Promise<DailyRunOutcome> {
  const started = nowMs();
  const outcome = controlledDailyRun(query, epochMs, seasonalResolver, countedUpstream(query, epochMs, upstream));
  const ports: DailyPublishPorts = {
    runDailyIngest: () => outcome,
    publishRun: (s, sourceRunId, createdAt) =>
      publishSnapshot({ query, store: s }, { sourceRunId, createdAt }),
    gcSnapshots: (s) => gcSnapshots(s, SNAPSHOT_KEEP),
  };
  const settled = await publishAfterRun(store, ports);
  if (telemetry !== undefined) {
    await emitRunSettlement(query, telemetry, store, "daily", settled, elapsedSince(started, nowMs));
  }
  return outcome;
}

/** The production daily pipeline over a controlled epoch (discovery + run). */
function controlledDailyRun(
  query: CatalogPrisma,
  epochMs: number,
  seasonalResolver: SeasonalResolver,
  upstream: UpstreamAccess,
): Promise<DailyRunOutcome> {
  return buildDailyInventory(query, seasonalResolver).then((inventory) =>
    catalogDailyRun(query, epochMs, inventory, dailyPolicy(), upstream),
  );
}

/**
 * Run the protected canary through the production daily pipeline (AC5).
 *
 * Deliberately INGEST-ONLY: the canary exercises a bounded slice of the crawler
 * pipeline (fixed regression works + one rotating sample) and NEVER publishes a
 * snapshot or runs the publish-after-run gate. It must never mutate the
 * published catalog, and publishing a partial or rotating run would corrupt the
 * N/N-1 snapshot pool — so no ObjectStore is threaded to this command.
 */
export async function runCanaryCommand(
  query: CatalogPrisma,
  epochMs: number,
  upstream: UpstreamAccess,
  telemetry?: SettlementTelemetry,
  nowMs: () => number = Date.now,
): Promise<DailyRunOutcome> {
  const started = nowMs();
  const tiered = canarySelection(epochMs);
  const inputs: DailyRunInputs = {
    discovery: [],
    knownIds: new Set(tiered.map((work) => work.bangumiId)),
    tiered,
  };
  const outcome = await catalogDailyRun(query, epochMs, inputs, canaryPolicy(), countedUpstream(query, epochMs, upstream), canaryRunKey(epochMs));
  // The canary is ingest-only by design: no store is threaded, so its
  // activation is never verified and the event can never claim one. Its
  // `canary` kind is what keeps it from ever satisfying a daily/first_fill/
  // import settlement in the collector.
  if (telemetry !== undefined) {
    await emitRunSettlement(query, telemetry, null, "canary", outcome, elapsedSince(started, nowMs));
  }
  return outcome;
}

/** The command's elapsed time in whole non-negative milliseconds on its clock seam. */
function elapsedSince(startedMs: number, nowMs: () => number): number {
  return Math.max(0, Math.floor(nowMs() - startedMs));
}

/**
 * The upstream access of an operator-driven daily pipeline: the distinct-work
 * reservation at floor 0, keyed to the run's own UTC day. These ARE the daily
 * pipeline — the reserve protects them, so they are counted on the ledger but
 * never starved out of it.
 */
function countedUpstream(query: CatalogPrisma, epochMs: number, upstream: UpstreamAccess): UpstreamAccess {
  return { ...upstream, reserveWork: distinctReservation(query, { nowMs: () => Date.now(), reserveFloor: 0 }) };
}

/**
 * The canary's durable run id, in its own namespace: never the day's
 * `daily-YYYY-MM-DD`. Sharing the daily key once meant a successful canary
 * left a completed daily row behind, the day's real full ingest then skipped
 * its inventory as already done, and the publish gate mistook the canary's row
 * for the day's run. Under its own key a canary can neither suppress the daily
 * run nor speak for it, and the publish gate never sees its row.
 */
export function canaryRunKey(epochMs: number): string {
  return `canary-${new Date(epochMs).toISOString().slice(0, 10)}`;
}
