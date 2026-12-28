import { expectPlaceholder, flyUrl, imageKey, photos, signingKey } from "./media-fixtures";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ANITABI_THUMBNAIL_PLAN } from "@animichi/contract/anitabi-display";
import { serveImage } from "../src/media/img";
import { acquireCatalogRuntime, catalogPrisma, type CatalogPrisma, type CatalogRuntime } from "../src/db/prisma";
import { databaseDescribe, planeDatabaseUrl, truncateCatalogPool } from "./integration-db";
import { pointInsert, pointSeed, workInsert, workSeed } from "./fixtures/catalog-seed";
import { makeImageBucketStub, makeCountingImageFetch } from "./media-doubles";

/** Both success and gone must stamp an existing row without changing its disable bit. */
let pool: pg.Pool;
let runtime: CatalogRuntime;
let query: CatalogPrisma;

const CLASH_WORK = workSeed("7724", "ガールズ&パンツァー");

beforeAll(async () => {
  pool = new pg.Pool({ connectionString: planeDatabaseUrl(), connectionTimeoutMillis: 10_000 });
  await truncateCatalogPool(pool);
  const work = workInsert([CLASH_WORK]);
  await pool.query(work.text, work.values);
  runtime = await acquireCatalogRuntime(planeDatabaseUrl());
  query = catalogPrisma(runtime);
}, 120_000);

afterAll(async () => {
  await runtime[Symbol.asyncDispose]();
  await pool.end();
});

/** Seed a point carrying an origin image URL, plus a row that resolves nothing. */
async function seedPointWithBareAsset(id: string): Promise<void> {
  const point = pointInsert([pointSeed(id, CLASH_WORK, "spot", 36.1, 139.6)]);
  await pool.query(point.text, point.values);
  await pool.query("UPDATE points SET image = $1 WHERE id = $2", [`https://image.anitabi.cn/${id}.png`, id]);
  await pool.query("INSERT INTO media_assets (point_id) VALUES ($1)", [id]);
}

async function assetOf(pointId: string): Promise<{ r2_key: string | null; tombstoned: boolean; last_origin_pull: string | null } | undefined> {
  const { rows } = await pool.query(
    "SELECT r2_key, tombstoned, last_origin_pull FROM media_assets WHERE point_id = $1", [pointId],
  );
  return (rows as { r2_key: string | null; tombstoned: boolean; last_origin_pull: string | null }[])[0];
}

/** One request over a seeded clash, with the origin answering `status`; the URLs its pulls fetched. */
async function serveOverClash(id: string, status: number, bytes: Uint8Array): Promise<string[]> {
  const { fetchImpl, urls } = makeCountingImageFetch(status, bytes);
  const { bucket } = makeImageBucketStub();
  await serveImage({ signingKey, query, bucket, fetchImpl }, id, ANITABI_THUMBNAIL_PLAN);
  return urls;
}

databaseDescribe("serveImage over an existing, unresolved media_assets row", () => {
  it("overwrites the bare row with the stored key and the server's pull time", async () => {
    await seedPointWithBareAsset("clash-1");
    expect((await assetOf("clash-1"))?.last_origin_pull).toBeNull();

    expect(await serveOverClash("clash-1", 200, photos.png)).toEqual([flyUrl("/clash-1.png", "h160")]);

    const asset = await assetOf("clash-1");
    expect(asset?.r2_key).toBe(imageKey("clash-1", "https://image.anitabi.cn/clash-1.png", "7724"));
    expect(asset?.last_origin_pull).not.toBeNull();
  });

  it("stamps the bare row without disabling it when the origin is gone", async () => {
    await seedPointWithBareAsset("clash-2");

    expect(await serveOverClash("clash-2", 404, new Uint8Array())).toEqual([flyUrl("/clash-2.png", "h160")]);

    const asset = await assetOf("clash-2");
    expect(asset?.tombstoned).toBe(false);
    expect(asset?.last_origin_pull).not.toBeNull();
  });
});

databaseDescribe("serveImage preserves operator disables", () => {
  it("cannot clear a disable committed during the pull", async () => {
    await seedPointWithBareAsset("blocked");
    const origin = makeCountingImageFetch(200, photos.png);
    const fetchImpl = async () => {
      await pool.query("UPDATE media_assets SET tombstoned = true WHERE point_id = 'blocked'");
      return origin.fetchImpl(flyUrl("/blocked.png"));
    };
    const { bucket, images } = makeImageBucketStub();
    await expectPlaceholder(await serveImage({ signingKey, query, bucket, fetchImpl }, "blocked", "h160"));
    expect((await assetOf("blocked"))?.tombstoned).toBe(true);
    expect(images()).toEqual([]);
    await expectPlaceholder(await serveImage({ signingKey, query, bucket, ...origin }, "blocked", "h160"));
    expect(origin.calls()).toBe(1);
  });
});
