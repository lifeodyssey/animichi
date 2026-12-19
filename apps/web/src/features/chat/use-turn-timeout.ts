import type { ChatStatus } from "ai";
import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/** A view with no transport activity eventually offers reconnect. Native execution has no browser deadline. */
export const TURN_TIMEOUT_MS = 110_000;

export interface TurnTimeout {
  readonly timedOut: boolean;
  readonly reset: () => void;
}

function isActiveTurn(status: ChatStatus): boolean {
  return status === "submitted" || status === "streaming";
}

interface WatchdogRefs {
  readonly stop: RefObject<() => void>;
  readonly activity: RefObject<(() => number) | undefined>;
}

function lastActiveAt(since: number, activity: (() => number) | undefined): number {
  return Math.max(since, activity?.() ?? 0);
}

interface WatchdogState {
  since: number;
  timerId: ReturnType<typeof setTimeout> | undefined;
}

function tickWatchdog(state: WatchdogState, refs: WatchdogRefs, setTimedOut: (value: boolean) => void): void {
  const latest = lastActiveAt(state.since, refs.activity.current);
  const remaining = TURN_TIMEOUT_MS - (Date.now() - latest);
  if (remaining > 0) { state.since = latest; state.timerId = setTimeout(() => { tickWatchdog(state, refs, setTimedOut); }, remaining); return; }
  setTimedOut(true); refs.stop.current();
}

function armWatchdog(refs: WatchdogRefs, setTimedOut: (value: boolean) => void): () => void {
  setTimedOut(false);
  const state: WatchdogState = { since: Date.now(), timerId: undefined };
  state.timerId = setTimeout(() => { tickWatchdog(state, refs, setTimedOut); }, TURN_TIMEOUT_MS);
  return () => { clearTimeout(state.timerId); };
}

/** Heartbeat bytes renew this idle watchdog without re-rendering or re-arming per chunk. */
export function useTurnTimeout(status: ChatStatus, stop: () => void, lastActivityOf?: () => number): TurnTimeout {
  const [timedOut, setTimedOut] = useState(false);
  const stopRef = useRef(stop), activityRef = useRef(lastActivityOf);
  stopRef.current = stop; activityRef.current = lastActivityOf;
  const active = isActiveTurn(status);
  useEffect(() => (active ? armWatchdog({ stop: stopRef, activity: activityRef }, setTimedOut) : undefined), [active]);
  const reset = useCallback(() => { setTimedOut(false); }, []);
  return { timedOut, reset };
}
