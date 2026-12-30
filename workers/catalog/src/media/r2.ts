import type { AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { DEFAULT_ATTEMPT_TIMEOUT_MS } from "../ingest/retry";
import { receive, thumbnail } from "./thumbnail";
import type { Photo } from "./image-response";

const COMMIT_MARGIN_MS = 6_000;
const LEASE_TTL_MS = DEFAULT_ATTEMPT_TIMEOUT_MS + COMMIT_MARGIN_MS;
const THUMB_WINDOW_MS = 3_600_000;
export const NEGATIVE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CEILING_KEY = "limits/thumb";
const POLL_INTERVAL_MS = 100;
const WAITER_TIMEOUT_MS = 2_000;

export interface Target {
  pointId: string;
  plan: AnitabiImagePlan;
  key: string;
  negativeKey: string;
}

export interface Lease extends AsyncDisposable {
  key: string;
  etag: string;
  expiresAtMs: number;
}

function expiresAt(object: R2Object | null): number {
  return Number(object?.customMetadata?.expiresAtMs ?? 0);
}

// R2 ETags identify the body, so a unique nonce belongs in the body, not
// just in metadata. A stale observer can never take over a renewed lease.
export async function acquire(bucket: R2Bucket, target: Target): Promise<Lease | null> {
  const key = `leases/${target.key}`;
  const current = await bucket.head(key);
  if (current && expiresAt(current) > Date.now()) return null;
  const expiresAtMs = Date.now() + LEASE_TTL_MS;
  const object = await bucket.put(key, crypto.randomUUID(), {
    onlyIf: condition(current?.etag), customMetadata: { expiresAtMs: String(expiresAtMs) },
  });
  return object && { key, etag: object.etag, expiresAtMs,
    [Symbol.asyncDispose]: () => release(bucket, key, object.etag) };
}

function condition(etag?: string): R2Conditional {
  return etag === undefined ? { etagDoesNotMatch: "*" } : { etagMatches: etag };
}

export async function owns(bucket: R2Bucket, lease: Lease, reserveMs = 0): Promise<boolean> {
  const active = await bucket.head(lease.key);
  return active?.etag === lease.etag && Date.now() + reserveMs < lease.expiresAtMs;
}

// R2 delete has no precondition. Expire only our own token instead.
async function release(bucket: R2Bucket, key: string, etag: string): Promise<void> {
  await bucket.put(key, crypto.randomUUID(), {
    onlyIf: condition(etag), customMetadata: { expiresAtMs: "0" },
  });
}

/** Why this target's fill is paused: a known-gone upstream answer, or the thumb pool's rolling exhaustion window. */
export type PauseReason = "gone" | "ceiling";

/** The pause reason for this target, or null when nothing pauses its fill. */
export async function pauseReason(bucket: R2Bucket, target: Target): Promise<PauseReason | null> {
  const nowMs = Date.now();
  if (expiresAt(await bucket.head(target.negativeKey)) > nowMs) return "gone";
  return expiresAt(await bucket.head(CEILING_KEY)) > nowMs ? "ceiling" : null;
}

/** Record a finite source-scoped negative cache tombstone, replacing an expired one safely. */
export async function pauseGone(bucket: R2Bucket, target: Target): Promise<void> {
  const nowMs = Date.now();
  const current = await bucket.head(target.negativeKey);
  if (current && expiresAt(current) > nowMs) return;
  const expiresAtMs = String(nowMs + NEGATIVE_CACHE_TTL_MS);
  await bucket.put(target.negativeKey, crypto.randomUUID(), {
    onlyIf: condition(current?.etag), customMetadata: { expiresAtMs },
  });
}

// The relay reports exhaustion without a reset time. A rolling hour after
// the last refusal is the first guaranteed fresh window.
export async function pauseThumbnails(bucket: R2Bucket): Promise<void> {
  const expiresAtMs = String(Date.now() + THUMB_WINDOW_MS);
  await bucket.put(CEILING_KEY, expiresAtMs, { customMetadata: { expiresAtMs } });
}

type CacheRead = { photo: Photo } | { photo: null; etag?: string };

export async function readPhoto(bucket: R2Bucket, target: Target, signal: AbortSignal): Promise<CacheRead> {
  signal.throwIfAborted();
  const object = await receive(bucket.get(target.key), signal);
  if (!object) return { photo: null };
  const type = object.httpMetadata?.contentType;
  const source = { body: object.body, length: object.size, type };
  const photo = await thumbnail(source, target.plan, signal).catch(() => null);
  signal.throwIfAborted();
  if (photo) return { photo };
  console.warn(JSON.stringify({ event: "media_r2_object_refused", point_id: target.pointId, stored_content_type: type }));
  return { photo: null, etag: object.etag };
}

export async function putPhoto(bucket: R2Bucket, target: Target, photo: Photo, etag?: string): Promise<boolean> {
  const result = await bucket.put(target.key, photo.body, {
    onlyIf: condition(etag), httpMetadata: { contentType: photo.contentType },
  });
  return result !== null;
}

export function deadline(caller: AbortSignal | undefined, ms = DEFAULT_ATTEMPT_TIMEOUT_MS): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return caller ? AbortSignal.any([timeout, caller]) : timeout;
}

export async function waitForPhoto(bucket: R2Bucket, target: Target, caller?: AbortSignal): Promise<Photo | null> {
  const signal = deadline(caller, WAITER_TIMEOUT_MS);
  const end = Date.now() + WAITER_TIMEOUT_MS;
  while (Date.now() < end) {
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    signal.throwIfAborted();
    const { photo } = await readPhoto(bucket, target, signal);
    if (photo) return photo;
  }
  return null;
}
