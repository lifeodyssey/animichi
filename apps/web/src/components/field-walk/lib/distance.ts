/**
 * Great-circle distance for the field posture's arrival badge. Haversine
 * over WGS84 mean radius — accurate within the walking distances the badge
 * ever reports, and pure so the view model stays jsdom-testable.
 */

const EARTH_RADIUS_METERS = 6_371_000;
const DEGREES_TO_RADIANS = Math.PI / 180;

export interface WalkCoordinates {
  readonly latitude: number;
  readonly longitude: number;
}

/** Distance in meters between two coordinates, rounded to whole meters. */
export function distanceMeters(from: WalkCoordinates, to: WalkCoordinates): number {
  const lat1 = from.latitude * DEGREES_TO_RADIANS;
  const lat2 = to.latitude * DEGREES_TO_RADIANS;
  const dLat = (to.latitude - from.latitude) * DEGREES_TO_RADIANS;
  const dLng = (to.longitude - from.longitude) * DEGREES_TO_RADIANS;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return Math.round(EARTH_RADIUS_METERS * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}
