import type pg from "pg";

/** How often a lock-waiter wait polls pg_stat_activity, in milliseconds. */
export const LOCK_WAITER_POLL_INTERVAL_MS = 10;
/** How many polls a lock-waiter wait makes before failing, in iterations. */
export const LOCK_WAITER_MAX_POLLS = 500;

/** How many sessions in this database are currently waiting on a lock. */
export async function countLockWaiters(pool: pg.Pool): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
  );
  return rows[0]?.n ?? 0;
}

/** Wait until at least `expectedWaiters` sessions are queued on a lock. */
export async function awaitLockWaiters(pool: pg.Pool, expectedWaiters: number): Promise<void> {
  for (let poll = 0; poll < LOCK_WAITER_MAX_POLLS; poll++) {
    if ((await countLockWaiters(pool)) >= expectedWaiters) return;
    await new Promise((resolve) => setTimeout(resolve, LOCK_WAITER_POLL_INTERVAL_MS));
  }
  throw new Error(`fewer than ${String(expectedWaiters)} sessions ever waited on a lock`);
}

/**
 * Hold one transaction open until `expectedWaiters` writers have queued on it,
 * roll it back, and settle the writers. The holder's connection is destroyed
 * rather than returned, so a failed wait never leaves its transaction open.
 */
export async function withHeldTransaction<T>(
  pool: pg.Pool,
  hold: (holder: pg.PoolClient) => Promise<void>,
  startWriters: () => Promise<T>,
  expectedWaiters: number,
): Promise<T> {
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await hold(holder);
    const pending = startWriters();
    await awaitLockWaiters(pool, expectedWaiters);
    await holder.query("ROLLBACK");
    return await pending;
  } finally {
    holder.release(true);
  }
}
