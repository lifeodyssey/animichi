/**
 * Pure multi-select logic for the Point directory handoff. Selection order is
 * significant: it is the visitor's picking order, never re-sorted, so the
 * chat handoff can present the picks exactly as they were gathered.
 */

import { MAX_ITINERARY_POINTS } from "./constants";

/** Toggle one Point id in the selection: append when absent (subject to the
 * handoff cap), remove when present. The cap refuses silently here — the view
 * surfaces the full state through `selectionIsFull` before the tap. */
export function togglePointSelection(
  selected: readonly string[],
  pointId: string,
  cap: number = MAX_ITINERARY_POINTS,
): readonly string[] {
  if (selected.includes(pointId)) return selected.filter((id) => id !== pointId);
  if (selected.length >= cap) return selected;
  return [...selected, pointId];
}

/** Whether the selection has reached the handoff cap: further taps refuse. */
export function selectionIsFull(selected: readonly string[], cap: number = MAX_ITINERARY_POINTS): boolean {
  return selected.length >= cap;
}

/** Drop every selected id the directory no longer lists (a work switch or a
 * refreshed payload), so a stale pick never reaches the handoff. */
export function pruneSelection(
  selected: readonly string[],
  rows: readonly { readonly pointId: string }[],
): readonly string[] {
  const known = new Set(rows.map((row) => row.pointId));
  return selected.filter((id) => known.has(id));
}
