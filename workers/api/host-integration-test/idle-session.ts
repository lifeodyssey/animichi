import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { Miniflare } from "miniflare";
import { nextNotification } from "./notification.ts";
import { submission } from "./worker.ts";
import type { ArmedWakes } from "./idle-session.worker.ts";

export const entry = new URL("./idle-session.worker.ts", import.meta.url);
export const NOTHING_ARMED: ArmedWakes = { schedules: [], alarmArmed: false };
/** The recurring recovery scan and nothing beside it. */
export const SCAN_ARMED: ArmedWakes = { schedules: [{ callback: "wakeSession", type: "interval" }], alarmArmed: true };

export function post(worker: Miniflare, path: string, input: object = submission) {
  return worker.dispatchFetch(`https://host.test${path}`, { method: "POST", body: JSON.stringify(input) });
}

/** One whole wake: it queues behind the wake already running, so it also outlasts that one. */
export async function wake(worker: Miniflare) {
  const response = await post(worker, "/wake");
  assert.equal(response.status, 200, await response.text());
}

export async function armedWakes(worker: Miniflare) {
  const response = await post(worker, "/armed");
  return await response.json() as ArmedWakes;
}

/** Run one turn to its settlement and answer with its operation; the wake that settled it may still be finishing. */
export async function settleTurn(context: TestContext, worker: Miniflare, input = submission) {
  const settled = await nextNotification(context, "host_test_settled");
  const response = await post(worker, "/submit", input);
  const { operationId } = await response.json() as { operationId: string };
  assert.equal(await settled.arrived, operationId);
  return operationId;
}

/** A session that finished its turn and has already stopped waking itself; answers with the turn's operation. */
export async function stoppedSession(context: TestContext, worker: Miniflare) {
  const operationId = await settleTurn(context, worker);
  await wake(worker);
  assert.deepEqual(await armedWakes(worker), NOTHING_ARMED);
  return operationId;
}
