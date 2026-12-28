/**
 * The distinct-work admission step of the ingest lifecycle (`./ingest-bangumi`),
 * split out so the lifecycle file stays within its size budget.
 *
 * Ordering is the module's reason to exist: the singleflight claim comes
 * FIRST, the ledger reservation second. A caller a live negative cache or an
 * in-flight singleflight rejects was never going to reach an upstream, so it
 * must not spend a distinct-work slot — the egress service only counts ids a
 * relayed request actually carried, and a rejected-request reservation would
 * burn today's ledger against zero upstream traffic, blocking a disjoint
 * daily inventory that still needs those slots. The winner reserves at the
 * Anitabi egress boundary — after the Bangumi subject answer, immediately
 * before the points request — and anything but a clean admission hands the
 * claim back unsettled: `pending`, no failure, no negative cache, so the
 * work stays drainable rather than looking attempted or stuck behind a
 * holder nobody is.
 */
import type { JobClaim } from "./jobs";
import type { ReserveDistinctWork } from "./sources";
import type { IngestResult } from "./ingest-bangumi";

/** The store surface the admission step needs: just the claim release. */
export interface ClaimReleaser {
  release(claim: JobClaim): Promise<unknown>;
}

/** The loser's outcome from the persisted guard: an empty marker is its own answer, anything else is held elsewhere. */
export function guardOutcome(guard: string): IngestResult {
  if (guard === "empty") return { status: "empty", reason: "no points" };
  return { status: "in_progress" };
}

/**
 * A reservation error whose claim was ALREADY released. The pipeline's outer
 * catch must not negative-cache it: the row is back to `pending` by the time
 * this propagates, so a failure write would fence-match nothing (reporting
 * `claim_lost` and swallowing the error) — and the error itself is the
 * caller's to see, exactly as a reservation failure on any other path is.
 */
export class ReservationReleasedError extends Error {
  constructor(readonly cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = "ReservationReleasedError";
  }
}

/**
 * The winner's admission step, taken IMMEDIATELY BEFORE the Anitabi egress
 * request (the pipeline calls it after the Bangumi subject fetch succeeded):
 * reserve the distinct-work slot, and on ANY non-admission hand the claim
 * back before this call ends. A denial is the deferral — logged, reported as
 * held elsewhere, no egress request sent and nothing parked; a throw
 * releases the claim too, because an errored reservation never reached the
 * egress either, and then propagates wrapped in {@link ReservationReleasedError}
 * so the pipeline's failure parking knows the claim is already gone.
 */
export async function admitOrRelease(
  store: ClaimReleaser,
  claim: JobClaim,
  bangumiId: string,
  reserveWork: ReserveDistinctWork,
): Promise<IngestResult | undefined> {
  try {
    if ((await reserveWork(bangumiId)) !== "denied") return undefined;
  } catch (err) {
    await releaseQuietly(store, claim);
    throw new ReservationReleasedError(err);
  }
  await releaseQuietly(store, claim);
  console.warn(`[ingest] work ${bangumiId} deferred: the distinct-work UTC ledger denied admission`);
  return { status: "in_progress" };
}

/** Hand the claim back; a lost release only means a reclaimer owns the row now — logged, never thrown. */
async function releaseQuietly(store: ClaimReleaser, claim: JobClaim): Promise<void> {
  const write = await store.release(claim);
  if (write === "claim_lost") {
    console.warn(`[ingest] release of work ${claim.workId} matched no claim: a reclaimer already owns the row`);
  }
}
