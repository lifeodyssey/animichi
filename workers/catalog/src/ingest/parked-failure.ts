/**
 * How a failed ingest parks behind the negative cache: the shape of the TTL
 * policy `IngestBangumi` (`./ingest-bangumi`) is built with, the `ingest_jobs`
 * row one classified failure parks as — its kind, the text a person reads, the
 * stage it stopped at, and how long the work stays unclaimable — and the order
 * in which a park raises the source's alarm. What kind a failure is, and what
 * its row tells the person reading it, is `./ingest-failure`'s taxonomy; the
 * TTL values themselves are `DEFAULT_INGEST_TTL` in `./ingest-bangumi`.
 */
import {
  failedStage, IngestErrorCode, operatorRecord, type IngestFailure,
} from "./ingest-failure";
import type { ClaimWrite, FailureOptions, JobClaim } from "./jobs";
import type { UpstreamAlarm, UpstreamReport } from "./upstream-alarm";
import type { UpstreamName } from "./upstream-failures";

/** Negative-cache TTL policy for `IngestBangumi`. */
export interface IngestTtl {
  failureSeconds: number;
  refusalSeconds: number;
  emptySeconds: number;
  egressSeconds: number;
  noCoordinatesSeconds: number;
}

/** The store writes a park needs; the ingest lifecycle's store port is this plus the rest. */
export interface ParkSink {
  markFailed(claim: JobClaim, opts: FailureOptions): Promise<ClaimWrite>;
  /** Whether a refusal from `upstream` is already parked behind a live negative cache. */
  hasLiveRefusal(upstream: UpstreamName): Promise<boolean>;
  /** Whether a coordinate-less answer from `upstream` is already parked behind a live negative cache. */
  hasLiveNoCoordinates(upstream: UpstreamName): Promise<boolean>;
}

/** The row `failure` parks as under `ttl`. */
export function parkedFailure(ttl: IngestTtl, failure: IngestFailure): FailureOptions {
  return {
    errorCode: failure.code, ttlSeconds: parkedSeconds(ttl, failure.code),
    error: operatorRecord(failure), stage: failedStage(failure),
  };
}

/**
 * Park `failure` behind the negative cache, then raise the source's alarm when
 * this is a new episode of an alarming kind.
 *
 * The due check runs BEFORE the write: the row this park writes is itself live
 * afterwards, so asking after it would answer "already on record" for the very
 * answer being parked. A lost claim parks nothing and raises nothing — the
 * work's outcome is the winner's to record.
 */
export async function parkFailure(
  sink: ParkSink,
  ttl: IngestTtl,
  alarm: UpstreamAlarm,
  claim: JobClaim,
  failure: IngestFailure,
): Promise<ClaimWrite> {
  const episode = await alarmEpisode(sink, failure);
  const write = await sink.markFailed(claim, parkedFailure(ttl, failure));
  if (episode !== null) alarm.upstreamAlarm({ ...episode, workId: claim.workId });
  return write;
}

/** The alarm this failure starts, or null when it alarms none or starts no new episode. */
async function alarmEpisode(sink: ParkSink, failure: IngestFailure): Promise<Omit<UpstreamReport, "workId"> | null> {
  const upstream = failure.upstream;
  if (upstream === null || !isAlarming(failure.code)) return null;
  const live = failure.code === IngestErrorCode.UpstreamRefused
    ? await sink.hasLiveRefusal(upstream)
    : await sink.hasLiveNoCoordinates(upstream);
  return live ? null : { code: failure.code, upstream, detail: operatorRecord(failure) };
}

/** Whether a kind speaks for the source rather than for one job. */
function isAlarming(code: IngestErrorCode): code is UpstreamReport["code"] {
  return code === IngestErrorCode.UpstreamRefused || code === IngestErrorCode.NoCoordinates;
}

/** How long each kind parks before the work is claimable again. */
function parkedSeconds(ttl: IngestTtl, code: IngestErrorCode): number {
  if (code === IngestErrorCode.NotFound) return ttl.emptySeconds;
  if (code === IngestErrorCode.UpstreamRefused) return ttl.refusalSeconds;
  if (code === IngestErrorCode.EgressRefused) return ttl.egressSeconds;
  if (code === IngestErrorCode.NoCoordinates) return ttl.noCoordinatesSeconds;
  return ttl.failureSeconds;
}
