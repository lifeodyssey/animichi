/**
 * GetBangumiOverview — the overview projection use case (CATALOG-5 #946).
 *
 * Owns the three-read projection (circles / scenes / sample_itineraries)
 * over a work's published points, reading through a narrow reader port; the
 * SQL lives only in the outbound adapter (overview-points.ts).
 */

import { parseHttpUrl } from "@animichi/contract/anitabi-display";
import { clusterByLocation, type LocationCluster } from "../domain/clustering/cluster";
import { optional } from "./optional";
import type { AnimeOverview, AnimeOverviewCircle, AnimeSampleItinerary, AnimeScene, BangumiDirectoryPoint } from "../types";

/** A published point row, as read and validated by the outbound adapter. */
export interface OverviewPointRow {
  id: string;
  name: string;
  image: string | null;
  latitude: number;
  longitude: number;
  city: string | null;
  origin: string | null;
  origin_url: string | null;
  episode: number | null;
  time_seconds: number | null;
}

/** The work's own catalog identity row, as the SQL builder keys it, when
 * the work exists at all. */
export interface OverviewWorkIdentity {
  title: string;
  title_cn: string | null;
}

/** The two outbound reads the use case depends on. */
export interface OverviewPointsReader {
  pointsForWork(bangumiId: string): Promise<OverviewPointRow[]>;
  workIdentity(bangumiId: string): Promise<OverviewWorkIdentity | null>;
}

const SCENE_LIMIT = 20;
const SAMPLE_ITINERARY_REGION_LIMIT = 3;
const SAMPLE_ITINERARY_POINT_CAP = 12;
const CLUSTER_RADIUS_M = 50;
/** The public Point directory ships at most this many rows in scene order:
 * beyond it the directory paginates in a later wire revision, so the cap is
 * a named contract-sized constant, never an anonymous literal. */
export const MAX_DIRECTORY_POINTS = 500;

/** Thrown only when the requested anime itself is absent from the catalog. */
export class AnimeOverviewNotFoundError extends Error {
  constructor(public readonly bangumiId: string) {
    super(`catalog work not found for bangumi_id=${bangumiId}`);
    this.name = "AnimeOverviewNotFoundError";
  }
}

/** The overview this use case emits: the wire shape narrows `points` from
 * optional to always present, because this projection never omits it — the
 * wire-level optionality exists only for readers pinned to the pre-directory
 * document, not for what the catalog serves. */
export type ProjectedAnimeOverview = AnimeOverview & { points: BangumiDirectoryPoint[] };

/** Assemble the public overview for one work; empty-but-valid when it has none. */
export async function getBangumiOverview(
  reader: OverviewPointsReader,
  input: { bangumi_id: string },
): Promise<ProjectedAnimeOverview> {
  /* The identity read joins the points read rather than trailing it: a work
   * that HAS points still needs its title, so the old existence probe was
   * never the right read for the headlined page (FE-T4 r2, B5). */
  const [rows, identity] = await Promise.all([reader.pointsForWork(input.bangumi_id), reader.workIdentity(input.bangumi_id)]);
  if (rows.length === 0 && identity === null) throw new AnimeOverviewNotFoundError(input.bangumi_id);
  return toOverview(input.bangumi_id, rows, identity);
}

function toOverview(bangumiId: string, rows: OverviewPointRow[], identity: OverviewWorkIdentity | null): ProjectedAnimeOverview {
  /* A work with points but no row in the bangumi table is a broken ingest
   * rather than a missing title: the wire stays honest and simply carries
   * no identity — the page falls back to the id headline it already had. */
  const title = identity === null ? {} : { title: identity.title, ...(identity.title_cn === null ? {} : { title_cn: identity.title_cn }) };
  return {
    bangumi_id: bangumiId,
    points_length: rows.length,
    circles: buildCircles(rows),
    scenes: buildScenes(rows),
    sample_itineraries: buildSampleItineraries(rows),
    points: buildDirectoryPoints(rows),
    ...title,
  };
}

/* Scene order for the directory rows: episode ascending, then the in-episode
 * timestamp, then id — the same reading order `pointsByBangumi` documents —
 * with rows that carry no episode or timestamp sorted after those that do. */
function sceneOrderKey(value: number | null): number {
  return value ?? Number.MAX_SAFE_INTEGER;
}

