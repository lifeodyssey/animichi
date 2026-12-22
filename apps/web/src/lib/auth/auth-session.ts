import { fetchAuthToken, redeemAuthToken } from "./neon-auth";

/**
 * In-memory cache of the SDK session JWT (`set-auth-jwt` on `/get-session`).
 *
 * Caching until shortly before `exp` avoids a Neon Auth round trip on every
 * chat/history/users request. Module state only (no storage) — a page reload
 * re-derives it from the SDK session (cookie and/or verifier).
 */
interface CachedToken {
  readonly token: string | undefined;
  readonly expiresAt: number;
}

const REFRESH_MARGIN_MS = 60_000;

let cached: CachedToken | undefined;

/* One probe at a time, and one verdict writer per probe: a burst of gateway
 * calls that all land while the cache is cold shares the single in-flight
 * refresh instead of paying one `/get-session` round trip each, and the
 * generation stamp means a probe that was already in flight when a sign-in
 * or a clear happened can no longer write its (now stale) verdict over the
 * newer state — it neither clobbers a positive session with its negative
 * answer nor resurrects a cleared token. */
let inFlight: Promise<string | undefined> | undefined;
let generation = 0;

function invalidate(): void {
  generation += 1;
  inFlight = undefined;
}

function isFresh(entry: CachedToken | undefined, now: number): entry is CachedToken {
  return entry !== undefined && entry.expiresAt > now;
}

function decodePayload(segment: string): unknown {
  const base64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

function expiryClaim(payload: unknown): number | undefined {
  if (typeof payload !== "object" || payload === null || !("exp" in payload)) return undefined;
  return typeof payload.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : undefined;
}

function expiresAt(token: string): number | undefined {
  const segment = token.split(".")[1];
  if (!segment) return undefined;
  try {
    const expiry = expiryClaim(decodePayload(segment));
    return expiry === undefined ? undefined : expiry * 1_000 - REFRESH_MARGIN_MS;
  } catch {
    return undefined;
  }
}

function cacheToken(token: string): void {
  const expiry = expiresAt(token);
  cached = expiry === undefined ? undefined : { token, expiresAt: expiry };
}

/** How long a settled signed-out verdict holds before the next probe:
 * long enough to collapse a burst of same-page gateway requests into one
 * `/get-session` round trip, short enough that a sign-in completed in
 * another tab surfaces within half a minute. */
export const SIGNED_OUT_CACHE_MS = 30_000;

/* Without this, an anonymous visitor paid one `/get-session` round trip for
 * EVERY gateway request — auth status, stream, message, plan, save — because
 * only positive tokens ever entered the cache. The verdict is negative-cacheable
 * for the same reason a token is positive-cacheable: within the TTL the answer
 * cannot have changed in ways this tab is responsible for, and `clearAuthToken`
 * plus `establishAuthSession` still invalidate it the moment one happens. */
function cacheSignedOut(now: number): void {
  cached = { token: undefined, expiresAt: now + SIGNED_OUT_CACHE_MS };
}

async function refreshToken(now: number, stamp: number): Promise<string | undefined> {
  const token = await fetchAuthToken();
  if (stamp !== generation) return token;
  if (token === undefined) {
    cacheSignedOut(now);
    return undefined;
  }
  cacheToken(token);
  return token;
}

/** The current session's bearer token, refetched once the cache goes stale. */
export async function getAuthToken(now: number = Date.now()): Promise<string | undefined> {
  if (isFresh(cached, now)) return cached.token;
  if (inFlight === undefined) {
    const probe = refreshToken(now, generation);
    inFlight = probe;
    probe.finally(() => { if (inFlight === probe) inFlight = undefined; }).catch(() => undefined);
  }
  return inFlight;
}

/**
 * Callback redeem: same cache as `getAuthToken`, but a failed SDK getSession
 * throws `error.message` so the callback screen can render it verbatim.
 */
export async function establishAuthSession(): Promise<string> {
  const result = await redeemAuthToken();
  invalidate();
  if ("token" in result) {
    cacheToken(result.token);
    return result.token;
  }
  cached = undefined;
  throw new Error(result.error.message);
}

/** Drop the cached token, forcing the next call to re-derive it from the cookie. */
export function clearAuthToken(): void {
  invalidate();
  cached = undefined;
}

/** Whether the last token lookup found the visitor signed in — a cached
 * signed-out verdict is a cache hit, not a session. */
export function hasAuthSession(): boolean {
  return cached?.token !== undefined;
}

/** `{}` when signed out, `{ Authorization: "Bearer <jwt>" }` when signed in. */
export async function authHeaders(): Promise<Record<string, string>> {
  const token = await getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}
