/**
 * The preview a resting work serves from the answer it already holds.
 *
 * A work parked for a coordinate-less answer still HAS the points the upstream
 * sent: `raw_anitabi` was written before the publish that could not use them.
 * The read path serves the first ten of those it can place, mapped exactly as
 * the `/lite` preview maps them (a point with no usable position is left out,
 * so an answer with none of them serves nothing), so a resting work costs the
 * upstream nothing. That
 * matters because the preview's own request shares the hourly ceiling with the
 * full fetches: a hundred misses an hour would spend it and leave everyone
 * looking at nothing.
 *
 * This is the raw zone's one serving read. Enrich re-derives the catalog from
 * the same rows; a resting work has no catalog rows to serve yet.
 */
import type { SqlOrmPlan } from "@prisma/orm-postgres/relational-core/types";
import type { CatalogPrisma } from "../../../db/prisma";
import { pointItems } from "../../../enrich/parse";
import type { AnitabiPoint } from "../../../ingest/sources";
import { previewPoints, type MissPreview } from "./preview";

/** How many points a preview serves: the same first ten the `/lite` route answers. */
const PREVIEW_LIMIT = 10;

/**
 * The work's first points it can place, out of the answer its last ingest stored.
 *
 * Null when the answer holds no point at all (none on record, or an empty one):
 * only then is the upstream's own preview worth asking for. An answer that holds
 * points but none with a usable position is an answer; its preview is empty.
 */
export async function storedPreview(query: CatalogPrisma, bangumiId: string): Promise<MissPreview | null> {
  const held = await storedPoints(query, bangumiId);
  if (held.length === 0) return null;
  return { bangumiId, points: previewPoints(held, bangumiId).slice(0, PREVIEW_LIMIT) };
}

/** The points the stored answer holds; none when no answer is on record. */
async function storedPoints(query: CatalogPrisma, bangumiId: string): Promise<AnitabiPoint[]> {
  const [row] = await query.executor.query(rawAnitabiPlan(query, bangumiId));
  return row === undefined ? [] : pointItems(row.payload);
}

/** The work's raw Anitabi payload. */
function rawAnitabiPlan(query: CatalogPrisma, bangumiId: string): SqlOrmPlan<{ payload: unknown }> {
  return query.builder.public.raw_anitabi
    .select("payload")
    .where((fields, match) => match.eq(fields.work_id, bangumiId))
    .build();
}
