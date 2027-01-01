/**
 * One attempt's execution within a daily run (#1006 AC1/AC3/AC6): ingest the
 * selected due works inside the budget, fold their outcomes into the attempt's
 * snapshot, and decide the run's status from THIS attempt's own evidence.
 *
 * Split from `daily-run.ts` so the orchestration (claim, resume, record) and
 * the execution (selection processing and its verdict) change for separate
 * reasons. The completion verdict lives here and nowhere else: a run is
 * complete only when every work the cap-truncated selection handed this
 * attempt published — never on the strength of markers an earlier attempt
 * recorded, which are the day's accounting, not this attempt's success.
 */
import { Budget, INGEST_WORK_COST } from "./budgets";
import { mergeDiscovery, type DiscoveryResult } from "./discovery";
import { emptyPublished, pendingWithinCap } from "./run-resume";
import { selectDueWorks, tiersFromConfig, type DueWork } from "./tiers";
import type {
  RunFailure,
  RunPlan,
  RunPorts,
  RunSnapshot,
  RunSource,
  RunWorkOutcome,
  SourceOutcome,
} from "./daily-run";

/** One attempt's own snapshot: every failure in it is one this attempt recorded, so its status counts nothing carried. */
export interface AttemptSnapshot extends RunSnapshot {
  failures: RunFailure[];
}

/** This attempt's own completion evidence: what of its selection published, and how many it started. */
export interface AttemptTally {
  /** Of the selected works, the ones it published. */
  ingested: number;
  /** The works this attempt started: everything except an `exhausted` unstarted stop. */
  attempted: number;
}

/**
 * What an `ingested` work is marked with in `RunSnapshot.published`. A number,
 * because every reader of that map keeps only numeric values, the code that
 * recorded versions there included.
 */
const PUBLISHED_MARKER = 1;

/** Ingest the due works this run id has not published yet; the status counts this attempt alone. */
export async function runAttempt(
  ports: RunPorts,
  plan: RunPlan,
  published: ReadonlyMap<string, number>,
  startedAtMs: number | null,
): Promise<AttemptSnapshot> {
  const budget = new Budget(plan.policy.budget);
  const merged = mergeDiscovery(plan.knownIds, plan.discovery, plan.policy.newWorkCap);
  const due = selectDueWorks(plan.tiered, tiersFromConfig(plan.policy.tierIntervals), plan.epochMs, plan.policy.budget.workLimit);
  const snapshot = freshSnapshot(merged, startedAtMs, published);
  const pending = pendingWithinCap(due, published, plan.policy.budget.workLimit);
  const tally = await executeDue(ports, pending, snapshot, budget, plan.policy.sourceFailures);
  snapshot.scan = { due: due.length, attempted: tally.attempted };
  snapshot.status = finalStatus(pending.length, tally);
  return snapshot;
}

/** A zeroed snapshot for a fresh run, seeding the works an earlier attempt published. */
export function freshSnapshot(
  targets: DiscoveryResult,
  startedAtMs: number | null,
  seed: ReadonlyMap<string, number> = emptyPublished(),
): AttemptSnapshot {
  return {
    status: "running",
    targets,
    sources: sourceLedger(),
    budgetUsed: { workUsed: 0, requestUsed: 0 },
    firstExhausted: null,
    failures: [],
    published: Object.fromEntries(seed),
    startedAtMs,
  };
}

/** A zeroed per-source ledger for the two upstream sources. */
function sourceLedger(): Record<string, SourceOutcome> {
  return { bangumi: zeroSource(), anitabi: zeroSource() };
}

function zeroSource(): SourceOutcome {
  return { attempted: 0, ok: 0, failed: 0, empty: 0 };
}

