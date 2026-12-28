/**
 * IngestBangumi — the application use case that owns the complete Bangumi
 * ingest lifecycle for one title id:
 *
 *   claim (singleflight) -> fetch upstream -> raw persistence -> enrich ->
 *   publish -> completion, with every failure parked behind the negative cache.
 *
 * The publish reports how many points it stored, and a work whose answer held
 * points but stored none is a failure, not a completion: otherwise the drain
 * logs `ingested=1` over an empty catalog row — the work is recorded done with
 * nothing published and the day's run records a success for an empty result.
 *
 * It composes three outbound ports — `source`, `store`, `publisher` — so the
 * pipeline is testable with in-memory fakes and the workerd/Neon adapters stay
 * out of the use case. Retry policy is owned HERE, in the negative-cache TTLs:
 * an empty upstream parks for a week (`emptySeconds`), a refusing upstream for
 * a day (`refusalSeconds`), an answer with no usable coordinate for a day
 * (`noCoordinatesSeconds` — the same one-look-a-day cadence, because the fix is
 * on the upstream's side), any other failure for an hour (`failureSeconds`),
 * and the claim re-acquires once the TTL elapses. What kind of failure a row
 * records is `./ingest-failure`'s taxonomy; which TTL a kind parks for, the row
 * it parks as, and the alarm that park raises are `./parked-failure`'s.
 *
 * Pipeline callers funnel through {@link ingest}: it acquires the claim and
 * runs the pipeline, or reports the persisted guard without touching upstream.
 *
 * Only the two writes that settle the claim are fenced on it: the completion
 * (`markDone`) and the failure (`markFailed`). When another invocation has
 * taken the claim over, the fenced write changes nothing and the run reports
 * `claim_lost`, because the work's outcome is the winner's to write; a lost
 * failure parks nothing and raises no alarm. The raw writes and the publish are
 * not fenced: whatever of them a losing run reached before its fenced write —
 * both raw rows, then the work's enriched catalog rows — stays written.
 *
 * The caller's `signal` (a cron pass's deadline) aborts the upstream requests
 * and nothing after them. An abort while the run still waits on them aborts
 * them, and the run rethrows the caller's reason with nothing written but its
 * claim. Once both have answered, an abort no longer stops the run: it goes on
 * and settles the claim as usual, except that an error it then throws is
 * rethrown rather than parked, and the rows written before it stay. A stopped
 * run parks nothing behind the negative cache — a stop is not the upstream
 * failing — and its claim lapses after RUNNING_TTL like any stopped holder's.
 *
 * The pipeline phases live as module-level functions over a bundled
 * {@link IngestRuntime}; the class keeps only the public lifecycle surface.
 * Writes go through the `store` port's builder plans over this request's Prisma
 * runtime, consistent with the ingest layer owning all mutations.
 */
import type { CatalogPrisma } from "../db/prisma";
import { enrichWork, type EnrichResult } from "../enrich/enrich";
import { upstreamUnavailable } from "../adapters/inbound/http/errors";
import type { EgressRefusalReason } from "./egress-refusal";
import {
  classifyIngestFailure, IngestErrorCode, noCoordinatesFailure, type IngestFailure,
} from "./ingest-failure";
import { admitOrRelease, fetchPointsAdmitted, guardOutcome, ReservationReleasedError } from "./ingest-admission";
import { JobStore, type ClaimWrite, type IngestGuard, type JobClaim } from "./jobs";
import type { RetryOptions } from "./retry";
import { parkFailure, type IngestTtl, type ParkSink } from "./parked-failure";
import { consoleUpstreamAlarm, type UpstreamAlarm } from "./upstream-alarm";
import { saveRawAnitabi as writeRawAnitabi, saveRawBangumi as writeRawBangumi, type RawPayload } from "./raw-store";
import {
  fetchAnitabiPoints,
  fetchBangumiSubject,
  type AnitabiPoint,
  type BangumiSubject,
  type FetchLike,
  type ReserveDistinctWork,
  UpstreamFetchError,
} from "./sources";
export type { ReserveDistinctWork } from "./sources";

/**
 * Negative-cache TTLs: retry ordinary failures hourly, recheck empties weekly.
 * A refusal is not a failure that clears with time, so its TTL is a recheck
 * cadence rather than a backoff: one request per refused work per day, so
 * restored access is picked up within a day without being asked for hourly.
 * An egress refusal is OURS, not the upstream's: the ceiling clears within
 * the hour, so it parks for an hour — never for the upstream's 24h (#1792).
 */
export const DEFAULT_INGEST_TTL = {
  failureSeconds: 60 * 60,
  refusalSeconds: 24 * 60 * 60,
  emptySeconds: 7 * 24 * 60 * 60,
  egressSeconds: 60 * 60,
  noCoordinatesSeconds: 24 * 60 * 60,
} as const;

