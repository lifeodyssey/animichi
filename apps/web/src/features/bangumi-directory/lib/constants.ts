/**
 * Named constants of the Bangumi directory module — every cap carries
 * explicit units (ub-mode). Wire-level caps are re-exported from the contract;
 * presentation-level windows are owned here.
 */

export { MAX_ITINERARY_POINTS } from "@animichi/contract";

/** The handoff never offers more Points than one Itinerary may carry. */
export const MAX_HANDOFF_POINTS = 50;

/** A Point list longer than this many rows virtualizes instead of rendering
 * every row into the DOM. */
export const POINT_LIST_VIRTUALIZATION_THRESHOLD = 30;

/** The fixed height of one virtualized Point row, in CSS pixels. Rows are
 * fixed-height by design so windowing arithmetic is exact. */
export const VIRTUAL_ROW_HEIGHT_PX = 56;

/** Extra rows rendered beyond each end of the visible window, so a fast
 * scroll never flashes an unpainted edge. */
export const VIRTUAL_OVERSCAN_ROWS = 4;
