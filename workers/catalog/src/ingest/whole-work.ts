/**
 * The first ask for a work nobody has fetched: claim it and run its whole
 * ingest inside the request, then say how it ended.
 *
 * August's attempt ran the ingest in `waitUntil` AFTER the response, where the
 * runtime leaves a request about thirty seconds; it was killed mid-fetch with
 * its claim still held and not one line logged (#1229). Here the answer waits
 * for the ingest, so the caller is still connected and nothing is cut short by
 * the response. The run is ALSO handed to `waitUntil`, but only so that a
 * caller who leaves does not take the invocation with them: the run's
 * `finally` can still give its claim back. It is not moved to the background.
 *
 * The fetch has a time limit (`RequestBudget`); the ingest's database work after
 * it is one transaction and is not interrupted, so a work is either whole or
 * absent. A run that is stopped (the limit, or the caller leaving) gives its
 * claim back at once, so no asker is locked out for the claim's 15 minutes and
 * the hourly drain can take the work. A run that failed has parked its own
 * claim already; the release is then a fenced no-op.
 */
import { ORPCError } from "@orpc/server";
import type { IngestLifecycle, IngestResult } from "./ingest-bangumi";
import type { JobClaim } from "./jobs";
import type { RequestBudget } from "./request-budget";
import type { FetchLike } from "./sources";

/**
 * How the first ask's whole-work ingest ended. A caller who left is not an
 * outcome: the run rethrows the reason they left with.
 */
export type WholeWorkOutcome =
  /** Fetched and stored; every point is published. */
  | "ingested"
  /** The upstream has no points for the work, and the answer is recorded. */
  | "empty"
  /** The ingest failed and parked the work: an upstream error, a refusal, an answer with no usable position. */
  | "failed"
  /**
   * The egress refused on its ceiling. One ceiling counts every operation and the
   * service decides before it relays, so the first-ten preview would be refused
   * too: the way out must not ask for it.
   */
  | "over_ceiling"
  /** The time limit ended the fetch; the work is back to pending. */
  | "timed_out"
  /** Another asker holds the work, or its claim was taken over: it is theirs to answer. */
  | "held";

/** What the run depends on of its request: its time, its caller, and the invocation's `waitUntil`. */
export interface RequestScope {
  budget: RequestBudget;
  /** The caller's signal: it aborts when they leave. */
  signal?: AbortSignal;
  waitUntil?: (run: Promise<unknown>) => void;
}

/** One request's whole-work ingest over the ingest lifecycle. */
export class WholeWorkIngest {
  constructor(private readonly ingest: IngestLifecycle, private readonly request: RequestScope) {}

  /** Claim the work and run it to its end, or report why it did not. */
  run(bangumiId: string, fetchImpl?: FetchLike): Promise<WholeWorkOutcome> {
    const run = this.claimAndRun(bangumiId, fetchImpl);
    this.hold(run);
    return run;
  }

  /** Hand the run to `waitUntil`; a host that refuses it must not break an answer that is already on its way. */
  private hold(run: Promise<WholeWorkOutcome>): void {
    try {
      this.request.waitUntil?.(run.catch(() => undefined));
    } catch (refusal) {
      console.error("[whole-work] waitUntil refused the run; the answer still waits for it", refusal);
    }
  }

  private async claimAndRun(bangumiId: string, fetchImpl?: FetchLike): Promise<WholeWorkOutcome> {
    const claim = await this.ingest.claim(bangumiId);
    if (typeof claim === "string") return claim === "empty" ? "empty" : "held";
    return this.runClaimed(claim, fetchImpl);
  }

  private async runClaimed(claim: JobClaim, fetchImpl?: FetchLike): Promise<WholeWorkOutcome> {
    const signal = this.request.budget.wholeWorkSignal(this.request.signal);
    try {
      return outcomeOf(await this.ingest.runClaimed(claim, { fetchImpl, signal }));
    } catch (error) {
      await this.giveBack(claim);
      return this.stoppedAs(error, signal);
    }
  }

  /** The run was stopped or threw: give the claim back, and never let that hide how the run ended. */
  private async giveBack(claim: JobClaim): Promise<void> {
    try {
      await this.ingest.release(claim);
    } catch (releaseError) {
      console.error(`[whole-work] could not give back the claim on work ${claim.workId}`, releaseError);
    }
  }

  /** A caller who left is rethrown; the time limit and a parked upstream failure are outcomes; anything else is a bug. */
  private stoppedAs(error: unknown, signal: AbortSignal): WholeWorkOutcome {
    if (this.request.signal?.aborted === true) throw error;
    if (signal.aborted) return "timed_out";
    if (isUpstreamUnavailable(error)) return "failed";
    throw error;
  }
}

function outcomeOf(result: IngestResult): WholeWorkOutcome {
  if (result.status === "ingested") return "ingested";
  if (result.status === "empty") return "empty";
  if (result.status === "failed") return result.refusal === "ceiling" ? "over_ceiling" : "failed";
  return "held";
}

/** The typed 502 a parked upstream failure is rethrown as. */
function isUpstreamUnavailable(error: unknown): boolean {
  return error instanceof ORPCError && error.code === "UPSTREAM_UNAVAILABLE";
}
