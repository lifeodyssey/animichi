/**
 * Coalesced in-flight reads: concurrent callers of the same keyed read
 * share exactly ONE underlying fetch. This exists for the reload seam —
 * the transcript hydration and the active-run reconnect both open the
 * conversation history at mount, and the anonymous lane carries a
 * single-use Turnstile token: two simultaneous reads burn the same token
 * and one of them dies with a 403 before the verifier caches.
 *
 * Discipline: callers join a live read or mint one; each caller's own
 * AbortSignal detaches ONLY that waiter — the shared fetch dies when its
 * LAST waiter leaves. Settled reads are evicted immediately, so a later
 * explicit reload always hits the network again and never reads stale.
 */

interface SharedRead<T> {
  readonly promise: Promise<T>;
  readonly abort: () => void;
  waiters: number;
}

export class InFlightReads {
  private readonly reads = new Map<string, SharedRead<unknown>>();

  /* Join or mint the shared read for `key`; the returned promise resolves
   * with the shared result or rejects with the caller's own abort. A caller
   * who arrives already-aborted never mints a fetch — the aborted mount
   * must not spend a network request nobody will read. */
  async read<T>(key: string, factory: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted === true) throw abortedError();
    const shared = this.sharedFor(key, factory);
    shared.waiters += 1;
    try {
      return await this.awaitShared(key, shared as SharedRead<T>, signal);
    } finally {
      this.leave(key, shared, signal);
    }
  }

  private sharedFor<T>(key: string, factory: (signal: AbortSignal) => Promise<T>): SharedRead<unknown> {
    const existing = this.reads.get(key);
    if (existing !== undefined) return existing;
    const controller = new AbortController();
    const promise = factory(controller.signal).finally(() => { this.reads.delete(key); });
    const created: SharedRead<unknown> = { promise, abort: () => { controller.abort(); }, waiters: 0 };
    this.reads.set(key, created);
    return created;
  }

  private async awaitShared<T>(key: string, shared: SharedRead<T>, signal?: AbortSignal): Promise<T> {
    if (signal === undefined) return shared.promise;
    if (signal.aborted) throw abortedError();
    return Promise.race([shared.promise, abortOf(signal)]);
  }

  /* The last waiter out kills the fetch; earlier leavers only detach. */
  private leave(key: string, shared: SharedRead<unknown>, signal?: AbortSignal): void {
    shared.waiters -= 1;
    if (shared.waiters > 0 || !this.reads.has(key)) return;
    if (signal?.aborted === true) shared.abort();
    if (shared.waiters <= 0) this.reads.delete(key);
  }
}

function abortedError(): Error {
  return new DOMException("Aborted", "AbortError");
}

function abortOf(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener("abort", () => { reject(abortedError()); }, { once: true });
  });
}
