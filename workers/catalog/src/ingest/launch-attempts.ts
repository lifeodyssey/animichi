import type { CatalogPrisma } from "../db/prisma";
import type { RunClaim } from "./daily-run";
import { lockLaunchDay } from "./launch-budget";
import { LAUNCH_BATCH_DEADLINE_MS, LAUNCH_MAX_ATTEMPTS_PER_SLOT_PER_UTC_DAY, parseLaunchRunId, type LaunchRunKey } from "./launch-works";
import { claimRunRowExclusive, markRunFailedRow, readRunRow } from "./run-store";

const STALE_AFTER_MS = LAUNCH_BATCH_DEADLINE_MS + 60_000;

export type ClaimRefusal = "already_claimed" | "attempt_not_next" | "manual_attempt_limit"
  | "prior_attempt_running" | "already_complete" | "daily_attempt_budget_insufficient";

type Allocation = { claim: RunClaim; reclaimed: boolean } | { reason: ClaimRefusal; budgetRemaining?: number };
type Day = Awaited<ReturnType<typeof lockLaunchDay>>;
type Prior = Day["history"][number];

export async function claimLaunchAttempt(query: CatalogPrisma, runId: string, missing: number): Promise<Allocation> {
  const key = parseLaunchRunId(runId);
  if (key === null) throw new RangeError("Invalid launch run key");
  if (key.attempt > LAUNCH_MAX_ATTEMPTS_PER_SLOT_PER_UTC_DAY) return { reason: "manual_attempt_limit" };
  return query.transaction(async (tx) => {
    const day = await lockLaunchDay(tx, key.utcDay);
    return allocate(tx, day, key, runId, missing);
  });
}

async function allocate(tx: CatalogPrisma, day: Day, key: LaunchRunKey, runId: string, missing: number): Promise<Allocation> {
  const slot = day.history.filter((row) => row.slot === key.slot);
  if (slot.some((row) => row.runId === runId)) return { reason: "already_claimed" };
  const latest = slot.sort((left, right) => right.attempt - left.attempt)[0];
  if (key.attempt !== (latest?.attempt ?? 0) + 1) return { reason: "attempt_not_next" };
  if (latest?.status === "complete") return { reason: "already_complete" };
  if (missing > day.remaining) return { reason: "daily_attempt_budget_insufficient", budgetRemaining: day.remaining };
  return insertAfterPrior(tx, runId, latest);
}

async function insertAfterPrior(tx: CatalogPrisma, runId: string, prior: Prior | undefined): Promise<Allocation> {
  const running = prior?.status === "running";
  const reclaimed = running && await markRunFailedRow(tx, prior.runId, STALE_AFTER_MS);
  if (running && !reclaimed) {
    const reason = await rereadPrior(tx, prior.runId);
    if (reason) return { reason };
  }
  const claim = await claimRunRowExclusive(tx, runId);
  return claim === false ? { reason: "already_claimed" } : { claim, reclaimed };
}

async function rereadPrior(tx: CatalogPrisma, runId: string): Promise<ClaimRefusal | undefined> {
  const status = (await readRunRow(tx, runId))?.status;
  if (status === "complete") return "already_complete";
  if (status === "partial" || status === "failed") return undefined;
  return "prior_attempt_running";
}
