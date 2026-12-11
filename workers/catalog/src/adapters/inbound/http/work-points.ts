// TODO(refactor-skeleton): vertical slice — structure design catalog #837/#838
/** Tiered point reads for an already-resolved Bangumi id. */

import { bangumiPoints } from "../../outbound/bangumi-points";
import {
  pointsByBangumi,
  type PointsByBangumiResult,
  type PublishedPointRow,
} from "../../../application/list-points-for-bangumi";
import type { CatalogPrisma } from "../../../db/prisma";
import { catalogIngestBangumi, type IngestGuard } from "../../../ingest/ingest-bangumi";
import { RequestBudget } from "../../../ingest/request-budget";
import type { FetchLike } from "../../../ingest/sources";
import { WholeWorkIngest, type RequestScope, type WholeWorkOutcome } from "../../../ingest/whole-work";
import type { Point } from "../../../types";
import { previewForWork, type MissPreview } from "./preview";
import { storedPreview } from "./stored-preview";

interface PendingIngest {
  guard(bangumiId: string): Promise<IngestGuard>;
  ensurePending(bangumiId: string): Promise<void>;
  /** The first ask's whole-work ingest, run inside this request; how it ended. */
  wholeWork(bangumiId: string, fetchImpl?: FetchLike): Promise<WholeWorkOutcome>;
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
  if (guard === "ready") return firstAsk(db, bangumiId, options);
  if (guard === "no_coordinates") return previewResult((await db.storedPreview(bangumiId))?.points ?? []);
  return syncingResult();
}

/**
 * A work nobody has fetched, asked for the first time: fetch and store the
 * whole of it inside this request and answer every point. When that cannot be
 * done (the upstream is slow or refuses, the answer has no usable position, the
 * time limit ran out) the work is left queued and the answer is the one this
 * path always gave, the first ten. The upstream is asked for the work once on
 * the way in: the first-ten preview is only the way out, never a second request,
 * and not even that when the egress's ceiling is spent, which refuses it too.
 *
 * A work whose raw answer is already on record (the 06:00 run fetched it without
 * a usable coordinate) is not "nobody has fetched": it is answered from that
 * record and queued, and the upstream is asked nothing.
 */
async function firstAsk(
  db: WorkPointsPort, bangumiId: string, options: WorkPointsOptions,
): Promise<PointsByBangumiResult> {
  const held = await db.storedPreview(bangumiId);
  if (held !== null) return queuedPreview(db, bangumiId, held);
  return wholeWorkAnswer(db, bangumiId, options);
}

async function wholeWorkAnswer(
  db: WorkPointsPort, bangumiId: string, options: WorkPointsOptions,
): Promise<PointsByBangumiResult> {
  const outcome = await db.ingest.wholeWork(bangumiId, options.fetchImpl);
  if (outcome === "empty") return emptyResult();
  if (outcome === "held") return syncingResult();
  if (outcome === "over_ceiling") return recordedAnswer(db, bangumiId);
  if (outcome === "ingested") return publishedWork(db, bangumiId, options);
  return pendingPreview(db, bangumiId, options);
}

/**
 * The answer on record, queued for the drain: what a work fetched before is served from.
 * An answer that holds points but none that can be placed is still an answer: it serves
 * nothing (a sync in progress) and the upstream is asked nothing.
 */
async function queuedPreview(db: WorkPointsPort, bangumiId: string, held: MissPreview): Promise<PointsByBangumiResult> {
  await db.ingest.ensurePending(bangumiId);
  return previewResult(held.points);
}

/** The answer on record, queued or not; with none on record it is empty and partial, a sync in progress. */
async function recordedAnswer(db: WorkPointsPort, bangumiId: string): Promise<PointsByBangumiResult> {
  return previewResult((await db.storedPreview(bangumiId))?.points ?? []);
}

/** The work as the ingest just published it; the way out if nothing is there after all. */
async function publishedWork(
  db: WorkPointsPort, bangumiId: string, options: WorkPointsOptions,
): Promise<PointsByBangumiResult> {
  const published = await pointsByBangumi(db, bangumiId);
  return published.rows.length > 0 ? published : pendingPreview(db, bangumiId, options);
}

/**
 * The way out of a first ask whose whole fetch could not finish: queue the work,
 * then answer from what is on record. That fetch may have just left an answer
 * there (a whole answer with no usable coordinate is stored before it is
 * refused), so the record is read after the fetch, not before: the first ten
 * points it can place serve (none, when it can place none) and the upstream is
 * asked nothing more. Only a work with no answer on record gets the upstream's
 * fast preview. A work that already had an answer on record never gets here: it
 * is answered by {@link firstAsk} before any fetch.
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
  request: Partial<Pick<RequestScope, "budget" | "waitUntil">> = {},
): WorkPointsPort {
  const points = bangumiPoints(query);
  const ingest = catalogIngestBangumi(query, egressSigningKey);
  const budget = request.budget ?? new RequestBudget();
  const wholeWork = new WholeWorkIngest(ingest, { budget, signal, waitUntil: request.waitUntil });
  return {
    pointsForBangumi: (bangumiId) => points.pointsForBangumi(bangumiId),
    previewForWork: (bangumiId, fetchImpl) =>
      previewForWork(bangumiId, { fetchImpl, egressSigningKey, signal, retry: budget.previewRetry() }),
    storedPreview: (bangumiId) => storedPreview(query, bangumiId),
    ingest: {
      guard: (bangumiId) => ingest.guard(bangumiId),
      ensurePending: (bangumiId) => ingest.ensurePending(bangumiId),
      wholeWork: (bangumiId, fetchImpl) => wholeWork.run(bangumiId, fetchImpl),
    },
  };
}
