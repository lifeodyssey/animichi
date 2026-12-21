/**
 * Pure derivations for the `SavedRoute` library rows (FE-T3C): the wire
 * shape (`@animichi/contract`'s `SavedRoute`) carries no per-leg durations
 * and no Bangumi membership, so the row view model keeps those as optional
 * enrichments the host fills in when it has them — and the row renders a
 * calm absence (no fabricated minutes) when it does not. Boundary
 * discipline: validation happened once inside the contract; here only the
 * view arithmetic lives.
 */

import type { SavedRoute, SavedRouteStatus } from "@animichi/contract";

/** One library row as the pure-props view renders it. */
export interface SavedRouteRow {
  readonly id: string;
  readonly title: string;
  readonly status: SavedRouteStatus;
  /** Full, untruncated Bangumi badges with their deterministic hue, computed
   * by the host (`bangumiHueOf` lives in the stage feature and features never
   * import siblings); empty when the wire has no membership data. */
  readonly bangumiBadges: readonly { readonly name: string; readonly hue: number }[];
  /** Stop count derived from the wire `point_ids`. */
  readonly stopCount: number;
  /** Whole minutes per mode, or undefined when the wire carries no leg data. */
  readonly transitMinutes: number | undefined;
  readonly walkMinutes: number | undefined;
  /** ISO timestamp; the row formats it for display. */
  readonly updatedAt: string;
}

/** Minimal mapping: the wire contract alone, with the enrichment slots empty. */
export function rowFromWire(route: SavedRoute): SavedRouteRow {
  const core = { id: route.id, title: route.title, status: route.status, stopCount: route.point_ids.length, updatedAt: route.updated_at };
  return { ...core, bangumiBadges: [], transitMinutes: undefined, walkMinutes: undefined };
}

/** Where a row's primary action lands, mirroring the home card rule. */
export function rowIsDraft(row: Pick<SavedRouteRow, "status">): boolean {
  return row.status === "draft";
}

/** The updated date in the locale's own short form; an unparseable
 * timestamp renders as the raw wire text rather than a lie. */
export function formatUpdatedAt(iso: string, locale: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" }).format(date);
}
