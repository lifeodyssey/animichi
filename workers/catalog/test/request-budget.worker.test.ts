import { describe, expect, it } from "vitest";
import { RequestBudget } from "../src/ingest/request-budget";

/**
 * The time one catalog request has to spend (`ingest/request-budget.ts`): the
 * edge gives up on an attempt at 25 s, so a request that fetches a whole work
 * and may then still have to answer a preview must finish both inside it. The
 * clock and the timer are the budget's own seams, so these cases run on a
 * clock the test moves.
 */

/** A budget on a clock the test moves; `limits` collects the time limits it asked the timer for. */
function budgetOnClock(start = 0) {
  const clock = { at: start, limits: [] as number[], limit: new AbortController() };
  const budget = new RequestBudget({
    now: () => clock.at,
    timeout: (ms) => { clock.limits.push(ms); return clock.limit.signal; },
  });
  return { clock, budget };
}

describe("RequestBudget", () => {
  it("ends the whole-work fetch when the time limit does: 14 s, which leaves the preview its turn", () => {
    const { clock, budget } = budgetOnClock();

    const signal = budget.wholeWorkSignal();
    clock.limit.abort(new DOMException("limit", "TimeoutError"));

    expect(clock.limits).toEqual([14_000]);
    expect(signal.aborted).toBe(true);
  });

  it("ends the whole-work fetch when the caller leaves, with the caller's own reason", () => {
    const { budget } = budgetOnClock();
    const caller = new AbortController();

    const signal = budget.wholeWorkSignal(caller.signal);
    caller.abort(new Error("the asker left"));

    expect(signal.reason).toEqual(new Error("the asker left"));
  });

  it("gives a preview made at once the full attempt and the usual call deadline", () => {
    const { budget } = budgetOnClock();

    expect(budget.previewRetry()).toEqual({ attemptTimeoutMs: 12_000, deadlineMs: 20_000 });
  });

  it("gives a preview made after the time limit what is left of the request, so the edge is not outlasted", () => {
    const { clock, budget } = budgetOnClock();

    clock.at = 14_000;

    expect(budget.previewRetry()).toEqual({ attemptTimeoutMs: 8_000, deadlineMs: 8_000 });
  });

  it("keeps a preview's attempt above zero once the request has spent its time", () => {
    const { clock, budget } = budgetOnClock();

    clock.at = 30_000;

    expect(budget.previewRetry()).toEqual({ attemptTimeoutMs: 1_000, deadlineMs: 1_000 });
  });
});
