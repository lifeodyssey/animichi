/** Every R2 bucket a production Worker binds, against the buckets the production
 * stack creates. Wrangler refuses to publish a Worker whose bucket does not
 * exist, and one that names another environment's bucket publishes quietly, so
 * the one borrowed bucket is named here. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { buildStack, ofType } from "./testing/harness.ts";

/** Production reads staging's map tiles until its own bucket holds them. */
const BORROWED_FROM_STAGING = ["map-tiles-staging"];

// A type alias, not an interface: see StoreBinding in topology-runtime-secret-bindings.test.ts.
type WranglerToml = { env: { production: { r2_buckets: { binding: string; bucket_name: string }[] } } };

function boundBuckets(worker: string): [string, string][] {
  const source = readFileSync(new URL(`../workers/${worker}/wrangler.toml`, import.meta.url), "utf8");
  return (parse(source) as WranglerToml).env.production.r2_buckets.map((bucket) => [bucket.binding, bucket.bucket_name]);
}

const bound = ["api", "catalog"].flatMap(boundBuckets);
const built = await buildStack("prod", { cloudflareAccountId: "acct" });

test("production binds its own buckets and borrows only the map tiles", () => {
  assert.deepEqual(Object.fromEntries(bound), {
    MAP_TILES: "map-tiles-staging",
    DOCS_ASSETS: "docs-assets",
    MEDIA_BUCKET: "catalog-media",
    SNAPSHOT_BUCKET: "catalog-snapshots",
  });
});

test("the production stack creates every bucket that is not borrowed", () => {
  const created = ofType(built, "cloudflare:index/r2Bucket:R2Bucket").map((bucket) => String(bucket.inputs.name));
  const own = bound.map(([, name]) => name).filter((name) => !BORROWED_FROM_STAGING.includes(name));
  assert.deepEqual(own.filter((name) => !created.includes(name)), []);
});
