/**
 * Pure formatting helpers for duration splits. The two travel numbers —
 * transit and walk — are NEVER collapsed into one total: the visitor reads
 * how much of the leg is a train and how much is on foot, separately
 * (ADR-0002 data shape).
 */

import type { DurationSplit } from "@animichi/contract";

/** True when a duration carries any minutes at all; an all-zero leg renders nothing. */
export function durationHasTravel(duration: DurationSplit): boolean {
  return duration.transitMinutes > 0 || duration.walkMinutes > 0;
}
