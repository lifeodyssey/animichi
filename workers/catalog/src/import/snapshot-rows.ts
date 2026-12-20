/**
 * A published snapshot's rows, as the plane's columns (#1633).
 *
 * The import is the inverse of `../publish/candidate-export`: that module
 * projects each public table under the snapshot's OWN keys — camelCase, because
 * a projection's alias is the key the exported JSON carries — and this module
 * reads those keys back into the column names the table declares.
 *
 * The pairing is stated key by key rather than derived by case conversion. A
 * conversion would accept a key the export never emits, and it would have
 * nothing to say about the two places the two shapes genuinely differ:
 *
 *   - `points.latitude` / `longitude` are GENERATED over `location` on this
 *     plane, so the exported pair is written back as the geography it was read
 *     from. Writing the scalars is `cannot insert a non-DEFAULT value into
 *     column "latitude"` (`428C9`); the row still carries them for the
 *     builder's rc.20 row check, and the import sends DEFAULT in their place
 *     (`generatedByTheDatabase`, `../db/plans`).
 *   - `catalog_provenance.field_map` is jsonb, which the plan boundary takes as
 *     `JsonValue` (see `../db/json`); `attribution` beside it is text.
 *
 * Each row is read through its snapshot interface after `importSnapshot` has
 * verified the object's SHA-256 against the manifest, so what arrives here is
 * bytes this Worker's own export wrote, not caller input.
 */
import { geographyPoint } from "@animichi/prisma-geography";
import { parseHttpUrl } from "@animichi/contract/anitabi-display";
import { asJsonValue } from "../db/json";
import type { ImportCandidate, ImportKind } from "./import-snapshot";

/** The public table each snapshot kind loads (staging's active Catalog). */
export const TABLE_BY_KIND = {
  works: "bangumi",
  points: "points",
  aliases: "aliases",
  series: "series_edges",
  provenance: "catalog_provenance",
  media: "media_assets",
} as const satisfies Record<ImportKind, string>;

/** The `bangumi` row as `worksPlan` exported it. */
interface SnapshotWork {
  id: string; title: string; titleCn: string | null; coverUrl: string | null;
  airDate: string | null; summary: string | null; epsCount: number | null;
  rating: number | null; pointsCount: number | null; primaryColor: string | null;
  city: string | null; platform: string | null; updatedAt: string | null;
}

/** The `points` row as `pointsPlan` exported it (coordinates, not geography). */
interface SnapshotPoint {
  id: string; bangumiId: string | null; name: string; nameCn: string | null;
  latitude: number; longitude: number; image: string | null; episode: number | null;
  timeSeconds: number | null; sceneDesc: string | null; origin: string | null;
  originUrl: string | null; city: string | null;
}

/** The `aliases` row as `aliasesPlan` exported it. */
interface SnapshotAlias {
  bangumiId: string; alias: string; aliasNormalized: string; source: string; priority: number;
}

/** The `series_edges` row as `seriesPlan` exported it. */
interface SnapshotSeriesEdge {
  fromBangumiId: string; toBangumiId: string; relation: string;
}

/** The `catalog_provenance` row as `provenancePlan` exported it. */
interface SnapshotProvenance {
  scope: string; entityId: string; workId: string | null; source: string;
  upstreamId: string | null; attribution: string | null; license: string | null;
  fieldMap: object | null; capturedAt: string;
}

/** The `media_assets` row as `mediaPlan` exported it. */
interface SnapshotMediaAsset {
  pointId: string; r2Key: string | null; contentHash: string | null; tombstoned: boolean;
}

/** One `bangumi` row, under the column names the table declares. */
function bangumiColumns(row: SnapshotWork) {
  return {
    id: row.id, title: row.title, title_cn: row.titleCn, cover_url: row.coverUrl,
    air_date: row.airDate, summary: row.summary, eps_count: row.epsCount,
    rating: row.rating, points_count: row.pointsCount, primary_color: row.primaryColor,
    city: row.city, platform: row.platform, updated_at: row.updatedAt,
  };
}

/** One `points` row, with the exported coordinates back as the geography. */
function pointColumns(row: SnapshotPoint) {
  return {
    id: row.id, bangumi_id: row.bangumiId, name: row.name, name_cn: row.nameCn,
    location: geographyPoint(row.longitude, row.latitude), latitude: row.latitude, longitude: row.longitude,
    image: row.image, episode: row.episode, time_seconds: row.timeSeconds, scene_desc: row.sceneDesc,
    origin: row.origin, origin_url: parseHttpUrl(row.originUrl), city: row.city,
  };
}

/** Remove legacy point links before a validated snapshot reaches activation. */
export function sanitizeSnapshotCandidate(candidate: ImportCandidate): ImportCandidate {
  return {
    ...candidate,
    objects: candidate.objects.map((object) => object.kind === "points"
      ? { ...object, rows: object.rows.map(sanitizeSnapshotPoint) }
      : object),
  };
}

function sanitizeSnapshotPoint(row: unknown): unknown {
  if (!isRecord(row) || !("originUrl" in row)) return row;
  return { ...row, originUrl: parseHttpUrl(typeof row.originUrl === "string" ? row.originUrl : null) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One `aliases` row, under the column names the table declares. */
function aliasColumns(row: SnapshotAlias) {
  return {
    bangumi_id: row.bangumiId, alias: row.alias, alias_normalized: row.aliasNormalized,
    source: row.source, priority: row.priority,
  };
}

/** One `series_edges` row, under the column names the table declares. */
function seriesEdgeColumns(row: SnapshotSeriesEdge) {
  return {
    from_bangumi_id: row.fromBangumiId, to_bangumi_id: row.toBangumiId, relation: row.relation,
  };
}

/** One `catalog_provenance` row; its jsonb column crosses the plan boundary. */
function provenanceColumns(row: SnapshotProvenance) {
  return {
    scope: row.scope, entity_id: row.entityId, work_id: row.workId, source: row.source,
    upstream_id: row.upstreamId, attribution: row.attribution,
    license: row.license, field_map: jsonOrNull(row.fieldMap), captured_at: row.capturedAt,
  };
}

/** One `media_assets` row, under the column names the table declares. */
function mediaAssetColumns(row: SnapshotMediaAsset) {
  return {
    point_id: row.pointId, r2_key: row.r2Key,
    content_hash: row.contentHash, tombstoned: row.tombstoned,
  };
}

/** A jsonb column's value, keeping an absent one absent. */
function jsonOrNull(value: object | null) {
  return value === null ? null : asJsonValue(value);
}

/**
 * Every kind's exported rows, read as the values its table's INSERT takes. Each reader keeps
 * its own table's row type, so the INSERT it feeds checks every column that table requires.
 */
export const SNAPSHOT_ROWS = {
  works: (rows: readonly unknown[]) => rows.map((row) => bangumiColumns(row as SnapshotWork)),
  points: (rows: readonly unknown[]) => rows.map((row) => pointColumns(row as SnapshotPoint)),
  aliases: (rows: readonly unknown[]) => rows.map((row) => aliasColumns(row as SnapshotAlias)),
  series: (rows: readonly unknown[]) => rows.map((row) => seriesEdgeColumns(row as SnapshotSeriesEdge)),
  provenance: (rows: readonly unknown[]) => rows.map((row) => provenanceColumns(row as SnapshotProvenance)),
  media: (rows: readonly unknown[]) => rows.map((row) => mediaAssetColumns(row as SnapshotMediaAsset)),
} as const satisfies Record<ImportKind, (rows: readonly unknown[]) => readonly object[]>;
