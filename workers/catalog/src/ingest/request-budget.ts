/**
 * The time one catalog request has to spend.
 *
 * The edge gives up on a catalog attempt at 25 s (`packages/agent/src/catalog-client.ts`),
 * so a request that fetches a whole work and may still have to answer the
 * upstream's first-ten preview has to finish both inside it. The whole-work
 * fetch gets 14 s, not the 20 s the retry policy gives one upstream call: a
 * single attempt is cut at 12 s (`DEFAULT_ATTEMPT_TIMEOUT_MS`) so a retry never
 * fits, and a longer limit would only eat the time the preview needs. What the
 * fetch leaves is the preview's: its attempt and its deadline shrink to fit.
 *
 * The clock and the timer are the seams; a test moves the one and holds the other.
 */
import { DEFAULT_ATTEMPT_TIMEOUT_MS, DEFAULT_RETRY_DEADLINE_MS, type RetryOptions } from "./retry";

/** What the edge allows one request, less the time its database work and its answer need. */
export const REQUEST_BUDGET_MS = 22_000;

/** How long the whole-work fetch may run before the request falls back to the preview. */
export const WHOLE_WORK_LIMIT_MS = 14_000;

/** The least a preview's attempt is given, however little of the request is left. */
const MIN_PREVIEW_ATTEMPT_MS = 1_000;

export interface BudgetClock {
  now(): number;
  /** A signal that aborts after `ms`. */
  timeout(ms: number): AbortSignal;
}

const SYSTEM_CLOCK: BudgetClock = { now: () => Date.now(), timeout: (ms) => AbortSignal.timeout(ms) };

/** One request's budget, started when it is built. */
export class RequestBudget {
  private readonly startedAtMs: number;
  private readonly clock: BudgetClock;

  constructor(clock: BudgetClock = SYSTEM_CLOCK) {
    this.clock = clock;
    this.startedAtMs = clock.now();
  }

  /** Ends the whole-work fetch at its limit or when the caller leaves, whichever comes first. */
  wholeWorkSignal(caller?: AbortSignal): AbortSignal {
    const limit = this.clock.timeout(WHOLE_WORK_LIMIT_MS);
    return caller === undefined ? limit : AbortSignal.any([caller, limit]);
  }

  /** The retry knobs for the first-ten preview: what the request has left, never more than one call is usually given. */
  previewRetry(): RetryOptions {
    const left = REQUEST_BUDGET_MS - (this.clock.now() - this.startedAtMs);
    const deadlineMs = Math.max(Math.min(DEFAULT_RETRY_DEADLINE_MS, left), MIN_PREVIEW_ATTEMPT_MS);
    return { attemptTimeoutMs: Math.min(DEFAULT_ATTEMPT_TIMEOUT_MS, deadlineMs), deadlineMs };
  }
}
