/**
 * Immutable-snapshot reader + operational rollback surface (issue #1012 AC5).
 *
 * GET /catalog/snapshot  -> the current immutable snapshot manifest (metadata
 *                           only: snapshotId, sourceRunId, createdAt, counts,
 *                           compatibility). 404 before any snapshot publishes.
 * POST /catalog/snapshot/rollback -> swap the pointer back to the previous
 *                           snapshot (N-1). Operational; behind the bearer
 *                           guard (`./bearer-guard.ts`) with the
 *                           SNAPSHOT_ADMIN_TOKEN secret: 503 while it is unset,
 *                           401 when the request's token is missing or wrong.
 *
 * Mounted before the oRPC /catalog DB middleware so reads need only the R2
 * bucket — the plan seam is the immutable export's source of truth and is
 * never queried by these routes.
 */
import { Hono } from "hono";
import type { Env } from "../../../index";
import type { CatalogPrisma } from "../../../db/prisma";
import { r2ObjectStore } from "../../../publish/object-store";
import { bearerGuard } from "./bearer-guard";
import { readCurrentSnapshot, rollbackToPrevious, type SnapshotDeps } from "../../../publish/snapshot";

/** A plan seam that must never be queried: snapshot reads/rollback are store-only. */
const NO_QUERY = {
  executor: { query: () => Promise.reject(new Error("snapshot reader never queries the db")) },
} as unknown as CatalogPrisma;

function snapshotDeps(bucket: R2Bucket | undefined): SnapshotDeps | null {
  return bucket ? { query: NO_QUERY, store: r2ObjectStore(bucket) } : null;
}

/** Register the snapshot reader + guarded rollback routes on the catalog app. */
export function mountSnapshotRoutes(app: Hono<{ Bindings: Env }>): void {
  app.get("/catalog/snapshot", async (c) => {
    const deps = snapshotDeps(c.env.SNAPSHOT_BUCKET);
    if (deps === null) return c.json({ error: "snapshots not configured" }, 503);
    const manifest = await readCurrentSnapshot(deps);
    if (manifest === null) return c.json({ error: "no snapshot yet" }, 404);
    return c.json(manifest);
  });

  app.post("/catalog/snapshot/rollback", bearerGuard((env) => env.SNAPSHOT_ADMIN_TOKEN, rollbackNotConfigured), async (c) => {
    const deps = snapshotDeps(c.env.SNAPSHOT_BUCKET);
    if (deps === null) return c.json({ error: "snapshots not configured" }, 503);
    const manifest = await rollbackToPrevious(deps);
    if (manifest === null) return c.json({ error: "nothing to roll back to" }, 404);
    return c.json(manifest);
  });
}

/** The rollback's answer while no SNAPSHOT_ADMIN_TOKEN is configured: the route is off. */
function rollbackNotConfigured(): Response {
  return Response.json({ error: "snapshot rollback not configured" }, { status: 503 });
}
