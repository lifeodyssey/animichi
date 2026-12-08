/**
 * The daily run's alarm for a source answering without coordinates.
 *
 * One run ingests a batch, and a source that changed its point shape answers the
 * whole batch the same way. The run writes ONE line for it, not one per work,
 * and writes nothing at all when the hourly drain's own record of that episode
 * is still live — that record already spoke for the source, and the run has
 * nothing to add.
 *
 * Nothing is parked here. A parked row would make the hourly drain fetch every
 * work of the batch again once the park lapsed, spending the upstream ceiling on
 * a repeat of an answer that cannot have changed; the run's ledger already
 * records each work's failure for the day.
 */
import { IngestErrorCode, noCoordinatesFailure, operatorRecord } from "./ingest-failure";
import type { UpstreamAlarm } from "./upstream-alarm";
import type { UpstreamName } from "./upstream-failures";

/** The alarm's ledger: whether a live parked row of a kind is on record for the source. */
export interface AlarmLedger {
  hasLiveFailure(code: IngestErrorCode, upstream: UpstreamName): Promise<boolean>;
}

/** The one line a run may write about a source answering without coordinates. */
export interface RunAlarm {
  /** Report a work whose answer held points and stored none; raises at most once per run. */
  noCoordinates(bangumiId: string, pointCount: number): Promise<void>;
}

/** A run alarm over `ledger` and the source's alarm. */
export function coordinateLessAlarm(ledger: AlarmLedger, alarm: UpstreamAlarm): RunAlarm {
  const spoken = { done: false };
  return {
    noCoordinates: (bangumiId, pointCount) => speakOnce(spoken, ledger, alarm, bangumiId, pointCount),
  };
}

/** Raise the run's single line, unless this run already spoke or the source's episode is on record. */
async function speakOnce(
  spoken: { done: boolean },
  ledger: AlarmLedger,
  alarm: UpstreamAlarm,
  bangumiId: string,
  pointCount: number,
): Promise<void> {
  if (spoken.done) return;
  spoken.done = true;
  if (await ledger.hasLiveFailure(IngestErrorCode.NoCoordinates, "anitabi")) return;
  alarm.upstreamAlarm({
    code: IngestErrorCode.NoCoordinates,
    upstream: "anitabi",
    workId: bangumiId,
    detail: operatorRecord(noCoordinatesFailure(pointCount)),
  });
}
