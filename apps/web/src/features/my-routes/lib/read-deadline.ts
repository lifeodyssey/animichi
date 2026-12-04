/**
 * How long the home's saved-route read may stay unanswered before this visit
 * calls it failed.
 *
 * Owner 2026-12-03: "加超时,超时也算一种事件" — a deadline is
 * one of the read's own endings, not a second page state. The block it feeds
 * already renders a failed read as the retryable `RoutesUnavailable`, and `/`
 * already treats a failed read as a decision it can make, so the splash this
 * read holds open is released by the failure event rather than by a clock
 * (`splash-release.ts`). Nothing here releases anything: it ends the read.
 *
 * 10s, chosen against the two deadlines the app already carries: the 4s
 * session adoption (`lib/auth/session-adoption.ts`) and the 8s login-callback
 * replay (`components/auth/use-auth-callback.ts`). Those bound one hop to a
 * Worker behind a request the visitor just initiated and is watching. This one
 * is a cold signed-in arrival — a Neon wake-up plus a list query — that arrives
 * beside the auth probe and now gates a mobile splash, so it needs more room
 * than either, while still being short enough that a stalled service is a retry
 * rather than a hung home. 10s is the round value that clears the slowest
 * expected wake-up without leaving a phone on placeholders for a quarter minute.
 */
export const SAVED_ROUTES_READ_DEADLINE_MS = 10_000;

/**
 * The deadline fired: this visit has given up waiting, and the read is a
 * failure the visitor can retry. Distinct from the read's own error so a caller
 * can tell "the service said no" from "the service said nothing".
 */
export class ReadDeadlineExceeded extends Error {
  constructor(deadlineMs: number) {
    super(`saved-route read: no answer in ${String(deadlineMs)}ms`);
    this.name = "ReadDeadlineExceeded";
  }
}

/** The read's own controller and everything that stops it, as one value: the
 * read has a single thing to release however it ends. */
interface ReadDeadline {
  readonly signal: AbortSignal;
  release: () => void;
}

/** Why a read ended before its own answer: the deadline, or the query that owns
 * it being cancelled (unmounted, refetched), which must not read as a failure. */
function abortReason(owner: AbortSignal | undefined): Error {
  return owner?.reason instanceof Error ? owner.reason : new Error("the read was cancelled");
}

/** One rejection path for every ending, so a losing branch of the race never
 * surfaces as an unhandled rejection. */
function settle<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

function clearDeadline(timer: ReturnType<typeof setTimeout>, owner: AbortSignal | undefined, onOwnerAbort: () => void): void {
  clearTimeout(timer);
  owner?.removeEventListener("abort", onOwnerAbort);
}

/**
 * Arm the deadline and the query's own cancellation on one signal. The timer is
 * a `setTimeout`, so a test controls it with fake timers; it is cleared the
 * moment the read settles, so a finished read leaves no timer behind.
 */
function startDeadline(deadlineMs: number, owner: AbortSignal | undefined): ReadDeadline {
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(new ReadDeadlineExceeded(deadlineMs)); }, deadlineMs);
  const onOwnerAbort = (): void => { controller.abort(abortReason(owner)); };
  owner?.addEventListener("abort", onOwnerAbort, { once: true });
  return { signal: controller.signal, release: () => { clearDeadline(timer, owner, onOwnerAbort); } };
}

/** Never resolves; rejects with whatever cut the read short — the deadline's
 * own reason, or the query's. */
function ended(signal: AbortSignal): Promise<never> {
  return settle(new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => { reject(signal.reason as Error); }, { once: true });
  }));
}

/**
 * `read` under this visit's deadline, as the saved-route read's query function.
 *
 * It hands the read an `AbortSignal`, so a deadline that fired also releases
 * the request still in flight: the browser abandons that fetch instead of
 * leaving it to answer a page that has already offered a retry. `owner` is the
 * query's own signal — an unmount or a refetch stops the read without turning
 * it into the visitor's failure.
 *
 * A read that answers inside the deadline keeps its own outcome, error
 * included; only silence becomes {@link ReadDeadlineExceeded}. `ended` is built
 * before the read is started, so when the deadline fires it rejects first and
 * wins the race — the visitor's failure is the deadline's, never the abort
 * error the released request happens to reject with.
 */
export function readUnderDeadline<T>(
  read: (signal: AbortSignal) => Promise<T>,
  deadlineMs: number = SAVED_ROUTES_READ_DEADLINE_MS,
  owner?: AbortSignal,
): Promise<T> {
  const deadline = startDeadline(deadlineMs, owner);
  const cutShort = ended(deadline.signal);
  return Promise.race([cutShort, settle(read(deadline.signal))]).finally(deadline.release);
}
