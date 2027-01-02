import type { AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import type { CatalogPrisma } from "../db/prisma";
import { atServerNow, upsert } from "../db/plans";
import { imageResponse, placeholder, type Photo } from "./image-response";
import { DEFAULT_ATTEMPT_TIMEOUT_MS } from "../ingest/retry";
import { originPullUrl } from "./image-origin";
import { pull, type ImageFetchLike } from "./fly";
import {
  acquire, deadline, owns, pauseGone, pauseReason, pauseThumbnails, putPhoto, readPhoto, waitForPhoto,
  type Lease, type Target,
} from "./r2";
import { emitMediaRead, openReadObservation, originObserver, type MediaTelemetry, type ReadObservation } from "./telemetry";

export type { ImageFetchLike };

export interface ImgDeps {
  query: CatalogPrisma;
  bucket: R2Bucket;
  fetchImpl: ImageFetchLike;
  signingKey?: string;
  signal?: AbortSignal;
  /** Structured media observability context; absent where telemetry is off. */
  telemetry?: MediaTelemetry;
}

interface Source extends Target {
  url: string;
  stored: string;
  work: string;
}

export async function serveImage(deps: ImgDeps, pointId: string, plan: AnitabiImagePlan): Promise<Response> {
  const track = openReadObservation();
  try {
    const photo = await serve(deps, pointId, plan, track);
    track.placeholder = track.armed && photo === null;
    return photo ? imageResponse(photo) : placeholder();
  } catch {
    deps.signal?.throwIfAborted();
    track.placeholder = track.armed;
    console.warn(JSON.stringify({ event: "media_unavailable", point_id: pointId }));
    return placeholder();
  } finally {
    if (deps.telemetry !== undefined) emitMediaRead(track, plan, deps.telemetry);
  }
}

/** The read itself; null means the placeholder answers. */
async function serve(deps: ImgDeps, pointId: string, plan: AnitabiImagePlan, track: ReadObservation): Promise<Photo | null> {
  const target = await resolveSource(deps.query, pointId, plan);
  if (target === null) return null;
  track.armed = true;
  if (!deps.signingKey) return null;
  return await lookup(deps, target, deps.signingKey, track);
}

// The database owns the source and operator disable. A snapshot's last pull
// says nothing about which sizes (if any) are present in this bucket.
async function resolveSource(query: CatalogPrisma, pointId: string, plan: AnitabiImagePlan): Promise<Source | null> {
  const point = await enabledPoint(query, pointId);
  if (!point?.image || !point.bangumi_id) return null;
  const url = originPullUrl(point.image, plan);
  if (!url) return null;
  const hash = await digest(new TextEncoder().encode(point.image));
  const prefix = `v2/${segment(point.bangumi_id)}/${segment(pointId)}/${hash}`;
  return { pointId, plan, url, work: point.bangumi_id, stored: point.image,
    key: `${prefix}/${plan}`, negativeKey: `gone/${prefix}` };
}

function segment(value: string): string {
  if (value === "." || value === "..") return value.replaceAll(".", "%2E");
  return encodeURIComponent(value);
}

function enabledPointPlan(query: CatalogPrisma, id: string) {
  return query.builder.public.points
    .outerLeftJoin(query.builder.public.media_assets, (fields, match) =>
      match.eq(fields.points.id, fields.media_assets.point_id))
    .select((fields) => ({
      bangumi_id: fields.points.bangumi_id, image: fields.points.image, tombstoned: fields.media_assets.tombstoned,
    }))
    .where((fields, match) => match.eq(fields.points.id, id))
    .build();
}

async function enabledPoint(query: CatalogPrisma, id: string) {
  const [point] = await query.executor.query(enabledPointPlan(query, id));
  return !point?.image || point.tombstoned ? null : point;
}

async function stillCurrent(query: CatalogPrisma, target: Source): Promise<boolean> {
  const point = await enabledPoint(query, target.pointId);
  return point?.image === target.stored && point.bangumi_id === target.work;
}

/** Fold one pause into the read's truth: both pause kinds — the known-gone negative
 * cache and the thumb pool's exhaustion window — are the system's own expected refusals. */
function notePause(track: ReadObservation): null {
  track.refused = true;
  track.expected = true;
  return null;
}

async function lookup(deps: ImgDeps, target: Source, key: string, track: ReadObservation): Promise<Photo | null> {
  const { bucket, signal } = deps;
  const cached = await readPhoto(bucket, target, deadline(signal));
  if (cached.photo) {
    track.hit = true;
    return cached.photo;
  }
  if (cached.etag !== undefined) track.badBody = true;
  if (await pauseReason(bucket, target) !== null) return notePause(track);
  await using lease = await acquire(bucket, target);
  if (!lease) {
    track.coalesced = true;
    return await waitForPhoto(bucket, target, signal);
  }
  return await fill(deps, target, key, lease, track);
}

async function fill(deps: ImgDeps, target: Source, key: string, lease: Lease, track: ReadObservation): Promise<Photo | null> {
  const { bucket, query, fetchImpl, signal } = deps;
  const cached = await readPhoto(bucket, target, deadline(signal));
  if (cached.photo) return cached.photo;
  if (await pauseReason(bucket, target) !== null) return notePause(track);
  if (!await owns(bucket, lease, DEFAULT_ATTEMPT_TIMEOUT_MS)) return null;
  track.pullStarted = true;
  const photo = await pull(fetchImpl, key, target, signal, originObserver(deps.telemetry, target.plan, track));
  if (photo === "ceiling") { await pauseThumbnails(bucket); return null; }
  if (photo === null || !await stillCurrent(query, target)) return null;
  return commit(deps, target, lease, photo, cached.etag);
}

async function commit(deps: ImgDeps, target: Source, lease: Lease, result: Photo | "gone", etag?: string) {
  const { query, bucket, signal } = deps;
  const hash = result === "gone" ? null : await digest(result.body);
  if (!await owns(bucket, lease)) return null;
  signal?.throwIfAborted();
  if (result === "gone") await pauseGone(bucket, target);
  else if (!await putPhoto(bucket, target, result, etag)) return null;
  await recordPull(query, target, hash);
  return result === "gone" ? null : result;
}

// Never update tombstoned on conflict, even if the operator disabled the
// point between our last check and this statement. Gone is source-scoped.
async function recordPull(query: CatalogPrisma, target: Target, hash: string | null): Promise<void> {
  const key = hash === null ? null : target.key;
  const insert = query.builder.public.media_assets
    .insert([{ point_id: target.pointId, r2_key: key, content_hash: hash }]).build();
  const stamped = atServerNow(insert, ["last_origin_pull"]);
  await query.executor.query(upsert(stamped, {
    target: ["point_id"], update: ["r2_key", "content_hash", "last_origin_pull"],
  }));
}

async function digest(body: ArrayBuffer | Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", body);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
