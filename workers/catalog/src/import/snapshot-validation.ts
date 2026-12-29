import { isPublishableSpotCoordinates } from "../publish/spot-coordinates";
import type { ImportCandidate, ImportKind } from "./import-snapshot";
import { hasExactKeys, isRecord, isUtcTimestamp, nonblank } from "./snapshot-fields";
import { SNAPSHOT_KINDS } from "./snapshot-source";

type Check = (value: unknown) => boolean;
const text: Check = (value) => value == null || typeof value === "string";
const integer: Check = (value) => value == null || int32(value);

function int32(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31;
}

function fieldMap(value: unknown): boolean {
  return value == null || (isRecord(value) && Object.values(value).every((source) => typeof source === "string"));
}

const fields: Record<ImportKind, Record<string, Check>> = {
  works: {
    id: nonblank, title: nonblank, titleCn: text, coverUrl: text, airDate: text, summary: text,
    epsCount: integer, rating: (value) => value == null || Number.isFinite(value), pointsCount: integer,
    primaryColor: text, city: text, platform: text, updatedAt: (value) => value == null || isUtcTimestamp(value),
  },
  points: {
    id: nonblank, bangumiId: nonblank, name: nonblank, nameCn: text, latitude: Number.isFinite, longitude: Number.isFinite,
    image: text, episode: integer, timeSeconds: integer, sceneDesc: text, origin: text, originUrl: text, city: text,
  },
  provenance: {
    scope: (value) => value === "work" || value === "point", entityId: nonblank, workId: nonblank,
    source: nonblank, upstreamId: text, attribution: text, license: text, capturedAt: isUtcTimestamp, fieldMap,
  },
  aliases: { bangumiId: nonblank, alias: nonblank, aliasNormalized: nonblank, source: nonblank, priority: int32 },
  series: { fromBangumiId: nonblank, toBangumiId: nonblank, relation: nonblank },
  media: { pointId: nonblank, r2Key: text, contentHash: text, tombstoned: (value) => typeof value === "boolean" },
};

interface Catalog {
  works: { id: string }[];
  points: { id: string; bangumiId: string; latitude: number; longitude: number }[];
  aliases: { bangumiId: string }[];
  series: { fromBangumiId: string; toBangumiId: string }[];
  media: { pointId: string }[];
  provenance: { scope: string; entityId: string; workId: string }[];
}

function validRow(kind: ImportKind, row: unknown): boolean {
  if (!isRecord(row)) return false;
  const checks = fields[kind];
  return Object.keys(row).every((key) => Object.hasOwn(checks, key))
    && Object.entries(checks).every(([key, check]) => check(row[key]));
}

function isCatalog(rows: unknown): rows is Catalog {
  if (!hasExactKeys(rows, SNAPSHOT_KINDS)) return false;
  return SNAPSHOT_KINDS.every((kind) => {
    const bundle = rows[kind];
    return Array.isArray(bundle) && bundle.every((row: unknown) => validRow(kind, row));
  });
}

/** Every exported work and point needs exactly one source naming its actual owner. */
function completeProvenance(rows: Catalog, works: Set<string>, points: Map<string, string>): boolean {
  const matches = rows.provenance.every(({ scope, entityId, workId }) => {
    if (scope === "work") return entityId === workId && works.delete(entityId);
    return points.get(entityId) === workId && points.delete(entityId);
  });
  return matches && works.size === 0 && points.size === 0;
}

function validReferences(rows: Catalog): boolean {
  const works = new Set(rows.works.map((row) => row.id));
  const points = new Map(rows.points.map((row) => [row.id, row.bangumiId]));
  if (works.size !== rows.works.length || points.size !== rows.points.length) return false;
  if (rows.points.some((row) => !works.has(row.bangumiId))) return false;
  if (rows.aliases.some((row) => !works.has(row.bangumiId))) return false;
  if (rows.series.some((row) => !works.has(row.fromBangumiId) || !works.has(row.toBangumiId))) return false;
  if (rows.media.some((row) => !points.has(row.pointId))) return false;
  return completeProvenance(rows, works, points);
}

export function validSnapshotRows(candidate: ImportCandidate): boolean {
  const rows = Object.fromEntries(candidate.objects.map(({ kind, rows }) => [kind, rows]));
  if (!isCatalog(rows)) return false;
  if (!rows.works.length || !rows.points.length || !rows.provenance.length) return false;
  return rows.points.every(isPublishableSpotCoordinates) && validReferences(rows);
}
