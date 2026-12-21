/**
 * X10 platform adaptation layer for geolocation (issue #260 AC8).
 *
 * UI code calls `requestGeoPermission()` — never `navigator.geolocation`
 * directly — so the Capacitor build can swap the implementation with
 * `setGeoPlatform` at bootstrap without touching any component.
 */

export type GeoPermission =
  | { readonly status: "granted"; readonly lat: number; readonly lng: number }
  | { readonly status: "denied" };

export interface GeoPlatform {
  readonly requestPermission: () => Promise<GeoPermission>;
}

const DENIED: GeoPermission = { status: "denied" };

function fromPosition(position: GeolocationPosition): GeoPermission {
  return {
    status: "granted",
    lat: position.coords.latitude,
    lng: position.coords.longitude,
  };
}

function requestFromBrowser(resolve: (permission: GeoPermission) => void): void {
  if (!("geolocation" in navigator)) {
    resolve(DENIED);
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (position) => { resolve(fromPosition(position)); },
    () => { resolve(DENIED); },
  );
}

/** Default web implementation; native shells override it via setGeoPlatform. */
const webGeoPlatform: GeoPlatform = {
  requestPermission: () => new Promise(requestFromBrowser),
};

/** Production browser implementation of the GeoPlatform port. */
export const BrowserGeoAdapter: GeoPlatform = webGeoPlatform;

/** Deterministic fixed/denied geolocation for Storybook, Vitest and QA. */
export class FakeGeoAdapter implements GeoPlatform {
  private readonly permission: GeoPermission;

  constructor(permission: GeoPermission = { status: "denied" }) {
    this.permission = clonePermission(permission);
  }

  requestPermission(): Promise<GeoPermission> {
    return Promise.resolve(clonePermission(this.permission));
  }
}

/** Factory form for composition roots and story fixtures. */
export function createFakeGeoAdapter(permission?: GeoPermission): GeoPlatform {
  return new FakeGeoAdapter(permission);
}

function clonePermission(permission: GeoPermission): GeoPermission {
  if (permission.status === "denied") return { status: "denied" };
  return { status: "granted", lat: permission.lat, lng: permission.lng };
}

let activePlatform: GeoPlatform = webGeoPlatform;

export function setGeoPlatform(platform: GeoPlatform): void {
  activePlatform = platform;
}

export function resetGeoPlatform(): void {
  activePlatform = webGeoPlatform;
}

/** The only geolocation entry point components may use (X10). */
export function requestGeoPermission(): Promise<GeoPermission> {
  return activePlatform.requestPermission();
}
