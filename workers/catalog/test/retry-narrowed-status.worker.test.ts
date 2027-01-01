/**
 * SUT: the caller-supplied status predicate of the retry wrapper
 * (`retryableStatus` in `src/ingest/retry.ts`).
 *
 * The launch batch narrows retryability to 408 and 5xx
 * (`src/scheduled/launch-batch.ts`), so a status the DEFAULT policy would retry
 * — 429 — must end the loop immediately under a narrowed predicate, while a
 * status the narrowed predicate accepts still gets its retry. A fake clock
 * replaces the default sleeper so no real timer runs and the waits are exact.
 */
import { describe, expect, it } from "vitest";
import { RetryableError, withRetry, type RetryOptions } from "../src/ingest/retry";

/** A fake clock: records requested waits and resolves instantly — no real timers. */
function fakeClock(): { sleep: RetryOptions["sleep"]; waits: number[] } {
  const waits: number[] = [];
  return {
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    waits,
  };
}

/** Deterministic identity jitter so the backoff delay is asserted exactly. */
const noJitter = (baseMs: number): number => baseMs;

/** The launch batch's narrowed predicate, verbatim from `src/scheduled/launch-batch.ts`. */
const launchRetryableStatus = (status: number): boolean => status === 408 || (status >= 500 && status < 600);

describe("withRetry under a narrowed retryableStatus", () => {
  it("rethrows at once a status the narrowed predicate refuses", async () => {
    const { sleep, waits } = fakeClock();
    let calls = 0;
    await expect(
      withRetry(() => {
        calls += 1;
        throw new RetryableError(429);
      }, { sleep, attempts: 2, retryableStatus: launchRetryableStatus }),
    ).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(1);
    expect(waits).toEqual([]);
  });
  it("still retries a status the narrowed predicate accepts", async () => {
    const { sleep, waits } = fakeClock();
    let calls = 0;
    await expect(
      withRetry(() => {
        calls += 1;
        throw new RetryableError(503);
      }, { sleep, attempts: 2, retryableStatus: launchRetryableStatus, jitterMs: noJitter, baseDelayMs: 400 }),
    ).rejects.toMatchObject({ status: 503 });
    expect(calls).toBe(2);
    expect(waits).toEqual([400]);
  });
});
