import { CeilingStoreError } from "./upstream-ceiling.ts";

/** Overall deadline error when queue wait, dial, or reply exceeds the ceiling store timeout. */
export function timeoutError(): CeilingStoreError {
  return new CeilingStoreError("timeout", "the ceiling store did not answer within its timeout");
}

/** Reject with `timeoutError()` if `deadline` expires before `work` settles. */
export function raceWithDeadline<T>(
  work: Promise<T>,
  deadline: AdmissionDeadline,
  onDiscard?: (value: T) => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let timedOut = false;
    const stop = deadline.onExpire(() => { timedOut = true; reject(timeoutError()); });
    void work.then(
      (value) => { stop(); if (timedOut || deadline.expired()) { onDiscard?.(value); reject(timeoutError()); } else resolve(value); },
      (error: unknown) => { stop(); reject(error instanceof Error ? error : new Error(String(error))); },
    );
  });
}

/** One overall deadline timer spanning queue wait, dial, and reply. */
export class AdmissionDeadline {
  private fired = false;
  private readonly deadlineAt: number;
  private readonly listeners = new Set<() => void>();
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(ms: number) {
    this.deadlineAt = performance.now() + ms;
    this.timer = setTimeout(() => { this.expire(); }, ms);
  }

  expired(): boolean { return this.fired || performance.now() >= this.deadlineAt; }

  onExpire(fn: () => void): () => void {
    if (this.expired()) { fn(); return () => undefined; }
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  clear(): void {
    clearTimeout(this.timer);
    this.listeners.clear();
  }

  private expire(): void {
    this.fired = true;
    for (const fn of this.listeners) fn();
    this.listeners.clear();
  }
}
