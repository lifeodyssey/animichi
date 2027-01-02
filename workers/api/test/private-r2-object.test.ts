/**
 * SUT: `src/proxy/private-r2-object.ts` (`privateR2AssetResponse`).
 *
 * Proves RFC 9110 §14.4 / §15.5.17 `416 Range Not Satisfiable` handling across
 * both R2 runtime shapes:
 * - real Miniflare workerd R2 (where `offset > size` and suffix reads on 0-byte
 *   objects throw `InvalidRange (10039)`, while `offset === size` and `0-0` on
 *   0-byte objects return a zero-length `R2Object.range`);
 * - Cloudflare production R2's direct zero-length `R2Object` return (verifying
 *   `object.body` stream cancellation so unread streams never leak).
 *
 * Also verifies `HEAD` 416 answers carry an empty body with `Content-Range:
 * bytes *\/<size>`, unsafe-integer ranges return 416 instead of 503, and genuine
 * storage faults on satisfiable ranges still answer 503.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
import { placeholderRequestCf } from "../bundle-smoke/placeholder-request-cf.ts";
import { stubCtx } from "./doubles/entry-env.ts";
import {
  errorResponse,
  privateR2AssetResponse,
  type PrivateR2Arm,
  type R2Asset,
  type R2ObjectBucket,
} from "../src/proxy/private-r2-object.ts";

const FIVE_HUNDRED_BYTES = new Uint8Array(500).fill(0x61);
const EMPTY_BYTES = new Uint8Array(0);

const TEST_ARM: PrivateR2Arm<R2Asset> = {
  cacheControl: "public, max-age=86400, immutable",
  methodCode: "tile_method_not_allowed",
  rangeCode: "tile_range_not_satisfiable",
  storageCode: "tile_storage_unavailable",
  cacheWriteEvent: "edge_tile_cache_write_failed",
  missing: (_asset, request) => errorResponse(404, "tile_not_found", request),
};

const ASSET_500: R2Asset = { key: "tiles/archive-500.pmtiles", contentType: "application/octet-stream" };
const ASSET_EMPTY: R2Asset = { key: "tiles/empty.pmtiles", contentType: "application/octet-stream" };

const mf = new Miniflare({
  modules: true,
  script: "export default { async fetch() { return new Response('ok'); } }",
  r2Buckets: ["PRIVATE_TEST"],
  ...placeholderRequestCf,
});
const rawBucket = await mf.getR2Bucket("PRIVATE_TEST");
await rawBucket.put(ASSET_500.key, FIVE_HUNDRED_BYTES);
await rawBucket.put(ASSET_EMPTY.key, EMPTY_BYTES);
const bucket = rawBucket as unknown as R2ObjectBucket;
after(() => mf.dispose());

const rangedRequest = (range: string, method = "GET"): Request =>
  new Request("https://api.animichi.test/tiles/archive.pmtiles", { method, headers: { Range: range } });

const OUT_OF_BOUNDS_500 = [
  "bytes=1000-2000",
  "bytes=500-500",
  "bytes=500-",
  "bytes=-0",
  "bytes=8-2",
  "bytes=99999999999999999999999999-",
  "bytes=0-9007199254740991",
] as const;

for (const header of OUT_OF_BOUNDS_500) {
  void test(`500-byte R2 object refuses Range "${header}" with 416 and Content-Range bytes */500`, async () => {
    const response = await privateR2AssetResponse(ASSET_500, rangedRequest(header), bucket, stubCtx, TEST_ARM);
    assert.equal(response.status, 416);
    assert.equal(response.headers.get("Content-Range"), "bytes */500");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), { error: { code: "tile_range_not_satisfiable" } });
  });
}

const ZERO_BYTE_RANGES = ["bytes=0-0", "bytes=0-", "bytes=-4"] as const;

for (const header of ZERO_BYTE_RANGES) {
  void test(`0-byte R2 object refuses Range "${header}" with 416 and Content-Range bytes */0`, async () => {
    const response = await privateR2AssetResponse(ASSET_EMPTY, rangedRequest(header), bucket, stubCtx, TEST_ARM);
    assert.equal(response.status, 416);
    assert.equal(response.headers.get("Content-Range"), "bytes */0");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), { error: { code: "tile_range_not_satisfiable" } });
  });
}

void test("0-byte R2 object still serves 200 on a whole GET without Range", async () => {
  const request = new Request("https://api.animichi.test/tiles/empty.pmtiles");
  const response = await privateR2AssetResponse(ASSET_EMPTY, request, bucket, stubCtx, TEST_ARM);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Length"), "0");
  assert.equal(await response.text(), "");
});

void test("zero-length slice returned by R2 cancels object.body and answers 416 bytes */500", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel: () => { cancelled = true; },
  });
  const zeroSliceBucket: R2ObjectBucket = {
    get: () => Promise.resolve({ body, etag: "e-500", size: 500, range: { offset: 1000, length: 0 } }),
  };
  const response = await privateR2AssetResponse(ASSET_500, rangedRequest("bytes=1000-2000"), zeroSliceBucket, stubCtx, TEST_ARM);
  assert.equal(response.status, 416);
  assert.equal(response.headers.get("Content-Range"), "bytes */500");
  assert.deepEqual(await response.json(), { error: { code: "tile_range_not_satisfiable" } });
  assert.equal(cancelled, true);
});

void test("HEAD with an out-of-bounds Range answers 416 with Content-Range bytes */500 and an empty body", async () => {
  const response = await privateR2AssetResponse(ASSET_500, rangedRequest("bytes=1000-2000", "HEAD"), bucket, stubCtx, TEST_ARM);
  assert.equal(response.status, 416);
  assert.equal(response.headers.get("Content-Range"), "bytes */500");
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(await response.text(), "");
});

void test("a genuine R2 get failure on a satisfiable Range still answers 503 storage unavailable", async () => {
  const failingBucket: R2ObjectBucket = {
    get: () => Promise.reject(new Error("r2 unavailable")),
    head: () => Promise.resolve({ size: 500 }),
  };
  const response = await privateR2AssetResponse(ASSET_500, rangedRequest("bytes=0-15"), failingBucket, stubCtx, TEST_ARM);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: { code: "tile_storage_unavailable" } });
});
