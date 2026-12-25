/**
 * `dev-field-photo-seed` — the tiny pure registry through which the dev-mock
 * bootstrap hands the walk compare its seeded reality photos. It carries no
 * mock data of its own: production builds ship only this empty registry
 * (~30 lines of logic, zero mock bytes, zero references to `mocks/data`),
 * while the dev-mock bootstrap — which itself only exists in dev-mock mode —
 * registers `MOCK_FIELD_PHOTO_URLS` before hydration. Unit tests register
 * and reset the seed directly, so every line is reachable in every lane.
 */

export type FieldPhotoSeed = Readonly<Record<string, string>>;

let seed: FieldPhotoSeed | undefined;

/** The registered dev-mock seed, or undefined in production and tests that never registered one. */
export function getDevFieldPhotoSeed(): FieldPhotoSeed | undefined {
  return seed;
}

/** The dev-mock bootstrap registers its photos once before hydration; tests reset with undefined. */
export function setDevFieldPhotoSeed(next: FieldPhotoSeed | undefined): void {
  seed = next;
}

/** The walk's effective photo map: a visitor's own captures always win over the seed. */
export function mergeFieldPhotos(devSeed: FieldPhotoSeed | undefined, captured: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return { ...devSeed, ...captured };
}
