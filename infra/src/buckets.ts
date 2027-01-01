import * as cloudflare from "@pulumi/cloudflare";
import { accountId, docsAssetsBucketName, mediaBucketName, mapTilesBucketName, snapshotBucketName } from "./config.ts"

// ── Catalog: R2 media bucket ──────────────────────────────────────────────────
// catalog Worker uses MEDIA_BUCKET (see workers/catalog/src/media/r2.ts) for
// lazy-cached pilgrimage point photos. Pulumi owns the bucket; wrangler.toml
// references it by name (bucket_name = "catalog-media").
// Edge reads use the service binding. Production's only direct catalog route,
// /catalog/admin/launch-slot, requires a bearer token and exposes no bucket reads.
// #487: deleteBeforeReplace avoids account-global name collisions during replacement.
// protect prevents accidental deletion of unrecoverable bucket data.
//
// TODO(refactor-skeleton): lifecycle/retain policies — see #521

const bucketOpts = { protect: true, deleteBeforeReplace: true } as const;

export const catalogMediaBucket = new cloudflare.R2Bucket(
  "catalog-media",
  { accountId, name: mediaBucketName, location: "apac" },
  bucketOpts,
);

// Map tiles, glyphs, sprites, and style JSON are private R2 objects. The edge
// Worker is the sole public reader through `/tiles/*`; there is intentionally
// no R2 public bucket/domain configuration here. Production and staging use
// stable names consumed by their matching wrangler environment; an unrecognised
// preview stack gets an isolated suffix instead of sharing either live bucket.
//
// `map-tiles-staging` is LIVE PRODUCTION DATA for now (2026-12-09): production's
// edge reads it too (`MAP_TILES` in workers/api/wrangler.toml), so emptying it
// takes the streets off production's map. To end that, fill production's own
// `map-tiles` with `scripts/build-pmtiles.sh all --env prod`, point that binding
// back, and update topology-prod-bucket-bindings.test.ts.
export const mapTilesBucket = new cloudflare.R2Bucket(
  "map-tiles",
  { accountId, name: mapTilesBucketName, location: "apac" },
  bucketOpts,
);

// Documentation assets are private R2 objects as well (#1650): the edge Worker
// serves approved assets through the `/img/docs/*` arm of its image proxy, and
// like the map tiles there is intentionally no R2 public bucket/domain here, so
// no client can read the bucket directly. The approved key form is `archive/**`
// with an image extension; the allowlist is enforced in
// `workers/api/src/proxy/docs-assets.ts` and the canonical URL/object form is
// in `docs/DOCS_POLICY.md`.
export const docsAssetsBucket = new cloudflare.R2Bucket(
  "docs-assets",
  { accountId, name: docsAssetsBucketName, location: "apac" },
  bucketOpts,
);

// ── Catalog: immutable snapshot bucket (issue #1012) ─────────────────────────
// catalog publishes an N/N-1 immutable public snapshot set into SNAPSHOT_BUCKET
// after each successful daily run (workers/catalog/src/publish/*). Retention is
// enforced by the online gcSnapshots pass (keeps N and N-1 by pointer
// reachability), NOT by an R2 lifecycle rule: R2 lifecycle rules match a fixed
// prefix, and "current/previous" changes per publish, so a lifecycle rule cannot
// express keep-N/N-1. Do not add a lifecycle rule here; GC is the enforcement.
export const catalogSnapshotBucket = new cloudflare.R2Bucket(
  "catalog-snapshots",
  { accountId, name: snapshotBucketName, location: "apac" },
  bucketOpts,
);
