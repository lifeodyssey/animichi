// TODO(refactor-skeleton): vertical slice — structure design catalog #837/#838
/**
 * Fast Anitabi L1 preview mapping for the work-id read path. The request's
 * signal travels in the `SourceConfig`, so a caller's cancel aborts the
 * preview's upstream call and surfaces as itself, never as an outage.
 */

import { upstreamUnavailable } from "./errors";
import { optional } from "../../../application/optional";
import { pointCoordinates, type PointCoordinates } from "../../../enrich/point-coordinates";
import {
  fetchAnitabiLite,
  UpstreamNotFoundError,
  type AnitabiLite,
  type AnitabiPoint,
  type SourceConfig,
} from "../../../ingest/sources";
import type { Point } from "../../../types";

/** A bangumi id plus its fast `/lite` point preview. */
export interface MissPreview {
  bangumiId: string;
  points: Point[];
}

/** Fetch a preview for an already-resolved bangumi id, including an empty preview. */
export async function previewForWork(bangumiId: string, cfg: SourceConfig): Promise<MissPreview> {
  const lite = await fetchLitePreview(bangumiId, cfg);
  return { bangumiId, points: previewPoints(lite.points, bangumiId) };
}

/** Treat Anitabi 404 as a real empty preview and other failures as outages; a caller's cancel stays its own. */
async function fetchLitePreview(bangumiId: string, cfg: SourceConfig): Promise<AnitabiLite> {
  try {
    return await fetchAnitabiLite(bangumiId, cfg);
  } catch (error) {
    if (error instanceof UpstreamNotFoundError) return { points: [], total: 0 };
    cfg.signal?.throwIfAborted();
    throw upstreamUnavailable("anitabi", error);
  }
}

/**
 * Map raw Anitabi points to the public point contract, as the `/lite` preview does.
 * A point with no usable position is left out, as the ingest leaves it out
 * (`enrich/point-coordinates.ts`); the rest keep the upstream's order.
 */
export function previewPoints(raw: AnitabiPoint[], bangumiId: string): Point[] {
  return raw.flatMap((point) => previewPoint(point, bangumiId) ?? []);
}

function previewPoint(point: AnitabiPoint, bangumiId: string): Point | null {
  const coordinates = pointCoordinates(point);
  if (coordinates === null) return null;
  return {
    ...liteBase(point, bangumiId, coordinates),
    ...optional({
      episode: liteInt(point.ep), time_seconds: liteInt(point.s),
      origin: liteText(point.origin), origin_url: liteText(point.originURL ?? point.origin_url),
    }),
  };
}

function liteBase(point: AnitabiPoint, bangumiId: string, coordinates: PointCoordinates): Point {
  return {
    id: liteString(point.id),
    name: liteString(point.name),
    bangumi_id: bangumiId,
    screenshot_url: liteImage(point.image),
    ...coordinates,
  };
}

function liteImage(raw: unknown): string {
  const url = liteString(raw);
  return url.startsWith("/") ? `https://image.anitabi.cn${url}` : url;
}

function liteString(raw: unknown): string {
  return typeof raw === "string" ? raw : "";
}

function liteText(raw: unknown): string | null {
  const text = liteString(raw);
  return text === "" ? null : text;
}

function liteInt(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : null;
}
