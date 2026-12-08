import type { PostgresClient } from "@prisma/orm-postgres/runtime";
import type { Contract } from "@animichi/pi-session-neon/types";

const PAGE_SIZE = 50;

/** How long one wake waits for a registration still in flight; the session's next message queues behind that wake. */
const REGISTRATION_WAIT_MS = 5_000;

type RecoveryTransaction = Parameters<Parameters<PostgresClient<Contract>["transaction"]>[0]>[0];
/** The client, or one transaction on it. */
type RecoveryReader = Pick<PostgresClient<Contract>, "orm">;

export function scanSelectionIntents(db: RecoveryReader, sessionId: string, afterId?: string) {
  return db.orm.public.AgentAdmission.where({ sessionId, kind: "selection" })
    .where((row) => row.state.in(["pending", "accepted"]))
    .orderBy((row) => row.id.asc()).cursor(afterId === undefined ? {} : { id: afterId })
    .limit(PAGE_SIZE).all();
}

export function scanAdmissionIntents(db: RecoveryReader, sessionId: string, afterId?: string) {
  return db.orm.public.AgentAdmission.where({ sessionId, kind: "model" })
    .where((row) => row.state.in(["pending", "accepted"]))
    .orderBy((row) => row.id.asc()).cursor(afterId === undefined ? {} : { id: afterId })
    .limit(PAGE_SIZE).all();
}

export function scanUnsettledOperations(db: RecoveryReader, sessionId: string, afterOperationId?: string) {
  return db.orm.public.AgentSettlement.where((row) => row.settledAt.isNull())
    .where((row) => row.admission.some((admission) => admission.sessionId.eq(sessionId)))
    .orderBy((row) => row.operationId.asc()).cursor(afterOperationId === undefined ? {} : { operationId: afterOperationId })
    .limit(PAGE_SIZE).all();
}

/** A registration holds its session's row, through its foreign key, until it commits or rolls back. `FOR UPDATE` waits
 * for that; `FOR NO KEY UPDATE` would not. */
async function awaitRegistrations(db: PostgresClient<Contract>, tx: RecoveryTransaction, sessionId: string) {
  await tx.query(db.raw.sql`SELECT set_config('lock_timeout', ${`${String(REGISTRATION_WAIT_MS)}ms`}, true) AS bound`.returnsRow({ bound: "pg/text@1" }).build());
  const held = await tx.query(db.raw.sql`SELECT id FROM pi_sessions WHERE id = ${sessionId} FOR UPDATE`.returnsRow({ id: "pg/text@1" }).build());
  if (held.length === 0) throw new Error("The session's row is missing, so no scan can prove its work finished");
}

/** Whether a wake of this session would find anything to recover, a registration whose commit is still in flight
 * included. A read that fails, or that cannot wait such a commit out, rejects: it is never proof that nothing is left. */
export function hasUnfinishedWork(db: PostgresClient<Contract>, sessionId: string) {
  return db.transaction(async (tx) => {
    await awaitRegistrations(db, tx, sessionId);
    for (const scan of [scanAdmissionIntents, scanUnsettledOperations, scanSelectionIntents]) {
      if ((await scan(tx, sessionId)).length > 0) return true;
    }
    return false;
  });
}
