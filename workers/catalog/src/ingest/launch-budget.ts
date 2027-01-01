import type { CatalogPrisma } from "../db/prisma";
import { insertOrIgnore, lockLedgerPlan, reserveLedgerKey } from "../db/plans";
import { LAUNCH_BATCH_SIZE, LAUNCH_MAX_WORK_ATTEMPTS_PER_UTC_DAY as CAP, parseLaunchRunId } from "./launch-works";

function ledgerId(day: string): string {
  return `launch-usage-${day}`;
}

export async function readLaunchUsage(query: CatalogPrisma, day: string): Promise<number> {
  const plan = query.builder.public.catalog_runs.select("published_versions")
    .where((row, match) => match.eq(row.run_id, ledgerId(day))).build();
  const [row] = await query.executor.query(plan);
  return Object.keys(row?.published_versions ?? {}).length;
}

async function ensureLedger(tx: CatalogPrisma, runId: string) {
  const insert = tx.builder.public.catalog_runs.insert([{ run_id: runId, status: "ledger", published_versions: {} }])
    .returning("run_id").build();
  const created = await tx.executor.query(insertOrIgnore(insert));
  const locked = await tx.executor.query(lockLedgerPlan(tx, runId));
  if (locked.length !== 1) throw new Error("Missing launch ledger lock");
  return created.length === 1;
}

async function dayHistory(tx: CatalogPrisma, day: string) {
  const prefix = `launch-${day}-%`;
  const plan = tx.builder.public.catalog_runs.select("run_id", "status", "budget_used")
    .where((row, match) => match.raw`${row.run_id} like ${prefix}`.returns("pg/bool@1")).build();
  const rows = await tx.executor.query(plan);
  return rows.flatMap((row) => {
    const key = parseLaunchRunId(row.run_id);
    return key === null ? [] : [{ ...key, runId: row.run_id, status: row.status, used: legacyCost(row.budget_used) }];
  });
}

/** A pre-rollout run may have died before writing its accounting snapshot. */
function legacyCost(budget: unknown): number {
  if (typeof budget !== "object" || budget === null || !("workUsed" in budget)) return LAUNCH_BATCH_SIZE;
  const count = budget.workUsed;
  return typeof count === "number" && Number.isInteger(count) ? Math.max(count, LAUNCH_BATCH_SIZE) : LAUNCH_BATCH_SIZE;
}

async function seedLedger(tx: CatalogPrisma, day: string, used: number): Promise<number> {
  const count = Math.min(CAP, used);
  if (count === 0) return 0;
  const keys = Object.fromEntries(Array.from({ length: count }, (_, index) => [`legacy:${String(index)}`, 1]));
  const plan = tx.builder.public.catalog_runs.update({ published_versions: keys })
    .where((row, match) => match.eq(row.run_id, ledgerId(day))).build();
  await tx.executor.query(plan);
  return count;
}

/** Caller holds this transaction through the winning run insert. Only the
 * ledger creator accounts for legacy rows. Later runs pay per work instead. */
export async function lockLaunchDay(tx: CatalogPrisma, day: string) {
  const created = await ensureLedger(tx, ledgerId(day));
  const history = await dayHistory(tx, day);
  const used = created
    ? await seedLedger(tx, day, history.reduce((total, row) => total + row.used, 0))
    : await readLaunchUsage(tx, day);
  return { history, remaining: CAP - used };
}

/** The claim normally created today's row already. A midnight rollover can
 * hit an uninitialized day, so retry a miss after the same locked seeding. */
export async function reserveLaunchWorkAttempt(
  query: CatalogPrisma, day: string, workId: string, runId: string,
): Promise<"admitted" | "denied"> {
  const plan = reserveLedgerKey(query, ledgerId(day), `${runId}:${workId}`, CAP);
  if ((await query.executor.query(plan)).length > 0) return "admitted";
  return query.transaction(async (tx) => {
    await lockLaunchDay(tx, day);
    return (await tx.executor.query(plan)).length > 0 ? "admitted" : "denied";
  });
}
