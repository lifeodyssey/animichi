/**
 * Where a raw Anitabi point is, or that it is nowhere.
 *
 * The one reading of "this point has a usable position", shared by everything
 * that turns a raw point into a served or stored one: the ingest's `points`
 * rows and both previews (the upstream's `/lite` and the stored answer). They
 * must agree, or a work shows a point before it is ingested and loses it after.
 * A point with no position is left out, never given a made-up one.
 */
import { MAX_LATITUDE, MAX_LONGITUDE, MIN_LATITUDE, MIN_LONGITUDE } from "../publish/spot-coordinates";
import { asNum } from "./finite-number";

export interface PointCoordinates {
  latitude: number;
  longitude: number;
}

/**
 * The position of one raw point, from the official `geo` pair or the legacy
 * `lat`/`lng` pair; null when either degree is absent or off the globe.
 * A `geo` pair that is present decides alone: it does not fall back to `lat`/`lng`.
 */
export function pointCoordinates(item: Record<string, unknown>): PointCoordinates | null {
  const geo = item.geo;
  if (Array.isArray(geo) && geo.length >= 2) return onGlobe(asNum(geo[0]), asNum(geo[1]));
  return onGlobe(asNum(item.lat), asNum(item.lng));
}

/** A lat/lng pair as coordinates, or null if either is absent or outside the WGS-84 bounds. */
function onGlobe(latitude: number | null, longitude: number | null): PointCoordinates | null {
  if (latitude === null || longitude === null) return null;
  if (latitude < MIN_LATITUDE || latitude > MAX_LATITUDE) return null;
  if (longitude < MIN_LONGITUDE || longitude > MAX_LONGITUDE) return null;
  return { latitude, longitude };
}
