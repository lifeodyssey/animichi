import { redactedCause } from "./redacted-cause";

/**
 * #1958 — one line per sub-step, emitted when the sub-step starts.
 *
 * `named(step, work)` prefixes a failure with the sub-step that THREW, which leaves a call that
 * only stops answering silent: CD's 2026-09-24 preflight timed out with an empty log. This line
 * records which step the migrator was in when it went quiet.
 *
 * `console.log`, not `console.error`: the error channel is the one the refusal paths keep clean
 * of driver detail on purpose (`test/preflight.worker.failures.test.ts`), and this line is
 * meant to reach Workers Logs. A step name carries no DSN and no password —
 * `test/apply-step-log.test.ts` pins that in both directions.
 */
export function logStepEntry(step: string): void {
  console.log(`[migrator] step: ${step}`);
}

/**
 * One sub-step's failure, attributed (#1915): the prefix is composed after `redactedCause`
 * because a driver message can carry the DSN's password, and the original error stays in
 * `cause` so `callTimedOut` can still identify a deadline abort.
 */
export function stepError(step: string, error: unknown): Error {
  return new Error(`${step}: ${redactedCause(error)}`, { cause: error });
}

/**
 * Logs entry to `step`, then attributes any throw from `work` under that sub-step name.
 * Shared with `service-roles.ts` so each login probe logs its entry and attributes a deadline
 * abort as `authenticates <role>: …` instead of being read as a stale password (#1958).
 */
export async function named<T>(step: string, work: () => T | Promise<T>): Promise<T> {
  logStepEntry(step);
  try { return await work(); }
  catch (error) { throw stepError(step, error); }
}