/** Knobs for {@link IngestBangumi.ingest} (defaulted for prod; tests inject `fetchImpl`). */
export interface IngestBangumiOptions {
  fetchImpl?: FetchLike;
  /** The caller's cancellation: it aborts the upstream requests in flight; the module header says what a run it stops has written. */
  signal?: AbortSignal;
  /** The upstream retry policy (tests and launch batches use a single attempt); absent = the default policy. */
  retry?: RetryOptions;
  /**
   * The distinct-work reservation the production cron composition carries
   * (`./daily-distinct`): the spend is counted only AFTER the singleflight
   * claim is won — a call the negative cache or a live singleflight rejects
   * never reaches an upstream, so it must never burn a ledger slot — and a
   * denial releases the claim back to `pending` with nothing parked, so the
   * pass defers the work to the next UTC day. Absent in tests and on paths
   * with no ceiling exposure of their own.
   */
  reserveWork?: ReserveDistinctWork;
}

/**
 * Discriminated union: the outcome of one {@link IngestBangumi.ingest} call.
 * `claim_lost` is a run whose claim another invocation took over before it
 * finished: its fenced completion or failure write changed nothing, and the
 * work's outcome is the winner's (the module header says what it did write).
 */
export type IngestResult =
  | { status: "ingested"; pointCount: number }
  | { status: "in_progress" }
  | { status: "empty"; reason: string }
  | { status: "failed"; reason: string; refusal?: EgressRefusalReason }
  | { status: "claim_lost" };

/** Upstream source port: fetch the Bangumi subject + Anitabi points, under the run's fetch and signal. */
export interface IngestSource {
  fetchBangumi(bangumiId: string, call: IngestBangumiOptions): Promise<BangumiSubject>;
  fetchPoints(bangumiId: string, call: IngestBangumiOptions): Promise<AnitabiPoint[]>;
}

/** Persistence store port: raw-zone writes + the ingest_jobs state machine. */
export interface IngestStore extends ParkSink {
  acquire(bangumiId: string): Promise<JobClaim | null>;
  guard(bangumiId: string): Promise<IngestGuard>;
  /** Hand a claim back unsettled — `pending`, no failure, no negative cache — for a caller that took the gate but will not run. */
  release(claim: JobClaim): Promise<ClaimWrite>;
  markDone(claim: JobClaim): Promise<ClaimWrite>;
  saveRawBangumi(bangumiId: string, payload: RawPayload): Promise<void>;
  saveRawAnitabi(bangumiId: string, payload: RawPayload): Promise<void>;
}

/** Publisher port: enrich the raw zone into the catalog rows, in one transaction. */
export interface IngestPublisher {
  publish(bangumiId: string): Promise<EnrichResult>;
}

/** The ports + TTL an ingest phase needs, bundled so module helpers stay small. */
interface IngestRuntime {
  source: IngestSource;
  store: IngestStore;
  publisher: IngestPublisher;
  ttl: IngestTtl;
  alarm: UpstreamAlarm;
}

/** The complete Bangumi ingest lifecycle, composed over three ports. */
export class IngestBangumi {
  private readonly runtime: IngestRuntime;
  constructor(
    source: IngestSource,
    store: IngestStore,
    publisher: IngestPublisher,
    ttl: IngestTtl = DEFAULT_INGEST_TTL,
    alarm: UpstreamAlarm = consoleUpstreamAlarm(),
  ) {
    this.runtime = { source, store, publisher, ttl, alarm };
  }

  /**
   * Only the singleflight winner runs the pipeline, and only the winner ever
   * touches the distinct-work ledger — at the Anitabi egress boundary, not
   * before the first fetch. A caller a live negative cache or an in-flight
   * singleflight rejects never reaches an upstream, so it never spends a
   * slot; a winner whose subject fetch fails never reaches the egress, so it
   * never spends one either. The reservation fires after the subject answer,
   * immediately before the points request: the ledger charge lands on the
   * UTC day the egress call itself will land in even when the subject fetch
   * straddled midnight. A denied admission releases the claim back to
   * `pending` — no failure written, no negative cache set — so the work
   * waits drainable for the next UTC day rather than looking attempted.
   */
  async ingest(bangumiId: string, opts: IngestBangumiOptions = {}): Promise<IngestResult> {
    const claim = await this.runtime.store.acquire(bangumiId);
    if (claim === null) return guardOutcome(await this.runtime.store.guard(bangumiId));
    return runSafely(this.runtime, claim, opts);
  }
}

/** Negative-cache every failure and preserve typed upstream transport errors; a caller's stop is rethrown unrecorded. */
async function runSafely(runtime: IngestRuntime, claim: JobClaim, call: IngestBangumiOptions): Promise<IngestResult> {
  try {
    return await runPipeline(runtime, claim, call);
  } catch (err) {
    // A reservation error released the claim before it threw: there is
    // nothing to negative-cache (the row is already pending) and the error
    // itself is the caller's, so it propagates unwrapped and unparked. The
    // unwrap comes FIRST, so even an abort landing in the same instant
    // propagates the reservation's own error rather than the wrapper the
    // admission step raised.
    if (err instanceof ReservationReleasedError) throw err.cause;
    if (call.signal?.aborted === true) throw err;
    return parkThrownFailure(runtime, claim, err);
  }
}

