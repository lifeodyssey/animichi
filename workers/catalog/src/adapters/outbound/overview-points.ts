/**
 * Overview read adapter — the only SQL on the overview projection path
 * (CATALOG-5 #946; moved onto the Prisma data plane by #1629). It replaced the
 * raw row projection the overview handler used to build inline; it is read by
 * `getBangumiOverview` (`application/get-bangumi-overview.ts`).
 *
 * Both reads are built with the shared contract's statement builder and run on
 * the request's runtime ({@link CatalogPrisma}). Ordering (`points.id ASC`) is
 * part of the statement, so the use case's id-order assumptions hold without a
 * client-side sort.
 *
 * The row type is the plan's own projection, so the `stringField` /
 * `nullableStringField` pair the Drizzle path used to rebuild a typed shape
 * from an untyped row is gone rather than ported (§4.2) — a `float8` column
 * arrives as a number and a `text` column as a string, by contract.
 */

import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { OverviewPointRow, OverviewPointsReader, OverviewWorkIdentity } from "../../application/get-bangumi-overview";
import type { CatalogPrisma } from "../../db/prisma";

/** Build the `OverviewPointsReader` on one request's Prisma runtime (two SELECTs, no writes). */
export function overviewPointsDb(query: CatalogPrisma): OverviewPointsReader {
  return {
    pointsForWork: (bangumiId) => loadPoints(query, bangumiId),
    workIdentity: (bangumiId) => loadWorkIdentity(query, bangumiId),
  };
}

async function loadPoints(query: CatalogPrisma, bangumiId: string): Promise<OverviewPointRow[]> {
  const rows = await query.executor.query(pointsForWorkPlan(query, bangumiId));
  return [...rows];
}

/** The work's points in stable id order. */
function pointsForWorkPlan(query: CatalogPrisma, bangumiId: string): SqlOrmPlan<OverviewPointRow> {
  return query.builder.public.points
    .select("id", "name", "image", "latitude", "longitude", "city", "origin", "origin_url", "episode", "time_seconds")
    .where((fields, match) => match.eq(fields.bangumi_id, bangumiId))
    .orderBy((fields) => fields.id, { direction: "asc" })
    .build();
}

async function loadWorkIdentity(query: CatalogPrisma, bangumiId: string): Promise<OverviewWorkIdentity | null> {
  const rows = await query.executor.query(workIdentityPlan(query, bangumiId));
  return rows[0] ?? null;
}

/** The work's own identity row (one row is enough): the directory page
 * headlines this title — the existence probe the read replaced could never
 * have answered it (FE-T4 r2, B5). */
function workIdentityPlan(query: CatalogPrisma, bangumiId: string): SqlOrmPlan<OverviewWorkIdentity> {
  return query.builder.public.bangumi
    .select("title", "title_cn")
    .where((fields, match) => match.eq(fields.id, bangumiId))
    .limit(1)
    .build();
}
