/**
 * Enrich stage (card W3-2): raw zone -> published catalog.
 *
 * Composes the committed kernels into one work-scoped pass:
 *   1. read raw_bangumi + raw_anitabi for the work (throw if either is absent);
 *   2. UPSERT the `bangumi` row + the `points` rows (ON CONFLICT (id) so a
 *      re-enrich from raw is idempotent — no dup rows);
 *   3. cluster the points (clusterByLocation, 50m). The `points` table has NO
 *      cluster_id column (see remote_schema.sql), so clusters are COMPUTED and
 *      counted here, NOT persisted — route planning re-clusters at query time
 *      (O(n^2)/work). Persisting cluster_id is a deliberate later-wave
 *      decision, not an oversight;
 *   4. build aliases from the bangumi title(s) -> rankAliases -> UPSERT. Only the
 *      Bangumi source is wired here; AniDB/Moegirl/Manual arrive via later ingest.
 *
 * The pass mints no version. Until 2026-11-19 it ended by writing a new
 * `cluster_version` row, a blue/green pointer that nothing read; the write is
 * gone, and the `drop_cluster_version_tables` migration dropped the table.
 *
 * The whole pass runs in ONE transaction, which is what the deleted `db.batch`
 * was for: the work's bangumi row, points, provenance and aliases commit
 * together, and a failed enrich leaves none of them written. The `points` and
 * `catalog_provenance` UPSERTs never overwrite the ownership column
 * (`bangumi_id` / `work_id`) and return the actual owner: a row already owned
 * by another work is a conflict that rolls the whole work back, so a point id
 * never changes owner.
 *
 * Statements are builder plans run on the request's runtime ({@link
 * CatalogPrisma}). The UPSERTs add the conflict clause the builder does not model
 * ({@link ../db/plans}); the rows themselves stay builder-built and bound.
 *
 * `points.location` is the column that is WRITTEN, and `latitude` / `longitude`
 * are generated `STORED` columns over it (#1626, spec §4.8.1). The pre-Prisma
 * plane wrote the scalars and let the `sync_points_coordinates` trigger derive
 * the geography; on this plane a scalar write is refused by Postgres
 * (`428C9`), and writing the geometry is the one form correct on both planes.
 * The builder's row type still requires the two coordinates (rc.20), so the row
 * carries the point's own and {@link generatedByTheDatabase} sends DEFAULT for
 * them.
 *
 * KNOWN GAP: enrich only UPSERTs; a point REMOVED upstream is not deleted and
 * lingers in the served catalog (delete-not-in-set is a later-wave fix).
 * LATER / optional (noted, NOT built): city_backfill, series-edge graph, and
 * quality-isolation of low-confidence points.
 */
import { geographyPoint } from "@animichi/prisma-geography";
import { ANITABI_ATTRIBUTION, ANITABI_LICENSE_URL } from "@animichi/contract/anitabi-display";
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";
import { generatedByTheDatabase, upsert } from "../db/plans";
import { clusterByLocation } from "../domain/clustering/cluster";
import { rankAliases, Source, type RawAlias } from "../domain/model/alias";
import {
  assertProvenanceOwnership,
  captureProvenance,
  OwnershipConflictError,
  pointFieldMap,
  type ProvenanceRecord,
} from "../ingest/provenance";
import { parseAnitabiPoints, parseBangumi, pointItems, type BangumiRow, type PointRow } from "./parse";

/** Outcome of enriching one work: how many points it wrote. */
export interface EnrichResult {
  pointCount: number;
}

/** Enrich one work from its raw zone into the catalog, in one transaction. */
export async function enrichWork(query: CatalogPrisma, bangumiId: string): Promise<EnrichResult> {
  const bangumi = parseBangumi(bangumiId, await readRaw(query, "raw_bangumi", bangumiId));
  const rawAnitabi = await readRaw(query, "raw_anitabi", bangumiId);
  const points = parseAnitabiPoints(bangumiId, rawAnitabi);
  logClusters(bangumiId, points);
  const provenance = provenanceRecords(bangumiId, rawAnitabi);
  await query.transaction((tx) => writeWork(tx, bangumiId, bangumi, points, provenance));
  return { pointCount: points.length };
}