/** Park the classified failure; rethrow upstream failures as defined 502s, unless the claim was lost. */
async function parkThrownFailure(runtime: IngestRuntime, claim: JobClaim, err: unknown): Promise<IngestResult> {
  const result = await fail(runtime, claim, classifyIngestFailure(err));
  // An egress refusal is deliberately NOT rethrown as UPSTREAM_UNAVAILABLE: the
  // upstream never answered, our ceiling clears within the hour, and the
  // parked row's `egress_refused` code is the signal a human reads (#1792).
  if (err instanceof UpstreamFetchError && result.status !== "claim_lost") throw upstreamUnavailable(err.upstream, err);
  return result;
}

/** Fetch -> reserve -> fetch -> raw -> enrich -> publish -> completion for the held claim. */
async function runPipeline(runtime: IngestRuntime, claim: JobClaim, call: IngestBangumiOptions): Promise<IngestResult> {
  // Serial in egress order: the subject answers first (it costs the ledger
  // nothing), THEN the reservation fires immediately before the points
  // request — the exact boundary the egress service counts at. A subject
  // failure therefore never spends a distinct slot, and a midnight crossed
  // during the subject fetch charges the day the egress request lands in.
  const subject = await runtime.source.fetchBangumi(claim.workId, call);
  if (call.reserveWork !== undefined) {
    const admission = await admitOrRelease(runtime.store, claim, claim.workId, call.reserveWork);
    if (admission !== undefined) return admission;
  }
  const fetched = await fetchPointsAdmitted(runtime.source, runtime.store, claim, call);
  if (!fetched.ok) return fetched.deferral;
  const points = fetched.points;
  if (points.length === 0) return fail(runtime, claim, { code: IngestErrorCode.NotFound, cause: "no points", upstream: null });
  await runtime.store.saveRawBangumi(claim.workId, subject);
  await runtime.store.saveRawAnitabi(claim.workId, points);
  const enriched = await runtime.publisher.publish(claim.workId);
  if (enriched.pointCount === 0) return fail(runtime, claim, noCoordinatesFailure(points.length));
  if (await runtime.store.markDone(claim) === "claim_lost") return claimLost(claim);
  return { status: "ingested", pointCount: enriched.pointCount };
}

/**
 * The run's outcome is not this caller's to record: another invocation took the
 * claim over, and the fenced write changed nothing. Logged so the overlap is
 * visible; the caller counts the work as held elsewhere, never as done.
 */
function claimLost(claim: JobClaim): IngestResult {
  console.warn(`[ingest] claim lost for work ${claim.workId}: another invocation took the job over, so this run's outcome was not recorded`);
  return { status: "claim_lost" };
}

/** Negative-cache the failure (clears the 'running' row), alarm a new episode, report it. */
async function fail(runtime: IngestRuntime, claim: JobClaim, failure: IngestFailure): Promise<IngestResult> {
  const parked = await parkFailure(runtime.store, runtime.ttl, runtime.alarm, claim, failure);
  if (parked === "claim_lost") return claimLost(claim);
  const status = failure.code === IngestErrorCode.NotFound ? "empty" : "failed";
  return failure.refusal === undefined ? { status, reason: failure.cause } : { status, reason: failure.cause, refusal: failure.refusal };
}

/** The production `IngestBangumi` over this request's Prisma seam (#1792: egress required for anitabi). */
export function catalogIngestBangumi(
  query: CatalogPrisma,
  egressSigningKey?: string,
  alarm: UpstreamAlarm = consoleUpstreamAlarm(),
): IngestBangumi {
  const jobs = new JobStore(query);
  return new IngestBangumi(
    {
      fetchBangumi: (bangumiId, call) => fetchBangumiSubject(bangumiId, call),
      fetchPoints: (bangumiId, call) => fetchAnitabiPoints(bangumiId, { ...call, egressSigningKey }),
    },
    {
      acquire: (bangumiId) => jobs.acquire(bangumiId),
      guard: (bangumiId) => jobs.guard(bangumiId),
      release: (claim) => jobs.release(claim),
      markDone: (claim) => jobs.markDone(claim),
      markFailed: (claim, opts) => jobs.markFailed(claim, opts),
      hasLiveFailure: (code, upstream) => jobs.hasLiveFailure(code, upstream),
      saveRawBangumi: (bangumiId, payload) => writeRawBangumi(query, bangumiId, payload),
      saveRawAnitabi: (bangumiId, payload) => writeRawAnitabi(query, bangumiId, payload),
    },
    { publish: (bangumiId) => enrichWork(query, bangumiId) },
    DEFAULT_INGEST_TTL,
    alarm,
  );
}
