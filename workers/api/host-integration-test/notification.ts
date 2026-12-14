import { once } from "node:events";
import type { TestContext } from "node:test";
import type { Notification } from "pg";
import { pool } from "./postgres.ts";

const NOTIFICATION_BOUND_MS = 45_000;

/** The payload of the channel's next notification, or undefined when none arrives in time. It listens from before it
 * returns, so start it before whatever is expected to notify. */
export async function nextNotification(context: TestContext, channel: "host_test_settled" | "host_test_terminal" | "host_test_woken") {
  const observer = await pool.connect();
  context.after(async () => { try { await observer.query("UNLISTEN *"); } finally { observer.release(); } });
  await observer.query(`UNLISTEN *; LISTEN ${channel}`);
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(NOTIFICATION_BOUND_MS)]);
  return { arrived: once(observer, "notification", { signal }).then(([event]: Notification[]) => event?.payload, () => undefined) };
}
