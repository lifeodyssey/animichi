import { expectPlaceholder, flyUrl, imageKey, photos, signingKey } from "./media-fixtures";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ANITABI_THUMBNAIL_PLAN, ANITABI_USER_AGENT } from "@animichi/contract/anitabi-display";
import { serveImage, type ImgDeps } from "../src/media/img";
import { acquireCatalogRuntime, catalogPrisma, type CatalogPrisma, type CatalogRuntime } from "../src/db/prisma";
import { databaseDescribe, planeDatabaseUrl, truncateCatalogPool } from "./integration-db";
import { workSeed } from "./fixtures/catalog-seed";
import { mediaAssetOf, seedImagePoint, seedMediaWork } from "./fixtures/media-seed";
import { makeCountingImageFetch, makeImageBucketStub } from "./media-doubles";

/** The catalog's signed thumbnail path over the migrated, disposable Postgres database. */
let pool: pg.Pool;
let runtime: CatalogRuntime;
let query: CatalogPrisma;

const MEDIA_WORK = workSeed("3701", "らき☆すた");

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: planeDatabaseUrl(), connectionTimeoutMillis: 10_000 });
  await truncateCatalogPool(pool);
  await seedMediaWork(pool, MEDIA_WORK);
  runtime = await acquireCatalogRuntime(planeDatabaseUrl());
  query = catalogPrisma(runtime);
}, 120_000);

afterAll(async () => {
  await runtime[Symbol.asyncDispose]();
  await pool.end();
});

databaseDescribe("serveImage lazy-R2 one-shot pull", () => {
  it("first request fetches origin once, stores in R2, writes media_assets, serves bytes", async () => {
    await seedImagePoint(pool, MEDIA_WORK, "ok-1", "https://image.anitabi.cn/ok-1.png");
    const { bucket, images } = makeImageBucketStub();
    const { fetchImpl, calls, urls, agents } = makeCountingImageFetch(200, photos.png);
    const deps: ImgDeps = { signingKey, query, bucket, fetchImpl };
    const res = await serveImage(deps, "ok-1", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("public");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
    expect(calls()).toBe(1);
    expect(urls).toEqual([flyUrl("/ok-1.png", "h160")]);
    expect(agents[0]).toBe(ANITABI_USER_AGENT);
    const key = imageKey("ok-1", "https://image.anitabi.cn/ok-1.png", "3701");
    expect(images()).toEqual([key]);
    expect((await mediaAssetOf(pool, "ok-1"))?.r2_key).toBe(key);
  });

  it("second request serves from R2 without re-fetching the origin", async () => {
    await seedImagePoint(pool, MEDIA_WORK, "ok-2", "https://image.anitabi.cn/ok-2.png");
    const { bucket } = makeImageBucketStub();
    const { fetchImpl, calls, urls } = makeCountingImageFetch(200, photos.png);
    const deps: ImgDeps = { signingKey, query, bucket, fetchImpl };
    await serveImage(deps, "ok-2", ANITABI_THUMBNAIL_PLAN);
    const res = await serveImage(deps, "ok-2", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(photos.png);
    expect(calls()).toBe(1);
    expect(urls).toEqual([flyUrl("/ok-2.png", "h160")]);
  });
});

databaseDescribe("serveImage tombstone path", () => {
  it("origin 404 records a source negative and serves the fallback", async () => {
    await seedImagePoint(pool, MEDIA_WORK, "gone-1", "https://image.anitabi.cn/gone-1.png");
    const { bucket, images } = makeImageBucketStub();
    const { fetchImpl, calls, urls } = makeCountingImageFetch(404, new Uint8Array());
    const res = await serveImage({ signingKey, query, bucket, fetchImpl }, "gone-1", ANITABI_THUMBNAIL_PLAN);
    await expectPlaceholder(res);
    expect(calls()).toBe(1);
    expect(urls).toEqual([flyUrl("/gone-1.png", "h160")]);
    expect(images()).toHaveLength(0);
    expect((await mediaAssetOf(pool, "gone-1"))?.tombstoned).toBe(false);
  });

  it("a source negative serves the fallback on later requests without re-fetching", async () => {
    await seedImagePoint(pool, MEDIA_WORK, "gone-2", "https://image.anitabi.cn/gone-2.png");
    const { bucket } = makeImageBucketStub();
    const { fetchImpl, calls, urls } = makeCountingImageFetch(404, new Uint8Array());
    await serveImage({ signingKey, query, bucket, fetchImpl }, "gone-2", ANITABI_THUMBNAIL_PLAN);
    const res = await serveImage({ signingKey, query, bucket, fetchImpl }, "gone-2", ANITABI_THUMBNAIL_PLAN);
    await expectPlaceholder(res);
    expect(calls()).toBe(1);
    expect(urls).toEqual([flyUrl("/gone-2.png", "h160")]);
  });
});

databaseDescribe("serveImage source and environment isolation", () => {
  it.each([404, 410])("isolates a %i from a replacement source", async (status) => {
    const id = `replaced-${String(status)}`;
    await seedImagePoint(pool, MEDIA_WORK, id, "/old.jpg");
    const deps = { query, signingKey, ...makeImageBucketStub() };
    const gone = makeCountingImageFetch(status, photos.png);
    await expectPlaceholder(await serveImage({ ...deps, ...gone }, id, "h160"));
    await expectPlaceholder(await serveImage({ ...deps, ...gone }, id, "h360"));
    expect(gone.calls()).toBe(1);
    await pool.query("UPDATE points SET image = '/new.jpg' WHERE id = $1", [id]);
    const next = makeCountingImageFetch(200, photos.png);
    const response = await serveImage({ ...deps, ...next }, id, "h160");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(photos.png);
    expect(next.urls).toEqual([flyUrl("/new.jpg")]);
  });

  it("misses on metadata-only snapshots and never reuses another plan or source", async () => {
    await seedImagePoint(pool, MEDIA_WORK, "local", "/a.jpg");
    const deps = { query, signingKey, ...makeCountingImageFetch(200, photos.png) };
    await serveImage({ ...deps, ...makeImageBucketStub() }, "local", "h160");
    const local = { ...deps, ...makeImageBucketStub() };
    await serveImage(local, "local", "h160");
    await serveImage(local, "local", "h360");
    await serveImage(local, "local", "h160");
    await pool.query("UPDATE points SET image = '/b.jpg' WHERE id = 'local'");
    await serveImage(local, "local", "h160");
    expect(deps.urls).toEqual([flyUrl("/a.jpg"), flyUrl("/a.jpg"), flyUrl("/a.jpg", "h360"), flyUrl("/b.jpg")]);
  });

  it("never fetches a missing point", async () => {
    const deps = { query, signingKey, ...makeImageBucketStub(), ...makeCountingImageFetch(200, photos.png) };
    await expectPlaceholder(await serveImage(deps, "absent", "h160"));
    expect(deps.calls()).toBe(0);
    expect(await mediaAssetOf(pool, "absent")).toBeUndefined();
  });
});
