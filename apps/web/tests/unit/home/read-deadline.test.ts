/**
 * SUT: the saved-route read's deadline (`features/my-routes/lib/read-deadline`)
 * — the moment a read that has not answered is called failed, the request it
 * was waiting on released, and the two other endings a read can have.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ReadDeadlineExceeded,
  SAVED_ROUTES_READ_DEADLINE_MS,
  readUnderDeadline,
} from "../../../src/features/my-routes/lib/read-deadline";

/** The read that never answers on its own, as a stalled users service is. */
const STALLED = (): Promise<never> => new Promise<never>(() => undefined);

/** A read that rejects when the signal it was handed aborts, which is what
 * `fetch` does and what forwarding the query's cancellation relies on. */
function abortableRead(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => { reject(new Error("the read was aborted")); }, { once: true });
  });
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe("readUnderDeadline", () => {
  it("answers with the read's own answer when it arrives in time", async () => {
    const answered = readUnderDeadline(() => Promise.resolve("the list"), SAVED_ROUTES_READ_DEADLINE_MS);
    await expect(answered).resolves.toBe("the list");
  });

  it("ends a stalled read on its deadline and releases the request it gave up on", async () => {
    let handed: AbortSignal | undefined;
    const stalled = readUnderDeadline((signal) => {
      handed = signal;
      return abortableRead(signal);
    }, SAVED_ROUTES_READ_DEADLINE_MS);
    const failed = expect(stalled).rejects.toBeInstanceOf(ReadDeadlineExceeded);
    await vi.advanceTimersByTimeAsync(SAVED_ROUTES_READ_DEADLINE_MS);
    await failed;
    expect(handed?.aborted).toBe(true);
  });

  it("keeps the read's own failure, which is not the deadline's event", async () => {
    const outage = new Error("users unavailable");
    const failed = readUnderDeadline(() => Promise.reject(outage), SAVED_ROUTES_READ_DEADLINE_MS);
    await expect(failed).rejects.toBe(outage);
  });

  it("stops when the query that owns the read is cancelled, long before any deadline", async () => {
    const owner = new AbortController();
    const cancelled = readUnderDeadline(STALLED, SAVED_ROUTES_READ_DEADLINE_MS, owner.signal);
    owner.abort();
    // A cancellation is the query's, not the visitor's failure: it must not be
    // reported as the deadline's event.
    await expect(cancelled).rejects.not.toBeInstanceOf(ReadDeadlineExceeded);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("carries a cancellation that states no reason as its own cancellation", async () => {
    const owner = new AbortController();
    const cancelled = readUnderDeadline(STALLED, SAVED_ROUTES_READ_DEADLINE_MS, owner.signal);
    // A reason need not be an Error; the read still needs an Error to reject with.
    owner.abort("the caller left");
    await expect(cancelled).rejects.toThrow("the read was cancelled");
  });
});
