/**
 * The launch fill's work verification, unified with what the publish pipeline
 * will actually export (PR #2299 r2 blocker).
 *
 * The verification question is not "does this work have any publishable point
 * row in the database" — it is "will this work still carry a point when the
 * publish pipeline's gates finish". The publish path (`./snapshot` →
 * `./spot-quality-gate`) applies TWO reductions the raw rows never see:
 * unpublishable coordinates are rejected, and then the cross-work
 * same-episode duplicate merge (`./duplicate-spots`, groups by episode,
 * keeps the first row in the export's id order, within the dedupe radius)
 * collapses rows ACROSS works. A verification that stops at the raw rows can
 * pass a work whose every point then merges away behind another work's
 * earlier-id row — verified 21/21, published candidate carrying no point for
 * the work, validation refusing forever: the launch fill deadlocked.
 *
 * This module is the single implementation both sides read the merge by: it
 * runs the same coordinate gate and the same `mergeDuplicateSpots` over the
 * same id-ordered point rows the export reads, so a work verifies only when
 * at least one of its points SURVIVES the canonical set, plus the work-scope
 * provenance evidence as before. A merged-away point is a real loss for the
 * launch fill either way — the difference is that verification now sees it
 * the day it happens instead of at publish time.
 */
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../db/prisma";
import { mergeDuplicateSpots } from "./duplicate-spots";
import { isPublishableSpotCoordinates } from "./spot-coordinates";

/** One point row's verification fields, id-ordered exactly like the export's read. */
interface LaunchPointRow {
  readonly id: string;
  readonly bangumiId: string | null;
  readonly latitude: number;
  readonly longitude: number;
  readonly episode: number | null;
}

/**
 * The works carrying at least one point that survives the publish pipeline's
 * canonical reductions AND a work-scope provenance row.
 *
 * The merge needs the whole points table: a launch work's rows cluster
 * against every other work's same-episode rows, so a per-work read cannot
 * decide survival. Rows arrive id-ordered — the export's own order — because
 * the merge keeps the FIRST row of a cluster in input order, and the
 * representative stability the publish relies on is the same one this
 * verification reads.
 */
export async function verifyLaunchWorksMerged(
  query: CatalogPrisma,
  bangumiIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (bangumiIds.length === 0) return new Set();
  const pointRows = await query.executor.query(launchPointsPlan(query));
  const provenanceRows = await query.executor.query(workProvenancePlan(query, bangumiIds));
  const withProvenance = new Set(provenanceRows.map((row) => row.work_id).filter(isString));
  const survivingOwners = canonicalOwners(pointRows);
  return new Set(bangumiIds.filter((id) => survivingOwners.has(id) && withProvenance.has(id)));
}

/** The works owning at least one row of the canonical merged publishable set. */
function canonicalOwners(rows: readonly LaunchPointRow[]): ReadonlySet<string> {
  const publishable = rows.filter((row) => isPublishableSpotCoordinates({ latitude: row.latitude, longitude: row.longitude }));
  const owners = new Set<string>();
  for (const row of mergeDuplicateSpots(publishable).publishable) {
    if (row.bangumiId !== null) owners.add(row.bangumiId);
  }
  return owners;
}

/** All point rows in the export's own id order; the merge decides survival over this exact sequence. */
function launchPointsPlan(query: CatalogPrisma): SqlOrmPlan<LaunchPointRow> {
  return query.builder.public.points
    .select((fields) => ({
      id: fields.id,
      bangumiId: fields.bangumi_id,
      latitude: fields.latitude,
      longitude: fields.longitude,
      episode: fields.episode,
    }))
    .orderBy("id")
    .build();
}

/** The launch works carrying a work-scoped provenance row (raw, history and enrich evidence committed). */
function workProvenancePlan(query: CatalogPrisma, bangumiIds: readonly string[]): SqlOrmPlan<{ work_id: string | null }> {
  return query.builder.public.catalog_provenance
    .select("work_id")
    .where((fields, match) => match.and(
      match.eq(fields.scope, "work"),
      match.in(fields.work_id, [...bangumiIds]),
    ))
    .build();
}

/** Narrow a row field to a string reference. */
function isString(value: unknown): value is string {
  return typeof value === "string";
}
