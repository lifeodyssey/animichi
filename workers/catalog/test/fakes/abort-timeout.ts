import { vi } from "vitest";

/**
 * `AbortSignal.timeout` rebuilt on vitest's fake timers. vitest fakes
 * `setTimeout`, not the platform's own timeout signal, so a test that mocks the
 * clock puts this in its place — the precedent is `packages/agent`'s
 * `test/catalog-clock.ts`. Returns the fake time at which each timeout was armed.
 */
export function abortTimeoutsOnFakeClock(): number[] {
  const armedAt: number[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    armedAt.push(Date.now());
    const controller = new AbortController();
    setTimeout(() => { controller.abort(new DOMException("The operation timed out.", "TimeoutError")); }, ms);
    return controller.signal;
  });
  return armedAt;
}

/** An `AbortSignal.timeout` armed by a request: how long it was asked for, and the means to fire it. */
export interface ArmedTimeout {
  readonly ms: number;
  fire(): void;
}

/**
 * `AbortSignal.timeout` that fires only when the test says so, and records what it was asked for.
 * Unlike {@link abortTimeoutsOnFakeClock} it needs no fake `setTimeout`: a test that moves a
 * clock for twelve seconds would also run the database pool's own timers, and the pool would
 * close under a request that still has database work to do.
 */
export function abortTimeoutsFiredByHand(): ArmedTimeout[] {
  const armed: ArmedTimeout[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    armed.push({ ms, fire: () => { controller.abort(new DOMException("The operation timed out.", "TimeoutError")); } });
    return controller.signal;
  });
  return armed;
}
