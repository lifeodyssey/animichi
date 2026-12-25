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
  /** The route's own cover photo (the planned itinerary's cover or its first
   * stop's still), when the host's enrichment read found one — absent, the
   * card falls back to the quiet hue-tinted torii tile keyed on the id. */
  readonly coverUrl?: string;
}

/** Minimal mapping: the wire contract alone, with the enrichment slots empty. */
export function rowFromWire(route: SavedRoute): SavedRouteRow {
  const core = { id: route.id, title: route.title, status: route.status, stopCount: route.point_ids.length, updatedAt: route.updated_at };
  return { ...core, bangumiBadges: [], transitMinutes: undefined, walkMinutes: undefined };
}

/** The cover a planned itinerary offers its route: the itinerary-level cover
 * first, else the lead stop's own still. Undefined means no photo exists —
 * the tile fallback is honest, never a stock stand-in. */
export function coverFromItinerary(itinerary: { readonly cover_url?: string; readonly ordered_points: readonly { readonly screenshot_url: string }[] } | undefined): string | undefined {
  if (itinerary === undefined) return undefined;
  if (itinerary.cover_url !== undefined && itinerary.cover_url !== "") return itinerary.cover_url;
  const first = itinerary.ordered_points[0]?.screenshot_url;
  return first === undefined || first === "" ? undefined : first;
}

/** The fallback tile's hue: a stable hash of the route id spread across the
 * warm-to-cool Kyoto palette band, so sibling cards never share one tint and
 * the tint never changes between visits. */
export function fallbackHueOf(routeId: string): number {
  let hash = 0;
  for (let i = 0; i < routeId.length; i += 1) hash = (hash * 31 + routeId.charCodeAt(i)) % 3600;
  return (hash % 3600) / 10;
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
