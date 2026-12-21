/**
 * Outbound adapter for the nearby-points path (card CATALOG-3; moved onto the
 * Prisma data plane by #1628): a single PostGIS read (`NearbyPointsPort`)
 * returning distance and all point detail columns in one query.
 *
 * ONE metric, the spheroid (spec §4.11). Ordering and reporting both use the
 * same `ST_Distance` expression, so the `MAX_RESULTS` cap keeps the rows the
 * reported metric calls nearest.
 */

import { geographyPoint, type GeographyPoint } from "@animichi/prisma-geography";
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { NearbyPoint, NearbyPointsPort } from "../../application/nearby-points";
import type { CatalogPrisma } from "../../db/prisma";

/** The point columns the single nearby query selects; `distanceM` is meters. */
export interface NearbyRow {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  bangumi_id: string | null;
  name_cn: string | null;
  image: string | null;
  episode: number | null;
  time_seconds: number | null;
  origin: string | null;
  origin_url: string | null;
  city: string | null;
  distanceM: number;
}

/** Cap on returned points — the radius bounds the result, never a page count.
 * Exported because the cap only means anything alongside the ordering metric
 * (§4.11): a test asserting "the nearest N" has to name the N the query uses. */
export const MAX_RESULTS = 200;

/** Build the `NearbyPointsPort` backed by one request's Prisma runtime. */
export function nearbyGeoPort(query: CatalogPrisma): NearbyPointsPort {
  return { pointsWithin: (lat, lng, radiusM) => fetchNearby(query, lat, lng, radiusM) };
}

/** Points within `radiusM` meters of (lat, lng), nearest first by the reported metric. */
async function fetchNearby(
  query: CatalogPrisma,
  lat: number,
  lng: number,
  radiusM: number,
): Promise<NearbyPoint[]> {
  const rows = await query.executor.query(nearbyPlan(query, geographyPoint(lng, lat), radiusM));
  return rows.map(toNearbyPoint);
}

/**
 * The single nearby plan: `ST_DWithin` radius filter, `ST_Distance` ordering,
 * capped, projecting all point columns alongside `distanceM`.
 */
function nearbyPlan(
  query: CatalogPrisma,
  point: GeographyPoint<4326>,
  radiusM: number,
): SqlOrmPlan<NearbyRow> {
  return query.builder.public.points
    .select("id", "name", "latitude", "longitude", "bangumi_id", "name_cn", "image", "episode", "time_seconds", "origin", "origin_url", "city")
    .select("distanceM", (fields, operations) => operations.distanceMeters(fields.location, point))
    .where((fields, operations) => operations.dwithinMeters(fields.location, point, radiusM))
    .orderBy((fields, operations) => operations.distanceMeters(fields.location, point))
    .orderBy("id")
    .limit(MAX_RESULTS)
    .build();
}

/** Map a nearby row to the port's `NearbyPoint` shape. */
function toNearbyPoint(row: NearbyRow): NearbyPoint {
  return {
    id: row.id, name: row.name, latitude: row.latitude, longitude: row.longitude,
    bangumi_id: row.bangumi_id, name_cn: row.name_cn, image: row.image,
    episode: row.episode, time_seconds: row.time_seconds,
    origin: row.origin, origin_url: row.origin_url, city: row.city,
    distanceM: row.distanceM,
  };
}
