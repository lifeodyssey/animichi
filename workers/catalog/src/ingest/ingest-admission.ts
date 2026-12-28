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
 * daily inventory that still needs those slots. The winner reserves before
 * its first fetch; anything but a clean admission hands the claim back
 * unsettled — `pending`, no failure, no negative cache — so the work stays
 * drainable rather than looking attempted or stuck behind a holder nobody is.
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
 * The winner's admission step: reserve the distinct-work slot, and on ANY
 * non-admission hand the claim back before this call ends. A denial is the
 * deferral — logged, reported as held elsewhere, no fetch sent and nothing
 * parked; a throw releases the claim too, because an errored reservation
 * never reached an upstream either, and then propagates: the caller's pass
 * counts it as the failure it is, with the row left drainable rather than
 * stuck behind a claim nobody runs.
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
    throw err;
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