function compareSceneOrder(a: OverviewPointRow, b: OverviewPointRow): number {
  if (sceneOrderKey(a.episode) !== sceneOrderKey(b.episode)) return sceneOrderKey(a.episode) - sceneOrderKey(b.episode);
  if (sceneOrderKey(a.time_seconds) !== sceneOrderKey(b.time_seconds)) return sceneOrderKey(a.time_seconds) - sceneOrderKey(b.time_seconds);
  return a.id.localeCompare(b.id);
}

function directoryPointBase(row: OverviewPointRow): Pick<BangumiDirectoryPoint, "id" | "name" | "screenshot_url" | "episode" | "time_seconds" | "lat" | "lng"> {
  return { id: row.id, name: row.name, screenshot_url: row.image, episode: row.episode, time_seconds: row.time_seconds, lat: row.latitude, lng: row.longitude };
}

function toDirectoryPoint(row: OverviewPointRow): BangumiDirectoryPoint {
  const meta = { city: namedCity(row.city), origin: row.origin, origin_url: parseHttpUrl(row.origin_url) };
  return { ...directoryPointBase(row), ...optional(meta) };
}

/** The full browsable Point directory in deterministic scene order, bounded. */
function buildDirectoryPoints(rows: OverviewPointRow[]): BangumiDirectoryPoint[] {
  return [...rows].sort(compareSceneOrder).slice(0, MAX_DIRECTORY_POINTS).map(toDirectoryPoint);
}

/** Group rows by non-empty region (city), preserving id order within a region. */
function groupByRegion(rows: OverviewPointRow[]): Map<string, OverviewPointRow[]> {
  const groups = new Map<string, OverviewPointRow[]>();
  for (const row of rows) {
    if (!row.city) continue;
    const group = groups.get(row.city) ?? [];
    group.push(row);
    groups.set(row.city, group);
  }
  return groups;
}

function buildCircles(rows: OverviewPointRow[]): AnimeOverviewCircle[] {
  const circles: AnimeOverviewCircle[] = [];
  for (const [region, members] of groupByRegion(rows)) {
    const count = members.length;
    const lat = members.reduce((sum, row) => sum + row.latitude, 0) / count;
    const lng = members.reduce((sum, row) => sum + row.longitude, 0) / count;
    circles.push({ region, count, lat, lng });
  }
  return circles.sort((a, b) => b.count - a.count || a.region.localeCompare(b.region));
}

function buildScenes(rows: OverviewPointRow[]): AnimeScene[] {
  const scenes = clusterByLocation(rows, CLUSTER_RADIUS_M).map(toScene);
  return scenes
    .sort((a, b) => b.shot_count - a.shot_count || a.id.localeCompare(b.id))
    .slice(0, SCENE_LIMIT);
}

function toScene(cluster: LocationCluster<OverviewPointRow>): AnimeScene {
  const rep = representative(cluster);
  const base = sceneBase(rep, cluster.photoCount);
  const meta = { city: namedCity(rep.city), origin: rep.origin, origin_url: parseHttpUrl(rep.origin_url) };
  return { ...base, ...optional(meta) };
}

function namedCity(city: string | null): string | null {
  if (city === null || city === "") return null;
  return city;
}

function sceneBase(rep: OverviewPointRow, shotCount: number): Omit<AnimeScene, "city" | "origin" | "origin_url"> {
  return {
    id: rep.id,
    name: rep.name,
    screenshot_url: rep.image,
    shot_count: shotCount,
    lat: rep.latitude,
    lng: rep.longitude,
  };
}

function representative(cluster: LocationCluster<OverviewPointRow>): OverviewPointRow {
  const withImage = cluster.points.find((point) => point.image);
  if (withImage) return withImage;
  const rep = cluster.points.find((point) => point.id === cluster.clusterId);
  if (!rep) throw new Error(`cluster ${cluster.clusterId} has no representative row`);
  return rep;
}

function buildSampleItineraries(rows: OverviewPointRow[]): AnimeSampleItinerary[] {
  return [...groupByRegion(rows).entries()]
    .sort(([ar, a], [br, b]) => b.length - a.length || ar.localeCompare(br))
    .slice(0, SAMPLE_ITINERARY_REGION_LIMIT)
    .map(([region, members]) => ({
      region,
      point_ids: members.slice(0, SAMPLE_ITINERARY_POINT_CAP).map((row) => row.id),
    }));
}
