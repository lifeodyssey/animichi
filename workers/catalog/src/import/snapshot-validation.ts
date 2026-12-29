import { z } from "zod";
import { isPublishableSpotCoordinates } from "../publish/spot-coordinates";
import type { ImportCandidate } from "./import-snapshot";

const required = z.string().regex(/\S/);
const text = z.string().nullish();
const integer = z.int32().nullish();
const work = z.strictObject({
  id: required, title: required, titleCn: text, coverUrl: text, airDate: text, summary: text,
  epsCount: integer, rating: z.number().nullish(), pointsCount: integer, primaryColor: text,
  city: text, platform: text, updatedAt: z.iso.datetime().nullish(),
});
const point = z.strictObject({
  id: required, bangumiId: required, name: required, nameCn: text,
  latitude: z.number(), longitude: z.number(), image: text, episode: integer,
  timeSeconds: integer, sceneDesc: text, origin: text, originUrl: text, city: text,
}).refine(isPublishableSpotCoordinates);
const provenance = z.strictObject({
  scope: z.enum(["work", "point"]), entityId: required, workId: required, source: required,
  upstreamId: text, attribution: text, license: text, capturedAt: z.iso.datetime(),
  fieldMap: z.record(z.string(), z.string()).nullish(),
});
const catalog = z.strictObject({
  works: z.array(work).nonempty(),
  points: z.array(point).nonempty(),
  provenance: z.array(provenance).nonempty(),
  aliases: z.array(z.strictObject({
    bangumiId: required, alias: required, aliasNormalized: required, source: required, priority: z.int32(),
  })),
  series: z.array(z.strictObject({ fromBangumiId: required, toBangumiId: required, relation: required })),
  media: z.array(z.strictObject({ pointId: required, r2Key: text, contentHash: text, tombstoned: z.boolean() })),
});

type Catalog = z.infer<typeof catalog>;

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
  const rows = catalog.safeParse(Object.fromEntries(candidate.objects.map(({ kind, rows }) => [kind, rows])));
  return rows.success && validReferences(rows.data);
}
