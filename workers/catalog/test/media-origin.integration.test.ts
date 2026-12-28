import { expectPlaceholder, flyUrl, imageKey, photos, signingKey } from "./media-fixtures";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ANITABI_MOBILE_PLAN, ANITABI_THUMBNAIL_PLAN, type AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import { serveImage } from "../src/media/img";
import { acquireCatalogRuntime, catalogPrisma, type CatalogPrisma, type CatalogRuntime } from "../src/db/prisma";
import { databaseDescribe, planeDatabaseUrl, truncateCatalogPool } from "./integration-db";
import { workSeed } from "./fixtures/catalog-seed";
import { mediaAssetOf, seedImagePoint, seedMediaWork } from "./fixtures/media-seed";
import { makeCountingImageFetch, makeImageBucketStub } from "./media-doubles";

/** The catalog's signed thumbnail path over the migrated, disposable Postgres database. */
let pool: pg.Pool;
let runtime: CatalogRuntime;
let query: CatalogPrisma;

const ORIGIN_WORK = workSeed("3702", "ハルヒ");

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: planeDatabaseUrl(), connectionTimeoutMillis: 10_000 });
  await truncateCatalogPool(pool);
  await seedMediaWork(pool, ORIGIN_WORK);
  runtime = await acquireCatalogRuntime(planeDatabaseUrl());
  query = catalogPrisma(runtime);
}, 120_000);

afterAll(async () => {
  await runtime[Symbol.asyncDispose]();
  await pool.end();
});

/** Stored images on the image origin, each with the size plan requested and the URL that pull fetches. */
const ON_ORIGIN: readonly { id: string; stored: string; plan: AnitabiImagePlan; pulled: string }[] = [
  { id: "absolute-1", stored: "https://image.anitabi.cn/absolute-1.png", plan: ANITABI_THUMBNAIL_PLAN, pulled: flyUrl("/absolute-1.png", "h160") },
  { id: "bare-1", stored: "screenshot/bridge.jpg", plan: ANITABI_MOBILE_PLAN, pulled: flyUrl("/screenshot/bridge.jpg", "h360") },
  { id: "path-1", stored: "/2024/path-1.png", plan: ANITABI_THUMBNAIL_PLAN, pulled: flyUrl("/2024/path-1.png", "h160") },
  { id: "query-1", stored: "https://image.anitabi.cn/query-1.png?v=2", plan: ANITABI_THUMBNAIL_PLAN, pulled: flyUrl("/query-1.png", "h160") },
  { id: "plan-1", stored: "https://image.anitabi.cn/plan-1.png?plan=h160", plan: ANITABI_MOBILE_PLAN, pulled: flyUrl("/plan-1.png", "h360") },
];

databaseDescribe("serveImage sends the stored image path and plan only to Fly", () => {
  it.each(ON_ORIGIN)("pulls $stored at $plan from exactly $pulled, and serves and stores it", async ({ id, stored, plan, pulled }) => {
    await seedImagePoint(pool, ORIGIN_WORK, id, stored);
    const { bucket, images } = makeImageBucketStub();
    const { fetchImpl, urls } = makeCountingImageFetch(200, photos.png);
    const res = await serveImage({ signingKey, query, bucket, fetchImpl }, id, plan);
    expect(res.status).toBe(200);
    expect(urls).toEqual([pulled]);
    expect(images()).toEqual([imageKey(id, stored, "3702", plan)]);
  });
});

/** Stored values that name no URL on the image origin. */
const OFF_ORIGIN = [
  { id: "foreign-1", stored: "https://photos.invalid/foreign-1.png" },
  { id: "relative-1", stored: "other/relative-1.png" },
];

databaseDescribe("serveImage refuses a stored image that names no URL on the image origin", () => {
  it.each(OFF_ORIGIN)("answers a placeholder for $stored, fetching, storing and recording nothing", async ({ id, stored }) => {
    await seedImagePoint(pool, ORIGIN_WORK, id, stored);
    const { bucket, images } = makeImageBucketStub();
    const { fetchImpl, calls } = makeCountingImageFetch(200, photos.png);
    const res = await serveImage({ signingKey, query, bucket, fetchImpl }, id, ANITABI_THUMBNAIL_PLAN);
    await expectPlaceholder(res);
    expect(calls()).toBe(0);
    expect(images()).toHaveLength(0);
    expect(await mediaAssetOf(pool, id)).toBeUndefined();
  });

  it("pulls the photo of a refused point once its stored image is corrected onto the origin", async () => {
    await seedImagePoint(pool, ORIGIN_WORK, "corrected-1", "https://photos.invalid/corrected-1.png");
    const { bucket } = makeImageBucketStub();
    const { fetchImpl, urls } = makeCountingImageFetch(200, photos.png);
    await expectPlaceholder(await serveImage({ signingKey, query, bucket, fetchImpl }, "corrected-1", ANITABI_THUMBNAIL_PLAN));
    await pool.query("UPDATE points SET image = $1 WHERE id = $2", ["https://image.anitabi.cn/corrected-1.png", "corrected-1"]);
    const res = await serveImage({ signingKey, query, bucket, fetchImpl }, "corrected-1", ANITABI_THUMBNAIL_PLAN);
    expect(res.status).toBe(200);
    expect(urls).toEqual([flyUrl("/corrected-1.png", "h160")]);
  });
});

databaseDescribe("serveImage refuses redirects from Fly", () => {
  it("asks the runtime to hand a redirect back instead of following it", async () => {
    await seedImagePoint(pool, ORIGIN_WORK, "redirect-2", "https://image.anitabi.cn/redirect-2.png");
    const { fetchImpl, urls, redirects } = makeCountingImageFetch(200, photos.png);
    await serveImage({ signingKey, query, bucket: makeImageBucketStub().bucket, fetchImpl }, "redirect-2", ANITABI_THUMBNAIL_PLAN);
    expect(urls).toEqual([flyUrl("/redirect-2.png", "h160")]);
    expect(redirects).toEqual(["manual"]);
  });

  it("answers a placeholder to a redirect, storing and recording nothing", async () => {
    await seedImagePoint(pool, ORIGIN_WORK, "redirect-1", "https://image.anitabi.cn/redirect-1.png");
    const { bucket, images } = makeImageBucketStub();
    const { fetchImpl, urls } = makeCountingImageFetch(302, new Uint8Array());
    const res = await serveImage({ signingKey, query, bucket, fetchImpl }, "redirect-1", ANITABI_THUMBNAIL_PLAN);
    await expectPlaceholder(res);
    expect(urls).toEqual([flyUrl("/redirect-1.png", "h160")]);
    expect(images()).toHaveLength(0);
    expect(await mediaAssetOf(pool, "redirect-1")).toBeUndefined();
  });
});