/** Every write the pass owns, in its mandatory order, inside the caller's transaction. */
async function writeWork(
  query: CatalogPrisma, bangumiId: string, bangumi: BangumiRow, points: PointRow[], provenance: readonly ProvenanceRecord[],
): Promise<void> {
  await query.executor.query(upsertBangumi(query, bangumi));
  if (points.length > 0) await writePoints(query, bangumiId, points);
  await writeProvenance(query, provenance);
  await query.executor.query(upsertAliases(query, bangumiId, bangumi));
}

/** UPSERT the work's points and verify every returned row still belongs to this work. */
async function writePoints(query: CatalogPrisma, bangumiId: string, rows: PointRow[]): Promise<void> {
  assertUniquePointIds(bangumiId, rows);
  const returned = await query.executor.query(upsertPoints(query, rows));
  assertPointOwnership(rows, returned);
}

/** A point id listed twice in one work is an ambiguous owner, refused before the statement runs. */
function assertUniquePointIds(bangumiId: string, rows: readonly PointRow[]): void {
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) {
      throw new OwnershipConflictError(`Point ownership conflict for work ${bangumiId}: duplicate point id ${row.id}`);
    }
    seen.add(row.id);
  }
}

/** Compare every returned point row with the work that proposed it. */
function assertPointOwnership(expected: readonly PointRow[], returned: readonly PointOwnerRow[]): void {
  const byId = new Map(expected.map((row) => [row.id, row]));
  if (returned.length !== expected.length) {
    throw new OwnershipConflictError(`Point ownership conflict: expected ${String(expected.length)} returned rows, got ${String(returned.length)}`);
  }
  const seen = new Set<string>();
  for (const row of returned) {
    if (seen.has(row.id)) throw new OwnershipConflictError(`Point ownership conflict: duplicate returned row for point ${row.id}`);
    const want = byId.get(row.id);
    if (want === undefined) throw new OwnershipConflictError(`Point ownership conflict: unexpected returned row for point ${row.id}`);
    if (row.bangumi_id !== want.bangumi_id) {
      throw new OwnershipConflictError(
        `Point ownership conflict for point ${want.id}: expected bangumi_id ${want.bangumi_id}, found ${row.bangumi_id ?? "null"}`,
      );
    }
    seen.add(row.id);
  }
  for (const want of expected) {
    if (!seen.has(want.id)) throw new OwnershipConflictError(`Point ownership conflict: no returned row for point ${want.id}`);
  }
}

/** UPSERT the work's provenance rows and verify their owning work. */
async function writeProvenance(query: CatalogPrisma, records: readonly ProvenanceRecord[]): Promise<void> {
  const returned = await captureProvenance(query, records);
  assertProvenanceOwnership(records, returned);
}

/** Read a raw-zone payload for the work; throw if the row is absent. */
async function readRaw(
  query: CatalogPrisma,
  table: "raw_anitabi" | "raw_bangumi",
  bangumiId: string,
): Promise<unknown> {
  const plan = table === "raw_bangumi" ? rawBangumiPlan(query, bangumiId) : rawAnitabiPlan(query, bangumiId);
  const first = (await query.executor.query(plan))[0];
  if (first === undefined) throw new Error(`No ${table} payload for work ${bangumiId}`);
  return first.payload;
}

/** The work's raw Bangumi subject payload. */
function rawBangumiPlan(query: CatalogPrisma, bangumiId: string): SqlOrmPlan<{ payload: unknown }> {
  return query.builder.public.raw_bangumi
    .select("payload")
    .where((fields, match) => match.eq(fields.work_id, bangumiId))
    .build();
}

/** The work's raw Anitabi points payload. */
function rawAnitabiPlan(query: CatalogPrisma, bangumiId: string): SqlOrmPlan<{ payload: unknown }> {
  return query.builder.public.raw_anitabi
    .select("payload")
    .where((fields, match) => match.eq(fields.work_id, bangumiId))
    .build();
}

/** UPSERT the `bangumi` row keyed by id (re-enrich overwrites in place). */
function upsertBangumi(query: CatalogPrisma, row: BangumiRow): SqlOrmPlan {
  const insert = query.builder.public.bangumi
    .insert([{
      id: row.id, title: row.title, title_cn: row.title_cn, cover_url: row.cover_url,
      summary: row.summary, rating: row.rating, eps_count: row.eps_count, air_date: row.air_date,
    }])
    .build();
  return upsert(insert, {
    target: ["id"],
    update: ["title", "title_cn", "cover_url", "summary", "rating", "eps_count", "air_date"],
  });
}

