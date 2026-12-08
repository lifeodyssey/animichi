/**
 * Where a raw Anitabi point is, or that it is nowhere.
 *
 * The one reading of "this point has a usable position", shared by everything
 * that turns a raw point into a served or stored one: the ingest's `points`
 * rows and both previews (the upstream's `/lite` and the stored answer). They
 * must agree, or a work shows a point before it is ingested and loses it after.
 * A point with no position is left out, never given a made-up one. "Usable" is
 * the publish gate's own reading (`isPublishableSpotCoordinates`): inside the
 * WGS-84 bounds and not (0, 0), which is never a filming location but what an
 * upstream that fills in zeros for a missing position sends. Only ONE degree of
 * 0 is a place.
 */
import { isPublishableSpotCoordinates } from "../publish/spot-coordinates";
import { asNum } from "./finite-number";

export interface PointCoordinates {
  latitude: number;
  longitude: number;
}

/**
 * The position of one raw point, from the official `geo` pair or the legacy
 * `lat`/`lng` pair; null when either degree is absent or the pair is not publishable.
 * A `geo` pair that is present decides alone: it does not fall back to `lat`/`lng`.
 */
export function pointCoordinates(item: Record<string, unknown>): PointCoordinates | null {
  const geo = item.geo;
  if (Array.isArray(geo) && geo.length >= 2) return usable(asNum(geo[0]), asNum(geo[1]));
  return usable(asNum(item.lat), asNum(item.lng));
}

/** A lat/lng pair as coordinates, or null if either is absent or the pair is not publishable. */
function usable(latitude: number | null, longitude: number | null): PointCoordinates | null {
  if (latitude === null || longitude === null) return null;
  const coordinates = { latitude, longitude };
  return isPublishableSpotCoordinates(coordinates) ? coordinates : null;
}
