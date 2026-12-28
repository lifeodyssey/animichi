/**
 * The launch first-fill work manifest (owner decision 2026-12-28, pinned in
 * `docs/ops/anitabi-egress.md` §"Production's first catalog seed").
 *
 * Production's first catalog fill is exactly these 21 Bangumi ids, ingested
 * in three fixed batches of seven keyed to the UTC slots the hourly `:17`
 * cron already fires at: batch A at 08:17, batch B at 10:17, batch C at 12:17.
 * The first fill is capped at 21 work attempts per UTC day; the three slots
 * and the batch size make that ceiling structural — one slot carries at most
 * one batch, and a batch is at most seven works.
 *
 * This module is a pure manifest plus pure slot arithmetic: no clock is read
 * here, so every caller hands the epoch in and tests drive it with a fake
 * clock. The launch run id is STABLE for its date and slot
 * (`launch-YYYY-MM-DD-a|b|c`) so a duplicate cron delivery converges on the
 * same durable row, and a new day mints a new id — which is exactly what makes
 * the next day's slot a fresh attempt that fills only the still-missing works.
 */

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

/** Every work a launch batch attempts in one pass — the 1A ceiling per-work ingress cost is one egress request. */
export const LAUNCH_BATCH_SIZE = 7;

/** A launch batch never outlives the cron pass's own deadline (14 minutes). */
export const LAUNCH_BATCH_DEADLINE_MS = 14 * 60 * 1000;

/** The launch fill never attempts more than this many works in one UTC day (3 slots x 7 works). */
export const LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY = 21;

/** The slot a launch run row is keyed by, resolved from a run id or built for a date. */
export function launchRunId(dateUtc: string, slot: LaunchSlot): string {
  return "launch-" + dateUtc + "-" + slot;
}

/** The UTC date part of an epoch, in the same form `dailyRunKey` stamps. */
export function utcDateOf(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/** The batch whose UTC slot the epoch falls into: `:17` of the batch's hour, or null outside every slot. */
export function launchSlotAt(epochMs: number): LaunchBatch | null {
  const date = new Date(epochMs);
  const hour = date.getUTCHours();
  const minute = date.getUTCMinutes();
  if (minute !== 17) return null;
  return LAUNCH_BATCHES.find((batch) => batch.hourUtc === hour) ?? null;
}

/** The batches that must have completed before `batch` may run, in order (none for A). */
export function priorBatchesOf(batch: LaunchBatch): readonly LaunchBatch[] {
  const index = LAUNCH_BATCHES.indexOf(batch);
  return LAUNCH_BATCHES.slice(0, index);
}

/** The manifest shape the repo-config audit and the worker boot both pin: 21 unique positive ids in three batches of seven. */
export function launchManifestProblems(): readonly string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const id of LAUNCH_WORK_IDS) {
    if (!/^[1-9]\d*$/.test(id)) problems.push("launch work id is not a positive integer: " + id);
    if (seen.has(id)) problems.push("launch work id duplicated: " + id);
    seen.add(id);
  }
  if (LAUNCH_WORK_IDS.length !== LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY) {
    problems.push("launch manifest holds " + String(LAUNCH_WORK_IDS.length) + " works, expected " + String(LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY));
  }
  for (const batch of LAUNCH_BATCHES) {
    if (batch.bangumiIds.length !== LAUNCH_BATCH_SIZE) {
      problems.push("launch batch " + batch.slot + " holds " + String(batch.bangumiIds.length) + " works, expected " + String(LAUNCH_BATCH_SIZE));
    }
  }
  return problems;
}
