/**
 * SUT: how soon a started `SessionAgent` with nothing left to recover stops waking itself
 * (`src/agent/host/session-agent.ts`, `onStart` and `wakeSession`). Every start arms the recovery scan again, so the
 * first wake after it must leave nothing armed.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { FAST_RECOVERY_SCAN } from "./wake-cadence.ts";
import { businessWorker, submission } from "./worker.ts";
import { nextNotification } from "./notification.ts";
import { armedWakes, entry, NOTHING_ARMED, post, SCAN_ARMED, stoppedSession, wake } from "./idle-session.ts";

/** A cadence the earlier version never armed, so its own row and the new one are two. */
const OTHER_CADENCE = { TEST_WAKE_INTERVAL_MS: "3000" };

void test("a session an earlier version left waking stops at its first wake, with no request sent to it", { timeout: 90_000 }, async (context) => {
  const { worker, restart } = await businessWorker(context, { ...FAST_RECOVERY_SCAN, TEST_NEVER_STOPS: "true" }, entry);
  assert.deepEqual(await armedWakes(worker), SCAN_ARMED);
  const woken = await nextNotification(context, "host_test_woken");
  await restart({ TEST_NEVER_STOPS: "false", ...OTHER_CADENCE });
  assert.equal(await woken.arrived, JSON.stringify(NOTHING_ARMED));
});

void test("a reader who reconnects to a stopped session wakes it once more at most", async (context) => {
  const { worker, restart } = await businessWorker(context, {}, entry);
  const operationId = await stoppedSession(context, worker);
  const restarted = await restart();
  const watched = await post(restarted, "/watch", { ...submission, operationId });
  assert.equal(watched.status, 200, await watched.text());
  assert.deepEqual(await armedWakes(restarted), SCAN_ARMED);
  await wake(restarted);
  assert.deepEqual(await armedWakes(restarted), NOTHING_ARMED);
});
