import { isCalendarDate } from "../import/snapshot-fields";

/** Launch has three fixed UTC batches. Additional attempts share a separate daily budget. */

/** One batch of the launch first-fill: its slot letter, the UTC hour its `:17` cron fires at, and its works. */
export interface LaunchBatch {
  readonly slot: LaunchSlot;
  readonly hourUtc: number;
  readonly bangumiIds: readonly string[];
}

/** The three fixed batch letters. */
export type LaunchSlot = "a" | "b" | "c";

/** Batch A, 08:17 UTC. */
export const LAUNCH_BATCH_A: readonly string[] = ["160209", "259", "485", "927", "1424", "1608", "27364"];
/** Batch B, 10:17 UTC. */
export const LAUNCH_BATCH_B: readonly string[] = ["55113", "58949", "115908", "152091", "211089", "216371", "216372"];
/** Batch C, 12:17 UTC. */
export const LAUNCH_BATCH_C: readonly string[] = ["240038", "269235", "280837", "283643", "362577", "386195", "404480"];

/** The full launch manifest in slot order: A at 08:17, B at 10:17, C at 12:17 UTC. */
export const LAUNCH_BATCHES: readonly LaunchBatch[] = [
  { slot: "a", hourUtc: 8, bangumiIds: LAUNCH_BATCH_A },
  { slot: "b", hourUtc: 10, bangumiIds: LAUNCH_BATCH_B },
  { slot: "c", hourUtc: 12, bangumiIds: LAUNCH_BATCH_C },
];

/** Every launch work id in batch order (21 ids). */
export const LAUNCH_WORK_IDS: readonly string[] = LAUNCH_BATCHES.flatMap((batch) => batch.bangumiIds);

/** Distinct works per slot, independent of transport retries. */
export const LAUNCH_BATCH_SIZE = 7;

/** A launch batch never outlives the cron pass's own deadline (14 minutes). */
export const LAUNCH_BATCH_DEADLINE_MS = 14 * 60 * 1000;

export const LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY = 28;
export const LAUNCH_MAX_ATTEMPTS_PER_SLOT_PER_UTC_DAY = 2;

export interface LaunchRunKey {
  readonly utcDay: string;
  readonly slot: LaunchSlot;
  readonly attempt: number;
}

export function parseLaunchRunId(runId: string): LaunchRunKey | null {
  const match = /^launch-(\d{4}-\d{2}-\d{2})-([abc])(?:-r([2-9]|[1-9]\d+))?$/.exec(runId);
  if (match === null) return null;
  const [, utcDay, slot, suffix] = match;
  if (utcDay === undefined || !isCalendarDate(utcDay)) return null;
  if (slot !== "a" && slot !== "b" && slot !== "c") return null;
  const attempt = Number(suffix ?? 1);
  return Number.isSafeInteger(attempt) ? { utcDay, slot, attempt } : null;
}

export function launchAttemptRunId(utcDay: string, slot: LaunchSlot, attempt: number): string {
  const id = "launch-" + utcDay + "-" + slot + (attempt === 1 ? "" : "-r" + String(attempt));
  if (parseLaunchRunId(id) === null) throw new RangeError("Invalid launch run key");
  return id;
}

export function launchRunId(utcDay: string, slot: LaunchSlot): string {
  return launchAttemptRunId(utcDay, slot, 1);
}

/** The batch whose UTC slot the epoch falls into: `:17` of the batch's hour, or null outside every slot. */
export const LAUNCH_SLOT_MINUTE = 17;

export function launchSlotAt(epochMs: number): LaunchBatch | null {
  const date = new Date(epochMs);
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  if (minute !== LAUNCH_SLOT_MINUTE) return null;
  return LAUNCH_BATCHES.find((batch) => batch.hourUtc === hour) ?? null;
}

/**
 * How late after its scheduled instant a launch slot delivery may still run —
 * the per-batch deadline itself (14 minutes) plus the scheduling slack the
 * cron platform adds. A delivery older than this belongs to a firing the fill
 * has already written off: letting it start would spend the NEW day's work
 * attempts on the OLD day's batch.
 */
export const LAUNCH_SLOT_MAX_LATENESS_MS = 15 * 60 * 1000;

/**
 * THE unified launch slot resolution — the one check every launch door runs
 * before opening anything. A delivery binds to its batch only when ALL of
 * these hold:
 *
 *   - the event's own scheduled time is an exact UTC slot (08:17, 10:17 or
 *     12:17 — the wall clock never decides, so a delayed delivery still runs
 *     the slot it was fired for);
 *   - the execution happens on the SAME UTC date as the event, so a
 *     next-day redelivery of yesterday's firing can never consume today's
 *     batch attempts;
 *   - the delay is within `LAUNCH_SLOT_MAX_LATENESS_MS` — never negative
 *     (a clock skew backward is not a delivery either).
 *
 * Anything else resolves to no batch: no slot, no date, too late.
 */
export function resolveLaunchSlot(eventMs: number, execMs: number): LaunchBatch | null {
  const batch = launchSlotAt(eventMs);
  if (batch === null) return null;
  if (new Date(eventMs).toISOString().slice(0, 10) !== new Date(execMs).toISOString().slice(0, 10)) return null;
  const lateness = execMs - eventMs;
  if (lateness < 0 || lateness > LAUNCH_SLOT_MAX_LATENESS_MS) return null;
  return batch;
}

/** The batches that must have completed before `batch` may run, in order (none for A). */
export function priorBatchesOf(batch: LaunchBatch): readonly LaunchBatch[] {
  const index = LAUNCH_BATCHES.indexOf(batch);
  return LAUNCH_BATCHES.slice(0, index);
}

/** The manifest shape the repo-config audit and the worker test suite both pin: 21 unique positive ids in three batches of seven. */
export function launchManifestProblems(): readonly string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const id of LAUNCH_WORK_IDS) {
    if (!/^[1-9]\d*$/.test(id)) problems.push("launch work id is not a positive integer: " + id);
    if (seen.has(id)) problems.push("launch work id duplicated: " + id);
    seen.add(id);
  }
  if (LAUNCH_WORK_IDS.length !== 21) problems.push("launch manifest must contain 21 works");
  for (const batch of LAUNCH_BATCHES) {
    if (batch.bangumiIds.length !== LAUNCH_BATCH_SIZE) {
      problems.push("launch batch " + batch.slot + " holds " + String(batch.bangumiIds.length) + " works, expected " + String(LAUNCH_BATCH_SIZE));
    }
  }
  return problems;
}
