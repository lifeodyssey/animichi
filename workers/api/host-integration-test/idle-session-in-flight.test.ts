/**
 * SUT: whether `SessionAgent` stops waking itself while a registration's commit is still in flight
 * (`src/agent/recovery/scan.ts`, `hasUnfinishedWork`). A host that loses its connection as it commits cannot tell
 * whether the row landed, and a wake that reads just before it lands sees nothing. Such a wake must wait for the
 * outcome, and must not stop the session when it cannot have one.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { businessWorker } from "./worker.ts";
import { registrationInFlight } from "./registration-in-flight.ts";
import { armedWakes, entry, NOTHING_ARMED, post, SCAN_ARMED, stoppedSession, wake } from "./idle-session.ts";

void test("a selection that commits after a wake began to look keeps the session waking", { timeout: 60_000 }, async (context) => {
  const { worker } = await businessWorker(context, {}, entry);
  await stoppedSession(context, worker);
  const registration = await registrationInFlight(context);
  const woken = post(worker, "/wake");
  await Promise.race([woken, registration.waitedOn]);
  await registration.commit();
  const response = await woken;
  assert.equal(response.status, 200, await response.text());
  assert.deepEqual(await armedWakes(worker), SCAN_ARMED);
});

void test("a wake that cannot learn a registration's outcome in time keeps waking, and stops once it rolls back", { timeout: 60_000 }, async (context) => {
  const { worker } = await businessWorker(context, {}, entry);
  await stoppedSession(context, worker);
  const registration = await registrationInFlight(context);
  const gaveUp = await post(worker, "/wake");
  assert.equal(gaveUp.status, 500, await gaveUp.text());
  assert.deepEqual(await armedWakes(worker), SCAN_ARMED);
  await registration.rollback();
  await wake(worker);
  assert.deepEqual(await armedWakes(worker), NOTHING_ARMED);
});
