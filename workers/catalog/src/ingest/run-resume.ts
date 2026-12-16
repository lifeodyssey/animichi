/**
 * Resuming a daily run (#1006 AC1): what an attempt inherits from the row an
 * earlier attempt of the same stable run id left. A live run is skipped, a stale
 * `running` one is reclaimed, and any other is resumed past the works it already
 * published, carrying its failure ledger forward: a retry appends to that ledger
 * and never replaces it.
 *
 * The published markers carry forward on EVERY takeover — a stale reclaim
 * included, handed to the attempt by the claim's own readback rather than by
 * its pre-claim read. They are the run id's durable accounting of what the day
 * already fetched, and the day's work cap binds the run id, not one attempt:
 * dropping them on a takeover would hand the retry a zero count, and a
 * drifting inventory could carry the day to twice the cap.
 */
import type { RunLedgerEntry, RunPlan, RunSnapshot } from "./daily-run";
import type { DueWork } from "./tiers";

/** An existing run's disposition for this attempt. */
type ResumePlan =
  | { kind: "fresh" | "stale" | "resume" }
  | { kind: "skip"; existing: RunSnapshot };

/**
 * Decide how to handle an existing run row: skip an in-flight run, reclaim a
 * stale `running` run, or resume a recorded one. What the attempt inherits —
 * the published accounting and the ledger — is NOT decided here: it comes from
 * the claim's own readback, because a concurrent attempt may rewrite the row
 * between this read and the claim.
 */
export function resumeOf(existing: RunSnapshot | null, plan: RunPlan): ResumePlan {
  if (existing === null || existing.status === "pending") return { kind: "fresh" };
  if (existing.status === "running") {
    if (isStale(existing.startedAtMs, plan.epochMs, plan.policy.staleRunningMs)) return { kind: "stale" };
    return { kind: "skip", existing };
  }
  return { kind: "resume" };
}

/** A running run is stale once it has outlived the reclaim threshold. */
function isStale(startedAtMs: number | null, nowMs: number, staleRunningMs: number): boolean {
  if (startedAtMs === null) return true;
  return nowMs - startedAtMs > staleRunningMs;
}

/** The published works of a run that has published nothing yet. */
export function emptyPublished(): ReadonlyMap<string, number> {
  return new Map();
}

/** Due works not already published by an earlier attempt of this stable run id. */
export function pendingOf(due: readonly DueWork[], published: ReadonlyMap<string, number>): readonly DueWork[] {
  if (published.size === 0) return due;
  return due.filter((work) => !published.has(work.bangumiId));
}

/**
 * The selection this attempt actually works: the due works it has not published,
 * cut to the slots the RUN has left. The work cap binds the run id across
 * attempts, so what earlier attempts already published deducts from what this
 * one may still fetch; works the cut excludes are not failures — they are the
 * day's cap doing its job.
 */
export function pendingWithinCap(
  due: readonly DueWork[],
  published: ReadonlyMap<string, number>,
  workLimit: number,
): readonly DueWork[] {
  const remaining = Math.max(0, workLimit - published.size);
  return pendingOf(due, published).slice(0, remaining);
}

/**
 * The ledger the stale-to-failed mark records: the observed failures plus the
 * reclaim entry. The mark is fenced to the still-stale running row, so a hit
 * means the row still carries exactly what this attempt read, and the reclaim
 * is on the row even if this attempt never records.
 */
export function carriedFailures(existing: RunSnapshot | null): readonly RunLedgerEntry[] {
  const recorded = existing?.failures ?? [];
  return [...recorded, { stage: "reclaim", reason: "stale-reclaimed" }];
}
