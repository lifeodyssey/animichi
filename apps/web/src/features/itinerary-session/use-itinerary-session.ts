/**
 * React binding over the Agent-Bridge-shaped Session seam. Pure TypeScript:
 * no JSX, no CSS, no react-dom.
 */

import { useSyncExternalStore } from "react";
import type { ItinerarySession, ItinerarySessionView } from "./contract";

/** Subscribe a React tree to a Session and return the same Agent-Bridge surface. */
export function useItinerarySession(session: ItinerarySession): ItinerarySession {
  const subscribe = (listener: () => void): (() => void) => session.subscribe(listener);
  const snapshot = (): ItinerarySessionView => session.snapshot();
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return session;
}
