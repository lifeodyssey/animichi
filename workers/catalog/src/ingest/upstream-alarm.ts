/**
 * The upstream alarm: the one signal a source answering badly raises, as
 * opposed to the per-job rows it parks.
 *
 * A source that cannot be used cannot be used for any job, so the alarm is
 * keyed on the source AND the kind, not the job: it is raised only when no live
 * row of the same kind for the same source is already on record
 * (`hasLiveRefusal` / `hasLiveNoCoordinates` in `jobs.ts`). The parked rows are
 * the ledger — nothing else is stored. One alarm speaks for the source as long
 * as any of its rows of that kind stays live, re-parked by each recheck; only
 * after every one has lapsed does the next answer of that kind start a new
 * episode and raise a new alarm. Two answers racing in parallel requests can
 * each see an empty ledger, so the bound is one per concurrent racer, not
 * strictly one.
 *
 * Two kinds alarm, because both mean "every job against this source fails the
 * same way until a person looks": a refusal (`upstream_refused`), and points
 * arriving with no coordinates at all (`no_coordinates`) — a work whose whole
 * point list is unusable is the source's answer, not one job's bad luck. A
 * fault, or our own egress refusing, is transient or ours, so it stays in the
 * rows and raises nothing.
 */
import { IngestErrorCode } from "./ingest-failure";
import type { UpstreamName } from "./upstream-failures";

/** The failure kinds the alarm speaks for. */
export type UpstreamAlarmCode =
  | typeof IngestErrorCode.UpstreamRefused
  | typeof IngestErrorCode.NoCoordinates;

/** One source's answer, as the first job to meet it saw it. */
export interface UpstreamReport {
  readonly code: UpstreamAlarmCode;
  readonly upstream: UpstreamName;
  readonly workId: string;
  /** The parked row's text: the cause, then what to do about it. */
  readonly detail: string;
}

/** Where an answer goes once it is due; injectable so the count is testable. */
export interface UpstreamAlarm {
  upstreamAlarm(report: UpstreamReport): void;
}

/** The stable event name a log search or an alert rule keys on, one per kind. */
const ALARM_EVENTS: Record<UpstreamAlarmCode, string> = {
  [IngestErrorCode.UpstreamRefused]: "ingest.upstream_refused",
  [IngestErrorCode.NoCoordinates]: "ingest.upstream_no_coordinates",
};

/** The default alarm: one structured error record per episode in the Worker's own logs. */
export function consoleUpstreamAlarm(): UpstreamAlarm {
  return { upstreamAlarm: logAlarm };
}

function logAlarm(report: UpstreamReport): void {
  console.error({
    event: ALARM_EVENTS[report.code],
    upstream: report.upstream,
    work_id: report.workId,
    detail: report.detail,
  });
}