/** The ownership columns an UPSERT returns for every point row it inserted or updated. */
interface PointOwnerRow {
  readonly id: string;
  readonly bangumi_id: string | null;
}

/** UPSERT every point row in one statement; the caller skips an empty point set. */
function upsertPoints(query: CatalogPrisma, rows: PointRow[]): SqlOrmPlan<PointOwnerRow> {
  const insert = query.builder.public.points
    .insert(rows.map(pointValues))
    .returning("id", "bangumi_id")
    .build();
  return upsert(generatedByTheDatabase(insert, "points"), { target: ["id"], update: POINT_UPDATE_COLUMNS });
}

/** The columns a re-enrich overwrites on an existing point; `bangumi_id` belongs to the first owner. */
const POINT_UPDATE_COLUMNS = [
  "name", "name_cn", "location", "image", "episode", "time_seconds", "origin", "origin_url",
] as const;

/**
 * A point row as the plane stores it: the coordinates become the geography
 * `location`. `latitude` / `longitude` are generated over it, so they carry the
 * same coordinates only for the builder's row check and are sent as DEFAULT.
 */
function pointValues(row: PointRow) {
  return {
    id: row.id, bangumi_id: row.bangumi_id, name: row.name, name_cn: row.name_cn,
    location: geographyPoint(row.longitude, row.latitude), latitude: row.latitude, longitude: row.longitude,
    image: row.image, episode: row.episode, time_seconds: row.time_seconds, origin: row.origin, origin_url: row.origin_url,
  };
}

/** The work's provenance rows, derived from the raw payloads in the same transaction as the catalog rows. */
function provenanceRecords(workId: string, rawAnitabi: unknown): ProvenanceRecord[] {
  return [workProvenance(workId), ...pointProvenances(workId, rawAnitabi)];
}

/** The work-scope provenance row from the Bangumi subject. */
function workProvenance(workId: string): ProvenanceRecord {
  return {
    scope: "work",
    entityId: workId,
    workId,
    source: "bangumi",
    upstreamId: workId,
    attribution: null,
    license: null,
    fieldMap: { title: "bangumi", title_cn: "bangumi", cover_url: "bangumi", summary: "bangumi", rating: "bangumi" },
  };
}

/** A point-scope provenance row for each raw point with a usable upstream id. */
function pointProvenances(workId: string, rawAnitabi: unknown): ProvenanceRecord[] {
  const map = pointFieldMap();
  return pointItems(rawAnitabi).flatMap((item) => {
    const id = upstreamPointId(item.id);
    return id === null ? [] : [{
      scope: "point",
      entityId: id,
      workId,
      source: "anitabi",
      upstreamId: id,
      attribution: ANITABI_ATTRIBUTION,
      license: ANITABI_LICENSE_URL,
      fieldMap: map,
    }];
  });
}

/** A point's upstream id, or null when malformed. */
function upstreamPointId(id: unknown): string | null {
  return typeof id === "string" ? id : typeof id === "number" ? String(id) : null;
}

/** Compute 50m clusters (no cluster_id column to persist) and log the count. */
function logClusters(bangumiId: string, points: PointRow[]): number {
  const clusters = clusterByLocation(points, 50);
  console.info(`enrich ${bangumiId}: ${String(points.length)} points -> ${String(clusters.length)} clusters`);
  return clusters.length;
}

/** Rank the work's title aliases and UPSERT them in one statement. */
function upsertAliases(query: CatalogPrisma, bangumiId: string, b: BangumiRow): SqlOrmPlan {
  const aliases = rankAliases(titleAliases(b));
  const insert = query.builder.public.aliases
    .insert(aliases.map((alias) => ({
      bangumi_id: bangumiId, alias: alias.alias, alias_normalized: alias.alias_normalized,
      source: alias.source, priority: alias.priority,
    })))
    .build();
  return upsert(insert, {
    target: ["bangumi_id", "alias", "source"],
    update: ["alias_normalized", "priority"],
  });
}

/** Collect candidate aliases from the bangumi title fields (Bangumi source). */
function titleAliases(b: BangumiRow): RawAlias[] {
  const raw: RawAlias[] = [{ alias: b.title, source: Source.Bangumi }];
  if (b.title_cn) raw.push({ alias: b.title_cn, source: Source.Bangumi });
  return raw;
}