/** Ingest each selected work until a budget is exhausted or the set is processed; report the tally. */
async function executeDue(
  ports: RunPorts,
  due: readonly DueWork[],
  snapshot: AttemptSnapshot,
  budget: Budget,
  sourceFailures: RunPlan["policy"]["sourceFailures"],
): Promise<AttemptTally> {
  const tally: AttemptTally = { ingested: 0, attempted: 0 };
  for (const work of due) {
    if (budget.firstExhausted() !== null) break;
    const outcome = await ports.ingestWork(work.bangumiId, work.tier, budget);
    if (outcome.outcome === "exhausted") {
      // The stop's own spend is part of the attempt's evidence: a denial at
      // the egress boundary still cost the subject request, and the snapshot
      // the run persists must carry it rather than the stale pre-stop usage.
      snapshot.budgetUsed = budget.usage();
      snapshot.firstExhausted = budget.blockedBy(INGEST_WORK_COST);
      break;
    }
    tally.attempted += 1;
    if (applyOutcome(snapshot, budget, work.bangumiId, outcome)) tally.ingested += 1;
    if (sourceFailures === "record-and-stop-on-refusal" && recordSourceFailure(snapshot, work.bangumiId, outcome)) break;
  }
  if (budget.firstExhausted() !== null) snapshot.firstExhausted = budget.firstExhausted();
  return tally;
}

/** Record the current work before breaking the loop. Unstarted works have no ledger entry. */
function recordSourceFailure(snapshot: AttemptSnapshot, bangumiId: string, outcome: RunWorkOutcome): boolean {
  if (outcome.outcome !== "empty" && outcome.outcome !== "fetchFailed") return false;
  snapshot.failures.push({ bangumiId, stage: "fetch", reason: outcome.reason });
  return outcome.outcome === "fetchFailed" && outcome.systemRefusal === true;
}

/**
 * Fold one work outcome into the snapshot ledger; true only when the work
 * published. `exhausted` never reaches this fold: the loop above stops at it
 * before any accounting, because an unstarted work is neither a success nor
 * a failure of this attempt.
 */
function applyOutcome(
  snapshot: AttemptSnapshot,
  budget: Budget,
  bangumiId: string,
  outcome: Exclude<RunWorkOutcome, { outcome: "exhausted" }>,
): boolean {
  snapshot.budgetUsed = budget.usage();
  if (outcome.outcome === "ingested") {
    snapshot.published[bangumiId] = PUBLISHED_MARKER;
    markSource(snapshot.sources, "bangumi", "ok");
    markSource(snapshot.sources, "anitabi", "ok");
    return true;
  }
  if (outcome.outcome === "empty") {
    markSource(snapshot.sources, outcome.source, "empty");
    markOther(snapshot.sources, outcome.source, "ok");
    return false;
  }
  if (outcome.outcome === "fetchFailed") {
    for (const source of outcome.attempted) {
      markSource(snapshot.sources, source, source === outcome.source ? "failed" : "ok");
    }
    return false;
  }
  snapshot.failures.push({ bangumiId, stage: outcome.stage, reason: outcome.reason });
  markSource(snapshot.sources, "bangumi", "ok");
  markSource(snapshot.sources, "anitabi", "ok");
  return false;
}

/** Tally one source as a given outcome (attempted + the specific counter). */
function markSource(ledger: Record<string, SourceOutcome>, source: RunSource, field: keyof SourceOutcome): void {
  const entry = ledger[source];
  if (entry) {
    entry[field] = entry[field] + 1;
    entry.attempted = entry.attempted + 1;
  }
}

/** Tally the OTHER source as ok (the one that did not fail/empty). */
function markOther(ledger: Record<string, SourceOutcome>, source: RunSource, field: keyof SourceOutcome): void {
  const other: RunSource = source === "bangumi" ? "anitabi" : "bangumi";
  markSource(ledger, other, field);
}

/**
 * The final run status from this attempt's evidence alone. Works the cap or a
 * budget cut excluded are neither failures nor successes, so `selected` counts
 * only what this attempt could have done: fewer selected than were due means
 * the run already spent its day.
 */
function finalStatus(selected: number, tally: AttemptTally): RunSnapshot["status"] {
  // An empty selection is complete: nothing was left for the day to do —
  // because nothing was due, or because earlier attempts already spent the
  // day's cap. It is never complete while a selected work went unpublished.
  if (tally.ingested === selected) return "complete";
  if (tally.ingested > 0) return "partial";
  return "failed";
}
