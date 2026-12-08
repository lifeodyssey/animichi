import type { TestContext } from "node:test";
import { blockedAdmission } from "./interleaving-postgres.ts";
import { pool, IDENTITY, SESSION } from "./postgres.ts";

const SELECTION = `INSERT INTO agent_admissions (session_id, client_message_id, kind, identity_id, payer, request_digest, selection_request)
  VALUES ($1, 'in-flight', 'selection', $2, 'anon', 'in-flight', '{"of":"points","pointIds":["never-offered"],"origin":null,"locale":"ja"}')`;

/** One open transaction on a connection of its own; the test rolls it back unless it ended first. */
async function openTransaction(context: TestContext) {
  const writer = await pool.connect();
  const ended = new AbortController();
  const end = async (statement: "COMMIT" | "ROLLBACK") => {
    if (ended.signal.aborted) return;
    ended.abort();
    try { await writer.query(statement); } finally { writer.release(); }
  };
  context.after(() => end("ROLLBACK"));
  await writer.query("BEGIN");
  return { writer, end, ended: ended.signal };
}

/** A selection the database has taken but not committed: what a host that lost its connection mid-commit leaves
 * behind. `waitedOn` ends when some other session waits for it. */
export async function registrationInFlight(context: TestContext) {
  const { writer, end, ended } = await openTransaction(context);
  await writer.query(SELECTION, [SESSION, IDENTITY]);
  const { rows: [backend] } = await writer.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
  if (!backend) throw new Error("The uncommitted writer has no PostgreSQL backend");
  return { waitedOn: blockedAdmission(backend.pid, ended).catch(() => undefined), commit: () => end("COMMIT"), rollback: () => end("ROLLBACK") };
}
