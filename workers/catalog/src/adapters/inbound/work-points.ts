// TODO(refactor-skeleton): vertical slice — structure design catalog #837/#838
/** Tiered point reads for an already-resolved Bangumi id. */

import { bangumiPoints } from "../outbound/bangumi-points";
import {
  pointsByBangumi,
  type PointsByBangumiResult,
  type PublishedPointRow,
} from "../../application/list-points-for-bangumi";
import type { CatalogPrisma } from "../../db/prisma";
import { catalogIngestBangumi, type IngestGuard } from "../../ingest/ingest-bangumi";
import type { FetchLike } from "../../ingest/sources";
import type { Point } from "../../types";
import { previewForWork, type MissPreview } from "./preview";
import { storedPreview } from "./stored-preview";

interface PendingIngest {
  guard(bangumiId: string): Promise<IngestGuard>;
  ensurePending(bangumiId: string): Promise<void>;
}

export interface WorkPointsOptions {
  fetchImpl?: FetchLike;
  /** The anitabi egress signing key (#1792); the preview + ingest refuse without it. */
  egressSigningKey?: string;
}

/** The read path's port over published points and durable pending intent. */
export interface WorkPointsPort {
  pointsForBangumi(bangumiId: string): Promise<PublishedPointRow[]>;
  previewForWork(bangumiId: string, fetchImpl?: FetchLike, egressSigningKey?: string): Promise<MissPreview>;
  /** The preview out of the work's own stored answer, for a work the upstream cannot serve today; null when that answer holds no points. */
  storedPreview(bangumiId: string): Promise<MissPreview | null>;
  ingest: PendingIngest;
}

/** Return published rows, or park an uncovered work and serve its L1 preview. */
export async function pointsByBangumiId(
  db: WorkPointsPort,
  bangumiId: string,
  options: WorkPointsOptions = {},
): Promise<PointsByBangumiResult> {
  const published = await pointsByBangumi(db, bangumiId);
  if (published.rows.length > 0) return published;
  return uncoveredWork(db, bangumiId, options);
}

/**
 * An uncovered work's answer, by what its last ingest left on record.
 *
 * A work whose upstream answered with points but with no usable coordinate is
 * resting a day with nothing published; its answer still holds points, so it
 * serves the first ten it can place from the raw zone (a point with no
 * position is left out, so that may be none: a sync in progress) and asks the
 * upstream nothing — the preview's own request would spend the ceiling a
 * hundred readers share. An empty work answers with nothing; any other parked
 * work reports a sync. None of them asks for the upstream's whole payload.
 */
async function uncoveredWork(
  db: WorkPointsPort, bangumiId: string, options: WorkPointsOptions,
): Promise<PointsByBangumiResult> {
  const guard = await db.ingest.guard(bangumiId);
  if (guard === "empty") return emptyResult();
  if (guard === "ready") return pendingPreview(db, bangumiId, options);
  if (guard === "no_coordinates") return previewResult((await db.storedPreview(bangumiId))?.points ?? []);
  return syncingResult();
}

/**
 * Queue the work's first ingest, then answer from what is already on record.
 *
 * A work the 06:00 run fetched without a usable coordinate has its raw answer
 * stored and no park behind it, so it reaches this branch: the first ten points
 * of that answer it can place serve (none, when it can place none), and the
 * upstream is asked nothing. Only a work with no answer on record gets the
 * upstream's fast preview.
 */
async function pendingPreview(
  db: WorkPointsPort, bangumiId: string, options: WorkPointsOptions,
): Promise<PointsByBangumiResult> {
  await db.ingest.ensurePending(bangumiId);
  const held = await db.storedPreview(bangumiId);
  if (held !== null) return previewResult(held.points);
  const lite = await db.previewForWork(bangumiId, options.fetchImpl, options.egressSigningKey);
  return previewResult(lite.points);
}

function previewResult(points: Point[]): PointsByBangumiResult {
  return { rows: points, synced_at: new Date().toISOString(), partial: true };
}

function emptyResult(): PointsByBangumiResult {
  return { rows: [], synced_at: new Date().toISOString() };
}

function syncingResult(): PointsByBangumiResult {
  return { ...emptyResult(), partial: true };
}

/** Bind the read port to the shared points reader and ingest infrastructure (#1792: egress required for anitabi).
 *
 * One seam: the published-points read (`adapters/outbound/bangumi-points.ts`,
 * #1631) and the ingest's enrich/publish writes (#1630) are both plans off this
 * request's runtime, so the port takes the request's {@link CatalogPrisma} and
 * nothing else. The request's `signal` is bound to the preview's upstream call.
 */
export function workPointsDb(
  query: CatalogPrisma,
  egressSigningKey?: string,
  signal?: AbortSignal,
): WorkPointsPort {
  const points = bangumiPoints(query);
  return {
    pointsForBangumi: (bangumiId) => points.pointsForBangumi(bangumiId),
    previewForWork: (bangumiId, fetchImpl) => previewForWork(bangumiId, { fetchImpl, egressSigningKey, signal }),
    storedPreview: (bangumiId) => storedPreview(query, bangumiId),
    ingest: catalogIngestBangumi(query, egressSigningKey),
  };
}
