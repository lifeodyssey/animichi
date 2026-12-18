import { bangumiPoints } from "../../outbound/bangumi-points";
import { pointsByBangumi, type PointsByBangumiResult } from "../../../application/list-points-for-bangumi";
import type { CatalogPrisma } from "../../../db/prisma";
import { JobStore } from "../../../ingest/jobs";

/** Only an existing ingest in progress or on cooldown makes an empty result partial. */
export async function pointsByBangumiId(query: CatalogPrisma, bangumiId: string): Promise<PointsByBangumiResult> {
  const published = await pointsByBangumi(bangumiPoints(query), bangumiId);
  if (published.rows.length > 0) return published;
  const guard = await new JobStore(query).guard(bangumiId);
  if (guard === "ready" || guard === "empty") return published;
  return { ...published, partial: true };
}
