/**
 * Anitabi display contract: attribution, licence, image size, and identity.
 *
 * Import-free so `workers/api` can read it at runtime without pulling zod
 * (#1285). Keep it that way — `test/import-free-modules.test.ts` holds it.
 *
 * Landmark screenshots are CC BY-NC-SA 4.0. The upstream docs require the
 * `origin` text beside a displayed screenshot and `originURL` link navigation.
 * Image URLs must carry an explicit size plan; omitting `plan` is a full-
 * resolution request, which those docs advise against for public display.
 */

/** Credit text shown beside a landmark screenshot. */
export const ANITABI_ATTRIBUTION = "Anitabi";

/** The licence the Anitabi location data is published under. */
export const ANITABI_LICENSE_URL = "https://creativecommons.org/licenses/by-nc-sa/4.0/";

/** One User-Agent for every request we make to this upstream. */
export const ANITABI_USER_AGENT =
  "Animichi/1.0 (https://github.com/lifeodyssey/animichi)";

/** Documented thumbnail height. List and grid surfaces ask for this. */
export const ANITABI_THUMBNAIL_PLAN = "h160";

/** Documented mobile / detail height. Full resolution is not a public plan. */
export const ANITABI_MOBILE_PLAN = "h360";

/** Size plans Anitabi documents for public display. */
export type AnitabiImagePlan =
  | typeof ANITABI_THUMBNAIL_PLAN
  | typeof ANITABI_MOBILE_PLAN;

/** The documented plan, or `null` when the request would be full-resolution. */
export function parseAnitabiImagePlan(raw: string | null | undefined): AnitabiImagePlan | null {
  if (raw === ANITABI_THUMBNAIL_PLAN || raw === ANITABI_MOBILE_PLAN) return raw;
  return null;
}

const MAX_POINT_ID_CHARS = 128;
export const POINT_IMAGE_PREFIX = "/img/points/";

export function isPointImageId(id: string): boolean {
  return id.length <= MAX_POINT_ID_CHARS && /^[A-Za-z0-9_-]+$/.test(id);
}

// Recognize catalog image fields before URL normalization can hide a traversal.
// Old snapshots also contain bare screenshot/ keys. Only the row ID is public.
const SCREENSHOT_SOURCE = /^(?:https:\/\/image\.anitabi\.cn(?::443)?|http:\/\/image\.anitabi\.cn(?::80)?|screenshot)?\/([^?#]+)/i;
const ASSET_SEGMENT = /^[A-Za-z0-9._~-]+$/;

function safeSegment(segment: string): boolean {
  return segment !== "." && segment !== ".." && ASSET_SEGMENT.test(segment);
}

export function proxiedScreenshotUrl(url: string, pointId: string): string {
  const path = SCREENSHOT_SOURCE.exec(url)?.[1];
  if (!path || !path.split("/").every(safeSegment)) return "";
  return isPointImageId(pointId) ? POINT_IMAGE_PREFIX + encodeURIComponent(pointId) : "";
}

/** Return the trimmed `http:` or `https:` URL, or `null` for disallowed schemes or malformed input. */
export function parseHttpUrl(raw: string | null | undefined): string | null {
  const candidate = raw?.trim();
  if (!candidate) return null;
  try {
    const { protocol } = new URL(candidate);
    return protocol === "https:" || protocol === "http:" ? candidate : null;
  } catch {
    return null;
  }
}

/** Clean legacy URLs before validating a saved answer. Older chat rows stored
 * a proxy path with the upstream filename, sometimes with an obsolete plan. */
export function sanitizePersistedOriginUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizePersistedOriginUrls);
  if (!isRecord(value)) return value;
  const clean = Object.fromEntries(Object.entries(value).flatMap(sanitizePersistedEntry));
  if (typeof value.id === "string" && typeof value.screenshot_url === "string" && value.screenshot_url.startsWith("/img/")) {
    clean.screenshot_url = proxiedScreenshotUrl(value.screenshot_url, value.id);
  }
  return clean;
}

function sanitizePersistedEntry([key, value]: [string, unknown]): [string, unknown][] {
  if (key !== "origin_url") return [[key, sanitizePersistedOriginUrls(value)]];
  const safe = parseHttpUrl(typeof value === "string" ? value : null);
  return safe === null ? [] : [[key, safe]];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Attach an explicit size plan. The type forbids omitting it. */
export function withAnitabiImagePlan(url: string, plan: AnitabiImagePlan): string {
  return url.startsWith("/") ? relativeWithPlan(url, plan) : absoluteWithPlan(url, plan);
}

function relativeWithPlan(path: string, plan: AnitabiImagePlan): string {
  const parsed = new URL(path, "https://animichi.invalid");
  parsed.searchParams.set("plan", plan);
  return `${parsed.pathname}${parsed.search}`;
}

function absoluteWithPlan(url: string, plan: AnitabiImagePlan): string {
  const parsed = new URL(url);
  parsed.searchParams.set("plan", plan);
  return parsed.toString();
}
