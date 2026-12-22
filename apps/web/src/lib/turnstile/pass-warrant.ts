/**
 * The pass warrant's browser storage: the fact that a successful verify
 * exchange once happened in this tab, persisted across its reloads. This is
 * the warrant the pass probe requires — HttpOnly means the cookie itself
 * cannot be read, so without this fact nothing knows a probe is worth its
 * POST. Tab-scoped sessionStorage is exactly the cookie's own horizon.
 */

const PASS_WARRANT_KEY = "animichi.turnstilePassWarrant";

/** True when this tab once completed a pass exchange — the probe's warrant. */
export function passWarranted(): boolean {
  try {
    return globalThis.sessionStorage.getItem(PASS_WARRANT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Record the successful exchange. A denied store drops the warrant: the
 * reload probes nothing and pays exactly what it pays today — never more. */
export function recordPassWarrant(): void {
  try {
    globalThis.sessionStorage.setItem(PASS_WARRANT_KEY, "1");
  } catch {
    /* Nothing more to record. */
  }
}

/** Forget the warrant with the pass it witnessed. */
export function clearPassWarrant(): void {
  try {
    globalThis.sessionStorage.removeItem(PASS_WARRANT_KEY);
  } catch {
    /* Nothing more to forget. */
  }
}
